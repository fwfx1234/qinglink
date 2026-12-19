//! 手柄输入：后台轮询 XInput，并把最新按钮位缓存给主线程读取。
//!
//! Xbox 键（Guide 键）不是普通按键，Windows 不给它发键盘消息，只有 XInput 的
//! `XInputGetStateEx`（`xinput1_4.dll` ordinal 100）能读到；公开的 `XInputGetState`
//! 读不到这一位。该导出没有正式文档，因此按序号动态解析。
//!
//! 线程模型：后台线程 `qinglink-gamepad` 高频轮询并把按钮位写进共享原子量；
//! 主循环和面板模态循环只读缓存，不再各自调用 XInput。这样按键到界面的延迟
//! 只取决于轮询间隔，且多个读取方不会在不同时刻看到互相矛盾的按钮状态。
//!
//! Guide 事件只在轮询线程产生上升沿。面板关闭后主循环调用
//! [`GamepadWatcher::clear_pending`]，除了排空事件，还会把 Guide 锁存到物理松开，
//! 防止关闭面板那一下的长按/积压事件立刻把面板再弹出来。

use std::mem;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::time::Duration;

use anyhow::{Context, Result};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use windows::Win32::Foundation::{FARPROC, HMODULE};
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
use windows::core::{PCSTR, w};

/// 后台轮询间隔。16ms 足够跟手，也不会把 CPU 占满。
const POLL_INTERVAL: Duration = Duration::from_millis(16);

/// `wButtons` 位定义（XINPUT_GAMEPAD_*）。
pub const BUTTON_A: u16 = 0x1000;
pub const BUTTON_B: u16 = 0x2000;
pub const BUTTON_Y: u16 = 0x4000;
pub const BUTTON_DPAD_UP: u16 = 0x0001;
pub const BUTTON_DPAD_DOWN: u16 = 0x0002;
pub const BUTTON_DPAD_LEFT: u16 = 0x0004;
pub const BUTTON_DPAD_RIGHT: u16 = 0x0008;
pub const BUTTON_LB: u16 = 0x0100;
pub const BUTTON_RB: u16 = 0x0200;
pub const BUTTON_GUIDE: u16 = 0x0400;

/// `xinput1_4.dll` 里 `XInputGetStateEx` 的导出序号。
const GET_STATE_EX_ORDINAL: usize = 100;

/// 同时轮询的手柄槽位数，与 `XUSER_MAX_COUNT` 一致。
const SLOT_COUNT: u32 = 4;

/// `XINPUT_GAMEPAD` 的内存布局。
#[repr(C)]
#[derive(Clone, Copy, Default)]
struct XInputGamepad {
    w_buttons: u16,
    b_left_trigger: u8,
    b_right_trigger: u8,
    s_thumb_lx: i16,
    s_thumb_ly: i16,
    s_thumb_rx: i16,
    s_thumb_ry: i16,
}

/// `XINPUT_STATE` 的内存布局，与 `XInputGetStateEx` 的写入一致。
#[repr(C)]
#[derive(Clone, Copy, Default)]
struct XInputState {
    dw_packet_number: u32,
    gamepad: XInputGamepad,
}

/// `XInputGetStateEx` 的函数签名：`DWORD XInputGetStateEx(DWORD, XINPUT_STATE*)`。
type GetStateExFn = unsafe extern "system" fn(u32, *mut XInputState) -> u32;

/// 可跨线程共享的手柄读取句柄。
///
/// 函数指针由 [`GamepadWatcher`] 持有的 DLL 模块保活；按钮位与 Guide 锁存放在
/// `Arc` 里，因此主线程与轮询线程看到的是同一份最新状态。
#[derive(Clone)]
pub struct GamepadInput {
    get_state_ex: GetStateExFn,
    buttons: Arc<AtomicU16>,
    suppress_guide: Arc<AtomicBool>,
}

impl GamepadInput {
    fn new(get_state_ex: GetStateExFn) -> Self {
        Self {
            get_state_ex,
            buttons: Arc::new(AtomicU16::new(0)),
            suppress_guide: Arc::new(AtomicBool::new(false)),
        }
    }

    /// 直接读硬件。只有后台轮询线程调用；其它线程一律用 [`Self::buttons`]。
    fn read_raw(&self) -> u16 {
        let mut combined = 0u16;
        for slot in 0..SLOT_COUNT {
            let mut state = XInputState::default();
            // SAFETY: `state` 是本栈上有效且已初始化的缓冲区；函数指针来自已加载的 XInput。
            if unsafe { (self.get_state_ex)(slot, &mut state) } == 0 {
                combined |= state.gamepad.w_buttons;
            }
        }
        combined
    }

    /// 轮询线程写入最新按钮位；Guide 松开时解除锁存。
    fn publish(&self, buttons: u16) {
        if buttons & BUTTON_GUIDE == 0 {
            self.suppress_guide.store(false, Ordering::Release);
        }
        self.buttons.store(buttons, Ordering::Release);
    }

    /// 主线程读取当前按钮位（后台线程最多 16ms 前刚刷新过）。
    pub fn buttons(&self) -> u16 {
        self.buttons.load(Ordering::Acquire)
    }

    /// 把 Guide 锁存到物理松开：面板关闭时调用，杜绝"关了又开"。
    pub fn suppress_guide_until_release(&self) {
        self.suppress_guide.store(true, Ordering::Release);
    }

    fn guide_suppressed(&self) -> bool {
        self.suppress_guide.load(Ordering::Acquire)
    }
}

/// 手柄线程交给主循环的事件。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GamepadEvent {
    /// Xbox 键按下（上升沿，长按只触发一次）。
    GuidePressed,
}

/// 手柄监听器：持有事件接收端；轮询线程与 DLL 句柄随进程常驻。
pub struct GamepadWatcher {
    receiver: UnboundedReceiver<GamepadEvent>,
    input: GamepadInput,
    /// 只用于保证解析出的函数指针在整个进程期内有效，不主动释放。
    _module: HMODULE,
}

impl std::fmt::Debug for GamepadWatcher {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("GamepadWatcher")
            .finish_non_exhaustive()
    }
}

impl GamepadWatcher {
    /// 解析 XInput 并启动轮询线程。
    ///
    /// # Errors
    /// `xinput1_4.dll` 加载失败、缺少 ordinal 100，或线程创建失败时返回 `Err`；
    /// 调用方应降级为"Xbox 键快捷键不可用"，不让桌面端启动失败。
    pub fn start() -> Result<Self> {
        let (sender, receiver) = unbounded_channel();
        let (module, get_state_ex) = load_get_state_ex()?;
        let input = GamepadInput::new(get_state_ex);
        std::thread::Builder::new()
            .name("qinglink-gamepad".into())
            .spawn({
                let input = input.clone();
                move || watch(input, sender)
            })
            .context("无法启动手柄监听线程")?;
        Ok(Self {
            receiver,
            input,
            _module: module,
        })
    }

    /// 供面板读取最新按钮位；与轮询线程共享缓存。
    pub fn input(&self) -> GamepadInput {
        self.input.clone()
    }

    /// 取出本轮到达的事件；只要有一个 Xbox 键按下就返回 `true`。
    /// 边沿只在轮询线程产生，这里不再做时间节流——防抖交给面板状态机统一处理。
    pub fn drain(&mut self) -> bool {
        let mut pressed = false;
        while let Ok(event) = self.receiver.try_recv() {
            match event {
                GamepadEvent::GuidePressed => pressed = true,
            }
        }
        pressed
    }

    /// 丢弃积压事件，并把 Guide 锁存到物理松开。
    ///
    /// 面板是模态的：它弹出期间主循环暂停，手柄轮询线程却一直在跑，用户用 Xbox 键关闭
    /// 面板那一次上升沿会被同时记进队列。锁存能保证即使消息晚到，也不会在面板刚关闭时
    /// 又触发一次打开。
    pub fn clear_pending(&mut self) {
        self.input.suppress_guide_until_release();
        while self.receiver.try_recv().is_ok() {}
    }
}

/// 动态解析 `XInputGetStateEx`。
fn load_get_state_ex() -> Result<(HMODULE, GetStateExFn)> {
    // SAFETY: 常量宽字符串以 NUL 结尾；`LoadLibraryW` 只在调用期读取它。
    let module = unsafe { LoadLibraryW(w!("xinput1_4.dll")) }.context("无法加载 xinput1_4.dll")?;
    // SAFETY: ordinal 按 Win32 约定以指针值传入；`module` 在上一步已确认有效。
    let address: FARPROC =
        unsafe { GetProcAddress(module, PCSTR(GET_STATE_EX_ORDINAL as *const u8)) };
    let address = address.context("xinput1_4.dll 缺少 XInputGetStateEx (ordinal 100)")?;
    // SAFETY: ordinal 100 的函数签名固定；把系统导出的裸函数指针转成其真实类型。
    let function: GetStateExFn = unsafe { mem::transmute(address) };
    Ok((module, function))
}

/// 高频轮询 XInput、发布按钮位，只在 Guide 上升沿发送事件。
fn watch(input: GamepadInput, sender: UnboundedSender<GamepadEvent>) {
    let mut was_pressed = false;
    loop {
        let buttons = input.read_raw();
        input.publish(buttons);
        let pressed = buttons & BUTTON_GUIDE != 0;
        if pressed && !was_pressed && !input.guide_suppressed() {
            let _ = sender.send(GamepadEvent::GuidePressed);
        }
        was_pressed = pressed;
        std::thread::sleep(POLL_INTERVAL);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn button_bits_match_xinput_layout() {
        // 防止有人改动常量时破坏与 XINPUT_GAMEPAD 的对应关系。
        assert_eq!(BUTTON_A, 0x1000);
        assert_eq!(BUTTON_B, 0x2000);
        assert_eq!(BUTTON_Y, 0x4000);
        assert_eq!(BUTTON_DPAD_UP, 0x0001);
        assert_eq!(BUTTON_DPAD_DOWN, 0x0002);
        assert_eq!(BUTTON_DPAD_LEFT, 0x0004);
        assert_eq!(BUTTON_DPAD_RIGHT, 0x0008);
        assert_eq!(BUTTON_LB, 0x0100);
        assert_eq!(BUTTON_RB, 0x0200);
        assert_eq!(BUTTON_GUIDE, 0x0400);
    }
}
