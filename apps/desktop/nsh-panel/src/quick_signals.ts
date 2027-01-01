/**
 * 手柄快捷面板的共享信号、提示条与 host.call 封装。
 *
 * 这里只放「状态与底层调用」，动作流程在 `quick_state.ts`（页签/导航/确认）与
 * `quick_launch.ts`（启动游戏状态机）；渲染层在 `quick_tabs.tsx` / `ui.tsx`。
 */
import { host, signal } from "nsh";
import type {
  AudioOutputDevice,
  DisplayInfo,
  DisplayOption,
  GameItem,
  MessageTone,
  ProcessItem,
  ServiceStatus,
  Tab,
  VolumeStatus,
  WindowItem,
} from "./types";

/** 宿主首屏参数只在模块加载时读一次：避免在组件渲染期间同步写 signal。 */
export const initialParams = host.params as {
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
export const messageTone = signal<MessageTone>("info");
export const busy = signal(false);
export const processFilter = signal<"user" | "all">("user");

/** 列表/动作数据的加载态：空列表 + 加载中显示占位，而不是误报“暂无/没有”。 */
export const gamesLoaded = signal(false);
export const windowsLoading = signal(false);
/** 面板打开时后台任务会主动推送一次进程列表，首帧即视为“正在读取”。 */
export const processesLoading = signal(true);
export const powerLoading = signal(false);

/** 最近一次输入设备，驱动底部按键图例实时切换（默认手柄）。 */
export type InputMode = "gamepad" | "keyboard" | "mouse";
export const inputMode = signal<InputMode>("gamepad");

/** 鼠标点击列表/页签时由渲染层调用，把手柄图例切成鼠标文案。 */
export function markMouse(): void {
  if (inputMode() !== "mouse") inputMode.update(() => "mouse");
}

export function showMessage(text: string, tone: MessageTone = "info"): void {
  message.set(text);
  messageTone.set(tone);
}

/** 后端 message 事件只有文本：按常见前缀推断语气，失败/超时一律用错误色。 */
export function toneFor(text: string): MessageTone {
  if (text.includes("失败") || text.includes("超时")) return "error";
  if (text.startsWith("已")) return "success";
  return "info";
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

/**
 * host.call：非 quiet 调用标记忙碌；失败时同步到桌面端日志与提示条。
 * quiet 用于页签切换时的静默刷新与启动状态机，避免背景请求让底部文案闪烁“处理中…”。
 */
export async function invoke(
  name: string,
  data?: unknown,
  timeoutMs = 9000,
  quiet = false,
  label = name,
): Promise<unknown> {
  if (!quiet) {
    pending += 1;
    busy.set(true);
  }
  try {
    return await withTimeout(host.call(name, data ?? null), timeoutMs, label);
  } catch (caught) {
    const raw = caught instanceof Error ? caught.message : String(caught);
    const text = `失败：${raw.replace(/^Error:\s*/, "")}`;
    showMessage(text, "error");
    void host.call("log_error", { source: name, error: text }).catch(() => {});
    return undefined;
  } finally {
    if (!quiet) {
      pending = Math.max(0, pending - 1);
      if (pending === 0) busy.set(false);
    }
  }
}
