//! 面板「启动游戏」的异步状态机：受理即应答，终态用 `launch_state` 事件回传。
//!
//! 背景：服务端启动游戏可能先切显示模式再拉起进程，一次管道往返可能超过 1 秒。
//! 如果 `host.call("launch")` 一直等到成功才返回，前端只能停在“处理中”且无法显示
//! 进度；这里改为两段式：
//!
//! 1. handler 立刻 `resolve({ accepted: true })`，前端据此切换为行内「启动中」；
//! 2. 后台线程用 [`LAUNCH_TIMEOUT`] 调用服务，完成/失败/超时后 `send("launch_state")`。
//!
//! Steam 游戏多一段确认：`steam.exe -applaunch` 只是把请求交给 Steam 客户端，游戏进程
//! 可能十几秒到一分钟后才出现（冷启动 Steam、云同步、着色器编译、反作弊驱动）。服务
//! 调用成功只代表“已交给 Steam”，此时先发 `handoff`，再用 [`STEAM_CONFIRM_TIMEOUT`]
//! 轮询进程表，检测到游戏进程发 `launched`，到点仍未出现发 `unconfirmed`（不是失败）。
//!
//! 超时分层：服务调用 15 秒（本层，给出具体原因）< 前端 20 秒看门狗（兜底宿主异常）；
//! Steam 确认 90 秒 < 前端 100 秒看门狗。
//! 单飞：同一时刻只允许一个启动任务，连点或键盘/手柄同时触发不会重复拉起进程。

use nsh_engine::{HostChannel, HostReply, JsonValue};
use qinglink_protocol::service_ipc::DesktopCommand;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::launch_watch::{self, SteamGameProbe};
use super::{games, spawn_task};
use crate::service::{ServiceClient, ServiceError};

/// 服务侧 `LaunchApp` 调用上限：只覆盖「转交启动」这一段（切换显示模式 + 创建进程），
/// 正常远小于 1 秒；超时说明服务管道或显示模式切换卡住，不代表游戏没起来。
const LAUNCH_TIMEOUT: Duration = Duration::from_secs(15);

/// Steam 游戏交给客户端后的进程确认窗口：冷启动 Steam、云同步、着色器编译与反作弊
/// 驱动加载常见 10~60 秒，留 90 秒再判定“未检测到游戏进程”。
const STEAM_CONFIRM_TIMEOUT: Duration = Duration::from_secs(90);
const STEAM_CONFIRM_POLL: Duration = Duration::from_secs(1);

/// 正在启动的游戏 id：同一时刻只允许一个启动任务，避免连点重复拉起进程。
static ACTIVE_LAUNCH: Mutex<Option<String>> = Mutex::new(None);

/// 任务结束时自动释放单飞标记（包括 panic 展开路径）。
struct ActiveGuard;

impl Drop for ActiveGuard {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE_LAUNCH.lock() {
            *active = None;
        }
    }
}

fn begin(id: &str) -> Result<ActiveGuard, String> {
    let mut active = ACTIVE_LAUNCH
        .lock()
        .map_err(|_| "启动状态暂不可用".to_string())?;
    if let Some(current) = active.as_deref() {
        return Err(if current == id {
            "该游戏正在启动中，请稍候".into()
        } else {
            "正在启动另一个游戏，请稍候".into()
        });
    }
    *active = Some(id.to_owned());
    Ok(ActiveGuard)
}

/// 注册 `launch` host handler；`channel` 用于回推 `launch_state` 状态事件。
pub(super) fn attach(channel: &HostChannel, client: ServiceClient) {
    let launch_channel = channel.clone();
    channel.handle("launch", move |call| {
        let id = call
            .data()
            .get("id")
            .and_then(JsonValue::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let exe_path = call
            .data()
            .get("exe_path")
            .and_then(JsonValue::as_str)
            .unwrap_or("")
            .to_string();
        let reply = call.into_reply();
        if id.is_empty() {
            reject(reply, "缺少要启动的游戏 id");
            return;
        }
        let guard = match begin(&id) {
            Ok(guard) => guard,
            Err(message) => {
                reject(reply, message);
                return;
            }
        };
        // 先受理：前端立刻进入“启动中”并等待终态事件，不被慢服务阻塞。
        resolve(reply, serde_json::json!({ "accepted": true }));
        let channel = launch_channel.clone();
        let client = client.clone();
        spawn_task(move || {
            // Steam 游戏的“游戏进程已出现”相对启动前基线判断，必须在请求启动前采样。
            let mut probe = steam_probe(&id, &exe_path);
            let result =
                client.call_blocking(DesktopCommand::LaunchApp { id: id.clone() }, LAUNCH_TIMEOUT);
            // 派发结束即释放单飞标记：后面的确认阶段不再阻止用户启动别的游戏。
            drop(guard);
            let (payload, refresh) = match result {
                Ok(_) => {
                    games::record_launch(&id);
                    match probe.as_mut() {
                        Some(probe) => {
                            // 请求已交给 Steam，但游戏进程可能还要几十秒才出现。
                            let _ = channel.send(
                                "launch_state",
                                serde_json::json!({ "id": id, "state": "handoff" }),
                            );
                            if confirm_steam_game(probe) {
                                (serde_json::json!({ "id": id, "state": "launched" }), false)
                            } else {
                                (
                                    serde_json::json!({
                                        "id": id,
                                        "state": "unconfirmed",
                                        "message": format!(
                                            "已交给 Steam 启动，{} 秒内未检测到游戏进程；Steam 可能仍在登录、更新或校验文件",
                                            STEAM_CONFIRM_TIMEOUT.as_secs()
                                        ),
                                    }),
                                    true,
                                )
                            }
                        }
                        None => (serde_json::json!({ "id": id, "state": "launched" }), false),
                    }
                }
                Err(ServiceError::Timeout) => (
                    serde_json::json!({
                        "id": id,
                        "state": "timeout",
                        "message": format!(
                            "启动超时（{} 秒未响应），游戏可能仍在后台启动",
                            LAUNCH_TIMEOUT.as_secs()
                        ),
                    }),
                    true,
                ),
                Err(error) => (
                    serde_json::json!({
                        "id": id,
                        "state": "failed",
                        "message": format!("启动失败：{error}"),
                    }),
                    false,
                ),
            };
            let value = serde_json::to_value(payload).unwrap_or(JsonValue::Null);
            if let Err(error) = channel.send("launch_state", value) {
                tracing::warn!(%error, "无法把启动结果送到面板");
            }
            // 先通知前端再看列表：超时/未确认不等于没启动，刷新运行状态可能要走图标 IPC，
            // 不能拖慢结果提示的到达时间。
            if refresh {
                games::refresh(&client, &channel);
            }
        });
    });
}

/// 只为可检测的 Steam 游戏建立进程探针；基线在调用启动前采样。
fn steam_probe(id: &str, exe_path: &str) -> Option<SteamGameProbe> {
    if !id.starts_with("steam:") || exe_path.trim().is_empty() {
        return None;
    }
    let mut probe = SteamGameProbe::new(exe_path);
    if !probe.can_detect() {
        return None;
    }
    probe.capture_baseline();
    Some(probe)
}

/// 轮询等待 Steam 拉起游戏进程；到点仍未出现返回 `false`。
fn confirm_steam_game(probe: &mut SteamGameProbe) -> bool {
    let deadline = Instant::now() + STEAM_CONFIRM_TIMEOUT;
    let mut system = launch_watch::new_system();
    loop {
        std::thread::sleep(STEAM_CONFIRM_POLL);
        if probe.poll(&mut system) {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
    }
}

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
