use std::process::{Command, Stdio};
#[cfg(target_os = "windows")]
use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{GetExitCodeProcess, INFINITE, WaitForSingleObject};
use windows::Win32::UI::Shell::{
    SEE_MASK_NO_CONSOLE, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, ShellExecuteExW,
};
use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;
use windows::core::PCWSTR;

/// 调用线程的 COM 公寓守卫。
///
/// `ShellExecuteExW("runas")` 的提权由外壳的 COM 组件转发给 AppInfo 服务；在未初始化
/// COM 的后台线程里调用会直接返回 `ERROR_ACCESS_DENIED (0x80070005)`。这里按 STA
/// 初始化并在离开时配对释放；线程已属于其他公寓（`RPC_E_CHANGED_MODE`）时保持原样。
struct ComApartment(bool);

impl ComApartment {
    fn init() -> Self {
        use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx};

        // SAFETY: 在当前线程初始化 COM，成功返回 S_OK 才需要配对 CoUninitialize。
        let result = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        Self(result.is_ok())
    }
}

impl Drop for ComApartment {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: 与 init 中的成功 CoInitializeEx 一一对应，同线程调用。
            unsafe {
                windows::Win32::System::Com::CoUninitialize();
            }
        }
    }
}

/// 通过 UAC 启动提权进程时可能出现的错误。
#[derive(Debug, thiserror::Error)]
pub enum ElevationError {
    /// 调用 `ShellExecuteExW` 启动提权进程失败。
    #[error("启动提权进程失败: {0}")]
    LaunchFailed(String),
    /// 用户在 UAC 弹窗中拒绝了授权。
    #[error("用户取消了 UAC 授权")]
    Cancelled,
    /// 提权进程已启动但以非零退出码结束。
    #[error("进程执行失败，退出码: {0}")]
    ExecutionFailed(u32),
}

/// 提权模块的统一返回类型。
pub type Result<T> = std::result::Result<T, ElevationError>;

fn to_wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain([0]).collect()
}

/// 以管理员权限（触发 UAC）运行指定可执行文件并等待其结束。
///
/// 提权进程以隐藏窗口启动：debug 构建的助手是 console 子系统进程，用
/// `SW_SHOWNORMAL` 会在安装期间留下一个黑窗口；助手只通过 `--result` 文件回报结论，
/// 不需要任何可见窗口。UAC 同意框不受此影响。
///
/// # Errors
/// 以下情况返回 [`ElevationError`]：
/// - `ShellExecuteExW` 调用失败或返回无效进程句柄时返回
///   [`ElevationError::LaunchFailed`]；
/// - 等待进程结束时等待结果不是 `WAIT_OBJECT_0`，返回
///   [`ElevationError::ExecutionFailed`]（携带等待状态码）；
/// - 子进程退出码为 `1223`（用户取消 UAC 授权）时返回
///   [`ElevationError::Cancelled`]；
/// - 子进程以其它非零退出码结束时返回 [`ElevationError::ExecutionFailed`]
///   （携带退出码）。
pub fn run_elevated(executable: &str, args: &str) -> Result<()> {
    // 已经以管理员身份运行时无需再触发 UAC，直接同步启动助手进程并等它退出。
    if crate::browser::is_elevated() {
        return run_direct(executable, args);
    }

    // ShellExecuteEx("runas") 依赖外壳的 COM 组件，后台线程未初始化 COM 时会
    // 直接返回 ERROR_ACCESS_DENIED；这里先进入 STA 再调用。
    let _com = ComApartment::init();
    let verb = to_wide("runas");
    let file = to_wide(executable);
    let params = to_wide(args);

    let mut sei = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: PCWSTR(params.as_ptr()),
        nShow: SW_HIDE.0,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NO_CONSOLE,
        ..Default::default()
    };

    unsafe {
        ShellExecuteExW(&mut sei).map_err(|error| launch_failure(executable, &error))?;

        let process = sei.hProcess;
        if process.is_invalid() {
            return Err(ElevationError::LaunchFailed("无效的进程句柄".into()));
        }

        let wait_result = WaitForSingleObject(process, INFINITE);
        if wait_result != WAIT_OBJECT_0 {
            let _ = CloseHandle(process);
            return Err(ElevationError::ExecutionFailed(wait_result.0));
        }

        let mut exit_code = 0u32;
        let _ = GetExitCodeProcess(process, &mut exit_code);
        let _ = CloseHandle(process);

        map_exit_code(exit_code)
    }
}

/// 已提权时直接创建助手进程（`raw_arg` 保留调用方拼好的命令行）。
fn run_direct(executable: &str, args: &str) -> Result<()> {
    use std::os::windows::process::CommandExt;

    let status = Command::new(executable)
        .raw_arg(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|error| ElevationError::LaunchFailed(format!("直接启动助手失败: {error}")))?;
    let code = status.code().unwrap_or(1) as u32;
    map_exit_code(code)
}

/// 助手退出码归一：0 成功，1223 用户取消 UAC，其余按执行失败上报。
fn map_exit_code(exit_code: u32) -> Result<()> {
    if exit_code == 0 {
        Ok(())
    } else if exit_code == 1223 {
        Err(ElevationError::Cancelled)
    } else {
        Err(ElevationError::ExecutionFailed(exit_code))
    }
}

/// 把 `ShellExecuteExW` 的原始错误翻成可操作的提示；`0x80070005` 是最常见的提权被拒。
fn launch_failure(executable: &str, error: &windows::core::Error) -> ElevationError {
    if error.code().0 as u32 == 0x8007_0005 {
        ElevationError::LaunchFailed(format!(
            "拒绝访问 (0x80070005)：系统未能弹出管理员授权（UAC）。请确认 UAC 已开启并允许提示，或以管理员身份运行 \"{executable}\" 完成修复"
        ))
    } else {
        ElevationError::LaunchFailed(error.to_string())
    }
}

/// 非 Windows 平台的占位实现，始终返回“仅支持 Windows”错误。
///
/// # Errors
/// 该实现总是返回 [`ElevationError::LaunchFailed`]（消息为“仅支持 Windows”）。
#[cfg(not(target_os = "windows"))]
pub fn run_elevated(_executable: &str, _args: &str) -> Result<()> {
    Err(ElevationError::LaunchFailed("仅支持 Windows".into()))
}
