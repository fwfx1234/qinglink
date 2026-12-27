/// GitHub Release 观察页（「更多」→ Release 观察）。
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
import 'release_watch_notes_sheet.dart';
import 'release_watch_settings_sheet.dart';
import 'release_watch_tile.dart';

/// Release 观察页面。
class ReleaseWatchScreen extends ConsumerWidget {
  const ReleaseWatchScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final palette = context.palette;
    final async = ref.watch(releaseWatchProvider);
    final state = async.valueOrNull ?? const ReleaseWatchState();

    return Scaffold(
      backgroundColor: palette.background,
      body: SafeArea(
        bottom: false,
        child: RefreshIndicator(
          onRefresh: () => ref.read(releaseWatchProvider.notifier).checkAll(force: true),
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
                onAdd: () => _add(context, ref),
              ),
              const SizedBox(height: AppSpacing.sm),
              _StatusSummary(
                state: state,
                onTap: () => _openSettings(context, ref, state),
              ),
              const SizedBox(height: AppSpacing.lg),
              if (state.watches.isEmpty)
                EmptyState(
                  icon: Icons.rss_feed_rounded,
                  title: '还没有观察的仓库',
                  message: '添加 GitHub 仓库后，会自动记录最新版本并在发布新版本时展示更新日志',
                  action: PrimaryButton(
                    label: '添加 GitHub 仓库',
                    icon: Icons.add_rounded,
                    onPressed: () => _add(context, ref),
                  ),
                )
              else ...[
                SectionHeading(
                  title: '观察列表',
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
                    checking: state.checking,
                    onOpenNotes: () => _openNotes(context, ref, repo),
                    onCheck: () => _checkOne(context, ref, repo),
                    onDelete: () => _delete(context, ref, repo),
                  ),
                  const SizedBox(height: AppSpacing.md),
                ],
                const SizedBox(height: AppSpacing.sm),
                PrimaryButton(
                  label: '添加 GitHub 仓库',
                  icon: Icons.add_rounded,
                  expand: true,
                  onPressed: () => _add(context, ref),
                ),
                const SizedBox(height: AppSpacing.md),
                SecondaryButton(
                  label: state.checking ? '正在检查…' : '立即检查全部',
                  icon: Icons.refresh_rounded,
                  expand: true,
                  onPressed:
                      state.checking ? null : () => _checkAll(context, ref),
                ),
              ],
              const SizedBox(height: AppSpacing.lg),
              Text(
                '默认通过 GitHub API 与 gh-proxy 国内加速线路自动择优，'
                '也可在设置里改用自定义镜像。仅监测公开仓库的 Release 元信息，'
                '首次添加记录当前版本为基线，之后发现新版本才会提示。',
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
    await ref.read(releaseWatchProvider.notifier).updateSettings(
          intervalHours: updated.intervalHours,
          channel: updated.channel,
          customPrefix: updated.customPrefix,
        );
    if (context.mounted) context.showSuccessSnackBar('观察设置已保存');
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
    await ref.read(releaseWatchProvider.notifier).checkRepo(repo.id, force: true);
    if (!context.mounted) return;
    final updated = ref
        .read(releaseWatchProvider)
        .valueOrNull
        ?.watches
        .firstWhere((item) => item.id == repo.id);
    if (updated?.hasUpdate == true && !repo.hasUpdate) {
      context.showInfoSnackBar('${repo.slug} 发现 ${updated!.unreadReleases.length} 条新版本');
    } else if (updated?.lastError.isNotEmpty == true) {
      context.showErrorSnackBar('检查失败：${updated!.lastError}');
    }
  }

  Future<void> _checkAll(BuildContext context, WidgetRef ref) async {
    await ref.read(releaseWatchProvider.notifier).checkAll(force: true);
    if (!context.mounted) return;
    final unread = ref.read(releaseWatchProvider).valueOrNull?.unreadCount ?? 0;
    context.showSuccessSnackBar(
      unread > 0 ? '检查完成，共 $unread 条未读更新' : '检查完成，暂无新版本',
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
  const _TopBar({required this.checking, required this.onAdd});

  final bool checking;
  final VoidCallback onAdd;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return SizedBox(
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
          Text(
            'Release 观察',
            style: AppText.sectionTitle.copyWith(color: palette.textPrimary),
          ),
          const Spacer(),
          if (checking)
            Padding(
              padding: const EdgeInsets.only(right: AppSpacing.sm),
              child: SizedBox(
                width: 18,
                height: 18,
                child: CircularProgressIndicator(
                  strokeWidth: 2,
                  color: palette.brand,
                ),
              ),
            ),
          PrimaryButton(
            label: '添加',
            icon: Icons.add_rounded,
            small: true,
            height: AppMetrics.minTap,
            onPressed: onAdd,
          ),
        ],
      ),
    );
  }
}

class _StatusSummary extends StatelessWidget {
  const _StatusSummary({required this.state, required this.onTap});

  final ReleaseWatchState state;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final settings = state.settings;
    final channel = settings.lastSuccessChannel.isEmpty
        ? settings.channel.label
        : settings.lastSuccessChannel;
    return AppCard(
      radius: AppRadius.lg,
      padding: const EdgeInsets.symmetric(
        horizontal: AppMetrics.cardPadding,
        vertical: AppSpacing.md,
      ),
      onTap: onTap,
      child: Row(
        children: [
          Icon(Icons.tune_rounded, size: 18, color: palette.brand),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            child: Text(
              '每 ${settings.intervalHours} 小时检查 · 线路：$channel',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: AppText.meta.copyWith(color: palette.textMuted),
            ),
          ),
          Icon(
            Icons.chevron_right_rounded,
            size: 18,
            color: palette.textSubtle,
          ),
        ],
      ),
    );
  }
}
