//! 手柄面板的键盘输入：把方向键 / Enter / Esc / Tab / Y / Delete 映射成与手柄一致的语义事件。
//!
//! 面板没有文本输入，键盘直接走 `GetAsyncKeyState` 轮询即可，不依赖 nsh 的焦点
//! 系统（nsh 的方向键默认用于滚动，Tab 只移动内部焦点）。轮询在主线程模态循环
//! 的空闲间隙进行，边沿触发，和手柄的映射保持同一套 host 事件。

use std::sync::atomic::{AtomicU16, Ordering};

use nsh_engine::{HostChannel, JsonValue};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, VIRTUAL_KEY, VK_DELETE, VK_DOWN, VK_ESCAPE, VK_LEFT, VK_RETURN, VK_RIGHT,
    VK_SHIFT, VK_TAB, VK_UP, VK_Y,
};

use super::{emit, emit_nav, input_mode, request_close};

const KEY_COUNT: usize = 10;
const KEY_CODES: [u16; KEY_COUNT] = [
    VK_TAB.0,
    VK_RETURN.0,
    VK_SHIFT.0,
    VK_ESCAPE.0,
    VK_LEFT.0,
    VK_UP.0,
    VK_RIGHT.0,
    VK_DOWN.0,
    VK_Y.0,
    VK_DELETE.0,
];

/// 十键的上一拍按下状态位图。
static KEY_PREVIOUS: AtomicU16 = AtomicU16::new(0);

/// 同步键盘基线（面板打开时调用：打开前按住的键锁存为已消费，避免误触）。
pub(crate) fn reset() {
    let mut current = 0u16;
    for (index, code) in KEY_CODES.iter().enumerate() {
        if key_down(*code) {
            current |= 1 << index;
        }
    }
    KEY_PREVIOUS.store(current, Ordering::SeqCst);
}

/// 在当前轮询拍读取键盘并派发语义事件；只在物理上升沿触发一次。
pub(super) fn poll(channel: &HostChannel) {
    let previous = KEY_PREVIOUS.load(Ordering::SeqCst);
    let mut current = 0u16;
    for (index, code) in KEY_CODES.iter().enumerate() {
        if key_down(*code) {
            current |= 1 << index;
        }
    }
    let pressed = |code: u16| -> bool {
        let Some(index) = KEY_CODES.iter().position(|item| *item == code) else {
            return false;
        };
        let mask = 1u16 << index;
        current & mask != 0 && previous & mask == 0
    };

    // Esc 只负责关闭面板，不改按键图例；其余键都是一次真实键盘操作。
    if pressed(VK_ESCAPE.0) {
        request_close();
        KEY_PREVIOUS.store(current, Ordering::SeqCst);
        return;
    }
    let mut acted = true;
    if pressed(VK_RETURN.0) {
        emit(channel, "confirm", JsonValue::Null);
    } else if pressed(VK_DELETE.0) {
        // Delete：结束进程专用键，与手柄 X 键语义一致。
        emit(channel, "request_kill", JsonValue::Null);
    } else if pressed(VK_TAB.0) {
        let shift = key_down(VK_SHIFT.0);
        emit_nav(channel, if shift { -1 } else { 1 }, 0);
    } else if pressed(VK_LEFT.0) {
        emit_nav(channel, -1, 0);
    } else if pressed(VK_RIGHT.0) {
        emit_nav(channel, 1, 0);
    } else if pressed(VK_UP.0) {
        emit_nav(channel, 0, -1);
    } else if pressed(VK_DOWN.0) {
        emit_nav(channel, 0, 1);
    } else if pressed(VK_Y.0) {
        emit(channel, "toggle_filter", JsonValue::Null);
    } else {
        acted = false;
    }
    if acted {
        input_mode::note_keyboard(channel);
    }
    KEY_PREVIOUS.store(current, Ordering::SeqCst);
}

/// 读取按键当前是否处于按下状态（高字节为符号位）。
fn key_down(code: u16) -> bool {
    // SAFETY: `GetAsyncKeyState` 只查询全局输入状态，不触碰指针。
    unsafe { GetAsyncKeyState(i32::from(VIRTUAL_KEY(code).0)) < 0 }
}
