//! 从 GitHub Releases 检查桌面端更新。
//!
//! 解析、选版与资产匹配规则见 `super::release`；本模块只负责提供 GitHub 的
//! API 地址与发布页兜底前缀。

use super::accel;
use super::release::{self, Release, UpdateChannel, UpdateInfo};

/// GitHub Releases API 地址。
const API_URL: &str = "https://api.github.com/repos/fwfx1234/qinglink/releases?per_page=30";
/// GitHub 发布页前缀；API 未返回 `html_url` 时按 tag 拼出页面地址。
const RELEASE_PAGE_BASE: &str = "https://github.com/fwfx1234/qinglink/releases/tag";

/// 查询 GitHub，判断是否有比本地更新的桌面端 release。
///
/// `current` 是本地完整版本号（来自 `qinglink_version::VERSION`）。
/// 请求按内置加速前缀依次回退（失败含响应无法解析为 JSON 的错误页），最后直连；
/// 返回 `Ok(None)` 表示已是最新；全部通道失败返回 `Err`。
pub fn check(current: &str) -> anyhow::Result<Option<UpdateInfo>> {
    let releases: Vec<Release> = accel::fetch_text(API_URL, parse_releases)?;
    Ok(release::select_newest(
        &releases,
        current,
        UpdateChannel::Github,
        RELEASE_PAGE_BASE,
    ))
}

/// 解析 GitHub releases 响应；非 JSON（代理错误页）在此转为错误以触发换路。
fn parse_releases(text: &str) -> anyhow::Result<Vec<Release>> {
    serde_json::from_str(text).map_err(|error| anyhow::anyhow!("解析 GitHub 响应失败：{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use release::{Asset, DESKTOP_ASSET};

    fn asset(name: &str) -> Asset {
        Asset {
            name: name.to_string(),
            browser_download_url: format!("https://example.test/{name}"),
        }
    }

    fn release(names: &[&str]) -> Release {
        Release {
            tag_name: "desktop-v0.2.0+40".to_string(),
            html_url: Some("https://example.test/release".to_string()),
            body: None,
            draft: false,
            prerelease: false,
            assets: names.iter().map(|name| asset(name)).collect(),
        }
    }

    fn info(names: &[&str]) -> Option<UpdateInfo> {
        release::build_info(
            "0.2.0+40",
            &release(names),
            UpdateChannel::Github,
            RELEASE_PAGE_BASE,
        )
    }

    #[test]
    fn accepts_manifest_and_exe() {
        let info = info(&["QingLink.exe", "SHA256SUMS"]).unwrap();
        assert_eq!(info.assets.len(), 1);
        assert_eq!(info.assets[0].name, DESKTOP_ASSET);
        assert_eq!(info.manifest_url, "https://example.test/SHA256SUMS");
    }

    #[test]
    fn ignores_updater_and_sidecar_assets() {
        let info = info(&[
            "QingLink.exe",
            "QingLink.exe.sha256",
            "QingLinkUpdater.exe",
            "QingLinkUpdater.exe.sha256",
            "SHA256SUMS",
        ])
        .unwrap();
        assert_eq!(info.assets.len(), 1);
    }

    #[test]
    fn skips_when_manifest_missing() {
        assert!(info(&["QingLink.exe"]).is_none());
    }

    #[test]
    fn skips_when_exe_missing() {
        assert!(info(&["SHA256SUMS"]).is_none());
    }
}
