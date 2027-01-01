//! Steam 游戏启动确认与 WebSocket 状态推送（移动端等客户端使用）。
//!
//! 桌面端手柄面板有自己的确认线程（`nsh_panel/launch_watch.rs`）；服务端经
//! `launch_scanner_app` 处理手机端启动时，同样只能确认到“请求已交给 Steam”，
//! 真正的游戏进程可能过几十秒才出现。这里复用同一套判据：启动前采样进程基线，
//! 再按游戏安装目录或主程序文件名轮询新出现的进程，并通过 `launch_state` 事件
//! 把 `handoff` / `launched` / `unconfirmed` 推给所有已认证的 WS 客户端。
//!
//! 同步失败（路径不存在、Steam 未安装等）仍由原请求的 error 响应返回，不另发
//! 事件；本模块只负责“已经交给 Steam 之后”的确认阶段。

use std::collections::HashSet;
use std::time::{Duration, Instant};

use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, RefreshKind, System, UpdateKind};

use crate::protocol::requests::WsEvent;
use crate::server::{AppState, EventSender};
use crate::service::app_scanner::AppEntry;

/// 交给 Steam 后的进程确认窗口，与桌面端 `STEAM_CONFIRM_TIMEOUT` 保持一致。
const STEAM_CONFIRM_TIMEOUT: Duration = Duration::from_secs(90);
const STEAM_CONFIRM_POLL: Duration = Duration::from_secs(1);

/// 游戏进程匹配器：保留启动前基线，轮询时只认新出现的匹配进程。
pub(crate) struct SteamLaunchProbe {
    /// `...\steamapps\common\<游戏目录>\`（小写，以 `\` 结尾）。
    install_root: Option<String>,
    /// 主程序文件名（小写），安装目录缺失或猜错时的兜底。
    exe_name: Option<String>,
    baseline: HashSet<u32>,
}

impl SteamLaunchProbe {
    /// 从目录条目的 `exe_path` 推导匹配条件；推不出来时返回 `None`。
    fn new(exe_path: &str) -> Option<Self> {
        let normalized = exe_path.trim().replace('/', "\\").to_lowercase();
        if normalized.is_empty() {
            return None;
        }
        let exe_name = normalized
            .rsplit('\\')
            .next()
            .filter(|name| name.ends_with(".exe"))
            .map(str::to_owned);
        let install_root = steam_install_root(&normalized);
        let probe = Self {
            install_root,
            exe_name,
            baseline: HashSet::new(),
        };
        (probe.install_root.is_some() || probe.exe_name.is_some()).then_some(probe)
    }

    /// 记录启动前的进程基线，避免把早已存在的同名或同目录进程误判成刚启动的游戏。
    fn capture_baseline(&mut self) {
        let mut system = new_system();
        refresh(&mut system);
        self.baseline = system
            .processes()
            .iter()
            .filter_map(|(pid, process)| {
                let exe = process.exe()?;
                self.matches(&exe.to_string_lossy()).then_some(pid.as_u32())
            })
            .collect();
    }

    /// 刷新进程表并判断是否出现新的匹配进程。
    fn poll(&self, system: &mut System) -> bool {
        refresh(system);
        system.processes().iter().any(|(pid, process)| {
            !self.baseline.contains(&pid.as_u32())
                && process
                    .exe()
                    .is_some_and(|exe| self.matches(&exe.to_string_lossy()))
        })
    }

    fn matches(&self, exe_path: &str) -> bool {
        let lowered = exe_path.replace('/', "\\").to_lowercase();
        if let Some(root) = &self.install_root
            && lowered.starts_with(root.as_str())
        {
            return true;
        }
        match &self.exe_name {
            Some(name) => lowered.rsplit('\\').next() == Some(name.as_str()),
            None => false,
        }
    }
}

/// 在启动调用之前采样基线；非 Steam 游戏或无可用判据时返回 `None`。
pub(crate) fn prepare_steam_launch(entry: &AppEntry) -> Option<SteamLaunchProbe> {
    let mut probe = SteamLaunchProbe::new(&entry.exe_path)?;
    probe.capture_baseline();
    Some(probe)
}

/// 启动请求已交给 Steam 后调用：广播 `handoff`，按需在后台线程确认游戏进程。
///
/// `probe` 为 `None` 表示无法判断进程（或该条目不是可确认的游戏进程），直接
/// 广播 `launched`，不空等确认窗口。
pub(crate) fn report_steam_launch(state: &AppState, id: String, probe: Option<SteamLaunchProbe>) {
    let events = state.events.clone();
    let Some(probe) = probe else {
        emit(&events, &id, "launched", None);
        return;
    };
    emit(&events, &id, "handoff", None);
    let thread_events = events.clone();
    let thread_id = id.clone();
    let spawned = std::thread::Builder::new()
        .name("steam-launch-confirm".into())
        .spawn(move || confirm_game_process(thread_events, thread_id, probe));
    if let Err(error) = spawned {
        tracing::warn!(%error, "无法启动 Steam 启动确认线程");
        // 线程没起来时不要让客户端一直停在等待态。
        emit(
            &events,
            &id,
            "unconfirmed",
            Some("已交给 Steam 启动，但无法启动确认线程".into()),
        );
    }
}

fn confirm_game_process(events: EventSender, id: String, probe: SteamLaunchProbe) {
    let mut system = new_system();
    let deadline = Instant::now() + STEAM_CONFIRM_TIMEOUT;
    loop {
        std::thread::sleep(STEAM_CONFIRM_POLL);
        if probe.poll(&mut system) {
            emit(&events, &id, "launched", None);
            return;
        }
        if Instant::now() >= deadline {
            emit(
                &events,
                &id,
                "unconfirmed",
                Some(format!(
                    "已交给 Steam 启动，{} 秒内未检测到游戏进程；Steam 可能仍在登录、更新或校验文件",
                    STEAM_CONFIRM_TIMEOUT.as_secs()
                )),
            );
            return;
        }
    }
}

fn emit(events: &EventSender, id: &str, state: &str, message: Option<String>) {
    let _ = events.send(WsEvent::LaunchState {
        id: id.to_owned(),
        state: state.to_owned(),
        message,
    });
}

fn new_system() -> System {
    System::new_with_specifics(
        RefreshKind::new().with_processes(ProcessRefreshKind::new().with_exe(UpdateKind::Always)),
    )
}

fn refresh(system: &mut System) {
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        ProcessRefreshKind::new().with_exe(UpdateKind::Always),
    );
}

/// 从形如 `d:\steamlibrary\steamapps\common\<游戏>[\...]` 的路径截出安装根目录。
fn steam_install_root(lowered: &str) -> Option<String> {
    let marker = "\\steamapps\\common\\";
    let start = lowered.find(marker)? + marker.len();
    let rest = &lowered[start..];
    let end = rest.find('\\').unwrap_or(rest.len());
    if end == 0 {
        return None;
    }
    Some(format!("{}\\", &lowered[..start + end]))
}
