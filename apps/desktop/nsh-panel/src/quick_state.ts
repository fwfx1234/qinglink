/**
 * 手柄快捷面板的动作流程：页签切换、导航节流、确认动作、数据刷新与 host 事件装配。
 * 共享信号在 `quick_signals.ts`，启动游戏状态机在 `quick_launch.ts`，渲染在 `quick_tabs.tsx`。
 */
import { computed, host } from "nsh";
import {
  CONFIRM_INTERVAL_MS,
  GROUP_LABEL,
  LIST_TTL_MS,
  NAV_INTERVAL_MS,
  TAB_SWITCH_INTERVAL_MS,
  TABS,
  type AudioOutputDevice,
  type DisplayInfo,
  type DisplayOptionsResponse,
  type GameItem,
  type ProcessGroup,
  type ProcessItem,
  type ServiceStatus,
  type Tab,
  type VolumeStatus,
  type WindowItem,
} from "./types";
import { createPacer } from "./input_pacer";
import {
  audioOutputs,
  cursor,
  displayOptions,
  displayPickerCursor,
  displayPickerOpen,
  displays,
  games,
  gamesLoaded,
  inputMode,
  invoke,
  powerLoading,
  processes,
  processesLoading,
  processFilter,
  serviceStatus,
  showMessage,
  tab,
  toneFor,
  volume,
  windows,
  windowsLoading,
} from "./quick_signals";
import { handleLaunchState, startLaunch } from "./quick_launch";

export const gameRows: (import("nsh").ViewRef | null)[] = [];
export const windowRows: (import("nsh").ViewRef | null)[] = [];
export const powerRows: (import("nsh").ViewRef | null)[] = [];

let lastWindowsAt = Date.now();
let lastProcessesAt = 0;
let lastPowerAt = 0;
let powerInFlight = false;
let lastConfirmAt = 0;

/** 「管理」页的一条动作：按分组渲染，光标在扁平列表上移动。 */
export interface PowerItem {
  group: string;
  title: string;
  detail: string;
  /** host 动作名；用动作分发代替硬编码下标，插入新项不会导致误触。 */
  action: string;
  danger?: boolean;
}

/** 进程页扁平化后的列表行：分组标题与进程条目共用同一个虚拟列表，光标只落在进程行上。 */
export interface ProcessListRow {
  key: string;
  header: boolean;
  label: string;
  count: number;
  process: ProcessItem | null;
  /** 进程行对应的光标序号；分组标题为 -1。 */
  cursorIndex: number;
}

/** 用户进程过滤：与移动端「用户 / 全部」筛选一致。 */
export const activeProcesses = computed<ProcessItem[]>(() => {
  const all = processes();
  return processFilter() === "user"
    ? all.filter((item) => item.group !== "system")
    : all;
});

/** 进程页展示模型：按分组切成「标题 + 条目」的扁平数组，O(n) 构建且随数据变化缓存。 */
export const processListModel = computed<ProcessListRow[]>(() => {
  const rows: ProcessListRow[] = [];
  let cursorIndex = 0;
  let lastGroup: ProcessGroup | null = null;
  let header: ProcessListRow | null = null;
  for (const process of activeProcesses()) {
    const group: ProcessGroup = process.group ?? "background";
    if (group !== lastGroup) {
      header = {
        key: `g:${group}`,
        header: true,
        label: GROUP_LABEL[group],
        count: 0,
        process: null,
        cursorIndex: -1,
      };
      rows.push(header);
      lastGroup = group;
    }
    if (header) header.count += 1;
    rows.push({
      key: `p:${process.pid}`,
      header: false,
      label: "",
      count: 0,
      process,
      cursorIndex,
    });
    cursorIndex += 1;
  }
  return rows;
});

/** 主显示器（找不到主屏时退回第一台）。 */
function primaryDisplay(): DisplayInfo | null {
  const list = displays();
  return list.find((item) => item.primary) ?? list[0] ?? null;
}

/** 把刷新率 mHz 显示成 Hz。 */
export function formatHz(millihz: number): string {
  const hz = millihz / 1000;
  return Number.isInteger(hz) ? `${hz}Hz` : `${hz.toFixed(1)}Hz`;
}

/** 管理页动作清单：睡眠、音量与输出通道、分辨率、服务修复。随数据与加载态缓存。 */
export const powerItems = computed<PowerItem[]>(() => {
  const current = volume();
  const loading = powerLoading();
  const volumeText = current
    ? `当前音量 ${current.percent}%${current.muted ? " · 已静音" : ""}`
    : loading ? "正在读取音量…" : "音量状态未知";
  const outputs = audioOutputs();
  const currentOutput = outputs.find((item) => item.is_default) ?? outputs[0];
  const outputText = outputs.length === 0
    ? (loading ? "正在读取输出通道…" : "未检测到输出通道")
    : `${currentOutput?.name ?? "未知设备"}${outputs.length > 1 ? ` · 共 ${outputs.length} 个通道` : ""}`;
  const display = primaryDisplay();
  const displayText = display
    ? `当前 ${display.current_mode.width}×${display.current_mode.height} @ ${formatHz(display.current_mode.refresh_millihz)} · 确认后进入选择`
    : loading ? "正在读取显示器…" : "未检测到显示器";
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
});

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

/** 进程页对当前选中项执行结束进程；供 X 键 / Delete / 鼠标点击复用。 */
export async function killCurrent(): Promise<void> {
  if (tab() !== "processes") return;
  const process = activeProcesses()[cursor()];
  if (!process) return;
  const result = await invoke("kill_process", { pid: process.pid }, 8000, false, "结束进程");
  // 成功也给一条明确回执：行消失只是列表刷新结果，不能替代“已执行”的反馈。
  if (result !== undefined) showMessage(`已结束进程：${process.name}`, "success");
  await invoke("list_processes", null, 12000, true, "刷新进程");
}

/**
 * 页签数据刷新策略（stale-while-revalidate）：
 * - 打开面板时后台已推送过一轮数据，切换页签先直接展示；TTL 内不重复枚举；
 * - 超过 TTL 才静默后台刷新，旧列表保留避免闪烁；失败不更新 TTL，下次切回重试；
 * - 同一时刻只允许一个刷新请求在途，快速来回切页签不会堆积进程枚举线程。
 */
function loadWindows(): void {
  if (windowsLoading()) return;
  if (Date.now() - lastWindowsAt < LIST_TTL_MS) return;
  windowsLoading.set(true);
  void invoke("list_windows", null, 8000, true, "读取窗口").then((result) => {
    windowsLoading.set(false);
    if (result !== undefined) lastWindowsAt = Date.now();
  });
}

function loadProcesses(): void {
  if (processesLoading()) return;
  if (Date.now() - lastProcessesAt < LIST_TTL_MS) return;
  processesLoading.set(true);
  void invoke("list_processes", null, 12000, true, "读取进程").then((result) => {
    processesLoading.set(false);
    if (result !== undefined) lastProcessesAt = Date.now();
  });
}

function loadPower(): void {
  if (powerInFlight) return;
  if (lastPowerAt !== 0 && Date.now() - lastPowerAt < LIST_TTL_MS) return;
  powerInFlight = true;
  powerLoading.set(true);
  const requests = [
    invoke("get_volume", null, 6000, true, "读取音量"),
    invoke("get_audio_outputs", null, 6000, true, "读取输出通道"),
    invoke("get_displays", null, 6000, true, "读取显示器"),
  ];
  void Promise.all(requests).then((results) => {
    powerInFlight = false;
    powerLoading.set(false);
    if (results.every((item) => item !== undefined)) lastPowerAt = Date.now();
  });
}

function ensureTabData(next: Tab): void {
  if (next === "windows") loadWindows();
  else if (next === "processes") loadProcesses();
  else if (next === "power") loadPower();
}

/** 切换到指定页签；进入窗口/进程/管理页时按 TTL 顺手刷新数据。 */
export function switchTab(next: Tab): void {
  const previous = tab();
  if (previous === next) return;
  if (displayPickerOpen()) closeDisplayPicker();
  tab.set(next);
  cursor.set(0);
  showMessage("", "info");
  ensureTabData(next);
}

/** 打开精简分辨率选择视图；候选由服务端按分辨率档位收敛，通常不超过 8 条。 */
export async function openDisplayPicker(): Promise<void> {
  const result = await invoke("get_display_options", null, 8000, false, "读取分辨率");
  if (!result) return;
  const response = result as DisplayOptionsResponse;
  const options = Array.isArray(response.options) ? response.options : [];
  if (options.length === 0) {
    showMessage("没有可用的分辨率候选", "info");
    return;
  }
  displayOptions.set(options);
  displayPickerCursor.set(Math.max(0, options.findIndex((item) => item.current)));
  displayPickerOpen.set(true);
  showMessage("", "info");
}

export function closeDisplayPicker(): void {
  displayPickerOpen.set(false);
}

/** 手柄 A / 键盘 Enter / 鼠标点击：对当前光标条目执行动作。 */
export async function confirmCurrent(): Promise<void> {
  if (displayPickerOpen()) {
    const option = displayOptions()[displayPickerCursor()];
    if (!option) return;
    const result = await invoke("apply_display_mode", { index: displayPickerCursor() }, 10000, false, "切换分辨率");
    if (result !== undefined) closeDisplayPicker();
    return;
  }
  const current = tab();
  if (current === "games") {
    const game = games()[cursor()];
    if (!game) return;
    if (game.running) await invoke("close", { exe_path: game.exe_path }, 10000, false, "结束游戏");
    else startLaunch(game);
    return;
  }
  if (current === "windows") {
    const window = windows()[cursor()];
    if (window) await invoke("switch_window", { hwnd: window.hwnd }, 6000, false, "切换窗口");
    return;
  }
  if (current === "processes") {
    // 结束进程已从 A/Enter 解耦到 X 键 / Delete，避免误触。确认键在本页不结束进程。
    showMessage("按 X / Delete 结束选中的进程", "info");
    return;
  }
  const item = powerItems()[cursor()];
  if (!item) return;
  switch (item.action) {
    case "sleep":
      await invoke("sleep", null, 6000, false, "睡眠");
      break;
    case "volume_down":
      await invoke("volume_down", null, 6000, false, "降低音量");
      break;
    case "volume_up":
      await invoke("volume_up", null, 6000, false, "提高音量");
      break;
    case "volume_mute":
      await invoke("volume_mute", null, 6000, false, "切换静音");
      break;
    case "cycle_audio_output":
      await invoke("cycle_audio_output", null, 6000, false, "切换输出通道");
      break;
    case "pick_display_mode":
      await openDisplayPicker();
      break;
    case "repair_service": {
      // 等待最长 5 分钟，先把“需要用户在 UAC 窗口确认”说清楚，别只显示通用处理中。
      showMessage("正在修复服务，请在管理员授权（UAC）窗口确认…", "info");
      const result = await invoke("repair_service", null, 320000, false, "修复服务");
      if (typeof result === "string") showMessage(result, "success");
      break;
    }
  }
}

/** 导航节流：领先触发 + 尾缘排队，连按页签/方向不会丢；提交键另走冷却防误触。 */
const tabPacer = createPacer<number>(TAB_SWITCH_INTERVAL_MS, (dx) => {
  const index = TABS.indexOf(tab());
  const next = TABS[(index + (dx > 0 ? 1 : -1) + TABS.length) % TABS.length];
  switchTab(next);
});

const navPacer = createPacer<number>(NAV_INTERVAL_MS, (dy) => {
  if (displayPickerOpen()) {
    const count = displayOptions().length;
    if (count > 0) {
      displayPickerCursor.set((displayPickerCursor() + (dy > 0 ? 1 : -1) + count) % count);
    }
    return;
  }
  const count = itemCount();
  if (count === 0) return;
  cursor.set((cursor() + (dy > 0 ? 1 : -1) + count) % count);
});

/** 三个列表推送：数据到达即清加载态并刷新 TTL，同时把越界光标夹回合法范围。 */
function registerListEvents(): void {
  host.on("games", (data) => {
    const list = data as GameItem[] | null;
    if (!Array.isArray(list)) return;
    games.set(list);
    gamesLoaded.set(true);
    clampCursor();
  });
  host.on("windows", (data) => {
    const list = data as WindowItem[] | null;
    if (!Array.isArray(list)) return;
    windows.set(list);
    windowsLoading.set(false);
    lastWindowsAt = Date.now();
    clampCursor();
  });
  host.on("processes", (data) => {
    const list = data as ProcessItem[] | null;
    if (!Array.isArray(list)) return;
    processes.set(list);
    processesLoading.set(false);
    lastProcessesAt = Date.now();
    clampCursor();
  });
}

/** 服务状态、音量 / 输出通道 / 显示器与分辨率候选等背景快照。 */
function registerStatusEvents(): void {
  host.on("service_status", (data) => {
    const status = data as ServiceStatus | null;
    if (status) serviceStatus.set(status);
  });
  host.on("volume_status", (data) => {
    const status = data as VolumeStatus | null;
    if (status) volume.set(status);
  });
  host.on("audio_outputs", (data) => {
    const response = data as { devices?: unknown } | null;
    if (response && Array.isArray(response.devices)) {
      audioOutputs.set(response.devices as AudioOutputDevice[]);
    }
  });
  host.on("displays", (data) => {
    const list = data as DisplayInfo[] | null;
    if (Array.isArray(list)) displays.set(list);
  });
  host.on("display_options", (data) => {
    const response = data as DisplayOptionsResponse | null;
    if (response && Array.isArray(response.options)) {
      displayOptions.set(response.options);
      const count = response.options.length;
      if (count > 0 && displayPickerCursor() >= count) displayPickerCursor.set(0);
    }
  });
}

/** 提示条、启动终态、输入设备图例与导航/确认/返回等语义事件。 */
function registerActionEvents(): void {
  host.on("message", (data) => {
    if (typeof data === "string") showMessage(data, toneFor(data));
  });
  host.on("launch_state", handleLaunchState);
  host.on("input_mode", (data) => {
    if (data === "gamepad" || data === "keyboard" || data === "mouse") {
      inputMode.set(data);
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
        void invoke("close_window", { hwnd: window.hwnd }, 6000, false, "关闭窗口")
          .then(() => invoke("list_windows", null, 8000, true, "刷新窗口"));
        return;
      }
    }
    void invoke("close_panel", null, 1500, false, "关闭面板");
  });
  host.on("toggle_filter", () => {
    if (tab() !== "processes") return;
    const next = processFilter() === "user" ? "all" : "user";
    processFilter.set(next);
    cursor.set(0);
    showMessage(next === "user" ? "仅显示用户进程" : "显示全部进程", "info");
  });
  host.on("nav", (data) => {
    const nav = data as { dx?: number; dy?: number } | null;
    if (!nav) return;
    if (nav.dx) tabPacer.push(nav.dx > 0 ? 1 : -1);
    if (nav.dy) navPacer.push(nav.dy > 0 ? 1 : -1);
  });
  host.on("confirm", () => {
    // 提交动作是“做一次”的离散命令：窗口内的重复触发直接忽略（防误触双击），不补发。
    const now = Date.now();
    if (now - lastConfirmAt < CONFIRM_INTERVAL_MS) return;
    lastConfirmAt = now;
    void confirmCurrent();
  });
}

/** host 事件只注册一次；由 QuickPanel 首次渲染时调用，管理窗口不会注册这些事件。 */
let initialized = false;
export function initQuick(): void {
  if (initialized) return;
  initialized = true;
  registerListEvents();
  registerStatusEvents();
  registerActionEvents();
  // 首次拉取放到渲染结束后的定时任务：渲染期间同步写 busy/message 会被判为
  // “signal written in an effect”，导致响应式更新链中断、界面停在“处理中…”。
  setTimeout(() => {
    void invoke("service_status", null, 8000, true, "读取服务状态");
    loadPower();
  }, 0);
}
