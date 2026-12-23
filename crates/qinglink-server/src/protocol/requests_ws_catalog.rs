//! 进程、扫描目录与扫描候选相关的 WebSocket 请求载荷。
//!
//! 把这些字段较多的内容拆到独立类型，既保持 `requests_ws.rs` 的枚举简洁，
//! 也避免该文件继续触碰 AGENTS.md §2.3 的行数棘轮。

use serde::Deserialize;

use super::{
    default_bool_true, default_page, default_page_size, default_process_filter,
    default_process_sort,
};

/// 分页查询进程列表的参数。
#[derive(Debug, Clone, Deserialize)]
pub struct ProcessQuery {
    /// 按进程名过滤的关键字，缺省表示不过滤。
    #[serde(default)]
    pub search: Option<String>,
    /// 页码，从 0 开始，默认 0。
    #[serde(default = "default_page")]
    pub page: usize,
    /// 每页条数，默认 50，服务端最多返回 50 条。
    #[serde(default = "default_page_size")]
    pub page_size: usize,
    /// 过滤范围，默认 `user` 表示仅返回用户进程。
    #[serde(default = "default_process_filter")]
    pub filter: String,
    /// 排序方式，默认 `active` 表示按活跃度排序。
    #[serde(default = "default_process_sort")]
    pub sort: String,
}

/// 把用户在扫描候选中确认的条目加入目录。
#[derive(Debug, Clone, Deserialize)]
pub struct AddScannedGamesQuery {
    /// 本次扫描的根目录，用于校验候选文件确实位于其中。
    pub path: String,
    /// 用户勾选的可执行文件路径列表。
    pub exe_paths: Vec<String>,
    /// 与 `exe_paths` 对应的显示名称（移动端客户端）。
    #[serde(default)]
    pub names: Vec<String>,
    /// 条目类别，`game` 为默认值，`app` 表示按实用工具归入应用。
    #[serde(default)]
    pub kind: String,
}

/// 新增一个自定义扫描目录。
#[derive(Debug, Clone, Deserialize)]
pub struct AddCustomDirQuery {
    /// 目录的绝对路径。
    pub path: String,
    /// 显示名称，缺省时使用目录名。
    pub name: Option<String>,
    /// 是否启用该目录的扫描，默认为启用。
    #[serde(default = "default_bool_true")]
    pub enabled: bool,
    /// 最大递归深度，0 表示不限制。
    #[serde(default)]
    pub max_depth: u32,
    /// 限定扫描的文件扩展名，缺省表示使用默认集合。
    pub extensions: Option<Vec<String>>,
    /// 是否递归扫描子目录，默认为递归。
    #[serde(default = "default_bool_true")]
    pub recursive: bool,
}

/// 更新自定义扫描目录，未提供的字段保持原值。
#[derive(Debug, Clone, Deserialize)]
pub struct UpdateCustomDirQuery {
    /// 目标目录 ID。
    pub id: String,
    /// 新的目录路径，`None` 表示不修改。
    pub path: Option<String>,
    /// 新的显示名称，`None` 表示不修改。
    pub name: Option<String>,
    /// 新的启用状态，`None` 表示不修改。
    pub enabled: Option<bool>,
    /// 新的最大递归深度，`None` 表示不修改。
    pub max_depth: Option<u32>,
    /// 新的扩展名过滤集合，`None` 表示不修改。
    pub extensions: Option<Vec<String>>,
    /// 新的递归开关，`None` 表示不修改。
    pub recursive: Option<bool>,
}
