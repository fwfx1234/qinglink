/** 完整管理窗口的状态与 host 调用；渲染层在 admin.tsx / admin_*.tsx。 */
import { host, signal } from "nsh";
import { createLaunchFlow } from "./launch_flow";
import { LAUNCH_TIMEOUT_MS, STEAM_CONFIRM_TIMEOUT_MS } from "./types";

export type AdminSection = "overview" | "apps" | "devices" | "logs" | "update" | "settings" | "diagnostics";

export const SECTIONS: AdminSection[] = [
  "overview",
  "apps",
  "devices",
  "logs",
  "update",
  "settings",
  "diagnostics",
];
export const SECTION_LABEL: Record<AdminSection, string> = {
  overview: "概览",
  apps: "应用与游戏",
  devices: "设备与配对",
  logs: "日志",
  update: "程序更新",
  settings: "设置",
  diagnostics: "诊断",
};
export const SECTION_SUBTITLE: Record<AdminSection, string> = {
  overview: "服务运行状态、目录统计与快捷维护",
  apps: "管理本机游戏与应用：图标、名称、隐藏与增删",
  devices: "已配对设备与等待确认的配对请求",
  logs: "查询本机内存日志并清理",
  update: "从 GitHub 检查新版本、后台下载并手动安装",
  settings: "开机自启、手柄窗口、保持唤醒、定时休眠与唤醒、调试日志",
  diagnostics: "链路、服务安装与目录健康检查",
};

export const section = signal<AdminSection>("overview");
export const snapshot = signal<any>(null);
/** 程序更新状态快照：由 update_status 定时拉取，驱动更新页的进度与按钮。 */
export const update = signal<any>(null);
export const apps = signal<any>(null);
export const devices = signal<any>(null);
export const logs = signal<any>(null);
export const message = signal("");
/** 最近一次读取失败的原因；成功后清空，供各页空态展示。 */
export const error = signal("");
export const busy = signal(false);
export const search = signal("");
export const draft = signal("");
export const selectedId = signal("");
export const appKind = signal<"game" | "app">("game");
export const addPath = signal("");
export const addName = signal("");
export const appIcons = signal<Record<string, string>>({});
export const iconCandidates = signal<{ path: string; kind: string; size_bytes: number }[]>([]);
export const selectedDeviceId = signal("");

/** 定时电源计划草稿；保存时整份提交，与手机端共享服务进程里的同一份计划。 */
export interface PowerScheduleDraft {
  sleepEnabled: boolean;
  sleepMode: "countdown" | "daily";
  sleepMinutes: string;
  sleepAt: string;
  sleepHibernate: boolean;
  wakeEnabled: boolean;
  wakeAt: string;
}
export const powerScheduleDraft = signal<PowerScheduleDraft>({
  sleepEnabled: false,
  sleepMode: "countdown",
  sleepMinutes: "30",
  sleepAt: "23:30",
  sleepHibernate: false,
  wakeEnabled: false,
  wakeAt: "07:00",
});

export function patchPowerScheduleDraft(patch: Partial<PowerScheduleDraft>): void {
  powerScheduleDraft.update((previous) => ({ ...previous, ...patch }));
}

/** 用服务快照里的权威计划回填草稿；没有计划时保留本地默认值。 */
export function syncPowerScheduleDraft(status: any): void {
  const schedule = status?.schedule;
  if (!schedule) return;
  const sleep = schedule.sleep ?? {};
  const wake = schedule.wake ?? {};
  powerScheduleDraft.update(() => ({
    sleepEnabled: Boolean(sleep.enabled),
    sleepMode: sleep.mode === "daily" ? "daily" : "countdown",
    sleepMinutes: String(sleep.countdown_minutes ?? 30),
    sleepAt: sleep.daily_at ?? "23:30",
    sleepHibernate: Boolean(sleep.hibernate),
    wakeEnabled: Boolean(wake.enabled),
    wakeAt: wake.daily_at ?? "07:00",
  }));
}

/** 提交完整定时计划，由 service 统一校验、持久化并调度。 */
export async function savePowerSchedule(): Promise<void> {
  const draft = powerScheduleDraft();
  await action("set_power_schedule", {
    schedule: {
      sleep: {
        enabled: draft.sleepEnabled,
        mode: draft.sleepMode,
        countdown_minutes: Number(draft.sleepMinutes) || 0,
        daily_at: draft.sleepAt.trim() || null,
        hibernate: draft.sleepHibernate,
      },
      wake: {
        enabled: draft.wakeEnabled,
        daily_at: draft.wakeAt.trim() || null,
      },
    },
  });
}

let initialized = false;
let pending = 0;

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

export function initAdmin(): void {
  if (initialized) return;
  initialized = true;
  // 启动状态事件与快捷面板共用同一套语义：管理窗口启动游戏也要有进度与确认结果。
  host.on("launch_state", handleAdminLaunchState);
  // 首次加载推迟到渲染结束后的定时任务里：在渲染/effect 内同步写 signal 会被 nsh 判为
  // "signal written in an effect" 并中断响应式更新链（页面会一直停在初始空态）。
  setTimeout(() => { void reload(); }, 0);
}

/** 统一取出分页对象的 items（兼容数组与 `{ items }` 两种应答）。 */
export function listItems(value: any): any[] {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.items)) return value.items;
  return [];
}

/** host.call：不主动清空提示；错误统一显示并写入桌面端日志。 */
export async function invoke(name: string, data?: unknown, timeoutMs = 9000): Promise<unknown> {
  pending += 1;
  busy.update(() => true);
  try {
    const value = await withTimeout(host.call(name, data ?? null), timeoutMs, name);
    error.update(() => "");
    return value;
  } catch (caught) {
    const raw = caught instanceof Error ? caught.message : String(caught);
    const text = `失败：${raw.replace(/^Error:\s*/, "")}`;
    error.update(() => text);
    message.update(() => text);
    void host.call("log_error", { source: name, error: text }).catch(() => {});
    return undefined;
  } finally {
    pending = Math.max(0, pending - 1);
    if (pending === 0) busy.update(() => false);
  }
}

/**
 * 后台静默调用：不切换「处理中」徽标、不写失败横幅与提示，只记日志。
 * 用于轮询与图标补齐，避免高频调用让整窗重渲染、横幅闪烁。
 */
export async function invokeQuiet(name: string, data?: unknown, timeoutMs = 9000): Promise<unknown> {
  try {
    return await withTimeout(host.call(name, data ?? null), timeoutMs, name);
  } catch (caught) {
    const raw = caught instanceof Error ? caught.message : String(caught);
    void host.call("log_error", { source: name, error: raw }).catch(() => {});
    return undefined;
  }
}

/** 可能等待管理员授权的操作给足时间（UAC 确认 + 服务重装）。 */
const LONG_ACTION_MS = 320000;

/** 已取回图标的 `id → icon_updated_at` 版本；版本未变时刷新列表不再重拉图标。 */
const iconVersions = new Map<string, number | null>();

/** 只挑出尚未取过图标、或图标版本已变化的条目。 */
function pendingIconItems(items: any[]): { id: string; has_icon: boolean; icon_updated_at: number | null }[] {
  const pendingItems: { id: string; has_icon: boolean; icon_updated_at: number | null }[] = [];
  for (const item of items) {
    if (!item?.has_icon || !item.id) continue;
    const version = item.icon_updated_at ?? null;
    if (iconVersions.has(item.id) && iconVersions.get(item.id) === version) continue;
    pendingItems.push({ id: item.id, has_icon: true, icon_updated_at: version });
  }
  return pendingItems;
}

/** 每次 reload 递增；切分区或再次刷新后，旧请求的结果不再写回信号。 */
let reloadSeq = 0;

/** 图标分批写回：每批最多 20 个、批间隔 60ms，避免一次写回让列表同一帧挂载全部图片。 */
const ICON_BATCH_SIZE = 20;
const ICON_BATCH_GAP_MS = 60;

/** 逐批写回图标信号并登记版本；令牌过期（切页/再次刷新）立即停止。 */
async function applyIconBatches(
  token: number,
  items: { id: string; has_icon: boolean; icon_updated_at: number | null }[],
  icons: Record<string, string>,
): Promise<void> {
  for (let start = 0; start < items.length; start += ICON_BATCH_SIZE) {
    if (token !== reloadSeq) return;
    const chunk: Record<string, string> = {};
    for (const item of items.slice(start, start + ICON_BATCH_SIZE)) {
      if (icons[item.id]) {
        chunk[item.id] = icons[item.id];
        iconVersions.set(item.id, item.icon_updated_at);
      }
    }
    if (Object.keys(chunk).length === 0) continue;
    appIcons.update((previous) => ({ ...previous, ...chunk }));
    await new Promise((resolve) => setTimeout(resolve, ICON_BATCH_GAP_MS));
  }
}

export async function reload(): Promise<void> {
  const token = ++reloadSeq;
  const current = section();
  if (current === "overview" || current === "settings" || current === "diagnostics") {
    const value = await invoke("admin_snapshot");
    if (value && token === reloadSeq) {
      snapshot.update(() => value);
      syncPowerScheduleDraft((value as any)?.remote?.power_schedule);
    }
    return;
  }
  if (current === "apps") {
    const kind = appKind();
    const value = await invoke("admin_apps", { kind, query: search() });
    if (!value || token !== reloadSeq) return;
    apps.update(() => value);
    const iconItems = pendingIconItems(listItems(value));
    if (iconItems.length === 0) return;
    const response = await invokeQuiet("admin_app_icons", { items: iconItems }, 15000);
    if (!response || token !== reloadSeq) return;
    const icons = (response as any)?.icons;
    if (icons && typeof icons === "object") {
      await applyIconBatches(token, iconItems, icons as Record<string, string>);
    }
    return;
  }
  if (current === "devices") {
    const value = await invoke("admin_devices", { offset: 0, limit: 100 });
    if (value && token === reloadSeq) devices.update(() => value);
    return;
  }
  if (current === "update") {
    await loadUpdate(false);
    scheduleUpdatePoll();
    return;
  }
  const value = await invoke("admin_logs", { offset: 0, limit: 150, search: search() });
  if (value && token === reloadSeq) logs.update(() => value);
}

/** 两次更新状态在界面关心的字段上是否一致（忽略每秒变化的 last_check_secs）。 */
function sameUpdateView(previous: any, next: any): boolean {
  return previous.phase === next.phase &&
    previous.busy === next.busy &&
    previous.progress === next.progress &&
    previous.downloaded_bytes === next.downloaded_bytes &&
    previous.total_bytes === next.total_bytes &&
    previous.current_version === next.current_version &&
    previous.latest_version === next.latest_version &&
    previous.channel === next.channel &&
    previous.release_url === next.release_url &&
    previous.notes === next.notes &&
    previous.error === next.error;
}

/**
 * 拉取一次更新状态快照；默认静默（不碰忙碌徽标与错误横幅），由轮询与切页调用。
 * 状态无实质变化时不写信号，避免轮询驱动整窗重渲染。
 */
export async function loadUpdate(quiet = true): Promise<void> {
  const value = quiet
    ? await invokeQuiet("update_status", undefined, 9000)
    : await invoke("update_status", undefined, 9000);
  if (!value) return;
  const next = value as any;
  const previous = update();
  if (previous && sameUpdateView(previous, next)) return;
  update.update(() => next);
}

/**
 * 更新页的后台轮询：检查/下载在后端线程进行，前端定时拉取状态反映进度。
 * 只在 busy 时轮询；稳定态停止，避免常驻定时器。切走分区时由 switchSection 停止。
 */
let updatePollTimer: ReturnType<typeof setTimeout> | null = null;
function pollUpdate(): void {
  if (updatePollTimer !== null) {
    clearTimeout(updatePollTimer);
    updatePollTimer = null;
  }
  if (section() !== "update") return;
  const state = update();
  if (!state?.busy) return;
  updatePollTimer = setTimeout(() => {
    updatePollTimer = null;
    void loadUpdate().then(() => { pollUpdate(); });
  }, 500);
}
export function scheduleUpdatePoll(): void {
  pollUpdate();
}
function stopUpdatePoll(): void {
  if (updatePollTimer !== null) {
    clearTimeout(updatePollTimer);
    updatePollTimer = null;
  }
}

/** 清掉上一条提示后重新加载当前页。 */
export async function refresh(): Promise<void> {
  message.update(() => "");
  error.update(() => "");
  await reload();
}

/** 需要等服务端重新握手后才能读到新状态的动作。 */
const RECONNECT_ACTIONS = new Set(["repair", "restart_service", "stop_service", "reconnect"]);

/** 给后台重连留一点时间再读取，避免立刻读到旧的未授权/断连缓存。 */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 400));
}

/** 程序更新动作：检查/下载在后台派生，安装会退出桌面端，均走独立 host call。 */
export async function updateAction(name: "check" | "download" | "install"): Promise<void> {
  message.update(() => "");
  error.update(() => "");
  const result = await invoke(`update_${name}`, undefined, name === "install" ? 15000 : 9000);
  if (result === undefined) return;
  message.update(() => {
    if (name === "check") return "已开始检查更新，请稍候…";
    if (name === "download") return "已开始在后台下载更新…";
    return "已启动安装，桌面端即将退出并完成更新";
  });
  await loadUpdate();
  scheduleUpdatePoll();
}

export async function action(name: string, data: Record<string, unknown> = {}): Promise<unknown> {
  message.update(() => "");
  error.update(() => "");
  const long = name === "repair" || name === "restart_service" || name === "stop_service";
  const result = await invoke("admin_action", { action: name, ...data }, long ? LONG_ACTION_MS : 9000);
  if (result === undefined) return undefined;
  if (typeof result === "string" && result) message.update(() => result);
  else message.update(() => "操作已完成");
  // 修复 / 重启 / 重连后后端会重新协商服务管道，稍等再刷新才能拿到真实状态。
  if (RECONNECT_ACTIONS.has(name)) await settle();
  await reload();
  return result;
}

export function switchSection(next: AdminSection): void {
  if (section() === next) return;
  stopUpdatePoll();
  section.update(() => next);
  message.update(() => "");
  error.update(() => "");
  iconCandidates.update(() => []);
  void reload();
}

export function setAppKind(kind: "game" | "app"): void {
  if (appKind() === kind) return;
  appKind.update(() => kind);
  selectedId.update(() => "");
  draft.update(() => "");
  iconCandidates.update(() => []);
  message.update(() => "");
  error.update(() => "");
  void reload();
}

export function selectApp(item: any): void {
  selectedId.update(() => item.id ?? "");
  draft.update(() => item.name ?? "");
  iconCandidates.update(() => []);
}

export async function addApp(): Promise<void> {
  const path = addPath().trim();
  if (!path) {
    message.update(() => "请填写可执行文件路径");
    return;
  }
  const result = await action("add_app", {
    path,
    name: addName().trim(),
    kind: appKind(),
  });
  if (result !== undefined) {
    addPath.update(() => "");
    addName.update(() => "");
  }
}

export async function loadIconCandidates(): Promise<void> {
  const id = selectedId();
  if (!id) return;
  const value = await invoke("admin_icon_candidates", { id });
  const candidates = (value as any)?.candidates;
  iconCandidates.update(() => (Array.isArray(candidates) ? candidates : []));
  if (!Array.isArray(candidates) || candidates.length === 0) {
    message.update(() => "没有找到可选的图标候选");
  }
}

/**
 * 管理窗口的启动流程：与快捷面板共用 `launch_flow`，提示落到顶部状态徽标，
 * 启动成功后不自动关窗（管理窗口是常驻工作窗口）。
 */
const adminLaunch = createLaunchFlow({
  call: (name, data, timeoutMs) => invoke(name, data, timeoutMs),
  notify: (text, tone) => {
    if (!text) {
      message.update(() => "");
      return;
    }
    // 顶部徽标按前缀判定语气：错误统一加「失败：」前缀，便于和成功/进行中区分。
    message.update(() => (tone === "error" && !text.startsWith("失败") ? `失败：${text}` : text));
  },
});
export const adminLaunching = adminLaunch.launching;
export const adminLaunchTick = adminLaunch.tick;
export const startAdminLaunch = adminLaunch.start;
export const handleAdminLaunchState = adminLaunch.handleState;

/** 顶部徽标显示的启动进度（与快捷面板底部进度条同一口径）。 */
export function adminLaunchLabel(): string {
  const active = adminLaunching();
  if (!active) return "";
  const limitMs = active.phase === "steam" ? STEAM_CONFIRM_TIMEOUT_MS : LAUNCH_TIMEOUT_MS;
  const seconds = Math.max(0, Math.floor((adminLaunchTick() - active.startedAt) / 1000));
  const prefix = active.phase === "steam" ? "Steam 正在启动" : "正在启动";
  return `${prefix}「${active.name}」… ${seconds} 秒 / ${Math.round(limitMs / 1000)} 秒`;
}
