//! GitHub 访问加速：按优先级生成候选地址并在失败时回退。
//!
//! 与移动端 `GithubAccel` 保持同一组加速前缀：GitHub API、Release 资产与 Raw
//! 链接统一走「内置加速节点 → 直连」的顺序回退。Gitee 本身国内可达，候选只有原地址。
//! 所有候选只转发同一份数据，下载后仍要经过 SHA256 清单校验，不因走代理放宽。

use super::http;

/// 内置加速前缀（按实测可用性与线路稳定性排序，必须与移动端一致）。
pub const PREFIXES: [&str; 4] = [
    "https://gh-proxy.org/",
    "https://gh-proxy.com/",
    "https://v6.gh-proxy.org/",
    "https://ghfile.geekertao.top/",
];

/// 是否属于需要走加速的 GitHub 地址（API / 发布页 / 资产 / Raw 域名）。
pub fn is_github_url(url: &str) -> bool {
    let Some(rest) = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
    else {
        return false;
    };
    let host = rest
        .split(['/', '?'])
        .next()
        .unwrap_or_default()
        .split(':')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    host == "github.com"
        || host == "codeload.github.com"
        || host.ends_with(".github.com")
        || host.ends_with(".githubusercontent.com")
}

/// 返回按优先级排列的候选地址（保序去重）：加速节点在前，原地址兜底。
pub fn candidates(url: &str) -> Vec<String> {
    if url.is_empty() {
        return Vec::new();
    }
    if !is_github_url(url) {
        return vec![url.to_string()];
    }
    let mut list: Vec<String> = PREFIXES
        .iter()
        .map(|prefix| format!("{prefix}{url}"))
        .collect();
    list.push(url.to_string());
    list
}

/// 依次通过候选地址拉取文本并交给 `parse` 校验，返回首个成功结果。
///
/// 加速节点可能返回 200 的错误页：`parse` 失败同样视为该通道失败并继续回退。
/// 全部失败时把各通道原因汇总成一个错误。
pub fn fetch_text<T>(url: &str, parse: impl Fn(&str) -> anyhow::Result<T>) -> anyhow::Result<T> {
    let mut errors = Vec::new();
    for candidate in candidates(url) {
        match http::get_text(&candidate).and_then(|text| parse(&text)) {
            Ok(value) => return Ok(value),
            Err(error) => {
                tracing::debug!(%candidate, %error, "GitHub 加速通道尝试失败");
                errors.push(format!("{}（{error}）", channel_label(&candidate)));
            }
        }
    }
    anyhow::bail!("全部通道均失败：{}", errors.join("；"))
}

/// 通道名：加速地址显示「加速 · 主机名」，直连地址显示「直连」。
pub fn channel_label(url: &str) -> String {
    let on_github = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .is_some_and(|rest| {
            let host = rest.split('/').next().unwrap_or_default();
            host == "github.com"
                || host == "api.github.com"
                || host.ends_with(".github.com")
                || host.ends_with(".githubusercontent.com")
        });
    if on_github {
        return "直连".to_string();
    }
    let host = url
        .split("://")
        .nth(1)
        .and_then(|rest| rest.split('/').next())
        .unwrap_or(url);
    format!("加速 · {host}")
}
