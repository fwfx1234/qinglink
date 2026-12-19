//! 托盘打开的完整 nsh 管理窗口，承接原浏览器管理端的集中管理功能。
//!
//! 与 Xbox 键唤起的快捷面板共用同一份 bundle 和 host handler，但窗口形态不同：
//! 它是普通可最小化/缩放窗口，鼠标键盘操作。窗口在主线程创建后立即返回，消息与
//! 关闭由主循环 [`tick`] 统一推进，因此可与手柄面板同时打开、互不阻塞。
//! 左键点击托盘图标与右键菜单「打开管理窗口」都调用 [`show`]；窗口已打开时由
//! [`focus_existing`] 带到前台，不再排队第二个打开请求。

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use nsh_engine::JsonValue;
use nsh_platform_windows::windows::Win32::Foundation::{
    HINSTANCE, HWND, LPARAM, LRESULT, RECT, WPARAM,
};
use nsh_platform_windows::windows::Win32::System::LibraryLoader::GetModuleHandleW;
use nsh_platform_windows::windows::Win32::System::Ole::{OleInitialize, OleUninitialize};
use nsh_platform_windows::windows::Win32::UI::Input::KeyboardAndMouse::SetFocus;
use nsh_platform_windows::windows::Win32::UI::WindowsAndMessaging::{
    ASFW_ANY, AllowSetForegroundWindow, CreateWindowExW, DefWindowProcW, DestroyWindow, GW_CHILD,
    GetClientRect, GetSystemMetrics, GetWindow, IDC_ARROW, LoadCursorW, MoveWindow, RegisterClassW,
    SM_CXSCREEN, SM_CYSCREEN, SW_RESTORE, SW_SHOW, SetForegroundWindow, ShowWindow, WM_CLOSE,
    WM_SIZE, WNDCLASSW, WS_CLIPCHILDREN, WS_EX_APPWINDOW, WS_OVERLAPPEDWINDOW,
};
use nsh_platform_windows::windows::core::{PCWSTR, w};
use nsh_platform_windows::{AppOptions, AppView, Bundle};

use crate::service::ServiceClient;
use crate::state::DesktopState;

const ADMIN_BUNDLE: &str = include_str!("../nsh-panel/dist/bundle.js");
const ADMIN_CAPABILITIES: &str = include_str!("../nsh-panel/dist/capabilities.json");

const WINDOW_CLASS: PCWSTR = w!("QingLink.NshAdmin");
const WINDOW_TITLE: PCWSTR = w!("QingLink 管理");
const ERROR_CLASS_ALREADY_EXISTS: u32 = 1410;

/// 管理窗口当前是否打开（主循环、托盘窗口过程读取）。
static ADMIN_OPEN: AtomicBool = AtomicBool::new(false);
/// 关闭请求：窗口过程与后台动作只置位，主线程 [`tick`] 统一销毁窗口。
static CLOSE_REQUESTED: AtomicBool = AtomicBool::new(false);
/// 管理窗口里点了「退出桌面端」：主循环在下一拍读取并收尾退出。
static EXIT_REQUESTED: AtomicBool = AtomicBool::new(false);

thread_local! {
    /// 主线程持有的管理窗口。`AppView` 必须与宿主窗口同线程，因此放 `thread_local`。
    static ADMIN_WINDOW: RefCell<Option<AdminWindow>> = const { RefCell::new(None) };
}

/// 请求关闭管理窗口；重复请求直接丢弃。
pub(crate) fn request_close() {
    if ADMIN_OPEN.load(Ordering::SeqCst) {
        CLOSE_REQUESTED.store(true, Ordering::SeqCst);
    }
}

/// 请求关闭管理窗口并退出桌面端（由主循环在窗口关闭后读取）。
pub(crate) fn request_exit() {
    EXIT_REQUESTED.store(true, Ordering::SeqCst);
    request_close();
}

/// 主循环在管理窗口关闭后取走退出请求，取一次后清零。
pub(crate) fn take_exit_requested() -> bool {
    EXIT_REQUESTED.swap(false, Ordering::SeqCst)
}

/// 管理窗口当前是否打开（托盘点击据此决定带到前台还是打开新窗口）。
pub(crate) fn is_open() -> bool {
    ADMIN_OPEN.load(Ordering::SeqCst)
}

/// 把已打开的管理窗口恢复到前台并给内容视图焦点。
///
/// 由托盘窗口过程在主线程的消息泵里调用；窗口不存在时静默返回。
pub(crate) fn focus_existing() {
    ADMIN_WINDOW.with(|slot| {
        let slot = slot.borrow();
        let Some(window) = slot.as_ref() else {
            return;
        };
        // SAFETY: 窗口属于本线程且仍然有效；恢复/置前/设焦点都是单次非阻塞请求。
        unsafe {
            let _ = ShowWindow(window.hwnd, SW_RESTORE);
            let _ = AllowSetForegroundWindow(ASFW_ANY);
            let _ = SetForegroundWindow(window.hwnd);
            if let Ok(child) = GetWindow(window.hwnd, GW_CHILD) {
                let _ = SetFocus(Some(child));
            }
        }
    });
}

/// 打开管理窗口。已打开时把现有窗口带到前台；创建后立即返回，不阻塞主循环。
pub fn show(client: ServiceClient, state: Arc<DesktopState>) {
    if ADMIN_WINDOW.with(|slot| slot.borrow().is_some()) {
        tracing::debug!("管理窗口已打开，带到前台");
        focus_existing();
        return;
    }
    let com_initialized = unsafe { OleInitialize(None).is_ok() };
    match AdminWindow::create(&client, &state, com_initialized) {
        Ok(window) => {
            tracing::info!("nsh 管理窗口已打开");
            ADMIN_WINDOW.with(|slot| *slot.borrow_mut() = Some(window));
            ADMIN_OPEN.store(true, Ordering::SeqCst);
        }
        Err(error) => {
            tracing::error!(%error, "无法创建 nsh 管理窗口");
            if com_initialized {
                // SAFETY: 与本次 OleInitialize 配对，同在主线程。
                unsafe {
                    OleUninitialize();
                }
            }
        }
    }
}

/// 主循环每拍处理管理窗口的关闭请求（仅在主线程调用）。
pub(crate) fn tick() {
    if !CLOSE_REQUESTED.swap(false, Ordering::SeqCst) {
        return;
    }
    let window = ADMIN_WINDOW.with(|slot| slot.borrow_mut().take());
    if let Some(window) = window {
        tracing::info!("nsh 管理窗口已关闭");
        drop(window);
    }
    ADMIN_OPEN.store(false, Ordering::SeqCst);
}

struct AdminWindow {
    hwnd: HWND,
    view: Rc<AppView>,
    com_initialized: bool,
}

impl AdminWindow {
    fn create(
        client: &ServiceClient,
        state: &Arc<DesktopState>,
        com_initialized: bool,
    ) -> anyhow::Result<Self> {
        let instance = HINSTANCE::from(unsafe { GetModuleHandleW(None) }?);
        register_class(instance)?;
        let (width, height, x, y) = geometry();
        // SAFETY: 类已注册，参数均为本函数构造的有效值；窗口属于调用线程。
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_APPWINDOW,
                WINDOW_CLASS,
                WINDOW_TITLE,
                WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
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
        let view = match create_view(hwnd, client, state) {
            Ok(view) => view,
            Err(error) => {
                // SAFETY: 窗口刚创建且属于本线程。
                unsafe {
                    let _ = DestroyWindow(hwnd);
                }
                return Err(error);
            }
        };
        // SAFETY: `hwnd` 与子视图属于本线程且仍然有效；把键盘焦点交给 AppView，
        // 否则管理窗口里的 Input 收不到键入（点击输入框不会自动给子 HWND 焦点）。
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOW);
            let _ = AllowSetForegroundWindow(ASFW_ANY);
            let _ = SetForegroundWindow(hwnd);
            let _ = SetFocus(Some(view.hwnd()));
        }
        Ok(Self {
            hwnd,
            view,
            com_initialized,
        })
    }
}

impl Drop for AdminWindow {
    fn drop(&mut self) {
        self.view.stop();
        // SAFETY: 窗口由本模块创建且属于本线程；子窗口随父窗口一起销毁。
        unsafe {
            let _ = DestroyWindow(self.hwnd);
        }
        ADMIN_OPEN.store(false, Ordering::SeqCst);
        if self.com_initialized {
            // SAFETY: 与创建管理窗口时的 OleInitialize 配对，同在主线程。
            unsafe {
                OleUninitialize();
            }
        }
    }
}

fn create_view(
    host: HWND,
    client: &ServiceClient,
    state: &Arc<DesktopState>,
) -> anyhow::Result<Rc<AppView>> {
    let (width, height, _, _) = geometry();
    let options = AppOptions {
        app_id: "com.qinglink.admin".into(),
        title: "QingLink 管理".into(),
        size: (width, height),
        skip_taskbar: false,
        ..AppOptions::default()
    };
    let view = AppView::new(Some(host), options)?;
    let channel = view.host();
    let mut params = nsh_panel_initial_params();
    params.insert("mode".into(), JsonValue::from("admin"));
    channel.set_params(params);
    let close: Arc<dyn Fn() + Send + Sync> = Arc::new(request_close);
    crate::nsh_panel::bridge::attach_handlers(
        client.clone(),
        Arc::clone(&state.install_state),
        &channel,
        close,
    );
    crate::nsh_panel::bridge::attach_admin_handlers(client.clone(), Arc::clone(state), &channel);
    let bundle = Bundle::source(ADMIN_BUNDLE.to_owned())
        .with_capabilities_json(Some(ADMIN_CAPABILITIES))
        .map_err(anyhow::Error::msg)?;
    view.load(bundle.into());
    Ok(view)
}

/// 首屏只带本地窗口列表；其余管理数据由管理窗口自己按需拉取。
fn nsh_panel_initial_params() -> serde_json::Map<String, JsonValue> {
    let mut params = serde_json::Map::new();
    let windows = crate::nsh_panel::system::collect_windows();
    if let Ok(value) = serde_json::to_value(windows) {
        params.insert("windows".into(), value);
    }
    params
}

/// 管理窗口取屏幕 80% 宽、80% 高，居中显示，最小 1040×720。
fn geometry() -> (i32, i32, i32, i32) {
    // SAFETY: 只读取全局屏幕度量。
    let (screen_width, screen_height) =
        unsafe { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) };
    let width = (screen_width * 80 / 100).max(1040).min(screen_width);
    let height = (screen_height * 80 / 100).max(720).min(screen_height);
    (
        width,
        height,
        (screen_width - width) / 2,
        (screen_height - height) / 2,
    )
}

fn register_class(instance: HINSTANCE) -> anyhow::Result<()> {
    // SAFETY: 系统箭头光标由系统拥有，无需释放。
    let cursor = unsafe { LoadCursorW(None, IDC_ARROW) }.unwrap_or_default();
    let class = WNDCLASSW {
        lpfnWndProc: Some(window_procedure),
        hInstance: instance,
        hCursor: cursor,
        lpszClassName: WINDOW_CLASS,
        ..Default::default()
    };
    // SAFETY: `class` 完整初始化；重复注册是可接受的结果。
    if unsafe { RegisterClassW(&class) } == 0 {
        // SAFETY: 读取本线程最近一次错误码。
        let error = unsafe { nsh_platform_windows::windows::Win32::Foundation::GetLastError() };
        anyhow::ensure!(
            error.0 == ERROR_CLASS_ALREADY_EXISTS,
            "cannot register the nsh admin class (error {})",
            error.0
        );
    }
    Ok(())
}

extern "system" fn window_procedure(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match message {
        WM_CLOSE => {
            request_close();
            LRESULT(0)
        }
        WM_SIZE => {
            // SAFETY: 子视图是本窗口的 WS_CHILD；按新客户区铺满，窗口缩放时内容跟随。
            unsafe {
                if let Ok(child) = GetWindow(hwnd, GW_CHILD) {
                    let mut rect = RECT::default();
                    if GetClientRect(hwnd, &mut rect).is_ok() {
                        let _ = MoveWindow(
                            child,
                            0,
                            0,
                            rect.right - rect.left,
                            rect.bottom - rect.top,
                            true,
                        );
                    }
                }
            }
            LRESULT(0)
        }
        _ => unsafe { DefWindowProcW(hwnd, message, wparam, lparam) },
    }
}
