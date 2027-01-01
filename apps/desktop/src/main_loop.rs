//! 主循环：托盘事件、配对弹窗、状态同步与消息泵。
//!
//! 循环体必须留在 main 线程：托盘窗口只允许同线程创建/销毁，Windows 消息队列
//! 属于这个线程。保持唤醒已改由服务进程统一持有，主循环只按服务快照同步托盘
//! 勾选。改动前请先读
//! `docs/architecture.md` 第 4 节。

use std::sync::Arc;
use std::sync::mpsc::{Receiver, Sender, TryRecvError};
use std::time::{Duration, Instant};

use qinglink_protocol::service_ipc::DesktopCommand;
use qinglink_windows::single_instance::SingleInstance;
use tokio::sync::mpsc::UnboundedReceiver;

use crate::bootstrap::Desktop;
use crate::exit::{self, ExitRequest};
use crate::gamepad::GamepadWatcher;
use crate::input_install;
use crate::pairing::{self, PairingPrompt, PromptEvent};
use crate::service::ServiceClient;
use crate::state::DesktopState;
use crate::tray::{
    TrayAction, TrayController, TrayEvent, TrayNotice, TrayNoticeLevel, TrayRetryResult, TrayStatus,
};

/// Main-loop period: drives the Windows message pump and status sync.
const TICK: Duration = Duration::from_millis(50);

/// How often the tray tooltip is compared against the service state.
const TOOLTIP_INTERVAL: Duration = Duration::from_millis(500);

/// 主循环借用的运行态。
struct Loop<'a> {
    tray_rx: &'a mut UnboundedReceiver<TrayEvent>,
    tray: &'a mut Option<TrayController>,
    prompt: &'a mut Option<PairingPrompt>,
    prompt_rx: &'a mut UnboundedReceiver<PromptEvent>,
    gamepad: &'a mut Option<GamepadWatcher>,
    instance: &'a SingleInstance,
    state: &'a Arc<DesktopState>,
    client: &'a ServiceClient,
    /// 是否已经提示过面板兜底，避免重复唤起。
    panel_fallback_opened: &'a mut bool,
    /// 下一次同步托盘 tooltip 的时刻。
    next_tooltip: Instant,
    /// 主循环结束的原因；由托盘事件写入。
    exit_request: Option<ExitRequest>,
    /// 托盘「保持唤醒」当前勾选值，用于按服务快照做变化同步。
    tray_keep_awake: bool,
    /// 后台线程向主循环投递的通知；托盘气泡只能在 main 线程弹。
    notice_tx: Sender<TrayNotice>,
    notice_rx: Receiver<TrayNotice>,
}

/// 跑主循环，返回退出原因。
///
/// 循环只在托盘事件要求退出时结束；退出序列见 [`crate::exit`]。
pub fn run(desktop: &mut Desktop) -> ExitRequest {
    let Desktop {
        tray_rx,
        tray,
        prompt,
        prompt_rx,
        gamepad,
        instance,
        state,
        client,
        panel_fallback_opened,
        ..
    } = desktop;
    let (notice_tx, notice_rx) = std::sync::mpsc::channel();
    let mut state = Loop {
        tray_rx,
        tray,
        prompt,
        prompt_rx,
        gamepad,
        instance,
        state,
        client,
        panel_fallback_opened,
        next_tooltip: Instant::now(),
        exit_request: None,
        tray_keep_awake: false,
        notice_tx,
        notice_rx,
    };

    loop {
        state.drain_notices();
        state.drain_tray_events();
        state.drain_prompt_events();
        state.drain_gamepad_events();

        // 两扇 nsh 窗口共用一个消息泵：先派发本拍到达的窗口消息（关闭/缩放/托盘点击），
        // 再驱动面板输入与窗口关闭，因此手柄面板与管理窗口可以同时存在。
        pump_messages();
        crate::nsh_panel::tick();
        crate::nsh_admin::tick();
        if crate::nsh_admin::take_exit_requested() {
            tracing::info!("管理窗口请求退出桌面端");
            state.exit_request = Some(ExitRequest::Quit);
        }

        if let Some(request) = state.exit_request {
            exit::prepare(request);
            return request;
        }

        state.sync_tray_status();
        state.sync_pairing_prompt();
        state.surface_activation();
        // 有 nsh 窗口打开时提高消息泵频率，保证手柄/键盘/鼠标与窗口缩放跟手。
        let tick = if crate::nsh_panel::is_open() || crate::nsh_admin::is_open() {
            Duration::from_millis(8)
        } else {
            TICK
        };
        std::thread::sleep(tick);
    }
}

impl Loop<'_> {
    /// 把一条通知排给主循环：托盘气泡必须在 main 线程弹，后台线程经此回报结果。
    fn push_notice(&self, notice: TrayNotice) {
        if self.notice_tx.send(notice).is_err() {
            tracing::warn!("主循环通知通道已关闭，丢弃托盘通知");
        }
    }

    /// 排空后台线程送来的通知并显示在主线程创建的托盘图标上。
    fn drain_notices(&mut self) {
        loop {
            match self.notice_rx.try_recv() {
                Ok(notice) => {
                    if let Some(tray) = self.tray.as_ref() {
                        tray.notify(notice.level, &notice.title, &notice.body);
                    } else {
                        tracing::warn!(
                            title = %notice.title,
                            body = %notice.body,
                            "托盘不可用，无法显示通知"
                        );
                    }
                }
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => break,
            }
        }
    }

    /// 唤起 nsh 面板。手柄句柄与客户端都在主循环里，模态面板必须在 main 线程打开。
    fn open_panel(&mut self) -> Result<(), String> {
        let Some(watcher) = self.gamepad.as_mut() else {
            return Err("手柄支持不可用".into());
        };
        let input = watcher.input();
        let client = self.client.clone();
        crate::nsh_panel::show(input, client, Arc::clone(&self.state));
        if let Some(watcher) = self.gamepad.as_mut() {
            watcher.clear_pending();
        }
        Ok(())
    }

    /// Tray actions and shell lifecycle events.
    fn drain_tray_events(&mut self) {
        while let Ok(event) = self.tray_rx.try_recv() {
            match event {
                TrayEvent::RetryRegistration => self.retry_registration(),
                TrayEvent::TaskbarCreated => self.taskbar_created(),
                TrayEvent::Action(action) => self.run_tray_action(action),
            }
        }
    }

    /// 重试注册；预算耗尽或仍被永久拒绝时改用 nsh 面板兜底。
    fn retry_registration(&mut self) {
        let Some(controller) = self.tray.as_mut() else {
            return;
        };
        let result = controller.retry_registration(false);
        // `Blocked` is reached when a shell that refused the icon
        // for an integrity mismatch is restarted and still does
        // not sit at our level; the fallback applies just as it
        // does when the retry budget runs out.
        if matches!(
            result,
            TrayRetryResult::Blocked | TrayRetryResult::Exhausted
        ) && !*self.panel_fallback_opened
        {
            *self.panel_fallback_opened = true;
            tracing::error!(?result, "托盘仍不可用（重试已停止），改为唤起 nsh 面板");
            if let Err(error) = self.open_panel() {
                tracing::error!(%error, "托盘不可用且面板唤起失败");
            }
        }
    }

    /// Explorer 重启后重新注册图标，并解除"永久拒绝"状态。
    fn taskbar_created(&mut self) {
        let Some(controller) = self.tray.as_mut() else {
            return;
        };
        let result = controller.retry_registration(true);
        tracing::info!(?result, "检测到通知区域重建，重新注册托盘图标");
    }

    /// 配对提示弹窗：手机发起配对时出现，配对完成 / 超时 / 取消 / 锁屏 / 服务断开
    /// 时消失。窗口不自己判断结局，只跟随 `pending_pairing` 这一份事实。
    fn sync_pairing_prompt(&mut self) {
        let Some(prompt) = self.prompt.as_mut() else {
            return;
        };
        prompt.sync(self.client.pending_pairing());
    }

    /// 弹窗事件：取消请求要落到服务上，但只能在后台线程里等答复。
    fn drain_prompt_events(&mut self) {
        while let Ok(event) = self.prompt_rx.try_recv() {
            match event {
                PromptEvent::CancelRequested { request_id } => {
                    self.start_pairing_cancel(request_id)
                }
                PromptEvent::Dismissed { request_id } => {
                    if let Some(prompt) = self.prompt.as_mut() {
                        prompt.dismiss(&request_id);
                    }
                }
                PromptEvent::CancelFinished {
                    request_id,
                    outcome,
                } => self.finish_pairing_cancel(&request_id, outcome),
            }
        }
    }

    /// 手柄 Xbox 键：唤起原生面板（睡眠 / 启动 / 关闭游戏）。
    ///
    /// 面板是模态的，自带消息循环并在其中读手柄；返回前这条线程的主循环暂停，
    /// 托盘与配对事件不处理，属于用户正在操作的正常停顿。面板内部的服务调用与
    /// 进程结束都由 nsh_panel 的桥接层放到后台线程，不在 main 线程做阻塞 IO。
    /// 管理服务里的手柄窗口开关关闭时，仍排空事件以消费上升沿，但不唤起面板。
    fn drain_gamepad_events(&mut self) {
        if !self.state.settings.gamepad_panel() {
            if let Some(watcher) = self.gamepad.as_mut() {
                let _ = watcher.drain();
            }
            return;
        }
        let Some(watcher) = self.gamepad.as_mut() else {
            return;
        };
        if watcher.drain() && !crate::nsh_panel::is_open() {
            tracing::info!("手柄 Xbox 键按下，唤起手柄面板");
            // 先取出 Copy 句柄再调用，避免对 self.gamepad 的双重借用。
            let input = watcher.input();
            let client = self.client.clone();
            crate::nsh_panel::show(input, client, Arc::clone(&self.state));
            // 唤起那一下 Xbox 键的上升沿已经消费；锁存到物理松开，避免主循环下一拍
            // 又把它当成第二次按下（关闭面板）。
            watcher.clear_pending();
        }
    }

    /// 把取消请求交给服务；答复由同一个事件通道送回主循环。
    ///
    /// 不能在主循环里等：Windows 消息泵就在这条线程上，一次网络往返会把托盘和弹窗
    /// 一起冻住。实际调用因此跑在专用线程上，主循环继续按 50ms 节拍转。
    fn start_pairing_cancel(&mut self, request_id: String) {
        let Some(prompt) = self.prompt.as_ref() else {
            return;
        };
        if let Err(error) = pairing::spawn_cancel(self.client.clone(), prompt.sender(), request_id)
        {
            tracing::error!(%error, "无法启动配对取消线程");
            if let Some(prompt) = self.prompt.as_mut() {
                prompt.cancel_failed();
            }
        }
    }

    /// 取消的结论：成功就收起弹窗，失败就把按钮交还给用户并给出原因。
    fn finish_pairing_cancel(&mut self, request_id: &str, outcome: Result<(), String>) {
        match outcome {
            Ok(()) => {
                if let Some(prompt) = self.prompt.as_mut() {
                    prompt.cancel_succeeded(request_id);
                }
                tracing::info!(request_id, "已取消配对请求");
            }
            Err(message) => {
                if let Some(prompt) = self.prompt.as_mut() {
                    prompt.cancel_failed();
                }
                tracing::warn!(request_id, %message, "取消配对请求失败");
            }
        }
    }

    /// 托盘菜单动作。
    fn run_tray_action(&mut self, action: TrayAction) {
        match action {
            TrayAction::OpenUi => {
                if let Err(error) = self.open_panel() {
                    tracing::error!(%error, "无法打开面板");
                    self.push_notice(TrayNotice::new(
                        TrayNoticeLevel::Error,
                        "无法打开手柄面板",
                        error,
                    ));
                }
            }
            TrayAction::OpenAdmin => {
                // 管理窗口非模态：创建后立即返回，主循环继续泵消息与手柄，因此手柄面板
                // 可以同时打开；两扇窗口的关闭请求统一在主循环下一拍处理。
                crate::nsh_admin::show(self.client.clone(), Arc::clone(self.state));
            }
            TrayAction::RestartService => restart_service(self.state, self.notice_tx.clone()),
            TrayAction::ToggleKeepAwake => {
                let enabled = !self.state.settings.keep_awake();
                // 开关由服务进程统一持有。管道调用可能要等服务应答，放到后台线程，
                // 不阻塞 main 线程的消息泵；成功后用回包刷新本地镜像，下一次服务
                // 快照还会再校准（手机端看到的也是这一份状态）。
                let client = self.client.clone();
                let settings = Arc::clone(&self.state.settings);
                let notices = self.notice_tx.clone();
                std::thread::spawn(move || {
                    match client.call_blocking(
                        DesktopCommand::SetKeepAwake { enabled },
                        Duration::from_secs(3),
                    ) {
                        Ok(value) => {
                            let applied = value.as_bool().unwrap_or(enabled);
                            settings.set_keep_awake(applied);
                            tracing::info!(applied, "托盘切换保持唤醒");
                            let (title, body, level) = if applied != enabled {
                                (
                                    "保持唤醒设置未生效",
                                    format!(
                                        "请求{}保持唤醒，但服务仍处于{}状态；请稍后重试或检查服务状态",
                                        if enabled { "开启" } else { "关闭" },
                                        if applied { "开启" } else { "关闭" },
                                    ),
                                    TrayNoticeLevel::Warning,
                                )
                            } else {
                                (
                                    "保持唤醒",
                                    String::from(if applied {
                                        "已开启：系统不会自动进入睡眠"
                                    } else {
                                        "已关闭：系统按电源计划睡眠"
                                    }),
                                    TrayNoticeLevel::Info,
                                )
                            };
                            let _ = notices.send(TrayNotice::new(level, title, body));
                        }
                        Err(error) => {
                            tracing::error!(%error, "设置保持唤醒失败");
                            let _ = notices.send(TrayNotice::new(
                                TrayNoticeLevel::Error,
                                "设置保持唤醒失败",
                                format!(
                                    "无法{}保持唤醒：{error}",
                                    if enabled { "开启" } else { "关闭" }
                                ),
                            ));
                        }
                    }
                });
            }
            TrayAction::Exit => {
                tracing::info!("托盘请求退出");
                self.exit_request = Some(ExitRequest::Quit);
            }
        }
    }

    /// 托盘 tooltip 与「保持唤醒」勾选的状态同步，按固定间隔节流。
    fn sync_tray_status(&mut self) {
        if Instant::now() >= self.next_tooltip {
            if let Some(tray) = self.tray.as_ref() {
                let status = self.client.status();
                tray.set_status(&TrayStatus {
                    service_running: status.connected && status.network_ready,
                    service_error: status.last_error,
                });
                let keep_awake = self.state.settings.keep_awake();
                if keep_awake != self.tray_keep_awake {
                    tray.set_keep_awake(keep_awake);
                    self.tray_keep_awake = keep_awake;
                }
            }
            self.next_tooltip = Instant::now() + TOOLTIP_INTERVAL;
        }
    }

    /// Another launch asked us to surface the interface.
    fn surface_activation(&mut self) {
        if self.instance.take_activation() {
            tracing::info!("其他实例请求激活，唤起 nsh 面板");
            if let Err(error) = self.open_panel() {
                tracing::error!(%error, "无法打开面板");
                self.push_notice(TrayNotice::new(
                    TrayNoticeLevel::Error,
                    "无法打开手柄面板",
                    error,
                ));
            }
        }
    }
}

/// 从托盘重启 Windows 服务。提权动作由安全输入子系统完成，结论经 main 线程弹托盘气泡。
fn restart_service(state: &Arc<DesktopState>, notices: Sender<TrayNotice>) {
    tracing::info!("托盘请求重启服务");
    let shared = Arc::clone(&state.install_state);
    {
        let Ok(mut install) = shared.lock() else {
            tracing::error!("服务安装状态锁不可用，无法重启服务");
            let _ = notices.send(TrayNotice::new(
                TrayNoticeLevel::Error,
                "重启服务失败",
                "服务状态暂不可用，请稍后重试",
            ));
            return;
        };
        if install.busy {
            tracing::info!("已有服务操作在执行，忽略重复请求");
            let _ = notices.send(TrayNotice::new(
                TrayNoticeLevel::Warning,
                "已有服务操作在执行",
                "请等待当前操作完成后再重启服务",
            ));
            return;
        }
        install.busy = true;
        install.result_message = Some("正在重启服务…".into());
    }
    let _ = notices.send(TrayNotice::new(
        TrayNoticeLevel::Info,
        "正在重启服务",
        "请在管理员授权（UAC）窗口确认",
    ));
    std::thread::spawn(move || {
        let result = input_install::restart_service_elevated();
        input_install::refresh(&shared);
        let (message, notice) = match result {
            Ok(message) => (
                message.clone(),
                TrayNotice::new(TrayNoticeLevel::Info, "服务已重启", message),
            ),
            Err(error) => {
                let detail = format!("重启服务失败：{error:#}");
                let notice =
                    TrayNotice::new(TrayNoticeLevel::Error, "重启服务失败", detail.clone());
                (detail, notice)
            }
        };
        if let Ok(mut install) = shared.lock() {
            install.busy = false;
            install.result_message = Some(message);
        }
        let _ = notices.send(notice);
    });
}

/// Drain the current thread's Windows message queue.
///
/// The tray icon lives on a hidden top-level window, so its callbacks (click,
/// menu command, shell restart) and registration timer only arrive while this
/// thread pumps messages. It must run on every iteration of the main loop.
fn pump_messages() {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::WindowsAndMessaging::{
            DispatchMessageW, MSG, PM_REMOVE, PeekMessageW, TranslateMessage,
        };
        let mut message = MSG::default();
        // SAFETY: the queue belongs to this thread; `MSG` is fully initialized
        // and the retrieved message is dispatched before `message` is reused.
        unsafe {
            while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        }
    }
}
