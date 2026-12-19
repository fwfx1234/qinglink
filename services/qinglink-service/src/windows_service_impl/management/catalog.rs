//! 目录读取：记录列表、条目详情与统计。
//!
//! 这里只读，不改动任何持久化状态；所有写操作走 `catalog_edit` / `apps` /
//! `icons`。

use crate::windows_service_impl::management::lookup::{
    catalog_row, find_entry, normalize_query, summary_row,
};
use crate::windows_service_impl::management::page::{
    bounded_page, bounded_page_with_total, check_page,
};
use crate::windows_service_impl::management::record::{CommandError, CommandResult, value};
use qinglink_protocol::service_ipc::{CatalogApp, CatalogEntry, CatalogKindStats, CatalogStats};
use qinglink_server::AppState;
use qinglink_server::service::app_db::{AppListQuery, CatalogKindCounts};

/// The list filter carried by `DesktopCommand::ListApps`.
pub(super) struct ListFilter {
    pub(super) kind: String,
    pub(super) offset: usize,
    pub(super) limit: usize,
    pub(super) query: Option<String>,
    pub(super) include_hidden: bool,
    pub(super) favorite_only: bool,
}

/// Entries visible to the mobile clients, without hidden rows.
pub(super) fn get_catalog(state: &AppState, offset: usize, limit: usize) -> CommandResult {
    check_page(offset, limit)?;
    let apps = state
        .visible_catalog_summaries()
        .map_err(CommandError::internal)?;
    let more = offset.saturating_add(limit) < apps.len();
    let items = apps
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|app| CatalogEntry {
            id: app.id,
            name: app.name.chars().take(256).collect(),
            source: app.source.chars().take(128).collect(),
        })
        .collect();
    bounded_page(items, offset, more)
}

/// The admin listing, which keeps hidden rows so the UI can unhide them.
///
/// 过滤、排序、计数与分页都在 SQL 内完成，且列表不读取 `icon_base64` 载荷：原先
/// 把整表（含图标）读进内存再按条件筛选，刷新列表随条目数线性变慢。
pub(super) fn list_apps(state: &AppState, filter: ListFilter) -> CommandResult {
    let ListFilter {
        kind,
        offset,
        limit,
        query,
        include_hidden,
        favorite_only,
    } = filter;
    check_page(offset, limit)?;
    let kind = qinglink_server::server::normalize_catalog_kind(&kind);
    let query = AppListQuery {
        kind: kind.to_string(),
        offset,
        limit,
        query: normalize_query(query),
        include_hidden,
        favorite_only,
    };
    let (entries, total) = state
        .query_catalog_apps(&query)
        .map_err(CommandError::internal)?;
    let items: Vec<CatalogApp> = entries.into_iter().map(summary_row).collect();
    let more = offset.saturating_add(items.len()) < total;
    bounded_page_with_total(items, offset, more, Some(total), Some(kind))
}

/// One entry by id, or the path-equivalent row when the id went stale.
pub(super) fn get_app(state: &AppState, id: &str) -> CommandResult {
    let entry = find_entry(state, id)?;
    value(catalog_row(entry))
}

/// Per-kind counters shown on the admin dashboard.
pub(super) fn get_catalog_stats(state: &AppState) -> CommandResult {
    let counts = state.catalog_counts().map_err(CommandError::internal)?;
    value(CatalogStats {
        app: kind_stats(counts.app),
        game: kind_stats(counts.game),
    })
}

/// 把 SQL 聚合结果映射为协议里的计数结构。
fn kind_stats(counts: CatalogKindCounts) -> CatalogKindStats {
    CatalogKindStats {
        total: counts.total,
        hidden: counts.hidden,
        user_added: counts.user_added,
        renamed: counts.renamed,
        favorite: counts.favorite,
    }
}
