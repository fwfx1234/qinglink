//! 并发查询 GitHub / Gitee 两个更新渠道并择优。
//!
//! 任一渠道可用即可升级，不让单侧网络抖动挡住更新；版本不同取更高者，
//! 版本相同优先 Gitee（国内下载更快）。下载与校验始终回到产生该 release 的渠道。

use super::release::{UpdateChannel, UpdateInfo};
use super::{gitee, github};

/// 并发检查两个渠道，返回最合适的更新。
///
/// 两个渠道都失败时才返回 `Err`；其中一个成功（哪怕是「已是最新」）即以其为准。
pub fn check(current: &str) -> anyhow::Result<Option<UpdateInfo>> {
    let (github_result, gitee_result) = std::thread::scope(|scope| {
        let gh = scope.spawn(|| github::check(current));
        let gt = scope.spawn(|| gitee::check(current));
        (gh.join(), gt.join())
    });
    let github_result = github_result.map_err(|_| anyhow::anyhow!("GitHub 检查线程异常退出"))?;
    let gitee_result = gitee_result.map_err(|_| anyhow::anyhow!("Gitee 检查线程异常退出"))?;
    match (github_result, gitee_result) {
        (Ok(Some(gh)), Ok(Some(gt))) => Ok(Some(pick(gh, gt))),
        (Ok(Some(info)), _) | (_, Ok(Some(info))) => Ok(Some(info)),
        (Ok(None), _) | (_, Ok(None)) => Ok(None),
        (Err(gh), Err(gt)) => Err(anyhow::anyhow!("GitHub：{gh}；Gitee：{gt}")),
    }
}

/// 两渠道都发现更新时择优：版本高者优先，同版本优先国内可达的 Gitee。
fn pick(gh: UpdateInfo, gt: UpdateInfo) -> UpdateInfo {
    if qinglink_version::is_newer(&gh.version, &gt.version) {
        return gh;
    }
    if qinglink_version::is_newer(&gt.version, &gh.version) {
        return gt;
    }
    if gh.channel == UpdateChannel::Gitee {
        gh
    } else {
        gt
    }
}
