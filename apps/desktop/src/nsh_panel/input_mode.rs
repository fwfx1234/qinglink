//! 最近一次输入设备追踪：驱动面板底部按键图例实时切换手柄 / 键盘 / 鼠标文案。
//!
//! 手柄、键盘、鼠标三条输入路径在产生语义事件时都调用 [`note`]，仅在设备切换时向
//! 前端推一次 `input_mode` 事件，避免每拍刷屏。面板打开时 [`reset`] 把基线清零，
//! 确保首次真实输入必定刷新一次图例。

use std::sync::atomic::{AtomicU8, Ordering};

use nsh_engine::{HostChannel, JsonValue};

const MODE_UNKNOWN: u8 = 0;
const MODE_GAMEPAD: u8 = 1;
const MODE_KEYBOARD: u8 = 2;

static INPUT_MODE: AtomicU8 = AtomicU8::new(MODE_UNKNOWN);

/// 记录最近一次输入设备，仅在切换时通知前端刷新底部按键图例。
/// 鼠标路径完全在前端处理，不经过这里。
fn note(channel: &HostChannel, mode: u8) {
    if INPUT_MODE.swap(mode, Ordering::SeqCst) == mode {
        return;
    }
    let name = match mode {
        MODE_GAMEPAD => "gamepad",
        MODE_KEYBOARD => "keyboard",
        _ => "unknown",
    };
    if let Err(error) = channel.send("input_mode", JsonValue::from(name)) {
        tracing::warn!(%error, name, "无法把输入模式送到面板");
    }
}

/// 手柄输入，供 `handle_gamepad` 调用。
pub(crate) fn note_gamepad(channel: &HostChannel) {
    note(channel, MODE_GAMEPAD);
}

/// 键盘输入，供 `keyboard::poll` 调用。
pub(crate) fn note_keyboard(channel: &HostChannel) {
    note(channel, MODE_KEYBOARD);
}

/// 面板打开时重置基线：上一扇面板记住的设备不应带到新面板。
pub(crate) fn reset() {
    INPUT_MODE.store(MODE_UNKNOWN, Ordering::SeqCst);
}
