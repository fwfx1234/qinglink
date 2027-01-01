/** 完整 nsh 管理窗口：侧边导航 + 概览 / 应用 / 设备 / 日志 / 设置 / 诊断。 */
import { Scroll, Text, View } from "nsh";
import {
  action,
  adminLaunchLabel,
  busy,
  error,
  initAdmin,
  invoke,
  linkLabel,
  message,
  refresh,
  SECTION_LABEL,
  SECTION_SUBTITLE,
  SECTIONS,
  section,
  snapshot,
  stringify,
  switchSection,
  type AdminSection,
} from "./admin_state";
import { ADMIN_C as C } from "./types";
import { Badge, Button, Card, DataRow, EmptyBlock, ErrorBanner, LoadState, RowActions, StatCard, ToggleRow } from "./admin_ui";
import { appsPage } from "./admin_apps";
import { powerScheduleCard } from "./admin_power_schedule";
import { updatePage } from "./admin_update";
import { devicesPage, logsPage } from "./admin_panels";

const SECTION_GLYPH: Record<AdminSection, string> = {
  overview: "◈",
  apps: "▦",
  devices: "◉",
  logs: "≡",
  update: "⇧",
  settings: "⚙",
  diagnostics: "✦",
};

function navItem(props: { item: AdminSection; onPress: () => void }) {
  const active = section() === props.item;
  return (
    <View
      onPress={props.onPress}
      style={{
        flexDirection: "row", alignItems: "center",
        paddingVertical: 11, paddingHorizontal: 12, marginBottom: 7, borderRadius: 10,
        backgroundColor: active ? C.accentSoft : "transparent",
        borderWidth: 1, borderColor: active ? C.borderActive : "transparent",
      }}
    >
      <View style={{ width: 4, height: 22, borderRadius: 2, backgroundColor: active ? C.accent : "transparent", marginRight: 10 }} />
      <Text style={{ color: active ? C.accent : C.muted, fontSize: 15, width: 22 }}>{SECTION_GLYPH[props.item]}</Text>
      <Text style={{ color: active ? C.text : C.textSoft, fontSize: 14, fontWeight: active ? "bold" : "normal" }}>
        {SECTION_LABEL[props.item]}
      </Text>
    </View>
  );
}

function nav() {
  return (
    <View
      style={{
        width: 200, backgroundColor: C.surface, paddingTop: 24, paddingHorizontal: 14,
        borderRightWidth: 1, borderColor: C.border,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 6 }}>
        <View style={{ width: 9, height: 32, borderRadius: 4, backgroundColor: C.accent }} />
        <View>
          <Text style={{ color: C.text, fontSize: 22, fontWeight: "bold" }}>QingLink</Text>
          <Text style={{ color: C.faint, fontSize: 9, letterSpacing: 2, marginTop: 2 }}>CONTROL CENTER</Text>
        </View>
      </View>
      <View style={{ height: 1, backgroundColor: C.border, marginVertical: 18 }} />
      {SECTIONS.map((item) => (
        navItem({ item, onPress: () => switchSection(item) })
      ))}
      <View style={{ flex: 1 }} />
      <View style={{ height: 1, backgroundColor: C.border, marginBottom: 12 }} />
      {/* 服务读不到时也要能重装并重新授权，入口常驻侧边栏，不依赖任何服务数据。 */}
      <Button label="安装 / 修复服务" kind="primary" onPress={() => { void action("repair"); }} />
      <Text style={{ color: C.faint, fontSize: 10, marginTop: 6, marginBottom: 12, textAlign: "center" }}>
        读不到服务时点这里重装并重新授权
      </Text>
      <Button label="关闭管理窗口" onPress={() => { void invoke("close_panel"); }} />
      <Text style={{ color: C.faint, fontSize: 10, marginTop: 8, marginBottom: 16, textAlign: "center" }}>
        左键再次点击托盘可回到这里
      </Text>
    </View>
  );
}

function header() {
  const status = message();
  const launch = adminLaunchLabel();
  return (
    <View
      style={{
        flexDirection: "row", alignItems: "center", justifyContent: "space-between",
        marginBottom: 16,
      }}
    >
      <View style={{ flex: 1 }}>
        <Text style={{ color: C.text, fontSize: 24, fontWeight: "bold" }}>{SECTION_LABEL[section()]}</Text>
        <Text style={{ color: C.muted, fontSize: 12, marginTop: 4 }}>{SECTION_SUBTITLE[section()]}</Text>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {busy() ? <Badge label="处理中…" tone="gold" /> : null}
        {launch
          ? <Badge label={launch} tone="gold" />
          : status
            ? <Badge label={status} tone={status.startsWith("失败") ? "danger" : "accent"} />
            : null}
      </View>
    </View>
  );
}

function SectionLabel(props: { text: string }) {
  return <Text style={{ color: C.muted, fontSize: 12, marginBottom: 8 }}>{props.text}</Text>;
}

function overview() {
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

      <View style={{ flexDirection: "row", marginBottom: 14 }}>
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
      </Card>
    </Scroll>
  );
}

function settings() {
  const snap = snapshot();
  const settings = snap?.settings ?? {};
  const disabled = !snap;
  if (disabled) {
    return (
      <LoadState
        title="正在读取设置…"
        error={error()}
        onRetry={() => { void refresh(); }}
      />
    );
  }
  return (
    <Scroll style={{ flex: 1 }}>
      <ErrorBanner
        text={error()}
        onRetry={() => { void refresh(); }}
      />
      <Card title="桌面端行为" subtitle="点击整行即可切换开关，修改会立即生效并同步到托盘/手机端">
        <ToggleRow
          label="开机自启"
          detail="随 Windows 启动自动运行桌面端"
          enabled={Boolean(settings.autostart)}
          onPress={() => { void action("autostart", { enabled: !settings.autostart }); }}
        />
        <ToggleRow
          label="保持唤醒"
          detail="阻止系统休眠与息屏；由服务进程统一持有，托盘与手机端共用同一状态"
          enabled={Boolean(settings.keep_awake)}
          onPress={() => { void action("keep_awake", { enabled: !settings.keep_awake }); }}
        />
        <ToggleRow
          label="手柄窗口"
          detail="按 Xbox 键唤起手柄快捷面板；关闭后仍可用托盘打开管理窗口"
          enabled={settings.gamepad_panel !== false}
          onPress={() => { void action("gamepad_panel", { enabled: settings.gamepad_panel === false }); }}
        />
        <ToggleRow
          label="调试日志"
          detail="日志级别切到 debug，日志量会显著增加；偏好会持久化保存"
          enabled={Boolean(settings.debug_log)}
          onPress={() => { void action("debug_log", { enabled: !settings.debug_log }); }}
        />
      </Card>

      {powerScheduleCard()}

      <Card title="维护" subtitle="关闭 / 重启服务会触发管理员权限提示（UAC）">
        <RowActions>
          <Button label="关闭服务" kind="danger" onPress={() => { void action("stop_service"); }} />
          <Button label="重启服务" onPress={() => { void action("restart_service"); }} />
          <Button label="重新读取设置" onPress={() => { void refresh(); }} />
          <Button label="退出桌面端" kind="danger" onPress={() => { void action("exit_desktop"); }} />
        </RowActions>
        <SectionLabel text="退出桌面端只关闭托盘与管理界面，服务继续运行；服务仅在「关闭服务」中手动停止，关闭后手机远程与安全输入将不可用。" />
      </Card>
    </Scroll>
  );
}

function diagnostics() {
  const snap = snapshot();
  if (!snap) {
    return (
      <LoadState
        title="正在收集诊断信息…"
        error={error()}
        onRetry={() => { void refresh(); }}
      />
    );
  }
  const service = snap.service ?? {};
  const install = snap.install ?? {};
  const logsStats = snap.logs ?? {};
  return (
    <Scroll style={{ flex: 1 }}>
      <ErrorBanner
        text={error()}
        onRetry={() => { void refresh(); }}
      />
      <Card title="链路与服务">
        <DataRow label="桌面端进程" value="QingLink.exe" />
        <DataRow label="管理链路状态" value={linkLabel(service)} tone={service.connected ? "success" : "danger"} />
        <DataRow label="服务协议版本" value={stringify(service.service_version)} />
        <DataRow label="协议期望版本" value={stringify(service.expected_version)} />
        <DataRow label="服务端产品版本" value={service.service_app_version ?? "—"} />
        <DataRow label="最近错误" value={service.last_error ?? "无"} tone={service.last_error ? "danger" : "success"} />
        <RowActions style={{ marginTop: 12 }}>
          <Button label="重新读取" kind="primary" onPress={() => { void refresh(); }} />
          <Button label="重新连接" onPress={() => { void action("reconnect"); }} />
        </RowActions>
      </Card>

      <Card title="安全输入安装状态">
        <DataRow label="内嵌安装包" value={install.package_available ? "可用" : "缺失"} tone={install.package_available ? "success" : "danger"} />
        <DataRow label="服务已安装" value={install.service_installed ? "是" : "否"} tone={install.service_installed ? "success" : "danger"} />
        <DataRow label="服务运行中" value={install.service_running ? "是" : "否"} tone={install.service_running ? "success" : "danger"} />
        <DataRow label="二进制一致" value={install.service_binary_matches ? "是" : "否"} tone={install.service_binary_matches ? "success" : "danger"} />
        <DataRow label="健康检查就绪" value={install.network_ready ? "是" : "否"} tone={install.network_ready ? "success" : "danger"} />
        <DataRow label="结论" value={install.detail || "—"} tone={install.available ? "success" : "danger"} />
      </Card>

      <Card title="日志与数据">
        <DataRow label="内存日志条数" value={stringify(logsStats.buffer_len)} />
        <DataRow label="内存缓冲上限" value={stringify(logsStats.buffer_capacity)} />
        <DataRow label="日志总数" value={stringify(logsStats.total)} />
        <DataRow label="级别分布" value={JSON.stringify(logsStats.by_level ?? {})} />
        <DataRow label="日志文件数" value={stringify((logsStats.files ?? []).length)} />
      </Card>
    </Scroll>
  );
}

// 读 signal 的区块一律用普通函数调用（而非 JSX 组件标签），让 signal 读取落在
// AdminApp 的渲染作用域内——nsh 把 JSX 组件挂到独立响应式根，组件内的顶层 signal
// 更新后不会重渲染，这正是"卡在读取状态/菜单切换无反应/修复后界面不变"的根因。
function content() {
  const current: AdminSection = section();
  if (current === "apps") return appsPage();
  if (current === "devices") return devicesPage();
  if (current === "logs") return logsPage();
  if (current === "update") return updatePage();
  if (current === "settings") return settings();
  if (current === "diagnostics") return diagnostics();
  return overview();
}

export function AdminApp() {
  initAdmin();
  return (
    <View testID="admin-root" style={{ flex: 1, flexDirection: "row", backgroundColor: C.bg }}>
      {nav()}
      <View style={{ flex: 1, minHeight: 0, padding: 24 }}>
        {header()}
        <View style={{ flex: 1, minHeight: 0 }}>
          {content()}
        </View>
      </View>
    </View>
  );
}
