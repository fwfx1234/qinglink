//! 退出序列：停 IPC worker → 服务租约 → 数据库 → 日志 flush（最后）。
//!
//! 顺序是契约，见 `docs/architecture.md` §4 与 §9.1；调整顺序必须同步该文档。
//! `logs` 必须最后 drop，它负责 flush 并停掉写线程。

use crate::bootstrap::Desktop;

/// Why the main loop is ending.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExitRequest {
    /// Quit, and ask the service to stop with it.
    Quit,
}

impl ExitRequest {
    /// 日志里使用的稳定退出原因标记。
    fn reason(self) -> &'static str {
        match self {
            Self::Quit => "exit",
        }
    }
}

/// 离开主循环前的收尾：按需拉起替代进程。
pub fn prepare(request: ExitRequest) {
    tracing::info!(reason = request.reason(), "准备退出主循环");
}

/// 主循环结束后的关闭动作；顺序不可调整。
pub fn shutdown(desktop: Desktop, request: ExitRequest) {
    let quit = matches!(request, ExitRequest::Quit);
    tracing::info!(quit, "桌面端正在关闭");

    let Desktop {
        logs,
        state,
        runtime,
        lifecycle,
        database,
        ..
    } = desktop;

    runtime.shutdown();
    if let Err(error) = lifecycle.shutdown(quit) {
        tracing::warn!(%error, "关闭服务租约失败");
    }
    database.shutdown();
    // `logs` drops here, which flushes and stops the writer thread.
    drop(logs);
    drop(state);
}
