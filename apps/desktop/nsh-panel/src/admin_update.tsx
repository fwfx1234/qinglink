/** 管理窗口「程序更新」页：检查、下载、安装的状态呈现与动作入口。 */
import { Scroll, Text, View } from "nsh";
import {
  error,
  loadUpdate,
  refresh,
  update,
  updateAction,
} from "./admin_state";
import { elapsedLabel, formatBytes } from "./admin_format";
import { ADMIN_C as C } from "./types";
import { Badge, Button, Card, ErrorBanner, RowActions } from "./admin_ui";

type Tone = "success" | "danger" | "gold" | "accent" | "muted";

/** 更新阶段的中文标签、色调与说明。 */
function updatePhase(phase: string): { label: string; tone: Tone; title: string; detail: string } {
  switch (phase) {
    case "checking":
      return {
        label: "正在检查", tone: "gold",
        title: "正在检查更新…",
        detail: "同时查询 GitHub（内置加速节点优先，失败回退直连）与 Gitee 发布列表",
      };
    case "up_to_date":
      return {
        label: "已是最新", tone: "success",
        title: "当前已是最新版本",
        detail: "GitHub 与 Gitee 均没有比当前版本更高的桌面端发布",
      };
    case "available":
      return {
        label: "发现新版本", tone: "accent",
        title: "发现新版本",
        detail: "新版本会自动在后台下载；也可点击「下载更新」重新开始",
      };
    case "downloading":
      return {
        label: "正在下载", tone: "gold",
        title: "正在后台下载更新…",
        detail: "依次尝试内置加速节点并回退直连，下载完成后核对 SHA256 清单",
      };
    case "ready":
      return {
        label: "已就绪，可安装", tone: "success",
        title: "更新已下载并校验完成",
        detail: "点击「立即安装」会退出桌面端、替换程序并重新登记服务",
      };
    case "installing":
      return {
        label: "正在安装", tone: "gold",
        title: "正在启动安装程序…",
        detail: "桌面端即将退出，稍后会自动以新版本重新打开",
      };
    case "error":
      return {
        label: "出错", tone: "danger",
        title: "更新过程出错",
        detail: "请查看下方原因与日志，修复网络后重新检查更新",
      };
    default:
      return {
        label: "未检查", tone: "muted",
        title: "尚未检查更新",
        detail: "点击「检查更新」查询 GitHub 与 Gitee 的最新桌面端版本",
      };
  }
}

/** 版本号展示块：当前版本与目标版本并排对比。 */
function VersionBlock(props: { label: string; value: string; highlight?: boolean }) {
  return (
    <View
      style={{
        flex: 1, backgroundColor: C.surfaceAlt, borderRadius: 12,
        paddingVertical: 12, paddingHorizontal: 14,
      }}
    >
      <Text style={{ color: C.muted, fontSize: 11 }}>{props.label}</Text>
      <Text style={{ color: props.highlight ? C.accent : C.text, fontSize: 20, fontWeight: "bold", marginTop: 4 }}>
        {props.value}
      </Text>
    </View>
  );
}

/** 下载字节与进度条。 */
function ProgressBlock(props: { percent: number; downloaded: number; total: number }) {
  const percent = Math.max(0, Math.min(100, props.percent));
  return (
    <View style={{ marginTop: 14 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Text style={{ color: C.muted, fontSize: 12 }}>下载进度</Text>
        <Text style={{ color: C.accent, fontSize: 13, fontWeight: "bold" }}>{percent}%</Text>
      </View>
      <View style={{ height: 10, borderRadius: 5, backgroundColor: C.surfaceAlt, marginTop: 7, overflow: "hidden" }}>
        <View style={{ height: 10, borderRadius: 5, backgroundColor: C.accent, width: `${percent}%` }} />
      </View>
      <Text style={{ color: C.faint, fontSize: 11, marginTop: 6 }}>
        {formatBytes(props.downloaded)} / {props.total > 0 ? formatBytes(props.total) : "未知大小"}
      </Text>
    </View>
  );
}

export function updatePage() {
  const state = update();
  const phaseKey = String(state?.phase ?? "idle");
  const phase = updatePhase(phaseKey);
  const busy = Boolean(state?.busy);
  const canInstall = !busy && phaseKey === "ready";
  const canDownload = !busy && phaseKey === "available";
  const canCheck = !busy;
  const channel = state?.channel ? String(state.channel) : "—";
  const lastCheck = elapsedLabel(state?.last_check_secs);
  return (
    <Scroll style={{ flex: 1 }}>
      <ErrorBanner text={error()} onRetry={() => { void refresh(); }} />
      <Card
        title="程序更新"
        subtitle="检查 GitHub / Gitee 发布，走内置加速节点后台下载并校验，下载完成后手动安装"
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 9, marginBottom: 14 }}>
          <Badge label={phase.label} tone={phase.tone} />
          {busy ? <Badge label="处理中…" tone="gold" /> : null}
          <Text style={{ color: C.faint, fontSize: 11 }}>
            渠道 {channel} · 上次检查 {lastCheck}
          </Text>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <VersionBlock label="当前版本" value={state?.current_version ?? "—"} />
          <Text style={{ color: C.faint, fontSize: 20, fontWeight: "bold" }}>→</Text>
          <VersionBlock
            label="最新版本"
            value={state?.latest_version ?? "—"}
            highlight={Boolean(state?.latest_version)}
          />
        </View>

        <View style={{ marginTop: 14 }}>
          <Text style={{ color: C.text, fontSize: 15, fontWeight: "bold" }}>{phase.title}</Text>
          <Text style={{ color: C.muted, fontSize: 12, marginTop: 4 }}>{phase.detail}</Text>
        </View>

        {phaseKey === "downloading" ? (
          <ProgressBlock
            percent={Number(state?.progress ?? 0)}
            downloaded={Number(state?.downloaded_bytes ?? 0)}
            total={Number(state?.total_bytes ?? 0)}
          />
        ) : null}

        {state?.error ? (
          <View
            style={{
              marginTop: 14, paddingVertical: 10, paddingHorizontal: 12,
              borderRadius: 10, backgroundColor: C.dangerSoft, borderWidth: 1, borderColor: C.danger,
            }}
          >
            <Text style={{ color: C.danger, fontSize: 12, fontWeight: "600" }}>最近错误</Text>
            <Text style={{ color: C.danger, fontSize: 12, marginTop: 4 }}>{state.error}</Text>
          </View>
        ) : null}

        <RowActions style={{ marginTop: 16 }}>
          <Button
            label={canInstall ? "立即安装" : "检查更新"}
            kind={canInstall ? "danger" : "primary"}
            disabled={canInstall ? false : !canCheck}
            onPress={() => { void updateAction(canInstall ? "install" : "check"); }}
          />
          <Button
            label={state?.phase === "downloading" ? "下载中…" : "下载更新"}
            disabled={!canDownload}
            onPress={() => { void updateAction("download"); }}
          />
          <Button label="刷新状态" onPress={() => { void loadUpdate(false); }} />
        </RowActions>

        {state?.notes ? (
          <View style={{ marginTop: 16 }}>
            <Text style={{ color: C.muted, fontSize: 12, marginBottom: 6 }}>更新说明</Text>
            <Scroll style={{ maxHeight: 180, backgroundColor: C.surfaceAlt, borderRadius: 10, padding: 12 }}>
              <Text style={{ color: C.textSoft, fontSize: 12 }}>{String(state.notes)}</Text>
            </Scroll>
          </View>
        ) : null}

        <Text style={{ color: C.faint, fontSize: 11, marginTop: 14 }}>
          检查到新版本后会自动在后台下载并校验；下载完成后由你手动点「立即安装」。安装会退出桌面端、替换程序并自动重新登记服务。
        </Text>
      </Card>
    </Scroll>
  );
}
