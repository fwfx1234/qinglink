//! 手柄面板的系统媒体切换：音频输出通道与显示器分辨率。
//!
//! 这两个动作都直接调用本机 Win32（桌面进程运行在交互会话），不需要经过服务 IPC。
//! 所有 host handler 都在后台线程执行，完成后用 `HostReply` 应答并广播最新状态。

use nsh_engine::{HostChannel, HostReply, JsonValue};
use qinglink_protocol::{DisplayInfoResponse, DisplayModeResponse};
use qinglink_windows::platform_windows::{
    get_audio_outputs, get_displays, get_volume, set_audio_output, set_display_mode,
};
use std::time::Duration;

use super::spawn_task;

/// 手柄面板最多展示多少条显示模式候选：按分辨率档位收敛后仍需设上限。
const MAX_DISPLAY_OPTIONS: usize = 8;

/// 挂载音频输出与显示模式相关的 host 函数。
pub(crate) fn attach_media_handlers(channel: &HostChannel) {
    let audio_channel = channel.clone();
    channel.handle("get_audio_outputs", move |call| {
        let reply = call.into_reply();
        let channel = audio_channel.clone();
        spawn_task(move || match audio_outputs_value() {
            Ok(value) => {
                let _ = channel.send("audio_outputs", value.clone());
                resolve(reply, value);
            }
            Err(error) => reject(reply, error),
        });
    });

    let cycle_audio_channel = channel.clone();
    channel.handle("cycle_audio_output", move |call| {
        let reply = call.into_reply();
        let channel = cycle_audio_channel.clone();
        spawn_task(move || match cycle_audio_output(&channel) {
            Ok((value, message)) => {
                let _ = channel.send("message", JsonValue::from(message));
                resolve(reply, value);
            }
            Err(error) => reject(reply, error),
        });
    });

    let display_channel = channel.clone();
    channel.handle("get_displays", move |call| {
        let reply = call.into_reply();
        let channel = display_channel.clone();
        spawn_task(move || match display_value() {
            Ok(value) => {
                let _ = channel.send("displays", value.clone());
                resolve(reply, value);
            }
            Err(error) => reject(reply, error),
        });
    });

    let options_channel = channel.clone();
    channel.handle("get_display_options", move |call| {
        let reply = call.into_reply();
        let channel = options_channel.clone();
        spawn_task(move || match display_options_value() {
            Ok(value) => {
                let _ = channel.send("display_options", value.clone());
                resolve(reply, value);
            }
            Err(error) => reject(reply, error),
        });
    });

    let apply_channel = channel.clone();
    channel.handle("apply_display_mode", move |call| {
        let index = call
            .data()
            .get("index")
            .and_then(JsonValue::as_u64)
            .unwrap_or(usize::MAX as u64) as usize;
        let reply = call.into_reply();
        let channel = apply_channel.clone();
        spawn_task(move || match apply_display_mode(&channel, index) {
            Ok((value, message)) => {
                let _ = channel.send("message", JsonValue::from(message));
                resolve(reply, value);
            }
            Err(error) => reject(reply, error),
        });
    });
}

fn audio_outputs_value() -> Result<JsonValue, String> {
    let outputs = get_audio_outputs().map_err(|error| format!("读取输出设备失败：{error}"))?;
    serde_json::to_value(outputs).map_err(|error| format!("输出设备编码失败：{error}"))
}

fn display_value() -> Result<JsonValue, String> {
    let displays = get_displays().map_err(|error| format!("读取显示器失败：{error}"))?;
    serde_json::to_value(displays).map_err(|error| format!("显示器信息编码失败：{error}"))
}

/// 切到下一个音频输出设备（按枚举顺序循环），并刷新输出列表与音量状态。
fn cycle_audio_output(channel: &HostChannel) -> Result<(JsonValue, String), String> {
    let outputs = get_audio_outputs().map_err(|error| format!("读取输出设备失败：{error}"))?;
    let devices = outputs.devices.clone();
    if devices.is_empty() {
        return Err("没有可用的音频输出设备".into());
    }
    if devices.len() == 1 {
        let value = serde_json::to_value(&outputs).unwrap_or(JsonValue::Null);
        let _ = channel.send("audio_outputs", value.clone());
        return Ok((value, format!("只有一个输出设备：{}", devices[0].name)));
    }
    let current = devices
        .iter()
        .position(|device| device.is_default)
        .unwrap_or(0);
    let next = &devices[(current + 1) % devices.len()];
    set_audio_output(&next.id).map_err(|error| format!("切换输出设备失败：{error}"))?;
    let refreshed = audio_outputs_value()?;
    let _ = channel.send("audio_outputs", refreshed.clone());
    if let Ok(volume) = send_volume_status() {
        let _ = channel.send("volume_status", volume);
    }
    Ok((refreshed, format!("输出通道已切换：{}", next.name)))
}

/// 手柄面板的显示模式候选：按分辨率档位收敛，每档只留最高刷新率 + 当前模式。
///
/// `get_displays` 已按「1080p 以上、每档最多 4 个刷新率」裁剪；这里进一步把
/// 同一分辨率的多档刷新率压成最多两条，手柄上下几次就能选到目标分辨率。
fn compact_display_modes(display: &DisplayInfoResponse) -> Vec<DisplayModeResponse> {
    let mut modes = display.modes.clone();
    modes.sort_by(|left, right| {
        (right.width, right.height)
            .cmp(&(left.width, left.height))
            .then_with(|| right.refresh_millihz.cmp(&left.refresh_millihz))
    });
    let mut options: Vec<DisplayModeResponse> = Vec::new();
    for mode in &modes {
        if options.len() >= MAX_DISPLAY_OPTIONS {
            break;
        }
        let same_resolution =
            |item: &DisplayModeResponse| item.width == mode.width && item.height == mode.height;
        let highest = modes.iter().find(|item| same_resolution(item));
        let current = modes
            .iter()
            .find(|item| same_resolution(item) && **item == display.current_mode);
        for candidate in [highest, current].into_iter().flatten() {
            if !options.contains(candidate) {
                options.push((*candidate).clone());
            }
        }
    }
    if !options.contains(&display.current_mode) {
        options.push(display.current_mode.clone());
    }
    options
}

fn primary_display() -> Result<DisplayInfoResponse, String> {
    let displays = get_displays().map_err(|error| format!("读取显示器失败：{error}"))?;
    displays
        .iter()
        .find(|item| item.primary)
        .cloned()
        .or_else(|| displays.first().cloned())
        .ok_or_else(|| "未检测到显示器".to_string())
}

/// 精简后的显示模式列表，供手柄面板专用选择视图使用。
fn display_options_value() -> Result<JsonValue, String> {
    let display = primary_display()?;
    let options = compact_display_modes(&display);
    let payload = serde_json::json!({
        "display_id": display.id,
        "display_name": display.name,
        "options": options.iter().map(|mode| serde_json::json!({
            "width": mode.width,
            "height": mode.height,
            "refresh_millihz": mode.refresh_millihz,
            "current": *mode == display.current_mode,
        })).collect::<Vec<_>>(),
    });
    serde_json::to_value(payload).map_err(|error| format!("显示模式编码失败：{error}"))
}

/// 按精简候选的序号应用显示模式；序号由面板选择视图给出，服务端重新计算候选避免越权。
fn apply_display_mode(channel: &HostChannel, index: usize) -> Result<(JsonValue, String), String> {
    let display = primary_display()?;
    let options = compact_display_modes(&display);
    let target = options
        .get(index)
        .ok_or_else(|| "所选显示模式不存在，请重新打开分辨率列表".to_string())?;
    set_display_mode(
        &display.id,
        target.width,
        target.height,
        target.refresh_millihz,
    )
    .map_err(|error| format!("切换分辨率失败：{error}"))?;
    std::thread::sleep(Duration::from_millis(150));
    let refreshed = display_value()?;
    let _ = channel.send("displays", refreshed.clone());
    let _ = channel.send(
        "display_options",
        display_options_value().unwrap_or(JsonValue::Null),
    );
    let message = format!(
        "分辨率已切换：{}×{} @ {}",
        target.width,
        target.height,
        format_hz(f64::from(target.refresh_millihz) / 1000.0)
    );
    Ok((refreshed, message))
}

fn format_hz(hz: f64) -> String {
    if (hz.fract()).abs() < 0.01 {
        format!("{hz:.0} Hz")
    } else {
        format!("{hz:.1} Hz")
    }
}

/// 切换输出后音量作用在新的默认设备上，这里广播一次最新音量让面板同步。
fn send_volume_status() -> Result<JsonValue, String> {
    match get_volume() {
        Ok(volume) => serde_json::to_value(volume).map_err(|error| error.to_string()),
        Err(error) => Err(error.to_string()),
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
