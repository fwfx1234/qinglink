//! 启动器应用目录管理相关的 WebSocket 请求载荷。

use serde::Deserialize;

/// 手动把一个应用加入启动器目录。
#[derive(Debug, Clone, Deserialize)]
pub struct AddScannerAppQuery {
    /// 应用显示名称。
    pub name: String,
    /// 可执行文件路径。
    pub exe_path: String,
    /// 应用分类，例如 `Application` 或 `Game`。
    pub category: String,
    /// 客户端显式提供的 Base64 图标，缺省时由服务端解析。
    pub icon_base64: Option<String>,
    /// 条目来源，缺省时记为 `User`。
    #[serde(default)]
    pub source: Option<String>,
    /// 启动参数列表，默认为空。
    #[serde(default)]
    pub args: Vec<String>,
}
