/** 管理窗口「设置」页的定时休眠 / 定时唤醒卡片；状态与提交在 admin_state.ts。 */
import { Input } from "nsh/base";
import { Text, View } from "nsh";
import {
  busy,
  error,
  patchPowerScheduleDraft,
  powerScheduleDraft,
  refresh,
  savePowerSchedule,
  snapshot,
} from "./admin_state";
import { ADMIN_C as C } from "./types";
import { Button, Card, DataRow, ErrorBanner, RowActions, ToggleRow, inputStyle } from "./admin_ui";

function formatUnix(seconds: any): string {
  if (typeof seconds !== "number" || seconds <= 0) return "未设置";
  const date = new Date(seconds * 1000);
  return date.toLocaleString("zh-CN", {
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  });
}

function modeButton(label: string, active: boolean, onPress: () => void) {
  return (
    <Button
      label={label}
      kind={active ? "primary" : "ghost"}
      onPress={onPress}
    />
  );
}

/** 普通函数而非 JSX 组件标签：signal 读取需落在 AdminApp 的渲染作用域内。 */
export function powerScheduleCard() {
  const draft = powerScheduleDraft();
  const status = (snapshot() as any)?.remote?.power_schedule;
  const submitting = busy();
  const disabled = !snapshot();

  return (
    <View>
      <ErrorBanner text={error()} onRetry={() => { void refresh(); }} />
      <Card
        title="定时休眠"
        subtitle="倒计时只执行一次；每日模式按本地时间重复。由服务进程调度，桌面端退出后仍生效"
      >
        <ToggleRow
          label="启用定时休眠"
          detail="到点后自动让系统进入睡眠；若开启定时唤醒，请在服务支持时搭配普通睡眠使用"
          enabled={draft.sleepEnabled}
          onPress={() => { patchPowerScheduleDraft({ sleepEnabled: !draft.sleepEnabled }); }}
        />
        {draft.sleepEnabled ? (
          <View>
            <Text style={{ color: C.muted, fontSize: 12, marginBottom: 8 }}>触发方式</Text>
            <RowActions style={{ marginBottom: 12 }}>
              {modeButton("倒计时（一次性）", draft.sleepMode === "countdown", () => {
                patchPowerScheduleDraft({ sleepMode: "countdown" });
              })}
              {modeButton("每天固定时刻", draft.sleepMode === "daily", () => {
                patchPowerScheduleDraft({ sleepMode: "daily" });
              })}
            </RowActions>
            {draft.sleepMode === "countdown" ? (
              <View>
                <Text style={{ color: C.muted, fontSize: 12, marginBottom: 8 }}>
                  多少分钟后休眠（1 ~ 1440）
                </Text>
                <RowActions style={{ marginBottom: 9 }}>
                  {[15, 30, 60, 120].map((minutes) => (
                    <Button
                      label={`${minutes} 分钟`}
                      kind={draft.sleepMinutes === String(minutes) ? "primary" : "ghost"}
                      onPress={() => { patchPowerScheduleDraft({ sleepMinutes: String(minutes) }); }}
                    />
                  ))}
                </RowActions>
                <Input
                  value={draft.sleepMinutes}
                  placeholder="自定义分钟数"
                  onChange={(event: { value: string }) => {
                    patchPowerScheduleDraft({ sleepMinutes: event.value });
                  }}
                  style={{ ...inputStyle, width: 180 }}
                />
              </View>
            ) : (
              <View>
                <Text style={{ color: C.muted, fontSize: 12, marginBottom: 8 }}>
                  每日休眠时刻（本地时间 HH:MM）
                </Text>
                <Input
                  value={draft.sleepAt}
                  placeholder="23:30"
                  onChange={(event: { value: string }) => {
                    patchPowerScheduleDraft({ sleepAt: event.value });
                  }}
                  style={{ ...inputStyle, width: 180 }}
                />
              </View>
            )}
            <View style={{ marginTop: 12 }}>
              <ToggleRow
                label="休眠（写入磁盘）"
                detail="比普通睡眠更省电，但定时唤醒通常无法从休眠恢复；与定时唤醒互斥"
                enabled={draft.sleepHibernate}
                onPress={() => {
                  patchPowerScheduleDraft({ sleepHibernate: !draft.sleepHibernate });
                }}
              />
            </View>
          </View>
        ) : null}
      </Card>

      <Card title="定时唤醒" subtitle="每日固定时刻由 Windows 唤醒定时器触发，需主板与电源计划允许 RTC 唤醒">
        <ToggleRow
          label="启用定时唤醒"
          detail="到点自动从普通睡眠恢复；休眠（S4）与部分硬件不支持该能力"
          enabled={draft.wakeEnabled}
          onPress={() => { patchPowerScheduleDraft({ wakeEnabled: !draft.wakeEnabled }); }}
        />
        {draft.wakeEnabled ? (
          <View>
            <Text style={{ color: C.muted, fontSize: 12, marginBottom: 8 }}>
              每日唤醒时刻（本地时间 HH:MM）
            </Text>
            <Input
              value={draft.wakeAt}
              placeholder="07:00"
              onChange={(event: { value: string }) => {
                patchPowerScheduleDraft({ wakeAt: event.value });
              }}
              style={{ ...inputStyle, width: 180 }}
            />
          </View>
        ) : null}
      </Card>

      <Card title="当前生效计划" subtitle="与手机端控制中心共享同一份配置">
        <DataRow
          label="定时休眠"
          value={status?.schedule?.sleep?.enabled ? (
            status.schedule.sleep.mode === "countdown"
              ? `倒计时 ${status.schedule.sleep.countdown_minutes} 分钟`
              : `每天 ${status.schedule.sleep.daily_at ?? "—"}`
          ) : "未启用"}
        />
        <DataRow
          label="定时唤醒"
          value={status?.schedule?.wake?.enabled
            ? `每天 ${status.schedule.wake.daily_at ?? "—"}`
            : "未启用"}
        />
        <DataRow label="下次休眠" value={formatUnix(status?.next_sleep_at)} />
        <DataRow label="下次唤醒" value={formatUnix(status?.next_wake_at)} />
        <RowActions style={{ marginTop: 12 }}>
          <Button
            label={submitting ? "保存中…" : "保存定时计划"}
            kind="primary"
            disabled={disabled || submitting}
            onPress={() => { void savePowerSchedule(); }}
          />
          <Button
            label="清除全部定时"
            kind="danger"
            disabled={disabled || submitting}
            onPress={() => {
              patchPowerScheduleDraft({ sleepEnabled: false, wakeEnabled: false });
              void savePowerSchedule();
            }}
          />
          <Button label="重新读取" onPress={() => { void refresh(); }} />
        </RowActions>
        <Text style={{ color: C.faint, fontSize: 11, marginTop: 12 }}>
          提示：若定时唤醒保存失败，通常是主板 BIOS 或 Windows 电源设置未允许此程序唤醒计算机，
          可在「设备管理器 → 网卡属性 → 电源管理」及 BIOS 中开启 RTC 唤醒后重试。
        </Text>
      </Card>
    </View>
  );
}
