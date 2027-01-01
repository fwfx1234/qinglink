/// 仓库配置页：管理 GitHub 仓库列表，逐库配置「监控」与「可下载」。
///
/// 与「版本更新监控」「仓库与下载」共用 `releaseWatchProvider` 同一份数据。
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../models/release_watch.dart';
import '../../providers/release_watch_provider.dart';
import '../../screens/release_watch/release_watch_add_sheet.dart';
import '../../screens/release_watch/release_watch_settings_sheet.dart';
import '../../theme/app_theme.dart';
import '../../utils/app_dialogs.dart';
import '../../utils/snackbar_extension.dart';
import '../../widgets/app_ui.dart';
import '../common/sub_page_widgets.dart';

/// 仓库配置页面。
class RepoConfigScreen extends ConsumerWidget {
  const RepoConfigScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final palette = context.palette;
    final state =
        ref.watch(releaseWatchProvider).valueOrNull ??
        const ReleaseWatchState();
    final notifier = ref.read(releaseWatchProvider.notifier);

    return Scaffold(
      backgroundColor: palette.background,
      body: SafeArea(
        bottom: false,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(
            AppMetrics.pagePadding,
            0,
            AppMetrics.pagePadding,
            AppSpacing.xxl,
          ),
          children: [
            const SubTopBar(title: '仓库配置'),
            const SizedBox(height: AppSpacing.sm),
            SectionHeading(title: '仓库（${state.watches.length}）'),
            if (state.watches.isEmpty)
              const EmptyState(icon: Icons.inventory_2_outlined, title: '暂无仓库')
            else
              for (final repo in state.watches) ...[
                _RepoConfigTile(
                  repo: repo,
                  onMonitoredChanged: (value) =>
                      notifier.setMonitored(repo.id, value),
                  onDownloadableChanged: (value) =>
                      notifier.setDownloadable(repo.id, value),
                  onDelete: () async {
                    final ok = await showConfirmDialog(
                      context,
                      title: '删除仓库',
                      message: '从列表中移除 ${repo.slug}？',
                      confirmLabel: '删除',
                      danger: true,
                    );
                    if (ok) await notifier.removeRepo(repo.id);
                  },
                ),
                const SizedBox(height: AppSpacing.md),
              ],
            const SizedBox(height: AppSpacing.lg),
            PrimaryButton(
              label: '添加仓库',
              icon: Icons.add_rounded,
              height: 52,
              expand: true,
              onPressed: () => _add(context, ref),
            ),
            const SizedBox(height: AppSpacing.md),
            SecondaryButton(
              label: '监控与通道设置',
              icon: Icons.tune_rounded,
              height: 48,
              expand: true,
              onPressed: () => _settings(context, ref, state),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _add(BuildContext context, WidgetRef ref) async {
    final input = await showReleaseWatchAddSheet(context);
    if (input == null || !context.mounted) return;
    final error = await ref.read(releaseWatchProvider.notifier).addRepo(input);
    if (!context.mounted) return;
    if (error == null) {
      context.showSuccessSnackBar('已添加仓库');
    } else {
      context.showWarningSnackBar('已添加，但首次获取失败：$error');
    }
  }

  Future<void> _settings(
    BuildContext context,
    WidgetRef ref,
    ReleaseWatchState state,
  ) async {
    final updated = await showReleaseWatchSettingsSheet(
      context,
      current: state.settings,
    );
    if (updated == null || !context.mounted) return;
    await ref
        .read(releaseWatchProvider.notifier)
        .updateSettings(
          intervalHours: updated.intervalHours,
          channel: updated.channel,
          customPrefix: updated.customPrefix,
        );
    if (context.mounted) context.showSuccessSnackBar('设置已保存');
  }
}

class _RepoConfigTile extends StatelessWidget {
  const _RepoConfigTile({
    required this.repo,
    required this.onMonitoredChanged,
    required this.onDownloadableChanged,
    required this.onDelete,
  });

  final WatchedRepo repo;
  final ValueChanged<bool> onMonitoredChanged;
  final ValueChanged<bool> onDownloadableChanged;
  final VoidCallback onDelete;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return AppCard(
      padding: const EdgeInsets.symmetric(
        horizontal: AppSpacing.md,
        vertical: AppSpacing.xs,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  repo.slug,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.rowTitle.copyWith(color: palette.textPrimary),
                ),
              ),
              IconBtn(
                icon: Icons.delete_outline_rounded,
                tooltip: '删除',
                onPressed: onDelete,
              ),
            ],
          ),
          Row(
            children: [
              Expanded(
                child: _SwitchItem(
                  label: '监控',
                  value: repo.monitored,
                  onChanged: onMonitoredChanged,
                ),
              ),
              const SizedBox(width: AppSpacing.sm),
              Expanded(
                child: _SwitchItem(
                  label: '可下载',
                  value: repo.downloadable,
                  onChanged: onDownloadableChanged,
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _SwitchItem extends StatelessWidget {
  const _SwitchItem({
    required this.label,
    required this.value,
    required this.onChanged,
  });

  final String label;
  final bool value;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Row(
      children: [
        Expanded(
          child: Text(
            label,
            style: AppText.meta.copyWith(
              color: value ? palette.textPrimary : palette.textMuted,
            ),
          ),
        ),
        SizedBox(
          height: 44,
          child: Switch(value: value, onChanged: onChanged),
        ),
      ],
    );
  }
}
