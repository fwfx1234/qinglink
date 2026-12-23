//! 手柄物理按钮的稳定采样与上升沿判定。
//!
//! 肩键（LB/RB）是微动开关，按下/松开瞬间可能出现几毫秒的触点弹跳；XInput 以 16ms
//! 周期轮询，主循环每 8ms 读取缓存，弹跳与偶发的单帧丢位都会被朴素的
//! `buttons & !previous` 判成"松开后又按下"，表现为切页签连击。
//!
//! 这里要求按钮位图**连续稳定**超过 [`STABLE_DELAY`] 才更新确认状态，只把
//! `新稳定位图 & !旧稳定位图` 作为有效上升沿：弹跳会不断重置计时，按住期间的瞬时
//! 掉位也不会被确认为松开，因此一次物理按压最多产生一次边沿。

use std::time::{Duration, Instant};

/// 位图连续稳定多久才被确认（覆盖 2~3 个 XInput 轮询周期，足以滤除机械弹跳）。
const STABLE_DELAY: Duration = Duration::from_millis(40);

/// 物理按钮边沿检测器，随面板创建/关闭而生灭。
#[derive(Debug)]
pub(super) struct ButtonEdge {
    /// 最近一次读到的原始位图。
    candidate: u16,
    /// `candidate` 首次出现的时刻，任何变化都会重新计时。
    candidate_since: Instant,
    /// 已稳定确认的位图，只有它参与上升沿计算。
    stable: u16,
}

impl ButtonEdge {
    /// 以面板打开瞬间的键态为基线：仍按着的键必须先稳定松开再按才算新按下。
    pub(super) fn new(initial: u16) -> Self {
        Self {
            candidate: initial,
            candidate_since: Instant::now(),
            stable: initial,
        }
    }

    /// 喂入本拍读到的原始按钮位图，返回本次稳定确认产生的上升沿位图。
    pub(super) fn update(&mut self, buttons: u16) -> u16 {
        let now = Instant::now();
        if buttons != self.candidate {
            self.candidate = buttons;
            self.candidate_since = now;
            return 0;
        }
        if self.candidate == self.stable || now.duration_since(self.candidate_since) < STABLE_DELAY
        {
            return 0;
        }
        let pressed = self.candidate & !self.stable;
        self.stable = self.candidate;
        pressed
    }
}
