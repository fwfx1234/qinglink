//! 从 Gitee Releases 检查桌面端更新。
//!
//! 与 GitHub 发布同一批资产、同一套 `desktop-v` tag 规则；Gitee 在国内网络下
//! 下载更快，因此同版本时优先选用本渠道。解析逻辑见 `super::release`。

use super::http;
use super::release::{self, Release, UpdateChannel, UpdateInfo};

/// Gitee Releases API 地址。
const API_URL: &str = "https://gitee.com/api/v5/repos/fwfx1234/qinglink/releases?per_page=30";
/// Gitee 发布页前缀；API 不返回 `html_url` 时按 tag 拼出页面地址。
const RELEASE_PAGE_BASE: &str = "https://gitee.com/fwfx1234/qinglink/releases/tag";

/// 查询 Gitee，判断是否有比本地更新的桌面端 release。
///
/// 返回 `Ok(None)` 表示已是最新；网络或格式错误返回 `Err`。
pub fn check(current: &str) -> anyhow::Result<Option<UpdateInfo>> {
    let text = http::get_text(API_URL)?;
    let releases: Vec<Release> = serde_json::from_str(&text)
        .map_err(|error| anyhow::anyhow!("解析 Gitee 响应失败：{error}"))?;
    Ok(release::select_newest(
        &releases,
        current,
        UpdateChannel::Gitee,
        RELEASE_PAGE_BASE,
    ))
}
