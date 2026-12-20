/** 管理窗口「程序更新」页：检查、下载、安装的状态呈现与动作入口。 */
import { Scroll, Text, View } from "nsh";
import {
  error,
  loadUpdate,
  refresh,
  update,
  updateAction,
} from "./admin_state";
import { ADMIN_C as C } from "./types";
import { Badge, Button, Card, DataRow, ErrorBanner, RowActions } from "./admin_ui";

type Tone = "success" | "danger" | "gold" | "accent" | "muted";

function SectionLabel(props: { text: string }) {
  return <Text style={{ color: C.muted, fontSize: 12, marginBottom: 8 }}>{props.text}</Text>;
}

/** 更新阶段的中文标签与色调。 */
function updatePhase(phase: string): { label: string; tone: Tone } {
  switch (phase) {
    case "up_to_date": return { label: "已是最新", tone: "success" };
    case "available": return { label: "发现新版本", tone: "accent" };
    case "checking": return { label: "正在检查", tone: "gold" };
    case "downloading": return { label: "正在下载", tone: "gold" };
    case "ready": return { label: "已就绪，可安装", tone: "success" };
    case "installing": return { label: "正在安装", tone: "gold" };
    case "error": return { label: "出错", tone: "danger" };
    default: return { label: "未检查", tone: "muted" };
  }
}

/** 人类可读的字节数。 */
function bytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "—";
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

export function updatePage() {
  const state = update();
  const phase = updatePhase(state?.phase ?? "idle");
  const busy = Boolean(state?.busy);
  const canCheck = !busy;
  const canDownload = !busy && state?.phase === "available";
  const canInstall = !busy && state?.phase === "ready";
  return (
    <Scroll style={{ flex: 1 }}>
      <ErrorBanner text={error()} onRetry={() => { void refresh(); }} />
      <Card title="程序更新" subtitle="从 GitHub Releases 检查新版本，后台下载并手动安装">
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 12 }}>
          <Badge label={phase.label} tone={phase.tone} />
          {busy ? <Badge label="处理中…" tone="gold" /> : null}
        </View>
        <DataRow label="当前版本" value={state?.current_version ?? "—"} />
        <DataRow label="最新版本" value={state?.latest_version ?? "—"} />
        <DataRow label="更新说明" value={state?.notes || "—"} />
        {state?.phase === "downloading" ? (
          <View style={{ marginTop: 12 }}>
            <DataRow label="下载进度" value={`${state?.progress ?? 0}% · ${bytes(state?.downloaded_bytes ?? 0)} / ${bytes(state?.total_bytes ?? 0)}`} />
            <View style={{ height: 8, borderRadius: 4, backgroundColor: C.surfaceAlt, marginTop: 8, overflow: "hidden" }}>
              <View style={{ height: 8, borderRadius: 4, backgroundColor: C.accent, width: `${state?.progress ?? 0}%` }} />
            </View>
          </View>
        ) : null}
        {state?.error ? <DataRow label="最近错误" value={state.error} tone="danger" /> : null}
        <RowActions style={{ marginTop: 14 }}>
          <Button label="检查更新" kind="primary" disabled={!canCheck} onPress={() => { void updateAction("check"); }} />
          <Button label="下载更新" disabled={!canDownload} onPress={() => { void updateAction("download"); }} />
          <Button label="立即安装" kind="danger" disabled={!canInstall} onPress={() => { void updateAction("install"); }} />
          <Button label="刷新状态" onPress={() => { void loadUpdate(); }} />
        </RowActions>
        <SectionLabel text="检查到新版本后自动在后台下载并校验；下载完成后由你手动点「立即安装」。安装会退出桌面端、替换程序并自动重新登记服务。" />
      </Card>
    </Scroll>
  );
}
