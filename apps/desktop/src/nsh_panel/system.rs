//! 面板的"窗口 / 进程"数据源与动作。
//!
//! 两者都不走服务 IPC：窗口用 `qinglink-windows` 的轻量枚举，进程用 `sysinfo`；
//! 图标按可执行文件路径解析并做进程内缓存，避免每次开面板都重新读 PE 资源。

use qinglink_windows::platform_windows::{
    WindowInfo, close_window, enum_windows_light, resolve_process_icon,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use sysinfo::{ProcessesToUpdate, System};

/// 面板里的窗口条目。
#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct WindowItem {
    pub hwnd: usize,
    pub title: String,
    pub exe_name: String,
    #[serde(default)]
    pub foreground: bool,
    /// 图标 `data:` URL；解析不到时为 null。
    #[serde(default)]
    pub icon: Option<String>,
}

/// 面板里的进程条目；分组口径与移动端进程页一致。
#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct ProcessItem {
    pub pid: u32,
    pub name: String,
    #[serde(default)]
    pub exe_path: String,
    #[serde(default)]
    pub icon: Option<String>,
    /// `app`（有可见窗口）/ `background`（用户后台）/ `system`（Windows 进程）。
    #[serde(default = "default_group")]
    pub group: String,
}

fn default_group() -> String {
    "background".into()
}

/// 图标缓存：`exe_path → data:` URL（包含"解析失败"的空值，避免反复读磁盘）。
static ICON_BY_PATH: LazyLock<Mutex<HashMap<String, Option<String>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// 按可执行文件解析图标；结果缓存。无路径/解析失败时返回 null。
fn icon_for(exe_path: Option<&str>) -> Option<String> {
    let path = exe_path?.trim();
    if path.is_empty() {
        return None;
    }
    if let Ok(cache) = ICON_BY_PATH.lock()
        && let Some(cached) = cache.get(path)
    {
        return cached.clone();
    }
    let icon = super::icon::icon_data_url(resolve_process_icon(path).icon_base64);
    if let Ok(mut cache) = ICON_BY_PATH.lock() {
        cache.insert(path.to_string(), icon.clone());
    }
    icon
}

fn normalize_window(window: WindowInfo) -> WindowItem {
    let exe_name = window
        .exe_path
        .as_deref()
        .and_then(|path| Path::new(path).file_name())
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_default();
    WindowItem {
        hwnd: window.hwnd,
        title: window.title,
        exe_name,
        foreground: window.is_foreground,
        icon: icon_for(window.exe_path.as_deref()),
    }
}

/// 轻量枚举顶层窗口并附图标。
pub(crate) fn collect_windows() -> Vec<WindowItem> {
    let self_pid = std::process::id();
    enum_windows_light()
        .into_iter()
        .filter(|window| window.pid != self_pid && !window.title.trim().is_empty())
        .map(normalize_window)
        .collect()
}

/// 列出可操作的进程：按「应用 / 后台进程 / Windows 进程」分组。
///
/// 这里只刷新进程表，不加载磁盘、网络和用户信息；系统进程没有可执行路径时也照样列出，
/// 否则移动端能看到的 Idle/System 在手柄面板里会凭空消失。
pub(super) fn collect_processes() -> Vec<ProcessItem> {
    let visible_pids: HashSet<u32> = enum_windows_light()
        .into_iter()
        .map(|window| window.pid)
        .collect();
    let mut system = System::new();
    system.refresh_processes(ProcessesToUpdate::All);
    let self_pid = std::process::id();
    let mut items: Vec<ProcessItem> = system
        .processes()
        .iter()
        .filter(|(pid, _)| pid.as_u32() != self_pid)
        .map(|(pid, process)| {
            let exe_path = process
                .exe()
                .map(|exe| exe.to_string_lossy().to_string())
                .unwrap_or_default();
            let name = process.name().to_string_lossy().to_string();
            let group = if visible_pids.contains(&pid.as_u32()) {
                "app"
            } else if is_system_process(pid.as_u32(), &name, &exe_path) {
                "system"
            } else {
                "background"
            };
            ProcessItem {
                pid: pid.as_u32(),
                name,
                icon: icon_for(Some(&exe_path)),
                exe_path,
                group: group.into(),
            }
        })
        .collect();
    let order = |group: &str| match group {
        "app" => 0,
        "background" => 1,
        _ => 2,
    };
    items.sort_by(|a, b| {
        order(&a.group)
            .cmp(&order(&b.group))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.pid.cmp(&b.pid))
    });
    items
}

/// 与服务端 `process.rs` 保持一致的系统进程判定口径。
fn is_system_process(pid: u32, name: &str, exe_path: &str) -> bool {
    if pid <= 4 {
        return true;
    }
    if exe_path.is_empty() {
        return true;
    }
    let path = exe_path.to_lowercase();
    if path.starts_with("c:\\windows\\system32")
        || path.starts_with("c:\\windows\\syswow64")
        || path.starts_with("c:\\windows\\winsxs")
        || path.starts_with("c:\\windows\\microsoft.net")
        || path.starts_with("c:\\windows\\")
    {
        let lower = name.to_lowercase();
        const USER_TOOLS: [&str; 9] = [
            "cmd.exe",
            "powershell.exe",
            "pwsh.exe",
            "wt.exe",
            "notepad.exe",
            "mspaint.exe",
            "calc.exe",
            "snippingtool.exe",
            "explorer.exe",
        ];
        return !USER_TOOLS.iter().any(|tool| lower.contains(tool));
    }
    false
}

/// 结束一个进程。拒绝结束系统空闲进程，避免误操作。
pub(super) fn kill_process(pid: u32) -> Result<(), String> {
    if pid <= 4 || pid == std::process::id() {
        return Err("不能结束系统空闲进程或面板自身".into());
    }
    qinglink_windows::process::kill(pid).map_err(|error| format!("结束进程失败：{error}"))
}

/// 关闭一个窗口。
pub(super) fn close_window_by_hwnd(hwnd: usize) -> Result<(), String> {
    close_window(hwnd).map_err(|error| format!("关闭窗口失败：{error}"))
}
