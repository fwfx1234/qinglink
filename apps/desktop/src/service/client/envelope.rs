//! 请求/响应信封：编解码、协议版本校验与能力协商。

use std::sync::Arc;
use std::sync::atomic::Ordering;

use qinglink_protocol::service_ipc::{
    Capabilities, DesktopCommand, DesktopRequest, SERVICE_IPC_VERSION,
};
use serde::de::DeserializeOwned;

use super::ServiceLinkState;
use super::inner::Inner;
use super::transport::Transport;
use crate::service::{ServiceError, UPGRADE_HINT};

/// Negotiate command support once per connection.
///
/// The cache lives in the shared state (`capabilities`), not in a worker-local
/// flag: `mark_disconnected` clears it, so a service restart drops the stale
/// answer and the next command re-negotiates instead of failing as
/// "unsupported" forever.
pub(super) fn ensure_negotiated(
    transport: &mut impl Transport,
    inner: &Arc<Inner>,
) -> Result<(), ServiceError> {
    if inner
        .state
        .lock()
        .map(|state| state.capabilities.is_some())
        .unwrap_or(false)
    {
        return Ok(());
    }
    let capabilities = match exchange(transport, DesktopCommand::Capabilities, inner) {
        Ok(value) => decode::<Capabilities>(value)?,
        // 旧服务没有 capabilities 命令：按"全部能力都试一次"处理，让服务自己用
        // UNKNOWN_COMMAND 拒绝不支持的部分，而不是桌面端先把整条链路掐断。
        Err(ServiceError::Unsupported(_)) => legacy_capabilities(),
        Err(error) => return Err(error),
    };
    if let Ok(mut state) = inner.state.lock() {
        state.capabilities = Some(capabilities);
    }
    Ok(())
}

/// 旧服务的兼容能力集：版本不匹配也允许调用已实现的命令。
fn legacy_capabilities() -> Capabilities {
    Capabilities {
        management: true,
        pairing: true,
        pause: true,
        devices: true,
        catalog: true,
        catalog_management: true,
        app_add: true,
        app_launch: true,
        app_icon_manage: true,
        keep_awake: true,
        power_schedule: true,
    }
}

/// One request/response exchange with correlation and version checks.
///
/// 版本不同不再是断路条件：管道能应答就说明服务还活着，已实现的命令照常调用，
/// 未实现的命令由服务用 `UNKNOWN_COMMAND` 明确拒绝。链路状态标为 `ProtocolMismatch`
/// 只是为了让界面提示"建议更新两端"。
pub(super) fn exchange(
    transport: &mut impl Transport,
    command: DesktopCommand,
    inner: &Arc<Inner>,
) -> Result<serde_json::Value, ServiceError> {
    let request = DesktopRequest {
        version: SERVICE_IPC_VERSION,
        request_id: format!(
            "desktop-{}-{}",
            std::process::id(),
            inner.next_request.fetch_add(1, Ordering::Relaxed)
        ),
        command,
    };
    let response = transport.request(&request, &inner.stop)?;
    note_service_version(inner, Some(response.version));
    if response.version != SERVICE_IPC_VERSION {
        tracing::warn!(
            service = response.version,
            desktop = SERVICE_IPC_VERSION,
            "服务协议版本不同，按兼容模式继续；不支持的命令会单独失败"
        );
        if let Ok(mut state) = inner.state.lock() {
            state.service_version = Some(response.version);
            if state.connected {
                state.link_state = super::ServiceLinkState::ProtocolMismatch;
            }
            state.last_error = Some(format!(
                "服务协议版本 {} 与桌面端 {} 不同，建议更新；已按兼容模式连接",
                response.version, SERVICE_IPC_VERSION
            ));
        }
    }
    // 旧服务的应答没有 request_id；空值视为兼容，不把它当成损坏的响应。
    if !response.request_id.is_empty() && response.request_id != request.request_id {
        return Err(ServiceError::Internal("服务响应 request_id 不匹配".into()));
    }
    if !response.ok {
        return Err(classify_refusal(response.code, response.message));
    }
    Ok(response.payload)
}

/// Classify a refusal code the service sent in a well-formed envelope.
fn classify_refusal(code: String, message: String) -> ServiceError {
    match code.as_str() {
        "UNKNOWN_COMMAND" => ServiceError::Unsupported(if message.trim().is_empty() {
            UPGRADE_HINT.to_string()
        } else {
            message
        }),
        "UNAUTHORIZED_DESKTOP" => ServiceError::Unauthorized(if message.trim().is_empty() {
            "桌面端身份未获授权，请在 nsh 面板「管理」页选择「修复服务 / 重新授权」".to_string()
        } else {
            message
        }),
        _ => ServiceError::Rejected { code, message },
    }
}

/// Remember the protocol version a peer reported, for the admin diagnostics.
fn note_service_version(inner: &Arc<Inner>, version: Option<u32>) {
    if let Ok(mut state) = inner.state.lock()
        && state.service_version != version
    {
        state.service_version = version;
    }
}

/// 把信封里的 payload 解码为调用方期望的类型。
pub(super) fn decode<T: DeserializeOwned>(value: serde_json::Value) -> Result<T, ServiceError> {
    serde_json::from_value(value)
        .map_err(|_| ServiceError::Internal("服务响应格式错误，请升级或修复服务".into()))
}

/// Message shown to a caller while the link is not usable.
pub(super) fn disconnected_message(state: ServiceLinkState) -> String {
    match state {
        ServiceLinkState::ProtocolMismatch => {
            "服务协议版本过旧，请在 nsh 面板「管理」页选择「修复服务 / 重新授权」".into()
        }
        ServiceLinkState::Unauthorized => {
            "服务未授权当前桌面端，请在 nsh 面板「管理」页选择「修复服务 / 重新授权」".into()
        }
        ServiceLinkState::Connecting => "正在连接服务，请稍后重试".into(),
        ServiceLinkState::Connected | ServiceLinkState::Unreachable => {
            "服务未连接，请先安装并启动 QingLinkService".into()
        }
    }
}
