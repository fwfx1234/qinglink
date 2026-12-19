//! 面板的游戏列表与启动/结束动作。
//!
//! 游戏目录由服务进程持有，面板通过 [`ServiceClient`] 读取；最近启动记录落在本机用户目录。
//! 图标按 id + 更新时间缓存，避免反复开关面板时逐条走 IPC。

use nsh_engine::JsonValue;
use qinglink_protocol::service_ipc::{AppIcon, DesktopCommand};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;
use sysinfo::{ProcessesToUpdate, System};

use crate::service::ServiceClient;

/// 面板启动过的游戏 id（最近在前），内存缓存 + 磁盘持久化。
static RECENT_IDS: Mutex<Option<Vec<String>>> = Mutex::new(None);
const RECENT_LIMIT: usize = 100;

/// 图标缓存：`id → (版本, data: URL)`；网页端刷新图标后版本变化自动失效。
static ICON_CACHE: LazyLock<Mutex<HashMap<String, (Option<i64>, Option<String>)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// 面板下发给 TSX 的游戏条目。
#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct GameItem {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub exe_path: String,
    #[serde(default)]
    pub running: bool,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default, skip_serializing)]
    has_icon: bool,
    /// 服务端 `CatalogApp.icon_updated_at` 是 `Option<i64>`（未解析过图标时为 null），
    /// 这里同样用 Option 接收，避免整页反序列化因 null 失败。
    #[serde(default, skip_serializing)]
    icon_updated_at: Option<i64>,
}

#[derive(Deserialize)]
struct GamesPage {
    #[serde(default)]
    items: Vec<GameItem>,
}

fn recent_file() -> Option<PathBuf> {
    qinglink_storage::AppPaths::resolve()
        .ok()
        .map(|paths| paths.data_dir().join("panel-recent.json"))
}

fn load_recent_ids() -> Vec<String> {
    if let Some(cached) = RECENT_IDS.lock().ok().and_then(|guard| guard.clone()) {
        return cached;
    }
    let ids = recent_file()
        .and_then(|path| fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str::<Vec<String>>(&text).ok())
        .unwrap_or_default();
    if let Ok(mut guard) = RECENT_IDS.lock() {
        *guard = Some(ids.clone());
    }
    ids
}

/// 记录一次游戏启动，提到最前、去重、截断。
pub(super) fn record_launch(id: &str) {
    if id.is_empty() {
        return;
    }
    let mut ids = load_recent_ids();
    ids.retain(|existing| existing != id);
    ids.insert(0, id.to_string());
    ids.truncate(RECENT_LIMIT);
    if let Some(path) = recent_file()
        && let Ok(text) = serde_json::to_string(&ids)
    {
        let _ = fs::write(&path, text);
    }
    if let Ok(mut guard) = RECENT_IDS.lock() {
        *guard = Some(ids);
    }
}

/// 并发补齐图标的线程数：图标各自走一次短 IPC，串行会随游戏数量线性变慢。
const ICON_WORKERS: usize = 6;

/// 读取游戏列表（不含图标解析、含运行状态与最近启动排序）。
fn fetch_page(client: &ServiceClient) -> Result<Vec<GameItem>, String> {
    let value = client
        .call_blocking(
            DesktopCommand::ListApps {
                kind: "game".into(),
                offset: 0,
                limit: 100,
                query: Some(String::new()),
                include_hidden: true,
                favorite_only: false,
            },
            Duration::from_secs(5),
        )
        .map_err(|error| format!("读取游戏列表失败：{error}"))?;
    let page: GamesPage =
        serde_json::from_value(value).map_err(|error| format!("解析游戏列表失败：{error}"))?;

    // 只刷新进程列表，避免 `System::new_all` 额外刷新磁盘/网络/用户等无关数据。
    let mut system = System::new();
    system.refresh_processes(ProcessesToUpdate::All);
    let running_names: Vec<String> = system
        .processes()
        .values()
        .filter_map(|process| {
            process
                .exe()
                .and_then(|path| path.file_name())
                .map(|name| name.to_string_lossy().to_lowercase())
        })
        .collect();

    let mut result = Vec::with_capacity(page.items.len());
    for mut game in page.items {
        let exe_name = Path::new(&game.exe_path)
            .file_name()
            .map(|name| name.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        game.running = !exe_name.is_empty() && running_names.iter().any(|name| *name == exe_name);
        result.push(game);
    }
    let recent = load_recent_ids();
    if !recent.is_empty() {
        let rank = |id: &str| {
            recent
                .iter()
                .position(|value| value == id)
                .unwrap_or(usize::MAX)
        };
        result.sort_by_key(|game| rank(&game.id));
    }
    Ok(result)
}

/// 读取游戏列表（含图标、运行状态、最近启动排序）。
pub(super) fn fetch(client: &ServiceClient, with_icons: bool) -> Result<Vec<GameItem>, String> {
    let mut result = fetch_page(client)?;
    if with_icons {
        apply_cached_icons(&mut result);
        fill_icons(client, &mut result);
    }
    Ok(result)
}

/// 单个图标：命中缓存直接返回；否则走一次短超时 IPC。
///
/// 管理窗口的应用列表也复用这条路径，保证桌面端与手机端看到同一份图标。
pub(super) fn fetch_icon(client: &ServiceClient, id: &str, version: Option<i64>) -> Option<String> {
    if let Some(url) = cached_icon(id, version) {
        return Some(url);
    }
    let value = client
        .call_blocking(
            DesktopCommand::GetAppIcon { id: id.to_string() },
            Duration::from_secs(2),
        )
        .ok()?;
    let encoded: AppIcon = serde_json::from_value(value).ok()?;
    let url = super::icon::icon_data_url(encoded.icon_base64)?;
    if let Ok(mut cache) = ICON_CACHE.lock() {
        cache.insert(id.to_string(), (version, Some(url.clone())));
    }
    Some(url)
}

/// 查图标缓存；版本不一致视为未命中。
fn cached_icon(id: &str, version: Option<i64>) -> Option<String> {
    if let Ok(cache) = ICON_CACHE.lock()
        && let Some((cached_version, url)) = cache.get(id)
        && *cached_version == version
    {
        return url.clone();
    }
    None
}

/// 先把缓存里已有的图标填上，首屏推送时可以立即显示。
fn apply_cached_icons(games: &mut [GameItem]) {
    for game in games.iter_mut() {
        if game.has_icon && game.icon.is_none() {
            game.icon = cached_icon(&game.id, game.icon_updated_at);
        }
    }
}

/// 并发解析未命中的图标，最多 [`ICON_WORKERS`] 个线程，结果按原下标回填。
fn fill_icons(client: &ServiceClient, games: &mut [GameItem]) {
    let pending: Vec<(usize, String, Option<i64>)> = games
        .iter()
        .enumerate()
        .filter(|(_, game)| game.has_icon && game.icon.is_none())
        .map(|(index, game)| (index, game.id.clone(), game.icon_updated_at))
        .collect();
    if pending.is_empty() {
        return;
    }
    let next = AtomicUsize::new(0);
    let resolved = Mutex::new(Vec::with_capacity(pending.len()));
    std::thread::scope(|scope| {
        for _ in 0..pending.len().min(ICON_WORKERS) {
            scope.spawn(|| {
                loop {
                    let index = next.fetch_add(1, Ordering::Relaxed);
                    let Some((slot, id, version)) = pending.get(index) else {
                        break;
                    };
                    if let Some(url) = fetch_icon(client, id, *version)
                        && let Ok(mut resolved) = resolved.lock()
                    {
                        resolved.push((*slot, url));
                    }
                }
            });
        }
    });
    if let Ok(resolved) = resolved.into_inner() {
        for (slot, url) in resolved {
            if let Some(game) = games.get_mut(slot) {
                game.icon = Some(url);
            }
        }
    }
}

/// 刷新并推送游戏列表。
pub(super) fn refresh(client: &ServiceClient, channel: &nsh_engine::HostChannel) {
    if let Ok(games) = fetch(client, true)
        && let Ok(value) = serde_json::to_value(games)
    {
        let _ = channel.send("games", value);
    }
}

/// 结束所有可执行文件匹配 `exe_path` 的进程，返回结束数量。
pub(super) fn close_by_exe(exe_path: &str) -> Result<usize, String> {
    let target = Path::new(exe_path)
        .file_name()
        .map(|name| name.to_string_lossy().to_lowercase())
        .ok_or_else(|| "无效的可执行文件路径".to_string())?;
    if target.is_empty() {
        return Err("无效的可执行文件路径".into());
    }
    // 只刷新进程列表：`System::new_all()` 会顺带刷新磁盘/网络/用户等无关数据，
    // 在关闭游戏这种只读进程名的路径上是纯开销。
    let mut system = System::new();
    system.refresh_processes(ProcessesToUpdate::All);
    let pids: Vec<u32> = system
        .processes()
        .iter()
        .filter(|(_, process)| {
            process
                .exe()
                .and_then(|path| path.file_name())
                .map(|name| name.to_string_lossy().to_lowercase() == target)
                .unwrap_or(false)
        })
        .map(|(pid, _)| pid.as_u32())
        .collect();
    let mut killed = 0;
    for pid in pids {
        match qinglink_windows::process::kill(pid) {
            Ok(()) => killed += 1,
            Err(error) => tracing::warn!(pid, %error, "结束游戏进程失败"),
        }
    }
    Ok(killed)
}

/// 首屏数据：游戏列表交给后台拉取，这里只放空的占位，避免阻塞建窗。
pub(super) fn initial_params() -> serde_json::Map<String, JsonValue> {
    let mut params = serde_json::Map::new();
    params.insert(
        "games".into(),
        serde_json::to_value(Vec::<GameItem>::new()).unwrap_or_default(),
    );
    params
}

/// 面板打开后后台补一次真实数据，失败原因也推给 TSX 显示。
///
/// 分两步推送：先发不带图标的列表让界面立刻出现，再并发补齐图标后更新一次，
/// 避免图标 IPC 串行把首屏拖慢数秒。
pub(super) fn refresh_on_open(client: ServiceClient, channel: nsh_engine::HostChannel) {
    super::spawn_task(move || {
        let started = std::time::Instant::now();
        let mut last_error: Option<String> = None;
        let mut games: Vec<GameItem> = Vec::new();
        for attempt in 0..3 {
            if attempt > 0 {
                std::thread::sleep(Duration::from_millis(40 + attempt * 60));
            }
            match fetch_page(&client) {
                Ok(list) => {
                    games = list;
                    last_error = None;
                    if !games.is_empty() {
                        break;
                    }
                }
                Err(error) => {
                    tracing::warn!(%error, attempt, "面板刷新游戏列表未成功");
                    last_error = Some(error);
                }
            }
        }
        if last_error.is_none() {
            apply_cached_icons(&mut games);
            if let Ok(value) = serde_json::to_value(&games) {
                let _ = channel.send("games", value);
            }
            fill_icons(&client, &mut games);
        }
        if let Ok(value) = serde_json::to_value(&games) {
            let _ = channel.send("games", value);
        }
        if let Some(error) = last_error {
            let _ = channel.send("message", JsonValue::from(error));
        } else {
            tracing::debug!(
                count = games.len(),
                elapsed_ms = started.elapsed().as_millis() as u64,
                "面板游戏列表刷新完成"
            );
        }
    });
}
