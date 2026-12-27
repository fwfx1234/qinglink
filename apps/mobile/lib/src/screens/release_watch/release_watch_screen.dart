/// GitHub Release 监控页（「更多」→ 版本更新监控）。
///
/// 离线可用：订阅、版本记录与更新日志全部保存在手机本地，检查网络靠
/// 直连 / 国内加速代理 / Atom 多通道自动择优，不依赖 PC 配对连接。
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../models/release_watch.dart';
import '../../providers/release_watch_provider.dart';
import '../../theme/app_theme.dart';
import '../../utils/snackbar_extension.dart';
import '../../widgets/app_ui.dart';
import 'release_watch_add_sheet.dart';
import 'release_watch_history_sheet.dart';
import 'release_watch_notes_sheet.dart';
import 'release_watch_settings_sheet.dart';
import 'release_watch_tile.dart';

/// 版本更新监控页面。
class ReleaseWatchScreen extends ConsumerStatefulWidget {
  const ReleaseWatchScreen({super.key});

  @override
  ConsumerState<ReleaseWatchScreen> createState() => _ReleaseWatchScreenState();
}

class _ReleaseWatchScreenState extends ConsumerState<ReleaseWatchScreen> {
  /// 正在检查中的单个仓库 id，用于给「立即检查」按钮明确的加载反馈。
  String? _checkingRepoId;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final async = ref.watch(releaseWatchProvider);
    final state = async.valueOrNull ?? const ReleaseWatchState();

    return Scaffold(
      backgroundColor: palette.background,
      body: SafeArea(
        bottom: false,
        child: RefreshIndicator(
          onRefresh: () => _checkAll(context, ref),
          child: ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.fromLTRB(
              AppMetrics.pagePadding,
              0,
              AppMetrics.pagePadding,
              AppSpacing.xxl,
            ),
            children: [
              _TopBar(
                checking: state.checking,
                canCheckAll: state.watches.isNotEmpty,
                onAdd: () => _add(context, ref),
                onCheckAll: () => _checkAll(context, ref),
              ),
              const SizedBox(height: AppSpacing.sm),
              _StatusSummary(
                state: state,
                onHistory: () => _openHistory(context, state),
                onSettings: () => _openSettings(context, ref, state),
              ),
              const SizedBox(height: AppSpacing.lg),
              if (state.watches.isEmpty)
                EmptyState(
                  icon: Icons.rss_feed_rounded,
                  title: '还没有监控的仓库',
                  message: '点击顶部「添加仓库」后，会自动记录最新版本并在发布新版本时展示更新日志',
                )
              else ...[
                SectionHeading(
                  title: '监控列表',
                  trailing: state.unreadCount > 0
                      ? Text(
                          '${state.unreadCount} 条未读更新',
                          style: AppText.meta.copyWith(color: palette.brand),
                        )
                      : null,
                ),
                for (final repo in state.watches) ...[
                  ReleaseWatchTile(
                    repo: repo,
                    checking: _checkingRepoId == repo.id,
                    onOpenNotes: () => _openNotes(context, ref, repo),
                    onCheck: () => _checkOne(context, ref, repo),
                    onDelete: () => _delete(context, ref, repo),
                  ),
                  const SizedBox(height: AppSpacing.md),
                ],
              ],
              const SizedBox(height: AppSpacing.lg),
              Text(
                '默认走 gh-proxy 国内加速通道，也可在设置里改用自定义镜像。'
                '下拉刷新或点击顶部「全部检查」都会立即检查并记录时间；'
                '仅监测公开仓库的 Release 元信息，首次添加记录当前版本为基线。',
                style: AppText.meta.copyWith(color: palette.textSubtle),
              ),
            ],
          ),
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
      context.showSuccessSnackBar('已添加并获取当前最新版本');
    } else {
      context.showWarningSnackBar('已添加，但首次获取失败：$error');
    }
  }

  Future<void> _openSettings(
    BuildContext context,
    WidgetRef ref,
    ReleaseWatchState state,
  ) async {
    final updated = await showReleaseWatchSettingsSheet(
      context,
      current: state.settings,
    );
    if (updated == null || !context.mounted) return;
    try {
      await ref.read(releaseWatchProvider.notifier).updateSettings(
            intervalHours: updated.intervalHours,
            channel: updated.channel,
            customPrefix: updated.customPrefix,
          );
    } catch (error) {
      if (context.mounted) context.showErrorSnackBar('保存设置失败：$error');
      return;
    }
    if (!context.mounted) return;
    final saved = ref.read(releaseWatchProvider).valueOrNull?.settings;
    if (saved == null ||
        saved.channel != updated.channel ||
        saved.intervalHours != updated.intervalHours ||
        saved.customPrefix != updated.customPrefix) {
      context.showErrorSnackBar('设置未生效，请重试');
    } else {
      context.showSuccessSnackBar('监控设置已保存');
    }
  }

  Future<void> _openNotes(
    BuildContext context,
    WidgetRef ref,
    WatchedRepo repo,
  ) async {
    final viewed = await showReleaseWatchNotesSheet(context, repo: repo);
    if (viewed && repo.hasUpdate && context.mounted) {
      await ref.read(releaseWatchProvider.notifier).acknowledge(repo.id);
    }
  }

  Future<void> _checkOne(
    BuildContext context,
    WidgetRef ref,
    WatchedRepo repo,
  ) async {
    if (_checkingRepoId != null) return;
    setState(() => _checkingRepoId = repo.id);
    Object? failure;
    try {
      await ref
          .read(releaseWatchProvider.notifier)
          .checkRepo(repo.id, force: true);
    } catch (error) {
      failure = error;
    } finally {
      if (mounted) setState(() => _checkingRepoId = null);
    }
    if (!context.mounted) return;
    final updated = ref.read(releaseWatchProvider).valueOrNull?.watches.firstWhere(
          (item) => item.id == repo.id,
          orElse: () => repo,
        ) ??
        repo;
    if (failure != null || updated.lastError.isNotEmpty) {
      context.showErrorSnackBar('检查失败：${failure ?? updated.lastError}');
    } else if (updated.hasUpdate && !repo.hasUpdate) {
      context.showInfoSnackBar(
        '${repo.slug} 发现 ${updated.unreadReleases.length} 条新版本',
      );
    } else {
      context.showSuccessSnackBar('${repo.slug} 已是最新版本');
    }
  }

  Future<void> _openHistory(
    BuildContext context,
    ReleaseWatchState state,
  ) async {
    await showReleaseWatchHistorySheet(context, history: state.checkHistory);
  }

  Future<void> _checkAll(BuildContext context, WidgetRef ref) async {
    final before = ref.read(releaseWatchProvider).valueOrNull;
    if (before?.checking == true) return;
    if (before?.watches.isEmpty == true) {
      if (context.mounted) context.showInfoSnackBar('还没有监控的仓库，请先点击「添加仓库」');
      return;
    }
    await ref.read(releaseWatchProvider.notifier).checkAll(force: true);
    if (!context.mounted) return;
    final state = ref.read(releaseWatchProvider).valueOrNull;
    final latest = state == null || state.checkHistory.isEmpty
        ? null
        : state.checkHistory.first;
    final clock = latest == null ? '' : '（${formatCheckTime(latest.at)}）';
    if (latest != null && latest.checked == 0 && latest.failed > 0) {
      context.showWarningSnackBar('检查失败$clock，请稍后重试或切换通道');
      return;
    }
    final unread = state?.unreadCount ?? 0;
    context.showSuccessSnackBar(
      unread > 0 ? '检查完成$clock，共 $unread 条未读更新' : '检查完成$clock，暂无新版本',
    );
  }

  Future<void> _delete(
    BuildContext context,
    WidgetRef ref,
    WatchedRepo repo,
  ) async {
    if (!await confirmRemoveReleaseWatch(context, repo.slug) || !context.mounted) {
      return;
    }
    await ref.read(releaseWatchProvider.notifier).removeRepo(repo.id);
    if (context.mounted) context.showInfoSnackBar('已取消观察 ${repo.slug}');
  }
}

class _TopBar extends StatelessWidget {
  const _TopBar({
    required this.checking,
    required this.canCheckAll,
    required this.onAdd,
    required this.onCheckAll,
  });

  final bool checking;
  final bool canCheckAll;
  final VoidCallback onAdd;
  final VoidCallback onCheckAll;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SizedBox(
          height: AppMetrics.navHeight,
          child: Row(
            children: [
              IconBtn(
                icon: Icons.chevron_left_rounded,
                tooltip: '返回',
                tonal: true,
                iconSize: 22,
                onPressed: () => Navigator.of(context).maybePop(),
              ),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                child: Text(
                  '版本更新监控',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style:
                      AppText.sectionTitle.copyWith(color: palette.textPrimary),
                ),
              ),
              if (checking) ...[
                SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(
                    strokeWidth: 2,
                    color: palette.brand,
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
              ],
            ],
          ),
        ),
        const SizedBox(height: AppSpacing.sm),
        Row(
          children: [
            Expanded(
              child: SecondaryButton(
                label: checking ? '正在检查…' : '全部检查',
                icon: Icons.refresh_rounded,
                height: AppMetrics.minTap,
                onPressed: checking || !canCheckAll ? null : onCheckAll,
              ),
            ),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
              child: PrimaryButton(
                label: '添加仓库',
                icon: Icons.add_rounded,
                small: true,
                height: AppMetrics.minTap,
                onPressed: onAdd,
              ),
            ),
          ],
        ),
      ],
    );
  }
}

class _StatusSummary extends StatelessWidget {
  const _StatusSummary({
    required this.state,
    required this.onHistory,
    required this.onSettings,
  });

  final ReleaseWatchState state;
  final VoidCallback onHistory;
  final VoidCallback onSettings;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final settings = state.settings;
    final channel = settings.channel.label;
    final lastAt = state.lastCheckAt;
    return AppCard(
      radius: AppRadius.lg,
      padding: const EdgeInsets.symmetric(
        horizontal: AppMetrics.cardPadding,
        vertical: AppSpacing.md,
      ),
      onTap: onHistory,
      child: Row(
        children: [
          Icon(Icons.history_rounded, size: 18, color: palette.brand),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  lastAt.isEmpty
                      ? '暂无刷新记录 · 点击查看'
                      : '上次刷新 ${formatCheckTime(lastAt)} · 查看记录',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.label.copyWith(color: palette.textPrimary),
                ),
                const SizedBox(height: 2),
                Text(
                  '每 ${settings.intervalHours} 小时检查 · $channel · 共 ${state.checkHistory.length} 次刷新记录',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.meta.copyWith(color: palette.textMuted),
                ),
              ],
            ),
          ),
          IconBtn(
            icon: Icons.tune_rounded,
            tooltip: '监控设置',
            size: AppMetrics.minTap,
            iconSize: 18,
            onPressed: onSettings,
          ),
        ],
      ),
    );
  }
}
