/** 手柄快捷面板的状态与 host 事件；渲染层在 quick.tsx。 */
import { host, signal } from "nsh";
import {
  C,
  CONFIRM_INTERVAL_MS,
  GROUP_LABEL,
  NAV_INTERVAL_MS,
  TAB_SWITCH_INTERVAL_MS,
  TABS,
  type AudioOutputDevice,
  type AudioOutputsResponse,
  type DisplayInfo,
  type DisplayOptionsResponse,
  type DisplayOption,
  type GameItem,
  type ProcessGroup,
  type ProcessItem,
  type ServiceStatus,
  type Tab,
  type VolumeStatus,
  type WindowItem,
} from "./types";

/** 宿主首屏参数只在模块加载时读一次：避免在组件渲染期间同步写 signal。 */
const initialParams = host.params as {
  games?: GameItem[];
  windows?: WindowItem[];
  processes?: ProcessItem[];
} | undefined;

export const games = signal<GameItem[]>(Array.isArray(initialParams?.games) ? initialParams.games : []);
export const windows = signal<WindowItem[]>(Array.isArray(initialParams?.windows) ? initialParams.windows : []);
export const processes = signal<ProcessItem[]>(Array.isArray(initialParams?.processes) ? initialParams.processes : []);
export const serviceStatus = signal<ServiceStatus | null>(null);
export const volume = signal<VolumeStatus | null>(null);
export const audioOutputs = signal<AudioOutputDevice[]>([]);
export const displays = signal<DisplayInfo[]>([]);
/** 手柄专用的精简分辨率候选；只在打开选择视图时拉取。 */
export const displayOptions = signal<DisplayOption[]>([]);
export const displayPickerOpen = signal(false);
export const displayPickerCursor = signal(0);
export const tab = signal<Tab>("games");
export const cursor = signal(0);
export const message = signal("");
export const busy = signal(false);
export const processFilter = signal<"user" | "all">("user");

/** 最近一次输入设备，驱动底部按键图例实时切换（默认手柄）。 */
export type InputMode = "gamepad" | "keyboard" | "mouse";
export const inputMode = signal<InputMode>("gamepad");

/** 鼠标点击列表/页签时由渲染层调用，把手柄图例切成鼠标文案。 */
export function markMouse(): void {
  if (inputMode() !== "mouse") inputMode.update(() => "mouse");
}

/** 进程页对当前选中项执行结束进程；供 X 键 / Delete / 鼠标点击复用。 */
export async function killCurrent(): Promise<void> {
  if (tab() !== "processes") return;
  const process = activeProcesses()[cursor()];
  if (!process) return;
  await invoke("kill_process", { pid: process.pid });
  await invoke("list_processes");
}

export const gameRows: (import("nsh").ViewRef | null)[] = [];
export const windowRows: (import("nsh").ViewRef | null)[] = [];
export const processRows: (import("nsh").ViewRef | null)[] = [];
export const powerRows: (import("nsh").ViewRef | null)[] = [];

let lastNavAt = 0;
let lastTabSwitchAt = 0;
let lastConfirmAt = 0;

/** 手柄 A/B/Y 之外只保留连接状态颜色，避免渲染层再读 host。 */
export const statusColor = C;

/** 「管理」页的一条动作：按分组渲染，光标在扁平列表上移动。 */
export interface PowerItem {
  group: string;
  title: string;
  detail: string;
  /** host 动作名；用动作分发代替硬编码下标，插入新项不会导致误触。 */
  action: string;
  danger?: boolean;
}

/** 用户进程过滤：与移动端「用户 / 全部」筛选一致。 */
export function activeProcesses(): ProcessItem[] {
  return processFilter() === "user"
    ? processes().filter((item) => item.group !== "system")
    : processes();
}

/** 主显示器（找不到主屏时退回第一台）。 */
export function primaryDisplay(): DisplayInfo | null {
  const list = displays();
  return list.find((item) => item.primary) ?? list[0] ?? null;
}

/** 把刷新率 mHz 显示成 Hz。 */
export function formatHz(millihz: number): string {
  const hz = millihz / 1000;
  return Number.isInteger(hz) ? `${hz}Hz` : `${hz.toFixed(1)}Hz`;
}

/** 管理页动作清单：睡眠、音量与输出通道、分辨率、服务修复。 */
export function powerItems(): PowerItem[] {
  const current = volume();
  const volumeText = current
    ? `当前音量 ${current.percent}%${current.muted ? " · 已静音" : ""}`
    : "音量状态未知";
  const outputs = audioOutputs();
  const currentOutput = outputs.find((item) => item.is_default) ?? outputs[0];
  const outputText = outputs.length === 0
    ? "未检测到输出通道"
    : `${currentOutput?.name ?? "未知设备"}${outputs.length > 1 ? ` · 共 ${outputs.length} 个通道` : ""}`;
  const display = primaryDisplay();
  const displayText = display
    ? `当前 ${display.current_mode.width}×${display.current_mode.height} @ ${formatHz(display.current_mode.refresh_millihz)} · 确认后进入选择`
    : "未检测到显示器";
  const status = serviceStatus();
  const serviceText = status ? (status.available ? "安全输入服务可用" : status.detail) : "正在读取服务状态…";
  return [
    { group: "电源", title: "让电脑睡眠", detail: "确认后系统会立即挂起", action: "sleep", danger: true },
    { group: "音量与输出", title: "音量减小", detail: volumeText, action: "volume_down" },
    { group: "音量与输出", title: "音量增大", detail: volumeText, action: "volume_up" },
    { group: "音量与输出", title: "静音 / 取消静音", detail: current?.muted ? "当前已静音，确认恢复" : volumeText, action: "volume_mute" },
    { group: "音量与输出", title: "切换输出通道", detail: outputText, action: "cycle_audio_output" },
    { group: "显示", title: "选择分辨率与刷新率", detail: displayText, action: "pick_display_mode" },
    { group: "服务", title: "修复服务 / 重新授权", detail: serviceText, action: "repair_service" },
  ];
}

/** 当前页签的条目数量。 */
export function itemCount(): number {
  if (tab() === "games") return games().length;
  if (tab() === "windows") return windows().length;
  if (tab() === "processes") return activeProcesses().length;
  return powerItems().length;
}

export function clampCursor(): void {
  const count = itemCount();
  const current = cursor();
  const next = count === 0 ? 0 : Math.min(current, count - 1);
  if (next !== current) cursor.set(next);
}

/** 进程分组后的连续块，供渲染层插入分组标题。 */
export function processGroups(): { key: ProcessGroup; label: string; items: ProcessItem[] }[] {
  const blocks: { key: ProcessGroup; label: string; items: ProcessItem[] }[] = [];
  for (const item of activeProcesses()) {
    const key = item.group ?? "background";
    if (blocks.length === 0 || blocks[blocks.length - 1].key !== key) {
      blocks.push({ key, label: GROUP_LABEL[key], items: [item] });
    } else {
      blocks[blocks.length - 1].items.push(item);
    }
  }
  return blocks;
}

/** 后台 host.call 的通用超时：后端异常未应答时也要解除“处理中”并给出提示。 */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label}超时（${Math.round(ms / 1000)} 秒未响应）`));
    }, ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (reason) => { clearTimeout(timer); reject(reason); },
    );
  });
}

let pending = 0;

/** host.call：标记忙碌；失败时同步到桌面端日志。不主动清空上一条提示。 */
export async function invoke(name: string, data?: unknown, timeoutMs = 9000): Promise<unknown> {
  pending += 1;
  busy.update(() => true);
  try {
    return await withTimeout(host.call(name, data ?? null), timeoutMs, name);
  } catch (caught) {
    const raw = caught instanceof Error ? caught.message : String(caught);
    const text = `失败：${raw.replace(/^Error:\s*/, "")}`;
    message.update(() => text);
    void host.call("log_error", { source: name, error: text }).catch(() => {});
    return undefined;
  } finally {
    pending = Math.max(0, pending - 1);
    if (pending === 0) busy.update(() => false);
  }
}

/** 切换到指定页签；进入窗口/进程/管理页时顺手拉最新数据。 */
export function switchTab(next: Tab): void {
  const previous = tab();
  if (previous === next) return;
  if (displayPickerOpen()) closeDisplayPicker();
  tab.update(() => next);
  cursor.set(0);
  message.update(() => "");
  if (next === "windows") void invoke("list_windows");
  if (next === "processes") void invoke("list_processes");
  if (next === "power") {
    void invoke("get_volume");
    void invoke("get_audio_outputs");
    void invoke("get_displays");
  }
}

/** 打开精简分辨率选择视图；候选由服务端按分辨率档位收敛，通常不超过 8 条。 */
export async function openDisplayPicker(): Promise<void> {
  const result = await invoke("get_display_options");
  if (!result) return;
  const response = result as DisplayOptionsResponse;
  const options = Array.isArray(response.options) ? response.options : [];
  if (options.length === 0) {
    message.update(() => "没有可用的分辨率候选");
    return;
  }
  displayOptions.update(() => options);
  displayPickerCursor.set(Math.max(0, options.findIndex((item) => item.current)));
  displayPickerOpen.set(true);
  message.update(() => "");
}

export function closeDisplayPicker(): void {
  displayPickerOpen.set(false);
}

/** 手柄 A / 键盘 Enter / 鼠标点击：对当前光标条目执行动作。 */
export async function confirmCurrent(): Promise<void> {
  if (displayPickerOpen()) {
    const option = displayOptions()[displayPickerCursor()];
    if (!option) return;
    const result = await invoke("apply_display_mode", { index: displayPickerCursor() });
    if (result !== undefined) closeDisplayPicker();
    return;
  }
  const current = tab();
  if (current === "games") {
    const game = games()[cursor()];
    if (!game) return;
    if (game.running) await invoke("close", { exe_path: game.exe_path });
    else await invoke("launch", { id: game.id });
    return;
  }
  if (current === "windows") {
    const window = windows()[cursor()];
    if (window) await invoke("switch_window", { hwnd: window.hwnd });
    return;
  }
  if (current === "processes") {
    // 结束进程已从 A/Enter 解耦到 X 键 / Delete，避免误触。确认键在本页不结束进程。
    message.update(() => "按 X / Delete 结束选中的进程");
    return;
  }
  const item = powerItems()[cursor()];
  if (!item) return;
  switch (item.action) {
    case "sleep":
      await invoke("sleep");
      break;
    case "volume_down":
      await invoke("volume_down");
      break;
    case "volume_up":
      await invoke("volume_up");
      break;
    case "volume_mute":
      await invoke("volume_mute");
      break;
    case "cycle_audio_output":
      await invoke("cycle_audio_output");
      break;
    case "pick_display_mode":
      await openDisplayPicker();
      break;
    case "repair_service": {
      const result = await invoke("repair_service", null, 320000);
      if (typeof result === "string") message.update(() => result);
      break;
    }
  }
}

/** host 事件只注册一次；由 QuickPanel 首次渲染时调用，管理窗口不会注册这些事件。 */
let initialized = false;
export function initQuick(): void {
  if (initialized) return;
  initialized = true;

  host.on("games", (data) => {
    const list = data as GameItem[] | null;
    if (Array.isArray(list)) {
      games.update(() => list);
      clampCursor();
    }
  });
  host.on("windows", (data) => {
    const list = data as WindowItem[] | null;
    if (Array.isArray(list)) {
      windows.update(() => list);
      clampCursor();
    }
  });
  host.on("processes", (data) => {
    const list = data as ProcessItem[] | null;
    if (Array.isArray(list)) {
      processes.update(() => list);
      clampCursor();
    }
  });
  host.on("service_status", (data) => {
    const status = data as ServiceStatus | null;
    if (status) serviceStatus.update(() => status);
  });
  host.on("volume_status", (data) => {
    const status = data as VolumeStatus | null;
    if (status) volume.update(() => status);
  });
  host.on("audio_outputs", (data) => {
    const response = data as AudioOutputsResponse | null;
    if (response && Array.isArray(response.devices)) {
      audioOutputs.update(() => response.devices);
    }
  });
  host.on("displays", (data) => {
    const list = data as DisplayInfo[] | null;
    if (Array.isArray(list)) displays.update(() => list);
  });
  host.on("display_options", (data) => {
    const response = data as DisplayOptionsResponse | null;
    if (response && Array.isArray(response.options)) {
      displayOptions.update(() => response.options);
      const count = response.options.length;
      if (count > 0 && displayPickerCursor() >= count) displayPickerCursor.set(0);
    }
  });
  host.on("message", (data) => {
    if (typeof data === "string") message.update(() => data);
  });

  host.on("input_mode", (data) => {
    if (data === "gamepad" || data === "keyboard" || data === "mouse") {
      inputMode.update(() => data);
    }
  });

  host.on("request_kill", () => {
    void killCurrent();
  });

  host.on("back", () => {
    if (displayPickerOpen()) {
      closeDisplayPicker();
      return;
    }
    if (tab() === "windows") {
      const window = windows()[cursor()];
      if (window) {
        void invoke("close_window", { hwnd: window.hwnd }).then(() => invoke("list_windows"));
        return;
      }
    }
    void invoke("close_panel");
  });

  host.on("toggle_filter", () => {
    if (tab() !== "processes") return;
    const next = processFilter() === "user" ? "all" : "user";
    processFilter.update(() => next);
    cursor.set(0);
    message.update(() => next === "user" ? "仅显示用户进程" : "显示全部进程");
  });

  host.on("nav", (data) => {
    const nav = data as { dx: number; dy: number } | null;
    if (!nav) return;
    if (displayPickerOpen()) {
      if (nav.dy === 0) return;
      const now = Date.now();
      if (now - lastNavAt < NAV_INTERVAL_MS) return;
      lastNavAt = now;
      const count = displayOptions().length;
      if (count > 0) {
        displayPickerCursor.set((displayPickerCursor() + (nav.dy > 0 ? 1 : -1) + count) % count);
      }
      return;
    }
    const now = Date.now();
    if (nav.dx !== 0) {
      if (now - lastTabSwitchAt < TAB_SWITCH_INTERVAL_MS) return;
      lastTabSwitchAt = now;
      const index = TABS.indexOf(tab());
      const next = TABS[(index + (nav.dx > 0 ? 1 : -1) + TABS.length) % TABS.length];
      switchTab(next);
      return;
    }
    if (nav.dy !== 0) {
      if (now - lastNavAt < NAV_INTERVAL_MS) return;
      lastNavAt = now;
      const count = itemCount();
      if (count === 0) return;
      cursor.set((cursor() + (nav.dy > 0 ? 1 : -1) + count) % count);
    }
  });

  host.on("confirm", () => {
    const now = Date.now();
    if (now - lastConfirmAt < CONFIRM_INTERVAL_MS) return;
    lastConfirmAt = now;
    void confirmCurrent();
  });

  // 首次拉取放到渲染结束后的定时任务：渲染期间同步写 busy/message 会被判为
  // “signal written in an effect”，导致响应式更新链中断、界面停在“处理中…”。
  setTimeout(() => {
    void invoke("service_status");
    void invoke("get_volume");
    void invoke("get_audio_outputs");
    void invoke("get_displays");
  }, 0);
}
