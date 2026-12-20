//! 桌面端共享状态：设置镜像、安全输入安装状态与偏好。
//!
//! 浏览器管理端删除后，这两份状态由桌面端直接持有，nsh 面板按需读取。
//! 全部用原子量或短锁，任何线程都能安全读写。

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::input_install::SharedInputInstallState;
use crate::logging::LogSystem;
use crate::preferences::Preferences;
use crate::updater::SharedUpdateState;

/// 桌面端设置镜像。
///
/// 保持唤醒由服务进程统一持有，这里只保存最近一次读到的值，供托盘勾选与面板显示。
#[derive(Debug, Default)]
pub struct SharedSettings {
    autostart: AtomicBool,
    keep_awake: AtomicBool,
    debug_log: AtomicBool,
    /// 手柄快捷窗口是否启用；关闭后 Xbox 键不再唤起手柄面板。
    gamepad_panel: AtomicBool,
}

impl SharedSettings {
    pub fn set(&self, autostart: bool, keep_awake: bool, debug_log: bool, gamepad_panel: bool) {
        self.autostart.store(autostart, Ordering::Relaxed);
        self.keep_awake.store(keep_awake, Ordering::Relaxed);
        self.debug_log.store(debug_log, Ordering::Relaxed);
        self.gamepad_panel.store(gamepad_panel, Ordering::Relaxed);
    }

    pub fn autostart(&self) -> bool {
        self.autostart.load(Ordering::Relaxed)
    }

    /// 只更新保持唤醒镜像，不触碰其他两项。
    pub fn set_keep_awake(&self, enabled: bool) {
        self.keep_awake.store(enabled, Ordering::Relaxed);
    }

    pub fn keep_awake(&self) -> bool {
        self.keep_awake.load(Ordering::Relaxed)
    }

    /// 只更新开机自启镜像（注册表写入成功后调用）。
    pub fn set_autostart(&self, enabled: bool) {
        self.autostart.store(enabled, Ordering::Relaxed);
    }

    pub fn debug_log(&self) -> bool {
        self.debug_log.load(Ordering::Relaxed)
    }

    /// 管理窗口切换调试日志镜像；真实日志级别由环境变量决定，这里只记录偏好。
    pub fn set_debug_log(&self, enabled: bool) {
        self.debug_log.store(enabled, Ordering::Relaxed);
    }

    /// 手柄快捷窗口是否启用。
    pub fn gamepad_panel(&self) -> bool {
        self.gamepad_panel.load(Ordering::Relaxed)
    }

    /// 管理窗口切换手柄窗口镜像，立即影响 Xbox 键唤起逻辑。
    pub fn set_gamepad_panel(&self, enabled: bool) {
        self.gamepad_panel.store(enabled, Ordering::Relaxed);
    }
}

/// 桌面端持有的共享状态。
#[derive(Clone)]
pub struct DesktopState {
    pub settings: Arc<SharedSettings>,
    pub install_state: SharedInputInstallState,
    pub logs: Arc<LogSystem>,
    /// 桌面端持久化偏好（调试日志开关）。
    pub preferences: Preferences,
    /// 自更新状态：检查/下载/安装的进度与错误，供管理窗口「更新」页读取。
    pub update: SharedUpdateState,
}

impl std::fmt::Debug for DesktopState {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("DesktopState")
            .finish_non_exhaustive()
    }
}

impl DesktopState {
    pub fn new(
        settings: Arc<SharedSettings>,
        install_state: SharedInputInstallState,
        logs: Arc<LogSystem>,
        preferences: Preferences,
        update: SharedUpdateState,
    ) -> Self {
        Self {
            settings,
            install_state,
            logs,
            preferences,
            update,
        }
    }
}
