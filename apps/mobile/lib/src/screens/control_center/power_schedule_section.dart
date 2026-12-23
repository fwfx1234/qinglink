import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../models/power_schedule.dart';
import '../../providers/system_controller.dart';
import '../../theme/app_theme.dart';
import '../../utils/snackbar_extension.dart';
import '../../widgets/app_ui.dart';

/// 控制中心的「定时休眠与定时唤醒」分组。
///
/// 计划由 PC 服务进程统一持有并调度，桌面端管理窗口「设置」页与这里共用同一份；
/// 每次改动立即提交服务端，避免本地草稿与真实计划不一致。
class PowerScheduleSection extends ConsumerStatefulWidget {
  const PowerScheduleSection({super.key});

  @override
  ConsumerState<PowerScheduleSection> createState() => _PowerScheduleSectionState();
}

class _PowerScheduleSectionState extends ConsumerState<PowerScheduleSection> {
  bool _busy = false;
  static const _countdownChoices = [15, 30, 60, 120];

  Future<void> _submit(PowerSchedule schedule, {String? successText}) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await ref.read(systemControllerProvider.notifier).setPowerSchedule(schedule);
      if (mounted && successText != null) {
        context.showSuccessSnackBar(successText);
      }
    } catch (error) {
      if (mounted) context.showErrorSnackBar('设置定时计划失败: $error');
      await ref.read(systemControllerProvider.notifier).refreshPowerSchedule();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _pickTime(String current, ValueChanged<String> onPicked) async {
    final parts = current.split(':');
    final initial = TimeOfDay(
      hour: parts.isNotEmpty ? (int.tryParse(parts[0]) ?? 23) : 23,
      minute: parts.length > 1 ? (int.tryParse(parts[1]) ?? 30) : 30,
    );
    final picked = await showTimePicker(context: context, initialTime: initial);
    if (picked == null || !mounted) return;
    final value = '${picked.hour.toString().padLeft(2, '0')}:'
        '${picked.minute.toString().padLeft(2, '0')}';
    onPicked(value);
  }

  String _formatUnix(int? seconds) {
    if (seconds == null || seconds <= 0) return '未设置';
    final date = DateTime.fromMillisecondsSinceEpoch(seconds * 1000, isUtc: true).toLocal();
    return '${date.month}月${date.day}日 ${date.hour.toString().padLeft(2, '0')}:'
        '${date.minute.toString().padLeft(2, '0')}';
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final status = ref.watch(systemControllerProvider).powerSchedule;
    final sleep = status?.schedule.sleep ?? const SleepSchedule();
    final wake = status?.schedule.wake ?? const WakeSchedule();
    final ready = status != null;
    final summary = !ready
        ? '正在读取 PC 状态…'
        : !sleep.enabled && !wake.enabled
            ? '未启用'
            : [
                if (sleep.enabled) '休眠',
                if (wake.enabled) '唤醒',
              ].join(' + ');

    PowerSchedule updated({
      SleepSchedule? sleepValue,
      WakeSchedule? wakeValue,
    }) =>
        PowerSchedule(
          sleep: sleepValue ?? sleep,
          wake: wakeValue ?? wake,
        );

    return SettingsGroup(
      title: '定时休眠与唤醒',
      trailing: Text(
        summary,
        style: AppText.meta.copyWith(color: AppColors.primary),
      ),
      children: [
        AppListRow(
          icon: Icons.bedtime_outlined,
          iconTone: AppColors.primary,
          tile: true,
          title: '定时休眠',
          subtitle: !sleep.enabled
              ? '未启用'
              : sleep.mode == 'countdown'
                  ? '${sleep.countdownMinutes} 分钟后自动睡眠（一次性）'
                  : '每天 ${sleep.dailyAt ?? '—'} 自动睡眠',
          minHeight: AppMetrics.listRow,
          padding: const EdgeInsets.symmetric(vertical: 8),
          trailing: _busy || !ready
              ? const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2),
                )
              : AppToggle(
                  value: sleep.enabled,
                  onChanged: (enabled) => _submit(
                    updated(sleepValue: SleepSchedule(
                      enabled: enabled,
                      mode: sleep.mode,
                      countdownMinutes: sleep.countdownMinutes,
                      dailyAt: sleep.dailyAt ?? (sleep.mode == 'daily' ? '23:30' : null),
                      hibernate: sleep.hibernate,
                    )),
                    successText: enabled ? '已开启定时休眠' : '已关闭定时休眠',
                  ),
                ),
        ),
        if (sleep.enabled) ...[
          const SizedBox(height: 6),
          Row(
            children: [
              Expanded(
                child: ChoiceChip(
                  label: const Text('倒计时'),
                  selected: sleep.mode == 'countdown',
                  onSelected: _busy ? null : (_) => _submit(updated(
                    sleepValue: SleepSchedule(
                      enabled: true,
                      mode: 'countdown',
                      countdownMinutes: sleep.countdownMinutes,
                      dailyAt: sleep.dailyAt,
                      hibernate: sleep.hibernate,
                    ),
                  )),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: ChoiceChip(
                  label: const Text('每天定时'),
                  selected: sleep.mode == 'daily',
                  onSelected: _busy ? null : (_) => _submit(updated(
                    sleepValue: SleepSchedule(
                      enabled: true,
                      mode: 'daily',
                      countdownMinutes: sleep.countdownMinutes,
                      dailyAt: sleep.dailyAt ?? '23:30',
                      hibernate: sleep.hibernate,
                    ),
                  )),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          if (sleep.mode == 'countdown')
            Wrap(
              spacing: 8,
              children: _countdownChoices
                  .map((minutes) => ChoiceChip(
                        label: Text('$minutes 分钟'),
                        selected: sleep.countdownMinutes == minutes,
                        onSelected: _busy || !ready
                            ? null
                            : (_) => _submit(
                                  updated(sleepValue: SleepSchedule(
                                    enabled: true,
                                    mode: 'countdown',
                                    countdownMinutes: minutes,
                                    dailyAt: sleep.dailyAt,
                                    hibernate: sleep.hibernate,
                                  )),
                                  successText: '已设为 $minutes 分钟后休眠',
                                ),
                      ))
                  .toList(),
            )
          else
            AppListRow(
              icon: Icons.schedule_rounded,
              iconTone: AppColors.primary,
              tile: true,
              title: '每日休眠时刻',
              subtitle: sleep.dailyAt ?? '23:30',
              showChevron: true,
              onTap: _busy ? null : () => _pickTime(sleep.dailyAt ?? '23:30', (value) {
                _submit(
                  updated(sleepValue: SleepSchedule(
                    enabled: true,
                    mode: 'daily',
                    countdownMinutes: sleep.countdownMinutes,
                    dailyAt: value,
                    hibernate: sleep.hibernate,
                  )),
                  successText: '已设为每天 $value 休眠',
                );
              }),
            ),
          AppListRow(
            icon: Icons.save_outlined,
            iconTone: AppColors.primary,
            tile: true,
            title: '休眠（写入磁盘）',
            subtitle: '更省电，但定时唤醒通常无法从休眠恢复',
            trailing: AppToggle(
              value: sleep.hibernate,
              onChanged: _busy || !ready
                  ? null
                  : (enabled) => _submit(updated(sleepValue: SleepSchedule(
                        enabled: true,
                        mode: sleep.mode,
                        countdownMinutes: sleep.countdownMinutes,
                        dailyAt: sleep.dailyAt,
                        hibernate: enabled,
                      ))),
            ),
          ),
        ],
        const SizedBox(height: 6),
        AppListRow(
          icon: Icons.alarm_on_rounded,
          iconTone: AppColors.primary,
          tile: true,
          title: '定时唤醒',
          subtitle: !wake.enabled
              ? '未启用'
              : '每天 ${wake.dailyAt ?? '—'} 从普通睡眠恢复',
          minHeight: AppMetrics.listRow,
          padding: const EdgeInsets.symmetric(vertical: 8),
          trailing: _busy || !ready
              ? const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2),
                )
              : AppToggle(
                  value: wake.enabled,
                  onChanged: (enabled) => _submit(
                    updated(wakeValue: WakeSchedule(
                      enabled: enabled,
                      dailyAt: wake.dailyAt ?? '07:00',
                    )),
                    successText: enabled ? '已开启定时唤醒' : '已关闭定时唤醒',
                  ),
                ),
        ),
        if (wake.enabled)
          AppListRow(
            icon: Icons.schedule_rounded,
            iconTone: AppColors.primary,
            tile: true,
            title: '每日唤醒时刻',
            subtitle: wake.dailyAt ?? '07:00',
            showChevron: true,
            onTap: _busy ? null : () => _pickTime(wake.dailyAt ?? '07:00', (value) {
              _submit(
                updated(wakeValue: WakeSchedule(enabled: true, dailyAt: value)),
                successText: '已设为每天 $value 唤醒',
              );
            }),
          ),
        const SizedBox(height: 6),
        Text(
          '下次休眠：${_formatUnix(status?.nextSleepAt)} · 下次唤醒：${_formatUnix(status?.nextWakeAt)}',
          style: AppText.meta.copyWith(color: palette.textMuted),
        ),
        Text(
          '由 PC 服务持续调度，桌面端退出仍生效；定时唤醒需 BIOS 与电源计划允许 RTC 唤醒。',
          style: AppText.meta.copyWith(color: palette.textMuted),
        ),
      ],
    );
  }
}
