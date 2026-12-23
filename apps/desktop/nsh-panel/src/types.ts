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
};

/** 手柄连按的间隔保护；面板开关由宿主状态机负责，这里只管列表导航。 */
export const NAV_INTERVAL_MS = 20;
/** 切页签是离散动作，比列表滚动需要更长的重复保护，避免重复事件连击。 */
export const TAB_SWITCH_INTERVAL_MS = 120;
export const CONFIRM_INTERVAL_MS = 120;

/** 管理窗口的通用配色补充。 */
export const ADMIN_C = {
  ...C,
  green: "#1aa36b",
  greenSoft: "#e3f6ee",
  purple: "#7a5af8",
  purpleSoft: "#efeaff",
};
