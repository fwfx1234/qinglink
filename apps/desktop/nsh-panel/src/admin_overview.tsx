/** 管理窗口「概览」页：服务状态、目录统计、待配对与安装概览。 */
import { Scroll, Text, View } from "nsh";
import { action, error, refresh, snapshot } from "./admin_state";
import { linkLabel, stringify } from "./admin_format";
import { ADMIN_C as C } from "./types";
import {
  Button,
  Card,
  DataRow,
  ErrorBanner,
  LoadState,
  RowActions,
  StatCard,
} from "./admin_ui";

function SectionLabel(props: { text: string }) {
  return <Text style={{ color: C.muted, fontSize: 12, marginBottom: 8 }}>{props.text}</Text>;
}

/** 普通函数而非 JSX 组件标签：signal 读取需落在 AdminApp 的渲染作用域内。 */
export function overviewPage() {
  const snap = snapshot();
  const failure = error();
  if (!snap) {
    return (
      <LoadState
        title="正在读取服务状态…"
        error={failure}
        onRetry={() => { void refresh(); }}
      />
    );
  }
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

  return (
    <Scroll style={{ flex: 1 }}>
      <ErrorBanner text={failure} onRetry={() => { void refresh(); }} />
      {/* 服务未授权/离线时 snapshot 会降级返回，error() 为空，顶部需据 remote_error 单独提示。
          修复入口统一收敛到左侧常驻的「安装 / 修复服务」，这里只做文字指引。 */}
      {remoteError && !failure ? (
        <ErrorBanner
          text={`服务管理通道不可用：${remoteError}。请点左侧「安装 / 修复服务」完成重装与重新授权。`}
          onRetry={() => { void refresh(); }}
        />
      ) : null}
      <Card
        style={{
          backgroundColor: healthy ? C.card : C.surface,
          borderColor: healthy ? C.border : C.danger,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <View
            style={{
              width: 12, height: 12, borderRadius: 6, marginRight: 12,
              backgroundColor: healthy ? C.running : paused ? C.gold : C.danger,
            }}
          />
          <View style={{ flex: 1 }}>
            <Text style={{ color: C.text, fontSize: 18, fontWeight: "bold" }}>
              {healthy ? "服务运行正常" : paused ? "服务已暂停" : remoteError ? "服务管理接口未授权或不可用" : "服务暂不可用"}
            </Text>
            <Text style={{ color: C.muted, fontSize: 12, marginTop: 4 }}>
              {linkLabel(service)}
              {service.last_error ? ` · ${service.last_error}` : ""}
            </Text>
            {remoteError && !paused ? (
              <Text style={{ color: C.danger, fontSize: 12, marginTop: 4 }}>{remoteError}</Text>
            ) : null}
          </View>
          <RowActions>
            <Button
              label={paused ? "恢复服务" : "暂停服务"}
              onPress={() => { void action(paused ? "resume" : "pause"); }}
            />
            <Button label="重新连接" onPress={() => { void action("reconnect"); }} />
            <Button label="刷新" kind="primary" onPress={() => { void refresh(); }} />
          </RowActions>
        </View>
      </Card>

      <View style={{ flexDirection: "row", gap: 12, marginBottom: 14 }}>
        <StatCard label="游戏" value={String(catalog?.game?.total ?? "—")} hint={`常用 ${catalog?.game?.favorite ?? 0} · 隐藏 ${catalog?.game?.hidden ?? 0}`} />
        <StatCard label="应用" value={String(catalog?.app?.total ?? "—")} tone="gold" hint={`常用 ${catalog?.app?.favorite ?? 0} · 隐藏 ${catalog?.app?.hidden ?? 0}`} />
        <StatCard label="已配对设备" value={String(remote.device_count ?? "—")} tone="success" hint="已授权可连接的手机" />
        <StatCard label="内存日志" value={String(logsStats.buffer_len ?? "—")} hint={`共 ${logsStats.total ?? 0} 条`} />
      </View>

      {pending ? (
        <Card title="待确认的配对请求">
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <View>
              <Text style={{ color: C.text, fontSize: 14, fontWeight: "600" }}>
                {pending.device_name || "未知设备"}
              </Text>
              <Text style={{ color: C.faint, fontSize: 11, marginTop: 3 }}>{pending.device_id}</Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
              <Text style={{ color: C.accent, fontSize: 30, fontWeight: "bold", letterSpacing: 5 }}>
                {pending.pin || "------"}
              </Text>
              <Button
                label="取消配对"
                kind="danger"
                onPress={() => { void action("cancel_pairing", { id: pending.request_id }); }}
              />
            </View>
          </View>
        </Card>
      ) : null}

      <Card title="服务与链路">
        <DataRow label="管理链路" value={linkLabel(service)} tone={connected ? "success" : "danger"} />
        <DataRow label="网络就绪" value={networkReady ? "已就绪" : "未就绪"} tone={networkReady ? "success" : "danger"} />
        <DataRow label="服务地址" value={remote.address ?? service.address ?? "—"} />
        <DataRow label="服务端版本" value={remote.app_version ?? service.service_app_version ?? "—"} />
        <DataRow
          label="协议版本"
          value={service.version_mismatch
            ? `兼容模式（服务 ${service.service_version ?? "旧"} / 桌面端 ${service.expected_version ?? "—"}）`
            : stringify(service.service_version)}
          tone={service.version_mismatch ? "danger" : "normal"}
        />
      </Card>

      <Card title="桌面端与安装">
        <DataRow label="安全输入服务" value={install.available ? "可用" : (install.detail || "未就绪")} tone={install.available ? "success" : "danger"} />
        <DataRow label="服务二进制" value={install.service_binary_matches ? "与内嵌版本一致" : "需要修复更新"} tone={install.service_binary_matches ? "success" : "danger"} />
        <DataRow label="安装详情" value={install.detail || "—"} />
        <RowActions style={{ marginTop: 12 }}>
          <Button label="重启服务" onPress={() => { void action("restart_service"); }} />
        </RowActions>
        <SectionLabel text="更新服务二进制或重新授权可点左侧「安装 / 修复服务」。" />
      </Card>
    </Scroll>
  );
}
