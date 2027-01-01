/** 管理窗口「设备与配对」与「日志」页。 */
import { List, Scroll, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  action,
  devices,
  error,
  listItems,
  logs,
  refresh,
  search,
  selectedDeviceId,
  snapshot,
} from "./admin_state";
import { ADMIN_C as C } from "./types";
import { Badge, Button, Card, DataRow, EmptyBlock, ErrorBanner, inputStyle, LoadState, RowActions } from "./admin_ui";

function DeviceRow(props: { device: any; selected: boolean; onPress: () => void }) {
  const device = props.device;
  return (
    <View
      onPress={props.onPress}
      style={{
        flexDirection: "row", alignItems: "center",
        paddingVertical: 11, paddingHorizontal: 13, marginBottom: 8, borderRadius: 10,
        backgroundColor: props.selected ? C.cardActive : C.surfaceAlt,
        borderWidth: 1,
        borderColor: props.selected ? C.borderActive : C.border,
      }}
    >
      <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: C.running, marginRight: 11 }} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: C.text, fontSize: 15, fontWeight: "600" }}>
          {device.device_name || "未命名设备"}
        </Text>
        <Text style={{ color: C.faint, fontSize: 11, marginTop: 3 }}>{device.id}</Text>
      </View>
      {props.selected ? <Badge label="已选中" tone="accent" /> : null}
    </View>
  );
}

export function devicesPage() {
  const page = devices();
  const failure = error();
  if (page === null) {
    return (
      <LoadState
        title="正在读取已配对设备…"
        error={failure}
        onRetry={() => { void refresh(); }}
      />
    );
  }
  const list = listItems(page);
  const pending = snapshot()?.remote?.pending_pairing;
  const selected = selectedDeviceId();
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <Scroll style={{ flex: 1 }}>
        <ErrorBanner
          text={failure}
          onRetry={() => { void refresh(); }}
          />
        <Card title="已配对设备" subtitle="撤销后该设备必须重新配对才能连接">
          {list.length === 0 ? (
            <EmptyBlock title="暂无已配对设备" detail="在手机端扫描配对码或输入配对码添加设备" />
          ) : (
            list.map((device: any) => (
              <DeviceRow
                device={device}
                selected={selected === device.id}
                onPress={() => selectedDeviceId.update(() => device.id)}
              />
            ))
          )}
          <RowActions style={{ marginTop: 6 }}>
            <Button label="刷新列表" onPress={() => { void refresh(); }} />
            <Button
              label="撤销选中设备"
              kind="danger"
              disabled={!selected}
              onPress={() => {
                if (!selected) return;
                void action("revoke_device", { id: selected });
                selectedDeviceId.update(() => "");
              }}
            />
          </RowActions>
        </Card>

        <Card title="待确认配对" subtitle="桌面端与手机端共用同一个配对码">
          {pending ? (
            <View>
              <DataRow label="设备名称" value={pending.device_name || "未知设备"} />
              <DataRow label="设备标识" value={pending.device_id || "—"} />
              <View style={{ paddingVertical: 16, alignItems: "center" }}>
                <Text style={{ color: C.muted, fontSize: 12 }}>配对码</Text>
                <Text style={{ color: C.accent, fontSize: 40, fontWeight: "bold", letterSpacing: 6, marginTop: 4 }}>
                  {pending.pin || "------"}
                </Text>
                <Text style={{ color: C.faint, fontSize: 11, marginTop: 5 }}>
                  在手机端输入此配对码完成配对
                </Text>
              </View>
              <RowActions style={{ justifyContent: "center" }}>
                <Button
                  label="取消当前配对"
                  kind="danger"
                  onPress={() => { void action("cancel_pairing", { id: pending.request_id }); }}
                />
                <Button label="刷新状态" onPress={() => { void refresh(); }} />
              </RowActions>
            </View>
          ) : (
            <EmptyBlock title="当前没有等待确认的配对请求" detail="手机端发起配对后，这里会显示配对码" />
          )}
        </Card>
      </Scroll>
    </View>
  );
}

function levelColor(level: unknown): { fg: string; bg: string } {
  const text = String(level ?? "info").toLowerCase();
  if (text.includes("error")) return { fg: C.danger, bg: C.dangerSoft };
  if (text.includes("warn")) return { fg: C.gold, bg: C.goldSoft };
  if (text.includes("debug") || text.includes("trace")) return { fg: C.muted, bg: C.surfaceAlt };
  return { fg: C.accent, bg: C.accentSoft };
}

function formatTime(entry: any): string {
  const ms = entry?.timestamp_ms ?? (entry?.timestamp ? entry.timestamp * 1000 : Date.now());
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function LogRow(props: { entry: any }) {
  const entry = props.entry;
  const tone = levelColor(entry.level);
  const level = String(entry.level ?? "info").toUpperCase();
  return (
    <View
      style={{
        flexDirection: "row", alignItems: "flex-start",
        paddingVertical: 10, paddingHorizontal: 12, marginBottom: 7, borderRadius: 9,
        backgroundColor: C.card, borderWidth: 1, borderColor: C.border,
      }}
    >
      <View style={{ width: 54, paddingVertical: 3, borderRadius: 8, backgroundColor: tone.bg, alignItems: "center", marginRight: 10 }}>
        <Text style={{ color: tone.fg, fontSize: 10, fontWeight: "bold" }}>{level}</Text>
      </View>
      <View style={{ flex: 1 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
          <Text style={{ color: C.muted, fontSize: 11 }}>{entry.target || "qinglink"}</Text>
          <Text style={{ color: C.faint, fontSize: 11 }}>{formatTime(entry)}</Text>
        </View>
        <Text style={{ color: C.textSoft, fontSize: 12, marginTop: 3 }}>{entry.message || ""}</Text>
      </View>
    </View>
  );
}

export function logsPage() {
  const page = logs();
  const failure = error();
  if (page === null) {
    return (
      <LoadState title="正在读取日志…" error={failure} onRetry={() => { void refresh(); }} />
    );
  }
  const list = listItems(page);
  const total = typeof page?.total === "number" ? page.total : list.length;
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <View style={{ flexDirection: "row", gap: 9, marginBottom: 10 }}>
        <Input
          value={search()}
          placeholder="按关键字搜索日志内容"
          onChange={(event: { value: string }) => search.update(() => event.value)}
          style={{ ...inputStyle, flex: 1 }}
        />
        <Button label="查询" kind="primary" onPress={() => { void refresh(); }} />
        <Button label="清空内存日志" kind="danger" onPress={() => { void action("clear_logs"); }} />
      </View>
      <ErrorBanner text={failure} onRetry={() => { void refresh(); }} />
      <Text style={{ color: C.muted, fontSize: 12, marginBottom: 9 }}>
        共 {total} 条匹配记录 · 已显示最近 {list.length} 条 · 磁盘日志文件保留
      </Text>
      {/* 日志最多 150 条且每行都带样式与多段文本：用虚拟化 List 只挂载视口附近
          的行，滚动与刷新不再整表重建（与快捷面板进程页同一做法）。 */}
      <List
        style={{ flex: 1 }}
        each={list}
        estimatedItemSize={80}
        keyExtractor={(entry: any, index: number) => `${index}:${entry?.timestamp_ms ?? 0}`}
        empty={(
          <Card>
            <EmptyBlock title="没有匹配的日志" detail="调整关键字后重新查询，或等待产生新日志" />
          </Card>
        )}
        children={(item: () => any) => <LogRow entry={item()} />}
      />
    </View>
  );
}
