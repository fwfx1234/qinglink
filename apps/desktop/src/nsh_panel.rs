//! Xbox 键唤起的原生面板：在自建置顶 Win32 窗口里嵌入 nsh `AppView`。
//!
//! 面板 TSX 由 `nsh` CLI 预编译为 `nsh-panel/dist/bundle.js`，构建期用 `include_str!`
//! 连同 `dist/capabilities.json` 一起嵌进本二进制，运行时经 `Bundle::source` 加载——
//! host 函数必须显式声明能力，否则 nsh 会拦截 `host.call`；分发时不依赖外部文件。`AppView` 是
//! 宿主窗口的 `WS_CHILD`，消息循环由本模块的模态循环驱动（见 `docs/architecture.md` §4）。
//!
//! 线程约束：窗口与 `AppView` 只在 main 线程创建/销毁；面板要调用服务或结束进程时，
//! 由 [`bridge`] 起后台线程，`host.call` 的回调绝不阻塞引擎线程。`GamepadInput` 是
//! 共享的可复制句柄，模态循环在其空闲间隙轮询手柄并映射成语义事件发给 TSX。
//!
//! 导航模型：nsh 的 View 焦点只由 Tab 移动，方向键默认是滚动，不适合手柄。因此这里
//! 把手柄转成 `nav`（光标移动）/`confirm`（确认）两类 host 事件，由 TSX 维护自绘光标，
//! 与游戏前端一致。Xbox 键进入面板后再次按下即关闭（`previous` 初值含当前键态）。
//!
//! 形态：面板是屏幕右侧的抽屉，显示时从右滑入、关闭时滑回，全程置顶。抢前台只做
//! 单次、非阻塞的尽力尝试（`AllowSetForegroundWindow` + `SetForegroundWindow`），绝不用
//! `AttachThreadInput` 附加到前台线程——那会让 `SetFocus` 跨线程等待，遇到繁忙/挂起的
//! 前台窗口（如同时被 Xbox 键唤起的 Game Bar）时会把主线程挂死。手柄状态由 XInput 全局
//! 读取，与键盘焦点无关，面板置顶即可保证可见与可操作。

pub(crate) mod admin_actions;
pub(crate) mod admin_bridge;
pub(crate) mod bridge;
mod button_edge;
pub(crate) mod games;
pub(crate) mod icon;
mod input_mode;
mod keyboard;
mod launch;
mod launch_watch;
pub(crate) mod media;
mod stick_scroll;
pub(crate) mod system;
pub(crate) mod update;

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use nsh_engine::{HostChannel, JsonValue};
use nsh_platform_windows::windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use nsh_platform_windows::windows::Win32::System::LibraryLoader::GetModuleHandleW;
use nsh_platform_windows::windows::Win32::System::Ole::{OleInitialize, OleUninitialize};
use nsh_platform_windows::windows::Win32::UI::Input::KeyboardAndMouse::SetFocus;
use nsh_platform_windows::windows::Win32::UI::WindowsAndMessaging::{
    ASFW_ANY, AW_HIDE, AW_HOR_NEGATIVE, AW_HOR_POSITIVE, AW_SLIDE, AllowSetForegroundWindow,
    AnimateWindow, CreateWindowExW, DefWindowProcW, DestroyWindow, GetClientRect, GetSystemMetrics,
    HWND_TOPMOST, LoadCursorW, MoveWindow, RegisterClassW, SM_CXSCREEN, SM_CYSCREEN,
    SWP_NOACTIVATE, SetForegroundWindow, SetWindowPos, WM_CLOSE, WM_SIZE, WNDCLASSW,
    WS_CLIPCHILDREN, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
};
use nsh_platform_windows::windows::core::{PCWSTR, w};
use nsh_platform_windows::{AppOptions, AppView, Bundle};

use self::button_edge::ButtonEdge;
use self::stick_scroll::StickScroller;

use crate::gamepad::{
    BUTTON_A, BUTTON_B, BUTTON_DPAD_DOWN, BUTTON_DPAD_LEFT, BUTTON_DPAD_RIGHT, BUTTON_DPAD_UP,
    BUTTON_GUIDE, BUTTON_LB, BUTTON_RB, BUTTON_X, BUTTON_Y, GamepadInput,
};
use crate::service::ServiceClient;
use crate::state::DesktopState;

/// 编译期嵌入的面板 bundle（`nsh build nsh-panel -o nsh-panel/dist` 的产物）。
const PANEL_BUNDLE: &str = include_str!("../nsh-panel/dist/bundle.js");
/// 面板的能力声明。nsh 规定 host 函数必须显式声明；`Bundle::source` 不会自动读取
/// 磁盘上的 capabilities.json，必须随 bundle 一起挂到运行时，否则 `host.call` 全被拦截。
const PANEL_CAPABILITIES: &str = include_str!("../nsh-panel/dist/capabilities.json");

const WINDOW_CLASS: PCWSTR = w!("QingLink.NshPanel");
const WINDOW_TITLE: PCWSTR = w!("QingLink · 手柄面板");

/// 右侧抽屉宽度（比初版加宽 40%，让图标+名称+状态排布更舒展）。
const DRAWER_WIDTH: i32 = 896;
/// 滑入/滑出动画时长（毫秒）。
const SLIDE_MS: u32 = 240;
const ERROR_CLASS_ALREADY_EXISTS: u32 = 1410;

/// 面板窗口当前是否打开：主循环、托盘窗口过程与其他线程只据此判断，不直接碰窗口。
static PANEL_OPEN: AtomicBool = AtomicBool::new(false);
/// 关闭请求：窗口过程、键盘/手柄轮询与后台动作都只置位，统一由主线程 [`tick`] 收口。
static CLOSE_REQUESTED: AtomicBool = AtomicBool::new(false);

thread_local! {
    /// 主线程持有的面板窗口。`AppView` 必须与宿主窗口同线程，因此放 `thread_local`。
    static PANEL: RefCell<Option<Panel>> = const { RefCell::new(None) };
}

/// 面板后台任务：都很短，用 detached 线程即可；关闭面板时任务自然结束。
///
/// 用 `catch_unwind` 兜底：任务 panic 时把原因写进桌面端日志（否则线程静默死亡，
/// 前端只能等到 9 秒超时才知道失败），避免同一类异常反复出现却无从定位。
pub(super) fn spawn_task(task: impl FnOnce() + Send + 'static) {
    let _ = std::thread::Builder::new()
        .name("qinglink-panel-task".into())
        .spawn(move || {
            if std::panic::catch_unwind(std::panic::AssertUnwindSafe(task)).is_err() {
                tracing::error!("面板后台任务内部异常终止");
            }
        });
}

/// 面板是否打开。
pub(crate) fn is_open() -> bool {
    PANEL_OPEN.load(Ordering::SeqCst)
}

/// 请求关闭面板；由窗口过程、键盘 Esc、手柄 Xbox 键以及后台动作调用。
/// 只置位，真正的销毁在主线程 [`tick`] 中完成。
pub(crate) fn request_close() {
    if PANEL_OPEN.load(Ordering::SeqCst) {
        CLOSE_REQUESTED.store(true, Ordering::SeqCst);
    }
}

/// 弹出面板：在主线程创建窗口并登记到线程局部状态后立即返回，不进入模态循环。
///
/// 主循环每一拍调用 [`tick`] 处理面板的手柄/键盘输入与关闭；两扇 nsh 窗口
/// 因此可以同时存在、互不阻塞。
pub fn show(input: GamepadInput, client: ServiceClient, state: Arc<DesktopState>) {
    if PANEL.with(|slot| slot.borrow().is_some()) {
        tracing::debug!("手柄面板已打开，忽略重复唤起");
        return;
    }
    CLOSE_REQUESTED.store(false, Ordering::SeqCst);

    // COM 需在创建视图的线程初始化（nsh 的剪贴板/拖放/WIC 依赖）；Drop 里配对 Uninitialize。
    let com_initialized = unsafe { OleInitialize(None).is_ok() };
    match Panel::create(&client, &state, input, com_initialized) {
        Ok(panel) => {
            tracing::info!("nsh 手柄面板窗口已创建");
            PANEL.with(|slot| *slot.borrow_mut() = Some(panel));
            PANEL_OPEN.store(true, Ordering::SeqCst);
        }
        Err(error) => {
            tracing::error!(%error, "无法创建 nsh 手柄面板");
            if com_initialized {
                unsafe {
                    OleUninitialize();
                }
            }
        }
    }
}

/// 主循环每拍驱动面板：轮询手柄与键盘、处理关闭请求。
///
/// 仅在主线程调用。面板未打开时是空操作；关闭时先滑出动画再销毁窗口。
pub(crate) fn tick() {
    let should_close = PANEL.with(|slot| {
        let mut slot = slot.borrow_mut();
        let Some(panel) = slot.as_mut() else {
            return false;
        };
        let buttons = panel.input.buttons();
        // 物理按钮先稳定采样再取上升沿；摇杆 Y 轴单独走加速度状态机，两者互不干扰。
        let acted = handle_gamepad(buttons, &mut panel.edges, &panel.input, &panel.channel);
        let scrolled = panel
            .scroller
            .tick(panel.input.scroll_direction(), &panel.channel);
        if acted || scrolled {
            input_mode::note_gamepad(&panel.channel);
        }
        keyboard::poll(&panel.channel);
        CLOSE_REQUESTED.swap(false, Ordering::SeqCst)
    });
    if !should_close {
        return;
    }
    let panel = PANEL.with(|slot| slot.borrow_mut().take());
    if let Some(panel) = panel {
        tracing::info!("nsh 手柄面板已关闭");
        panel.close();
        drop(panel);
    }
    PANEL_OPEN.store(false, Ordering::SeqCst);
}

struct Panel {
    hwnd: HWND,
    view: Rc<AppView>,
    channel: HostChannel,
    input: GamepadInput,
    /// 物理按钮稳定采样与上升沿状态，随面板创建/关闭而生灭。
    edges: ButtonEdge,
    /// 摇杆滚动的加速度状态机，随面板创建/关闭而生灭。
    scroller: StickScroller,
    com_initialized: bool,
}

impl Panel {
    fn create(
        client: &ServiceClient,
        state: &Arc<DesktopState>,
        input: GamepadInput,
        com_initialized: bool,
    ) -> anyhow::Result<Self> {
        let instance = HINSTANCE::from(unsafe { GetModuleHandleW(None) }?);
        register_class(instance)?;

        let (width, height, x, y) = drawer_geometry();

        // SAFETY: 类已注册，参数都是本函数构造的有效值；窗口属于调用线程。
        // 先创建为隐藏窗口，再用 AnimateWindow 滑入；WS_POPUP 去掉系统边框交给 TSX 自绘。
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
                WINDOW_CLASS,
                WINDOW_TITLE,
                WS_POPUP | WS_CLIPCHILDREN,
                x,
                y,
                width,
                height,
                None,
                None,
                Some(instance),
                None,
            )
        }?;

        // AppView 是宿主窗口的子窗口；加载失败时销毁宿主窗口一并回收。
        let (view, channel) = match create_view(hwnd, client, state, "quick") {
            Ok(pair) => pair,
            Err(error) => {
                // SAFETY: 窗口刚创建且属于本线程。
                unsafe {
                    let _ = DestroyWindow(hwnd);
                }
                return Err(error);
            }
        };

        // SAFETY: 窗口与子视图都属于本线程。先摆正位置但不显示：SWP_SHOWWINDOW 会让
        // 窗口立刻可见、AnimateWindow 的滑入动画被跳过；改由动画自己完成显示。
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                x,
                y,
                width,
                height,
                SWP_NOACTIVATE,
            );
            focus_panel(hwnd, view.hwnd());
            // 右侧抽屉：从右向左滑入到位（AW_HOR_NEGATIVE = 自右向左）。
            let _ = AnimateWindow(hwnd, SLIDE_MS, AW_SLIDE | AW_HOR_NEGATIVE);
            // AnimateWindow 结束后会设置可见性；再补一次焦点，覆盖动画期间被抢走的情况。
            focus_panel(hwnd, view.hwnd());
        }

        // 面板已显示：后台主动拉一次最新数据推给 TSX，建窗路径不被服务调用阻塞。
        bridge::refresh_on_open(client.clone(), channel.clone());
        keyboard::reset();
        input_mode::reset();
        // 初值含当前键态：唤起面板时仍按着的 Xbox 键必须先松开再按才关闭。
        let edges = ButtonEdge::new(input.buttons());
        Ok(Self {
            hwnd,
            view,
            channel,
            input,
            edges,
            scroller: StickScroller::default(),
            com_initialized,
        })
    }

    /// 关闭时滑回屏幕右缘并隐藏（AW_HIDE + AW_HOR_POSITIVE = 自左向右滑出），
    /// 动画结束再销毁窗口，避免突兀消失。
    fn close(&self) {
        // SAFETY: 窗口属于本线程且仍然有效。
        unsafe {
            let _ = AnimateWindow(self.hwnd, SLIDE_MS, AW_SLIDE | AW_HOR_POSITIVE | AW_HIDE);
        }
    }
}

impl Drop for Panel {
    fn drop(&mut self) {
        // 先停引擎再毁窗：顺序与 nsh 嵌入测试一致，避免子窗口收到引擎的迟到 commit。
        self.view.stop();
        // SAFETY: 窗口由本模块创建且属于本线程；子窗口随父窗口一起销毁。
        unsafe {
            let _ = DestroyWindow(self.hwnd);
        }
        PANEL_OPEN.store(false, Ordering::SeqCst);
        if self.com_initialized {
            // SAFETY: 与创建面板时的 OleInitialize 配对，同在主线程。
            unsafe {
                OleUninitialize();
            }
        }
    }
}

/// 创建 AppView、装配 host 通信、加载 bundle。返回视图与可跨循环使用的通道。
fn create_view(
    host: HWND,
    client: &ServiceClient,
    state: &Arc<DesktopState>,
    mode: &str,
) -> anyhow::Result<(Rc<AppView>, HostChannel)> {
    let (width, height, _, _) = drawer_geometry();
    let options = AppOptions {
        app_id: "com.qinglink.panel".into(),
        title: "QingLink".into(),
        size: (width, height),
        skip_taskbar: true,
        ..AppOptions::default()
    };
    let view = AppView::new(Some(host), options)?;

    let channel = view.host();
    let mut params = bridge::initial_params();
    params.insert("mode".into(), JsonValue::from(mode));
    channel.set_params(params);
    let close: Arc<dyn Fn() + Send + Sync> = Arc::new(request_close);
    bridge::attach_handlers(
        client.clone(),
        Arc::clone(&state.install_state),
        &channel,
        close,
    );

    // bundle.js 在构建期已嵌入；source 期望的是已编译的 JS（TSX 由 nsh CLI 预先编译）。
    // 能力声明随 bundle 显式注入：否则 host.call 会被 nsh 以 ERR_ACCESS_DENIED 拦截。
    let bundle = Bundle::source(PANEL_BUNDLE.to_owned())
        .with_capabilities_json(Some(PANEL_CAPABILITIES))
        .map_err(anyhow::Error::msg)?;
    view.load(bundle.into());

    place_view(view.hwnd(), host);
    Ok((view, channel))
}

/// 把 AppView 子窗口铺满宿主客户区。
fn place_view(view: HWND, host: HWND) {
    let mut rect = nsh_platform_windows::windows::Win32::Foundation::RECT::default();
    // SAFETY: `host` 有效且属于本线程；`rect` 是本栈上的有效缓冲区。
    unsafe {
        if GetClientRect(host, &mut rect).is_ok() {
            let _ = MoveWindow(
                view,
                0,
                0,
                rect.right - rect.left,
                rect.bottom - rect.top,
                true,
            );
        }
    }
}

/// 计算右侧抽屉的 (宽, 高, x, y)：贴屏幕右缘，高度占满整个屏幕。
fn drawer_geometry() -> (i32, i32, i32, i32) {
    // SAFETY: 两个调用都只读取全局度量。
    let (screen_width, screen_height) =
        unsafe { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) };
    let width = DRAWER_WIDTH.min(screen_width);
    let height = screen_height;
    let x = screen_width - width;
    let y = 0;
    (width, height, x, y)
}

/// 尽力把面板设为前台并给 AppView 设键盘焦点。
///
/// 这里刻意不用 `AttachThreadInput`：它会把本线程输入队列附加到当前前台线程，`SetFocus`
/// 随之跨线程同步等待对方处理，一旦前台是繁忙/挂起的系统窗口（例如按 Xbox 键时被同时
/// 唤起的 Game Bar），主线程就会卡死，Windows 随后报 Application Hang。面板是置顶窗，
/// 且手柄输入走 XInput 全局读取、与键盘焦点无关，因此抢前台只需"尽力而为"、绝不阻塞：
/// `AllowSetForegroundWindow` 放开锁定后调用一次 `SetForegroundWindow`，失败也无妨。
fn focus_panel(host: HWND, child: HWND) {
    // SAFETY: `host`/`child` 都是本模块创建、属于本线程的窗口；下列调用均为单次非阻塞请求。
    unsafe {
        let _ = AllowSetForegroundWindow(ASFW_ANY);
        let _ = SetForegroundWindow(host);
        // SetFocus 只作用于本线程的子窗口，不跨线程，不会阻塞。
        let _ = SetFocus(Some(child));
    }
}

/// 手柄按钮的边沿映射成语义 host 事件，交给 TSX 的自绘光标导航系统。
///
/// 所有按钮（含 Xbox）都只认稳定确认后的物理上升沿：`ButtonEdge` 初值含当前键态，
/// 唤起面板时仍按着的 Xbox 键必须先松开再按才能关闭，肩键弹跳也不会穿透状态机。
fn handle_gamepad(
    buttons: u16,
    edges: &mut ButtonEdge,
    input: &GamepadInput,
    channel: &HostChannel,
) -> bool {
    let pressed_mask = edges.update(buttons);
    let pressed = |mask: u16| pressed_mask & mask != 0;
    if pressed(BUTTON_GUIDE) {
        // Xbox 键：面板内再次按下 → 关闭（toggle）。同时锁存 Guide，避免松手前的抖动
        // 或积压事件在面板刚关闭时又触发一次打开。
        tracing::info!("面板内再次按下 Xbox 键，关闭面板");
        input.suppress_guide_until_release();
        request_close();
        return false;
    }
    // 返回是否产生了实质输入，让 tick 统一刷新输入模式图例。
    let mut acted = true;
    if pressed(BUTTON_B) {
        // B：交给 TSX 按页签处理（窗口页关闭窗口，其他页返回）；无响应时仍可关闭面板。
        emit(channel, "back", JsonValue::Null);
    } else if pressed(BUTTON_A) {
        emit(channel, "confirm", JsonValue::Null);
    } else if pressed(BUTTON_X) {
        // X：结束进程专用键，进程页对当前选中项执行 kill_process。
        // 从 A/Enter 确认路径中解耦，避免误触结束进程。
        emit(channel, "request_kill", JsonValue::Null);
    } else if pressed(BUTTON_Y) {
        // Y：进程页切换「用户 / 全部」，其它页忽略。
        emit(channel, "toggle_filter", JsonValue::Null);
    } else if pressed(BUTTON_DPAD_UP) {
        emit_nav(channel, 0, -1);
    } else if pressed(BUTTON_DPAD_DOWN) {
        emit_nav(channel, 0, 1);
    } else if pressed(BUTTON_DPAD_LEFT) || pressed(BUTTON_LB) {
        emit_nav(channel, -1, 0);
    } else if pressed(BUTTON_DPAD_RIGHT) || pressed(BUTTON_RB) {
        emit_nav(channel, 1, 0);
    } else {
        acted = false;
    }
    acted
}

fn emit_nav(channel: &HostChannel, dx: i32, dy: i32) {
    emit(channel, "nav", serde_json::json!({ "dx": dx, "dy": dy }));
}

fn emit(channel: &HostChannel, name: &str, data: JsonValue) {
    if let Err(error) = channel.send(name, data) {
        tracing::warn!(%error, name, "无法把手柄事件送到面板");
    }
}

extern "system" fn window_procedure(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match message {
        WM_SIZE => {
            // 无边框抽屉：子视图在 create 时已铺满，尺寸不变，无需重排。
            let _ = (hwnd, wparam, lparam);
            LRESULT(0)
        }
        WM_CLOSE => {
            request_close();
            LRESULT(0)
        }
        _ => {
            // SAFETY: 其余消息按契约交给默认过程。
            unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
        }
    }
}

fn register_class(instance: HINSTANCE) -> anyhow::Result<()> {
    // SAFETY: 系统箭头光标由系统拥有，无需释放。
    let cursor = unsafe {
        LoadCursorW(
            None,
            nsh_platform_windows::windows::Win32::UI::WindowsAndMessaging::IDC_ARROW,
        )
    }?;
    let class = WNDCLASSW {
        lpfnWndProc: Some(window_procedure),
        hInstance: instance,
        hCursor: cursor,
        lpszClassName: WINDOW_CLASS,
        ..Default::default()
    };
    // SAFETY: `class` 完整初始化；重复注册是可接受的结果。
    if unsafe { RegisterClassW(&class) } == 0 {
        let error = unsafe { nsh_platform_windows::windows::Win32::Foundation::GetLastError() };
        anyhow::ensure!(
            error.0 == ERROR_CLASS_ALREADY_EXISTS,
            "cannot register the nsh panel class (error {})",
            error.0
        );
    }
    Ok(())
}
