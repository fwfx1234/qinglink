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
        "repair" => repair_service(&state.install_state).map(JsonValue::from),
        "restart_service" => input_install::restart_service_elevated()
            .map(JsonValue::from)
            .map_err(|error| format!("重启服务失败：{error}")),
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
        "debug_log" => {
            state.logs.set_debug(enabled);
            state.settings.set_debug_log(enabled);
            state
                .preferences
                .set_debug_logging(enabled)
                .map_err(|error| format!("保存调试日志设置失败：{error}"))?;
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
