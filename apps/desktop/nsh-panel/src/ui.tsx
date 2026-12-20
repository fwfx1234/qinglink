import { Image, Text, View } from "nsh";
import type { ViewRef } from "nsh";
import { C, TABS, TAB_LABEL, type Tab } from "./types";
import type { InputMode } from "./quick_state";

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

/** 可选中的列表行；ref 供选中项自动滚入可视区。 */
export function Row(props: {
  ref?: (node: ViewRef | null) => void;
  icon?: string | null;
  title: string;
  subtitle?: string;
  selected: boolean;
  running?: boolean;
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
      {props.running !== undefined ? <StatusDot running={props.running} /> : null}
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

/** 底部固定高度区域：提示条与按键图例共用同一块高度，避免打开时上下跳动。 */
export function Footer(props: { message: string; busy: boolean; inputMode: InputMode }) {
  const text = props.message || (props.busy ? "处理中…" : "");
  return (
    <View style={{ height: 76, justifyContent: "flex-end" }}>
      <View
        style={{
          height: 28, borderRadius: 8, paddingHorizontal: 12, justifyContent: "center",
          backgroundColor: text ? C.goldSoft : "transparent",
        }}
      >
        {text ? <Text style={{ color: C.gold, fontSize: 12 }}>{text}</Text> : null}
      </View>
      <View style={{ height: 1, backgroundColor: C.border, marginTop: 10, marginBottom: 12 }} />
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
