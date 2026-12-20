//! 摇杆滚动加速度状态机：把"推住不放"的摇杆方向转成按加速度连发的 `nav` 事件。
//!
//! 设计依据（见 docs/architecture.md）：业界手柄列表的惯例是推住后自动连续滚动并逐渐
//! 加速（Xbox 的 Fast Scroll / Steam Input 的「按住连发 + 重复率」）。参数取公开经验值：
//! 首次推动立即动一格给出即时反馈，持续按住越过初始延迟后开始连发，间隔按衰减系数
//! 收敛到最快值；方向反转或回中时重置计时，避免列表"黏"在旧方向。
//!
//! 只在面板打开时由主线程 [`super::tick`] 每拍驱动；不占后台线程，也不需要新增事件通道。

use std::time::{Duration, Instant};

use nsh_engine::HostChannel;

use super::emit_nav;

/// 首次推动后立即移动一格；此后持续按住超过该延迟才开始连发。
/// 300ms 低到不会让"轻推一下"突然连滚，又高到推住时没有明显迟滞。
const INITIAL_DELAY: Duration = Duration::from_millis(300);

/// 连发起步间隔（约 6.7 格/秒），随后按 [`DECAY`] 递减。
const START_INTERVAL: Duration = Duration::from_millis(150);

/// 连发最快间隔（25 格/秒）：足够快浏览长列表，又不至于一闪而过。
const MIN_INTERVAL: Duration = Duration::from_millis(40);

/// 每次连发后间隔的衰减系数：0.82 表示约 5 次后进入最快档，加速平滑不突兀。
const DECAY: f64 = 0.82;

/// 摇杆滚动状态机，随面板创建、关闭丢弃；跨拍状态都在实例里。
#[derive(Debug)]
pub(crate) struct StickScroller {
    /// 上一次生效的方向：0 表示回中。方向变化会重置连发计时。
    last_direction: i8,
    /// 当前方向持续按住的起点。
    since: Instant,
    /// 上一次连发的时刻；首次移动前置为 `None`。
    last_step: Option<Instant>,
    /// 当前连发间隔，随连发次数递减到 [`MIN_INTERVAL`]。
    interval: Duration,
}

impl Default for StickScroller {
    fn default() -> Self {
        Self {
            last_direction: 0,
            since: Instant::now(),
            last_step: None,
            interval: START_INTERVAL,
        }
    }
}

impl StickScroller {
    /// 每拍输入当前摇杆方向（-1 上 / 0 回中 / +1 下），必要时发 `nav` 事件。
    ///
    /// - 方向从无到有或反向：立即移动一格，并开始计时；
    /// - 同方向持续按住：越过初始延迟后按加速度连发，间隔递减到最快档；
    /// - 回中：清空状态，再次推动重新从"立即一格"开始。
    pub(crate) fn tick(&mut self, direction: i8, channel: &HostChannel) -> bool {
        if direction == 0 {
            if self.last_direction != 0 {
                *self = Self::default();
            }
            return false;
        }

        let now = Instant::now();
        if direction != self.last_direction {
            // 首次推动或反向：立即给一格即时反馈，重置加速度。
            self.last_direction = direction;
            self.since = now;
            self.last_step = Some(now);
            self.interval = START_INTERVAL;
            emit_nav(channel, 0, i32::from(direction));
            return true;
        }

        // 同方向持续按住：先等初始延迟，再按当前间隔连发。
        if now.duration_since(self.since) < INITIAL_DELAY {
            return false;
        }
        let elapsed_since_step = self
            .last_step
            .map(|last| now.duration_since(last))
            .unwrap_or(Duration::MAX);
        if elapsed_since_step < self.interval {
            return false;
        }

        emit_nav(channel, 0, i32::from(direction));
        self.last_step = Some(now);
        // 间隔按系数收缩，钳制到最快档；整数毫秒舍入并用 max 保证不为零。
        let next_ms = (self.interval.as_secs_f64() * DECAY * 1000.0).round() as u64;
        self.interval = Duration::from_millis(next_ms).max(MIN_INTERVAL);
        true
    }
}
