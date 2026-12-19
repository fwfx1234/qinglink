use std::sync::Arc;

use qinglink_storage::database::DatabaseService;

/// 桌面端自己的持久化偏好。
///
/// 只放桌面端进程私有的开关（调试日志）：业务数据与服务状态都不在这里，
/// 那些以服务侧的数据库与 IPC 为准；保持唤醒也已统一由服务进程持有。
#[derive(Clone)]
pub struct Preferences {
    database: Arc<DatabaseService>,
}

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
        self.database.with_registered_connection("qinglink/data", |connection| {
            connection.execute(
                "INSERT INTO settings(key, value, updated_at) VALUES ('logging.debug', ?1, unixepoch())
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()",
                [if enabled { "true" } else { "false" }],
            )?;
            Ok(())
        })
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
