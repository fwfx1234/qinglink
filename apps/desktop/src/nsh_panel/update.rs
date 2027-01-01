//! 管理窗口「程序更新」页的后端编排：检查、下载、安装。
//!
//! 复用 `updater` 模块已有的 GitHub / Gitee 双渠道检查、SHA256 校验下载与自更新执行器链路。
//! 状态写入 `DesktopState::update`，前端轮询 `update_status` 显示进度；安装刻意
//! 不自动执行——它会退出桌面端并要求 UAC，必须是一次明确的用户操作。

use std::sync::Arc;
use std::thread;

use crate::state::DesktopState;
use crate::updater::{self, SharedUpdateState, channels, download, install};

/// 后台自动检查一次：发现更新则自动下载，安装仍由用户手动触发。
///
/// 启动阶段调用，失败只影响更新状态，不阻断桌面端启动。
pub(crate) fn auto_check(state: Arc<DesktopState>) {
    thread::spawn(move || {
        if state.update.view().busy {
            return;
        }
        state.update.begin_check();
        run_check(&state.update);
    });
}

/// `update_check`：手动检查更新。已有后台任务在跑时忽略；先置状态再派生线程，
/// 保证前端调用返回后立刻读到「检查中」并开始轮询。
pub(crate) fn check(update: SharedUpdateState) {
    if update.view().busy {
        return;
    }
    update.begin_check();
    thread::spawn(move || run_check(&update));
}

/// `update_download`：下载已发现的更新。没有待下载项时写入错误提示。
pub(crate) fn download(update: SharedUpdateState) {
    if update.view().busy {
        return;
    }
    let Some(info) = update.discovered() else {
        update.fail("没有可下载的更新，请先点「检查更新」");
        return;
    };
    update.begin_download();
    thread::spawn(move || run_download(&update, &info));
}

/// `update_install`：启动自更新执行器并准备退出桌面端。
///
/// 执行器从下载目录的新副本启动，等本进程退出后覆盖旧 exe、重登记服务并拉起新进程。
/// 返回错误时不退出，让用户在界面看到原因。
pub(crate) fn install(update: SharedUpdateState) -> Result<(), String> {
    let info = update
        .discovered()
        .ok_or_else(|| "没有已下载的更新，请先检查并下载".to_string())?;
    let data_dir = qinglink_storage::AppPaths::resolve()
        .map_err(|error| format!("无法解析数据目录：{error}"))?;
    let extracted = install::extracted_dir(data_dir.data_dir(), &info.version);
    let current =
        std::env::current_exe().map_err(|error| format!("无法读取当前程序路径：{error}"))?;
    install::launch(&extracted, &current).map_err(|error| format!("启动更新失败：{error}"))?;
    update.finish_install();
    // 执行器等待本进程退出后才覆盖文件；用管理窗口的退出请求走完整退出序列。
    crate::nsh_admin::request_exit();
    Ok(())
}

/// 检查流程：拉取 release 列表；有新版本则记入状态并自动下载。
/// 调用前状态已由 `auto_check` / `check` 置为 checking。
fn run_check(update: &SharedUpdateState) {
    match channels::check(qinglink_version::VERSION) {
        Ok(Some(info)) => {
            let changed = update.finish_check(info);
            // 换版本或首次发现才重新下载；同一版本已下载好时停在 ready，不重复下载。
            if changed {
                if let Some(info) = update.discovered() {
                    update.begin_download();
                    run_download(update, &info);
                }
            }
        }
        Ok(None) => update.finish_no_update(),
        Err(error) => {
            tracing::warn!(%error, "检查更新失败");
            update.fail(format!("检查更新失败：{error}"));
        }
    }
}

/// 下载流程：同时回报文件级与字节级进度，下载并校验完成后停在 ready 等待用户安装。
fn run_download(update: &SharedUpdateState, info: &updater::release::UpdateInfo) {
    let data_dir = match qinglink_storage::AppPaths::resolve() {
        Ok(paths) => paths,
        Err(error) => {
            update.fail(format!("无法解析数据目录：{error}"));
            return;
        }
    };
    let pending = install::pending_dir(data_dir.data_dir(), &info.version);
    let progress = UpdateProgress(update.clone());
    match download::download_all(info, &pending, &progress) {
        Ok(_) => update.finish_download(),
        Err(error) => {
            tracing::warn!(%error, "下载更新失败");
            update.fail(format!("下载更新失败：{error}"));
        }
    }
}

/// 把下载器回调折算成 `UpdateView` 的进度字段。
struct UpdateProgress(SharedUpdateState);

impl download::Progress for UpdateProgress {
    fn file(&self, done: usize, total: usize) {
        self.0.set_progress(done as u64, total as u64);
    }

    fn bytes(&self, downloaded: u64, total: u64) {
        self.0.set_progress(downloaded, total);
    }
}

/// 供 host call 读取的当前快照。
pub(crate) fn status(update: &SharedUpdateState) -> updater::UpdateView {
    update.view()
}
