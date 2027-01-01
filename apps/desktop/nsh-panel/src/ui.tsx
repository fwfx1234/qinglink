import { Image, Text, View } from "nsh";
import type { ViewRef } from "nsh";
import {
  C,
  LAUNCH_TIMEOUT_MS,
  STEAM_CONFIRM_TIMEOUT_MS,
  TABS,
  TAB_LABEL,
  type LaunchPhase,
  type MessageTone,
  type Tab,
} from "./types";
import type { InputMode } from "./quick_signals";

/** 顶部品牌头：连接状态 + 可点击的关闭按钮（鼠标与键盘都能关闭面板）。 */
export function Header(props: { onClose?: () => void }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 11 }}>
        <View style={{ width: 8, height: 30, borderRadius: 4, backgroundColor: C.accent }} />
        <View>
          <Text style={{ color: C.text, fontSize: 27, fontWeight: "bold", letterSpacing: 1 }}>
            QingLink
          </Text>
          <Text style={{ color: C.faint, fontSize: 10, letterSpacing: 2, marginTop: 3 }}>
            GAMEPAD COMMAND CENTER
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View
          style={{
            flexDirection: "row", alignItems: "center",
            gap: 6, paddingVertical: 6, paddingHorizontal: 12,
            borderRadius: 16, backgroundColor: C.accentSoft,
          }}
        >
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: C.accent }} />
          <Text style={{ color: C.accent, fontSize: 11, fontWeight: "bold" }}>已连接</Text>
        </View>
        <View
          accessibilityLabel="关闭面板"
          onPress={props.onClose}
          style={{
            width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center",
            backgroundColor: C.surfaceAlt, borderWidth: 1, borderColor: C.border,
          }}
        >
          <Text style={{ color: C.muted, fontSize: 14, fontWeight: "bold" }}>✕</Text>
        </View>
      </View>
    </View>
  );
}

/** 顶部页签栏：等宽分段控件，支持鼠标点击切换。 */
export function TabBar(props: { active: Tab; onSelect?: (tab: Tab) => void }) {
  return (
    <View
      style={{
        flexDirection: "row", gap: 4, marginTop: 22, marginBottom: 20,
        padding: 4, borderRadius: 11, backgroundColor: C.surfaceAlt,
      }}
    >
      {TABS.map((item) => {
        const active = props.active === item;
        return (
          <View
            onPress={() => props.onSelect?.(item)}
            style={{
              flex: 1, paddingVertical: 10, borderRadius: 8,
              backgroundColor: active ? C.surface : C.surfaceAlt,
              borderWidth: 1, borderColor: active ? C.border : "transparent",
              alignItems: "center",
            }}
          >
            <Text
              style={{
                color: active ? C.accent : C.muted,
                fontSize: 15, fontWeight: active ? "bold" : "normal", letterSpacing: 2,
              }}
            >
              {TAB_LABEL[item]}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/** 分区标题：中文名 + 数量。 */
export function SectionTitle(props: { title: string; count?: number }) {
  return (
    <View
      style={{
        flexDirection: "row", alignItems: "center", justifyContent: "space-between",
        marginBottom: 12,
      }}
    >
      <Text style={{ color: C.text, fontSize: 15, fontWeight: "bold", letterSpacing: 1 }}>
        {props.title}
      </Text>
      {props.count !== undefined ? (
        <Text style={{ color: C.faint, fontSize: 11 }}>{props.count} 项</Text>
      ) : null}
    </View>
  );
}

/** 有图标就显示图标，否则用名称首字占位。 */
function GameIcon(props: { icon?: string | null; name: string; selected: boolean }) {
  if (props.icon) {
    return (
      <Image
        src={props.icon}
        style={{ width: 46, height: 46, borderRadius: 9, backgroundColor: C.surfaceAlt }}
      />
    );
  }
  return (
    <View
      style={{
        width: 46, height: 46, borderRadius: 9,
        backgroundColor: props.selected ? C.accentSoft : C.surfaceAlt,
        alignItems: "center", justifyContent: "center",
      }}
    >
      <Text style={{ color: props.selected ? C.accent : C.muted, fontSize: 21, fontWeight: "bold" }}>
        {props.name.slice(0, 1)}
      </Text>
    </View>
  );
}

/** 运行状态小圆点。 */
function StatusDot(props: { running: boolean }) {
  return (
    <View
      style={{
        width: 9, height: 9, borderRadius: 5,
        backgroundColor: props.running ? C.running : C.border, marginLeft: 10,
      }}
    />
  );
}

/** 环形加载指示：原生 spin 动画，只占很小区域；颜色随场景传入。 */
export function Spinner(props: { size?: number; color?: string }) {
  return (
    <View
      style={{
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
        animationFrameRate: 30,
      }}
    />
  );
}

/** 空列表首次加载时的占位：别让“正在读取”看起来像“没有数据”。 */
export function LoadingBlock(props: { label: string }) {
  return (
    <View style={{ paddingVertical: 48, alignItems: "center", justifyContent: "center" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Spinner size={16} color={C.muted} />
        <Text style={{ color: C.muted, fontSize: 13 }}>{props.label}</Text>
      </View>
    </View>
  );
}

/** 可选中的列表行；ref 供选中项自动滚入可视区。 */
export function Row(props: {
  ref?: (node: ViewRef | null) => void;
  icon?: string | null;
  title: string;
  subtitle?: string;
  selected: boolean;
  running?: boolean;
  /** 行级忙碌：显示加载指示代替状态圆点（如启动中）。 */
  busy?: boolean;
  onPress: () => void;
}) {
  return (
    <View
      ref={props.ref}
      onPress={props.onPress}
      style={{
        flexDirection: "row", alignItems: "center",
        paddingVertical: 11, paddingHorizontal: 13, marginBottom: 8,
        borderRadius: 10, backgroundColor: props.selected ? C.cardActive : C.card,
        borderWidth: 1,
        borderColor: props.selected ? C.borderActive : C.border,
      }}
    >
      <GameIcon icon={props.icon} name={props.title} selected={props.selected} />
      <View style={{ flex: 1, marginLeft: 13 }}>
        <Text style={{ color: props.selected ? C.text : C.textSoft, fontSize: 17, fontWeight: "600" }}>
          {props.title}
        </Text>
        {props.subtitle ? (
          <Text style={{ color: C.faint, fontSize: 11, marginTop: 3 }}>{props.subtitle}</Text>
        ) : null}
      </View>
      {props.busy
        ? <View style={{ marginLeft: 10 }}><Spinner size={16} /></View>
        : props.running !== undefined ? <StatusDot running={props.running} /> : null}
    </View>
  );
}

/** 管理页的大按钮：危险操作用红色，普通操作用蓝色。 */
export function ActionRow(props: {
  ref?: (node: ViewRef | null) => void;
  selected: boolean;
  tone?: "danger" | "accent";
  title: string;
  detail: string;
  onPress: () => void;
}) {
  const danger = props.tone === "danger";
  return (
    <View
      ref={props.ref}
      onPress={props.onPress}
      style={{
        flexDirection: "row", alignItems: "center",
        paddingVertical: 18, paddingHorizontal: 18, marginBottom: 12,
        borderRadius: 11,
        backgroundColor: props.selected
          ? (danger ? C.dangerSoft : C.cardActive)
          : C.card,
        borderWidth: 1,
        borderColor: props.selected
          ? (danger ? C.danger : C.borderActive)
          : C.border,
      }}
    >
      <View style={{ width: 6, alignItems: "center" }}>
        {props.selected ? (
          <View
            style={{
              width: 4, height: 34, borderRadius: 2,
              backgroundColor: danger ? C.danger : C.accent,
            }}
          />
        ) : null}
      </View>
      <View style={{ flex: 1, marginLeft: 14 }}>
        <Text style={{ color: C.text, fontSize: 19, fontWeight: "bold" }}>
          {props.title}
        </Text>
        <Text style={{ color: C.faint, fontSize: 12, marginTop: 5 }}>
          {props.detail}
        </Text>
      </View>
    </View>
  );
}

/** 按键图例：随最近一次输入设备（手柄 / 键盘 / 鼠标）实时切换文案。 */
function keyHints(mode: InputMode): string {
  if (mode === "keyboard") {
    return "方向键 选择 · Enter 确认 · Delete 结束进程 · Esc 返回 · Tab 切页 · Y 筛选";
  }
  if (mode === "mouse") {
    return "点击 选择/执行 · 进程页点选后按 X 或 Delete 结束进程";
  }
  return "摇杆 滚动(推住加速) · 方向键 选择/切页 · A 确认 · X 结束进程 · B 返回 · LB/RB 切页 · Y 筛选";
}

/** 底部提示区的启动态载荷：由 QuickPanel 传入当前启动任务与进度节拍。 */
export interface FooterProps {
  message: string;
  tone?: MessageTone;
  busy: boolean;
  inputMode: InputMode;
  launch?: { name: string; startedAt: number; phase: LaunchPhase } | null;
  tick?: number;
}

/**
 * 底部固定高度区域：提示条与按键图例共用同一块高度，避免打开时上下跳动。
 * 启动中时提示条升级为进度条：行内旋转指示 + 已等待秒数/该阶段上限 + 细进度线；
 * Steam 游戏进入确认阶段后文案与上限切到「Steam 正在启动」与 90 秒窗口。
 * 所有派生文本都在响应式表达式里读取 props，避免顶层求值导致提示不刷新。
 */
export function Footer(props: FooterProps) {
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
      const seconds = Math.floor(elapsedMs() / 1000);
      const limit = Math.round(limitMs() / 1000);
      const prefix = active.phase === "steam" ? "Steam 正在启动" : "正在启动";
      return `${prefix}「${active.name}」… ${seconds} 秒 / ${limit} 秒`;
    }
    return props.message || (props.busy ? "处理中…" : "");
  };
  const tone = (): MessageTone => (props.launch ? "info" : (props.tone ?? "info"));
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
    const percent = Math.min(100, Math.max(0, (elapsedMs() / limitMs()) * 100));
    return `${percent.toFixed(1)}%` as `${number}%`;
  };
  return (
    <View style={{ height: 76, justifyContent: "flex-end" }}>
      <View
        style={{
          height: 30, borderRadius: 8, paddingHorizontal: 12, justifyContent: "center",
          backgroundColor: stripBackground(),
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          {props.launch || props.busy
            ? <View style={{ marginRight: 8 }}><Spinner size={12} color={textColor()} /></View>
            : null}
          <Text style={{ color: textColor(), fontSize: 12 }}>{text()}</Text>
        </View>
        {props.launch ? (
          <View style={{ height: 2, borderRadius: 1, backgroundColor: C.border, marginTop: 4 }}>
            <View style={{ height: 2, borderRadius: 1, backgroundColor: C.accent, width: progressWidth() }} />
          </View>
        ) : null}
      </View>
      <View style={{ height: 1, backgroundColor: C.border, marginTop: 8, marginBottom: 10 }} />
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Text style={{ color: C.faint, fontSize: 11 }}>{keyHints(props.inputMode)}</Text>
        <Text style={{ color: C.accentDim, fontSize: 11, fontWeight: "bold" }}>
          {props.inputMode === "keyboard" ? "ESC 关闭" : "XBOX 关闭"}
        </Text>
      </View>
    </View>
  );
}

/** 保留给管理窗口复用的按键图例。 */
export function KeyHints() {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
      <Text style={{ color: C.faint, fontSize: 11 }}>鼠标点击操作 · Esc 返回托盘</Text>
    </View>
  );
}
