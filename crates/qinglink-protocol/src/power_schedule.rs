//! 定时休眠与定时唤醒计划：桌面端、手机端与服务进程共享的线格式。
//!
//! 计划由服务进程统一持有、持久化与调度；手机端经 WebSocket、桌面端管理窗口经本地
//! 管理 IPC 读写的都是这一份配置，因此两端看到的下次触发时刻始终一致。

use serde::{Deserialize, Serialize};

/// 定时休眠的触发方式。
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SleepScheduleMode {
    /// 一次性倒计时：设置时由服务端换算为绝对到期时刻，触发一次后自动关闭。
    #[default]
    Countdown,
    /// 每天固定时刻重复。
    Daily,
}

/// 定时休眠配置。
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct SleepSchedule {
    /// 是否启用定时休眠。
    pub enabled: bool,
    /// 触发方式，缺省为倒计时。
    #[serde(default)]
    pub mode: SleepScheduleMode,
    /// 倒计时分钟数，范围 1 到 1440，仅倒计时模式有效。
    #[serde(default)]
    pub countdown_minutes: u32,
    /// 每日休眠时刻 `HH:MM`，仅每日模式有效。
    #[serde(default)]
    pub daily_at: Option<String>,
    /// 为 `true` 时进入休眠（状态写盘）；定时唤醒仅对普通睡眠可靠。
    #[serde(default)]
    pub hibernate: bool,
}

/// 定时唤醒配置（每天固定时刻）。
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct WakeSchedule {
    /// 是否启用定时唤醒。
    pub enabled: bool,
    /// 每日唤醒时刻 `HH:MM`。
    #[serde(default)]
    pub daily_at: Option<String>,
}

/// 完整的定时电源计划；桌面端与手机端读写同一份。
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct PowerSchedule {
    /// 定时休眠。
    #[serde(default)]
    pub sleep: SleepSchedule,
    /// 定时唤醒。
    #[serde(default)]
    pub wake: WakeSchedule,
}

/// 定时计划状态与下一次触发时刻（Unix 秒，服务端按本地时区换算）。
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct PowerScheduleStatus {
    /// 当前生效的计划。
    pub schedule: PowerSchedule,
    /// 下一次定时休眠的 Unix 秒，未启用时为 `None`。
    #[serde(default)]
    pub next_sleep_at: Option<i64>,
    /// 下一次定时唤醒的 Unix 秒，未启用时为 `None`。
    #[serde(default)]
    pub next_wake_at: Option<i64>,
}

impl PowerSchedule {
    /// 校验计划参数，返回面向用户的中文错误描述。
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.sleep.enabled {
            match self.sleep.mode {
                SleepScheduleMode::Countdown => {
                    if !(1..=1440).contains(&self.sleep.countdown_minutes) {
                        return Err("倒计时休眠需设置 1 到 1440 分钟");
                    }
                }
                SleepScheduleMode::Daily => {
                    if self
                        .sleep
                        .daily_at
                        .as_deref()
                        .and_then(parse_hhmm)
                        .is_none()
                    {
                        return Err("每日休眠需设置有效的 HH:MM 时刻");
                    }
                }
            }
        }
        if self.wake.enabled && self.wake.daily_at.as_deref().and_then(parse_hhmm).is_none() {
            return Err("定时唤醒需设置有效的 HH:MM 时刻");
        }
        if self.sleep.hibernate && self.wake.enabled {
            return Err("休眠（状态写盘）与定时唤醒不能同时使用，请改用普通睡眠");
        }
        if let (Some(sleep_at), Some(wake_at)) = (
            self.sleep.daily_at.as_deref(),
            self.wake.daily_at.as_deref(),
        ) && self.sleep.enabled
            && self.wake.enabled
            && self.sleep.mode == SleepScheduleMode::Daily
            && sleep_at == wake_at
        {
            return Err("每日休眠与定时唤醒的时刻不能相同");
        }
        Ok(())
    }
}

/// 解析 `HH:MM` 格式的本地时刻，返回 `(hour, minute)`。
pub fn parse_hhmm(value: &str) -> Option<(u8, u8)> {
    let bytes = value.as_bytes();
    if bytes.len() != 5 || bytes[2] != b':' {
        return None;
    }
    let hour = parse_two_digits(bytes[0], bytes[1])?;
    let minute = parse_two_digits(bytes[3], bytes[4])?;
    (hour <= 23 && minute <= 59).then_some((hour, minute))
}

fn parse_two_digits(first: u8, second: u8) -> Option<u8> {
    if !first.is_ascii_digit() || !second.is_ascii_digit() {
        return None;
    }
    Some((first - b'0') * 10 + (second - b'0'))
}
