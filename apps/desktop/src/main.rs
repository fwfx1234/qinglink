// A release build is the tray-only product: it must never flash a console
// window. A debug build is the opposite: `cargo run --bin QingLink` has to show
// its logs in the launching terminal, which only works when the process is a
// console-subsystem image that inherits the parent's standard handles.
//
// The earlier approach — a GUI-subsystem image in every build, plus an explicit
// `AttachConsole(ATTACH_PARENT_PROCESS)` and `SetStdHandle(CONOUT$)` — was
// measured to lose every record: re-pointing the standard handles to the console
// discards the pipes `cargo run` reads, and in a low-integrity session both
// `AttachConsole` and `CreateFileW("CONOUT$")` fail, leaving stderr unusable.
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

//! QingLink 桌面端伴随程序。
//!
//! 进程只做四件事，别的都不做：
//!
//! 1. 持有通知区域图标，并按 Xbox 键唤起 nsh 手柄面板（唯一可见界面）；
//! 2. 在手机发起配对时弹出配对提示窗口；
//! 3. 采集、推流并持久化日志；
//! 4. 保持 `QingLinkService` 运行，移动端通过服务端 3721 口访问业务能力。
//!
//! 所有业务数据都在服务里。见 `docs/architecture.md`。
//!
//! # 模块划分
//!
//! 本文件只保留入口、进程起始时刻与启动顺序的接线，实现按职责分在下面几个
//! 子模块里：
//!
//! - [`cli`]：命令行模式分发（提权辅助进程、`--check-service` 与正常启动）；
//! - [`bootstrap`]：启动装配（数据目录 → 日志 → 数据库 → 桌面状态 → 托盘 → 弹窗 → 租约）；
//! - [`main_loop`]：主循环（托盘事件、配对弹窗、tooltip 同步、消息泵）；
//! - [`exit`]：退出序列（停 IPC → 租约 → 数据库 → 日志 flush）；
//! - [`startup_trace`]：`QINGLINK_STARTUP_TRACE` 面包屑；
//! - [`pairing`]：手机发起配对时的桌面端弹窗（Win32 窗口 + 状态机）；
//! - [`gamepad`]：手柄 Xbox 键监听（后台轮询线程 → 事件通道）；
//! - [`nsh_panel`]：Xbox 键唤起的原生面板（nsh AppView + 睡眠 / 启动 / 关闭游戏）。

mod bootstrap;
mod cli;
mod exit;
mod gamepad;
mod input_install;
mod logging;
mod main_loop;
mod nsh_admin;
mod nsh_panel;
mod pairing;
mod preferences;
mod self_check;
mod service;
mod service_lifecycle;
mod startup;
mod startup_trace;
mod state;
mod tray;
mod updater;

use std::sync::OnceLock;
use std::time::Instant;

use anyhow::Result;

use crate::startup_trace::trace_step;

/// 进程入口时刻，用于启动面包屑与日志中的耗时统计。
///
/// 不能等到子系统装配后再记：数据目录、日志、单实例、会话检查与数据库迁移都在
/// 前面，晚记会把真正的启动耗时隐藏掉。
static STARTED_AT: OnceLock<Instant> = OnceLock::new();

fn main() {
    if let Err(error) = run() {
        // The GUI subsystem does not reliably show Rust's implicit Result error
        // report. Keep the concrete startup cause visible in the launching
        // terminal, where `cargo run` users can act on it.
        eprintln!("QingLink 启动失败：{error:#}");
        std::process::exit(1);
    }
}

/// 装配顺序：命令行分流 → 启动序列 → 主循环 → 退出序列。
fn run() -> Result<()> {
    let started_at = *STARTED_AT.get_or_init(Instant::now);
    trace_step(started_at, "main entered");

    let arguments: Vec<String> = std::env::args().collect();

    let options = match cli::classify(&arguments, started_at)? {
        cli::Preflight::Done(result) => return result,
        cli::Preflight::Run(options) => options,
    };

    // 已有实例在运行或诊断命令已完成时，装配不会返回桌面端。
    let Some(mut desktop) = bootstrap::start(&options, started_at)? else {
        return Ok(());
    };

    let request = main_loop::run(&mut desktop);
    exit::shutdown(desktop, request);
    Ok(())
}
