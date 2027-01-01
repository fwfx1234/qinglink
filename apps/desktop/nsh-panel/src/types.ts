/** 面板从宿主收到的数据（由 bootstrap 经 HostChannel.set_params / send 注入）。 */
export interface GameItem {
  id: string;
  name: string;
  exe_path: string;
  running: boolean;
  /** 后端解析好的 data: 图片 URL，未解析到图标时为 null。 */
  icon?: string | null;
}

export interface WindowItem {
  hwnd: number;
  title: string;
  exe_name: string;
  foreground: boolean;
  icon?: string | null;
}

export type ProcessGroup = "app" | "background" | "system";

export interface ProcessItem {
  pid: number;
  name: string;
  exe_path: string;
  icon?: string | null;
  group?: ProcessGroup;
}

export const GROUP_LABEL: Record<ProcessGroup, string> = {
  app: "应用",
  background: "后台进程",
  system: "Windows 进程",
};

export interface VolumeStatus {
  percent: number;
  muted: boolean;
}

/** 音频输出通道（Windows 渲染端点）。 */
export interface AudioOutputDevice {
  id: string;
  name: string;
  is_default: boolean;
}

export interface AudioOutputsResponse {
  devices: AudioOutputDevice[];
}

/** 显示器的一种分辨率 + 刷新率模式。 */
export interface DisplayMode {
  width: number;
  height: number;
  refresh_millihz: number;
}

export interface DisplayInfo {
  id: string;
  name: string;
  primary: boolean;
  current_mode: DisplayMode;
  modes: DisplayMode[];
}

/** 手柄面板精简后的显示模式候选；服务端每次按分辨率档位重新收敛。 */
export interface DisplayOption extends DisplayMode {
  current: boolean;
}

export interface DisplayOptionsResponse {
  display_id: string;
  display_name: string;
  options: DisplayOption[];
}

/** 安全输入服务的安装/运行状态，由 host.call("service_status") 返回。 */
export interface ServiceStatus {
  package_available: boolean;
  service_installed: boolean;
  service_running: boolean;
  service_binary_matches: boolean;
  network_ready: boolean;
  available: boolean;
  detail: string;
}

export type Tab = "games" | "windows" | "processes" | "power";

export const TABS: Tab[] = ["games", "windows", "processes", "power"];

export const TAB_LABEL: Record<Tab, string> = {
  games: "游戏",
  windows: "窗口",
  processes: "进程",
  power: "管理",
};

/** 简约现代配色：浅色底 + 单一蓝色强调。 */
export const C = {
  bg: "#f4f6fb",
  surface: "#ffffff",
  surfaceAlt: "#eef1f7",
  card: "#ffffff",
  cardActive: "#e8f1ff",
  border: "#e2e7f0",
  borderActive: "#2f6bff",
  accent: "#2f6bff",
  accentSoft: "#dce8ff",
  accentDim: "#5b86d6",
  text: "#16203a",
  textSoft: "#3d4964",
  muted: "#6b7690",
  faint: "#9aa4ba",
  danger: "#e5484d",
  dangerSoft: "#fde9ea",
  gold: "#b8791c",
  goldSoft: "#fbf0da",
  running: "#1aa36b",
  runningSoft: "#e3f6ee",
};

/** 提示条语气：普通信息 / 成功 / 失败。 */
export type MessageTone = "info" | "success" | "error";

/**
 * 导航输入节流参数（`input_pacer.ts`，领先触发 + 尾缘合并）。
 * 与“提交动作”不同：导航是离散增量，只允许合并排队，不能丢弃——丢弃会让连按摇杆/肩键
 * 像“卡了一下”。提交动作（确认/返回/结束进程）才用冷却窗口丢弃连击，防止误触重复执行。
 */
export const NAV_INTERVAL_MS = 16;
export const TAB_SWITCH_INTERVAL_MS = 90;
/** 提交动作的防误触冷却：窗口内的重复触发直接忽略，不补发。 */
export const CONFIRM_INTERVAL_MS = 120;

/**
 * 启动游戏的两段超时：
 * - `LAUNCH_TIMEOUT_MS` 是「提交启动」的兜底（Rust 服务调用 15 秒先给明确原因）；
 * - `STEAM_CONFIRM_TIMEOUT_MS` 是「Steam 已受理、等游戏进程出现」的确认窗口（冷启动
 *   Steam、云同步、着色器编译、反作弊驱动常见 10~60 秒）。
 * 两个看门狗都比 Rust 对应阶段多留 10 秒余量，只兜底宿主异常 / 事件丢失。
 */
export const LAUNCH_TIMEOUT_MS = 20_000;
export const STEAM_CONFIRM_TIMEOUT_MS = 90_000;
export const STEAM_CONFIRM_WATCHDOG_MS = 100_000;
/** 启动阶段：提交服务，或已交给 Steam 等待游戏进程出现。 */
export type LaunchPhase = "dispatch" | "steam";
/** host.call("launch") 只负责“受理”应答，正常应毫秒级返回。 */
export const LAUNCH_ACK_TIMEOUT_MS = 3_000;
/** 启动成功提示停留时长，让用户看到结果后再关闭面板。 */
export const CLOSE_AFTER_LAUNCH_MS = 700;

/** 页签列表数据缓存 TTL：切换页签先命中缓存立即渲染，过期才静默后台刷新。 */
export const LIST_TTL_MS = 2_000;

/** 管理窗口的通用配色补充。 */
export const ADMIN_C = {
  ...C,
  green: "#1aa36b",
  greenSoft: "#e3f6ee",
  purple: "#7a5af8",
  purpleSoft: "#efeaff",
};
