//! 目录的 SQL 级过滤、分页、计数与单行查找。
//!
//! 管理端原先的列表/统计/查找都把整张 `scanner_apps`（含 `icon_base64` 大字段）读进
//! 内存再过滤，条目一多，每次刷新列表或概览统计都会把几十上百个图标载荷搬一遍。
//! 这里把过滤、排序、分页与计数下推到 SQLite：列表只判断 `icon_base64 IS NOT NULL`
//! 得到 `has_icon`，统计用聚合查询，单条查找按主键/规范化路径走单行查询。

use rusqlite::types::Value;

use super::AppDatabase;
use super::codec::{DbAppSummary, decode_args};
use super::entries::{map_entry, read_launch_mode};

/// 列表与摘要共用的列（不含 `icon_base64` 载荷，只取其存在性）。
const SUMMARY_COLUMNS: &str = "id, COALESCE(NULLIF(display_name, ''), name), original_name, exe_path, \
     CASE WHEN icon_base64 IS NOT NULL AND icon_base64 <> '' THEN 1 ELSE 0 END, \
     category, source, is_hidden, is_user_added, args, icon_source, icon_updated_at, \
     is_favorite, is_pinned, launch_width, launch_height, launch_refresh_millihz";

/// 管理端目录列表的过滤与分页条件。
#[derive(Clone, Debug)]
pub struct AppListQuery {
    /// 目录类别：`game` 或其它（统一按 `app` 处理）。
    pub kind: String,
    /// 跳过的匹配行数。
    pub offset: usize,
    /// 本页最多返回的行数。
    pub limit: usize,
    /// 已规范化为小写的搜索词；`None` 表示不过滤。
    pub query: Option<String>,
    /// 是否包含已隐藏条目。
    pub include_hidden: bool,
    /// 是否只看常用条目。
    pub favorite_only: bool,
}

/// 单个目录类别的汇总计数。
#[derive(Clone, Copy, Debug, Default)]
pub struct CatalogKindCounts {
    /// 该类别的条目总数。
    pub total: usize,
    /// 已隐藏条目数。
    pub hidden: usize,
    /// 用户手动添加条目数。
    pub user_added: usize,
    /// 显示名与原始名不同的条目数。
    pub renamed: usize,
    /// 常用条目数。
    pub favorite: usize,
}

/// 两个目录类别的汇总计数。
#[derive(Clone, Copy, Debug, Default)]
pub struct CatalogCounts {
    /// 应用类别。
    pub app: CatalogKindCounts,
    /// 游戏类别。
    pub game: CatalogKindCounts,
}

impl AppDatabase {
    /// 按过滤条件分页读取目录摘要，返回（当前页、匹配总数）。
    ///
    /// # Errors
    /// 取不到数据库连接或查询失败时返回 `Err`。
    pub fn list_apps(&self, query: &AppListQuery) -> Result<(Vec<DbAppSummary>, usize), String> {
        let conn = self
            .database
            .connection(&self.db_key)
            .map_err(|error| error.to_string())?;
        let mut filter = format!(
            "is_deleted = 0 AND {}",
            if query.kind.trim().eq_ignore_ascii_case("game") {
                "lower(IFNULL(category, '')) = 'game'"
            } else {
                "lower(IFNULL(category, '')) <> 'game'"
            }
        );
        if !query.include_hidden {
            filter.push_str(" AND is_hidden = 0");
        }
        if query.favorite_only {
            filter.push_str(" AND is_favorite <> 0");
        }
        let mut params: Vec<Value> = Vec::new();
        if let Some(needle) = query.query.as_deref() {
            let pattern = format!("%{}%", escape_like(needle));
            filter.push_str(
                " AND (lower(COALESCE(NULLIF(display_name, ''), name)) LIKE ?1 ESCAPE '\\' \
                 OR lower(original_name) LIKE ?1 ESCAPE '\\' \
                 OR lower(category) LIKE ?1 ESCAPE '\\' \
                 OR lower(exe_path) LIKE ?1 ESCAPE '\\')",
            );
            params.push(Value::Text(pattern));
        }
        let total: i64 = conn
            .query_row(
                &format!("SELECT COUNT(*) FROM scanner_apps WHERE {filter}"),
                rusqlite::params_from_iter(params.iter()),
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let (limit_index, offset_index) = (params.len() + 1, params.len() + 2);
        params.push(Value::Integer(query.limit as i64));
        params.push(Value::Integer(query.offset as i64));
        let sql = format!(
            "SELECT {SUMMARY_COLUMNS} FROM scanner_apps WHERE {filter} \
             ORDER BY COALESCE(NULLIF(display_name, ''), name), id \
             LIMIT ?{limit_index} OFFSET ?{offset_index}"
        );
        let mut stmt = conn.prepare(&sql).map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(params.iter()), map_summary)
            .map_err(|error| error.to_string())?;
        let items = rows
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?;
        Ok((items, total.max(0) as usize))
    }

    /// 可见目录摘要（不含隐藏、已删除），按显示名排序。
    ///
    /// # Errors
    /// 取不到数据库连接或查询失败时返回 `Err`。
    pub fn visible_catalog_summaries(&self) -> Result<Vec<DbAppSummary>, String> {
        self.summaries("is_deleted = 0 AND is_hidden = 0")
    }

    /// 已隐藏（未删除）目录摘要，按显示名排序。
    ///
    /// # Errors
    /// 取不到数据库连接或查询失败时返回 `Err`。
    pub fn hidden_catalog_summaries(&self) -> Result<Vec<DbAppSummary>, String> {
        self.summaries("is_deleted = 0 AND is_hidden <> 0")
    }

    fn summaries(&self, filter: &str) -> Result<Vec<DbAppSummary>, String> {
        let conn = self
            .database
            .connection(&self.db_key)
            .map_err(|error| error.to_string())?;
        let sql = format!(
            "SELECT {SUMMARY_COLUMNS} FROM scanner_apps WHERE {filter} \
             ORDER BY COALESCE(NULLIF(display_name, ''), name), id"
        );
        let mut stmt = conn.prepare(&sql).map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], map_summary)
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())
    }

    /// 概览用的目录计数：在 SQL 内按类别聚合，不读取任何图标载荷。
    ///
    /// # Errors
    /// 取不到数据库连接或查询失败时返回 `Err`。
    pub fn catalog_counts(&self) -> Result<CatalogCounts, String> {
        let conn = self
            .database
            .connection(&self.db_key)
            .map_err(|error| error.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT CASE WHEN lower(IFNULL(category, '')) = 'game' THEN 1 ELSE 0 END, \
                        COUNT(*), \
                        SUM(CASE WHEN is_hidden <> 0 THEN 1 ELSE 0 END), \
                        SUM(CASE WHEN is_user_added <> 0 THEN 1 ELSE 0 END), \
                        SUM(CASE WHEN COALESCE(NULLIF(display_name, ''), name) <> original_name THEN 1 ELSE 0 END), \
                        SUM(CASE WHEN is_favorite <> 0 THEN 1 ELSE 0 END) \
                 FROM scanner_apps WHERE is_deleted = 0 GROUP BY 1",
            )
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)? != 0,
                    CatalogKindCounts {
                        total: row.get::<_, i64>(1)?.max(0) as usize,
                        hidden: row.get::<_, Option<i64>>(2)?.unwrap_or(0).max(0) as usize,
                        user_added: row.get::<_, Option<i64>>(3)?.unwrap_or(0).max(0) as usize,
                        renamed: row.get::<_, Option<i64>>(4)?.unwrap_or(0).max(0) as usize,
                        favorite: row.get::<_, Option<i64>>(5)?.unwrap_or(0).max(0) as usize,
                    },
                ))
            })
            .map_err(|error| error.to_string())?;
        let mut counts = CatalogCounts::default();
        for row in rows {
            let (is_game, stats) = row.map_err(|error| error.to_string())?;
            if is_game {
                counts.game = stats;
            } else {
                counts.app = stats;
            }
        }
        Ok(counts)
    }

    /// 按 id 或规范化路径查找一条未删除记录（单行查询，含图标载荷）。
    ///
    /// `normalized_path` 由 `app_catalog::normalize_path` 生成：去空白与引号、统一
    /// 反斜杠并转小写。SQL 侧用等价表达式比较，避免把整表读进内存再查找。
    ///
    /// # Errors
    /// 取不到数据库连接或查询失败时返回 `Err`。
    pub fn find_app(
        &self,
        id: &str,
        normalized_path: &str,
    ) -> Result<Option<super::codec::DbAppEntry>, String> {
        let conn = self
            .database
            .connection(&self.db_key)
            .map_err(|error| error.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, COALESCE(NULLIF(display_name, ''), name), original_name, exe_path, icon_base64, \
                        category, source, is_hidden, is_user_added, args, icon_path, icon_source, \
                        icon_updated_at, is_favorite, is_pinned, launch_width, launch_height, \
                        launch_refresh_millihz \
                 FROM scanner_apps \
                 WHERE is_deleted = 0 AND (id = ?1 \
                    OR lower(replace(trim(replace(exe_path, char(34), ''), ' '), '/', char(92))) = ?2) \
                 ORDER BY CASE WHEN id = ?1 THEN 0 ELSE 1 END LIMIT 1",
            )
            .map_err(|error| error.to_string())?;
        let mut rows = stmt
            .query_map(rusqlite::params![id, normalized_path], map_entry)
            .map_err(|error| error.to_string())?;
        match rows.next() {
            Some(row) => row.map(Some).map_err(|error| error.to_string()),
            None => Ok(None),
        }
    }

    /// 条目 id 是否已存在（未删除）；供新增时的冲突检查使用。
    ///
    /// # Errors
    /// 取不到数据库连接或查询失败时返回 `Err`。
    pub fn app_exists(&self, id: &str) -> Result<bool, String> {
        let conn = self
            .database
            .connection(&self.db_key)
            .map_err(|error| error.to_string())?;
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM scanner_apps WHERE id = ?1 AND is_deleted = 0",
                [id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        Ok(count > 0)
    }
}

fn map_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<DbAppSummary> {
    Ok(DbAppSummary {
        id: row.get(0)?,
        name: row.get(1)?,
        original_name: row.get(2)?,
        exe_path: row.get(3)?,
        has_icon: row.get::<_, i64>(4)? != 0,
        category: row.get(5)?,
        source: row.get(6)?,
        is_hidden: row.get::<_, i64>(7)? != 0,
        is_user_added: row.get::<_, i64>(8)? != 0,
        args: decode_args(&row.get::<_, String>(9).unwrap_or_default()),
        icon_source: row.get(10)?,
        icon_updated_at: row.get(11)?,
        is_favorite: row.get::<_, i64>(12)? != 0,
        is_pinned: row.get::<_, i64>(13)? != 0,
        launch_mode: read_launch_mode(row, 14)?,
    })
}

/// LIKE 转义：把搜索词里的 `%` / `_` / `\` 当作普通字符匹配。
fn escape_like(query: &str) -> String {
    let mut escaped = String::with_capacity(query.len());
    for character in query.chars() {
        if matches!(character, '%' | '_' | '\\') {
            escaped.push('\\');
        }
        escaped.push(character);
    }
    escaped
}
