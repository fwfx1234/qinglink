import * as rt from "nsh:rt";
import { append, bindProp, clone, component, element, insert, prop, ref, setup, template, text } from "nsh:rt";
import { effect, host, mount, signal } from "nsh";

//#region \0nsh-app
(0, rt.target)?.("0.10.0");
setup(null, null, null, null, "{\"id\":\"com.qinglink.panel\",\"name\":\"QingLink Panel\",\"version\":\"1.0.0\",\"build\":1,\"development\":true}");

//#endregion
//#region src/admin_state.ts
/** 完整管理窗口的状态与 host 调用；渲染层在 admin.tsx / admin_*.tsx。 */
const SECTIONS = [
	"overview",
	"apps",
	"devices",
	"logs",
	"update",
	"settings",
	"diagnostics"
];
const SECTION_LABEL = {
	overview: "概览",
	apps: "应用与游戏",
	devices: "设备与配对",
	logs: "日志",
	update: "程序更新",
	settings: "设置",
	diagnostics: "诊断"
};
const SECTION_SUBTITLE = {
	overview: "服务运行状态、目录统计与快捷维护",
	apps: "管理本机游戏与应用：图标、名称、隐藏与增删",
	devices: "已配对设备与等待确认的配对请求",
	logs: "查询本机内存日志并清理",
	update: "从 GitHub 检查新版本、后台下载并手动安装",
	settings: "开机自启、手柄窗口、保持唤醒、定时休眠与唤醒、调试日志",
	diagnostics: "链路、服务安装与目录健康检查"
};
const section = signal("overview");
const snapshot = signal(null);
/** 程序更新状态快照：由 update_status 定时拉取，驱动更新页的进度与按钮。 */
const update = signal(null);
const apps = signal(null);
const devices = signal(null);
const logs = signal(null);
const message$1 = signal("");
/** 最近一次读取失败的原因；成功后清空，供各页空态展示。 */
const error = signal("");
const busy$1 = signal(false);
const search = signal("");
const draft = signal("");
const selectedId = signal("");
const appKind = signal("game");
const addPath = signal("");
const addName = signal("");
const appIcons = signal({});
const iconCandidates = signal([]);
const selectedDeviceId = signal("");
const powerScheduleDraft = signal({
	sleepEnabled: false,
	sleepMode: "countdown",
	sleepMinutes: "30",
	sleepAt: "23:30",
	sleepHibernate: false,
	wakeEnabled: false,
	wakeAt: "07:00"
});
function patchPowerScheduleDraft(patch) {
	powerScheduleDraft.update((previous) => ({
		...previous,
		...patch
	}));
}
/** 用服务快照里的权威计划回填草稿；没有计划时保留本地默认值。 */
function syncPowerScheduleDraft(status) {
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
		wakeAt: wake.daily_at ?? "07:00"
	}));
}
/** 提交完整定时计划，由 service 统一校验、持久化并调度。 */
async function savePowerSchedule() {
	const draft = powerScheduleDraft();
	await action("set_power_schedule", { schedule: {
		sleep: {
			enabled: draft.sleepEnabled,
			mode: draft.sleepMode,
			countdown_minutes: Number(draft.sleepMinutes) || 0,
			daily_at: draft.sleepAt.trim() || null,
			hibernate: draft.sleepHibernate
		},
		wake: {
			enabled: draft.wakeEnabled,
			daily_at: draft.wakeAt.trim() || null
		}
	} });
}
let initialized$1 = false;
let pending$1 = 0;
/** 后台 host.call 的通用超时：后端异常未应答时也要解除“处理中”并给出提示。 */
function withTimeout$1(promise, ms, label) {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			reject(/* @__PURE__ */ new Error(`${label}超时（${Math.round(ms / 1e3)} 秒未响应）`));
		}, ms);
		promise.then((value) => {
			clearTimeout(timer);
			resolve(value);
		}, (reason) => {
			clearTimeout(timer);
			reject(reason);
		});
	});
}
function initAdmin() {
	if (initialized$1) return;
	initialized$1 = true;
	setTimeout(() => {
		reload();
	}, 0);
}
/** 统一取出分页对象的 items（兼容数组与 `{ items }` 两种应答）。 */
function listItems(value) {
	if (Array.isArray(value)) return value;
	if (Array.isArray(value?.items)) return value.items;
	return [];
}
/** host.call：不主动清空提示；错误统一显示并写入桌面端日志。 */
async function invoke$1(name, data, timeoutMs = 9e3) {
	pending$1 += 1;
	busy$1.update(() => true);
	try {
		const value = await withTimeout$1(host.call(name, data ?? null), timeoutMs, name);
		error.update(() => "");
		return value;
	} catch (caught) {
		const text = `失败：${(caught instanceof Error ? caught.message : String(caught)).replace(/^Error:\s*/, "")}`;
		error.update(() => text);
		message$1.update(() => text);
		host.call("log_error", {
			source: name,
			error: text
		}).catch(() => {});
		return;
	} finally {
		pending$1 = Math.max(0, pending$1 - 1);
		if (pending$1 === 0) busy$1.update(() => false);
	}
}
/** 可能等待管理员授权的操作给足时间（UAC 确认 + 服务重装）。 */
const LONG_ACTION_MS = 32e4;
async function reload() {
	const current = section();
	if (current === "overview" || current === "settings" || current === "diagnostics") {
		const value = await invoke$1("admin_snapshot");
		if (value) {
			snapshot.update(() => value);
			syncPowerScheduleDraft(value?.remote?.power_schedule);
		}
		return;
	}
	if (current === "apps") {
		const value = await invoke$1("admin_apps", {
			kind: appKind(),
			query: search()
		});
		if (!value) return;
		apps.update(() => value);
		const iconItems = listItems(value).filter((item) => item && item.has_icon).map((item) => ({
			id: item.id,
			has_icon: item.has_icon,
			icon_updated_at: item.icon_updated_at ?? null
		}));
		if (iconItems.length === 0) return;
		const icons = (await invoke$1("admin_app_icons", { items: iconItems }, 15e3))?.icons;
		if (icons && typeof icons === "object") appIcons.update((previous) => ({
			...previous,
			...icons
		}));
		return;
	}
	if (current === "devices") {
		const value = await invoke$1("admin_devices", {
			offset: 0,
			limit: 100
		});
		if (value) devices.update(() => value);
		return;
	}
	if (current === "update") {
		await loadUpdate();
		return;
	}
	const value = await invoke$1("admin_logs", {
		offset: 0,
		limit: 150,
		search: search()
	});
	if (value) logs.update(() => value);
}
/** 拉取一次更新状态快照；不作为 host.call 失败提示的来源，避免轮询刷屏。 */
async function loadUpdate() {
	const value = await invoke$1("update_status", void 0, 9e3);
	if (value) update.update(() => value);
}
/**
* 更新页的后台轮询：检查/下载在后端线程进行，前端定时拉取状态反映进度。
* 只在 busy 时轮询；稳定态停止，避免常驻定时器。切走分区时由 switchSection 停止。
*/
let updatePollTimer = null;
function pollUpdate() {
	if (updatePollTimer !== null) {
		clearTimeout(updatePollTimer);
		updatePollTimer = null;
	}
	if (section() !== "update") return;
	if (!update()?.busy) return;
	updatePollTimer = setTimeout(() => {
		updatePollTimer = null;
		loadUpdate().then(() => {
			pollUpdate();
		});
	}, 500);
}
function scheduleUpdatePoll() {
	pollUpdate();
}
function stopUpdatePoll() {
	if (updatePollTimer !== null) {
		clearTimeout(updatePollTimer);
		updatePollTimer = null;
	}
}
/** 清掉上一条提示后重新加载当前页。 */
async function refresh() {
	message$1.update(() => "");
	error.update(() => "");
	await reload();
}
/** 需要等服务端重新握手后才能读到新状态的动作。 */
const RECONNECT_ACTIONS = /* @__PURE__ */ new Set([
	"repair",
	"restart_service",
	"stop_service",
	"reconnect"
]);
/** 给后台重连留一点时间再读取，避免立刻读到旧的未授权/断连缓存。 */
function settle() {
	return new Promise((resolve) => setTimeout(resolve, 400));
}
/** 程序更新动作：检查/下载在后台派生，安装会退出桌面端，均走独立 host call。 */
async function updateAction(name) {
	message$1.update(() => "");
	error.update(() => "");
	if (await invoke$1(`update_${name}`, void 0, name === "install" ? 15e3 : 9e3) === void 0) return;
	message$1.update(() => {
		if (name === "check") return "已开始检查更新，请稍候…";
		if (name === "download") return "已开始在后台下载更新…";
		return "已启动安装，桌面端即将退出并完成更新";
	});
	await loadUpdate();
	scheduleUpdatePoll();
}
async function action(name, data = {}) {
	message$1.update(() => "");
	error.update(() => "");
	const long = name === "repair" || name === "restart_service" || name === "stop_service";
	const result = await invoke$1("admin_action", {
		action: name,
		...data
	}, long ? LONG_ACTION_MS : 9e3);
	if (result === void 0) return void 0;
	if (typeof result === "string" && result) message$1.update(() => result);
	else message$1.update(() => "操作已完成");
	if (RECONNECT_ACTIONS.has(name)) await settle();
	await reload();
	return result;
}
function switchSection(next) {
	if (section() === next) return;
	stopUpdatePoll();
	section.update(() => next);
	message$1.update(() => "");
	error.update(() => "");
	iconCandidates.update(() => []);
	reload();
}
function setAppKind(kind) {
	if (appKind() === kind) return;
	appKind.update(() => kind);
	selectedId.update(() => "");
	draft.update(() => "");
	iconCandidates.update(() => []);
	message$1.update(() => "");
	error.update(() => "");
	reload();
}
function selectApp(item) {
	selectedId.update(() => item.id ?? "");
	draft.update(() => item.name ?? "");
	iconCandidates.update(() => []);
}
async function addApp() {
	const path = addPath().trim();
	if (!path) {
		message$1.update(() => "请填写可执行文件路径");
		return;
	}
	if (await action("add_app", {
		path,
		name: addName().trim(),
		kind: appKind()
	}) !== void 0) {
		addPath.update(() => "");
		addName.update(() => "");
	}
}
async function loadIconCandidates() {
	const id = selectedId();
	if (!id) return;
	const candidates = (await invoke$1("admin_icon_candidates", { id }))?.candidates;
	iconCandidates.update(() => Array.isArray(candidates) ? candidates : []);
	if (!Array.isArray(candidates) || candidates.length === 0) message$1.update(() => "没有找到可选的图标候选");
}
function stringify(value) {
	if (value === null || value === void 0) return "—";
	if (typeof value === "string") return value || "—";
	if (typeof value === "boolean") return value ? "是" : "否";
	return JSON.stringify(value);
}
/** 服务链路状态的中文名。 */
function linkLabel(service) {
	if (!service) return "未读取";
	if (service.connected) return "已连接";
	switch (service.state) {
		case "connecting": return "连接中";
		case "protocol_mismatch": return "兼容模式（协议版本不同）";
		case "unauthorized": return "未授权（需修复服务）";
		case "unreachable": return "无法连接服务";
		default: return stringify(service.state);
	}
}

//#endregion
//#region src/types.ts
const GROUP_LABEL = {
	app: "应用",
	background: "后台进程",
	system: "Windows 进程"
};
const TABS = [
	"games",
	"windows",
	"processes",
	"power"
];
const TAB_LABEL = {
	games: "游戏",
	windows: "窗口",
	processes: "进程",
	power: "管理"
};
/** 简约现代配色：浅色底 + 单一蓝色强调。 */
const C = {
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
	running: "#1aa36b"
};
/** 管理窗口的通用配色补充。 */
const ADMIN_C = {
	...C,
	green: "#1aa36b",
	greenSoft: "#e3f6ee",
	purple: "#7a5af8",
	purpleSoft: "#efeaff"
};

//#endregion
//#region src/admin_ui.tsx
/** 输入框统一外观。 */
const inputStyle = {
	height: 38,
	paddingHorizontal: 12,
	borderRadius: 9,
	backgroundColor: ADMIN_C.card,
	borderWidth: 1,
	borderColor: ADMIN_C.border,
	fontSize: 13,
	color: ADMIN_C.text
};
const TONE_COLOR = {
	accent: {
		fg: ADMIN_C.accent,
		bg: ADMIN_C.accentSoft
	},
	muted: {
		fg: ADMIN_C.muted,
		bg: ADMIN_C.surfaceAlt
	},
	success: {
		fg: ADMIN_C.running,
		bg: ADMIN_C.greenSoft
	},
	danger: {
		fg: ADMIN_C.danger,
		bg: ADMIN_C.dangerSoft
	},
	gold: {
		fg: ADMIN_C.gold,
		bg: ADMIN_C.goldSoft
	}
};
/** 小圆角标签。 */
function Badge(props) {
	const tone = TONE_COLOR[props.tone ?? "muted"];
	return (() => {
		const __nsh_hv0 = element("view");
		bindProp(__nsh_hv0, "style", () => ({
			paddingVertical: 3,
			paddingHorizontal: 9,
			borderRadius: 10,
			backgroundColor: tone.bg
		}));
		const __nsh_hv1 = element("text");
		bindProp(__nsh_hv1, "style", () => ({
			color: tone.fg,
			fontSize: 11,
			fontWeight: "bold"
		}));
		insert(__nsh_hv1, () => props.label);
		append(__nsh_hv0, __nsh_hv1);
		return __nsh_hv0;
	})();
}
/** 应用图标：有 data URL 就显示图片，否则显示名称首字。 */
function AppGlyph(props) {
	const size = props.size ?? 46;
	if (props.icon) return (() => {
		const __nsh_hv2 = element("image");
		bindProp(__nsh_hv2, "src", () => props.icon);
		bindProp(__nsh_hv2, "style", () => ({
			width: size,
			height: size,
			borderRadius: Math.round(size / 5),
			backgroundColor: ADMIN_C.surfaceAlt
		}));
		return __nsh_hv2;
	})();
	return (() => {
		const __nsh_hv3 = element("view");
		bindProp(__nsh_hv3, "style", () => ({
			width: size,
			height: size,
			borderRadius: Math.round(size / 5),
			backgroundColor: props.selected ? ADMIN_C.accentSoft : ADMIN_C.surfaceAlt,
			alignItems: "center",
			justifyContent: "center"
		}));
		const __nsh_hv4 = element("text");
		bindProp(__nsh_hv4, "style", () => ({
			color: props.selected ? ADMIN_C.accent : ADMIN_C.muted,
			fontSize: Math.round(size * .42),
			fontWeight: "bold"
		}));
		insert(__nsh_hv4, () => (props.name || "?").slice(0, 1).toUpperCase());
		append(__nsh_hv3, __nsh_hv4);
		return __nsh_hv3;
	})();
}
/** 操作按钮：主操作蓝色、普通灰底、危险红色。 */
function Button(props) {
	const kind = props.kind ?? "ghost";
	const colors = kind === "primary" ? {
		bg: ADMIN_C.accent,
		fg: "#ffffff",
		border: ADMIN_C.accent
	} : kind === "danger" ? {
		bg: ADMIN_C.dangerSoft,
		fg: ADMIN_C.danger,
		border: ADMIN_C.danger
	} : {
		bg: ADMIN_C.card,
		fg: ADMIN_C.textSoft,
		border: ADMIN_C.border
	};
	return (() => {
		const __nsh_hv5 = element("view");
		bindProp(__nsh_hv5, "onPress", () => props.disabled ? void 0 : props.onPress);
		bindProp(__nsh_hv5, "style", () => ({
			paddingVertical: 8,
			paddingHorizontal: 14,
			borderRadius: 9,
			backgroundColor: colors.bg,
			borderWidth: 1,
			borderColor: colors.border,
			alignItems: "center",
			justifyContent: "center",
			opacity: props.disabled ? .5 : 1
		}));
		const __nsh_hv6 = element("text");
		bindProp(__nsh_hv6, "style", () => ({
			color: colors.fg,
			fontSize: 13,
			fontWeight: "600"
		}));
		insert(__nsh_hv6, () => props.label);
		append(__nsh_hv5, __nsh_hv6);
		return __nsh_hv5;
	})();
}
/** 白色圆角内容卡片。 */
function Card(props) {
	return (() => {
		const __nsh_hv7 = element("view");
		bindProp(__nsh_hv7, "style", () => ({
			backgroundColor: ADMIN_C.card,
			borderRadius: 14,
			borderWidth: 1,
			borderColor: ADMIN_C.border,
			padding: 18,
			marginBottom: 14,
			...props.style ?? {}
		}));
		insert(__nsh_hv7, [() => props.title ? (() => {
			const __nsh_hv8 = element("view");
			prop(__nsh_hv8, "style", { marginBottom: 12 });
			const __nsh_hv9 = element("text");
			bindProp(__nsh_hv9, "style", () => ({
				color: ADMIN_C.text,
				fontSize: 16,
				fontWeight: "bold"
			}));
			insert(__nsh_hv9, () => props.title);
			append(__nsh_hv8, __nsh_hv9);
			insert(__nsh_hv8, () => props.subtitle ? (() => {
				const __nsh_hv10 = element("text");
				bindProp(__nsh_hv10, "style", () => ({
					color: ADMIN_C.faint,
					fontSize: 12,
					marginTop: 4
				}));
				insert(__nsh_hv10, () => props.subtitle);
				return __nsh_hv10;
			})() : null);
			return __nsh_hv8;
		})() : null, () => props.children]);
		return __nsh_hv7;
	})();
}
/** 概览页的数字统计卡片。 */
function StatCard(props) {
	const color = props.tone === "success" ? ADMIN_C.running : props.tone === "gold" ? ADMIN_C.gold : ADMIN_C.accent;
	return (() => {
		const __nsh_hv11 = element("view");
		bindProp(__nsh_hv11, "style", () => ({
			flex: 1,
			backgroundColor: ADMIN_C.card,
			borderRadius: 13,
			borderWidth: 1,
			borderColor: ADMIN_C.border,
			paddingVertical: 15,
			paddingHorizontal: 16,
			marginRight: 10
		}));
		const __nsh_hv12 = element("text");
		bindProp(__nsh_hv12, "style", () => ({
			color: ADMIN_C.muted,
			fontSize: 12
		}));
		insert(__nsh_hv12, () => props.label);
		const __nsh_hv13 = element("text");
		prop(__nsh_hv13, "style", {
			color,
			fontSize: 28,
			fontWeight: "bold",
			marginTop: 6
		});
		insert(__nsh_hv13, () => props.value);
		append(__nsh_hv11, __nsh_hv12);
		append(__nsh_hv11, __nsh_hv13);
		insert(__nsh_hv11, () => props.hint ? (() => {
			const __nsh_hv14 = element("text");
			bindProp(__nsh_hv14, "style", () => ({
				color: ADMIN_C.faint,
				fontSize: 11,
				marginTop: 3
			}));
			insert(__nsh_hv14, () => props.hint);
			return __nsh_hv14;
		})() : null);
		return __nsh_hv11;
	})();
}
/** 左右对齐的状态行。 */
function DataRow(props) {
	const color = props.tone === "danger" ? ADMIN_C.danger : props.tone === "success" ? ADMIN_C.running : ADMIN_C.text;
	return (() => {
		const __nsh_hv15 = element("view");
		bindProp(__nsh_hv15, "style", () => ({
			flexDirection: "row",
			justifyContent: "space-between",
			alignItems: "center",
			paddingVertical: 8,
			borderBottomWidth: 1,
			borderColor: ADMIN_C.surfaceAlt
		}));
		const __nsh_hv16 = element("text");
		bindProp(__nsh_hv16, "style", () => ({
			color: ADMIN_C.muted,
			fontSize: 13
		}));
		insert(__nsh_hv16, () => props.label);
		const __nsh_hv17 = element("text");
		prop(__nsh_hv17, "style", {
			color,
			fontSize: 13,
			fontWeight: "600",
			maxWidth: 520
		});
		insert(__nsh_hv17, () => props.value);
		append(__nsh_hv15, __nsh_hv16);
		append(__nsh_hv15, __nsh_hv17);
		return __nsh_hv15;
	})();
}
/** 设置页的开关行：整行可点，右侧显示状态胶囊。 */
function ToggleRow(props) {
	return (() => {
		const __nsh_hv18 = element("view");
		bindProp(__nsh_hv18, "onPress", () => props.onPress);
		bindProp(__nsh_hv18, "style", () => ({
			flexDirection: "row",
			alignItems: "center",
			paddingVertical: 13,
			paddingHorizontal: 14,
			borderRadius: 11,
			backgroundColor: props.enabled ? ADMIN_C.cardActive : ADMIN_C.surfaceAlt,
			borderWidth: 1,
			borderColor: props.enabled ? ADMIN_C.borderActive : ADMIN_C.border,
			marginBottom: 10
		}));
		const __nsh_hv19 = element("view");
		bindProp(__nsh_hv19, "style", () => ({
			width: 8,
			height: 34,
			borderRadius: 4,
			backgroundColor: props.enabled ? ADMIN_C.accent : ADMIN_C.border,
			marginRight: 13
		}));
		const __nsh_hv20 = element("view");
		prop(__nsh_hv20, "style", { flex: 1 });
		const __nsh_hv21 = element("text");
		bindProp(__nsh_hv21, "style", () => ({
			color: ADMIN_C.text,
			fontSize: 15,
			fontWeight: "bold"
		}));
		insert(__nsh_hv21, () => props.label);
		const __nsh_hv22 = element("text");
		bindProp(__nsh_hv22, "style", () => ({
			color: ADMIN_C.muted,
			fontSize: 12,
			marginTop: 3
		}));
		insert(__nsh_hv22, () => props.detail);
		append(__nsh_hv20, __nsh_hv21);
		append(__nsh_hv20, __nsh_hv22);
		append(__nsh_hv18, __nsh_hv19);
		append(__nsh_hv18, __nsh_hv20);
		insert(__nsh_hv18, component(Badge, {
			get label() {
				return props.enabled ? "已开启" : "已关闭";
			},
			get tone() {
				return props.enabled ? "success" : "muted";
			}
		}));
		return __nsh_hv18;
	})();
}
/** 页内空态提示。 */
function EmptyBlock(props) {
	return (() => {
		const __nsh_hv23 = element("view");
		prop(__nsh_hv23, "style", {
			paddingVertical: 46,
			alignItems: "center",
			justifyContent: "center"
		});
		const __nsh_hv24 = element("text");
		bindProp(__nsh_hv24, "style", () => ({
			color: ADMIN_C.textSoft,
			fontSize: 15,
			fontWeight: "bold"
		}));
		insert(__nsh_hv24, () => props.title);
		append(__nsh_hv23, __nsh_hv24);
		insert(__nsh_hv23, () => props.detail ? (() => {
			const __nsh_hv25 = element("text");
			bindProp(__nsh_hv25, "style", () => ({
				color: ADMIN_C.faint,
				fontSize: 12,
				marginTop: 6
			}));
			insert(__nsh_hv25, () => props.detail);
			return __nsh_hv25;
		})() : null);
		return __nsh_hv23;
	})();
}
/** 横向排列的按钮组。 */
function RowActions(props) {
	return (() => {
		const __nsh_hv27 = element("view");
		bindProp(__nsh_hv27, "style", () => ({
			flexDirection: "row",
			flexWrap: "wrap",
			gap: 8,
			...props.style ?? {}
		}));
		insert(__nsh_hv27, () => props.children);
		return __nsh_hv27;
	})();
}
/** 数据未到时的加载/失败态：失败时显示原因、“重新读取”与可选的服务修复入口，不让页面停在空白。 */
function LoadState(props) {
	const failed = Boolean(props.error);
	return (() => {
		const __nsh_hv28 = element("view");
		prop(__nsh_hv28, "style", {
			flex: 1,
			justifyContent: "center",
			alignItems: "center"
		});
		insert(__nsh_hv28, [component(EmptyBlock, {
			get title() {
				return failed ? "读取失败" : props.title;
			},
			get detail() {
				return failed ? props.error : "首次加载需要片刻时间";
			}
		}), () => failed && props.onRetry ? component(RowActions, {
			style: { justifyContent: "center" },
			get children() {
				return [component(Button, {
					label: "重新读取",
					kind: "primary",
					get onPress() {
						return props.onRetry;
					}
				}), () => props.onRepair ? component(Button, {
					label: "修复服务 / 重新授权",
					get onPress() {
						return props.onRepair;
					}
				}) : null];
			}
		}) : null]);
		return __nsh_hv28;
	})();
}
/** 页面顶部的失败提示条：保留旧数据时也把失败原因摆到内容区，并可直接修复服务授权。 */
function ErrorBanner(props) {
	if (!props.text) return null;
	return (() => {
		const __nsh_hv29 = element("view");
		bindProp(__nsh_hv29, "style", () => ({
			flexDirection: "row",
			alignItems: "center",
			paddingVertical: 10,
			paddingHorizontal: 14,
			marginBottom: 12,
			borderRadius: 10,
			backgroundColor: ADMIN_C.dangerSoft,
			borderWidth: 1,
			borderColor: ADMIN_C.danger
		}));
		const __nsh_hv30 = element("text");
		bindProp(__nsh_hv30, "style", () => ({
			color: ADMIN_C.danger,
			fontSize: 13,
			fontWeight: "600",
			flex: 1
		}));
		insert(__nsh_hv30, () => props.text);
		append(__nsh_hv29, __nsh_hv30);
		insert(__nsh_hv29, [() => props.onRepair ? component(Button, {
			label: "修复服务 / 重新授权",
			get onPress() {
				return props.onRepair;
			}
		}) : null, () => props.onRetry ? component(Button, {
			label: "重新读取",
			kind: "primary",
			get onPress() {
				return props.onRetry;
			}
		}) : null]);
		return __nsh_hv29;
	})();
}

//#endregion
//#region src/admin_apps.tsx
const __nsh_ht0$1 = template(["view", { style: { flex: 1 } }]);
function kindTab(props) {
	const active = appKind() === props.kind;
	return (() => {
		const __nsh_hv0 = element("view");
		prop(__nsh_hv0, "onPress", () => setAppKind(props.kind));
		bindProp(__nsh_hv0, "style", () => ({
			flexDirection: "row",
			alignItems: "center",
			gap: 7,
			paddingVertical: 8,
			paddingHorizontal: 16,
			borderRadius: 10,
			backgroundColor: active ? ADMIN_C.accent : ADMIN_C.card,
			borderWidth: 1,
			borderColor: active ? ADMIN_C.accent : ADMIN_C.border
		}));
		const __nsh_hv1 = element("text");
		bindProp(__nsh_hv1, "style", () => ({
			color: active ? "#ffffff" : ADMIN_C.textSoft,
			fontSize: 13,
			fontWeight: "bold"
		}));
		insert(__nsh_hv1, () => props.label);
		const __nsh_hv2 = element("text");
		bindProp(__nsh_hv2, "style", () => ({
			color: active ? ADMIN_C.accentSoft : ADMIN_C.faint,
			fontSize: 11
		}));
		insert(__nsh_hv2, () => props.count);
		append(__nsh_hv0, __nsh_hv1);
		append(__nsh_hv0, __nsh_hv2);
		return __nsh_hv0;
	})();
}
function AppRow(props) {
	const item = props.item;
	return (() => {
		const __nsh_hv3 = element("view");
		bindProp(__nsh_hv3, "onPress", () => props.onPress);
		bindProp(__nsh_hv3, "style", () => ({
			flexDirection: "row",
			alignItems: "center",
			paddingVertical: 10,
			paddingHorizontal: 12,
			marginBottom: 8,
			borderRadius: 11,
			backgroundColor: props.selected ? ADMIN_C.cardActive : ADMIN_C.card,
			borderWidth: 1,
			borderColor: props.selected ? ADMIN_C.borderActive : ADMIN_C.border
		}));
		const __nsh_hv4 = element("view");
		prop(__nsh_hv4, "style", {
			flex: 1,
			marginLeft: 12
		});
		const __nsh_hv5 = element("view");
		prop(__nsh_hv5, "style", {
			flexDirection: "row",
			alignItems: "center",
			gap: 6
		});
		const __nsh_hv6 = element("text");
		bindProp(__nsh_hv6, "style", () => ({
			color: ADMIN_C.text,
			fontSize: 15,
			fontWeight: "600"
		}));
		insert(__nsh_hv6, () => item.name || item.id);
		append(__nsh_hv5, __nsh_hv6);
		insert(__nsh_hv5, [
			() => item.hidden ? component(Badge, {
				label: "已隐藏",
				tone: "muted"
			}) : null,
			() => item.favorite ? component(Badge, {
				label: "常用",
				tone: "gold"
			}) : null,
			() => item.pinned ? component(Badge, {
				label: "置顶",
				tone: "accent"
			}) : null,
			() => item.user_added ? component(Badge, {
				label: "手动添加",
				tone: "success"
			}) : null
		]);
		const __nsh_hv7 = element("text");
		bindProp(__nsh_hv7, "style", () => ({
			color: ADMIN_C.faint,
			fontSize: 11,
			marginTop: 3
		}));
		insert(__nsh_hv7, () => item.exe_path || item.id);
		append(__nsh_hv4, __nsh_hv5);
		append(__nsh_hv4, __nsh_hv7);
		append(__nsh_hv3, __nsh_hv4);
		insert(__nsh_hv3, component(AppGlyph, {
			get icon() {
				return props.icon;
			},
			get name() {
				return item.name || item.id;
			},
			size: 42,
			get selected() {
				return props.selected;
			}
		}), __nsh_hv4);
		return __nsh_hv3;
	})();
}
function DetailMeta(props) {
	return (() => {
		const __nsh_hv8 = element("view");
		prop(__nsh_hv8, "style", { marginBottom: 8 });
		const __nsh_hv9 = element("text");
		bindProp(__nsh_hv9, "style", () => ({
			color: ADMIN_C.faint,
			fontSize: 11
		}));
		insert(__nsh_hv9, () => props.label);
		const __nsh_hv10 = element("text");
		bindProp(__nsh_hv10, "style", () => ({
			color: ADMIN_C.textSoft,
			fontSize: 12,
			marginTop: 2
		}));
		insert(__nsh_hv10, () => props.value || "—");
		append(__nsh_hv8, __nsh_hv9);
		append(__nsh_hv8, __nsh_hv10);
		return __nsh_hv8;
	})();
}
function appDetail(props) {
	const item = props.item;
	if (!item) return component(Card, {
		title: "条目详情",
		get children() {
			return component(EmptyBlock, {
				title: "从左侧选择一个条目",
				detail: "可在此重命名、切换状态与更换图标"
			});
		}
	});
	const id = item.id;
	const candidates = iconCandidates();
	return (() => {
		const __nsh_hv11 = element("view");
		insert(__nsh_hv11, [
			component(Card, { get children() {
				return [
					(() => {
						const __nsh_hv12 = element("view");
						prop(__nsh_hv12, "style", {
							flexDirection: "row",
							alignItems: "center",
							gap: 13
						});
						const __nsh_hv13 = element("view");
						prop(__nsh_hv13, "style", { flex: 1 });
						const __nsh_hv14 = element("text");
						bindProp(__nsh_hv14, "style", () => ({
							color: ADMIN_C.text,
							fontSize: 17,
							fontWeight: "bold"
						}));
						insert(__nsh_hv14, () => item.name || id);
						const __nsh_hv15 = element("view");
						prop(__nsh_hv15, "style", {
							flexDirection: "row",
							flexWrap: "wrap",
							gap: 5,
							marginTop: 6
						});
						insert(__nsh_hv15, [
							component(Badge, {
								get label() {
									return item.category === "game" ? "游戏" : "应用";
								},
								tone: "accent"
							}),
							() => item.hidden ? component(Badge, {
								label: "已隐藏",
								tone: "muted"
							}) : null,
							() => item.favorite ? component(Badge, {
								label: "常用",
								tone: "gold"
							}) : null,
							() => item.pinned ? component(Badge, {
								label: "置顶",
								tone: "accent"
							}) : null,
							() => item.has_icon ? component(Badge, {
								label: "有图标",
								tone: "success"
							}) : component(Badge, {
								label: "无图标",
								tone: "muted"
							})
						]);
						append(__nsh_hv13, __nsh_hv14);
						append(__nsh_hv13, __nsh_hv15);
						append(__nsh_hv12, __nsh_hv13);
						insert(__nsh_hv12, component(AppGlyph, {
							get icon() {
								return props.icon;
							},
							get name() {
								return item.name || id;
							},
							size: 56,
							selected: true
						}), __nsh_hv13);
						return __nsh_hv12;
					})(),
					(() => {
						const __nsh_hv16 = element("view");
						bindProp(__nsh_hv16, "style", () => ({
							height: 1,
							backgroundColor: ADMIN_C.border,
							marginVertical: 13
						}));
						return __nsh_hv16;
					})(),
					component(DetailMeta, {
						label: "可执行文件",
						get value() {
							return item.exe_path;
						}
					}),
					component(DetailMeta, {
						label: "条目 ID",
						get value() {
							return item.id;
						}
					}),
					component(DetailMeta, {
						label: "来源",
						get value() {
							return item.source;
						}
					}),
					() => item.icon_source ? component(DetailMeta, {
						label: "图标来源",
						get value() {
							return item.icon_source;
						}
					}) : null
				];
			} }),
			component(Card, {
				title: "名称与状态",
				get children() {
					return [(() => {
						const __nsh_hv17 = element("input");
						bindProp(__nsh_hv17, "value", () => draft());
						prop(__nsh_hv17, "placeholder", "新名称（留空恢复原名）");
						prop(__nsh_hv17, "onChange", (event) => draft.update(() => event.value));
						prop(__nsh_hv17, "style", {
							...inputStyle,
							marginBottom: 9
						});
						return __nsh_hv17;
					})(), component(RowActions, { get children() {
						return [
							component(Button, {
								label: "保存名称",
								kind: "primary",
								onPress: () => {
									action("rename", {
										id,
										value: draft()
									});
								}
							}),
							component(Button, {
								get label() {
									return item.hidden ? "恢复显示" : "隐藏条目";
								},
								onPress: () => {
									action("hidden", {
										id,
										enabled: !item.hidden
									});
								}
							}),
							component(Button, {
								get label() {
									return item.favorite ? "移出常用" : "加入常用";
								},
								onPress: () => {
									action("favorite", {
										id,
										enabled: !item.favorite
									});
								}
							}),
							component(Button, {
								get label() {
									return item.pinned ? "取消置顶" : "置顶首页";
								},
								onPress: () => {
									action("pinned", {
										id,
										enabled: !item.pinned
									});
								}
							})
						];
					} })];
				}
			}),
			component(Card, {
				title: "图标",
				subtitle: "与手机端使用同一份服务端图标；支持 png / jpg / bmp / ico",
				get children() {
					return [component(RowActions, {
						style: { marginBottom: 10 },
						get children() {
							return [component(Button, {
								label: "刷新图标",
								kind: "primary",
								onPress: () => {
									action("refresh_icon", {
										id,
										value: ""
									});
								}
							}), component(Button, {
								label: "查找候选图标",
								onPress: () => {
									loadIconCandidates();
								}
							})];
						}
					}), () => candidates.length > 0 ? (() => {
						const __nsh_hv18 = element("view");
						const __nsh_hv19 = element("text");
						bindProp(__nsh_hv19, "style", () => ({
							color: ADMIN_C.muted,
							fontSize: 12,
							marginBottom: 6
						}));
						const __nsh_hv20 = text("点击候选文件设为该条目的图标：");
						append(__nsh_hv19, __nsh_hv20);
						append(__nsh_hv18, __nsh_hv19);
						insert(__nsh_hv18, () => candidates.map((candidate) => (() => {
							const __nsh_hv21 = element("view");
							prop(__nsh_hv21, "onPress", () => {
								action("refresh_icon", {
									id,
									value: candidate.path
								});
							});
							bindProp(__nsh_hv21, "style", () => ({
								paddingVertical: 8,
								paddingHorizontal: 10,
								marginBottom: 6,
								borderRadius: 8,
								backgroundColor: ADMIN_C.surfaceAlt,
								borderWidth: 1,
								borderColor: ADMIN_C.border
							}));
							const __nsh_hv22 = element("text");
							bindProp(__nsh_hv22, "style", () => ({
								color: ADMIN_C.text,
								fontSize: 12,
								fontWeight: "600"
							}));
							const __nsh_hv23 = text(" · ");
							const __nsh_hv24 = text(" KB");
							append(__nsh_hv22, __nsh_hv23);
							append(__nsh_hv22, __nsh_hv24);
							insert(__nsh_hv22, () => candidate.kind, __nsh_hv23);
							insert(__nsh_hv22, () => Math.max(1, Math.round(candidate.size_bytes / 1024)), __nsh_hv24);
							const __nsh_hv25 = element("text");
							bindProp(__nsh_hv25, "style", () => ({
								color: ADMIN_C.faint,
								fontSize: 11,
								marginTop: 2
							}));
							insert(__nsh_hv25, () => candidate.path);
							append(__nsh_hv21, __nsh_hv22);
							append(__nsh_hv21, __nsh_hv25);
							return __nsh_hv21;
						})()));
						return __nsh_hv18;
					})() : null];
				}
			}),
			component(Card, {
				title: "启动与删除",
				get children() {
					return [component(RowActions, { get children() {
						return [component(Button, {
							label: "启动条目",
							onPress: () => {
								action("launch", { id });
							}
						}), component(Button, {
							label: "删除条目",
							kind: "danger",
							onPress: () => {
								action("delete", { id });
							}
						})];
					} }), (() => {
						const __nsh_hv26 = element("text");
						bindProp(__nsh_hv26, "style", () => ({
							color: ADMIN_C.faint,
							fontSize: 11,
							marginTop: 9
						}));
						const __nsh_hv27 = text("删除只移除目录记录，不会删除磁盘上的程序文件。");
						append(__nsh_hv26, __nsh_hv27);
						return __nsh_hv26;
					})()];
				}
			})
		]);
		return __nsh_hv11;
	})();
}
function appsPage() {
	const page = apps();
	const failure = error();
	if (page === null) return component(LoadState, {
		title: "正在读取应用列表…",
		error: failure,
		onRetry: () => {
			refresh();
		}
	});
	const list = listItems(page);
	const icons = appIcons();
	const selected = list.find((item) => item.id === selectedId()) ?? null;
	const stats = snapshot()?.catalog ?? {};
	return (() => {
		const __nsh_hv28 = element("view");
		prop(__nsh_hv28, "style", {
			flex: 1,
			minHeight: 0
		});
		const __nsh_hv29 = element("view");
		prop(__nsh_hv29, "style", {
			flexDirection: "row",
			gap: 9,
			marginBottom: 10
		});
		const __nsh_hv30 = element("input");
		bindProp(__nsh_hv30, "value", () => search());
		prop(__nsh_hv30, "placeholder", "搜索名称或 exe 路径");
		prop(__nsh_hv30, "onChange", (event) => search.update(() => event.value));
		prop(__nsh_hv30, "style", {
			...inputStyle,
			flex: 1
		});
		append(__nsh_hv29, __nsh_hv30);
		insert(__nsh_hv29, component(Button, {
			label: "查询",
			kind: "primary",
			onPress: () => {
				refresh();
			}
		}));
		const __nsh_hv31 = element("view");
		prop(__nsh_hv31, "style", {
			flexDirection: "row",
			gap: 9,
			marginBottom: 14
		});
		const __nsh_hv32 = element("input");
		bindProp(__nsh_hv32, "value", () => addPath());
		prop(__nsh_hv32, "placeholder", "添加：可执行文件完整路径（如 C:\\\\Games\\\\xx.exe）");
		prop(__nsh_hv32, "onChange", (event) => addPath.update(() => event.value));
		prop(__nsh_hv32, "style", {
			...inputStyle,
			flex: 2
		});
		const __nsh_hv33 = element("input");
		bindProp(__nsh_hv33, "value", () => addName());
		prop(__nsh_hv33, "placeholder", "显示名称（可选）");
		prop(__nsh_hv33, "onChange", (event) => addName.update(() => event.value));
		prop(__nsh_hv33, "style", {
			...inputStyle,
			flex: 1
		});
		append(__nsh_hv31, __nsh_hv32);
		append(__nsh_hv31, __nsh_hv33);
		insert(__nsh_hv31, component(Button, {
			label: "添加",
			kind: "primary",
			onPress: () => {
				addApp();
			}
		}));
		const __nsh_hv34 = element("view");
		prop(__nsh_hv34, "style", {
			flex: 1,
			flexDirection: "row",
			gap: 14,
			minHeight: 0
		});
		const __nsh_hv35 = element("view");
		prop(__nsh_hv35, "style", {
			flex: 1.35,
			minHeight: 0
		});
		insert(__nsh_hv35, () => list.length === 0 ? component(Card, { get children() {
			return component(EmptyBlock, {
				title: "该类别下没有条目",
				detail: "可填写上方路径手动添加，或在手机端添加后回到这里点「查询」"
			});
		} }) : (() => {
			const __nsh_hv36 = element("scroll");
			prop(__nsh_hv36, "style", { flex: 1 });
			insert(__nsh_hv36, () => list.map((item) => component(AppRow, {
				item,
				get icon() {
					return icons[item.id];
				},
				get selected() {
					return selectedId() === item.id;
				},
				onPress: () => selectApp(item)
			})));
			return __nsh_hv36;
		})());
		const __nsh_hv37 = element("view");
		prop(__nsh_hv37, "style", {
			width: 360,
			minHeight: 0
		});
		const __nsh_hv38 = element("scroll");
		prop(__nsh_hv38, "style", { flex: 1 });
		insert(__nsh_hv38, () => appDetail({
			item: selected,
			icon: selected ? icons[selected.id] : void 0
		}));
		append(__nsh_hv37, __nsh_hv38);
		append(__nsh_hv34, __nsh_hv35);
		append(__nsh_hv34, __nsh_hv37);
		append(__nsh_hv28, __nsh_hv29);
		append(__nsh_hv28, __nsh_hv31);
		append(__nsh_hv28, __nsh_hv34);
		insert(__nsh_hv28, component(RowActions, {
			style: {
				marginBottom: 12,
				alignItems: "center"
			},
			get children() {
				return [
					() => kindTab({
						kind: "game",
						label: "游戏",
						count: String(stats?.game?.total ?? "—")
					}),
					() => kindTab({
						kind: "app",
						label: "应用",
						count: String(stats?.app?.total ?? "—")
					}),
					clone(__nsh_ht0$1),
					component(Button, {
						label: "重新扫描该类别",
						onPress: () => {
							action("rescan", { kind: appKind() });
						}
					})
				];
			}
		}), __nsh_hv29);
		insert(__nsh_hv28, component(ErrorBanner, {
			text: failure,
			onRetry: () => {
				refresh();
			}
		}), __nsh_hv34);
		return __nsh_hv28;
	})();
}

//#endregion
//#region src/admin_power_schedule.tsx
function formatUnix(seconds) {
	if (typeof seconds !== "number" || seconds <= 0) return "未设置";
	return (/* @__PURE__ */ new Date(seconds * 1e3)).toLocaleString("zh-CN", {
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false
	});
}
function modeButton(label, active, onPress) {
	return component(Button, {
		label,
		kind: active ? "primary" : "ghost",
		onPress
	});
}
/** 普通函数而非 JSX 组件标签：signal 读取需落在 AdminApp 的渲染作用域内。 */
function powerScheduleCard() {
	const draft = powerScheduleDraft();
	const status = snapshot()?.remote?.power_schedule;
	const submitting = busy$1();
	const disabled = !snapshot();
	return (() => {
		const __nsh_hv0 = element("view");
		insert(__nsh_hv0, [
			component(ErrorBanner, {
				get text() {
					return error();
				},
				onRetry: () => {
					refresh();
				}
			}),
			component(Card, {
				title: "定时休眠",
				subtitle: "倒计时只执行一次；每日模式按本地时间重复。由服务进程调度，桌面端退出后仍生效",
				get children() {
					return [component(ToggleRow, {
						label: "启用定时休眠",
						detail: "到点后自动让系统进入睡眠；若开启定时唤醒，请在服务支持时搭配普通睡眠使用",
						get enabled() {
							return draft.sleepEnabled;
						},
						onPress: () => {
							patchPowerScheduleDraft({ sleepEnabled: !draft.sleepEnabled });
						}
					}), () => draft.sleepEnabled ? (() => {
						const __nsh_hv1 = element("view");
						const __nsh_hv2 = element("text");
						bindProp(__nsh_hv2, "style", () => ({
							color: ADMIN_C.muted,
							fontSize: 12,
							marginBottom: 8
						}));
						const __nsh_hv3 = text("触发方式");
						append(__nsh_hv2, __nsh_hv3);
						const __nsh_hv12 = element("view");
						prop(__nsh_hv12, "style", { marginTop: 12 });
						insert(__nsh_hv12, component(ToggleRow, {
							label: "休眠（写入磁盘）",
							detail: "比普通睡眠更省电，但定时唤醒通常无法从休眠恢复；与定时唤醒互斥",
							get enabled() {
								return draft.sleepHibernate;
							},
							onPress: () => {
								patchPowerScheduleDraft({ sleepHibernate: !draft.sleepHibernate });
							}
						}));
						append(__nsh_hv1, __nsh_hv2);
						append(__nsh_hv1, __nsh_hv12);
						insert(__nsh_hv1, [component(RowActions, {
							style: { marginBottom: 12 },
							get children() {
								return [() => modeButton("倒计时（一次性）", draft.sleepMode === "countdown", () => {
									patchPowerScheduleDraft({ sleepMode: "countdown" });
								}), () => modeButton("每天固定时刻", draft.sleepMode === "daily", () => {
									patchPowerScheduleDraft({ sleepMode: "daily" });
								})];
							}
						}), () => draft.sleepMode === "countdown" ? (() => {
							const __nsh_hv4 = element("view");
							const __nsh_hv5 = element("text");
							bindProp(__nsh_hv5, "style", () => ({
								color: ADMIN_C.muted,
								fontSize: 12,
								marginBottom: 8
							}));
							const __nsh_hv6 = text("多少分钟后休眠（1 ~ 1440）");
							append(__nsh_hv5, __nsh_hv6);
							const __nsh_hv7 = element("input");
							bindProp(__nsh_hv7, "value", () => draft.sleepMinutes);
							prop(__nsh_hv7, "placeholder", "自定义分钟数");
							prop(__nsh_hv7, "onChange", (event) => {
								patchPowerScheduleDraft({ sleepMinutes: event.value });
							});
							prop(__nsh_hv7, "style", {
								...inputStyle,
								width: 180
							});
							append(__nsh_hv4, __nsh_hv5);
							append(__nsh_hv4, __nsh_hv7);
							insert(__nsh_hv4, component(RowActions, {
								style: { marginBottom: 9 },
								get children() {
									return [
										15,
										30,
										60,
										120
									].map((minutes) => component(Button, {
										label: `${minutes} 分钟`,
										get kind() {
											return draft.sleepMinutes === String(minutes) ? "primary" : "ghost";
										},
										onPress: () => {
											patchPowerScheduleDraft({ sleepMinutes: String(minutes) });
										}
									}));
								}
							}), __nsh_hv7);
							return __nsh_hv4;
						})() : (() => {
							const __nsh_hv8 = element("view");
							const __nsh_hv9 = element("text");
							bindProp(__nsh_hv9, "style", () => ({
								color: ADMIN_C.muted,
								fontSize: 12,
								marginBottom: 8
							}));
							const __nsh_hv10 = text("每日休眠时刻（本地时间 HH:MM）");
							append(__nsh_hv9, __nsh_hv10);
							const __nsh_hv11 = element("input");
							bindProp(__nsh_hv11, "value", () => draft.sleepAt);
							prop(__nsh_hv11, "placeholder", "23:30");
							prop(__nsh_hv11, "onChange", (event) => {
								patchPowerScheduleDraft({ sleepAt: event.value });
							});
							prop(__nsh_hv11, "style", {
								...inputStyle,
								width: 180
							});
							append(__nsh_hv8, __nsh_hv9);
							append(__nsh_hv8, __nsh_hv11);
							return __nsh_hv8;
						})()], __nsh_hv12);
						return __nsh_hv1;
					})() : null];
				}
			}),
			component(Card, {
				title: "定时唤醒",
				subtitle: "每日固定时刻由 Windows 唤醒定时器触发，需主板与电源计划允许 RTC 唤醒",
				get children() {
					return [component(ToggleRow, {
						label: "启用定时唤醒",
						detail: "到点自动从普通睡眠恢复；休眠（S4）与部分硬件不支持该能力",
						get enabled() {
							return draft.wakeEnabled;
						},
						onPress: () => {
							patchPowerScheduleDraft({ wakeEnabled: !draft.wakeEnabled });
						}
					}), () => draft.wakeEnabled ? (() => {
						const __nsh_hv13 = element("view");
						const __nsh_hv14 = element("text");
						bindProp(__nsh_hv14, "style", () => ({
							color: ADMIN_C.muted,
							fontSize: 12,
							marginBottom: 8
						}));
						const __nsh_hv15 = text("每日唤醒时刻（本地时间 HH:MM）");
						append(__nsh_hv14, __nsh_hv15);
						const __nsh_hv16 = element("input");
						bindProp(__nsh_hv16, "value", () => draft.wakeAt);
						prop(__nsh_hv16, "placeholder", "07:00");
						prop(__nsh_hv16, "onChange", (event) => {
							patchPowerScheduleDraft({ wakeAt: event.value });
						});
						prop(__nsh_hv16, "style", {
							...inputStyle,
							width: 180
						});
						append(__nsh_hv13, __nsh_hv14);
						append(__nsh_hv13, __nsh_hv16);
						return __nsh_hv13;
					})() : null];
				}
			}),
			component(Card, {
				title: "当前生效计划",
				subtitle: "与手机端控制中心共享同一份配置",
				get children() {
					return [
						component(DataRow, {
							label: "定时休眠",
							get value() {
								return status?.schedule?.sleep?.enabled ? status.schedule.sleep.mode === "countdown" ? `倒计时 ${status.schedule.sleep.countdown_minutes} 分钟` : `每天 ${status.schedule.sleep.daily_at ?? "—"}` : "未启用";
							}
						}),
						component(DataRow, {
							label: "定时唤醒",
							get value() {
								return status?.schedule?.wake?.enabled ? `每天 ${status.schedule.wake.daily_at ?? "—"}` : "未启用";
							}
						}),
						component(DataRow, {
							label: "下次休眠",
							get value() {
								return formatUnix(status?.next_sleep_at);
							}
						}),
						component(DataRow, {
							label: "下次唤醒",
							get value() {
								return formatUnix(status?.next_wake_at);
							}
						}),
						component(RowActions, {
							style: { marginTop: 12 },
							get children() {
								return [
									component(Button, {
										label: submitting ? "保存中…" : "保存定时计划",
										kind: "primary",
										disabled: disabled || submitting,
										onPress: () => {
											savePowerSchedule();
										}
									}),
									component(Button, {
										label: "清除全部定时",
										kind: "danger",
										disabled: disabled || submitting,
										onPress: () => {
											patchPowerScheduleDraft({
												sleepEnabled: false,
												wakeEnabled: false
											});
											savePowerSchedule();
										}
									}),
									component(Button, {
										label: "重新读取",
										onPress: () => {
											refresh();
										}
									})
								];
							}
						}),
						(() => {
							const __nsh_hv17 = element("text");
							bindProp(__nsh_hv17, "style", () => ({
								color: ADMIN_C.faint,
								fontSize: 11,
								marginTop: 12
							}));
							const __nsh_hv18 = text("提示：若定时唤醒保存失败，通常是主板 BIOS 或 Windows 电源设置未允许此程序唤醒计算机， 可在「设备管理器 → 网卡属性 → 电源管理」及 BIOS 中开启 RTC 唤醒后重试。");
							append(__nsh_hv17, __nsh_hv18);
							return __nsh_hv17;
						})()
					];
				}
			})
		]);
		return __nsh_hv0;
	})();
}

//#endregion
//#region src/admin_update.tsx
function SectionLabel$1(props) {
	return (() => {
		const __nsh_hv0 = element("text");
		bindProp(__nsh_hv0, "style", () => ({
			color: ADMIN_C.muted,
			fontSize: 12,
			marginBottom: 8
		}));
		insert(__nsh_hv0, () => props.text);
		return __nsh_hv0;
	})();
}
/** 更新阶段的中文标签与色调。 */
function updatePhase(phase) {
	switch (phase) {
		case "up_to_date": return {
			label: "已是最新",
			tone: "success"
		};
		case "available": return {
			label: "发现新版本",
			tone: "accent"
		};
		case "checking": return {
			label: "正在检查",
			tone: "gold"
		};
		case "downloading": return {
			label: "正在下载",
			tone: "gold"
		};
		case "ready": return {
			label: "已就绪，可安装",
			tone: "success"
		};
		case "installing": return {
			label: "正在安装",
			tone: "gold"
		};
		case "error": return {
			label: "出错",
			tone: "danger"
		};
		default: return {
			label: "未检查",
			tone: "muted"
		};
	}
}
/** 人类可读的字节数。 */
function bytes(value) {
	if (!Number.isFinite(value) || value <= 0) return "—";
	if (value < 1048576) return `${(value / 1024).toFixed(1)} KB`;
	return `${(value / 1024 / 1024).toFixed(1)} MB`;
}
function updatePage() {
	const state = update();
	const phase = updatePhase(state?.phase ?? "idle");
	const busy = Boolean(state?.busy);
	const canCheck = !busy;
	const canDownload = !busy && state?.phase === "available";
	const canInstall = !busy && state?.phase === "ready";
	return (() => {
		const __nsh_hv1 = element("scroll");
		prop(__nsh_hv1, "style", { flex: 1 });
		insert(__nsh_hv1, [component(ErrorBanner, {
			get text() {
				return error();
			},
			onRetry: () => {
				refresh();
			}
		}), component(Card, {
			title: "程序更新",
			subtitle: "从 GitHub Releases 检查新版本，后台下载并手动安装",
			get children() {
				return [
					(() => {
						const __nsh_hv2 = element("view");
						prop(__nsh_hv2, "style", {
							flexDirection: "row",
							alignItems: "center",
							gap: 10,
							marginBottom: 12
						});
						insert(__nsh_hv2, [component(Badge, {
							get label() {
								return phase.label;
							},
							get tone() {
								return phase.tone;
							}
						}), () => busy ? component(Badge, {
							label: "处理中…",
							tone: "gold"
						}) : null]);
						return __nsh_hv2;
					})(),
					component(DataRow, {
						label: "当前版本",
						get value() {
							return state?.current_version ?? "—";
						}
					}),
					component(DataRow, {
						label: "最新版本",
						get value() {
							return state?.latest_version ?? "—";
						}
					}),
					component(DataRow, {
						label: "更新说明",
						get value() {
							return state?.notes || "—";
						}
					}),
					() => state?.phase === "downloading" ? (() => {
						const __nsh_hv3 = element("view");
						prop(__nsh_hv3, "style", { marginTop: 12 });
						const __nsh_hv4 = element("view");
						bindProp(__nsh_hv4, "style", () => ({
							height: 8,
							borderRadius: 4,
							backgroundColor: ADMIN_C.surfaceAlt,
							marginTop: 8,
							overflow: "hidden"
						}));
						const __nsh_hv5 = element("view");
						bindProp(__nsh_hv5, "style", () => ({
							height: 8,
							borderRadius: 4,
							backgroundColor: ADMIN_C.accent,
							width: `${state?.progress ?? 0}%`
						}));
						append(__nsh_hv4, __nsh_hv5);
						append(__nsh_hv3, __nsh_hv4);
						insert(__nsh_hv3, component(DataRow, {
							label: "下载进度",
							get value() {
								return `${state?.progress ?? 0}% · ${bytes(state?.downloaded_bytes ?? 0)} / ${bytes(state?.total_bytes ?? 0)}`;
							}
						}), __nsh_hv4);
						return __nsh_hv3;
					})() : null,
					() => state?.error ? component(DataRow, {
						label: "最近错误",
						get value() {
							return state.error;
						},
						tone: "danger"
					}) : null,
					component(RowActions, {
						style: { marginTop: 14 },
						get children() {
							return [
								component(Button, {
									label: "检查更新",
									kind: "primary",
									disabled: !canCheck,
									onPress: () => {
										updateAction("check");
									}
								}),
								component(Button, {
									label: "下载更新",
									disabled: !canDownload,
									onPress: () => {
										updateAction("download");
									}
								}),
								component(Button, {
									label: "立即安装",
									kind: "danger",
									disabled: !canInstall,
									onPress: () => {
										updateAction("install");
									}
								}),
								component(Button, {
									label: "刷新状态",
									onPress: () => {
										loadUpdate();
									}
								})
							];
						}
					}),
					component(SectionLabel$1, { text: "检查到新版本后自动在后台下载并校验；下载完成后由你手动点「立即安装」。安装会退出桌面端、替换程序并自动重新登记服务。" })
				];
			}
		})]);
		return __nsh_hv1;
	})();
}

//#endregion
//#region src/admin_panels.tsx
function DeviceRow(props) {
	const device = props.device;
	return (() => {
		const __nsh_hv0 = element("view");
		bindProp(__nsh_hv0, "onPress", () => props.onPress);
		bindProp(__nsh_hv0, "style", () => ({
			flexDirection: "row",
			alignItems: "center",
			paddingVertical: 11,
			paddingHorizontal: 13,
			marginBottom: 8,
			borderRadius: 10,
			backgroundColor: props.selected ? ADMIN_C.cardActive : ADMIN_C.surfaceAlt,
			borderWidth: 1,
			borderColor: props.selected ? ADMIN_C.borderActive : ADMIN_C.border
		}));
		const __nsh_hv1 = element("view");
		bindProp(__nsh_hv1, "style", () => ({
			width: 9,
			height: 9,
			borderRadius: 5,
			backgroundColor: ADMIN_C.running,
			marginRight: 11
		}));
		const __nsh_hv2 = element("view");
		prop(__nsh_hv2, "style", { flex: 1 });
		const __nsh_hv3 = element("text");
		bindProp(__nsh_hv3, "style", () => ({
			color: ADMIN_C.text,
			fontSize: 15,
			fontWeight: "600"
		}));
		insert(__nsh_hv3, () => device.device_name || "未命名设备");
		const __nsh_hv4 = element("text");
		bindProp(__nsh_hv4, "style", () => ({
			color: ADMIN_C.faint,
			fontSize: 11,
			marginTop: 3
		}));
		insert(__nsh_hv4, () => device.id);
		append(__nsh_hv2, __nsh_hv3);
		append(__nsh_hv2, __nsh_hv4);
		append(__nsh_hv0, __nsh_hv1);
		append(__nsh_hv0, __nsh_hv2);
		insert(__nsh_hv0, () => props.selected ? component(Badge, {
			label: "已选中",
			tone: "accent"
		}) : null);
		return __nsh_hv0;
	})();
}
function devicesPage() {
	const page = devices();
	const failure = error();
	if (page === null) return component(LoadState, {
		title: "正在读取已配对设备…",
		error: failure,
		onRetry: () => {
			refresh();
		}
	});
	const list = listItems(page);
	const pending = snapshot()?.remote?.pending_pairing;
	const selected = selectedDeviceId();
	return (() => {
		const __nsh_hv5 = element("view");
		prop(__nsh_hv5, "style", {
			flex: 1,
			minHeight: 0
		});
		const __nsh_hv6 = element("scroll");
		prop(__nsh_hv6, "style", { flex: 1 });
		insert(__nsh_hv6, [
			component(ErrorBanner, {
				text: failure,
				onRetry: () => {
					refresh();
				}
			}),
			component(Card, {
				title: "已配对设备",
				subtitle: "撤销后该设备必须重新配对才能连接",
				get children() {
					return [() => list.length === 0 ? component(EmptyBlock, {
						title: "暂无已配对设备",
						detail: "在手机端扫描配对码或输入配对码添加设备"
					}) : list.map((device) => component(DeviceRow, {
						device,
						get selected() {
							return selected === device.id;
						},
						onPress: () => selectedDeviceId.update(() => device.id)
					})), component(RowActions, {
						style: { marginTop: 6 },
						get children() {
							return [component(Button, {
								label: "刷新列表",
								onPress: () => {
									refresh();
								}
							}), component(Button, {
								label: "撤销选中设备",
								kind: "danger",
								disabled: !selected,
								onPress: () => {
									if (!selected) return;
									action("revoke_device", { id: selected });
									selectedDeviceId.update(() => "");
								}
							})];
						}
					})];
				}
			}),
			component(Card, {
				title: "待确认配对",
				subtitle: "桌面端与手机端共用同一个配对码",
				get children() {
					return pending ? (() => {
						const __nsh_hv7 = element("view");
						const __nsh_hv8 = element("view");
						prop(__nsh_hv8, "style", {
							paddingVertical: 16,
							alignItems: "center"
						});
						const __nsh_hv9 = element("text");
						bindProp(__nsh_hv9, "style", () => ({
							color: ADMIN_C.muted,
							fontSize: 12
						}));
						const __nsh_hv10 = text("配对码");
						append(__nsh_hv9, __nsh_hv10);
						const __nsh_hv11 = element("text");
						bindProp(__nsh_hv11, "style", () => ({
							color: ADMIN_C.accent,
							fontSize: 40,
							fontWeight: "bold",
							letterSpacing: 6,
							marginTop: 4
						}));
						insert(__nsh_hv11, () => pending.pin || "------");
						const __nsh_hv12 = element("text");
						bindProp(__nsh_hv12, "style", () => ({
							color: ADMIN_C.faint,
							fontSize: 11,
							marginTop: 5
						}));
						const __nsh_hv13 = text("在手机端输入此配对码完成配对");
						append(__nsh_hv12, __nsh_hv13);
						append(__nsh_hv8, __nsh_hv9);
						append(__nsh_hv8, __nsh_hv11);
						append(__nsh_hv8, __nsh_hv12);
						append(__nsh_hv7, __nsh_hv8);
						insert(__nsh_hv7, [component(DataRow, {
							label: "设备名称",
							get value() {
								return pending.device_name || "未知设备";
							}
						}), component(DataRow, {
							label: "设备标识",
							get value() {
								return pending.device_id || "—";
							}
						})], __nsh_hv8);
						insert(__nsh_hv7, component(RowActions, {
							style: { justifyContent: "center" },
							get children() {
								return [component(Button, {
									label: "取消当前配对",
									kind: "danger",
									onPress: () => {
										action("cancel_pairing", { id: pending.request_id });
									}
								}), component(Button, {
									label: "刷新状态",
									onPress: () => {
										refresh();
									}
								})];
							}
						}));
						return __nsh_hv7;
					})() : component(EmptyBlock, {
						title: "当前没有等待确认的配对请求",
						detail: "手机端发起配对后，这里会显示配对码"
					});
				}
			})
		]);
		append(__nsh_hv5, __nsh_hv6);
		return __nsh_hv5;
	})();
}
function levelColor(level) {
	const text = String(level ?? "info").toLowerCase();
	if (text.includes("error")) return {
		fg: ADMIN_C.danger,
		bg: ADMIN_C.dangerSoft
	};
	if (text.includes("warn")) return {
		fg: ADMIN_C.gold,
		bg: ADMIN_C.goldSoft
	};
	if (text.includes("debug") || text.includes("trace")) return {
		fg: ADMIN_C.muted,
		bg: ADMIN_C.surfaceAlt
	};
	return {
		fg: ADMIN_C.accent,
		bg: ADMIN_C.accentSoft
	};
}
function formatTime(entry) {
	const ms = entry?.timestamp_ms ?? (entry?.timestamp ? entry.timestamp * 1e3 : Date.now());
	const date = new Date(ms);
	const pad = (value) => String(value).padStart(2, "0");
	return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
function LogRow(props) {
	const entry = props.entry;
	const tone = levelColor(entry.level);
	const level = String(entry.level ?? "info").toUpperCase();
	return (() => {
		const __nsh_hv14 = element("view");
		bindProp(__nsh_hv14, "style", () => ({
			flexDirection: "row",
			alignItems: "flex-start",
			paddingVertical: 10,
			paddingHorizontal: 12,
			marginBottom: 7,
			borderRadius: 9,
			backgroundColor: ADMIN_C.card,
			borderWidth: 1,
			borderColor: ADMIN_C.border
		}));
		const __nsh_hv15 = element("view");
		bindProp(__nsh_hv15, "style", () => ({
			width: 54,
			paddingVertical: 3,
			borderRadius: 8,
			backgroundColor: tone.bg,
			alignItems: "center",
			marginRight: 10
		}));
		const __nsh_hv16 = element("text");
		bindProp(__nsh_hv16, "style", () => ({
			color: tone.fg,
			fontSize: 10,
			fontWeight: "bold"
		}));
		insert(__nsh_hv16, level);
		append(__nsh_hv15, __nsh_hv16);
		const __nsh_hv17 = element("view");
		prop(__nsh_hv17, "style", { flex: 1 });
		const __nsh_hv18 = element("view");
		prop(__nsh_hv18, "style", {
			flexDirection: "row",
			justifyContent: "space-between"
		});
		const __nsh_hv19 = element("text");
		bindProp(__nsh_hv19, "style", () => ({
			color: ADMIN_C.muted,
			fontSize: 11
		}));
		insert(__nsh_hv19, () => entry.target || "qinglink");
		const __nsh_hv20 = element("text");
		bindProp(__nsh_hv20, "style", () => ({
			color: ADMIN_C.faint,
			fontSize: 11
		}));
		insert(__nsh_hv20, () => formatTime(entry));
		append(__nsh_hv18, __nsh_hv19);
		append(__nsh_hv18, __nsh_hv20);
		const __nsh_hv21 = element("text");
		bindProp(__nsh_hv21, "style", () => ({
			color: ADMIN_C.textSoft,
			fontSize: 12,
			marginTop: 3
		}));
		insert(__nsh_hv21, () => entry.message || "");
		append(__nsh_hv17, __nsh_hv18);
		append(__nsh_hv17, __nsh_hv21);
		append(__nsh_hv14, __nsh_hv15);
		append(__nsh_hv14, __nsh_hv17);
		return __nsh_hv14;
	})();
}
function logsPage() {
	const page = logs();
	const failure = error();
	if (page === null) return component(LoadState, {
		title: "正在读取日志…",
		error: failure,
		onRetry: () => {
			refresh();
		}
	});
	const list = listItems(page);
	const total = typeof page?.total === "number" ? page.total : list.length;
	return (() => {
		const __nsh_hv22 = element("view");
		prop(__nsh_hv22, "style", {
			flex: 1,
			minHeight: 0
		});
		const __nsh_hv23 = element("view");
		prop(__nsh_hv23, "style", {
			flexDirection: "row",
			gap: 9,
			marginBottom: 10
		});
		const __nsh_hv24 = element("input");
		bindProp(__nsh_hv24, "value", () => search());
		prop(__nsh_hv24, "placeholder", "按关键字搜索日志内容");
		prop(__nsh_hv24, "onChange", (event) => search.update(() => event.value));
		prop(__nsh_hv24, "style", {
			...inputStyle,
			flex: 1
		});
		append(__nsh_hv23, __nsh_hv24);
		insert(__nsh_hv23, [component(Button, {
			label: "查询",
			kind: "primary",
			onPress: () => {
				refresh();
			}
		}), component(Button, {
			label: "清空内存日志",
			kind: "danger",
			onPress: () => {
				action("clear_logs");
			}
		})]);
		const __nsh_hv25 = element("text");
		bindProp(__nsh_hv25, "style", () => ({
			color: ADMIN_C.muted,
			fontSize: 12,
			marginBottom: 9
		}));
		const __nsh_hv26 = text("共 ");
		const __nsh_hv27 = text(" 条匹配记录 · 已显示最近 ");
		const __nsh_hv28 = text(" 条 · 磁盘日志文件保留");
		append(__nsh_hv25, __nsh_hv26);
		append(__nsh_hv25, __nsh_hv27);
		append(__nsh_hv25, __nsh_hv28);
		insert(__nsh_hv25, total, __nsh_hv27);
		insert(__nsh_hv25, () => list.length, __nsh_hv28);
		const __nsh_hv29 = element("scroll");
		prop(__nsh_hv29, "style", { flex: 1 });
		insert(__nsh_hv29, () => list.length === 0 ? component(Card, { get children() {
			return component(EmptyBlock, {
				title: "没有匹配的日志",
				detail: "调整关键字后重新查询，或等待产生新日志"
			});
		} }) : list.map((entry) => component(LogRow, { entry })));
		append(__nsh_hv22, __nsh_hv23);
		append(__nsh_hv22, __nsh_hv25);
		append(__nsh_hv22, __nsh_hv29);
		insert(__nsh_hv22, component(ErrorBanner, {
			text: failure,
			onRetry: () => {
				refresh();
			}
		}), __nsh_hv25);
		return __nsh_hv22;
	})();
}

//#endregion
//#region src/admin.tsx
const __nsh_ht0 = template(["view", { style: { flex: 1 } }]);
const SECTION_GLYPH = {
	overview: "◈",
	apps: "▦",
	devices: "◉",
	logs: "≡",
	update: "⇧",
	settings: "⚙",
	diagnostics: "✦"
};
function navItem(props) {
	const active = section() === props.item;
	return (() => {
		const __nsh_hv0 = element("view");
		bindProp(__nsh_hv0, "onPress", () => props.onPress);
		bindProp(__nsh_hv0, "style", () => ({
			flexDirection: "row",
			alignItems: "center",
			paddingVertical: 11,
			paddingHorizontal: 12,
			marginBottom: 7,
			borderRadius: 10,
			backgroundColor: active ? ADMIN_C.accentSoft : "transparent",
			borderWidth: 1,
			borderColor: active ? ADMIN_C.borderActive : "transparent"
		}));
		const __nsh_hv1 = element("view");
		bindProp(__nsh_hv1, "style", () => ({
			width: 4,
			height: 22,
			borderRadius: 2,
			backgroundColor: active ? ADMIN_C.accent : "transparent",
			marginRight: 10
		}));
		const __nsh_hv2 = element("text");
		bindProp(__nsh_hv2, "style", () => ({
			color: active ? ADMIN_C.accent : ADMIN_C.muted,
			fontSize: 15,
			width: 22
		}));
		insert(__nsh_hv2, () => SECTION_GLYPH[props.item]);
		const __nsh_hv3 = element("text");
		bindProp(__nsh_hv3, "style", () => ({
			color: active ? ADMIN_C.text : ADMIN_C.textSoft,
			fontSize: 14,
			fontWeight: active ? "bold" : "normal"
		}));
		insert(__nsh_hv3, () => SECTION_LABEL[props.item]);
		append(__nsh_hv0, __nsh_hv1);
		append(__nsh_hv0, __nsh_hv2);
		append(__nsh_hv0, __nsh_hv3);
		return __nsh_hv0;
	})();
}
function nav() {
	return (() => {
		const __nsh_hv4 = element("view");
		bindProp(__nsh_hv4, "style", () => ({
			width: 200,
			backgroundColor: ADMIN_C.surface,
			paddingTop: 24,
			paddingHorizontal: 14,
			borderRightWidth: 1,
			borderColor: ADMIN_C.border
		}));
		const __nsh_hv5 = element("view");
		prop(__nsh_hv5, "style", {
			flexDirection: "row",
			alignItems: "center",
			gap: 9,
			paddingHorizontal: 6
		});
		const __nsh_hv6 = element("view");
		bindProp(__nsh_hv6, "style", () => ({
			width: 9,
			height: 32,
			borderRadius: 4,
			backgroundColor: ADMIN_C.accent
		}));
		const __nsh_hv7 = element("view");
		const __nsh_hv8 = element("text");
		bindProp(__nsh_hv8, "style", () => ({
			color: ADMIN_C.text,
			fontSize: 22,
			fontWeight: "bold"
		}));
		const __nsh_hv9 = text("QingLink");
		append(__nsh_hv8, __nsh_hv9);
		const __nsh_hv10 = element("text");
		bindProp(__nsh_hv10, "style", () => ({
			color: ADMIN_C.faint,
			fontSize: 9,
			letterSpacing: 2,
			marginTop: 2
		}));
		const __nsh_hv11 = text("CONTROL CENTER");
		append(__nsh_hv10, __nsh_hv11);
		append(__nsh_hv7, __nsh_hv8);
		append(__nsh_hv7, __nsh_hv10);
		append(__nsh_hv5, __nsh_hv6);
		append(__nsh_hv5, __nsh_hv7);
		const __nsh_hv12 = element("view");
		bindProp(__nsh_hv12, "style", () => ({
			height: 1,
			backgroundColor: ADMIN_C.border,
			marginVertical: 18
		}));
		const __nsh_hv13 = clone(__nsh_ht0);
		const __nsh_hv14 = element("view");
		bindProp(__nsh_hv14, "style", () => ({
			height: 1,
			backgroundColor: ADMIN_C.border,
			marginBottom: 12
		}));
		const __nsh_hv15 = element("text");
		bindProp(__nsh_hv15, "style", () => ({
			color: ADMIN_C.faint,
			fontSize: 10,
			marginTop: 6,
			marginBottom: 12,
			textAlign: "center"
		}));
		const __nsh_hv16 = text("读不到服务时点这里重装并重新授权");
		append(__nsh_hv15, __nsh_hv16);
		const __nsh_hv17 = element("text");
		bindProp(__nsh_hv17, "style", () => ({
			color: ADMIN_C.faint,
			fontSize: 10,
			marginTop: 8,
			marginBottom: 16,
			textAlign: "center"
		}));
		const __nsh_hv18 = text("左键再次点击托盘可回到这里");
		append(__nsh_hv17, __nsh_hv18);
		append(__nsh_hv4, __nsh_hv5);
		append(__nsh_hv4, __nsh_hv12);
		append(__nsh_hv4, __nsh_hv13);
		append(__nsh_hv4, __nsh_hv14);
		append(__nsh_hv4, __nsh_hv15);
		append(__nsh_hv4, __nsh_hv17);
		insert(__nsh_hv4, () => SECTIONS.map((item) => navItem({
			item,
			onPress: () => switchSection(item)
		})), __nsh_hv13);
		insert(__nsh_hv4, component(Button, {
			label: "安装 / 修复服务",
			kind: "primary",
			onPress: () => {
				action("repair");
			}
		}), __nsh_hv15);
		insert(__nsh_hv4, component(Button, {
			label: "关闭管理窗口",
			onPress: () => {
				invoke$1("close_panel");
			}
		}), __nsh_hv17);
		return __nsh_hv4;
	})();
}
function header() {
	const status = message$1();
	return (() => {
		const __nsh_hv19 = element("view");
		prop(__nsh_hv19, "style", {
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "space-between",
			marginBottom: 16
		});
		const __nsh_hv20 = element("view");
		prop(__nsh_hv20, "style", { flex: 1 });
		const __nsh_hv21 = element("text");
		bindProp(__nsh_hv21, "style", () => ({
			color: ADMIN_C.text,
			fontSize: 24,
			fontWeight: "bold"
		}));
		insert(__nsh_hv21, () => SECTION_LABEL[section()]);
		const __nsh_hv22 = element("text");
		bindProp(__nsh_hv22, "style", () => ({
			color: ADMIN_C.muted,
			fontSize: 12,
			marginTop: 4
		}));
		insert(__nsh_hv22, () => SECTION_SUBTITLE[section()]);
		append(__nsh_hv20, __nsh_hv21);
		append(__nsh_hv20, __nsh_hv22);
		const __nsh_hv23 = element("view");
		prop(__nsh_hv23, "style", {
			flexDirection: "row",
			alignItems: "center",
			gap: 8
		});
		insert(__nsh_hv23, [() => busy$1() ? component(Badge, {
			label: "处理中…",
			tone: "gold"
		}) : null, () => status ? component(Badge, {
			label: status,
			get tone() {
				return status.startsWith("失败") ? "danger" : "accent";
			}
		}) : null]);
		append(__nsh_hv19, __nsh_hv20);
		append(__nsh_hv19, __nsh_hv23);
		return __nsh_hv19;
	})();
}
function SectionLabel(props) {
	return (() => {
		const __nsh_hv24 = element("text");
		bindProp(__nsh_hv24, "style", () => ({
			color: ADMIN_C.muted,
			fontSize: 12,
			marginBottom: 8
		}));
		insert(__nsh_hv24, () => props.text);
		return __nsh_hv24;
	})();
}
function overview() {
	const snap = snapshot();
	const failure = error();
	if (!snap) return component(LoadState, {
		title: "正在读取服务状态…",
		error: failure,
		onRetry: () => {
			refresh();
		}
	});
	const service = snap.service ?? {};
	const remote = snap.remote ?? {};
	const remoteError = snap.remote_error ?? "";
	const catalog = snap.catalog ?? {};
	const install = snap.install ?? {};
	const logsStats = snap.logs ?? {};
	const pending = remote.pending_pairing;
	const connected = Boolean(service.connected);
	const paused = Boolean(remote.paused ?? service.paused);
	const networkReady = Boolean(remote.network_ready ?? service.network_ready);
	const healthy = connected && !paused && !remoteError;
	return (() => {
		const __nsh_hv25 = element("scroll");
		prop(__nsh_hv25, "style", { flex: 1 });
		const __nsh_hv32 = element("view");
		prop(__nsh_hv32, "style", {
			flexDirection: "row",
			marginBottom: 14
		});
		insert(__nsh_hv32, [
			component(StatCard, {
				label: "游戏",
				get value() {
					return String(catalog?.game?.total ?? "—");
				},
				get hint() {
					return `常用 ${catalog?.game?.favorite ?? 0} · 隐藏 ${catalog?.game?.hidden ?? 0}`;
				}
			}),
			component(StatCard, {
				label: "应用",
				get value() {
					return String(catalog?.app?.total ?? "—");
				},
				tone: "gold",
				get hint() {
					return `常用 ${catalog?.app?.favorite ?? 0} · 隐藏 ${catalog?.app?.hidden ?? 0}`;
				}
			}),
			component(StatCard, {
				label: "已配对设备",
				get value() {
					return String(remote.device_count ?? "—");
				},
				tone: "success",
				hint: "已授权可连接的手机"
			}),
			component(StatCard, {
				label: "内存日志",
				get value() {
					return String(logsStats.buffer_len ?? "—");
				},
				get hint() {
					return `共 ${logsStats.total ?? 0} 条`;
				}
			})
		]);
		append(__nsh_hv25, __nsh_hv32);
		insert(__nsh_hv25, [
			component(ErrorBanner, {
				text: failure,
				onRetry: () => {
					refresh();
				}
			}),
			() => remoteError && !failure ? component(ErrorBanner, {
				text: `服务管理通道不可用：${remoteError}。请点左侧「安装 / 修复服务」完成重装与重新授权。`,
				onRetry: () => {
					refresh();
				}
			}) : null,
			component(Card, {
				get style() {
					return {
						backgroundColor: healthy ? ADMIN_C.card : ADMIN_C.surface,
						borderColor: healthy ? ADMIN_C.border : ADMIN_C.danger
					};
				},
				get children() {
					return (() => {
						const __nsh_hv26 = element("view");
						prop(__nsh_hv26, "style", {
							flexDirection: "row",
							alignItems: "center"
						});
						const __nsh_hv27 = element("view");
						bindProp(__nsh_hv27, "style", () => ({
							width: 12,
							height: 12,
							borderRadius: 6,
							marginRight: 12,
							backgroundColor: healthy ? ADMIN_C.running : paused ? ADMIN_C.gold : ADMIN_C.danger
						}));
						const __nsh_hv28 = element("view");
						prop(__nsh_hv28, "style", { flex: 1 });
						const __nsh_hv29 = element("text");
						bindProp(__nsh_hv29, "style", () => ({
							color: ADMIN_C.text,
							fontSize: 18,
							fontWeight: "bold"
						}));
						insert(__nsh_hv29, healthy ? "服务运行正常" : paused ? "服务已暂停" : remoteError ? "服务管理接口未授权或不可用" : "服务暂不可用");
						const __nsh_hv30 = element("text");
						bindProp(__nsh_hv30, "style", () => ({
							color: ADMIN_C.muted,
							fontSize: 12,
							marginTop: 4
						}));
						insert(__nsh_hv30, [() => linkLabel(service), () => service.last_error ? ` · ${service.last_error}` : ""]);
						append(__nsh_hv28, __nsh_hv29);
						append(__nsh_hv28, __nsh_hv30);
						insert(__nsh_hv28, () => remoteError && !paused ? (() => {
							const __nsh_hv31 = element("text");
							bindProp(__nsh_hv31, "style", () => ({
								color: ADMIN_C.danger,
								fontSize: 12,
								marginTop: 4
							}));
							insert(__nsh_hv31, remoteError);
							return __nsh_hv31;
						})() : null);
						append(__nsh_hv26, __nsh_hv27);
						append(__nsh_hv26, __nsh_hv28);
						insert(__nsh_hv26, component(RowActions, { get children() {
							return [
								component(Button, {
									label: paused ? "恢复服务" : "暂停服务",
									onPress: () => {
										action(paused ? "resume" : "pause");
									}
								}),
								component(Button, {
									label: "重新连接",
									onPress: () => {
										action("reconnect");
									}
								}),
								component(Button, {
									label: "刷新",
									kind: "primary",
									onPress: () => {
										refresh();
									}
								})
							];
						} }));
						return __nsh_hv26;
					})();
				}
			})
		], __nsh_hv32);
		insert(__nsh_hv25, [
			() => pending ? component(Card, {
				title: "待确认的配对请求",
				get children() {
					return (() => {
						const __nsh_hv33 = element("view");
						prop(__nsh_hv33, "style", {
							flexDirection: "row",
							alignItems: "center",
							justifyContent: "space-between"
						});
						const __nsh_hv34 = element("view");
						const __nsh_hv35 = element("text");
						bindProp(__nsh_hv35, "style", () => ({
							color: ADMIN_C.text,
							fontSize: 14,
							fontWeight: "600"
						}));
						insert(__nsh_hv35, () => pending.device_name || "未知设备");
						const __nsh_hv36 = element("text");
						bindProp(__nsh_hv36, "style", () => ({
							color: ADMIN_C.faint,
							fontSize: 11,
							marginTop: 3
						}));
						insert(__nsh_hv36, () => pending.device_id);
						append(__nsh_hv34, __nsh_hv35);
						append(__nsh_hv34, __nsh_hv36);
						const __nsh_hv37 = element("view");
						prop(__nsh_hv37, "style", {
							flexDirection: "row",
							alignItems: "center",
							gap: 14
						});
						const __nsh_hv38 = element("text");
						bindProp(__nsh_hv38, "style", () => ({
							color: ADMIN_C.accent,
							fontSize: 30,
							fontWeight: "bold",
							letterSpacing: 5
						}));
						insert(__nsh_hv38, () => pending.pin || "------");
						append(__nsh_hv37, __nsh_hv38);
						insert(__nsh_hv37, component(Button, {
							label: "取消配对",
							kind: "danger",
							onPress: () => {
								action("cancel_pairing", { id: pending.request_id });
							}
						}));
						append(__nsh_hv33, __nsh_hv34);
						append(__nsh_hv33, __nsh_hv37);
						return __nsh_hv33;
					})();
				}
			}) : null,
			component(Card, {
				title: "服务与链路",
				get children() {
					return [
						component(DataRow, {
							label: "管理链路",
							get value() {
								return linkLabel(service);
							},
							tone: connected ? "success" : "danger"
						}),
						component(DataRow, {
							label: "网络就绪",
							value: networkReady ? "已就绪" : "未就绪",
							tone: networkReady ? "success" : "danger"
						}),
						component(DataRow, {
							label: "服务地址",
							get value() {
								return remote.address ?? service.address ?? "—";
							}
						}),
						component(DataRow, {
							label: "服务端版本",
							get value() {
								return remote.app_version ?? service.service_app_version ?? "—";
							}
						}),
						component(DataRow, {
							label: "协议版本",
							get value() {
								return service.version_mismatch ? `兼容模式（服务 ${service.service_version ?? "旧"} / 桌面端 ${service.expected_version ?? "—"}）` : stringify(service.service_version);
							},
							get tone() {
								return service.version_mismatch ? "danger" : "normal";
							}
						})
					];
				}
			}),
			component(Card, {
				title: "桌面端与安装",
				get children() {
					return [
						component(DataRow, {
							label: "安全输入服务",
							get value() {
								return install.available ? "可用" : install.detail || "未就绪";
							},
							get tone() {
								return install.available ? "success" : "danger";
							}
						}),
						component(DataRow, {
							label: "服务二进制",
							get value() {
								return install.service_binary_matches ? "与内嵌版本一致" : "需要修复更新";
							},
							get tone() {
								return install.service_binary_matches ? "success" : "danger";
							}
						}),
						component(DataRow, {
							label: "安装详情",
							get value() {
								return install.detail || "—";
							}
						}),
						component(RowActions, {
							style: { marginTop: 12 },
							get children() {
								return component(Button, {
									label: "重启服务",
									onPress: () => {
										action("restart_service");
									}
								});
							}
						})
					];
				}
			})
		]);
		return __nsh_hv25;
	})();
}
function settings() {
	const snap = snapshot();
	const settings = snap?.settings ?? {};
	if (!snap) return component(LoadState, {
		title: "正在读取设置…",
		get error() {
			return error();
		},
		onRetry: () => {
			refresh();
		}
	});
	return (() => {
		const __nsh_hv39 = element("scroll");
		prop(__nsh_hv39, "style", { flex: 1 });
		insert(__nsh_hv39, [
			component(ErrorBanner, {
				get text() {
					return error();
				},
				onRetry: () => {
					refresh();
				}
			}),
			component(Card, {
				title: "桌面端行为",
				subtitle: "点击整行即可切换开关，修改会立即生效并同步到托盘/手机端",
				get children() {
					return [
						component(ToggleRow, {
							label: "开机自启",
							detail: "随 Windows 启动自动运行桌面端",
							get enabled() {
								return Boolean(settings.autostart);
							},
							onPress: () => {
								action("autostart", { enabled: !settings.autostart });
							}
						}),
						component(ToggleRow, {
							label: "保持唤醒",
							detail: "阻止系统休眠与息屏；由服务进程统一持有，托盘与手机端共用同一状态",
							get enabled() {
								return Boolean(settings.keep_awake);
							},
							onPress: () => {
								action("keep_awake", { enabled: !settings.keep_awake });
							}
						}),
						component(ToggleRow, {
							label: "手柄窗口",
							detail: "按 Xbox 键唤起手柄快捷面板；关闭后仍可用托盘打开管理窗口",
							get enabled() {
								return settings.gamepad_panel !== false;
							},
							onPress: () => {
								action("gamepad_panel", { enabled: settings.gamepad_panel === false });
							}
						}),
						component(ToggleRow, {
							label: "调试日志",
							detail: "日志级别切到 debug，日志量会显著增加；偏好会持久化保存",
							get enabled() {
								return Boolean(settings.debug_log);
							},
							onPress: () => {
								action("debug_log", { enabled: !settings.debug_log });
							}
						})
					];
				}
			}),
			() => powerScheduleCard(),
			component(Card, {
				title: "维护",
				subtitle: "关闭 / 重启服务会触发管理员权限提示（UAC）",
				get children() {
					return [component(RowActions, { get children() {
						return [
							component(Button, {
								label: "关闭服务",
								kind: "danger",
								onPress: () => {
									action("stop_service");
								}
							}),
							component(Button, {
								label: "重启服务",
								onPress: () => {
									action("restart_service");
								}
							}),
							component(Button, {
								label: "重新读取设置",
								onPress: () => {
									refresh();
								}
							}),
							component(Button, {
								label: "退出桌面端",
								kind: "danger",
								onPress: () => {
									action("exit_desktop");
								}
							})
						];
					} }), component(SectionLabel, { text: "退出桌面端只关闭托盘与管理界面，服务继续运行；服务仅在「关闭服务」中手动停止，关闭后手机远程与安全输入将不可用。" })];
				}
			})
		]);
		return __nsh_hv39;
	})();
}
function diagnostics() {
	const snap = snapshot();
	if (!snap) return component(LoadState, {
		title: "正在收集诊断信息…",
		get error() {
			return error();
		},
		onRetry: () => {
			refresh();
		}
	});
	const service = snap.service ?? {};
	const install = snap.install ?? {};
	const logsStats = snap.logs ?? {};
	return (() => {
		const __nsh_hv40 = element("scroll");
		prop(__nsh_hv40, "style", { flex: 1 });
		insert(__nsh_hv40, [
			component(ErrorBanner, {
				get text() {
					return error();
				},
				onRetry: () => {
					refresh();
				}
			}),
			component(Card, {
				title: "链路与服务",
				get children() {
					return [
						component(DataRow, {
							label: "桌面端进程",
							value: "QingLink.exe"
						}),
						component(DataRow, {
							label: "管理链路状态",
							get value() {
								return linkLabel(service);
							},
							get tone() {
								return service.connected ? "success" : "danger";
							}
						}),
						component(DataRow, {
							label: "服务协议版本",
							get value() {
								return stringify(service.service_version);
							}
						}),
						component(DataRow, {
							label: "协议期望版本",
							get value() {
								return stringify(service.expected_version);
							}
						}),
						component(DataRow, {
							label: "服务端产品版本",
							get value() {
								return service.service_app_version ?? "—";
							}
						}),
						component(DataRow, {
							label: "最近错误",
							get value() {
								return service.last_error ?? "无";
							},
							get tone() {
								return service.last_error ? "danger" : "success";
							}
						}),
						component(RowActions, {
							style: { marginTop: 12 },
							get children() {
								return [component(Button, {
									label: "重新读取",
									kind: "primary",
									onPress: () => {
										refresh();
									}
								}), component(Button, {
									label: "重新连接",
									onPress: () => {
										action("reconnect");
									}
								})];
							}
						})
					];
				}
			}),
			component(Card, {
				title: "安全输入安装状态",
				get children() {
					return [
						component(DataRow, {
							label: "内嵌安装包",
							get value() {
								return install.package_available ? "可用" : "缺失";
							},
							get tone() {
								return install.package_available ? "success" : "danger";
							}
						}),
						component(DataRow, {
							label: "服务已安装",
							get value() {
								return install.service_installed ? "是" : "否";
							},
							get tone() {
								return install.service_installed ? "success" : "danger";
							}
						}),
						component(DataRow, {
							label: "服务运行中",
							get value() {
								return install.service_running ? "是" : "否";
							},
							get tone() {
								return install.service_running ? "success" : "danger";
							}
						}),
						component(DataRow, {
							label: "二进制一致",
							get value() {
								return install.service_binary_matches ? "是" : "否";
							},
							get tone() {
								return install.service_binary_matches ? "success" : "danger";
							}
						}),
						component(DataRow, {
							label: "健康检查就绪",
							get value() {
								return install.network_ready ? "是" : "否";
							},
							get tone() {
								return install.network_ready ? "success" : "danger";
							}
						}),
						component(DataRow, {
							label: "结论",
							get value() {
								return install.detail || "—";
							},
							get tone() {
								return install.available ? "success" : "danger";
							}
						})
					];
				}
			}),
			component(Card, {
				title: "日志与数据",
				get children() {
					return [
						component(DataRow, {
							label: "内存日志条数",
							get value() {
								return stringify(logsStats.buffer_len);
							}
						}),
						component(DataRow, {
							label: "内存缓冲上限",
							get value() {
								return stringify(logsStats.buffer_capacity);
							}
						}),
						component(DataRow, {
							label: "日志总数",
							get value() {
								return stringify(logsStats.total);
							}
						}),
						component(DataRow, {
							label: "级别分布",
							get value() {
								return JSON.stringify(logsStats.by_level ?? {});
							}
						}),
						component(DataRow, {
							label: "日志文件数",
							get value() {
								return stringify((logsStats.files ?? []).length);
							}
						})
					];
				}
			})
		]);
		return __nsh_hv40;
	})();
}
function content() {
	const current = section();
	if (current === "apps") return appsPage();
	if (current === "devices") return devicesPage();
	if (current === "logs") return logsPage();
	if (current === "update") return updatePage();
	if (current === "settings") return settings();
	if (current === "diagnostics") return diagnostics();
	return overview();
}
function AdminApp() {
	initAdmin();
	return (() => {
		const __nsh_hv41 = element("view");
		prop(__nsh_hv41, "testID", "admin-root");
		bindProp(__nsh_hv41, "style", () => ({
			flex: 1,
			flexDirection: "row",
			backgroundColor: ADMIN_C.bg
		}));
		const __nsh_hv42 = element("view");
		prop(__nsh_hv42, "style", {
			flex: 1,
			minHeight: 0,
			padding: 24
		});
		const __nsh_hv43 = element("view");
		prop(__nsh_hv43, "style", {
			flex: 1,
			minHeight: 0
		});
		insert(__nsh_hv43, () => content());
		append(__nsh_hv42, __nsh_hv43);
		insert(__nsh_hv42, () => header(), __nsh_hv43);
		append(__nsh_hv41, __nsh_hv42);
		insert(__nsh_hv41, () => nav(), __nsh_hv42);
		return __nsh_hv41;
	})();
}

//#endregion
//#region src/ui.tsx
/** 顶部品牌头：连接状态 + 可点击的关闭按钮（鼠标与键盘都能关闭面板）。 */
function Header(props) {
	return (() => {
		const __nsh_hv0 = element("view");
		prop(__nsh_hv0, "style", {
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "space-between"
		});
		const __nsh_hv1 = element("view");
		prop(__nsh_hv1, "style", {
			flexDirection: "row",
			alignItems: "center",
			gap: 11
		});
		const __nsh_hv2 = element("view");
		bindProp(__nsh_hv2, "style", () => ({
			width: 8,
			height: 30,
			borderRadius: 4,
			backgroundColor: C.accent
		}));
		const __nsh_hv3 = element("view");
		const __nsh_hv4 = element("text");
		bindProp(__nsh_hv4, "style", () => ({
			color: C.text,
			fontSize: 27,
			fontWeight: "bold",
			letterSpacing: 1
		}));
		const __nsh_hv5 = text("QingLink");
		append(__nsh_hv4, __nsh_hv5);
		const __nsh_hv6 = element("text");
		bindProp(__nsh_hv6, "style", () => ({
			color: C.faint,
			fontSize: 10,
			letterSpacing: 2,
			marginTop: 3
		}));
		const __nsh_hv7 = text("GAMEPAD COMMAND CENTER");
		append(__nsh_hv6, __nsh_hv7);
		append(__nsh_hv3, __nsh_hv4);
		append(__nsh_hv3, __nsh_hv6);
		append(__nsh_hv1, __nsh_hv2);
		append(__nsh_hv1, __nsh_hv3);
		const __nsh_hv8 = element("view");
		prop(__nsh_hv8, "style", {
			flexDirection: "row",
			alignItems: "center",
			gap: 8
		});
		const __nsh_hv9 = element("view");
		bindProp(__nsh_hv9, "style", () => ({
			flexDirection: "row",
			alignItems: "center",
			gap: 6,
			paddingVertical: 6,
			paddingHorizontal: 12,
			borderRadius: 16,
			backgroundColor: C.accentSoft
		}));
		const __nsh_hv10 = element("view");
		bindProp(__nsh_hv10, "style", () => ({
			width: 6,
			height: 6,
			borderRadius: 3,
			backgroundColor: C.accent
		}));
		const __nsh_hv11 = element("text");
		bindProp(__nsh_hv11, "style", () => ({
			color: C.accent,
			fontSize: 11,
			fontWeight: "bold"
		}));
		const __nsh_hv12 = text("已连接");
		append(__nsh_hv11, __nsh_hv12);
		append(__nsh_hv9, __nsh_hv10);
		append(__nsh_hv9, __nsh_hv11);
		const __nsh_hv13 = element("view");
		prop(__nsh_hv13, "accessibilityLabel", "关闭面板");
		bindProp(__nsh_hv13, "onPress", () => props.onClose);
		bindProp(__nsh_hv13, "style", () => ({
			width: 30,
			height: 30,
			borderRadius: 15,
			alignItems: "center",
			justifyContent: "center",
			backgroundColor: C.surfaceAlt,
			borderWidth: 1,
			borderColor: C.border
		}));
		const __nsh_hv14 = element("text");
		bindProp(__nsh_hv14, "style", () => ({
			color: C.muted,
			fontSize: 14,
			fontWeight: "bold"
		}));
		const __nsh_hv15 = text("✕");
		append(__nsh_hv14, __nsh_hv15);
		append(__nsh_hv13, __nsh_hv14);
		append(__nsh_hv8, __nsh_hv9);
		append(__nsh_hv8, __nsh_hv13);
		append(__nsh_hv0, __nsh_hv1);
		append(__nsh_hv0, __nsh_hv8);
		return __nsh_hv0;
	})();
}
/** 顶部页签栏：等宽分段控件，支持鼠标点击切换。 */
function TabBar(props) {
	return (() => {
		const __nsh_hv16 = element("view");
		bindProp(__nsh_hv16, "style", () => ({
			flexDirection: "row",
			gap: 4,
			marginTop: 22,
			marginBottom: 20,
			padding: 4,
			borderRadius: 11,
			backgroundColor: C.surfaceAlt
		}));
		insert(__nsh_hv16, () => TABS.map((item) => {
			const active = props.active === item;
			return (() => {
				const __nsh_hv17 = element("view");
				prop(__nsh_hv17, "onPress", () => props.onSelect?.(item));
				bindProp(__nsh_hv17, "style", () => ({
					flex: 1,
					paddingVertical: 10,
					borderRadius: 8,
					backgroundColor: active ? C.surface : C.surfaceAlt,
					borderWidth: 1,
					borderColor: active ? C.border : "transparent",
					alignItems: "center"
				}));
				const __nsh_hv18 = element("text");
				bindProp(__nsh_hv18, "style", () => ({
					color: active ? C.accent : C.muted,
					fontSize: 15,
					fontWeight: active ? "bold" : "normal",
					letterSpacing: 2
				}));
				insert(__nsh_hv18, () => TAB_LABEL[item]);
				append(__nsh_hv17, __nsh_hv18);
				return __nsh_hv17;
			})();
		}));
		return __nsh_hv16;
	})();
}
/** 分区标题：中文名 + 数量。 */
function SectionTitle(props) {
	return (() => {
		const __nsh_hv19 = element("view");
		prop(__nsh_hv19, "style", {
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "space-between",
			marginBottom: 12
		});
		const __nsh_hv20 = element("text");
		bindProp(__nsh_hv20, "style", () => ({
			color: C.text,
			fontSize: 15,
			fontWeight: "bold",
			letterSpacing: 1
		}));
		insert(__nsh_hv20, () => props.title);
		append(__nsh_hv19, __nsh_hv20);
		insert(__nsh_hv19, () => props.count !== void 0 ? (() => {
			const __nsh_hv21 = element("text");
			bindProp(__nsh_hv21, "style", () => ({
				color: C.faint,
				fontSize: 11
			}));
			const __nsh_hv22 = text(" 项");
			append(__nsh_hv21, __nsh_hv22);
			insert(__nsh_hv21, () => props.count, __nsh_hv22);
			return __nsh_hv21;
		})() : null);
		return __nsh_hv19;
	})();
}
/** 有图标就显示图标，否则用名称首字占位。 */
function GameIcon(props) {
	if (props.icon) return (() => {
		const __nsh_hv23 = element("image");
		bindProp(__nsh_hv23, "src", () => props.icon);
		bindProp(__nsh_hv23, "style", () => ({
			width: 46,
			height: 46,
			borderRadius: 9,
			backgroundColor: C.surfaceAlt
		}));
		return __nsh_hv23;
	})();
	return (() => {
		const __nsh_hv24 = element("view");
		bindProp(__nsh_hv24, "style", () => ({
			width: 46,
			height: 46,
			borderRadius: 9,
			backgroundColor: props.selected ? C.accentSoft : C.surfaceAlt,
			alignItems: "center",
			justifyContent: "center"
		}));
		const __nsh_hv25 = element("text");
		bindProp(__nsh_hv25, "style", () => ({
			color: props.selected ? C.accent : C.muted,
			fontSize: 21,
			fontWeight: "bold"
		}));
		insert(__nsh_hv25, () => props.name.slice(0, 1));
		append(__nsh_hv24, __nsh_hv25);
		return __nsh_hv24;
	})();
}
/** 运行状态小圆点。 */
function StatusDot(props) {
	return (() => {
		const __nsh_hv26 = element("view");
		bindProp(__nsh_hv26, "style", () => ({
			width: 9,
			height: 9,
			borderRadius: 5,
			backgroundColor: props.running ? C.running : C.border,
			marginLeft: 10
		}));
		return __nsh_hv26;
	})();
}
/** 可选中的列表行；ref 供选中项自动滚入可视区。 */
function Row(props) {
	return (() => {
		const __nsh_hv27 = element("view");
		((__nsh_ho, __nsh_hk) => ref(__nsh_ho[__nsh_hk], __nsh_hv27) || (__nsh_ho[__nsh_hk] = __nsh_hv27))(props, "ref");
		bindProp(__nsh_hv27, "onPress", () => props.onPress);
		bindProp(__nsh_hv27, "style", () => ({
			flexDirection: "row",
			alignItems: "center",
			paddingVertical: 11,
			paddingHorizontal: 13,
			marginBottom: 8,
			borderRadius: 10,
			backgroundColor: props.selected ? C.cardActive : C.card,
			borderWidth: 1,
			borderColor: props.selected ? C.borderActive : C.border
		}));
		const __nsh_hv28 = element("view");
		prop(__nsh_hv28, "style", {
			flex: 1,
			marginLeft: 13
		});
		const __nsh_hv29 = element("text");
		bindProp(__nsh_hv29, "style", () => ({
			color: props.selected ? C.text : C.textSoft,
			fontSize: 17,
			fontWeight: "600"
		}));
		insert(__nsh_hv29, () => props.title);
		append(__nsh_hv28, __nsh_hv29);
		insert(__nsh_hv28, () => props.subtitle ? (() => {
			const __nsh_hv30 = element("text");
			bindProp(__nsh_hv30, "style", () => ({
				color: C.faint,
				fontSize: 11,
				marginTop: 3
			}));
			insert(__nsh_hv30, () => props.subtitle);
			return __nsh_hv30;
		})() : null);
		append(__nsh_hv27, __nsh_hv28);
		insert(__nsh_hv27, component(GameIcon, {
			get icon() {
				return props.icon;
			},
			get name() {
				return props.title;
			},
			get selected() {
				return props.selected;
			}
		}), __nsh_hv28);
		insert(__nsh_hv27, () => props.running !== void 0 ? component(StatusDot, { get running() {
			return props.running;
		} }) : null);
		return __nsh_hv27;
	})();
}
/** 管理页的大按钮：危险操作用红色，普通操作用蓝色。 */
function ActionRow(props) {
	const danger = props.tone === "danger";
	return (() => {
		const __nsh_hv31 = element("view");
		((__nsh_ho, __nsh_hk) => ref(__nsh_ho[__nsh_hk], __nsh_hv31) || (__nsh_ho[__nsh_hk] = __nsh_hv31))(props, "ref");
		bindProp(__nsh_hv31, "onPress", () => props.onPress);
		bindProp(__nsh_hv31, "style", () => ({
			flexDirection: "row",
			alignItems: "center",
			paddingVertical: 18,
			paddingHorizontal: 18,
			marginBottom: 12,
			borderRadius: 11,
			backgroundColor: props.selected ? danger ? C.dangerSoft : C.cardActive : C.card,
			borderWidth: 1,
			borderColor: props.selected ? danger ? C.danger : C.borderActive : C.border
		}));
		const __nsh_hv32 = element("view");
		prop(__nsh_hv32, "style", {
			width: 6,
			alignItems: "center"
		});
		insert(__nsh_hv32, () => props.selected ? (() => {
			const __nsh_hv33 = element("view");
			bindProp(__nsh_hv33, "style", () => ({
				width: 4,
				height: 34,
				borderRadius: 2,
				backgroundColor: danger ? C.danger : C.accent
			}));
			return __nsh_hv33;
		})() : null);
		const __nsh_hv34 = element("view");
		prop(__nsh_hv34, "style", {
			flex: 1,
			marginLeft: 14
		});
		const __nsh_hv35 = element("text");
		bindProp(__nsh_hv35, "style", () => ({
			color: C.text,
			fontSize: 19,
			fontWeight: "bold"
		}));
		insert(__nsh_hv35, () => props.title);
		const __nsh_hv36 = element("text");
		bindProp(__nsh_hv36, "style", () => ({
			color: C.faint,
			fontSize: 12,
			marginTop: 5
		}));
		insert(__nsh_hv36, () => props.detail);
		append(__nsh_hv34, __nsh_hv35);
		append(__nsh_hv34, __nsh_hv36);
		append(__nsh_hv31, __nsh_hv32);
		append(__nsh_hv31, __nsh_hv34);
		return __nsh_hv31;
	})();
}
/** 按键图例：随最近一次输入设备（手柄 / 键盘 / 鼠标）实时切换文案。 */
function keyHints(mode) {
	if (mode === "keyboard") return "方向键 选择 · Enter 确认 · Delete 结束进程 · Esc 返回 · Tab 切页 · Y 筛选";
	if (mode === "mouse") return "点击 选择/执行 · 进程页点选后按 X 或 Delete 结束进程";
	return "摇杆 滚动(推住加速) · 方向键 选择/切页 · A 确认 · X 结束进程 · B 返回 · LB/RB 切页 · Y 筛选";
}
/** 底部固定高度区域：提示条与按键图例共用同一块高度，避免打开时上下跳动。 */
function Footer(props) {
	const text = props.message || (props.busy ? "处理中…" : "");
	return (() => {
		const __nsh_hv37 = element("view");
		prop(__nsh_hv37, "style", {
			height: 76,
			justifyContent: "flex-end"
		});
		const __nsh_hv38 = element("view");
		bindProp(__nsh_hv38, "style", () => ({
			height: 28,
			borderRadius: 8,
			paddingHorizontal: 12,
			justifyContent: "center",
			backgroundColor: text ? C.goldSoft : "transparent"
		}));
		insert(__nsh_hv38, () => text ? (() => {
			const __nsh_hv39 = element("text");
			bindProp(__nsh_hv39, "style", () => ({
				color: C.gold,
				fontSize: 12
			}));
			insert(__nsh_hv39, text);
			return __nsh_hv39;
		})() : null);
		const __nsh_hv40 = element("view");
		bindProp(__nsh_hv40, "style", () => ({
			height: 1,
			backgroundColor: C.border,
			marginTop: 10,
			marginBottom: 12
		}));
		const __nsh_hv41 = element("view");
		prop(__nsh_hv41, "style", {
			flexDirection: "row",
			justifyContent: "space-between",
			alignItems: "center"
		});
		const __nsh_hv42 = element("text");
		bindProp(__nsh_hv42, "style", () => ({
			color: C.faint,
			fontSize: 11
		}));
		insert(__nsh_hv42, () => keyHints(props.inputMode));
		const __nsh_hv43 = element("text");
		bindProp(__nsh_hv43, "style", () => ({
			color: C.accentDim,
			fontSize: 11,
			fontWeight: "bold"
		}));
		insert(__nsh_hv43, () => props.inputMode === "keyboard" ? "ESC 关闭" : "XBOX 关闭");
		append(__nsh_hv41, __nsh_hv42);
		append(__nsh_hv41, __nsh_hv43);
		append(__nsh_hv37, __nsh_hv38);
		append(__nsh_hv37, __nsh_hv40);
		append(__nsh_hv37, __nsh_hv41);
		return __nsh_hv37;
	})();
}

//#endregion
//#region src/quick_state.ts
/** 手柄快捷面板的状态与 host 事件；渲染层在 quick.tsx。 */
/** 宿主首屏参数只在模块加载时读一次：避免在组件渲染期间同步写 signal。 */
const initialParams = host.params;
const games = signal(Array.isArray(initialParams?.games) ? initialParams.games : []);
const windows = signal(Array.isArray(initialParams?.windows) ? initialParams.windows : []);
const processes = signal(Array.isArray(initialParams?.processes) ? initialParams.processes : []);
const serviceStatus = signal(null);
const volume = signal(null);
const audioOutputs = signal([]);
const displays = signal([]);
/** 手柄专用的精简分辨率候选；只在打开选择视图时拉取。 */
const displayOptions = signal([]);
const displayPickerOpen = signal(false);
const displayPickerCursor = signal(0);
const tab = signal("games");
const cursor = signal(0);
const message = signal("");
const busy = signal(false);
const processFilter = signal("user");
const inputMode = signal("gamepad");
/** 鼠标点击列表/页签时由渲染层调用，把手柄图例切成鼠标文案。 */
function markMouse() {
	if (inputMode() !== "mouse") inputMode.update(() => "mouse");
}
/** 进程页对当前选中项执行结束进程；供 X 键 / Delete / 鼠标点击复用。 */
async function killCurrent() {
	if (tab() !== "processes") return;
	const process = activeProcesses()[cursor()];
	if (!process) return;
	await invoke("kill_process", { pid: process.pid });
	await invoke("list_processes");
}
const gameRows = [];
const windowRows = [];
const processRows = [];
const powerRows = [];
let lastNavAt = 0;
let lastTabSwitchAt = 0;
let lastConfirmAt = 0;
/** 用户进程过滤：与移动端「用户 / 全部」筛选一致。 */
function activeProcesses() {
	return processFilter() === "user" ? processes().filter((item) => item.group !== "system") : processes();
}
/** 主显示器（找不到主屏时退回第一台）。 */
function primaryDisplay() {
	const list = displays();
	return list.find((item) => item.primary) ?? list[0] ?? null;
}
/** 把刷新率 mHz 显示成 Hz。 */
function formatHz(millihz) {
	const hz = millihz / 1e3;
	return Number.isInteger(hz) ? `${hz}Hz` : `${hz.toFixed(1)}Hz`;
}
/** 管理页动作清单：睡眠、音量与输出通道、分辨率、服务修复。 */
function powerItems() {
	const current = volume();
	const volumeText = current ? `当前音量 ${current.percent}%${current.muted ? " · 已静音" : ""}` : "音量状态未知";
	const outputs = audioOutputs();
	const currentOutput = outputs.find((item) => item.is_default) ?? outputs[0];
	const outputText = outputs.length === 0 ? "未检测到输出通道" : `${currentOutput?.name ?? "未知设备"}${outputs.length > 1 ? ` · 共 ${outputs.length} 个通道` : ""}`;
	const display = primaryDisplay();
	const displayText = display ? `当前 ${display.current_mode.width}×${display.current_mode.height} @ ${formatHz(display.current_mode.refresh_millihz)} · 确认后进入选择` : "未检测到显示器";
	const status = serviceStatus();
	const serviceText = status ? status.available ? "安全输入服务可用" : status.detail : "正在读取服务状态…";
	return [
		{
			group: "电源",
			title: "让电脑睡眠",
			detail: "确认后系统会立即挂起",
			action: "sleep",
			danger: true
		},
		{
			group: "音量与输出",
			title: "音量减小",
			detail: volumeText,
			action: "volume_down"
		},
		{
			group: "音量与输出",
			title: "音量增大",
			detail: volumeText,
			action: "volume_up"
		},
		{
			group: "音量与输出",
			title: "静音 / 取消静音",
			detail: current?.muted ? "当前已静音，确认恢复" : volumeText,
			action: "volume_mute"
		},
		{
			group: "音量与输出",
			title: "切换输出通道",
			detail: outputText,
			action: "cycle_audio_output"
		},
		{
			group: "显示",
			title: "选择分辨率与刷新率",
			detail: displayText,
			action: "pick_display_mode"
		},
		{
			group: "服务",
			title: "修复服务 / 重新授权",
			detail: serviceText,
			action: "repair_service"
		}
	];
}
/** 当前页签的条目数量。 */
function itemCount() {
	if (tab() === "games") return games().length;
	if (tab() === "windows") return windows().length;
	if (tab() === "processes") return activeProcesses().length;
	return powerItems().length;
}
function clampCursor() {
	const count = itemCount();
	const current = cursor();
	const next = count === 0 ? 0 : Math.min(current, count - 1);
	if (next !== current) cursor.set(next);
}
/** 进程分组后的连续块，供渲染层插入分组标题。 */
function processGroups() {
	const blocks = [];
	for (const item of activeProcesses()) {
		const key = item.group ?? "background";
		if (blocks.length === 0 || blocks[blocks.length - 1].key !== key) blocks.push({
			key,
			label: GROUP_LABEL[key],
			items: [item]
		});
		else blocks[blocks.length - 1].items.push(item);
	}
	return blocks;
}
/** 后台 host.call 的通用超时：后端异常未应答时也要解除“处理中”并给出提示。 */
function withTimeout(promise, ms, label) {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			reject(/* @__PURE__ */ new Error(`${label}超时（${Math.round(ms / 1e3)} 秒未响应）`));
		}, ms);
		promise.then((value) => {
			clearTimeout(timer);
			resolve(value);
		}, (reason) => {
			clearTimeout(timer);
			reject(reason);
		});
	});
}
let pending = 0;
/** host.call：标记忙碌；失败时同步到桌面端日志。不主动清空上一条提示。 */
async function invoke(name, data, timeoutMs = 9e3) {
	pending += 1;
	busy.update(() => true);
	try {
		return await withTimeout(host.call(name, data ?? null), timeoutMs, name);
	} catch (caught) {
		const text = `失败：${(caught instanceof Error ? caught.message : String(caught)).replace(/^Error:\s*/, "")}`;
		message.update(() => text);
		host.call("log_error", {
			source: name,
			error: text
		}).catch(() => {});
		return;
	} finally {
		pending = Math.max(0, pending - 1);
		if (pending === 0) busy.update(() => false);
	}
}
/** 切换到指定页签；进入窗口/进程/管理页时顺手拉最新数据。 */
function switchTab(next) {
	if (tab() === next) return;
	if (displayPickerOpen()) closeDisplayPicker();
	tab.update(() => next);
	cursor.set(0);
	message.update(() => "");
	if (next === "windows") invoke("list_windows");
	if (next === "processes") invoke("list_processes");
	if (next === "power") {
		invoke("get_volume");
		invoke("get_audio_outputs");
		invoke("get_displays");
	}
}
/** 打开精简分辨率选择视图；候选由服务端按分辨率档位收敛，通常不超过 8 条。 */
async function openDisplayPicker() {
	const result = await invoke("get_display_options");
	if (!result) return;
	const response = result;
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
function closeDisplayPicker() {
	displayPickerOpen.set(false);
}
/** 手柄 A / 键盘 Enter / 鼠标点击：对当前光标条目执行动作。 */
async function confirmCurrent() {
	if (displayPickerOpen()) {
		if (!displayOptions()[displayPickerCursor()]) return;
		if (await invoke("apply_display_mode", { index: displayPickerCursor() }) !== void 0) closeDisplayPicker();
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
			const result = await invoke("repair_service", null, 32e4);
			if (typeof result === "string") message.update(() => result);
			break;
		}
	}
}
/** host 事件只注册一次；由 QuickPanel 首次渲染时调用，管理窗口不会注册这些事件。 */
let initialized = false;
function initQuick() {
	if (initialized) return;
	initialized = true;
	host.on("games", (data) => {
		const list = data;
		if (Array.isArray(list)) {
			games.update(() => list);
			clampCursor();
		}
	});
	host.on("windows", (data) => {
		const list = data;
		if (Array.isArray(list)) {
			windows.update(() => list);
			clampCursor();
		}
	});
	host.on("processes", (data) => {
		const list = data;
		if (Array.isArray(list)) {
			processes.update(() => list);
			clampCursor();
		}
	});
	host.on("service_status", (data) => {
		const status = data;
		if (status) serviceStatus.update(() => status);
	});
	host.on("volume_status", (data) => {
		const status = data;
		if (status) volume.update(() => status);
	});
	host.on("audio_outputs", (data) => {
		const response = data;
		if (response && Array.isArray(response.devices)) audioOutputs.update(() => response.devices);
	});
	host.on("displays", (data) => {
		const list = data;
		if (Array.isArray(list)) displays.update(() => list);
	});
	host.on("display_options", (data) => {
		const response = data;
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
		if (data === "gamepad" || data === "keyboard" || data === "mouse") inputMode.update(() => data);
	});
	host.on("request_kill", () => {
		killCurrent();
	});
	host.on("back", () => {
		if (displayPickerOpen()) {
			closeDisplayPicker();
			return;
		}
		if (tab() === "windows") {
			const window = windows()[cursor()];
			if (window) {
				invoke("close_window", { hwnd: window.hwnd }).then(() => invoke("list_windows"));
				return;
			}
		}
		invoke("close_panel");
	});
	host.on("toggle_filter", () => {
		if (tab() !== "processes") return;
		const next = processFilter() === "user" ? "all" : "user";
		processFilter.update(() => next);
		cursor.set(0);
		message.update(() => next === "user" ? "仅显示用户进程" : "显示全部进程");
	});
	host.on("nav", (data) => {
		const nav = data;
		if (!nav) return;
		if (displayPickerOpen()) {
			if (nav.dy === 0) return;
			const now = Date.now();
			if (now - lastNavAt < 20) return;
			lastNavAt = now;
			const count = displayOptions().length;
			if (count > 0) displayPickerCursor.set((displayPickerCursor() + (nav.dy > 0 ? 1 : -1) + count) % count);
			return;
		}
		const now = Date.now();
		if (nav.dx !== 0) {
			if (now - lastTabSwitchAt < 120) return;
			lastTabSwitchAt = now;
			const index = TABS.indexOf(tab());
			const next = TABS[(index + (nav.dx > 0 ? 1 : -1) + TABS.length) % TABS.length];
			switchTab(next);
			return;
		}
		if (nav.dy !== 0) {
			if (now - lastNavAt < 20) return;
			lastNavAt = now;
			const count = itemCount();
			if (count === 0) return;
			cursor.set((cursor() + (nav.dy > 0 ? 1 : -1) + count) % count);
		}
	});
	host.on("confirm", () => {
		const now = Date.now();
		if (now - lastConfirmAt < 120) return;
		lastConfirmAt = now;
		confirmCurrent();
	});
	setTimeout(() => {
		invoke("service_status");
		invoke("get_volume");
		invoke("get_audio_outputs");
		invoke("get_displays");
	}, 0);
}

//#endregion
//#region src/quick.tsx
/** 手柄快捷面板：手柄 / 键盘 / 鼠标都能操作的高频动作面板。 */
/** 渲染后把当前选中行滚进可视区（nearest 只滚动必要的距离）。 */
effect(() => {
	const current = cursor();
	const activeTab = tab();
	const node = (activeTab === "games" ? gameRows : activeTab === "windows" ? windowRows : activeTab === "processes" ? processRows : powerRows)[current] ?? null;
	if (node) node.reveal({
		vertical: "nearest",
		horizontal: "nearest",
		animated: false
	});
});
function gamesTab() {
	const list = games();
	return (() => {
		const __nsh_hv0 = element("view");
		prop(__nsh_hv0, "style", {
			flex: 1,
			minHeight: 0
		});
		insert(__nsh_hv0, [component(SectionTitle, {
			title: "游戏库",
			get count() {
				return list.length;
			}
		}), () => list.length === 0 ? (() => {
			const __nsh_hv1 = element("view");
			prop(__nsh_hv1, "style", {
				paddingVertical: 48,
				alignItems: "center"
			});
			insert(__nsh_hv1, component(Row, {
				title: "暂无游戏",
				subtitle: "在手机 App 添加游戏后按 B 返回重新打开",
				selected: false,
				icon: null,
				onPress: () => {}
			}));
			return __nsh_hv1;
		})() : component(ScrollList, { get children() {
			return list.map((game, index) => component(Row, {
				ref: (node) => {
					gameRows[index] = node;
				},
				get icon() {
					return game.icon;
				},
				get title() {
					return game.name;
				},
				get subtitle() {
					return game.running ? "运行中 · 确认结束" : "未运行 · 确认启动";
				},
				get selected() {
					return tab() === "games" && cursor() === index;
				},
				get running() {
					return game.running;
				},
				onPress: () => {
					markMouse();
					cursor.set(index);
					if (game.running) invoke("close", { exe_path: game.exe_path });
					else invoke("launch", { id: game.id });
				}
			}));
		} })]);
		return __nsh_hv0;
	})();
}
function windowsTab() {
	const list = windows();
	return (() => {
		const __nsh_hv2 = element("view");
		prop(__nsh_hv2, "style", {
			flex: 1,
			minHeight: 0
		});
		insert(__nsh_hv2, [component(SectionTitle, {
			title: "窗口切换",
			get count() {
				return list.length;
			}
		}), () => list.length === 0 ? (() => {
			const __nsh_hv3 = element("view");
			prop(__nsh_hv3, "style", {
				paddingVertical: 48,
				alignItems: "center"
			});
			insert(__nsh_hv3, component(Row, {
				title: "没有可切换的窗口",
				selected: false,
				icon: null,
				onPress: () => {}
			}));
			return __nsh_hv3;
		})() : component(ScrollList, { get children() {
			return list.map((window, index) => component(Row, {
				ref: (node) => {
					windowRows[index] = node;
				},
				get icon() {
					return window.icon;
				},
				get title() {
					return window.title;
				},
				get subtitle() {
					return window.exe_name || `窗口 #${window.hwnd}`;
				},
				get selected() {
					return tab() === "windows" && cursor() === index;
				},
				get running() {
					return window.foreground;
				},
				onPress: () => {
					markMouse();
					cursor.set(index);
					invoke("switch_window", { hwnd: window.hwnd });
				}
			}));
		} })]);
		return __nsh_hv2;
	})();
}
function processesTab() {
	const list = activeProcesses();
	return (() => {
		const __nsh_hv4 = element("view");
		prop(__nsh_hv4, "style", {
			flex: 1,
			minHeight: 0
		});
		insert(__nsh_hv4, [component(SectionTitle, {
			get title() {
				return list.length ? "运行进程" : "运行进程（空）";
			},
			get count() {
				return list.length;
			}
		}), () => list.length === 0 ? (() => {
			const __nsh_hv5 = element("view");
			prop(__nsh_hv5, "style", {
				paddingVertical: 48,
				alignItems: "center"
			});
			insert(__nsh_hv5, component(Row, {
				title: "没有可管理的进程",
				selected: false,
				icon: null,
				onPress: () => {}
			}));
			return __nsh_hv5;
		})() : component(ScrollList, { get children() {
			return processGroups().map((group) => (() => {
				const __nsh_hv6 = element("view");
				insert(__nsh_hv6, [component(SectionTitle, {
					get title() {
						return group.label;
					},
					get count() {
						return group.items.length;
					}
				}), () => group.items.map((process) => {
					const index = list.indexOf(process);
					return component(Row, {
						ref: (node) => {
							processRows[index] = node;
						},
						get icon() {
							return process.icon;
						},
						get title() {
							return process.name;
						},
						get subtitle() {
							return `PID ${process.pid}`;
						},
						get selected() {
							return tab() === "processes" && cursor() === index;
						},
						onPress: () => {
							markMouse();
							cursor.set(index);
							killCurrent();
						}
					});
				})]);
				return __nsh_hv6;
			})());
		} })]);
		return __nsh_hv4;
	})();
}
/** 管理页：电源、音量与输出通道、显示分辨率、服务修复。 */
function powerTab() {
	const items = powerItems();
	return (() => {
		const __nsh_hv7 = element("view");
		prop(__nsh_hv7, "style", {
			flex: 1,
			minHeight: 0
		});
		insert(__nsh_hv7, component(ScrollList, { get children() {
			return items.map((item, index) => (() => {
				const __nsh_hv8 = element("view");
				insert(__nsh_hv8, [() => index === 0 || items[index - 1].group !== item.group ? component(SectionTitle, { get title() {
					return item.group;
				} }) : null, component(ActionRow, {
					ref: (node) => {
						powerRows[index] = node;
					},
					get selected() {
						return tab() === "power" && cursor() === index;
					},
					get tone() {
						return item.danger ? "danger" : "accent";
					},
					get title() {
						return item.title;
					},
					get detail() {
						return item.detail;
					},
					onPress: () => {
						markMouse();
						cursor.set(index);
						confirmCurrent();
					}
				})]);
				return __nsh_hv8;
			})());
		} }));
		return __nsh_hv7;
	})();
}
/** 分辨率选择视图：只列服务端收敛后的常用档位，手柄上下选、A 确认、B 返回。 */
function displayPicker() {
	const options = displayOptions();
	const selected = displayPickerCursor();
	return (() => {
		const __nsh_hv9 = element("view");
		prop(__nsh_hv9, "style", {
			flex: 1,
			minHeight: 0
		});
		insert(__nsh_hv9, [component(SectionTitle, {
			title: "分辨率与刷新率",
			get count() {
				return options.length;
			}
		}), () => options.length === 0 ? (() => {
			const __nsh_hv10 = element("view");
			prop(__nsh_hv10, "style", {
				paddingVertical: 36,
				alignItems: "center"
			});
			insert(__nsh_hv10, [component(ActionRow, {
				selected: false,
				title: "没有可用模式",
				detail: "按 B 返回，或点这里重新读取",
				onPress: () => {
					openDisplayPicker();
				}
			}), component(ActionRow, {
				selected: false,
				title: "返回管理页",
				detail: "放弃选择分辨率",
				onPress: () => {
					closeDisplayPicker();
				}
			})]);
			return __nsh_hv10;
		})() : component(ScrollList, { get children() {
			return options.map((option, index) => component(ActionRow, {
				selected: selected === index,
				tone: "accent",
				get title() {
					return `${option.width}×${option.height} @ ${formatHz(option.refresh_millihz)}`;
				},
				get detail() {
					return option.current ? "当前生效 · 确认保持" : "确认切换到此模式";
				},
				onPress: () => {
					markMouse();
					displayPickerCursor.set(index);
					confirmCurrent();
				}
			}));
		} })]);
		return __nsh_hv9;
	})();
}
/** Scroll 单独封装，保证 flex 高度不被内容撑破。 */
function ScrollList(props) {
	return (() => {
		const __nsh_hv11 = element("scroll");
		prop(__nsh_hv11, "style", { flex: 1 });
		insert(__nsh_hv11, () => props.children);
		return __nsh_hv11;
	})();
}
function QuickPanel() {
	initQuick();
	return (() => {
		const __nsh_hv12 = element("view");
		prop(__nsh_hv12, "testID", "root");
		bindProp(__nsh_hv12, "style", () => ({
			flex: 1,
			backgroundColor: C.bg
		}));
		const __nsh_hv13 = element("view");
		prop(__nsh_hv13, "style", {
			flex: 1,
			paddingTop: 28,
			paddingBottom: 10,
			paddingLeft: 24,
			paddingRight: 24
		});
		const __nsh_hv14 = element("view");
		bindProp(__nsh_hv14, "style", () => ({
			height: 1,
			backgroundColor: C.border,
			marginTop: 22
		}));
		const __nsh_hv15 = element("view");
		prop(__nsh_hv15, "style", {
			flex: 1,
			minHeight: 0
		});
		insert(__nsh_hv15, [
			() => displayPickerOpen() ? displayPicker() : null,
			() => !displayPickerOpen() && tab() === "games" ? gamesTab() : null,
			() => !displayPickerOpen() && tab() === "windows" ? windowsTab() : null,
			() => !displayPickerOpen() && tab() === "processes" ? processesTab() : null,
			() => !displayPickerOpen() && tab() === "power" ? powerTab() : null
		]);
		append(__nsh_hv13, __nsh_hv14);
		append(__nsh_hv13, __nsh_hv15);
		insert(__nsh_hv13, component(Header, { onClose: () => {
			markMouse();
			invoke("close_panel");
		} }), __nsh_hv14);
		insert(__nsh_hv13, component(TabBar, {
			get active() {
				return tab();
			},
			onSelect: (next) => {
				markMouse();
				switchTab(next);
			}
		}), __nsh_hv15);
		insert(__nsh_hv13, component(Footer, {
			get message() {
				return message();
			},
			get busy() {
				return busy();
			},
			get inputMode() {
				return inputMode();
			}
		}));
		append(__nsh_hv12, __nsh_hv13);
		return __nsh_hv12;
	})();
}

//#endregion
//#region App.tsx
/** nsh 面板入口：同一 bundle 按宿主参数渲染手柄面板或完整管理窗口。 */
const params = host.params;
mount(params?.mode === "admin" ? AdminApp : QuickPanel);

//#endregion