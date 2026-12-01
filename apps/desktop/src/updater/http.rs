//! 极简 HTTPS GET：借助 Windows 自带的 PowerShell `Invoke-WebRequest`。
//!
//! 选择它的原因：这是纯 Windows 程序，引入 reqwest 会为 wasm 目标拖进一堆用不到的
//! 依赖（web-sys 等），而这些依赖在离线/受限网络下根本拉不下来。PowerShell 随 Windows
//! 自带，自动遵循系统代理与 TLS 设置，`-NoProfile -NonInteractive` + `CREATE_NO_WINDOW`
//! 保证无控制台闪窗、无交互卡死。
//!
//! 无论下载文件还是取文本，响应体都**先落盘**再用 Rust 读回，不依赖 PowerShell 的
//! stdout：`Invoke-WebRequest` 只在 Content-Type 属文本/JSON/XML 时把 `.Content` 当
//! 字符串，遇到 `application/octet-stream`（GitHub release 上的 `SHA256SUMS`）会给
//! `[byte[]]`，输出到 stdout 就成了"每行一个十进制字节值"——原本的行格式因此彻底丢失。
//!
//! 所有调用都运行在后台线程；URL 由 GitHub API 给出，仍对单引号做转义以防命令注入。

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use anyhow::{Context, ensure};

/// 单次请求超时（秒）。
const TIMEOUT_SECS: u64 = 300;
/// GitHub API 要求带 User-Agent，否则返回 403。
const USER_AGENT: &str = "QingLink-Updater";

/// 下载 URL 内容到文件，返回字节数。
pub fn get_to_file(url: &str, destination: &Path) -> anyhow::Result<u64> {
    let script = format!(
        "$ErrorActionPreference='Stop'; \
         $ProgressPreference='SilentlyContinue'; \
         Invoke-WebRequest -Uri '{url}' -OutFile '{dest}' -UseBasicParsing \
           -TimeoutSec {timeout} -Headers @{{'User-Agent'='{agent}'}}; \
         (Get-Item -LiteralPath '{dest}').Length",
        url = escape(url),
        dest = escape(&destination.to_string_lossy()),
        timeout = TIMEOUT_SECS,
        agent = USER_AGENT,
    );
    let output = run_powershell(&script)?;
    let text = String::from_utf8_lossy(&output.stdout);
    let bytes = text
        .trim()
        .lines()
        .last()
        .and_then(|line| line.trim().parse::<u64>().ok())
        .unwrap_or(0);
    ensure!(
        destination.is_file(),
        "下载未生成文件: {}",
        destination.display()
    );
    Ok(bytes)
}

/// 下载 URL 的文本内容（用于 JSON API 与校验文件），按 UTF-8 解码。
///
/// 走临时文件而不是读取 stdout：见模块文档，非文本 Content-Type 的响应体在 PowerShell
/// 里是字节数组，直接输出会退化成十进制数字列表。
pub fn get_text(url: &str) -> anyhow::Result<String> {
    let temp = temp_path();
    let read = (|| -> anyhow::Result<String> {
        get_to_file(url, &temp)?;
        let bytes =
            std::fs::read(&temp).with_context(|| format!("读取下载内容 {}", temp.display()))?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    })();
    if let Err(error) = std::fs::remove_file(&temp) {
        // 临时文件删不掉只影响磁盘卫生，不影响本次请求结果。
        tracing::warn!(path = %temp.display(), %error, "清理更新临时文件失败");
    }
    read
}

/// 生成临时文件路径：进程号 + 纳秒时间戳 + 进程内自增序号，避免并发覆盖。
fn temp_path() -> PathBuf {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or_default();
    std::env::temp_dir().join(format!("qinglink-{}-{nanos}-{seq}.tmp", std::process::id()))
}

fn run_powershell(script: &str) -> anyhow::Result<std::process::Output> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .creation_flags(CREATE_NO_WINDOW)
            .stderr(Stdio::piped())
            .output()
            .context("无法启动 PowerShell 下载请求")
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (script, Stdio::piped());
        anyhow::bail!("更新功能仅支持 Windows")
    }
}

/// 转义 PowerShell 单引号字符串。
fn escape(value: &str) -> String {
    value.replace('\'', "''")
}
