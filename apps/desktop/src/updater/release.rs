//! GitHub / Gitee Releases 的通用解析与选版。
//!
//! 两个渠道发布同一批桌面端资产，只认 `desktop-v` 前缀的 tag（例如
//! `desktop-v1.0.0+126`），避免移动端 release 混进来。tag 去掉前缀后即是完整
//! 版本号，交给 `qinglink_version::is_newer` 与本地版本比较。
//!
//! 每个 release 必须带 `QingLink.exe` 与统一校验清单 `SHA256SUMS`；按精确文件名
//! 匹配，避免多平台 release 里取错。Gitee 的 release 对象与 GitHub 同名字段，但
//! 可能缺少 `draft` / `html_url`，反序列化时统一给默认值。

use serde::Deserialize;

/// 桌面端在 release 中的资产名。
pub const DESKTOP_ASSET: &str = "QingLink.exe";
/// 统一校验清单的资产名。
const MANIFEST_ASSET: &str = "SHA256SUMS";

/// 更新渠道。下载与校验必须回到产生该 release 的渠道。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UpdateChannel {
    Github,
    Gitee,
}

impl UpdateChannel {
    /// 界面与错误文案使用的渠道名称。
    pub fn label(self) -> &'static str {
        match self {
            Self::Github => "GitHub",
            Self::Gitee => "Gitee",
        }
    }
}

/// 一个 asset 的元信息。
#[derive(Clone, Debug, Deserialize)]
pub struct Asset {
    pub name: String,
    pub browser_download_url: String,
}

/// GitHub / Gitee release 响应中我们关心的字段。
#[derive(Debug, Deserialize)]
pub struct Release {
    pub tag_name: String,
    #[serde(default)]
    pub html_url: Option<String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub prerelease: bool,
    #[serde(default)]
    pub assets: Vec<Asset>,
}

/// 单个可下载文件。
#[derive(Clone, Debug)]
pub struct DownloadAsset {
    pub name: String,
    pub url: String,
}

/// 检查到的更新结果。
#[derive(Clone, Debug)]
pub struct UpdateInfo {
    /// release tag 去掉前缀后的版本号，例如 `1.0.0+126`。
    pub version: String,
    /// 用户在浏览器打开的 release 页面。
    pub release_url: String,
    /// 更新说明（release body），可能为空。
    pub notes: String,
    /// 需要下载的文件（只有桌面端 exe）。
    pub assets: Vec<DownloadAsset>,
    /// 校验清单 `SHA256SUMS` 的下载地址。
    pub manifest_url: String,
    /// 这条更新来自哪个渠道。
    pub channel: UpdateChannel,
}

/// 从 release 列表中挑出比 `current` 更新的最高版本；没有则返回 `None`。
///
/// `page_base` 用于 Gitee 等不返回 `html_url` 的渠道拼出发布页地址。
pub fn select_newest(
    releases: &[Release],
    current: &str,
    channel: UpdateChannel,
    page_base: &str,
) -> Option<UpdateInfo> {
    let mut newest: Option<(String, UpdateInfo)> = None;
    for release in releases {
        if release.draft || release.prerelease {
            continue;
        }
        let Some(version) = release.tag_name.strip_prefix("desktop-v") else {
            continue;
        };
        if version.is_empty() || !qinglink_version::is_newer(version, current) {
            continue;
        }
        let Some(info) = build_info(version, release, channel, page_base) else {
            continue;
        };
        let replace = newest
            .as_ref()
            .is_none_or(|(best, _)| qinglink_version::is_newer(version, best));
        if replace {
            newest = Some((version.to_string(), info));
        }
    }
    newest.map(|(_, info)| info)
}

/// 从 release 中取出桌面端 exe 与校验清单；缺任一个就跳过该 release。
pub fn build_info(
    version: &str,
    release: &Release,
    channel: UpdateChannel,
    page_base: &str,
) -> Option<UpdateInfo> {
    let file = release
        .assets
        .iter()
        .find(|asset| asset.name == DESKTOP_ASSET)?;
    let manifest = release
        .assets
        .iter()
        .find(|asset| asset.name == MANIFEST_ASSET)?;
    let release_url = release
        .html_url
        .clone()
        .filter(|url| !url.is_empty())
        .unwrap_or_else(|| format!("{page_base}/{}", release.tag_name));
    Some(UpdateInfo {
        version: version.to_string(),
        release_url,
        notes: release.body.clone().unwrap_or_default(),
        assets: vec![DownloadAsset {
            name: DESKTOP_ASSET.to_string(),
            url: file.browser_download_url.clone(),
        }],
        manifest_url: manifest.browser_download_url.clone(),
        channel,
    })
}
