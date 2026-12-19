//! 手柄面板的系统媒体切换：音频输出通道与显示器分辨率。
//!
//! 这两个动作都直接调用本机 Win32（桌面进程运行在交互会话），不需要经过服务 IPC。
//! 所有 host handler 都在后台线程执行，完成后用 `HostReply` 应答并广播最新状态。

use nsh_engine::{HostChannel, HostReply, JsonValue};
use qinglink_windows::platform_windows::{
    get_audio_outputs, get_displays, get_volume, set_audio_output, set_display_mode,
};
use std::time::Duration;

use super::spawn_task;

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

    let cycle_display_channel = channel.clone();
    channel.handle("cycle_display_mode", move |call| {
        let reply = call.into_reply();
        let channel = cycle_display_channel.clone();
        spawn_task(move || match cycle_display_mode(&channel) {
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

/// 切到主显示器的下一个可选模式（按服务端顺序循环，1080p 及以上）。
fn cycle_display_mode(channel: &HostChannel) -> Result<(JsonValue, String), String> {
    let displays = get_displays().map_err(|error| format!("读取显示器失败：{error}"))?;
    let display = displays
        .iter()
        .find(|item| item.primary)
        .or_else(|| displays.first())
        .ok_or_else(|| "未检测到显示器".to_string())?;
    if display.modes.len() <= 1 {
        let value = display_value()?;
        let _ = channel.send("displays", value.clone());
        return Ok((value, "当前显示器只有一个可选分辨率".into()));
    }
    let current = display.current_mode.clone();
    let index = display
        .modes
        .iter()
        .position(|mode| {
            mode.width == current.width
                && mode.height == current.height
                && mode.refresh_millihz == current.refresh_millihz
        })
        .unwrap_or(0);
    let next = display.modes[(index + 1) % display.modes.len()].clone();
    set_display_mode(&display.id, next.width, next.height, next.refresh_millihz)
        .map_err(|error| format!("切换分辨率失败：{error}"))?;
    std::thread::sleep(Duration::from_millis(150));
    let refreshed = display_value()?;
    let _ = channel.send("displays", refreshed.clone());
    let hz = next.refresh_millihz as f64 / 1000.0;
    let message = format!(
        "分辨率已切换：{}×{} @ {}",
        next.width,
        next.height,
        format_hz(hz)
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
