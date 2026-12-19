//! Windows SCM 入口与有序的服务停机。

use super::{PIPE_NAME, SERVICE_NAME, dispatch, lifecycle_monitor, network, pipe};
use anyhow::{Context, Result};
use std::io::Write;
use std::sync::mpsc;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::time::Duration;
use windows_service::service::{ServiceControl, ServiceState, ServiceStatus, ServiceType};
use windows_service::service_control_handler::{self, ServiceControlHandlerResult};
use windows_service::service_dispatcher;

pub(super) fn run() -> Result<()> {
    service_dispatcher::start(SERVICE_NAME, ffi_service_main)
        .context("failed to dispatch Windows service")?;
    Ok(())
}

extern "system" fn ffi_service_main(_arguments: u32, _argv: *mut *mut u16) {
    if let Err(error) = service_main() {
        eprintln!("{error:#}");
    }
}

/// 客户端管道的 DACL：System / Administrators 完全控制，交互用户读+写。
const PIPE_ACL: &str = "D:(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;IU)";

/// 同时处理客户端连接的线程上限。
///
/// 旧实现由主线程串行 `accept → handle_client`：任意客户端的一次慢请求（整表目录
/// 查询、图标解析、目录扫描持锁、读请求超时）都会挡住后续所有连接的 accept 与应答，
/// 表现为桌面端每 500ms 的快照、配对与心跳一起“连不上服务”。这里把每个已接受连接
/// 交给独立处理线程，主线程只负责 accept 与停机；达到上限时以背压限制并发数。
const MAX_CLIENT_HANDLERS: usize = 16;

/// 客户端处理名额；由 `service_main` 的 accept 循环申领并交给处理线程释放。
struct ClientSlots {
    active: std::sync::Mutex<usize>,
}

/// 一个处理线程占用的名额，线程结束（含 panic 展开）时自动归还。
struct SlotGuard(Arc<ClientSlots>);

impl ClientSlots {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            active: std::sync::Mutex::new(0),
        })
    }

    fn try_acquire(self: &Arc<Self>) -> Option<SlotGuard> {
        let mut active = self
            .active
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if *active >= MAX_CLIENT_HANDLERS {
            return None;
        }
        *active += 1;
        Some(SlotGuard(Arc::clone(self)))
    }
}

impl Drop for SlotGuard {
    fn drop(&mut self) {
        let mut active = self
            .0
            .active
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *active = active.saturating_sub(1);
    }
}

fn service_main() -> Result<()> {
    crate::logging::init_service_logging();
    tracing::info!("QingLink service starting");
    let (stop_tx, stop_rx) = mpsc::channel();
    let control_stop_tx = stop_tx.clone();
    let lifecycle_stop = Arc::new(AtomicBool::new(false));
    let monitor = Arc::new(lifecycle_monitor::LifecycleMonitor::new(Arc::clone(
        &lifecycle_stop,
    )));
    monitor.start_monitors();
    let paths = qinglink_storage::AppPaths::resolve_system()?;
    let database = Arc::new(qinglink_storage::database::DatabaseService::new(
        paths.clone(),
    ));
    database.register_database(qinglink_storage::database::DatabaseSpec::app(
        "qinglink/data",
        "qinglink.db",
    ))?;
    let state = qinglink_server::AppState::new(
        qinglink_server::service::RemoteControlService::new(paths),
        database,
    );
    let control_cancel = Arc::clone(&lifecycle_stop);
    let status_handle =
        service_control_handler::register(SERVICE_NAME, move |control| match control {
            ServiceControl::Stop | ServiceControl::Shutdown => {
                let _ = control_stop_tx.send(());
                control_cancel.store(true, Ordering::Release);
                wake_control_pipe();
                ServiceControlHandlerResult::NoError
            }
            _ => ServiceControlHandlerResult::NotImplemented,
        })?;
    status_handle
        .set_service_status(status(ServiceState::StartPending, Duration::from_secs(60)))?;
    let agent_stop = Arc::new(AtomicBool::new(false));
    let agent_worker_stop = Arc::clone(&agent_stop);
    let agent_worker = std::thread::spawn(move || super::session_agent::run(&agent_worker_stop));
    let network_stop = Arc::new(AtomicBool::new(false));
    let network_worker_stop = Arc::clone(&network_stop);
    let network_state = state.clone();
    let network_worker =
        std::thread::spawn(move || network::run(&network_worker_stop, &network_state));
    status_handle.set_service_status(status_running())?;
    let slots = ClientSlots::new();
    let mut handlers: Vec<std::thread::JoinHandle<()>> = Vec::new();
    loop {
        if stop_rx.try_recv().is_ok() || lifecycle_stop.load(Ordering::Acquire) {
            break;
        }
        handlers.retain(|handle| !handle.is_finished());
        match pipe::accept(PIPE_NAME, PIPE_ACL, Arc::clone(&monitor.should_stop)) {
            Ok(stream) => {
                let Some(guard) = wait_for_slot(&slots, &lifecycle_stop) else {
                    break;
                };
                spawn_client(stream, &monitor, &state, &stop_tx, guard, &mut handlers);
            }
            Err(error) => {
                if lifecycle_stop.load(Ordering::Acquire) {
                    break;
                }
                tracing::warn!(%error, "客户端管道 accept 失败，稍后重试");
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }
    // 停机时取消位已置位，处理中的连接会在各自 3 秒应答预算内结束；等它们退出
    // 再停网络与代理，避免仍在进行的请求被半路截断。
    for handle in handlers {
        let _ = handle.join();
    }
    // Stop network listeners first so their held-input cleanup runs before the
    // session agent is terminated; the two workers intentionally have separate flags.
    network_stop.store(true, Ordering::Release);
    let _ = network_worker.join();
    agent_stop.store(true, Ordering::Release);
    let _ = agent_worker.join();
    status_handle.set_service_status(status_stopped())?;
    Ok(())
}

/// 申领一个处理名额；满载时按 10ms 轮询，停机信号到达即放弃。
fn wait_for_slot(slots: &Arc<ClientSlots>, stop: &AtomicBool) -> Option<SlotGuard> {
    while !stop.load(Ordering::Acquire) {
        if let Some(guard) = slots.try_acquire() {
            return Some(guard);
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    None
}

/// 把一个已接受的连接交给独立线程处理，慢命令只阻塞该连接自己。
fn spawn_client(
    stream: pipe::Reply,
    monitor: &Arc<lifecycle_monitor::LifecycleMonitor>,
    state: &qinglink_server::AppState,
    stop_tx: &mpsc::Sender<()>,
    guard: SlotGuard,
    handlers: &mut Vec<std::thread::JoinHandle<()>>,
) {
    let monitor = Arc::clone(monitor);
    let state = state.clone();
    let stop_tx = stop_tx.clone();
    let spawned = std::thread::Builder::new()
        .name("qinglink-ipc-client".into())
        .spawn(move || {
            let _guard = guard;
            if let Err(error) =
                dispatch::handle_client(stream, &monitor, Some(&state), Some(&stop_tx))
            {
                tracing::warn!(%error, "客户端请求处理失败，继续运行");
            }
        });
    match spawned {
        Ok(handle) => handlers.push(handle),
        Err(error) => tracing::error!(%error, "无法创建客户端处理线程"),
    }
}

fn wake_control_pipe() {
    if let Ok(mut pipe) = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(PIPE_NAME)
    {
        let _ = pipe.write_all(&0u32.to_le_bytes());
    }
}

fn status(state: ServiceState, wait_hint: Duration) -> ServiceStatus {
    ServiceStatus {
        service_type: ServiceType::OWN_PROCESS,
        current_state: state,
        controls_accepted: windows_service::service::ServiceControlAccept::empty(),
        exit_code: windows_service::service::ServiceExitCode::Win32(0),
        checkpoint: 1,
        wait_hint,
        process_id: None,
    }
}
fn status_running() -> ServiceStatus {
    ServiceStatus {
        service_type: ServiceType::OWN_PROCESS,
        current_state: ServiceState::Running,
        controls_accepted: windows_service::service::ServiceControlAccept::STOP
            | windows_service::service::ServiceControlAccept::SHUTDOWN,
        exit_code: windows_service::service::ServiceExitCode::Win32(0),
        checkpoint: 0,
        wait_hint: Duration::default(),
        process_id: None,
    }
}
fn status_stopped() -> ServiceStatus {
    status(ServiceState::Stopped, Duration::default())
}
