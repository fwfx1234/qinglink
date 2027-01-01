/**
 * 启动游戏状态机的共享实现（快捷面板与管理窗口共用同一套反馈规则）。
 *
 * 两段式（Steam 游戏多一段确认）：
 * 1. 提交：`call("launch")` 立即受理；Rust 对服务 `LaunchApp` 最多等 15 秒（只覆盖
 *    「转交启动」，正常毫秒级），超时回 `timeout` 并刷新运行状态；
 * 2. Steam 确认：`handoff` 表示请求已交给 Steam，游戏进程可能还在冷启动 Steam、云同步、
 *    着色器编译或反作弊加载；Rust 轮询进程表最多 90 秒，检测到游戏进程回 `launched`，
 *    到点仍未出现回 `unconfirmed`（不是失败，游戏可能稍后才起来）。
 * 看门狗比 Rust 对应阶段各多留余量，只兜底宿主线程异常 / 事件丢失；正常路径总是由 Rust
 * 先给出明确原因。同一时刻只允许一个启动任务（前端信号 + Rust 单飞双重保护）。
 *
 * 调用方只提供三件事：host.call 转发、提示展示、成功后的收尾（快捷面板延时关面板）。
 */
import { signal } from "nsh";
import {
  CLOSE_AFTER_LAUNCH_MS,
  LAUNCH_ACK_TIMEOUT_MS,
  LAUNCH_TIMEOUT_MS,
  STEAM_CONFIRM_TIMEOUT_MS,
  STEAM_CONFIRM_WATCHDOG_MS,
  type LaunchPhase,
  type MessageTone,
} from "./types";

export interface LaunchingGame {
  id: string;
  name: string;
  startedAt: number;
  phase: LaunchPhase;
}

/** 启动目标：id / 名称 / exe_path；游戏列表条目与选中的条目都可直接传入。 */
export interface LaunchTarget {
  id: string;
  name: string;
  exe_path?: string;
}

export interface LaunchFlowOptions {
  /** 转发 host.call；失败时由调用方自己的 invoke 展示错误并返回 undefined。 */
  call: (name: string, data: unknown, timeoutMs: number, label: string) => Promise<unknown>;
  /** 展示启动结果提示（成功 / 超时 / 失败）；空串表示清空提示。 */
  notify: (text: string, tone: MessageTone) => void;
  /** 超时 / 未确认后刷新游戏列表，同步运行状态。 */
  refresh?: () => void;
  /** 成功后延时关闭窗口；不传则停在成功提示。 */
  closePanel?: () => void;
  /** 成功提示文案；默认「已启动「名称」」。 */
  launchedMessage?: (name: string) => string;
}

export function createLaunchFlow(options: LaunchFlowOptions) {
  /** 当前启动任务；非空即显示进度。 */
  const launching = signal<LaunchingGame | null>(null);
  /** 成功后的短暂停留态：行内显示“已启动”，关闭窗口前保持与成功提示一致。 */
  const launchedId = signal<string | null>(null);
  /** 进度刷新节拍（毫秒时间戳），只在启动期间每 250ms 推进一次。 */
  const tick = signal(0);

  let ticker: number | null = null;
  let watchdog: number | null = null;
  let closeTimer: number | null = null;

  function stopTicker(): void {
    if (ticker !== null) clearTimeout(ticker);
    ticker = null;
  }

  function stopWatchdog(): void {
    if (watchdog !== null) clearTimeout(watchdog);
    watchdog = null;
  }

  function startTicker(): void {
    stopTicker();
    tick.set(Date.now());
    const step = () => {
      if (launching() === null) {
        ticker = null;
        return;
      }
      tick.set(Date.now());
      ticker = setTimeout(step, 250);
    };
    ticker = setTimeout(step, 250);
  }

  /** 收尾当前启动态；不改提示，由调用方决定显示什么结果。 */
  function finish(): void {
    stopTicker();
    stopWatchdog();
    launching.set(null);
  }

  /** 看门狗：到点仍无状态事件才触发，提示宿主未回报并刷新游戏列表。 */
  function armWatchdog(id: string, delayMs: number, text: string): void {
    stopWatchdog();
    watchdog = setTimeout(() => {
      watchdog = null;
      const current = launching();
      if (!current || current.id !== id) return;
      finish();
      options.notify(text, "error");
      options.refresh?.();
    }, delayMs);
  }

  function start(game: LaunchTarget): void {
    const active = launching();
    if (active) {
      options.notify(
        active.id === game.id
          ? `正在启动「${active.name}」，请稍候…`
          : `请等待「${active.name}」启动完成`,
        "info",
      );
      return;
    }
    if (closeTimer !== null) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
    launchedId.set(null);
    launching.set({ id: game.id, name: game.name, startedAt: Date.now(), phase: "dispatch" });
    startTicker();
    options.notify("", "info");
    armWatchdog(
      game.id,
      LAUNCH_TIMEOUT_MS,
      `启动超时（${LAUNCH_TIMEOUT_MS / 1000} 秒未响应），游戏可能仍在后台启动`,
    );

    // exe_path 供 Rust 在 Steam 场景判断游戏进程是否真的出现。
    void options
      .call(
        "launch",
        { id: game.id, exe_path: game.exe_path ?? "" },
        LAUNCH_ACK_TIMEOUT_MS,
        "启动请求",
      )
      .then((result) => {
        if (result !== undefined) return;
        // 受理失败：调用方的 invoke 已写入具体错误；这里只收尾启动态，避免继续转圈。
        if (launching()?.id === game.id) finish();
      });
  }

  /** Rust 推送的启动状态：只处理当前任务的迟到事件，避免旧事件误清新任务。 */
  function handleState(data: unknown): void {
    if (!data || typeof data !== "object") return;
    const event = data as { id?: unknown; state?: unknown; message?: unknown };
    const id = typeof event.id === "string" ? event.id : "";
    const active = launching();
    if (!active || active.id !== id) return;

    const name = active.name;
    const detail =
      typeof event.message === "string" && event.message.length > 0 ? event.message : "";

    if (event.state === "handoff") {
      // 请求已交给 Steam：切到“等待游戏进程”阶段，看门狗按更长的确认窗口重设。
      launching.set({ ...active, phase: "steam" });
      armWatchdog(
        id,
        STEAM_CONFIRM_WATCHDOG_MS,
        `启动确认超时（${STEAM_CONFIRM_WATCHDOG_MS / 1000} 秒未响应），请在 Steam 中确认游戏状态`,
      );
      return;
    }

    finish();

    if (event.state === "launched") {
      launchedId.set(id);
      options.notify(options.launchedMessage?.(name) ?? `已启动「${name}」`, "success");
      if (options.closePanel) {
        closeTimer = setTimeout(() => {
          closeTimer = null;
          launchedId.set(null);
          options.closePanel?.();
        }, CLOSE_AFTER_LAUNCH_MS);
      }
      return;
    }
    if (event.state === "timeout" || event.state === "unconfirmed") {
      const fallback = event.state === "unconfirmed"
        ? `已交给 Steam 启动，${STEAM_CONFIRM_TIMEOUT_MS / 1000} 秒内未检测到游戏进程`
        : `启动超时（${LAUNCH_TIMEOUT_MS / 1000} 秒未响应），游戏可能仍在后台启动`;
      options.notify(detail || fallback, "error");
      options.refresh?.();
      return;
    }
    options.notify(detail || `启动「${name}」失败`, "error");
  }

  return { launching, launchedId, tick, start, handleState };
}
