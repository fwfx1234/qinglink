//! 定时休眠与定时唤醒的统一调度器。
//!
//! 计划由服务进程持有并落库，桌面端管理窗口与手机端控制中心都读写这一份；
//! 唤醒依托 `SetWaitableTimer` 的恢复标志，休眠到点调用平台 `sleep`，因此
//! 即使桌面端未启动，计划仍然生效。

use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use qinglink_protocol::{PowerSchedule, PowerScheduleStatus, SleepScheduleMode, parse_hhmm};

use crate::service::app_db::AppDatabase;

/// 计划与倒计时到期时刻的数据库键。
const SCHEDULE_KEY: &str = "power.schedule";
const DEADLINE_KEY: &str = "power.sleep_deadline";
/// 唤醒定时器设置失败后的最小重试间隔，避免硬件不支持时每秒刷屏。
const WAKE_RETRY_INTERVAL: Duration = Duration::from_secs(60);

#[derive(Clone, Default)]
struct ScheduleState {
    schedule: PowerSchedule,
    /// 倒计时休眠的绝对到期时刻（Unix 秒）；仅倒计时模式使用。
    sleep_deadline: Option<i64>,
    /// 已经交给系统的唤醒定时器目标时刻，避免重复设置。
    armed_wake_at: Option<i64>,
    /// 最近一次设置唤醒定时器失败的目标时刻与时间。
    wake_failed: Option<(i64, Instant)>,
    /// 最近一次休眠调用失败的时间，避免持续失败时每秒刷屏。
    sleep_failed_at: Option<Instant>,
}

impl ScheduleState {
    fn next_sleep_at(&self) -> Option<i64> {
        if !self.schedule.sleep.enabled {
            return None;
        }
        match self.schedule.sleep.mode {
            SleepScheduleMode::Countdown => self.sleep_deadline,
            SleepScheduleMode::Daily => self
                .schedule
                .sleep
                .daily_at
                .as_deref()
                .and_then(parse_hhmm)
                .and_then(|(hour, minute)| crate::platform::next_local_daily(hour, minute).ok()),
        }
    }

    fn next_wake_at(&self) -> Option<i64> {
        if !self.schedule.wake.enabled {
            return None;
        }
        self.schedule
            .wake
            .daily_at
            .as_deref()
            .and_then(parse_hhmm)
            .and_then(|(hour, minute)| crate::platform::next_local_daily(hour, minute).ok())
    }

    fn status(&self) -> PowerScheduleStatus {
        PowerScheduleStatus {
            schedule: self.schedule.clone(),
            next_sleep_at: self.next_sleep_at(),
            next_wake_at: self.next_wake_at(),
        }
    }
}

/// 定时电源计划管理器：持久化、状态查询与后台调度。
// 内部持有数据库互斥锁与通知通道，均不支持 Debug，与 AppState 一致不做实现。
#[allow(missing_debug_implementations)]
#[derive(Clone)]
pub struct PowerScheduleManager {
    inner: Arc<Mutex<ScheduleState>>,
    database: Arc<Mutex<AppDatabase>>,
    notify: mpsc::Sender<()>,
}

impl PowerScheduleManager {
    /// 从数据库恢复计划并启动后台调度线程。
    pub(crate) fn new(database: Arc<Mutex<AppDatabase>>) -> Self {
        let inner = Arc::new(Mutex::new(ScheduleState::default()));
        let (notify, receiver) = mpsc::channel::<()>();
        let manager = Self {
            inner: Arc::clone(&inner),
            database: Arc::clone(&database),
            notify,
        };
        manager.restore();
        let worker = manager.clone();
        if let Err(error) = std::thread::Builder::new()
            .name("qinglink-power-schedule".into())
            .spawn(move || worker.run(receiver))
        {
            tracing::error!(%error, "启动定时电源调度线程失败");
        }
        manager
    }

    /// 读取当前计划与下次触发时刻。
    pub(crate) fn status(&self) -> PowerScheduleStatus {
        self.lock().status()
    }

    /// 覆盖计划、校验参数、持久化并立即刷新唤醒定时器。
    ///
    /// # Errors
    /// 计划参数非法、唤醒时刻换算或设置失败、数据库写入失败时返回错误。
    pub(crate) fn set(&self, schedule: PowerSchedule) -> anyhow::Result<PowerScheduleStatus> {
        schedule
            .validate()
            .map_err(|message| anyhow::anyhow!(message))?;
        let now = unix_now();
        let deadline = (schedule.sleep.enabled
            && schedule.sleep.mode == SleepScheduleMode::Countdown)
            .then(|| now + i64::from(schedule.sleep.countdown_minutes) * 60);
        let wake_at = if schedule.wake.enabled {
            let (hour, minute) = schedule
                .wake
                .daily_at
                .as_deref()
                .and_then(parse_hhmm)
                .ok_or_else(|| anyhow::anyhow!("定时唤醒需设置有效的 HH:MM 时刻"))?;
            let target = crate::platform::next_local_daily(hour, minute)?;
            // 设置时先验证硬件/系统是否真的支持唤醒，避免用户配好了却永远不生效。
            crate::platform::set_wake_timer(target)?;
            Some(target)
        } else {
            crate::platform::cancel_wake_timer();
            None
        };
        let candidate = ScheduleState {
            schedule: schedule.clone(),
            sleep_deadline: deadline,
            armed_wake_at: wake_at,
            ..Default::default()
        };
        let status = candidate.status();
        let encoded = serde_json::to_string(&schedule)
            .map_err(|error| anyhow::anyhow!("定时计划编码失败：{error}"))?;
        let deadline_text = deadline.map_or_else(String::new, |value| value.to_string());
        // 先落库再更新内存：写库失败时保留旧计划，避免运行态与重启后不一致。
        if let Err(error) = self
            .db_set(SCHEDULE_KEY, &encoded)
            .map_err(|error| anyhow::anyhow!("保存定时计划失败：{error}"))
            .and_then(|()| {
                self.db_set(DEADLINE_KEY, &deadline_text)
                    .map_err(|error| anyhow::anyhow!("保存定时休眠到期时刻失败：{error}"))
            })
        {
            if schedule.wake.enabled {
                crate::platform::cancel_wake_timer();
            }
            return Err(error);
        }
        {
            let mut inner = self.lock();
            inner.schedule = schedule;
            inner.sleep_deadline = deadline;
            inner.armed_wake_at = wake_at;
            inner.wake_failed = None;
            inner.sleep_failed_at = None;
        }
        let _ = self.notify.send(());
        Ok(status)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, ScheduleState> {
        self.inner.lock().unwrap_or_else(|error| error.into_inner())
    }

    fn db_get(&self, key: &str) -> Option<String> {
        self.database.lock().ok()?.get_setting(key).ok().flatten()
    }

    fn db_set(&self, key: &str, value: &str) -> Result<(), String> {
        let db = self
            .database
            .lock()
            .map_err(|_| "数据库锁不可用".to_string())?;
        db.set_setting(key, value)
    }

    /// 启动时恢复持久化计划；过期倒计时直接作废并写回。
    fn restore(&self) {
        let raw = match self.db_get(SCHEDULE_KEY) {
            Some(value) => value,
            None => return,
        };
        let mut schedule: PowerSchedule = match serde_json::from_str(&raw) {
            Ok(value) => value,
            Err(error) => {
                tracing::warn!(%error, "已保存的定时电源计划无法解析，忽略");
                return;
            }
        };
        let deadline = self
            .db_get(DEADLINE_KEY)
            .and_then(|value| value.parse::<i64>().ok());
        let now = unix_now();
        if schedule.sleep.enabled
            && schedule.sleep.mode == SleepScheduleMode::Countdown
            && deadline.is_none_or(|value| value <= now)
        {
            tracing::info!("倒计时定时休眠在服务停机期间已过期，清除");
            schedule.sleep.enabled = false;
            let _ = self.db_set(
                SCHEDULE_KEY,
                &serde_json::to_string(&schedule).unwrap_or_default(),
            );
            let _ = self.db_set(DEADLINE_KEY, "");
        }
        let mut inner = self.lock();
        inner.schedule = schedule;
        inner.sleep_deadline = deadline.filter(|value| *value > now);
    }

    fn run(&self, receiver: mpsc::Receiver<()>) {
        loop {
            self.tick();
            // 每秒检查一次；配置变化时立即被唤醒，无需等待整秒。
            match receiver.recv_timeout(Duration::from_secs(1)) {
                Ok(()) | Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
    }

    fn tick(&self) {
        let (next_sleep, next_wake, should_sleep, countdown, hibernate, sleep_failed_at) = {
            let inner = self.lock();
            let now = unix_now();
            let next_sleep = inner.next_sleep_at();
            let next_wake = inner.next_wake_at();
            (
                next_sleep,
                next_wake,
                next_sleep.is_some_and(|value| now >= value),
                inner.schedule.sleep.mode == SleepScheduleMode::Countdown,
                inner.schedule.sleep.hibernate,
                inner.sleep_failed_at,
            )
        };
        self.arm_wake_timer(next_wake);
        if !should_sleep || sleep_failed_at.is_some_and(|at| at.elapsed() < WAKE_RETRY_INTERVAL) {
            return;
        }
        tracing::info!(hibernate, countdown, next_sleep, "定时休眠到点");
        if let Err(error) = crate::platform::sleep(hibernate) {
            tracing::error!(%error, "定时休眠调用失败");
            self.lock().sleep_failed_at = Some(Instant::now());
        }
        if countdown {
            self.clear_countdown();
        }
    }

    /// 按目标时刻更新系统唤醒定时器；设置失败时限频重试。
    fn arm_wake_timer(&self, next_wake: Option<i64>) {
        let (armed, failed) = {
            let inner = self.lock();
            (inner.armed_wake_at, inner.wake_failed)
        };
        if armed == next_wake {
            return;
        }
        if let (Some((failed_target, failed_at)), Some(target)) = (failed, next_wake)
            && failed_target == target
            && failed_at.elapsed() < WAKE_RETRY_INTERVAL
        {
            return;
        }
        match next_wake {
            Some(target) => match crate::platform::set_wake_timer(target) {
                Ok(()) => {
                    let mut inner = self.lock();
                    inner.armed_wake_at = Some(target);
                    inner.wake_failed = None;
                }
                Err(error) => {
                    tracing::warn!(%error, target, "设置定时唤醒定时器失败");
                    let mut inner = self.lock();
                    inner.wake_failed = Some((target, Instant::now()));
                }
            },
            None => {
                crate::platform::cancel_wake_timer();
                let mut inner = self.lock();
                inner.armed_wake_at = None;
                inner.wake_failed = None;
            }
        }
    }

    /// 一次性倒计时触发后关闭定时休眠并写回，避免下次开机重复休眠。
    fn clear_countdown(&self) {
        {
            let mut inner = self.lock();
            inner.schedule.sleep.enabled = false;
            inner.sleep_deadline = None;
        }
        let encoded = serde_json::to_string(&self.lock().schedule).unwrap_or_default();
        if let Err(error) = self.db_set(SCHEDULE_KEY, &encoded) {
            tracing::warn!(%error, "清除倒计时定时休眠状态失败");
        }
        if let Err(error) = self.db_set(DEADLINE_KEY, "") {
            tracing::warn!(%error, "清除倒计时休眠到期时刻失败");
        }
    }
}

fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs() as i64)
}
