//! 面板与后端的桥：把 TSX 的 `host.call` 落到本机动作。
//!
//! `HostChannel` 的 handler 跑在 nsh 引擎线程，必须立即返回（不能阻塞、不能碰 UI）。
//! 每个 handler 把请求交给后台线程，线程完成后用 `HostReply` 应答，避免 TSX 侧超时报黄字。

use nsh_engine::{HostChannel, HostReply, JsonValue};
use qinglink_windows::platform_windows::{
    focus_window, get_volume, volume_down, volume_mute, volume_up,
};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::{admin_bridge, games, request_close, spawn_task, system};
use crate::input_install::{self, InputOperation, SharedInputInstallState};
use crate::service::ServiceClient;

/// 把后端 handler 挂到一个 host channel 上。返回该 channel 供 `AppView` 加载前设置。
pub(crate) fn attach_handlers(
    client: ServiceClient,
    install_state: SharedInputInstallState,
    channel: &HostChannel,
    close: Arc<dyn Fn() + Send + Sync>,
) {
    let list_client = client.clone();
    let list_channel = channel.clone();
    channel.handle("list_games", move |call| {
        let reply = call.into_reply();
        let client = list_client.clone();
        let channel = list_channel.clone();
        spawn_task(move || match games::fetch(&client, true) {
            Ok(list) => {
                let value = serde_json::to_value(list).unwrap_or_default();
                let _ = channel.send("games", value.clone());
                resolve(reply, value);
            }
            Err(error) => {
                tracing::warn!(%error, "面板读取游戏列表失败");
                let _ = channel.send("message", JsonValue::from(error.clone()));
                reject(reply, error);
            }
        });
    });

    let close_panel = Arc::clone(&close);
    channel.handle("close_panel", move |call| {
        close_panel();
        call.resolve(JsonValue::Null);
    });

    channel.handle("log_error", move |call| {
        let source = call
            .data()
            .get("source")
            .and_then(JsonValue::as_str)
            .unwrap_or("unknown")
            .to_string();
        let error = call
            .data()
            .get("error")
            .and_then(JsonValue::as_str)
            .unwrap_or("")
            .to_string();
        tracing::warn!(source = %source, error = %error, "面板前端错误");
        call.resolve(JsonValue::Null);
    });

    let status_channel = channel.clone();
    channel.handle("service_status", move |call| {
        let reply = call.into_reply();
        let channel = status_channel.clone();
        spawn_task(move || {
            let value = serde_json::to_value(input_install::inspect()).unwrap_or_default();
            let _ = channel.send("service_status", value.clone());
            resolve(reply, value);
        });
    });

    let repair_channel = channel.clone();
    let repair_state = Arc::clone(&install_state);
    channel.handle("repair_service", move |call| {
        let reply = call.into_reply();
        let channel = repair_channel.clone();
        let shared = Arc::clone(&repair_state);
        spawn_task(move || match repair_service(&shared) {
            Ok(text) => {
                let _ = channel.send("message", JsonValue::from(text.clone()));
                let status = serde_json::to_value(input_install::inspect()).unwrap_or_default();
                let _ = channel.send("service_status", status);
                resolve(reply, JsonValue::from(text));
            }
            Err(error) => {
                let _ = channel.send("message", JsonValue::from(error.clone()));
                reject(reply, error);
            }
        });
    });

    let windows_channel = channel.clone();
    channel.handle("list_windows", move |call| {
        let reply = call.into_reply();
        let channel = windows_channel.clone();
        spawn_task(move || {
            let value = serde_json::to_value(system::collect_windows()).unwrap_or_default();
            let _ = channel.send("windows", value.clone());
            resolve(reply, value);
        });
    });

    let processes_channel = channel.clone();
    channel.handle("list_processes", move |call| {
        let reply = call.into_reply();
        let channel = processes_channel.clone();
        spawn_task(move || {
            let value = serde_json::to_value(system::collect_processes()).unwrap_or_default();
            let _ = channel.send("processes", value.clone());
            resolve(reply, value);
        });
    });

    channel.handle("kill_process", move |call| {
        let pid = call
            .data()
            .get("pid")
            .and_then(JsonValue::as_u64)
            .unwrap_or(0) as u32;
        let reply = call.into_reply();
        spawn_task(move || match system::kill_process(pid) {
            Ok(()) => resolve(reply, JsonValue::Null),
            Err(error) => reject(reply, error),
        });
    });

    channel.handle("close_window", move |call| {
        let hwnd = call
            .data()
            .get("hwnd")
            .and_then(JsonValue::as_u64)
            .unwrap_or(0) as usize;
        let reply = call.into_reply();
        spawn_task(move || match system::close_window_by_hwnd(hwnd) {
            Ok(()) => resolve(reply, JsonValue::Null),
            Err(error) => reject(reply, error),
        });
    });

    let switch_channel = channel.clone();
    channel.handle("switch_window", move |call| {
        let hwnd = call
            .data()
            .get("hwnd")
            .and_then(JsonValue::as_u64)
            .unwrap_or(0) as usize;
        let reply = call.into_reply();
        let channel = switch_channel.clone();
        spawn_task(move || match focus_window(hwnd) {
            Ok(()) => {
                let _ = channel.send("message", JsonValue::from("已切换窗口"));
                request_close();
                resolve(reply, JsonValue::Null);
            }
            Err(error) => {
                let message = format!("切换失败：{error}");
                let _ = channel.send("message", JsonValue::from(message.clone()));
                reject(reply, message);
            }
        });
    });

    let launch_client = client.clone();
    let launch_channel = channel.clone();
    channel.handle("launch", move |call| {
        let id = call
            .data()
            .get("id")
            .and_then(JsonValue::as_str)
            .unwrap_or("")
            .to_string();
        let reply = call.into_reply();
        let client = launch_client.clone();
        let channel = launch_channel.clone();
        spawn_task(move || {
            let result = client
                .call_blocking(
                    qinglink_protocol::service_ipc::DesktopCommand::LaunchApp { id: id.clone() },
                    Duration::from_secs(5),
                )
                .map(|_| ());
            match result {
                Ok(()) => {
                    games::record_launch(&id);
                    let _ = channel.send("message", JsonValue::from("已请求启动"));
                    request_close();
                    resolve(reply, JsonValue::Null);
                }
                Err(error) => {
                    let message = format!("启动失败：{error}");
                    let _ = channel.send("message", JsonValue::from(message.clone()));
                    reject(reply, message);
                }
            }
        });
    });

    let close_client = client.clone();
    let close_channel = channel.clone();
    channel.handle("close", move |call| {
        let exe_path = call
            .data()
            .get("exe_path")
            .and_then(JsonValue::as_str)
            .unwrap_or("")
            .to_string();
        let reply = call.into_reply();
        let client = close_client.clone();
        let channel = close_channel.clone();
        spawn_task(move || match games::close_by_exe(&exe_path) {
            Ok(count) => {
                let text = if count > 0 {
                    "已结束游戏进程"
                } else {
                    "未找到运行中的进程"
                };
                let _ = channel.send("message", JsonValue::from(text));
                games::refresh(&client, &channel);
                resolve(reply, JsonValue::Null);
            }
            Err(error) => {
                let message = format!("关闭失败：{error}");
                let _ = channel.send("message", JsonValue::from(message.clone()));
                reject(reply, message);
            }
        });
    });

    channel.handle("sleep", move |call| {
        call.resolve(JsonValue::Null);
        spawn_task(|| match qinglink_windows::power::sleep(false) {
            Ok(()) => tracing::info!("已从手柄面板让系统睡眠"),
            Err(error) => tracing::error!(%error, "面板睡眠调用失败"),
        });
    });

    let volume_channel = channel.clone();
    channel.handle("get_volume", move |call| {
        let reply = call.into_reply();
        let channel = volume_channel.clone();
        spawn_task(move || match volume_payload(get_volume()) {
            Ok(value) => {
                let _ = channel.send("volume_status", value.clone());
                resolve(reply, value);
            }
            Err(error) => reject(reply, error),
        });
    });

    let volume_up_channel = channel.clone();
    channel.handle("volume_up", move |call| {
        let reply = call.into_reply();
        let channel = volume_up_channel.clone();
        spawn_task(move || match volume_up().and_then(|()| get_volume()) {
            Ok(status) => {
                let value = volume_payload(Ok(status)).unwrap_or(JsonValue::Null);
                let _ = channel.send("volume_status", value.clone());
                resolve(reply, value);
            }
            Err(error) => reject(reply, format!("提高音量失败：{error}")),
        });
    });

    let volume_down_channel = channel.clone();
    channel.handle("volume_down", move |call| {
        let reply = call.into_reply();
        let channel = volume_down_channel.clone();
        spawn_task(move || match volume_down().and_then(|()| get_volume()) {
            Ok(status) => {
                let value = volume_payload(Ok(status)).unwrap_or(JsonValue::Null);
                let _ = channel.send("volume_status", value.clone());
                resolve(reply, value);
            }
            Err(error) => reject(reply, format!("降低音量失败：{error}")),
        });
    });

    // 音频输出通道与显示分辨率（面板「管理」页）。
    super::media::attach_media_handlers(channel);

    let volume_mute_channel = channel.clone();
    channel.handle("volume_mute", move |call| {
        let reply = call.into_reply();
        let channel = volume_mute_channel.clone();
        spawn_task(move || match volume_mute().and_then(|()| get_volume()) {
            Ok(status) => {
                let value = volume_payload(Ok(status)).unwrap_or(JsonValue::Null);
                let _ = channel.send("volume_status", value.clone());
                resolve(reply, value);
            }
            Err(error) => reject(reply, format!("切换静音失败：{error}")),
        });
    });
}

/// Core Audio 的状态结构转成 JSON 载荷，便于 TSX 直接显示百分比与静音态。
fn volume_payload(
    result: anyhow::Result<qinglink_protocol::VolumeStatus>,
) -> Result<JsonValue, String> {
    match result {
        Ok(status) => {
            serde_json::to_value(status).map_err(|error| format!("音量状态编码失败：{error}"))
        }
        Err(error) => Err(format!("读取音量失败：{error}")),
    }
}

/// 提权重装/重登记服务，等待 UAC 结论后返回给面板。
///
/// `start_elevated` 自己会起提权线程并写回 `install_state`，这里只负责轮询它的
/// 完成状态。轮询在面板的后台任务里，不占用 nsh 引擎线程或主线程。
pub(crate) fn repair_service(shared: &SharedInputInstallState) -> Result<String, String> {
    if !input_install::package_available() {
        return Err("未内嵌安全输入服务，请重新构建桌面端".into());
    }
    // `start_elevated` 自己用 `busy` 原子判定是否启动；已有操作时直接返回，
    // 这里统一轮询到该操作结束，并发点击会等待同一结果而不是报“已有操作正在进行”。
    input_install::start_elevated(shared, InputOperation::Install);
    let started = Instant::now();
    loop {
        std::thread::sleep(Duration::from_millis(150));
        let finished = shared
            .lock()
            .ok()
            .filter(|state| !state.busy)
            .map(|state| state.result_message.clone());
        if let Some(message) = finished {
            let message = message.unwrap_or_else(|| "服务修复已完成".into());
            // `start_elevated` 在未内嵌安装包时只写提示、不置 busy，轮询会立刻拿到
            // 这条提示；把任何非“进行中”的提示都当成功会让界面把缺失安装包报成修好。
            return if message.starts_with("安全输入操作失败")
                || message.starts_with("未内嵌安全输入服务")
                || message.starts_with("程序未内嵌安全输入服务")
            {
                Err(message)
            } else {
                Ok(message)
            };
        }
        if started.elapsed() > Duration::from_secs(300) {
            return Err("等待管理员授权超时，请确认 UAC 对话框".into());
        }
    }
}

/// 后台任务异步应答 host.call：未应答的调用会在 TSX 侧超时并显示黄字。
fn resolve(reply: Option<HostReply>, value: JsonValue) {
    if let Some(reply) = reply {
        reply.resolve(value);
    }
}

fn reject(reply: Option<HostReply>, message: impl Into<String>) {
    if let Some(reply) = reply {
        reply.reject(message);
    }
}

/// 管理窗口附加 handler；快捷面板不会注册这些能力。
pub(crate) fn attach_admin_handlers(
    client: ServiceClient,
    state: Arc<crate::state::DesktopState>,
    channel: &HostChannel,
) {
    admin_bridge::attach_admin_handlers(client, state, channel);
}

/// 让 host params 带上首屏数据（只放本地窗口，游戏列表后台拉）。
pub(super) fn initial_params() -> serde_json::Map<String, JsonValue> {
    let mut params = games::initial_params();
    if let Ok(value) = serde_json::to_value(system::collect_windows()) {
        params.insert("windows".into(), value);
    }
    params
}

/// 面板打开后补最新数据。
pub(super) fn refresh_on_open(client: ServiceClient, channel: HostChannel) {
    games::refresh_on_open(client, channel.clone());
    spawn_task(move || {
        if let Ok(value) = serde_json::to_value(system::collect_windows()) {
            let _ = channel.send("windows", value);
        }
        if let Ok(value) = serde_json::to_value(system::collect_processes()) {
            let _ = channel.send("processes", value);
        }
    });
}
