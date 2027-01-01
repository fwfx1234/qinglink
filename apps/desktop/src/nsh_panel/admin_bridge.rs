//! 完整管理窗口的 host handler：提供应用、设备、日志等管理数据的读写。
//!
//! 所有调用仍在后台线程执行并用 `HostReply` 应答；引擎线程只做参数提取。

use nsh_engine::{HostChannel, HostReply, JsonValue};
use qinglink_protocol::service_ipc::DesktopCommand;
use std::sync::Arc;
use std::time::Duration;

use super::admin_actions;
use super::spawn_task;
use crate::input_install;
use crate::logging::LogFilter;
use crate::service::ServiceClient;
use crate::state::DesktopState;

/// 管理窗口并发补齐图标的线程数：与快捷面板（`games::ICON_WORKERS`）一致。
///
/// 原先对最多 100 个条目逐个同步取图标，单条 2 秒超时串起来能超过前端 15 秒预算，
/// 应用页就会整页失败；并发后与面板首屏一样是若干个短 IPC。
const ADMIN_ICON_WORKERS: usize = 6;

/// 挂管理窗口专用的 host 函数；通用面板函数由 `bridge::attach_handlers` 单独挂。
pub(crate) fn attach_admin_handlers(
    client: ServiceClient,
    state: Arc<DesktopState>,
    channel: &HostChannel,
) {
    register(channel, "admin_snapshot", {
        let client = client.clone();
        let state = Arc::clone(&state);
        move |_| snapshot(&client, &state)
    });

    register(channel, "admin_apps", {
        let client = client.clone();
        move |data| {
            let kind = string(data, "kind", "game");
            let query = data
                .get("query")
                .and_then(JsonValue::as_str)
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .map(str::to_string);
            call(
                &client,
                DesktopCommand::ListApps {
                    kind,
                    offset: 0,
                    limit: 100,
                    query,
                    include_hidden: true,
                    favorite_only: false,
                },
            )
        }
    });

    register(channel, "admin_app_icons", {
        let client = client.clone();
        move |data| {
            let items = data
                .get("items")
                .and_then(JsonValue::as_array)
                .cloned()
                .unwrap_or_default();
            let pending: Vec<(String, Option<i64>)> = items
                .iter()
                .take(100)
                .filter_map(|item| {
                    let id = item.get("id").and_then(JsonValue::as_str)?;
                    let has_icon = item
                        .get("has_icon")
                        .and_then(JsonValue::as_bool)
                        .unwrap_or(false);
                    if !has_icon {
                        return None;
                    }
                    let version = item.get("icon_updated_at").and_then(JsonValue::as_i64);
                    Some((id.to_string(), version))
                })
                .collect();
            let next = std::sync::atomic::AtomicUsize::new(0);
            let resolved = std::sync::Mutex::new(Vec::with_capacity(pending.len()));
            std::thread::scope(|scope| {
                for _ in 0..pending.len().min(ADMIN_ICON_WORKERS) {
                    scope.spawn(|| {
                        loop {
                            let index = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                            let Some((id, version)) = pending.get(index) else {
                                break;
                            };
                            if let Some(url) = super::games::fetch_icon(&client, id, *version)
                                && let Ok(mut resolved) = resolved.lock()
                            {
                                resolved.push((id.clone(), url));
                            }
                        }
                    });
                }
            });
            let icons: serde_json::Map<String, JsonValue> = resolved
                .into_inner()
                .map(|items| {
                    items
                        .into_iter()
                        .map(|(id, url)| (id, JsonValue::from(url)))
                        .collect()
                })
                .unwrap_or_default();
            Ok(serde_json::json!({ "icons": icons }))
        }
    });

    register(channel, "admin_icon_candidates", {
        let client = client.clone();
        move |data| {
            call(
                &client,
                DesktopCommand::ListAppIcons {
                    id: string(data, "id", ""),
                },
            )
        }
    });

    register(channel, "admin_devices", {
        let client = client.clone();
        move |data| {
            let offset = data.get("offset").and_then(JsonValue::as_u64).unwrap_or(0) as usize;
            let limit = data
                .get("limit")
                .and_then(JsonValue::as_u64)
                .unwrap_or(100)
                .min(100) as usize;
            call(
                &client,
                DesktopCommand::ListDevices {
                    offset,
                    limit: limit.max(1),
                },
            )
        }
    });

    register(channel, "admin_logs", {
        let state = Arc::clone(&state);
        move |data| {
            let offset = data.get("offset").and_then(JsonValue::as_u64).unwrap_or(0) as usize;
            let limit = data
                .get("limit")
                .and_then(JsonValue::as_u64)
                .unwrap_or(150)
                .min(300) as usize;
            let search = data.get("search").and_then(JsonValue::as_str).unwrap_or("");
            let filter = LogFilter {
                search: (!search.is_empty()).then(|| search.to_string()),
                ..LogFilter::default()
            };
            serde_json::to_value(state.logs.query(&filter, offset, limit))
                .map_err(|error| format!("日志编码失败：{error}"))
        }
    });

    register(channel, "admin_action", {
        let client = client.clone();
        let state = Arc::clone(&state);
        move |data| admin_actions::run_action(&client, &state, data)
    });

    // 程序更新：状态快照 + 检查/下载/安装三个动作。检查与下载在后台线程进行，
    // register 的 task 只负责派生，立即返回，前端靠轮询 update_status 跟进进度。
    register(channel, "update_status", {
        let update = state.update.clone();
        move |_| {
            serde_json::to_value(super::update::status(&update))
                .map_err(|error| format!("更新状态编码失败：{error}"))
        }
    });
    register(channel, "update_check", {
        let update = state.update.clone();
        move |_| {
            super::update::check(update.clone());
            Ok(JsonValue::Null)
        }
    });
    register(channel, "update_download", {
        let update = state.update.clone();
        move |_| {
            super::update::download(update.clone());
            Ok(JsonValue::Null)
        }
    });
    register(channel, "update_install", {
        let update = state.update.clone();
        move |_| super::update::install(update.clone()).map(|()| JsonValue::Null)
    });
}

/// 概览与设置/诊断共用的一份快照：本地设置镜像 + 服务状态 + 远端 snapshot。
///
/// 三个可能阻塞的读取（服务快照、目录统计、本机安装状态）并行执行，总耗时从三者之和
/// 降为最慢一项（服务调用各限 1.5 秒，安装状态含一次 0.5 秒的本地健康探测）。
/// 远端命令失败时降级为 `null`，服务未授权/离线时也要把本机状态与日志统计返回给界面，
/// 避免整个管理窗口停在“正在读取服务状态…”。
fn snapshot(client: &ServiceClient, state: &DesktopState) -> Result<JsonValue, String> {
    let started = std::time::Instant::now();
    let service = serde_json::to_value(client.status()).map_err(|error| error.to_string())?;
    let (remote_result, catalog_result, install_result) = std::thread::scope(|scope| {
        let remote = scope.spawn(|| {
            call_with_timeout(
                client,
                DesktopCommand::GetSnapshot {
                    desktop_unlocked: true,
                },
                Duration::from_millis(1500),
            )
        });
        let catalog = scope.spawn(|| {
            call_with_timeout(
                client,
                DesktopCommand::GetCatalogStats,
                Duration::from_millis(1500),
            )
        });
        let install = scope.spawn(input_install::inspect);
        (
            remote
                .join()
                .unwrap_or_else(|_| Err("读取服务快照线程异常".to_string())),
            catalog
                .join()
                .unwrap_or_else(|_| Err("读取目录统计线程异常".to_string())),
            install.join(),
        )
    });
    let mut remote_error: Option<String> = None;
    let remote = match remote_result {
        Ok(value) => value,
        Err(error) => {
            tracing::debug!(%error, "管理快照：读取服务快照失败，降级为空");
            remote_error = Some(error);
            JsonValue::Null
        }
    };
    let catalog = match catalog_result {
        Ok(value) => value,
        Err(error) => {
            tracing::debug!(%error, "管理快照：读取目录统计失败，降级为空");
            JsonValue::Null
        }
    };
    let install_result = install_result.map_err(|_| "安装状态探测线程异常".to_string())?;
    let install = serde_json::to_value(install_result)
        .map_err(|error| format!("序列化安装状态失败：{error}"))?;
    let remote_keep_awake = remote.get("keep_awake").and_then(JsonValue::as_bool);
    let settings = &state.settings;
    tracing::debug!(
        elapsed_ms = started.elapsed().as_millis() as u64,
        "管理快照完成"
    );
    Ok(serde_json::json!({
        "service": service,
        "remote": remote,
        "remote_error": remote_error,
        "catalog": catalog,
        "install": install,
        "settings": {
            "autostart": settings.autostart(),
            "keep_awake": remote_keep_awake.unwrap_or_else(|| settings.keep_awake()),
            "debug_log": settings.debug_log(),
            "gamepad_panel": settings.gamepad_panel(),
        },
        "logs": state.logs.stats(),
    }))
}

/// 把同步任务包成规范的 `HostReply` 流程。
///
/// 后台任务在独立线程执行；即使任务 panic 也要 `reject`，否则前端 Promise 会永远悬挂、
/// 整页停在加载态。
fn register<F>(channel: &HostChannel, name: &'static str, task: F)
where
    F: Fn(&serde_json::Map<String, JsonValue>) -> Result<JsonValue, String> + Send + Sync + 'static,
{
    let task = Arc::new(task);
    channel.handle(name, move |call| {
        let data = call.data().as_object().cloned().unwrap_or_default();
        let reply: Option<HostReply> = call.into_reply();
        let task = Arc::clone(&task);
        spawn_task(move || {
            let started = std::time::Instant::now();
            let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| task(&data)));
            match outcome {
                Ok(Ok(value)) => {
                    tracing::debug!(
                        handler = name,
                        elapsed_ms = started.elapsed().as_millis() as u64,
                        "管理窗口 host 调用完成"
                    );
                    if let Some(reply) = reply {
                        reply.resolve(value);
                    }
                }
                Ok(Err(error)) => {
                    tracing::debug!(handler = name, %error, "管理窗口 host 调用被拒绝");
                    if let Some(reply) = reply {
                        reply.reject(error);
                    }
                }
                Err(_) => {
                    tracing::error!(handler = name, "管理窗口 host 调用内部异常");
                    if let Some(reply) = reply {
                        reply.reject("管理窗口内部错误".to_string());
                    }
                }
            }
        });
    });
}

fn call(client: &ServiceClient, command: DesktopCommand) -> Result<JsonValue, String> {
    call_with_timeout(client, command, Duration::from_secs(5))
}

fn call_with_timeout(
    client: &ServiceClient,
    command: DesktopCommand,
    timeout: Duration,
) -> Result<JsonValue, String> {
    let started = std::time::Instant::now();
    let result = client
        .call_blocking(command.clone(), timeout)
        .map_err(|error| error.to_string());
    if let Err(error) = &result {
        tracing::debug!(
            ?command,
            elapsed_ms = started.elapsed().as_millis() as u64,
            %error,
            "管理窗口服务调用失败"
        );
    }
    result
}

fn string(data: &serde_json::Map<String, JsonValue>, key: &str, default: &str) -> String {
    data.get(key)
        .and_then(JsonValue::as_str)
        .unwrap_or(default)
        .to_string()
}
