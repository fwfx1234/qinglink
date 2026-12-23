#[cfg(target_os = "windows")]
mod imp {
    use std::sync::{Mutex, OnceLock};
    use std::time::{SystemTime, UNIX_EPOCH};

    use anyhow::Context;
    use windows::Win32::Foundation::{CloseHandle, FILETIME, HANDLE, SYSTEMTIME};
    use windows::Win32::System::Power::{
        ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED, EXECUTION_STATE, SetSuspendState,
        SetThreadExecutionState,
    };
    use windows::Win32::System::RemoteDesktop::{WTSGetActiveConsoleSessionId, WTSLogoffSession};
    use windows::Win32::System::Shutdown::{
        EWX_LOGOFF, ExitWindowsEx, InitiateSystemShutdownExW, LockWorkStation, SHUTDOWN_REASON,
    };
    use windows::Win32::System::SystemInformation::GetLocalTime;
    use windows::Win32::System::Threading::{CreateWaitableTimerW, SetWaitableTimer};
    use windows::Win32::System::Time::{
        FileTimeToSystemTime, SystemTimeToFileTime, SystemTimeToTzSpecificLocalTime,
    };
    use windows::core::PCWSTR;

    /// Unix 纪元与 Windows FILETIME 纪元（1601-01-01）之间相差的秒数。
    const WINDOWS_EPOCH_DIFF_SECS: i64 = 11_644_473_600;
    /// `SetWaitableTimer` 的 `fResume` 不受支持时，`GetLastError` 返回该值。
    const ERROR_NOT_SUPPORTED: u32 = 50;

    fn unix_now() -> anyhow::Result<i64> {
        Ok(SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .context("系统时间早于 Unix 纪元")?
            .as_secs() as i64)
    }

    /// Unix 秒转换为 FILETIME 的 100 纳秒刻度数；`SetWaitableTimer` 直接接收该值。
    fn unix_to_ticks(unix_secs: i64) -> i64 {
        (unix_secs + WINDOWS_EPOCH_DIFF_SECS).saturating_mul(10_000_000)
    }

    fn unix_to_filetime(unix_secs: i64) -> FILETIME {
        let ticks = unix_to_ticks(unix_secs) as u64;
        FILETIME {
            dwLowDateTime: ticks as u32,
            dwHighDateTime: (ticks >> 32) as u32,
        }
    }

    fn systemtime_to_unix(value: &SYSTEMTIME) -> anyhow::Result<i64> {
        let mut filetime = FILETIME::default();
        unsafe { SystemTimeToFileTime(value, &mut filetime)? };
        let ticks = (u64::from(filetime.dwHighDateTime) << 32) | u64::from(filetime.dwLowDateTime);
        Ok((ticks / 10_000_000) as i64 - WINDOWS_EPOCH_DIFF_SECS)
    }

    /// 计算本地时区每天 `hour:minute` 的下一次触发时刻（Unix 秒，严格晚于当前时间）。
    ///
    /// 用 Win32 的本地时间转换而不是手写 UTC 偏移，跨月、跨年与夏令时切换都能正确落到
    /// 下一次本地时刻；绝不凭空合成枚举不到的时间。
    pub fn next_local_daily(hour: u8, minute: u8) -> anyhow::Result<i64> {
        let now = unix_now()?;
        // SAFETY: 无入参，返回按值传来；只读当前本地时间。
        let local = unsafe { GetLocalTime() };
        let today = SYSTEMTIME {
            wYear: local.wYear,
            wMonth: local.wMonth,
            wDay: local.wDay,
            wHour: u16::from(hour),
            wMinute: u16::from(minute),
            ..Default::default()
        };
        let today_unix = systemtime_to_unix(&today)?;
        if today_unix > now {
            return Ok(today_unix);
        }
        // 今天已过：把 UTC 的“现在 + 一天”换成本地日期，再拼明天的目标时刻。
        let mut tomorrow_utc = SYSTEMTIME::default();
        unsafe { FileTimeToSystemTime(&unix_to_filetime(now + 86_400), &mut tomorrow_utc)? };
        let mut tomorrow_local = SYSTEMTIME::default();
        unsafe {
            SystemTimeToTzSpecificLocalTime(None, &tomorrow_utc, &mut tomorrow_local)?;
        }
        let tomorrow = SYSTEMTIME {
            wYear: tomorrow_local.wYear,
            wMonth: tomorrow_local.wMonth,
            wDay: tomorrow_local.wDay,
            wHour: u16::from(hour),
            wMinute: u16::from(minute),
            ..Default::default()
        };
        systemtime_to_unix(&tomorrow)
    }

    /// 当前生效的可唤醒定时器句柄（以 `usize` 保存，使静态变量满足 `Send + Sync`）；
    /// 替换或置空时旧句柄随之关闭、定时器自动取消。
    static WAKE_TIMER: OnceLock<Mutex<Option<usize>>> = OnceLock::new();

    fn wake_timer_slot() -> &'static Mutex<Option<usize>> {
        WAKE_TIMER.get_or_init(|| Mutex::new(None))
    }

    /// 设置一次性唤醒定时器，到点尝试把系统从睡眠（S3 / 现代待机）中唤醒。
    ///
    /// 需要主板、BIOS 与电源计划允许 RTC 唤醒；S4 休眠通常无法由该定时器唤醒。
    ///
    /// # Errors
    /// 唤醒时刻不在未来、`CreateWaitableTimerW` / `SetWaitableTimer` 失败，或系统返回
    /// `ERROR_NOT_SUPPORTED`（硬件/电源管理不支持唤醒）时返回错误。
    pub fn set_wake_timer(unix_secs: i64) -> anyhow::Result<()> {
        anyhow::ensure!(unix_secs > unix_now()?, "唤醒时刻必须晚于当前时间");
        let due = unix_to_ticks(unix_secs);
        unsafe {
            let timer = CreateWaitableTimerW(None, true, None)?;
            windows::Win32::Foundation::SetLastError(windows::Win32::Foundation::WIN32_ERROR(0));
            let set = SetWaitableTimer(timer, &due, 0, None, None, true);
            let error = windows::Win32::Foundation::GetLastError().0;
            if set.is_err() || error == ERROR_NOT_SUPPORTED {
                let _ = CloseHandle(timer);
                anyhow::ensure!(error != ERROR_NOT_SUPPORTED, "当前系统或硬件不支持定时唤醒");
                return Err(windows::core::Error::from_win32().into());
            }
            let mut slot = wake_timer_slot().lock().unwrap_or_else(|e| e.into_inner());
            if let Some(previous) = slot.replace(timer.0 as usize) {
                let _ = CloseHandle(HANDLE(previous as *mut std::ffi::c_void));
            }
        }
        Ok(())
    }

    /// 取消尚未触发的唤醒定时器；没有定时器时为空操作。
    pub fn cancel_wake_timer() {
        if let Ok(mut slot) = wake_timer_slot().lock() {
            *slot = None;
        }
    }

    fn initiate_shutdown(force: bool, delay_secs: u64, reboot: bool) -> anyhow::Result<()> {
        let timeout = u32::try_from(delay_secs)
            .map_err(|_| anyhow::anyhow!("shutdown delay exceeds the Windows limit"))?;
        // A Session 0 LocalSystem service holds SeShutdownPrivilege but does not
        // have it enabled by default; without it InitiateSystemShutdownExW fails
        // with ERROR_ACCESS_DENIED ("拒绝访问").
        enable_shutdown_privilege()?;
        // InitiateSystemShutdownExW applies the timeout and force policy at the
        // system level, which also works when the caller is the Session 0
        // service. ExitWindowsEx would otherwise treat a zero shutdown flag as
        // a logoff and silently ignore the requested delay.
        unsafe {
            InitiateSystemShutdownExW(
                PCWSTR::null(),
                PCWSTR::null(),
                timeout,
                force,
                reboot,
                SHUTDOWN_REASON(0),
            )?;
        }
        Ok(())
    }

    /// Enable `SeShutdownPrivilege` on the current process token.
    fn enable_shutdown_privilege() -> anyhow::Result<()> {
        use windows::Win32::Foundation::LUID;
        use windows::Win32::Security::{
            AdjustTokenPrivileges, LUID_AND_ATTRIBUTES, LookupPrivilegeValueW,
            SE_PRIVILEGE_ENABLED, SE_SHUTDOWN_NAME, TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES,
            TOKEN_QUERY,
        };
        use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

        unsafe {
            let mut token = HANDLE::default();
            OpenProcessToken(
                GetCurrentProcess(),
                TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY,
                &mut token,
            )
            .context("无法打开进程令牌以启用关机权限")?;

            let mut luid = LUID::default();
            let lookup = LookupPrivilegeValueW(PCWSTR::null(), SE_SHUTDOWN_NAME, &mut luid);

            let privileges = TOKEN_PRIVILEGES {
                PrivilegeCount: 1,
                Privileges: [LUID_AND_ATTRIBUTES {
                    Luid: luid,
                    Attributes: SE_PRIVILEGE_ENABLED,
                }],
            };
            let adjust = lookup.and_then(|()| {
                AdjustTokenPrivileges(token, false, Some(&privileges as *const _), 0, None, None)
            });
            let _ = CloseHandle(token);
            adjust.context("无法启用关机权限 (SeShutdownPrivilege)")?;
        }
        Ok(())
    }

    /// 在可选延迟后关闭系统，`force` 表示强制关闭未保存的程序。
    ///
    /// # Errors
    /// `delay_secs` 超出 `u32` 表示范围（“shutdown delay exceeds the Windows
    /// limit”）、无法打开进程令牌或启用 `SeShutdownPrivilege` 失败
    /// （“无法打开进程令牌以启用关机权限”/“无法启用关机权限 (SeShutdownPrivilege)”）、
    /// 或 `InitiateSystemShutdownExW` 调用失败时返回错误。
    pub fn shutdown(force: bool, delay_secs: u64) -> anyhow::Result<()> {
        initiate_shutdown(force, delay_secs, false)
    }

    /// 让系统进入睡眠；`hibernate` 为真时进入休眠而非睡眠。
    ///
    /// # Errors
    /// `SetSuspendState` 返回失败时返回“SetSuspendState failed”。
    pub fn sleep(hibernate: bool) -> anyhow::Result<()> {
        let suspended = unsafe { SetSuspendState(hibernate, false, false) };
        anyhow::ensure!(suspended, "SetSuspendState failed");
        Ok(())
    }

    /// 阻止或允许系统自动休眠与显示器熄屏，即"保持唤醒"。
    ///
    /// 系统与显示器都要请求：只请求 `ES_SYSTEM_REQUIRED` 时系统确实不会睡，但显示器仍
    /// 会在"关闭显示器"超时后熄屏；用户看到黑屏会认为保持唤醒没有生效，而远程控制也
    /// 失去了可见画面。Windows 在本线程退出时自动清除该状态，显式关闭时用
    /// `ES_CONTINUOUS` 立刻释放两项请求。
    ///
    /// # Errors
    /// 返回值为 0（调用失败）时返回 "SetThreadExecutionState failed"。
    pub fn set_keep_awake(enabled: bool) -> anyhow::Result<()> {
        let flags = if enabled {
            ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED
        } else {
            ES_CONTINUOUS
        };
        let previous = unsafe { SetThreadExecutionState(flags) };
        anyhow::ensure!(
            previous != EXECUTION_STATE(0),
            "SetThreadExecutionState failed"
        );
        Ok(())
    }

    /// 在可选延迟后重启系统，`force` 表示强制重启未保存的程序。
    ///
    /// # Errors
    /// 与 [`shutdown`] 相同：`delay_secs` 超出 `u32` 表示范围、无法启用
    /// `SeShutdownPrivilege`，或 `InitiateSystemShutdownExW`（`reboot = true`）
    /// 调用失败时返回错误。
    pub fn restart(force: bool, delay_secs: u64) -> anyhow::Result<()> {
        initiate_shutdown(force, delay_secs, true)
    }

    /// 注销当前交互式用户会话；在 Session 0 服务中改为注销活动控制台会话。
    ///
    /// # Errors
    /// Session 0 路径下取不到活动交互式会话（“no active interactive session”）或
    /// `WTSLogoffSession` 失败时返回错误；非 Session 0 路径下 `ExitWindowsEx`
    /// 失败时返回错误。
    pub fn logoff() -> anyhow::Result<()> {
        if crate::secure_desktop::running_in_session_zero() {
            let session = crate::secure_desktop::active_interactive_session()
                .unwrap_or_else(|| unsafe { WTSGetActiveConsoleSessionId() });
            anyhow::ensure!(session != u32::MAX, "no active interactive session");
            unsafe { WTSLogoffSession(None, session, false)? };
            return Ok(());
        }
        unsafe {
            ExitWindowsEx(EWX_LOGOFF, SHUTDOWN_REASON(0))?;
        }
        Ok(())
    }

    /// 锁定当前工作站；在 Session 0 服务中改为委派给会话代理执行。
    ///
    /// # Errors
    /// Session 0 路径下会话代理请求失败时返回带上下文
    /// `SESSION_AGENT_UNAVAILABLE: lock requires the session agent` 的错误；非
    /// Session 0 路径下 `LockWorkStation` 失败时返回错误。
    pub fn lock() -> anyhow::Result<()> {
        if crate::secure_desktop::running_in_session_zero() {
            return crate::secure_desktop::agent_request("lock", None, None, None, None)
                .context("SESSION_AGENT_UNAVAILABLE: lock requires the session agent");
        }
        unsafe {
            LockWorkStation()?;
        }
        Ok(())
    }
}

#[cfg(target_os = "windows")]
pub use imp::*;

#[cfg(not(target_os = "windows"))]
fn unsupported() -> anyhow::Error {
    anyhow::anyhow!("power control is only supported on Windows")
}

/// 非 Windows 平台的占位实现，始终返回不支持错误。
#[cfg(not(target_os = "windows"))]
pub fn shutdown(_force: bool, _delay_secs: u64) -> anyhow::Result<()> {
    Err(unsupported())
}
/// 非 Windows 平台的占位实现，始终返回不支持错误。
#[cfg(not(target_os = "windows"))]
pub fn sleep(_hibernate: bool) -> anyhow::Result<()> {
    Err(unsupported())
}
/// 非 Windows 平台的占位实现，始终返回不支持错误。
#[cfg(not(target_os = "windows"))]
pub fn set_keep_awake(_enabled: bool) -> anyhow::Result<()> {
    Err(unsupported())
}
/// 非 Windows 平台的占位实现，始终返回不支持错误。
#[cfg(not(target_os = "windows"))]
pub fn restart(_force: bool, _delay_secs: u64) -> anyhow::Result<()> {
    Err(unsupported())
}
/// 非 Windows 平台的占位实现，始终返回不支持错误。
#[cfg(not(target_os = "windows"))]
pub fn logoff() -> anyhow::Result<()> {
    Err(unsupported())
}
/// 非 Windows 平台的占位实现，始终返回不支持错误。
#[cfg(not(target_os = "windows"))]
pub fn lock() -> anyhow::Result<()> {
    Err(unsupported())
}
/// 非 Windows 平台的占位实现，始终返回不支持错误。
#[cfg(not(target_os = "windows"))]
pub fn next_local_daily(_hour: u8, _minute: u8) -> anyhow::Result<i64> {
    Err(unsupported())
}
/// 非 Windows 平台的占位实现，始终返回不支持错误。
#[cfg(not(target_os = "windows"))]
pub fn set_wake_timer(_unix_secs: i64) -> anyhow::Result<()> {
    Err(unsupported())
}
/// 非 Windows 平台的空操作实现。
#[cfg(not(target_os = "windows"))]
pub fn cancel_wake_timer() {}
