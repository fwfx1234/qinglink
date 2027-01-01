//! 下载更新文件、核对 SHA256、放入待安装目录。
//!
//! 完整性来源统一为 release 里的 `SHA256SUMS` 清单：先下载清单并解析，再逐文件下载
//! 并按清单里的期望哈希比对。清单缺失、格式无效、缺条目或哈希不符都直接失败，
//! 绝不使用未通过校验的文件。
//!
//! 通道回退：清单与资产都按 `accel::candidates` 依次尝试内置加速节点再直连；
//! 某节点返回错误页或哈希不符时删除临时文件并换下一个，直到校验通过。
//! 进度说明：文件级进度（第 i / N 个文件）与字节级进度（当前文件已下载 / Content-Length）
//! 都回调给上层，由 `SharedUpdateState` 统一折算成百分比。

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};

use anyhow::{Context, bail, ensure};
use sha2::{Digest, Sha256};

use super::accel;
use super::checksum;
use super::http;
use super::release::{DownloadAsset, UpdateInfo};

/// 下载进度回调：文件级与字节级两种口径。
pub trait Progress: Send + Sync {
    /// 文件级进度：已开始 / 已完成的文件数与总文件数。
    fn file(&self, done: usize, total: usize);
    /// 字节级进度：当前文件已下载字节数与总字节数（0 表示未知）。
    fn bytes(&self, downloaded: u64, total: u64);
}

/// 下载所有更新文件并校验，返回待安装目录（内含新桌面端 exe）。
pub fn download_all(
    info: &UpdateInfo,
    pending_dir: &Path,
    progress: &dyn Progress,
) -> anyhow::Result<PathBuf> {
    if pending_dir.exists() {
        std::fs::remove_dir_all(pending_dir)
            .with_context(|| format!("清理旧更新目录 {}", pending_dir.display()))?;
    }
    std::fs::create_dir_all(pending_dir)
        .with_context(|| format!("创建更新目录 {}", pending_dir.display()))?;

    // 先把清单下载到内存并解析；清单是所有文件校验的唯一来源。
    // 节点可能返回 200 的错误页，解析失败同样换下一个候选。
    let manifest = accel::fetch_text(&info.manifest_url, checksum::parse_manifest)
        .context("解析校验清单失败，已中止下载")?;

    let total = info.assets.len();
    for (index, asset) in info.assets.iter().enumerate() {
        progress.file(index, total);
        verify_asset(asset, pending_dir, &manifest, progress)?;
    }
    progress.file(total, total);
    Ok(pending_dir.to_path_buf())
}

/// 依次尝试候选地址下载单个文件，校验通过后落定为正式文件名。
fn verify_asset(
    asset: &DownloadAsset,
    dir: &Path,
    manifest: &HashMap<String, String>,
    progress: &dyn Progress,
) -> anyhow::Result<()> {
    let expected = checksum::lookup(manifest, &asset.name)?;
    let destination = dir.join(&asset.name);
    let partial = dir.join(format!("{}.part", asset.name));
    let mut errors = Vec::new();
    for candidate in accel::candidates(&asset.url) {
        let _ = std::fs::remove_file(&partial);
        let label = accel::channel_label(&candidate);
        let outcome = (|| -> anyhow::Result<()> {
            http::get_to_file_with_progress(&candidate, &partial, &|downloaded, total| {
                progress.bytes(downloaded, total);
            })?;
            ensure!(
                partial.metadata().is_ok_and(|meta| meta.len() > 0),
                "下载的文件为空"
            );
            let actual = file_sha256(&partial)?;
            ensure!(
                actual.eq_ignore_ascii_case(expected),
                "校验失败：期望 {expected}，实际 {actual}"
            );
            std::fs::rename(&partial, &destination)
                .with_context(|| format!("落定下载文件 {}", destination.display()))?;
            Ok(())
        })();
        match outcome {
            Ok(()) => return Ok(()),
            Err(error) => {
                tracing::debug!(%candidate, %error, "更新资产通道失败");
                errors.push(format!("{label}（{error}）"));
            }
        }
    }
    let _ = std::fs::remove_file(&partial);
    bail!("{} 下载失败：{}", asset.name, errors.join("；"))
}

/// 流式计算文件 SHA256（十六进制小写），避免把整个安装包读进内存。
fn file_sha256(path: &Path) -> anyhow::Result<String> {
    let mut file = std::fs::File::open(path)
        .with_context(|| format!("读取下载文件 {} 失败", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .with_context(|| format!("读取下载文件 {} 失败", path.display()))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}
