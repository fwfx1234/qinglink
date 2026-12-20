//! 启动装配：把数据目录、日志、数据库、桌面状态、托盘与配对提示弹窗拼成一个可运行的桌面端。
//!
//! 这里的调用顺序是契约，见 `docs/architecture.md` §9.1：数据目录 → 日志 →
//! self-check → 等待重启父进程 → 单实例 → 会话检查 → 数据库迁移/注册 →
//! Preferences → ServiceRuntime → 桌面状态 → 托盘 → 配对提示弹窗 → 服务租约。调整顺序必须同步该文档。
//!
//! 启动路径上不允许无期限阻塞（`docs/development.md`）；每次新增启动期 IO 都要
//! 给它一个期限，或者挪出启动路径。

use std::sync::Arc;
use std::time::Instant;

use anyhow::Result;
use qinglink_storage::{
    AppPaths,
    database::{DatabaseService, DatabaseSpec},
};
use qinglink_windows::single_instance::{
    SingleInstance, activate_existing, wait_for_restart_parent,
};
use tokio::sync::mpsc::UnboundedReceiver;

use crate::gamepad::GamepadWatcher;
use crate::input_install;
use crate::logging::{self, LogSystem};
use crate::pairing::{PairingPrompt, PromptEvent};
use crate::preferences::Preferences;
use crate::self_check;
use crate::service::{ServiceClient, ServiceRuntime};
use crate::service_lifecycle::ServiceLifecycleManager;
use crate::startup::StartupOptions;
use crate::startup_trace::trace_step;
use crate::state::{DesktopState, SharedSettings};
use crate::tray::{TrayController, TrayEvent};
use crate::updater::{self, SharedUpdateState};

/// 启动前半程的中间产物：日志、数据库与单实例都已经就位。
struct Environment {
    logs: Arc<LogSystem>,
    database: Arc<DatabaseService>,
    preferences: Preferences,
    debug_logging: bool,
    instance: SingleInstance,
}

/// 装配完成、可以进入主循环的桌面端。
pub struct Desktop {
    /// 日志系统；退出序列里最后显式 drop 它。
    pub logs: Arc<LogSystem>,
    /// 桌面端共享状态（设置镜像、安装状态、更新状态）。
    pub state: Arc<DesktopState>,
    /// 服务通道客户端；主循环只用它读状态。
    pub client: ServiceClient,
    /// 托盘控制器；创建失败时为 `None`，界面退回 Xbox 键面板。
    pub tray: Option<TrayController>,
    /// 托盘事件通道。
    pub tray_rx: UnboundedReceiver<TrayEvent>,
    /// 配对提示弹窗；创建失败时为 `None`，配对码退回面板。
    pub prompt: Option<PairingPrompt>,
    /// 弹窗事件通道（取消失败、用户关闭窗口）。
    pub prompt_rx: UnboundedReceiver<PromptEvent>,
    /// 手柄 Xbox 键监听；创建失败时为 `None`，快捷键不可用但不影响其它功能。
    pub gamepad: Option<GamepadWatcher>,
    /// 单实例互斥体；必须持有到进程结束。
    pub instance: SingleInstance,
    /// 服务租约线程。
    pub lifecycle: ServiceLifecycleManager,
    /// 服务 IPC 传输。
    pub runtime: ServiceRuntime,
    /// 桌面端自己的数据库。
    pub database: Arc<DatabaseService>,
    /// 是否已经请求过面板兜底，主循环用它避免重复唤起。
    pub panel_fallback_opened: bool,
}

/// 执行启动序列，返回可进入主循环的桌面端。
///
/// 返回 `None` 表示这次启动不该继续：已有实例在运行（已激活对方），或某个
/// 先于装配执行的诊断命令已经完成。
pub fn start(options: &StartupOptions, started_at: Instant) -> Result<Option<Desktop>> {
    let Some(environment) = prepare(options, started_at)? else {
        return Ok(None);
    };
    assemble(environment, options, started_at).map(Some)
}

/// 数据目录、日志、诊断、重启等待、单实例、会话、数据库与设置。
fn prepare(options: &StartupOptions, started_at: Instant) -> Result<Option<Environment>> {
    let paths = AppPaths::resolve()?;
    trace_step(started_at, "data directory resolved");

    // Install the console layer before opening SQLite. This keeps
    // `cargo run` useful when a later startup step fails, while the same
    // records continue to be written to the rotating log file.
    let log_level_from_environment = logging::level_override_from_environment().is_some();
    let logs = Arc::new(LogSystem::initialize(&paths, log_level_from_environment)?);
    trace_step(started_at, "logs initialised");

    // Diagnostics run before any subsystem is started, so they work while the
    // application is already running and cannot fail for unrelated reasons.
    if options.self_check {
        trace_step(started_at, "running the self check");
        self_check::run(&paths)?;
        return Ok(None);
    }

    // A restart replacement must wait before claiming the instance. A normal
    // second launch is checked before database/service/tray initialization so it
    // only signals the owner and exits.
    if let Some(parent) = options.restart_parent {
        wait_for_restart_parent(parent)?;
        trace_step(started_at, "restart parent exited");
    }
    let Some(instance) = SingleInstance::acquire()? else {
        tracing::info!("已有实例在运行，激活并退出");
        activate_existing()?;
        return Ok(None);
    };
    trace_step(started_at, "single instance acquired");
    qinglink_windows::session::ensure_supported()?;
    trace_step(started_at, "session checked");

    let database = Arc::new(DatabaseService::new(paths.clone()));
    database.migrate_application_database()?;
    trace_step(started_at, "application database migrated");
    database.register_database(DatabaseSpec::app("qinglink/data", "qinglink.db"))?;
    trace_step(started_at, "application database registered");

    let preferences = Preferences::new(Arc::clone(&database));
    // An explicit environment override wins, so a developer can always force
    // detail from the shell without touching persisted settings.
    let debug_logging = if log_level_from_environment {
        true
    } else {
        preferences.debug_logging()
    };
    if !log_level_from_environment {
        logs.set_debug(debug_logging);
    }
    // 保持唤醒由服务进程统一持有，桌面端不再从偏好恢复自己的运行期请求。
    trace_step(started_at, "preferences loaded");

    tracing::info!(
        version = qinglink_version::VERSION,
        startup = options.startup,
        debug_logging,
        data_dir = %paths.data_dir().display(),
        integrity = %qinglink_windows::integrity::current_integrity_name(),
        shell_integrity = %qinglink_windows::integrity::shell_integrity_name(),
        "QingLink 桌面端启动"
    );

    Ok(Some(Environment {
        logs,
        database,
        preferences,
        debug_logging,
        instance,
    }))
}

/// 服务通道、桌面状态、托盘与服务租约。
fn assemble(
    environment: Environment,
    options: &StartupOptions,
    started_at: Instant,
) -> Result<Desktop> {
    // --- Service transport -------------------------------------------------
    let runtime = ServiceRuntime::start();
    let client = runtime.client();
    trace_step(started_at, "service transport started");

    // --- Settings ----------------------------------------------------------
    let settings = Arc::new(SharedSettings::default());
    let autostart = qinglink_windows::autostart::is_enabled().unwrap_or(false);
    // 保持唤醒的初始值为 false：真实状态由服务快照带回后写入镜像，
    // 桌面端不再自己持有 `SetThreadExecutionState` 请求或跨重启恢复它。
    let gamepad_panel = environment.preferences.gamepad_panel_enabled();
    settings.set(autostart, false, environment.debug_logging, gamepad_panel);

    // --- Secure-input install state ---------------------------------------
    let install_state = input_install::shared_state();
    trace_step(started_at, "install state probing started");

    // --- Desktop state -----------------------------------------------------
    // nsh 面板是唯一界面：设置镜像、安装状态与更新状态由桌面端直接持有。
    let update = SharedUpdateState::default();
    // 自更新后的新进程先消费结果文件：失败原因写入更新状态供管理窗口展示，
    // 并跳过本次自动检查，避免检查立刻把错误提示冲掉。
    let update_failed =
        updater::self_update::consume_update_result(&update, options.update_result.as_ref());
    let state = Arc::new(DesktopState::new(
        settings,
        install_state,
        Arc::clone(&environment.logs),
        environment.preferences.clone(),
        update,
    ));
    trace_step(started_at, "desktop state assembled");
    if !update_failed {
        // 后台自动检查更新：失败只影响更新状态，不阻断桌面端启动。
        crate::nsh_panel::update::auto_check(Arc::clone(&state));
    }

    // --- Tray --------------------------------------------------------------
    let (tray, tray_rx, panel_fallback_opened) = create_tray(false, started_at);

    // --- Pairing prompt ----------------------------------------------------
    let (prompt, prompt_rx) = create_prompt(started_at);

    // --- Gamepad (Xbox key) ------------------------------------------------
    let gamepad = create_gamepad(started_at);

    // --- Service lifecycle -------------------------------------------------
    let mut lifecycle = ServiceLifecycleManager::new();
    lifecycle.start(options.startup);
    trace_step(started_at, "service lease thread started");

    tracing::info!("QingLink 已就绪（nsh 面板就绪，按 Xbox 键唤起）");
    trace_step(started_at, "entering the main loop");

    Ok(Desktop {
        logs: environment.logs,
        state,
        client,
        tray,
        tray_rx,
        prompt,
        prompt_rx,
        gamepad,
        instance: environment.instance,
        lifecycle,
        runtime,
        database: environment.database,
        panel_fallback_opened,
    })
}

/// 创建配对提示窗口；失败时记录警告并继续启动。
///
/// 与本文件其它启动步骤一样，这里不允许无期限阻塞：建窗只是几个 Win32 调用。
/// 失败不是硬错误，但没有窗口就没有桌面端 PIN 展示入口，配对请求会按 60 秒超时。
fn create_prompt(started_at: Instant) -> (Option<PairingPrompt>, UnboundedReceiver<PromptEvent>) {
    match PairingPrompt::create() {
        Ok((prompt, receiver)) => {
            trace_step(started_at, "pairing prompt created");
            (Some(prompt), receiver)
        }
        Err(error) => {
            tracing::warn!(%error, "配对提示窗口创建失败，桌面端无法显示配对码");
            let (_, receiver) = tokio::sync::mpsc::unbounded_channel();
            (None, receiver)
        }
    }
}

/// 启动手柄 Xbox 键监听；失败时降级为"快捷键不可用"，不影响桌面端启动。
///
/// 与建窗一样没有阻断性的 IO：动态解析 XInput 并起一个轮询线程。
fn create_gamepad(started_at: Instant) -> Option<GamepadWatcher> {
    match GamepadWatcher::start() {
        Ok(watcher) => {
            trace_step(started_at, "gamepad watcher started");
            Some(watcher)
        }
        Err(error) => {
            tracing::warn!(%error, "手柄监听不可用，Xbox 键睡眠快捷键已禁用");
            None
        }
    }
}

/// 创建托盘图标，并在 shell 永久拒绝时提示改用 Xbox 键面板。
///
/// 返回值里的布尔量表示"已经提示过兜底"：主循环的重试逻辑用它避免重复提示。
fn create_tray(
    keep_awake: bool,
    started_at: Instant,
) -> (Option<TrayController>, UnboundedReceiver<TrayEvent>, bool) {
    let (tray, tray_rx) = match TrayController::create(keep_awake) {
        Ok((tray, receiver)) => (Some(tray), receiver),
        Err(error) => {
            // 托盘只是快捷入口，面板仍可用 Xbox 键唤起。
            tracing::error!(%error, "托盘图标创建失败，请按 Xbox 键唤起面板");
            let (_, receiver) = tokio::sync::mpsc::unbounded_channel();
            (None, receiver)
        }
    };
    trace_step(started_at, "tray registration attempted");
    // Explorer 尚未就绪造成的短暂拒绝由托盘控制器定时重试；完整性级别不匹配这类
    // shell 永远不会接受的拒绝立即报告，并提示用户改用 Xbox 键面板，不空耗重试预算。
    let mut panel_fallback_opened = false;
    if tray
        .as_ref()
        .is_some_and(|tray| tray.registration().is_blocked())
    {
        panel_fallback_opened = true;
        tracing::error!("通知区域不可用（完整性级别不匹配），请按 Xbox 键唤起面板");
    } else if tray.is_none() {
        panel_fallback_opened = true;
        tracing::error!("通知区域不可用，请按 Xbox 键唤起面板");
    }
    (tray, tray_rx, panel_fallback_opened)
}
