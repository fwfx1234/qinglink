/** 完整管理窗口的基础视觉组件：卡片、按钮、徽标、状态行与开关行。 */
import { Image, Text, Scroll, View } from "nsh";
import { ADMIN_C as C } from "./types";

/** 输入框统一外观。 */
export const inputStyle: any = {
  height: 38, paddingHorizontal: 12, borderRadius: 9,
  backgroundColor: C.card, borderWidth: 1, borderColor: C.border,
  fontSize: 13, color: C.text,
};

type Tone = "accent" | "muted" | "success" | "danger" | "gold";

const TONE_COLOR: Record<Tone, { fg: string; bg: string }> = {
  accent: { fg: C.accent, bg: C.accentSoft },
  muted: { fg: C.muted, bg: C.surfaceAlt },
  success: { fg: C.running, bg: C.greenSoft },
  danger: { fg: C.danger, bg: C.dangerSoft },
  gold: { fg: C.gold, bg: C.goldSoft },
};

/** 小圆角标签。 */
export function Badge(props: { label: string; tone?: Tone }) {
  const tone = TONE_COLOR[props.tone ?? "muted"];
  return (
    <View style={{ paddingVertical: 3, paddingHorizontal: 9, borderRadius: 10, backgroundColor: tone.bg }}>
      <Text style={{ color: tone.fg, fontSize: 11, fontWeight: "bold" }}>{props.label}</Text>
    </View>
  );
}

/** 应用图标：有 data URL 就显示图片，否则显示名称首字。 */
export function AppGlyph(props: { icon?: string | null; name: string; size?: number; selected?: boolean }) {
  const size = props.size ?? 46;
  if (props.icon) {
    return (
      <Image
        src={props.icon}
        style={{
          width: size, height: size, borderRadius: Math.round(size / 5),
          backgroundColor: C.surfaceAlt,
        }}
      />
    );
  }
  return (
    <View
      style={{
        width: size, height: size, borderRadius: Math.round(size / 5),
        backgroundColor: props.selected ? C.accentSoft : C.surfaceAlt,
        alignItems: "center", justifyContent: "center",
      }}
    >
      <Text
        style={{
          color: props.selected ? C.accent : C.muted,
          fontSize: Math.round(size * 0.42), fontWeight: "bold",
        }}
      >
        {(props.name || "?").slice(0, 1).toUpperCase()}
      </Text>
    </View>
  );
}

/** 操作按钮：主操作蓝色、普通灰底、危险红色。 */
export function Button(props: {
  label: string;
  onPress: () => void;
  kind?: "primary" | "ghost" | "danger";
  disabled?: boolean;
}) {
  const kind = props.kind ?? "ghost";
  const colors = kind === "primary"
    ? { bg: C.accent, fg: "#ffffff", border: C.accent }
    : kind === "danger"
      ? { bg: C.dangerSoft, fg: C.danger, border: C.danger }
      : { bg: C.card, fg: C.textSoft, border: C.border };
  return (
    <View
      onPress={props.disabled ? undefined : props.onPress}
      style={{
        paddingVertical: 8, paddingHorizontal: 14, borderRadius: 9,
        backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.border,
        alignItems: "center", justifyContent: "center",
        opacity: props.disabled ? 0.5 : 1,
      }}
    >
      <Text style={{ color: colors.fg, fontSize: 13, fontWeight: "600" }}>{props.label}</Text>
    </View>
  );
}

/** 白色圆角内容卡片。 */
export function Card(props: { title?: string; subtitle?: string; children: any; style?: any }) {
  return (
    <View
      style={{
        backgroundColor: C.card, borderRadius: 14, borderWidth: 1, borderColor: C.border,
        padding: 18, marginBottom: 14, ...(props.style ?? {}),
      }}
    >
      {props.title ? (
        <View style={{ marginBottom: 12 }}>
          <Text style={{ color: C.text, fontSize: 16, fontWeight: "bold" }}>{props.title}</Text>
          {props.subtitle ? (
            <Text style={{ color: C.faint, fontSize: 12, marginTop: 4 }}>{props.subtitle}</Text>
          ) : null}
        </View>
      ) : null}
      {props.children}
    </View>
  );
}

/** 概览页的数字统计卡片。 */
export function StatCard(props: { label: string; value: string; hint?: string; tone?: "accent" | "success" | "gold" }) {
  const color = props.tone === "success" ? C.running : props.tone === "gold" ? C.gold : C.accent;
  return (
    <View
      style={{
        flex: 1, backgroundColor: C.card, borderRadius: 13, borderWidth: 1, borderColor: C.border,
        paddingVertical: 15, paddingHorizontal: 16, marginRight: 10,
      }}
    >
      <Text style={{ color: C.muted, fontSize: 12 }}>{props.label}</Text>
      <Text style={{ color, fontSize: 28, fontWeight: "bold", marginTop: 6 }}>{props.value}</Text>
      {props.hint ? <Text style={{ color: C.faint, fontSize: 11, marginTop: 3 }}>{props.hint}</Text> : null}
    </View>
  );
}

/** 左右对齐的状态行。 */
export function DataRow(props: { label: string; value: string; tone?: "normal" | "danger" | "success" }) {
  const color = props.tone === "danger" ? C.danger : props.tone === "success" ? C.running : C.text;
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 8, borderBottomWidth: 1, borderColor: C.surfaceAlt }}>
      <Text style={{ color: C.muted, fontSize: 13 }}>{props.label}</Text>
      <Text style={{ color, fontSize: 13, fontWeight: "600", maxWidth: 520 }}>{props.value}</Text>
    </View>
  );
}

/** 设置页的开关行：整行可点，右侧显示状态胶囊。 */
export function ToggleRow(props: { label: string; detail: string; enabled: boolean; onPress: () => void }) {
  return (
    <View
      onPress={props.onPress}
      style={{
        flexDirection: "row", alignItems: "center", paddingVertical: 13, paddingHorizontal: 14,
        borderRadius: 11, backgroundColor: props.enabled ? C.cardActive : C.surfaceAlt,
        borderWidth: 1, borderColor: props.enabled ? C.borderActive : C.border,
        marginBottom: 10,
      }}
    >
      <View style={{ width: 8, height: 34, borderRadius: 4, backgroundColor: props.enabled ? C.accent : C.border, marginRight: 13 }} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: C.text, fontSize: 15, fontWeight: "bold" }}>{props.label}</Text>
        <Text style={{ color: C.muted, fontSize: 12, marginTop: 3 }}>{props.detail}</Text>
      </View>
      <Badge label={props.enabled ? "已开启" : "已关闭"} tone={props.enabled ? "success" : "muted"} />
    </View>
  );
}

/** 页内空态提示。 */
export function EmptyBlock(props: { title: string; detail?: string }) {
  return (
    <View style={{ paddingVertical: 46, alignItems: "center", justifyContent: "center" }}>
      <Text style={{ color: C.textSoft, fontSize: 15, fontWeight: "bold" }}>{props.title}</Text>
      {props.detail ? <Text style={{ color: C.faint, fontSize: 12, marginTop: 6 }}>{props.detail}</Text> : null}
    </View>
  );
}

/** 页面内容滚动容器。 */
export function PageScroll(props: { children: any }) {
  return <Scroll style={{ flex: 1 }}>{props.children}</Scroll>;
}

/** 横向排列的按钮组。 */
export function RowActions(props: { children: any; style?: any }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, ...(props.style ?? {}) }}>
      {props.children}
    </View>
  );
}

/** 数据未到时的加载/失败态：失败时显示原因、“重新读取”与可选的服务修复入口，不让页面停在空白。 */
export function LoadState(props: {
  title: string;
  error?: string;
  onRetry?: () => void;
  onRepair?: () => void;
}) {
  const failed = Boolean(props.error);
  return (
    <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
      <EmptyBlock
        title={failed ? "读取失败" : props.title}
        detail={failed ? props.error : "首次加载需要片刻时间"}
      />
      {failed && props.onRetry ? (
        <RowActions style={{ justifyContent: "center" }}>
          <Button label="重新读取" kind="primary" onPress={props.onRetry} />
          {props.onRepair ? (
            <Button label="修复服务 / 重新授权" onPress={props.onRepair} />
          ) : null}
        </RowActions>
      ) : null}
    </View>
  );
}

/** 页面顶部的失败提示条：保留旧数据时也把失败原因摆到内容区，并可直接修复服务授权。 */
export function ErrorBanner(props: { text: string; onRetry?: () => void; onRepair?: () => void }) {
  if (!props.text) return null;
  return (
    <View
      style={{
        flexDirection: "row", alignItems: "center", paddingVertical: 10, paddingHorizontal: 14,
        marginBottom: 12, borderRadius: 10, backgroundColor: C.dangerSoft,
        borderWidth: 1, borderColor: C.danger,
      }}
    >
      <Text style={{ color: C.danger, fontSize: 13, fontWeight: "600", flex: 1 }}>{props.text}</Text>
      {props.onRepair ? (
        <Button label="修复服务 / 重新授权" onPress={props.onRepair} />
      ) : null}
      {props.onRetry ? (
        <Button label="重新读取" kind="primary" onPress={props.onRetry} />
      ) : null}
    </View>
  );
}
