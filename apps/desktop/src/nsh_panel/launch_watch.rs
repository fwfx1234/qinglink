//! Steam 游戏启动确认：轮询进程表，判断游戏进程是否已被 Steam 真正拉起。
//!
//! `steam.exe -applaunch <appid>` 只是把请求交给 Steam 客户端；冷启动 Steam、云同步、
//! 着色器预编译与反作弊驱动加载都会让游戏进程晚十几秒甚至一分钟才出现。服务调用返回
//! 只代表“请求已交给 Steam”，这里用启动前的进程基线加上「安装目录 / 可执行文件名」
//! 匹配，补上“游戏真的起来了”这一段确认。

use std::collections::HashSet;
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, RefreshKind, System, UpdateKind};

/// 游戏进程匹配器：保留启动前基线，轮询时只认新出现的匹配进程。
pub(super) struct SteamGameProbe {
    /// `...\steamapps\common\<游戏目录>\`（小写，以 `\` 结尾）；猜错主程序时仍可兜底。
    install_root: Option<String>,
    /// 主程序文件名（小写），目录结构不同于 `steamapps\common\<目录>` 时的兜底。
    exe_name: Option<String>,
    baseline: HashSet<u32>,
}

impl SteamGameProbe {
    /// 从目录条目的 `exe_path` 推导匹配条件。
    pub(super) fn new(exe_path: &str) -> Self {
        let normalized = exe_path.trim().replace('/', "\\").to_lowercase();
        let exe_name = normalized
            .rsplit('\\')
            .next()
            .filter(|name| name.ends_with(".exe"))
            .map(str::to_owned);
        Self {
            install_root: steam_install_root(&normalized),
            exe_name,
            baseline: HashSet::new(),
        }
    }

    /// 是否有可用判据；没有时调用方直接按“已启动”处理，不空等确认窗口。
    pub(super) fn can_detect(&self) -> bool {
        self.install_root.is_some() || self.exe_name.is_some()
    }

    /// 记录启动前的进程基线，避免把早已存在的同名或同目录进程误判成刚启动的游戏。
    pub(super) fn capture_baseline(&mut self) {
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
    pub(super) fn poll(&self, system: &mut System) -> bool {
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

/// 只刷新进程与可执行文件路径：确认阶段每秒一次，不拉磁盘/网络等无关数据。
pub(super) fn new_system() -> System {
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

/// 从形如 `d:\steamlibrary\steamapps\common\<游戏>[\...]` 的路径截出游戏安装根目录。
///
/// `exe_path` 在找不到主程序时会退化成游戏安装目录本身（没有尾随 `\`），这里两种
/// 形态都接受，与服务端 `launch_feedback.rs` 的判据保持一致。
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
