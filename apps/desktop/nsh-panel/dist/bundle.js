import * as rt from "nsh:rt";
import { append, bindProp, clone, component, element, insert, list, prop, ref, setup, template, text } from "nsh:rt";
import { computed, effect, host, mount, signal } from "nsh";

//#region \0nsh-app
(0, rt.target)?.("0.10.0");
setup(null, null, null, null, "{\"id\":\"com.qinglink.panel\",\"name\":\"QingLink Panel\",\"version\":\"1.0.0\",\"build\":1,\"development\":true}");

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
	running: "#1aa36b",
	runningSoft: "#e3f6ee"
};
/**
* 启动游戏的两段超时：
* - `LAUNCH_TIMEOUT_MS` 是「提交启动」的兜底（Rust 服务调用 15 秒先给明确原因）；
* - `STEAM_CONFIRM_TIMEOUT_MS` 是「Steam 已受理、等游戏进程出现」的确认窗口（冷启动
*   Steam、云同步、着色器编译、反作弊驱动常见 10~60 秒）。
* 两个看门狗都比 Rust 对应阶段多留 10 秒余量，只兜底宿主异常 / 事件丢失。
*/
const LAUNCH_TIMEOUT_MS = 2e4;
const STEAM_CONFIRM_TIMEOUT_MS = 9e4;
const STEAM_CONFIRM_WATCHDOG_MS = 1e5;
/** host.call("launch") 只负责“受理”应答，正常应毫秒级返回。 */
const LAUNCH_ACK_TIMEOUT_MS = 3e3;
/** 页签列表数据缓存 TTL：切换页签先命中缓存立即渲染，过期才静默后台刷新。 */
const LIST_TTL_MS = 2e3;
/** 管理窗口的通用配色补充。 */
const ADMIN_C = {
	...C,
	green: "#1aa36b",
	greenSoft: "#e3f6ee",
	purple: "#7a5af8",
	purpleSoft: "#efeaff"
};

//#endregion
//#region src/launch_flow.ts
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
function createLaunchFlow(options) {
	/** 当前启动任务；非空即显示进度。 */
	const launching = signal(null);
	/** 成功后的短暂停留态：行内显示“已启动”，关闭窗口前保持与成功提示一致。 */
	const launchedId = signal(null);
	/** 进度刷新节拍（毫秒时间戳），只在启动期间每 250ms 推进一次。 */
	const tick = signal(0);
	let ticker = null;
	let watchdog = null;
	let closeTimer = null;
	function stopTicker() {
		if (ticker !== null) clearTimeout(ticker);
		ticker = null;
	}
	function stopWatchdog() {
		if (watchdog !== null) clearTimeout(watchdog);
		watchdog = null;
	}
	function startTicker() {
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
	function finish() {
		stopTicker();
		stopWatchdog();
		launching.set(null);
	}
	/** 看门狗：到点仍无状态事件才触发，提示宿主未回报并刷新游戏列表。 */
	function armWatchdog(id, delayMs, text) {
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
	function start(game) {
		const active = launching();
		if (active) {
			options.notify(active.id === game.id ? `正在启动「${active.name}」，请稍候…` : `请等待「${active.name}」启动完成`, "info");
			return;
		}
		if (closeTimer !== null) {
			clearTimeout(closeTimer);
			closeTimer = null;
		}
		launchedId.set(null);
		launching.set({
			id: game.id,
			name: game.name,
			startedAt: Date.now(),
			phase: "dispatch"
		});
		startTicker();
		options.notify("", "info");
		armWatchdog(game.id, LAUNCH_TIMEOUT_MS, `启动超时（${LAUNCH_TIMEOUT_MS / 1e3} 秒未响应），游戏可能仍在后台启动`);
		options.call("launch", {
			id: game.id,
			exe_path: game.exe_path ?? ""
		}, LAUNCH_ACK_TIMEOUT_MS, "启动请求").then((result) => {
			if (result !== void 0) return;
			if (launching()?.id === game.id) finish();
		});
	}
	/** Rust 推送的启动状态：只处理当前任务的迟到事件，避免旧事件误清新任务。 */
	function handleState(data) {
		if (!data || typeof data !== "object") return;
		const event = data;
		const id = typeof event.id === "string" ? event.id : "";
		const active = launching();
		if (!active || active.id !== id) return;
		const name = active.name;
		const detail = typeof event.message === "string" && event.message.length > 0 ? event.message : "";
		if (event.state === "handoff") {
			launching.set({
				...active,
				phase: "steam"
			});
			armWatchdog(id, STEAM_CONFIRM_WATCHDOG_MS, `启动确认超时（${STEAM_CONFIRM_WATCHDOG_MS / 1e3} 秒未响应），请在 Steam 中确认游戏状态`);
			return;
		}
		finish();
		if (event.state === "launched") {
			launchedId.set(id);
			options.notify(options.launchedMessage?.(name) ?? `已启动「${name}」`, "success");
			if (options.closePanel) closeTimer = setTimeout(() => {
				closeTimer = null;
				launchedId.set(null);
				options.closePanel?.();
			}, 700);
			return;
		}
		if (event.state === "timeout" || event.state === "unconfirmed") {
			const fallback = event.state === "unconfirmed" ? `已交给 Steam 启动，${STEAM_CONFIRM_TIMEOUT_MS / 1e3} 秒内未检测到游戏进程` : `启动超时（${LAUNCH_TIMEOUT_MS / 1e3} 秒未响应），游戏可能仍在后台启动`;
			options.notify(detail || fallback, "error");
			options.refresh?.();
			return;
		}
		options.notify(detail || `启动「${name}」失败`, "error");
	}
	return {
		launching,
		launchedId,
		tick,
		start,
		handleState
	};
}

//#endregion
//#region src/admin_state.ts
/** 完整管理窗口的状态与 host 调用；渲染层在 admin.tsx / admin_*.tsx。 */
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
	host.on("launch_state", handleAdminLaunchState);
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
/**
* 后台静默调用：不切换「处理中」徽标、不写失败横幅与提示，只记日志。
* 用于轮询与图标补齐，避免高频调用让整窗重渲染、横幅闪烁。
*/
async function invokeQuiet(name, data, timeoutMs = 9e3) {
	try {
		return await withTimeout$1(host.call(name, data ?? null), timeoutMs, name);
	} catch (caught) {
		const raw = caught instanceof Error ? caught.message : String(caught);
		host.call("log_error", {
			source: name,
			error: raw
		}).catch(() => {});
		return;
	}
}
/** 可能等待管理员授权的操作给足时间（UAC 确认 + 服务重装）。 */
const LONG_ACTION_MS = 32e4;
/** 已取回图标的 `id → icon_updated_at` 版本；版本未变时刷新列表不再重拉图标。 */
const iconVersions = /* @__PURE__ */ new Map();
/** 只挑出尚未取过图标、或图标版本已变化的条目。 */
function pendingIconItems(items) {
	const pendingItems = [];
	for (const item of items) {
		if (!item?.has_icon || !item.id) continue;
		const version = item.icon_updated_at ?? null;
		if (iconVersions.has(item.id) && iconVersions.get(item.id) === version) continue;
		pendingItems.push({
			id: item.id,
			has_icon: true,
			icon_updated_at: version
		});
	}
	return pendingItems;
}
/** 每次 reload 递增；切分区或再次刷新后，旧请求的结果不再写回信号。 */
let reloadSeq = 0;
/** 图标分批写回：每批最多 20 个、批间隔 60ms，避免一次写回让列表同一帧挂载全部图片。 */
const ICON_BATCH_SIZE = 20;
const ICON_BATCH_GAP_MS = 60;
/** 逐批写回图标信号并登记版本；令牌过期（切页/再次刷新）立即停止。 */
async function applyIconBatches(token, items, icons) {
	for (let start = 0; start < items.length; start += ICON_BATCH_SIZE) {
		if (token !== reloadSeq) return;
		const chunk = {};
		for (const item of items.slice(start, start + ICON_BATCH_SIZE)) if (icons[item.id]) {
			chunk[item.id] = icons[item.id];
			iconVersions.set(item.id, item.icon_updated_at);
		}
		if (Object.keys(chunk).length === 0) continue;
		appIcons.update((previous) => ({
			...previous,
			...chunk
		}));
		await new Promise((resolve) => setTimeout(resolve, ICON_BATCH_GAP_MS));
	}
}
async function reload() {
	const token = ++reloadSeq;
	const current = section();
	if (current === "overview" || current === "settings" || current === "diagnostics") {
		const value = await invoke$1("admin_snapshot");
		if (value && token === reloadSeq) {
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
		if (!value || token !== reloadSeq) return;
		apps.update(() => value);
		const iconItems = pendingIconItems(listItems(value));
		if (iconItems.length === 0) return;
		const response = await invokeQuiet("admin_app_icons", { items: iconItems }, 15e3);
		if (!response || token !== reloadSeq) return;
		const icons = response?.icons;
		if (icons && typeof icons === "object") await applyIconBatches(token, iconItems, icons);
		return;
	}
	if (current === "devices") {
		const value = await invoke$1("admin_devices", {
			offset: 0,
			limit: 100
		});
		if (value && token === reloadSeq) devices.update(() => value);
		return;
	}
	if (current === "update") {
		await loadUpdate(false);
		scheduleUpdatePoll();
		return;
	}
	const value = await invoke$1("admin_logs", {
		offset: 0,
		limit: 150,
		search: search()
	});
	if (value && token === reloadSeq) logs.update(() => value);
}
/** 两次更新状态在界面关心的字段上是否一致（忽略每秒变化的 last_check_secs）。 */
function sameUpdateView(previous, next) {
	return previous.phase === next.phase && previous.busy === next.busy && previous.progress === next.progress && previous.downloaded_bytes === next.downloaded_bytes && previous.total_bytes === next.total_bytes && previous.current_version === next.current_version && previous.latest_version === next.latest_version && previous.channel === next.channel && previous.release_url === next.release_url && previous.notes === next.notes && previous.error === next.error;
}
/**
* 拉取一次更新状态快照；默认静默（不碰忙碌徽标与错误横幅），由轮询与切页调用。
* 状态无实质变化时不写信号，避免轮询驱动整窗重渲染。
*/
async function loadUpdate(quiet = true) {
	const value = quiet ? await invokeQuiet("update_status", void 0, 9e3) : await invoke$1("update_status", void 0, 9e3);
	if (!value) return;
	const next = value;
	const previous = update();
	if (previous && sameUpdateView(previous, next)) return;
	update.update(() => next);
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
/**
* 管理窗口的启动流程：与快捷面板共用 `launch_flow`，提示落到顶部状态徽标，
* 启动成功后不自动关窗（管理窗口是常驻工作窗口）。
*/
const adminLaunch = createLaunchFlow({
	call: (name, data, timeoutMs) => invoke$1(name, data, timeoutMs),
	notify: (text, tone) => {
		if (!text) {
			message$1.update(() => "");
			return;
		}
		message$1.update(() => tone === "error" && !text.startsWith("失败") ? `失败：${text}` : text);
	}
});
const adminLaunching = adminLaunch.launching;
const adminLaunchTick = adminLaunch.tick;
const startAdminLaunch = adminLaunch.start;
const handleAdminLaunchState = adminLaunch.handleState;
/** 顶部徽标显示的启动进度（与快捷面板底部进度条同一口径）。 */
function adminLaunchLabel() {
	const active = adminLaunching();
	if (!active) return "";
	const limitMs = active.phase === "steam" ? STEAM_CONFIRM_TIMEOUT_MS : LAUNCH_TIMEOUT_MS;
	const seconds = Math.max(0, Math.floor((adminLaunchTick() - active.startedAt) / 1e3));
	return `${active.phase === "steam" ? "Steam 正在启动" : "正在启动"}「${active.name}」… ${seconds} 秒 / ${Math.round(limitMs / 1e3)} 秒`;
}

//#endregion
//#region src/admin_format.ts
/** 管理窗口的展示格式化：状态文本、链路名称与字节数。 */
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
/** 人类可读的字节数。 */
function formatBytes(bytes) {
	if (!Number.isFinite(bytes)) return "—";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
/** 相对时间：把「距今秒数」格式化成中文短语。 */
function elapsedLabel(seconds) {
	if (typeof seconds !== "number" || seconds < 0) return "尚未检查";
	if (seconds < 5) return "刚刚";
	if (seconds < 60) return `${Math.floor(seconds)} 秒前`;
	if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
	return `${Math.floor(seconds / 3600)} 小时前`;
}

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
			paddingHorizontal: 16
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
								startAdminLaunch({
									id,
									name: item.name || id,
									exe_path: item.exe_path ?? ""
								});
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
/** 右侧详情：独立绑定作用域里读选中态与图标，选中/图标变化只重建这一小块，
* 不再把整个内容区（含列表）拖进来重渲染。 */
function appDetailPanel() {
	const page = apps();
	if (page === null) return null;
	const id = selectedId();
	const icons = appIcons();
	const selected = listItems(page).find((item) => item.id === id) ?? null;
	return appDetail({
		item: selected,
		icon: selected ? icons[selected.id] : void 0
	});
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
	const list$2 = listItems(page);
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
		insert(__nsh_hv35, component(list, {
			style: { flex: 1 },
			each: list$2,
			estimatedItemSize: 70,
			keyExtractor: (item) => String(item.id),
			get empty() {
				return component(Card, { get children() {
					return component(EmptyBlock, {
						title: "该类别下没有条目",
						detail: "可填写上方路径手动添加，或在手机端添加后回到这里点「查询」"
					});
				} });
			},
			children: (item) => component(AppRow, {
				get item() {
					return item();
				},
				get icon() {
					return appIcons()[item().id];
				},
				get selected() {
					return selectedId() === item().id;
				},
				onPress: () => selectApp(item())
			})
		}));
		const __nsh_hv36 = element("view");
		prop(__nsh_hv36, "style", {
			width: 360,
			minHeight: 0
		});
		const __nsh_hv37 = element("scroll");
		prop(__nsh_hv37, "style", { flex: 1 });
		insert(__nsh_hv37, () => appDetailPanel());
		append(__nsh_hv36, __nsh_hv37);
		append(__nsh_hv34, __nsh_hv35);
		append(__nsh_hv34, __nsh_hv36);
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
						count: String(snapshot()?.catalog?.game?.total ?? "—")
					}),
					() => kindTab({
						kind: "app",
						label: "应用",
						count: String(snapshot()?.catalog?.app?.total ?? "—")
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
//#region src/admin_overview.tsx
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
/** 普通函数而非 JSX 组件标签：signal 读取需落在 AdminApp 的渲染作用域内。 */
function overviewPage() {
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
		const __nsh_hv1 = element("scroll");
		prop(__nsh_hv1, "style", { flex: 1 });
		const __nsh_hv8 = element("view");
		prop(__nsh_hv8, "style", {
			flexDirection: "row",
			gap: 12,
			marginBottom: 14
		});
		insert(__nsh_hv8, [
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
		append(__nsh_hv1, __nsh_hv8);
		insert(__nsh_hv1, [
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
						const __nsh_hv2 = element("view");
						prop(__nsh_hv2, "style", {
							flexDirection: "row",
							alignItems: "center"
						});
						const __nsh_hv3 = element("view");
						bindProp(__nsh_hv3, "style", () => ({
							width: 12,
							height: 12,
							borderRadius: 6,
							marginRight: 12,
							backgroundColor: healthy ? ADMIN_C.running : paused ? ADMIN_C.gold : ADMIN_C.danger
						}));
						const __nsh_hv4 = element("view");
						prop(__nsh_hv4, "style", { flex: 1 });
						const __nsh_hv5 = element("text");
						bindProp(__nsh_hv5, "style", () => ({
							color: ADMIN_C.text,
							fontSize: 18,
							fontWeight: "bold"
						}));
						insert(__nsh_hv5, healthy ? "服务运行正常" : paused ? "服务已暂停" : remoteError ? "服务管理接口未授权或不可用" : "服务暂不可用");
						const __nsh_hv6 = element("text");
						bindProp(__nsh_hv6, "style", () => ({
							color: ADMIN_C.muted,
							fontSize: 12,
							marginTop: 4
						}));
						insert(__nsh_hv6, [() => linkLabel(service), () => service.last_error ? ` · ${service.last_error}` : ""]);
						append(__nsh_hv4, __nsh_hv5);
						append(__nsh_hv4, __nsh_hv6);
						insert(__nsh_hv4, () => remoteError && !paused ? (() => {
							const __nsh_hv7 = element("text");
							bindProp(__nsh_hv7, "style", () => ({
								color: ADMIN_C.danger,
								fontSize: 12,
								marginTop: 4
							}));
							insert(__nsh_hv7, remoteError);
							return __nsh_hv7;
						})() : null);
						append(__nsh_hv2, __nsh_hv3);
						append(__nsh_hv2, __nsh_hv4);
						insert(__nsh_hv2, component(RowActions, { get children() {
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
						return __nsh_hv2;
					})();
				}
			})
		], __nsh_hv8);
		insert(__nsh_hv1, [
			() => pending ? component(Card, {
				title: "待确认的配对请求",
				get children() {
					return (() => {
						const __nsh_hv9 = element("view");
						prop(__nsh_hv9, "style", {
							flexDirection: "row",
							alignItems: "center",
							justifyContent: "space-between"
						});
						const __nsh_hv10 = element("view");
						const __nsh_hv11 = element("text");
						bindProp(__nsh_hv11, "style", () => ({
							color: ADMIN_C.text,
							fontSize: 14,
							fontWeight: "600"
						}));
						insert(__nsh_hv11, () => pending.device_name || "未知设备");
						const __nsh_hv12 = element("text");
						bindProp(__nsh_hv12, "style", () => ({
							color: ADMIN_C.faint,
							fontSize: 11,
							marginTop: 3
						}));
						insert(__nsh_hv12, () => pending.device_id);
						append(__nsh_hv10, __nsh_hv11);
						append(__nsh_hv10, __nsh_hv12);
						const __nsh_hv13 = element("view");
						prop(__nsh_hv13, "style", {
							flexDirection: "row",
							alignItems: "center",
							gap: 14
						});
						const __nsh_hv14 = element("text");
						bindProp(__nsh_hv14, "style", () => ({
							color: ADMIN_C.accent,
							fontSize: 30,
							fontWeight: "bold",
							letterSpacing: 5
						}));
						insert(__nsh_hv14, () => pending.pin || "------");
						append(__nsh_hv13, __nsh_hv14);
						insert(__nsh_hv13, component(Button, {
							label: "取消配对",
							kind: "danger",
							onPress: () => {
								action("cancel_pairing", { id: pending.request_id });
							}
						}));
						append(__nsh_hv9, __nsh_hv10);
						append(__nsh_hv9, __nsh_hv13);
						return __nsh_hv9;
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
						}),
						component(SectionLabel$1, { text: "更新服务二进制或重新授权可点左侧「安装 / 修复服务」。" })
					];
				}
			})
		]);
		return __nsh_hv1;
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
/** 更新阶段的中文标签、色调与说明。 */
function updatePhase(phase) {
	switch (phase) {
		case "checking": return {
			label: "正在检查",
			tone: "gold",
			title: "正在检查更新…",
			detail: "同时查询 GitHub（内置加速节点优先，失败回退直连）与 Gitee 发布列表"
		};
		case "up_to_date": return {
			label: "已是最新",
			tone: "success",
			title: "当前已是最新版本",
			detail: "GitHub 与 Gitee 均没有比当前版本更高的桌面端发布"
		};
		case "available": return {
			label: "发现新版本",
			tone: "accent",
			title: "发现新版本",
			detail: "新版本会自动在后台下载；也可点击「下载更新」重新开始"
		};
		case "downloading": return {
			label: "正在下载",
			tone: "gold",
			title: "正在后台下载更新…",
			detail: "依次尝试内置加速节点并回退直连，下载完成后核对 SHA256 清单"
		};
		case "ready": return {
			label: "已就绪，可安装",
			tone: "success",
			title: "更新已下载并校验完成",
			detail: "点击「立即安装」会退出桌面端、替换程序并重新登记服务"
		};
		case "installing": return {
			label: "正在安装",
			tone: "gold",
			title: "正在启动安装程序…",
			detail: "桌面端即将退出，稍后会自动以新版本重新打开"
		};
		case "error": return {
			label: "出错",
			tone: "danger",
			title: "更新过程出错",
			detail: "请查看下方原因与日志，修复网络后重新检查更新"
		};
		default: return {
			label: "未检查",
			tone: "muted",
			title: "尚未检查更新",
			detail: "点击「检查更新」查询 GitHub 与 Gitee 的最新桌面端版本"
		};
	}
}
/** 版本号展示块：当前版本与目标版本并排对比。 */
function VersionBlock(props) {
	return (() => {
		const __nsh_hv0 = element("view");
		bindProp(__nsh_hv0, "style", () => ({
			flex: 1,
			backgroundColor: ADMIN_C.surfaceAlt,
			borderRadius: 12,
			paddingVertical: 12,
			paddingHorizontal: 14
		}));
		const __nsh_hv1 = element("text");
		bindProp(__nsh_hv1, "style", () => ({
			color: ADMIN_C.muted,
			fontSize: 11
		}));
		insert(__nsh_hv1, () => props.label);
		const __nsh_hv2 = element("text");
		bindProp(__nsh_hv2, "style", () => ({
			color: props.highlight ? ADMIN_C.accent : ADMIN_C.text,
			fontSize: 20,
			fontWeight: "bold",
			marginTop: 4
		}));
		insert(__nsh_hv2, () => props.value);
		append(__nsh_hv0, __nsh_hv1);
		append(__nsh_hv0, __nsh_hv2);
		return __nsh_hv0;
	})();
}
/** 下载字节与进度条。 */
function ProgressBlock(props) {
	const percent = Math.max(0, Math.min(100, props.percent));
	return (() => {
		const __nsh_hv3 = element("view");
		prop(__nsh_hv3, "style", { marginTop: 14 });
		const __nsh_hv4 = element("view");
		prop(__nsh_hv4, "style", {
			flexDirection: "row",
			justifyContent: "space-between",
			alignItems: "center"
		});
		const __nsh_hv5 = element("text");
		bindProp(__nsh_hv5, "style", () => ({
			color: ADMIN_C.muted,
			fontSize: 12
		}));
		const __nsh_hv6 = text("下载进度");
		append(__nsh_hv5, __nsh_hv6);
		const __nsh_hv7 = element("text");
		bindProp(__nsh_hv7, "style", () => ({
			color: ADMIN_C.accent,
			fontSize: 13,
			fontWeight: "bold"
		}));
		const __nsh_hv8 = text("%");
		append(__nsh_hv7, __nsh_hv8);
		insert(__nsh_hv7, percent, __nsh_hv8);
		append(__nsh_hv4, __nsh_hv5);
		append(__nsh_hv4, __nsh_hv7);
		const __nsh_hv9 = element("view");
		bindProp(__nsh_hv9, "style", () => ({
			height: 10,
			borderRadius: 5,
			backgroundColor: ADMIN_C.surfaceAlt,
			marginTop: 7,
			overflow: "hidden"
		}));
		const __nsh_hv10 = element("view");
		bindProp(__nsh_hv10, "style", () => ({
			height: 10,
			borderRadius: 5,
			backgroundColor: ADMIN_C.accent,
			width: `${percent}%`
		}));
		append(__nsh_hv9, __nsh_hv10);
		const __nsh_hv11 = element("text");
		bindProp(__nsh_hv11, "style", () => ({
			color: ADMIN_C.faint,
			fontSize: 11,
			marginTop: 6
		}));
		const __nsh_hv12 = text(" / ");
		append(__nsh_hv11, __nsh_hv12);
		insert(__nsh_hv11, () => formatBytes(props.downloaded), __nsh_hv12);
		insert(__nsh_hv11, () => props.total > 0 ? formatBytes(props.total) : "未知大小");
		append(__nsh_hv3, __nsh_hv4);
		append(__nsh_hv3, __nsh_hv9);
		append(__nsh_hv3, __nsh_hv11);
		return __nsh_hv3;
	})();
}
function updatePage() {
	const state = update();
	const phaseKey = String(state?.phase ?? "idle");
	const phase = updatePhase(phaseKey);
	const busy = Boolean(state?.busy);
	const canInstall = !busy && phaseKey === "ready";
	const canDownload = !busy && phaseKey === "available";
	const canCheck = !busy;
	const channel = state?.channel ? String(state.channel) : "—";
	const lastCheck = elapsedLabel(state?.last_check_secs);
	return (() => {
		const __nsh_hv13 = element("scroll");
		prop(__nsh_hv13, "style", { flex: 1 });
		insert(__nsh_hv13, [component(ErrorBanner, {
			get text() {
				return error();
			},
			onRetry: () => {
				refresh();
			}
		}), component(Card, {
			title: "程序更新",
			subtitle: "检查 GitHub / Gitee 发布，走内置加速节点后台下载并校验，下载完成后手动安装",
			get children() {
				return [
					(() => {
						const __nsh_hv14 = element("view");
						prop(__nsh_hv14, "style", {
							flexDirection: "row",
							alignItems: "center",
							gap: 9,
							marginBottom: 14
						});
						const __nsh_hv15 = element("text");
						bindProp(__nsh_hv15, "style", () => ({
							color: ADMIN_C.faint,
							fontSize: 11
						}));
						const __nsh_hv16 = text("渠道 ");
						const __nsh_hv17 = text(" · 上次检查 ");
						append(__nsh_hv15, __nsh_hv16);
						append(__nsh_hv15, __nsh_hv17);
						insert(__nsh_hv15, channel, __nsh_hv17);
						insert(__nsh_hv15, lastCheck);
						append(__nsh_hv14, __nsh_hv15);
						insert(__nsh_hv14, [component(Badge, {
							get label() {
								return phase.label;
							},
							get tone() {
								return phase.tone;
							}
						}), () => busy ? component(Badge, {
							label: "处理中…",
							tone: "gold"
						}) : null], __nsh_hv15);
						return __nsh_hv14;
					})(),
					(() => {
						const __nsh_hv18 = element("view");
						prop(__nsh_hv18, "style", {
							flexDirection: "row",
							alignItems: "center",
							gap: 10
						});
						const __nsh_hv19 = element("text");
						bindProp(__nsh_hv19, "style", () => ({
							color: ADMIN_C.faint,
							fontSize: 20,
							fontWeight: "bold"
						}));
						const __nsh_hv20 = text("→");
						append(__nsh_hv19, __nsh_hv20);
						append(__nsh_hv18, __nsh_hv19);
						insert(__nsh_hv18, component(VersionBlock, {
							label: "当前版本",
							get value() {
								return state?.current_version ?? "—";
							}
						}), __nsh_hv19);
						insert(__nsh_hv18, component(VersionBlock, {
							label: "最新版本",
							get value() {
								return state?.latest_version ?? "—";
							},
							get highlight() {
								return Boolean(state?.latest_version);
							}
						}));
						return __nsh_hv18;
					})(),
					(() => {
						const __nsh_hv21 = element("view");
						prop(__nsh_hv21, "style", { marginTop: 14 });
						const __nsh_hv22 = element("text");
						bindProp(__nsh_hv22, "style", () => ({
							color: ADMIN_C.text,
							fontSize: 15,
							fontWeight: "bold"
						}));
						insert(__nsh_hv22, () => phase.title);
						const __nsh_hv23 = element("text");
						bindProp(__nsh_hv23, "style", () => ({
							color: ADMIN_C.muted,
							fontSize: 12,
							marginTop: 4
						}));
						insert(__nsh_hv23, () => phase.detail);
						append(__nsh_hv21, __nsh_hv22);
						append(__nsh_hv21, __nsh_hv23);
						return __nsh_hv21;
					})(),
					() => phaseKey === "downloading" ? component(ProgressBlock, {
						get percent() {
							return Number(state?.progress ?? 0);
						},
						get downloaded() {
							return Number(state?.downloaded_bytes ?? 0);
						},
						get total() {
							return Number(state?.total_bytes ?? 0);
						}
					}) : null,
					() => state?.error ? (() => {
						const __nsh_hv24 = element("view");
						bindProp(__nsh_hv24, "style", () => ({
							marginTop: 14,
							paddingVertical: 10,
							paddingHorizontal: 12,
							borderRadius: 10,
							backgroundColor: ADMIN_C.dangerSoft,
							borderWidth: 1,
							borderColor: ADMIN_C.danger
						}));
						const __nsh_hv25 = element("text");
						bindProp(__nsh_hv25, "style", () => ({
							color: ADMIN_C.danger,
							fontSize: 12,
							fontWeight: "600"
						}));
						const __nsh_hv26 = text("最近错误");
						append(__nsh_hv25, __nsh_hv26);
						const __nsh_hv27 = element("text");
						bindProp(__nsh_hv27, "style", () => ({
							color: ADMIN_C.danger,
							fontSize: 12,
							marginTop: 4
						}));
						insert(__nsh_hv27, () => state.error);
						append(__nsh_hv24, __nsh_hv25);
						append(__nsh_hv24, __nsh_hv27);
						return __nsh_hv24;
					})() : null,
					component(RowActions, {
						style: { marginTop: 16 },
						get children() {
							return [
								component(Button, {
									label: canInstall ? "立即安装" : "检查更新",
									kind: canInstall ? "danger" : "primary",
									disabled: canInstall ? false : !canCheck,
									onPress: () => {
										updateAction(canInstall ? "install" : "check");
									}
								}),
								component(Button, {
									get label() {
										return state?.phase === "downloading" ? "下载中…" : "下载更新";
									},
									disabled: !canDownload,
									onPress: () => {
										updateAction("download");
									}
								}),
								component(Button, {
									label: "刷新状态",
									onPress: () => {
										loadUpdate(false);
									}
								})
							];
						}
					}),
					() => state?.notes ? (() => {
						const __nsh_hv28 = element("view");
						prop(__nsh_hv28, "style", { marginTop: 16 });
						const __nsh_hv29 = element("text");
						bindProp(__nsh_hv29, "style", () => ({
							color: ADMIN_C.muted,
							fontSize: 12,
							marginBottom: 6
						}));
						const __nsh_hv30 = text("更新说明");
						append(__nsh_hv29, __nsh_hv30);
						const __nsh_hv31 = element("scroll");
						bindProp(__nsh_hv31, "style", () => ({
							maxHeight: 180,
							backgroundColor: ADMIN_C.surfaceAlt,
							borderRadius: 10,
							padding: 12
						}));
						const __nsh_hv32 = element("text");
						bindProp(__nsh_hv32, "style", () => ({
							color: ADMIN_C.textSoft,
							fontSize: 12
						}));
						insert(__nsh_hv32, () => String(state.notes));
						append(__nsh_hv31, __nsh_hv32);
						append(__nsh_hv28, __nsh_hv29);
						append(__nsh_hv28, __nsh_hv31);
						return __nsh_hv28;
					})() : null,
					(() => {
						const __nsh_hv33 = element("text");
						bindProp(__nsh_hv33, "style", () => ({
							color: ADMIN_C.faint,
							fontSize: 11,
							marginTop: 14
						}));
						const __nsh_hv34 = text("检查到新版本后会自动在后台下载并校验；下载完成后由你手动点「立即安装」。安装会退出桌面端、替换程序并自动重新登记服务。");
						append(__nsh_hv33, __nsh_hv34);
						return __nsh_hv33;
					})()
				];
			}
		})]);
		return __nsh_hv13;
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
	const list$1 = listItems(page);
	const total = typeof page?.total === "number" ? page.total : list$1.length;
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
		insert(__nsh_hv25, () => list$1.length, __nsh_hv28);
		append(__nsh_hv22, __nsh_hv23);
		append(__nsh_hv22, __nsh_hv25);
		insert(__nsh_hv22, component(ErrorBanner, {
			text: failure,
			onRetry: () => {
				refresh();
			}
		}), __nsh_hv25);
		insert(__nsh_hv22, component(list, {
			style: { flex: 1 },
			each: list$1,
			estimatedItemSize: 80,
			keyExtractor: (entry, index) => `${index}:${entry?.timestamp_ms ?? 0}`,
			get empty() {
				return component(Card, { get children() {
					return component(EmptyBlock, {
						title: "没有匹配的日志",
						detail: "调整关键字后重新查询，或等待产生新日志"
					});
				} });
			},
			children: (item) => component(LogRow, { get entry() {
				return item();
			} })
		}));
		return __nsh_hv22;
	})();
}

//#endregion
//#region src/admin.tsx
const __nsh_ht0 = template(["view", { style: { flex: 1 } }]);
const __nsh_ht1 = template(["view", { style: { height: 8 } }]);
const SECTION_GLYPH = {
	overview: "◈",
	apps: "▦",
	devices: "◉",
	logs: "≡",
	update: "⇧",
	settings: "⚙",
	diagnostics: "✦"
};
/** 侧边导航分组：把高频「内容」与低频「系统」分开，减少七项平铺的拥挤感。 */
const NAV_GROUPS = [
	{
		title: "状态",
		items: ["overview", "diagnostics"]
	},
	{
		title: "内容",
		items: [
			"apps",
			"devices",
			"logs"
		]
	},
	{
		title: "系统",
		items: ["update", "settings"]
	}
];
function navItem(props) {
	const active = section() === props.item;
	return (() => {
		const __nsh_hv0 = element("view");
		bindProp(__nsh_hv0, "onPress", () => props.onPress);
		bindProp(__nsh_hv0, "style", () => ({
			flexDirection: "row",
			alignItems: "center",
			paddingVertical: 9,
			paddingHorizontal: 10,
			marginBottom: 4,
			borderRadius: 9,
			backgroundColor: active ? ADMIN_C.accentSoft : "transparent",
			borderWidth: 1,
			borderColor: active ? ADMIN_C.borderActive : "transparent"
		}));
		const __nsh_hv1 = element("text");
		bindProp(__nsh_hv1, "style", () => ({
			color: active ? ADMIN_C.accent : ADMIN_C.faint,
			fontSize: 14,
			width: 22
		}));
		insert(__nsh_hv1, () => SECTION_GLYPH[props.item]);
		const __nsh_hv2 = element("text");
		bindProp(__nsh_hv2, "style", () => ({
			color: active ? ADMIN_C.accent : ADMIN_C.textSoft,
			fontSize: 14,
			fontWeight: active ? "bold" : "normal"
		}));
		insert(__nsh_hv2, () => SECTION_LABEL[props.item]);
		append(__nsh_hv0, __nsh_hv1);
		append(__nsh_hv0, __nsh_hv2);
		return __nsh_hv0;
	})();
}
function nav() {
	return (() => {
		const __nsh_hv3 = element("view");
		bindProp(__nsh_hv3, "style", () => ({
			width: 208,
			backgroundColor: ADMIN_C.surface,
			paddingTop: 20,
			paddingHorizontal: 12,
			borderRightWidth: 1,
			borderColor: ADMIN_C.border
		}));
		const __nsh_hv4 = element("view");
		prop(__nsh_hv4, "style", {
			flexDirection: "row",
			alignItems: "center",
			gap: 10,
			paddingHorizontal: 6
		});
		const __nsh_hv5 = element("view");
		bindProp(__nsh_hv5, "style", () => ({
			width: 10,
			height: 30,
			borderRadius: 5,
			backgroundColor: ADMIN_C.accent
		}));
		const __nsh_hv6 = element("view");
		const __nsh_hv7 = element("text");
		bindProp(__nsh_hv7, "style", () => ({
			color: ADMIN_C.text,
			fontSize: 20,
			fontWeight: "bold"
		}));
		const __nsh_hv8 = text("QingLink");
		append(__nsh_hv7, __nsh_hv8);
		const __nsh_hv9 = element("text");
		bindProp(__nsh_hv9, "style", () => ({
			color: ADMIN_C.faint,
			fontSize: 10,
			letterSpacing: 1,
			marginTop: 2
		}));
		const __nsh_hv10 = text("控制中心");
		append(__nsh_hv9, __nsh_hv10);
		append(__nsh_hv6, __nsh_hv7);
		append(__nsh_hv6, __nsh_hv9);
		append(__nsh_hv4, __nsh_hv5);
		append(__nsh_hv4, __nsh_hv6);
		const __nsh_hv11 = element("view");
		bindProp(__nsh_hv11, "style", () => ({
			height: 1,
			backgroundColor: ADMIN_C.border,
			marginVertical: 14
		}));
		const __nsh_hv14 = clone(__nsh_ht0);
		const __nsh_hv15 = element("view");
		bindProp(__nsh_hv15, "style", () => ({
			height: 1,
			backgroundColor: ADMIN_C.border,
			marginBottom: 10
		}));
		const __nsh_hv16 = clone(__nsh_ht1);
		const __nsh_hv17 = element("text");
		bindProp(__nsh_hv17, "style", () => ({
			color: ADMIN_C.faint,
			fontSize: 10,
			marginTop: 8,
			marginBottom: 14,
			textAlign: "center"
		}));
		const __nsh_hv18 = text("托盘点左键可再次打开");
		append(__nsh_hv17, __nsh_hv18);
		append(__nsh_hv3, __nsh_hv4);
		append(__nsh_hv3, __nsh_hv11);
		append(__nsh_hv3, __nsh_hv14);
		append(__nsh_hv3, __nsh_hv15);
		append(__nsh_hv3, __nsh_hv16);
		append(__nsh_hv3, __nsh_hv17);
		insert(__nsh_hv3, () => NAV_GROUPS.map((group) => (() => {
			const __nsh_hv12 = element("view");
			prop(__nsh_hv12, "style", { marginBottom: 8 });
			const __nsh_hv13 = element("text");
			bindProp(__nsh_hv13, "style", () => ({
				color: ADMIN_C.faint,
				fontSize: 10,
				letterSpacing: 1,
				paddingHorizontal: 10,
				marginBottom: 6
			}));
			insert(__nsh_hv13, () => group.title);
			append(__nsh_hv12, __nsh_hv13);
			insert(__nsh_hv12, () => group.items.map((item) => navItem({
				item,
				onPress: () => switchSection(item)
			})));
			return __nsh_hv12;
		})()), __nsh_hv14);
		insert(__nsh_hv3, component(Button, {
			label: "安装 / 修复服务",
			kind: "primary",
			onPress: () => {
				action("repair");
			}
		}), __nsh_hv16);
		insert(__nsh_hv3, component(Button, {
			label: "关闭窗口",
			onPress: () => {
				invoke$1("close_panel");
			}
		}), __nsh_hv17);
		return __nsh_hv3;
	})();
}
function header() {
	return (() => {
		const __nsh_hv19 = element("view");
		prop(__nsh_hv19, "style", {
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "space-between",
			marginBottom: 18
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
		append(__nsh_hv19, __nsh_hv20);
		insert(__nsh_hv19, component(StatusPills, {}));
		return __nsh_hv19;
	})();
}
/**
* 顶栏状态胶囊区：作为 JSX 组件挂在独立响应式根上，busy / 提示 / 启动进度的
* 更新只重跑这一小块里的绑定——启动期间每 250ms 的 tick 不再牵动整窗。
*/
function StatusPills() {
	return (() => {
		const __nsh_hv23 = element("view");
		prop(__nsh_hv23, "style", {
			flexDirection: "row",
			alignItems: "center",
			gap: 8,
			maxWidth: 460
		});
		insert(__nsh_hv23, [() => busy$1() ? component(BadgePill, {
			label: "处理中…",
			tone: "gold"
		}) : null, () => statusPill()]);
		return __nsh_hv23;
	})();
}
/** 启动进度优先：有启动态显示进度胶囊，否则显示最近提示（错误加危险语气）。 */
function statusPill() {
	const launch = adminLaunchLabel();
	if (launch) return component(BadgePill, {
		label: launch,
		tone: "gold"
	});
	const status = message$1();
	if (!status) return null;
	return component(BadgePill, {
		label: status,
		get tone() {
			return status.startsWith("失败") ? "danger" : "accent";
		}
	});
}
/** 顶栏状态胶囊：允许长消息换行，避免把标题挤出去。 */
function BadgePill(props) {
	const palette = props.tone === "danger" ? {
		fg: ADMIN_C.danger,
		bg: ADMIN_C.dangerSoft
	} : props.tone === "gold" ? {
		fg: ADMIN_C.gold,
		bg: ADMIN_C.goldSoft
	} : {
		fg: ADMIN_C.accent,
		bg: ADMIN_C.accentSoft
	};
	return (() => {
		const __nsh_hv24 = element("view");
		bindProp(__nsh_hv24, "style", () => ({
			paddingVertical: 4,
			paddingHorizontal: 10,
			borderRadius: 10,
			backgroundColor: palette.bg
		}));
		const __nsh_hv25 = element("text");
		bindProp(__nsh_hv25, "style", () => ({
			color: palette.fg,
			fontSize: 11,
			fontWeight: "bold",
			maxWidth: 420
		}));
		insert(__nsh_hv25, () => props.label);
		append(__nsh_hv24, __nsh_hv25);
		return __nsh_hv24;
	})();
}
function SectionLabel(props) {
	return (() => {
		const __nsh_hv26 = element("text");
		bindProp(__nsh_hv26, "style", () => ({
			color: ADMIN_C.muted,
			fontSize: 12,
			marginBottom: 8
		}));
		insert(__nsh_hv26, () => props.text);
		return __nsh_hv26;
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
		const __nsh_hv27 = element("scroll");
		prop(__nsh_hv27, "style", { flex: 1 });
		insert(__nsh_hv27, [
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
		return __nsh_hv27;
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
		const __nsh_hv28 = element("scroll");
		prop(__nsh_hv28, "style", { flex: 1 });
		insert(__nsh_hv28, [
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
		return __nsh_hv28;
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
	return overviewPage();
}
function AdminApp() {
	initAdmin();
	return (() => {
		const __nsh_hv29 = element("view");
		prop(__nsh_hv29, "testID", "admin-root");
		bindProp(__nsh_hv29, "style", () => ({
			flex: 1,
			flexDirection: "row",
			backgroundColor: ADMIN_C.bg
		}));
		const __nsh_hv30 = element("view");
		prop(__nsh_hv30, "style", {
			flex: 1,
			minHeight: 0,
			paddingHorizontal: 26,
			paddingTop: 22,
			paddingBottom: 18
		});
		const __nsh_hv31 = element("view");
		prop(__nsh_hv31, "style", {
			flex: 1,
			minHeight: 0
		});
		insert(__nsh_hv31, () => content());
		append(__nsh_hv30, __nsh_hv31);
		insert(__nsh_hv30, () => header(), __nsh_hv31);
		append(__nsh_hv29, __nsh_hv30);
		insert(__nsh_hv29, () => nav(), __nsh_hv30);
		return __nsh_hv29;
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
/** 环形加载指示：原生 spin 动画，只占很小区域；颜色随场景传入。 */
function Spinner(props) {
	return (() => {
		const __nsh_hv27 = element("view");
		bindProp(__nsh_hv27, "style", () => ({
			width: props.size ?? 14,
			height: props.size ?? 14,
			borderRadius: (props.size ?? 14) / 2,
			borderWidth: 2,
			borderColor: C.border,
			borderTopColor: props.color ?? C.accent,
			animationName: "spin",
			animationDuration: "0.8s",
			animationTimingFunction: "linear",
			animationIterationCount: "infinite",
			animationFrameRate: 30
		}));
		return __nsh_hv27;
	})();
}
/** 空列表首次加载时的占位：别让“正在读取”看起来像“没有数据”。 */
function LoadingBlock(props) {
	return (() => {
		const __nsh_hv28 = element("view");
		prop(__nsh_hv28, "style", {
			paddingVertical: 48,
			alignItems: "center",
			justifyContent: "center"
		});
		const __nsh_hv29 = element("view");
		prop(__nsh_hv29, "style", {
			flexDirection: "row",
			alignItems: "center",
			gap: 6
		});
		const __nsh_hv30 = element("text");
		bindProp(__nsh_hv30, "style", () => ({
			color: C.muted,
			fontSize: 13
		}));
		insert(__nsh_hv30, () => props.label);
		append(__nsh_hv29, __nsh_hv30);
		insert(__nsh_hv29, component(Spinner, {
			size: 16,
			get color() {
				return C.muted;
			}
		}), __nsh_hv30);
		append(__nsh_hv28, __nsh_hv29);
		return __nsh_hv28;
	})();
}
/** 可选中的列表行；ref 供选中项自动滚入可视区。 */
function Row(props) {
	return (() => {
		const __nsh_hv31 = element("view");
		((__nsh_ho, __nsh_hk) => ref(__nsh_ho[__nsh_hk], __nsh_hv31) || (__nsh_ho[__nsh_hk] = __nsh_hv31))(props, "ref");
		bindProp(__nsh_hv31, "onPress", () => props.onPress);
		bindProp(__nsh_hv31, "style", () => ({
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
		const __nsh_hv32 = element("view");
		prop(__nsh_hv32, "style", {
			flex: 1,
			marginLeft: 13
		});
		const __nsh_hv33 = element("text");
		bindProp(__nsh_hv33, "style", () => ({
			color: props.selected ? C.text : C.textSoft,
			fontSize: 17,
			fontWeight: "600"
		}));
		insert(__nsh_hv33, () => props.title);
		append(__nsh_hv32, __nsh_hv33);
		insert(__nsh_hv32, () => props.subtitle ? (() => {
			const __nsh_hv34 = element("text");
			bindProp(__nsh_hv34, "style", () => ({
				color: C.faint,
				fontSize: 11,
				marginTop: 3
			}));
			insert(__nsh_hv34, () => props.subtitle);
			return __nsh_hv34;
		})() : null);
		append(__nsh_hv31, __nsh_hv32);
		insert(__nsh_hv31, component(GameIcon, {
			get icon() {
				return props.icon;
			},
			get name() {
				return props.title;
			},
			get selected() {
				return props.selected;
			}
		}), __nsh_hv32);
		insert(__nsh_hv31, () => props.busy ? (() => {
			const __nsh_hv35 = element("view");
			prop(__nsh_hv35, "style", { marginLeft: 10 });
			insert(__nsh_hv35, component(Spinner, { size: 16 }));
			return __nsh_hv35;
		})() : props.running !== void 0 ? component(StatusDot, { get running() {
			return props.running;
		} }) : null);
		return __nsh_hv31;
	})();
}
/** 管理页的大按钮：危险操作用红色，普通操作用蓝色。 */
function ActionRow(props) {
	const danger = props.tone === "danger";
	return (() => {
		const __nsh_hv36 = element("view");
		((__nsh_ho, __nsh_hk) => ref(__nsh_ho[__nsh_hk], __nsh_hv36) || (__nsh_ho[__nsh_hk] = __nsh_hv36))(props, "ref");
		bindProp(__nsh_hv36, "onPress", () => props.onPress);
		bindProp(__nsh_hv36, "style", () => ({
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
		const __nsh_hv37 = element("view");
		prop(__nsh_hv37, "style", {
			width: 6,
			alignItems: "center"
		});
		insert(__nsh_hv37, () => props.selected ? (() => {
			const __nsh_hv38 = element("view");
			bindProp(__nsh_hv38, "style", () => ({
				width: 4,
				height: 34,
				borderRadius: 2,
				backgroundColor: danger ? C.danger : C.accent
			}));
			return __nsh_hv38;
		})() : null);
		const __nsh_hv39 = element("view");
		prop(__nsh_hv39, "style", {
			flex: 1,
			marginLeft: 14
		});
		const __nsh_hv40 = element("text");
		bindProp(__nsh_hv40, "style", () => ({
			color: C.text,
			fontSize: 19,
			fontWeight: "bold"
		}));
		insert(__nsh_hv40, () => props.title);
		const __nsh_hv41 = element("text");
		bindProp(__nsh_hv41, "style", () => ({
			color: C.faint,
			fontSize: 12,
			marginTop: 5
		}));
		insert(__nsh_hv41, () => props.detail);
		append(__nsh_hv39, __nsh_hv40);
		append(__nsh_hv39, __nsh_hv41);
		append(__nsh_hv36, __nsh_hv37);
		append(__nsh_hv36, __nsh_hv39);
		return __nsh_hv36;
	})();
}
/** 按键图例：随最近一次输入设备（手柄 / 键盘 / 鼠标）实时切换文案。 */
function keyHints(mode) {
	if (mode === "keyboard") return "方向键 选择 · Enter 确认 · Delete 结束进程 · Esc 返回 · Tab 切页 · Y 筛选";
	if (mode === "mouse") return "点击 选择/执行 · 进程页点选后按 X 或 Delete 结束进程";
	return "摇杆 滚动(推住加速) · 方向键 选择/切页 · A 确认 · X 结束进程 · B 返回 · LB/RB 切页 · Y 筛选";
}
/**
* 底部固定高度区域：提示条与按键图例共用同一块高度，避免打开时上下跳动。
* 启动中时提示条升级为进度条：行内旋转指示 + 已等待秒数/该阶段上限 + 细进度线；
* Steam 游戏进入确认阶段后文案与上限切到「Steam 正在启动」与 90 秒窗口。
* 所有派生文本都在响应式表达式里读取 props，避免顶层求值导致提示不刷新。
*/
function Footer(props) {
	const elapsedMs = () => {
		const active = props.launch;
		if (!active) return 0;
		return Math.max(0, (props.tick ?? active.startedAt) - active.startedAt);
	};
	const limitMs = () => {
		const active = props.launch;
		return active && active.phase === "steam" ? STEAM_CONFIRM_TIMEOUT_MS : LAUNCH_TIMEOUT_MS;
	};
	const text = () => {
		const active = props.launch;
		if (active) {
			const seconds = Math.floor(elapsedMs() / 1e3);
			const limit = Math.round(limitMs() / 1e3);
			return `${active.phase === "steam" ? "Steam 正在启动" : "正在启动"}「${active.name}」… ${seconds} 秒 / ${limit} 秒`;
		}
		return props.message || (props.busy ? "处理中…" : "");
	};
	const tone = () => props.launch ? "info" : props.tone ?? "info";
	const stripBackground = () => {
		if (props.launch || props.busy) return C.goldSoft;
		const current = tone();
		if (current === "error") return C.dangerSoft;
		if (current === "success") return C.runningSoft;
		return text() ? C.goldSoft : "transparent";
	};
	const textColor = () => {
		const current = tone();
		if (current === "error") return C.danger;
		if (current === "success") return C.running;
		return C.gold;
	};
	const progressWidth = () => {
		return `${Math.min(100, Math.max(0, elapsedMs() / limitMs() * 100)).toFixed(1)}%`;
	};
	return (() => {
		const __nsh_hv42 = element("view");
		prop(__nsh_hv42, "style", {
			height: 76,
			justifyContent: "flex-end"
		});
		const __nsh_hv43 = element("view");
		bindProp(__nsh_hv43, "style", () => ({
			height: 30,
			borderRadius: 8,
			paddingHorizontal: 12,
			justifyContent: "center",
			backgroundColor: stripBackground()
		}));
		const __nsh_hv44 = element("view");
		prop(__nsh_hv44, "style", {
			flexDirection: "row",
			alignItems: "center"
		});
		const __nsh_hv46 = element("text");
		bindProp(__nsh_hv46, "style", () => ({
			color: textColor(),
			fontSize: 12
		}));
		insert(__nsh_hv46, () => text());
		append(__nsh_hv44, __nsh_hv46);
		insert(__nsh_hv44, () => props.launch || props.busy ? (() => {
			const __nsh_hv45 = element("view");
			prop(__nsh_hv45, "style", { marginRight: 8 });
			insert(__nsh_hv45, component(Spinner, {
				size: 12,
				get color() {
					return textColor();
				}
			}));
			return __nsh_hv45;
		})() : null, __nsh_hv46);
		append(__nsh_hv43, __nsh_hv44);
		insert(__nsh_hv43, () => props.launch ? (() => {
			const __nsh_hv47 = element("view");
			bindProp(__nsh_hv47, "style", () => ({
				height: 2,
				borderRadius: 1,
				backgroundColor: C.border,
				marginTop: 4
			}));
			const __nsh_hv48 = element("view");
			bindProp(__nsh_hv48, "style", () => ({
				height: 2,
				borderRadius: 1,
				backgroundColor: C.accent,
				width: progressWidth()
			}));
			append(__nsh_hv47, __nsh_hv48);
			return __nsh_hv47;
		})() : null);
		const __nsh_hv49 = element("view");
		bindProp(__nsh_hv49, "style", () => ({
			height: 1,
			backgroundColor: C.border,
			marginTop: 8,
			marginBottom: 10
		}));
		const __nsh_hv50 = element("view");
		prop(__nsh_hv50, "style", {
			flexDirection: "row",
			justifyContent: "space-between",
			alignItems: "center"
		});
		const __nsh_hv51 = element("text");
		bindProp(__nsh_hv51, "style", () => ({
			color: C.faint,
			fontSize: 11
		}));
		insert(__nsh_hv51, () => keyHints(props.inputMode));
		const __nsh_hv52 = element("text");
		bindProp(__nsh_hv52, "style", () => ({
			color: C.accentDim,
			fontSize: 11,
			fontWeight: "bold"
		}));
		insert(__nsh_hv52, () => props.inputMode === "keyboard" ? "ESC 关闭" : "XBOX 关闭");
		append(__nsh_hv50, __nsh_hv51);
		append(__nsh_hv50, __nsh_hv52);
		append(__nsh_hv42, __nsh_hv43);
		append(__nsh_hv42, __nsh_hv49);
		append(__nsh_hv42, __nsh_hv50);
		return __nsh_hv42;
	})();
}

//#endregion
//#region src/quick_signals.ts
/**
* 手柄快捷面板的共享信号、提示条与 host.call 封装。
*
* 这里只放「状态与底层调用」，动作流程在 `quick_state.ts`（页签/导航/确认）与
* `quick_launch.ts`（启动游戏状态机）；渲染层在 `quick_tabs.tsx` / `ui.tsx`。
*/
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
const messageTone = signal("info");
const busy = signal(false);
const processFilter = signal("user");
/** 列表/动作数据的加载态：空列表 + 加载中显示占位，而不是误报“暂无/没有”。 */
const gamesLoaded = signal(false);
const windowsLoading = signal(false);
/** 面板打开时后台任务会主动推送一次进程列表，首帧即视为“正在读取”。 */
const processesLoading = signal(true);
const powerLoading = signal(false);
const inputMode = signal("gamepad");
/** 鼠标点击列表/页签时由渲染层调用，把手柄图例切成鼠标文案。 */
function markMouse() {
	if (inputMode() !== "mouse") inputMode.update(() => "mouse");
}
function showMessage(text, tone = "info") {
	message.set(text);
	messageTone.set(tone);
}
/** 后端 message 事件只有文本：按常见前缀推断语气，失败/超时一律用错误色。 */
function toneFor(text) {
	if (text.includes("失败") || text.includes("超时")) return "error";
	if (text.startsWith("已")) return "success";
	return "info";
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
/**
* host.call：非 quiet 调用标记忙碌；失败时同步到桌面端日志与提示条。
* quiet 用于页签切换时的静默刷新与启动状态机，避免背景请求让底部文案闪烁“处理中…”。
*/
async function invoke(name, data, timeoutMs = 9e3, quiet = false, label = name) {
	if (!quiet) {
		pending += 1;
		busy.set(true);
	}
	try {
		return await withTimeout(host.call(name, data ?? null), timeoutMs, label);
	} catch (caught) {
		const text = `失败：${(caught instanceof Error ? caught.message : String(caught)).replace(/^Error:\s*/, "")}`;
		showMessage(text, "error");
		host.call("log_error", {
			source: name,
			error: text
		}).catch(() => {});
		return;
	} finally {
		if (!quiet) {
			pending = Math.max(0, pending - 1);
			if (pending === 0) busy.set(false);
		}
	}
}

//#endregion
//#region src/input_pacer.ts
/**
* 创建有界队列节流器。
*
* - `intervalMs`：两次实际生效之间的最小间隔；
* - `maxPending`：尾缘最多排队多少个待处理输入（默认 4，约一屏页签数量）。
*/
function createPacer(intervalMs, onFire, maxPending = 4) {
	let lastAt = -Number.MAX_VALUE;
	const queue = [];
	let timer = null;
	const drain = () => {
		timer = null;
		const next = queue.shift();
		if (next === void 0) return;
		lastAt = Date.now();
		onFire(next);
		if (queue.length > 0) timer = setTimeout(drain, intervalMs);
	};
	return {
		push(value) {
			queue.push(value);
			while (queue.length > maxPending) queue.shift();
			if (timer !== null) return;
			const wait = intervalMs - (Date.now() - lastAt);
			if (wait <= 0) drain();
			else timer = setTimeout(drain, wait);
		},
		reset() {
			if (timer !== null) clearTimeout(timer);
			timer = null;
			queue.length = 0;
			lastAt = -Number.MAX_VALUE;
		}
	};
}

//#endregion
//#region src/quick_launch.ts
/**
* 快捷面板的启动游戏接线：共享状态机在 `launch_flow.ts`，这里注入面板自己的
* invoke / 提示条 / 成功延时关面板 / 超时刷新列表。
*/
const flow = createLaunchFlow({
	call: (name, data, timeoutMs, label) => invoke(name, data, timeoutMs, true, label),
	notify: showMessage,
	closePanel: () => {
		invoke("close_panel", null, 1500, true, "关闭面板");
	},
	refresh: () => {
		invoke("list_games", null, 8e3, true, "刷新游戏");
	},
	launchedMessage: (name) => `已启动「${name}」，即将进入游戏…`
});
const launching = flow.launching;
const launchedId = flow.launchedId;
const launchTick = flow.tick;
const startLaunch = flow.start;
const handleLaunchState = flow.handleState;

//#endregion
//#region src/quick_state.ts
/**
* 手柄快捷面板的动作流程：页签切换、导航节流、确认动作、数据刷新与 host 事件装配。
* 共享信号在 `quick_signals.ts`，启动游戏状态机在 `quick_launch.ts`，渲染在 `quick_tabs.tsx`。
*/
const gameRows = [];
const windowRows = [];
const powerRows = [];
let lastWindowsAt = Date.now();
let lastProcessesAt = 0;
let lastPowerAt = 0;
let powerInFlight = false;
let lastConfirmAt = 0;
/** 用户进程过滤：与移动端「用户 / 全部」筛选一致。 */
const activeProcesses = computed(() => {
	const all = processes();
	return processFilter() === "user" ? all.filter((item) => item.group !== "system") : all;
});
/** 进程页展示模型：按分组切成「标题 + 条目」的扁平数组，O(n) 构建且随数据变化缓存。 */
const processListModel = computed(() => {
	const rows = [];
	let cursorIndex = 0;
	let lastGroup = null;
	let header = null;
	for (const process of activeProcesses()) {
		const group = process.group ?? "background";
		if (group !== lastGroup) {
			header = {
				key: `g:${group}`,
				header: true,
				label: GROUP_LABEL[group],
				count: 0,
				process: null,
				cursorIndex: -1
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
			cursorIndex
		});
		cursorIndex += 1;
	}
	return rows;
});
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
/** 管理页动作清单：睡眠、音量与输出通道、分辨率、服务修复。随数据与加载态缓存。 */
const powerItems = computed(() => {
	const current = volume();
	const loading = powerLoading();
	const volumeText = current ? `当前音量 ${current.percent}%${current.muted ? " · 已静音" : ""}` : loading ? "正在读取音量…" : "音量状态未知";
	const outputs = audioOutputs();
	const currentOutput = outputs.find((item) => item.is_default) ?? outputs[0];
	const outputText = outputs.length === 0 ? loading ? "正在读取输出通道…" : "未检测到输出通道" : `${currentOutput?.name ?? "未知设备"}${outputs.length > 1 ? ` · 共 ${outputs.length} 个通道` : ""}`;
	const display = primaryDisplay();
	const displayText = display ? `当前 ${display.current_mode.width}×${display.current_mode.height} @ ${formatHz(display.current_mode.refresh_millihz)} · 确认后进入选择` : loading ? "正在读取显示器…" : "未检测到显示器";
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
});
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
/** 进程页对当前选中项执行结束进程；供 X 键 / Delete / 鼠标点击复用。 */
async function killCurrent() {
	if (tab() !== "processes") return;
	const process = activeProcesses()[cursor()];
	if (!process) return;
	if (await invoke("kill_process", { pid: process.pid }, 8e3, false, "结束进程") !== void 0) showMessage(`已结束进程：${process.name}`, "success");
	await invoke("list_processes", null, 12e3, true, "刷新进程");
}
/**
* 页签数据刷新策略（stale-while-revalidate）：
* - 打开面板时后台已推送过一轮数据，切换页签先直接展示；TTL 内不重复枚举；
* - 超过 TTL 才静默后台刷新，旧列表保留避免闪烁；失败不更新 TTL，下次切回重试；
* - 同一时刻只允许一个刷新请求在途，快速来回切页签不会堆积进程枚举线程。
*/
function loadWindows() {
	if (windowsLoading()) return;
	if (Date.now() - lastWindowsAt < 2e3) return;
	windowsLoading.set(true);
	invoke("list_windows", null, 8e3, true, "读取窗口").then((result) => {
		windowsLoading.set(false);
		if (result !== void 0) lastWindowsAt = Date.now();
	});
}
function loadProcesses() {
	if (processesLoading()) return;
	if (Date.now() - lastProcessesAt < 2e3) return;
	processesLoading.set(true);
	invoke("list_processes", null, 12e3, true, "读取进程").then((result) => {
		processesLoading.set(false);
		if (result !== void 0) lastProcessesAt = Date.now();
	});
}
function loadPower() {
	if (powerInFlight) return;
	if (lastPowerAt !== 0 && Date.now() - lastPowerAt < 2e3) return;
	powerInFlight = true;
	powerLoading.set(true);
	const requests = [
		invoke("get_volume", null, 6e3, true, "读取音量"),
		invoke("get_audio_outputs", null, 6e3, true, "读取输出通道"),
		invoke("get_displays", null, 6e3, true, "读取显示器")
	];
	Promise.all(requests).then((results) => {
		powerInFlight = false;
		powerLoading.set(false);
		if (results.every((item) => item !== void 0)) lastPowerAt = Date.now();
	});
}
function ensureTabData(next) {
	if (next === "windows") loadWindows();
	else if (next === "processes") loadProcesses();
	else if (next === "power") loadPower();
}
/** 切换到指定页签；进入窗口/进程/管理页时按 TTL 顺手刷新数据。 */
function switchTab(next) {
	if (tab() === next) return;
	if (displayPickerOpen()) closeDisplayPicker();
	tab.set(next);
	cursor.set(0);
	showMessage("", "info");
	ensureTabData(next);
}
/** 打开精简分辨率选择视图；候选由服务端按分辨率档位收敛，通常不超过 8 条。 */
async function openDisplayPicker() {
	const result = await invoke("get_display_options", null, 8e3, false, "读取分辨率");
	if (!result) return;
	const response = result;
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
function closeDisplayPicker() {
	displayPickerOpen.set(false);
}
/** 手柄 A / 键盘 Enter / 鼠标点击：对当前光标条目执行动作。 */
async function confirmCurrent() {
	if (displayPickerOpen()) {
		if (!displayOptions()[displayPickerCursor()]) return;
		if (await invoke("apply_display_mode", { index: displayPickerCursor() }, 1e4, false, "切换分辨率") !== void 0) closeDisplayPicker();
		return;
	}
	const current = tab();
	if (current === "games") {
		const game = games()[cursor()];
		if (!game) return;
		if (game.running) await invoke("close", { exe_path: game.exe_path }, 1e4, false, "结束游戏");
		else startLaunch(game);
		return;
	}
	if (current === "windows") {
		const window = windows()[cursor()];
		if (window) await invoke("switch_window", { hwnd: window.hwnd }, 6e3, false, "切换窗口");
		return;
	}
	if (current === "processes") {
		showMessage("按 X / Delete 结束选中的进程", "info");
		return;
	}
	const item = powerItems()[cursor()];
	if (!item) return;
	switch (item.action) {
		case "sleep":
			await invoke("sleep", null, 6e3, false, "睡眠");
			break;
		case "volume_down":
			await invoke("volume_down", null, 6e3, false, "降低音量");
			break;
		case "volume_up":
			await invoke("volume_up", null, 6e3, false, "提高音量");
			break;
		case "volume_mute":
			await invoke("volume_mute", null, 6e3, false, "切换静音");
			break;
		case "cycle_audio_output":
			await invoke("cycle_audio_output", null, 6e3, false, "切换输出通道");
			break;
		case "pick_display_mode":
			await openDisplayPicker();
			break;
		case "repair_service": {
			showMessage("正在修复服务，请在管理员授权（UAC）窗口确认…", "info");
			const result = await invoke("repair_service", null, 32e4, false, "修复服务");
			if (typeof result === "string") showMessage(result, "success");
			break;
		}
	}
}
/** 导航节流：领先触发 + 尾缘排队，连按页签/方向不会丢；提交键另走冷却防误触。 */
const tabPacer = createPacer(90, (dx) => {
	const index = TABS.indexOf(tab());
	const next = TABS[(index + (dx > 0 ? 1 : -1) + TABS.length) % TABS.length];
	switchTab(next);
});
const navPacer = createPacer(16, (dy) => {
	if (displayPickerOpen()) {
		const count = displayOptions().length;
		if (count > 0) displayPickerCursor.set((displayPickerCursor() + (dy > 0 ? 1 : -1) + count) % count);
		return;
	}
	const count = itemCount();
	if (count === 0) return;
	cursor.set((cursor() + (dy > 0 ? 1 : -1) + count) % count);
});
/** 三个列表推送：数据到达即清加载态并刷新 TTL，同时把越界光标夹回合法范围。 */
function registerListEvents() {
	host.on("games", (data) => {
		const list = data;
		if (!Array.isArray(list)) return;
		games.set(list);
		gamesLoaded.set(true);
		clampCursor();
	});
	host.on("windows", (data) => {
		const list = data;
		if (!Array.isArray(list)) return;
		windows.set(list);
		windowsLoading.set(false);
		lastWindowsAt = Date.now();
		clampCursor();
	});
	host.on("processes", (data) => {
		const list = data;
		if (!Array.isArray(list)) return;
		processes.set(list);
		processesLoading.set(false);
		lastProcessesAt = Date.now();
		clampCursor();
	});
}
/** 服务状态、音量 / 输出通道 / 显示器与分辨率候选等背景快照。 */
function registerStatusEvents() {
	host.on("service_status", (data) => {
		const status = data;
		if (status) serviceStatus.set(status);
	});
	host.on("volume_status", (data) => {
		const status = data;
		if (status) volume.set(status);
	});
	host.on("audio_outputs", (data) => {
		const response = data;
		if (response && Array.isArray(response.devices)) audioOutputs.set(response.devices);
	});
	host.on("displays", (data) => {
		const list = data;
		if (Array.isArray(list)) displays.set(list);
	});
	host.on("display_options", (data) => {
		const response = data;
		if (response && Array.isArray(response.options)) {
			displayOptions.set(response.options);
			const count = response.options.length;
			if (count > 0 && displayPickerCursor() >= count) displayPickerCursor.set(0);
		}
	});
}
/** 提示条、启动终态、输入设备图例与导航/确认/返回等语义事件。 */
function registerActionEvents() {
	host.on("message", (data) => {
		if (typeof data === "string") showMessage(data, toneFor(data));
	});
	host.on("launch_state", handleLaunchState);
	host.on("input_mode", (data) => {
		if (data === "gamepad" || data === "keyboard" || data === "mouse") inputMode.set(data);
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
				invoke("close_window", { hwnd: window.hwnd }, 6e3, false, "关闭窗口").then(() => invoke("list_windows", null, 8e3, true, "刷新窗口"));
				return;
			}
		}
		invoke("close_panel", null, 1500, false, "关闭面板");
	});
	host.on("toggle_filter", () => {
		if (tab() !== "processes") return;
		const next = processFilter() === "user" ? "all" : "user";
		processFilter.set(next);
		cursor.set(0);
		showMessage(next === "user" ? "仅显示用户进程" : "显示全部进程", "info");
	});
	host.on("nav", (data) => {
		const nav = data;
		if (!nav) return;
		if (nav.dx) tabPacer.push(nav.dx > 0 ? 1 : -1);
		if (nav.dy) navPacer.push(nav.dy > 0 ? 1 : -1);
	});
	host.on("confirm", () => {
		const now = Date.now();
		if (now - lastConfirmAt < 120) return;
		lastConfirmAt = now;
		confirmCurrent();
	});
}
/** host 事件只注册一次；由 QuickPanel 首次渲染时调用，管理窗口不会注册这些事件。 */
let initialized = false;
function initQuick() {
	if (initialized) return;
	initialized = true;
	registerListEvents();
	registerStatusEvents();
	registerActionEvents();
	setTimeout(() => {
		invoke("service_status", null, 8e3, true, "读取服务状态");
		loadPower();
	}, 0);
}

//#endregion
//#region src/quick_tabs.tsx
/**
* 手柄快捷面板的页签渲染：游戏 / 窗口 / 进程 / 管理 + 分辨率选择视图。
* 只做展示与事件绑定；状态与动作在 quick_state.ts / quick_launch.ts / quick_signals.ts。
*/
/** 非进程页的选中项滚动：保留按行 ref 的 nearest 行为。 */
effect(() => {
	const current = cursor();
	const active = tab();
	games();
	windows();
	powerItems();
	if (active === "processes" || displayPickerOpen()) return;
	const node = (active === "games" ? gameRows : active === "windows" ? windowRows : powerRows)[current] ?? null;
	if (node) node.reveal({
		vertical: "nearest",
		horizontal: "nearest",
		animated: false
	});
});
/** 进程页虚拟列表：只渲染视口附近的行；用可见范围判断是否需要滚动到选中项。 */
let processList = null;
let visibleFirst = 0;
let visibleLast = -1;
function noteProcessViewable(info) {
	let first = Number.MAX_SAFE_INTEGER;
	let last = -1;
	for (const token of info.viewableItems) {
		if (!token.isViewable) continue;
		if (token.index < first) first = token.index;
		if (token.index > last) last = token.index;
	}
	if (last >= 0) {
		visibleFirst = first;
		visibleLast = last;
	}
}
effect(() => {
	const current = cursor();
	if (tab() !== "processes" || displayPickerOpen()) {
		visibleLast = -1;
		return;
	}
	const flat = processListModel().findIndex((row) => !row.header && row.cursorIndex === current);
	if (flat < 0 || visibleLast < 0 || !processList) return;
	if (flat < visibleFirst) processList.scrollToIndex({
		index: flat,
		animated: false,
		viewPosition: 0
	});
	else if (flat > visibleLast) processList.scrollToIndex({
		index: flat,
		animated: false,
		viewPosition: 1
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
		}), () => list.length === 0 ? gamesLoaded() ? (() => {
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
		})() : component(LoadingBlock, { label: "正在读取游戏列表…" }) : component(ScrollList, { get children() {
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
					return launching()?.id === game.id ? `${launching()?.phase === "steam" ? "Steam 启动中" : "启动中"}… 已等待 ${Math.max(0, Math.floor((launchTick() - (launching()?.startedAt ?? 0)) / 1e3))} 秒` : launchedId() === game.id ? "已启动 · 即将进入游戏" : game.running ? "运行中 · 确认结束" : "未运行 · 确认启动";
				},
				get selected() {
					return tab() === "games" && cursor() === index;
				},
				get running() {
					return game.running || launchedId() === game.id;
				},
				get busy() {
					return launching()?.id === game.id;
				},
				onPress: () => {
					markMouse();
					cursor.set(index);
					if (game.running) invoke("close", { exe_path: game.exe_path }, 1e4, false, "结束游戏");
					else startLaunch(game);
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
		}), () => list.length === 0 ? windowsLoading() ? component(LoadingBlock, { label: "正在读取窗口列表…" }) : (() => {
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
					invoke("switch_window", { hwnd: window.hwnd }, 6e3, false, "切换窗口");
				}
			}));
		} })]);
		return __nsh_hv2;
	})();
}
function processesTab() {
	return (() => {
		const __nsh_hv4 = element("view");
		prop(__nsh_hv4, "style", {
			flex: 1,
			minHeight: 0
		});
		insert(__nsh_hv4, [
			component(SectionTitle, {
				get title() {
					return activeProcesses().length ? "运行进程" : "运行进程（空）";
				},
				get count() {
					return activeProcesses().length;
				}
			}),
			() => activeProcesses().length === 0 ? processesLoading() ? component(LoadingBlock, { label: "正在读取进程列表…" }) : (() => {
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
			})() : null,
			component(list, {
				style: {
					flex: 1,
					minHeight: 0
				},
				get each() {
					return processListModel();
				},
				estimatedItemSize: 68,
				keyExtractor: (row) => row.key,
				ref: (node) => {
					processList = node;
				},
				onViewableItemsChange: noteProcessViewable,
				children: (item) => (() => {
					const __nsh_hv6 = element("view");
					insert(__nsh_hv6, () => item().header ? component(SectionTitle, {
						get title() {
							return item().label;
						},
						get count() {
							return item().count;
						}
					}) : component(Row, {
						get icon() {
							return item().process?.icon;
						},
						get title() {
							return item().process?.name ?? "";
						},
						get subtitle() {
							return `PID ${item().process?.pid ?? 0}`;
						},
						get selected() {
							return tab() === "processes" && cursor() === item().cursorIndex;
						},
						onPress: () => {
							markMouse();
							cursor.set(item().cursorIndex);
							killCurrent();
						}
					}));
					return __nsh_hv6;
				})()
			})
		]);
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

//#endregion
//#region src/quick.tsx
function QuickPanel() {
	initQuick();
	return (() => {
		const __nsh_hv0 = element("view");
		prop(__nsh_hv0, "testID", "root");
		bindProp(__nsh_hv0, "style", () => ({
			flex: 1,
			backgroundColor: C.bg
		}));
		const __nsh_hv1 = element("view");
		prop(__nsh_hv1, "style", {
			flex: 1,
			paddingTop: 28,
			paddingBottom: 10,
			paddingLeft: 24,
			paddingRight: 24
		});
		const __nsh_hv2 = element("view");
		bindProp(__nsh_hv2, "style", () => ({
			height: 1,
			backgroundColor: C.border,
			marginTop: 22
		}));
		const __nsh_hv3 = element("view");
		prop(__nsh_hv3, "style", {
			flex: 1,
			minHeight: 0
		});
		insert(__nsh_hv3, [
			() => displayPickerOpen() ? displayPicker() : null,
			() => !displayPickerOpen() && tab() === "games" ? gamesTab() : null,
			() => !displayPickerOpen() && tab() === "windows" ? windowsTab() : null,
			() => !displayPickerOpen() && tab() === "processes" ? processesTab() : null,
			() => !displayPickerOpen() && tab() === "power" ? powerTab() : null
		]);
		append(__nsh_hv1, __nsh_hv2);
		append(__nsh_hv1, __nsh_hv3);
		insert(__nsh_hv1, component(Header, { onClose: () => {
			markMouse();
			invoke("close_panel", null, 1500, false, "关闭面板");
		} }), __nsh_hv2);
		insert(__nsh_hv1, component(TabBar, {
			get active() {
				return tab();
			},
			onSelect: (next) => {
				markMouse();
				switchTab(next);
			}
		}), __nsh_hv3);
		insert(__nsh_hv1, component(Footer, {
			get message() {
				return message();
			},
			get tone() {
				return messageTone();
			},
			get busy() {
				return busy();
			},
			get inputMode() {
				return inputMode();
			},
			get launch() {
				return launching();
			},
			get tick() {
				return launchTick();
			}
		}));
		append(__nsh_hv0, __nsh_hv1);
		return __nsh_hv0;
	})();
}

//#endregion
//#region App.tsx
/** nsh 面板入口：同一 bundle 按宿主参数渲染手柄面板或完整管理窗口。 */
const params = host.params;
mount(params?.mode === "admin" ? AdminApp : QuickPanel);

//#endregion