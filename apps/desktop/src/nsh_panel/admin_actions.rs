//! 管理窗口的写操作分发：把 `admin_action` 的 action 名落到服务命令或本机设置。

use nsh_engine::JsonValue;
use qinglink_protocol::service_ipc::DesktopCommand;
use std::sync::Arc;
use std::time::Duration;

use super::bridge::repair_service;
use crate::input_install;
use crate::service::ServiceClient;
use crate::state::DesktopState;

/// 执行一个管理动作；所有分支都在 handler 的后台线程里调用。
pub(super) fn run_action(
    client: &ServiceClient,
    state: &Arc<DesktopState>,
    data: &serde_json::Map<String, JsonValue>,
) -> Result<JsonValue, String> {
    let action = string(data, "action", "");
    let id = string(data, "id", "");
    let value = string(data, "value", "");
    let enabled = data
        .get("enabled")
        .and_then(JsonValue::as_bool)
        .unwrap_or(false);
    match action.as_str() {
        "pause" => call(client, DesktopCommand::SetPaused { paused: true }),
        "resume" => call(client, DesktopCommand::SetPaused { paused: false }),
        "reconnect" => {
            client.reconnect();
            Ok(JsonValue::Null)
        }
        "repair" => {
            let message = repair_service(&state.install_state)?;
            // 修复会重装服务并重写 trusted-desktop.json（登记当前桌面端 hash）。
            // 主动重连让桌面端立刻丢弃旧的能力缓存并重新协商；否则 worker 要等退避
            // 结束才会再试，界面会出现"服务已修好却依然读不到状态"。
            client.reconnect();
            Ok(JsonValue::from(message))
        }
        "restart_service" => {
            let message = input_install::restart_service_elevated()
                .map_err(|error| format!("重启服务失败：{error}"))?;
            // 服务重启后管道句柄全换，旧连接已失效；同样立即重连恢复管理通道。
            client.reconnect();
            Ok(JsonValue::from(message))
        }
        "stop_service" => {
            // 停止服务是唯一显式的服务关闭入口（托盘 / 管理窗口退出都不停服务）。
            // 提权由安全输入子系统完成，会弹 UAC。
            let message = input_install::stop_service_elevated()
                .map_err(|error| format!("关闭服务失败：{error}"))?;
            // 服务已停，管道必然失效；重连让界面很快反映"未连接"，而不是停留在旧快照。
            client.reconnect();
            Ok(JsonValue::from(message))
        }
        "exit_desktop" => {
            crate::nsh_admin::request_exit();
            Ok(JsonValue::Null)
        }
        "rename" => call(client, DesktopCommand::RenameApp { id, name: value }),
        "hidden" => call(
            client,
            DesktopCommand::SetAppHidden {
                id,
                hidden: enabled,
            },
        ),
        "favorite" => call(
            client,
            DesktopCommand::SetAppFavorite {
                id,
                favorite: enabled,
            },
        ),
        "pinned" => call(
            client,
            DesktopCommand::SetAppPinned {
                id,
                pinned: enabled,
            },
        ),
        "delete" => call(client, DesktopCommand::DeleteApp { id }),
        "launch" => call(client, DesktopCommand::LaunchApp { id }),
        "rescan" => call(
            client,
            DesktopCommand::RescanApps {
                kind: string(data, "kind", "game"),
            },
        ),
        "add_app" => {
            let args = data
                .get("args")
                .and_then(JsonValue::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(JsonValue::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            call(
                client,
                DesktopCommand::AddApp {
                    path: string(data, "path", ""),
                    name: string(data, "name", ""),
                    kind: string(data, "kind", "game"),
                    args,
                },
            )
        }
        "refresh_icon" => {
            let icon_path = value.trim();
            call(
                client,
                DesktopCommand::RefreshAppIcon {
                    id,
                    icon_path: (!icon_path.is_empty()).then(|| icon_path.to_string()),
                },
            )
        }
        "revoke_device" => call(client, DesktopCommand::RevokeDevice { device_id: id }),
        "cancel_pairing" => call(client, DesktopCommand::CancelPairing { pairing_id: id }),
        "keep_awake" => {
            let result = call(client, DesktopCommand::SetKeepAwake { enabled })?;
            let applied = result.as_bool().unwrap_or(enabled);
            state.settings.set_keep_awake(applied);
            Ok(JsonValue::from(applied))
        }
        "set_power_schedule" => {
            let schedule: qinglink_protocol::PowerSchedule = data
                .get("schedule")
                .cloned()
                .ok_or_else(|| "缺少定时电源计划参数".to_string())
                .and_then(|value| {
                    serde_json::from_value(value)
                        .map_err(|error| format!("定时电源计划格式无效：{error}"))
                })?;
            call(client, DesktopCommand::SetPowerSchedule { schedule })
        }
        "debug_log" => {
            // 先持久化再改镜像：持久化失败时界面与 Xbox 键行为必须保持一致，
            // 否则会出现"界面已切换、实际未生效"的错乱状态。
            state
                .preferences
                .set_debug_logging(enabled)
                .map_err(|error| format!("保存调试日志设置失败：{error}"))?;
            state.logs.set_debug(enabled);
            state.settings.set_debug_log(enabled);
            Ok(JsonValue::from(enabled))
        }
        "autostart" => {
            let result = if enabled {
                qinglink_windows::autostart::enable()
            } else {
                qinglink_windows::autostart::disable()
            };
            result.map_err(|error| format!("设置开机自启失败：{error}"))?;
            state.settings.set_autostart(enabled);
            Ok(JsonValue::from(enabled))
        }
        "gamepad_panel" => {
            // 先持久化再改镜像：持久化失败时保持镜像不变，避免界面已切换、
            // 但 Xbox 键唤起逻辑实际被关闭（或相反）的错乱。写入成功后镜像立即生效。
            state
                .preferences
                .set_gamepad_panel_enabled(enabled)
                .map_err(|error| format!("保存手柄窗口设置失败：{error}"))?;
            state.settings.set_gamepad_panel(enabled);
            Ok(JsonValue::from(enabled))
        }
        "clear_logs" => state
            .logs
            .clear()
            .map(JsonValue::from)
            .map_err(|error| format!("清空日志失败：{error}")),
        _ => Err(format!("未知管理操作：{action}")),
    }
}

fn call(client: &ServiceClient, command: DesktopCommand) -> Result<JsonValue, String> {
    client
        .call_blocking(command, Duration::from_secs(5))
        .map_err(|error| error.to_string())
}

fn string(data: &serde_json::Map<String, JsonValue>, key: &str, default: &str) -> String {
    data.get(key)
        .and_then(JsonValue::as_str)
        .unwrap_or(default)
        .to_string()
}
