use std::sync::Arc;

use anyhow::Context;
use qinglink_storage::database::DatabaseService;

/// 桌面端自己的持久化偏好。
///
/// 只放桌面端进程私有的开关（调试日志、手柄窗口）：业务数据与服务状态都不在这里，
/// 那些以服务侧的数据库与 IPC 为准；保持唤醒也已统一由服务进程持有。
#[derive(Clone)]
pub struct Preferences {
    database: Arc<DatabaseService>,
}

/// 手柄快捷窗口偏好是否默认开启。用户从未设置过时按"启用"处理，保持既有行为。
const GAMEPAD_PANEL_DEFAULT: bool = true;

impl Preferences {
    pub fn new(database: Arc<DatabaseService>) -> Self {
        Self { database }
    }

    /// 调试日志是否开启。
    pub fn debug_logging(&self) -> bool {
        self.boolean("logging.debug")
    }

    /// 持久化调试日志开关（管理窗口切换后立即生效，下次启动继续沿用）。
    pub fn set_debug_logging(&self, enabled: bool) -> anyhow::Result<()> {
        self.set_boolean("logging.debug", enabled)
    }

    /// 手柄快捷窗口是否启用；偏好缺失时按默认值处理。
    pub fn gamepad_panel_enabled(&self) -> bool {
        match self.read_boolean("panel.gamepad") {
            Some(value) => value,
            None => GAMEPAD_PANEL_DEFAULT,
        }
    }

    /// 持久化手柄快捷窗口开关。关闭后 Xbox 键不再唤起手柄面板，管理窗口仍可由托盘打开。
    pub fn set_gamepad_panel_enabled(&self, enabled: bool) -> anyhow::Result<()> {
        self.set_boolean("panel.gamepad", enabled)
    }

    /// 写一个布尔偏好；`true` / `false` 以字符串存储，与现有设置表格式一致。
    ///
    /// 长时间运行的桌面端里，SQLite 连接池中的连接可能因数据库文件被外部检查点/替换而
    /// 进入只读态，写入报 "attempt to write a readonly database"。首次写入失败时丢弃旧池
    /// 重建连接再试一次，避免开关在界面上点了却永远存不下来。
    fn set_boolean(&self, key: &str, enabled: bool) -> anyhow::Result<()> {
        let value = if enabled { "true" } else { "false" };
        match self.write_boolean(key, value) {
            Ok(()) => Ok(()),
            Err(first) => {
                tracing::warn!(%first, key, "偏好写入失败，重建连接后重试");
                self.database.recycle("qinglink/data")?;
                self.write_boolean(key, value)
                    .with_context(|| format!("重建连接后写入偏好 {key} 仍失败：{first}"))
            }
        }
    }

    /// 执行一次布尔偏好写入；参数类型由 `with_registered_connection` 的签名推断。
    fn write_boolean(&self, key: &str, value: &str) -> anyhow::Result<()> {
        self.database
            .with_registered_connection("qinglink/data", |connection| {
                connection.execute(
                    "INSERT INTO settings(key, value, updated_at) VALUES (?1, ?2, unixepoch())
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()",
                    [key, value],
                )?;
                Ok(())
            })
    }

    /// 读一个布尔偏好：返回 `None` 表示缺失或读取失败，由调用方决定默认值。
    fn read_boolean(&self, key: &str) -> Option<bool> {
        self.database
            .with_registered_connection("qinglink/data", |connection| {
                Ok(connection
                    .query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
                        row.get::<_, String>(0)
                    })
                    .ok())
            })
            .ok()
            .flatten()
            .map(|value| value == "true")
    }

    /// 读一个布尔偏好：缺失、连接失败或值不是 `true` 都按 `false` 处理。
    fn boolean(&self, key: &str) -> bool {
        self.database
            .with_registered_connection("qinglink/data", |connection| {
                Ok(connection
                    .query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
                        row.get::<_, String>(0)
                    })
                    .ok())
            })
            .ok()
            .flatten()
            .is_some_and(|value| value == "true")
    }
}
