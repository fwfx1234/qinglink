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
use std::sync::atomic::{AtomicBool, AtomicI8, AtomicU16, Ordering};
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
/// X 键（XINPUT_GAMEPAD_X）：进程页的「结束进程」专用键，与确认键解耦，避免误触。
pub const BUTTON_X: u16 = 0x8000;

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

/// 摇杆方向阈值：超过该绝对值才算一次明确推动（XInput 满量程 32767）。
/// 原 16000 相当于满量程 49%，第三方手柄/摇杆老化时推到底也够不到，导致完全无响应；
/// 下调到 8000（约 24%）仍高于 XInput 死区（约 7849），既不误触也能覆盖短行程摇杆。
pub const STICK_THRESHOLD: i16 = 8_000;
/// 吸附后回中需低于该值，形成滞回，避免中位附近抖动导致反复触发。
pub const STICK_RELEASE: i16 = 5_000;

/// 主线程读到的一帧摇杆位置。
#[derive(Clone, Copy, Default, Debug)]
pub struct StickState {
    pub lx: i16,
    pub ly: i16,
    pub rx: i16,
    pub ry: i16,
}

/// 可跨线程共享的手柄读取句柄。
///
/// 函数指针由 [`GamepadWatcher`] 持有的 DLL 模块保活；按钮位、摇杆滚动方向与 Guide 锁
/// 都存放在 `Arc` 里，因此主线程与轮询线程看到的是同一份最新状态。物理按钮走
/// [`Self::buttons`] 的上升沿；摇杆 Y 轴单独走 [`Self::scroll_direction`]，由面板的
/// 加速度状态机决定连发节奏，两条路径互不干扰。
#[derive(Clone)]
pub struct GamepadInput {
    get_state_ex: GetStateExFn,
    buttons: Arc<AtomicU16>,
    /// 摇杆滚动意图：-1 向上 / 0 回中 / +1 向下（`i8` 的原子读写）。
    scroll_direction: Arc<AtomicI8>,
    suppress_guide: Arc<AtomicBool>,
}

impl GamepadInput {
    fn new(get_state_ex: GetStateExFn) -> Self {
        Self {
            get_state_ex,
            buttons: Arc::new(AtomicU16::new(0)),
            scroll_direction: Arc::new(AtomicI8::new(0)),
            suppress_guide: Arc::new(AtomicBool::new(false)),
        }
    }

    /// 直接读硬件。只有后台轮询线程调用；其它线程一律用 [`Self::buttons`]。
    ///
    /// 返回所有手柄按钮位的并集，以及摇杆轴值。按钮取所有手柄的并集；摇杆则对每根轴
    /// 取所有手柄中偏转绝对值最大的值——不能只取"第一个已连接手柄",因为槽位 0 常被
    /// 虚拟设备/接收器占位，真正被推动的手柄在后面的槽位，那样摇杆会恒为中位、完全
    /// 无响应（按钮并集不受影响，所以表现为"方向键能用、摇杆没反应"）。
    fn read_raw(&self) -> (u16, StickState) {
        let mut combined = 0u16;
        let mut sticks = StickState::default();
        for slot in 0..SLOT_COUNT {
            let mut state = XInputState::default();
            // SAFETY: `state` 是本栈上有效且已初始化的缓冲区；函数指针来自已加载的 XInput。
            if unsafe { (self.get_state_ex)(slot, &mut state) } == 0 {
                combined |= state.gamepad.w_buttons;
                // 每根轴独立取偏转最大的手柄，覆盖真实手柄不在首槽位的情况。
                if i32::from(state.gamepad.s_thumb_lx).abs() > i32::from(sticks.lx).abs() {
                    sticks.lx = state.gamepad.s_thumb_lx;
                }
                if i32::from(state.gamepad.s_thumb_ly).abs() > i32::from(sticks.ly).abs() {
                    sticks.ly = state.gamepad.s_thumb_ly;
                }
                if i32::from(state.gamepad.s_thumb_rx).abs() > i32::from(sticks.rx).abs() {
                    sticks.rx = state.gamepad.s_thumb_rx;
                }
                if i32::from(state.gamepad.s_thumb_ry).abs() > i32::from(sticks.ry).abs() {
                    sticks.ry = state.gamepad.s_thumb_ry;
                }
            }
        }
        (combined, sticks)
    }

    /// 轮询线程写入最新物理按钮位；Guide 松开时解除锁存。
    fn publish(&self, buttons: u16) {
        if buttons & BUTTON_GUIDE == 0 {
            self.suppress_guide.store(false, Ordering::Release);
        }
        self.buttons.store(buttons, Ordering::Release);
    }

    /// 轮询线程写入摇杆滚动方向（-1/0/+1）。
    fn publish_scroll(&self, direction: i8) {
        self.scroll_direction.store(direction, Ordering::Release);
    }

    /// 主线程读取当前按钮位（后台线程最多 16ms 前刚刷新过）。
    pub fn buttons(&self) -> u16 {
        self.buttons.load(Ordering::Acquire)
    }

    /// 主线程读取摇杆当前滚动方向（-1 上 / 0 回中 / +1 下）。
    pub fn scroll_direction(&self) -> i8 {
        self.scroll_direction.load(Ordering::Acquire)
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

/// 摇杆 Y 轴滚动的跨帧状态：是否已越过阈值（滞回用）。
///
/// 左右摇杆语义相同，取 Y 轴偏转更大者后合并为一根逻辑轴，因此只需一个状态位。
#[derive(Default)]
struct StickLatch {
    y: bool,
}

/// 把一根轴的有符号值换算成"是否已越过阈值"。
///
/// 未吸附时用较大的 [`STICK_THRESHOLD`] 进入，已吸附后用较小的 [`STICK_RELEASE`] 保持，
/// 回中到释放阈值以下才清除。这样中位附近的漂移不会反复触发方向键。
fn latch(value: i16, engaged: &mut bool) -> bool {
    let threshold = if *engaged {
        STICK_RELEASE
    } else {
        STICK_THRESHOLD
    };
    if i32::from(value).abs() < i32::from(threshold) {
        *engaged = false;
    } else {
        *engaged = true;
    }
    *engaged
}

/// 摇杆导航方向：只取 Y 轴（上下），左右不参与导航（切页签交给 LB/RB）。
///
/// 与旧的 `stick_to_dpad` 不同，摇杆不再伪装成方向键走上升沿（那只能"推一下动一格、
/// 长按不重复"），而是单独发布一个带方向的滚动意图，由面板的加速度状态机决定连发节奏。
/// 这样物理方向键仍是单次触发，摇杆则能"推住连续滚动并加速"，两者互不干扰。
/// 返回 -1 表示向上（列表上一项）、+1 表示向下、0 表示回中或未越过阈值。
/// XInput 的 Y 轴向上为正，这里转成界面方向：上为正 → -1。
fn stick_scroll_direction(sticks: StickState, latch_state: &mut StickLatch) -> i8 {
    // Y 轴：取左右摇杆里绝对值更大的一根。
    let y = if i32::from(sticks.ly).abs() >= i32::from(sticks.ry).abs() {
        sticks.ly
    } else {
        sticks.ry
    };
    if !latch(y, &mut latch_state.y) {
        return 0;
    }
    if y > 0 { -1 } else { 1 }
}

/// 高频轮询 XInput、分别发布物理按钮位与摇杆滚动方向，只在 Guide 上升沿发送事件。
fn watch(input: GamepadInput, sender: UnboundedSender<GamepadEvent>) {
    let mut was_pressed = false;
    let mut stick_latch = StickLatch::default();
    let mut last_scroll = 0i8;
    loop {
        let (buttons, sticks) = input.read_raw();
        // 摇杆只取 Y 轴做列表滚动；左右轴不参与导航（切页签由 LB/RB 负责）。
        let scroll = stick_scroll_direction(sticks, &mut stick_latch);
        input.publish(buttons);
        input.publish_scroll(scroll);
        // 只在滚动方向翻转时记一条，便于确认"摇杆有没有被读到、有没有越过阈值"；
        // 每帧都记会以 16ms 间隔刷屏，因此只记边沿。
        if scroll != last_scroll {
            tracing::debug!(ly = sticks.ly, ry = sticks.ry, scroll, "摇杆滚动方向变化");
            last_scroll = scroll;
        }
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
