// === WebSocket events ===

/// 服务端通过 WebSocket 主动推送的事件。
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum WsEvent {
    /// 前台窗口发生变化。
    ForegroundChanged {
        /// 新的前台窗口信息。
        data: ForegroundInfo,
    },
    /// 有进程启动。
    ProcessStarted {
        /// 新启动进程的基本信息。
        data: ProcessBasic,
    },
    /// 有进程结束。
    ProcessEnded {
        /// 已结束进程的基本信息。
        data: ProcessBasic,
    },
    /// 系统即将挂起（睡眠或休眠）。
    SystemSuspend,
    /// 系统已从挂起状态恢复。
    SystemResume,
    /// 系统正在关机。
    SystemShutdown {
        /// 触发关机的原因描述。
        reason: String,
    },
    /// 系统正在进入睡眠。
    SystemSleep,
    /// 启动器目录扫描完成。
    LauncherCatalogReady {
        /// 完成扫描的目录类别标识。
        kind: String,
    },
    /// 物理鼠标按键的按下状态发生变化。
    ///
    /// 服务端按固定间隔读取异步键状态，仅在状态变化（以及每 10 秒一次）时下发，
    /// 让手机端不必轮询也能知道"PC 侧鼠标此刻是否被按住"。
    InputState {
        /// 左键是否按下。
        left: bool,
        /// 右键是否按下。
        right: bool,
        /// 中键是否按下。
        middle: bool,
    },
    /// 焦点第一次进入 PC 上的输入框。
    ///
    /// 只在"上一次没有焦点、这次有焦点"时下发一次；焦点一直停在同一个输入框里，
    /// 或离开输入框，都不会触发。客户端据此自动弹出键盘面板，不做其他判断。
    FocusInput,
    /// Steam 游戏启动确认状态变化（服务端 `launch_scanner_app` 发起）。
    ///
    /// `state` 取值：`handoff`（已交给 Steam，等待游戏进程出现）、`launched`
    /// （检测到游戏进程或无需确认）、`unconfirmed`（确认窗口内未检测到进程）。
    /// 仅启动请求本身成功后才推送；同步失败仍由请求的 error 响应返回。
    LaunchState {
        /// 目录条目 id（如 `steam:730`）。
        id: String,
        /// 确认阶段状态。
        state: String,
        /// 需要向用户解释的补充说明（目前仅 `unconfirmed` 携带）。
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
}

/// 前台窗口的详细信息。
#[derive(Debug, Clone, Serialize)]
pub struct ForegroundInfo {
    /// 前台窗口所属进程的 PID。
    pub pid: u32,
    /// 前台窗口标题。
    pub title: String,
    /// 前台窗口所属进程的可执行文件路径。
    pub path: Option<String>,
    /// 前台窗口句柄（HWND）的数值形式。
    pub hwnd: usize,
}

/// 进程的基本标识信息。
#[derive(Debug, Clone, Serialize)]
pub struct ProcessBasic {
    /// 进程 PID。
    pub pid: u32,
    /// 进程名。
    pub name: String,
}

