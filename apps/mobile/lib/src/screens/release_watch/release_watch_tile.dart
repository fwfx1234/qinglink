/// 单个被观察仓库的列表卡片。
///
/// 只负责展示与回调，状态写入全部由 `release_watch_screen.dart` 统一调度。
/// 不请求或展示项目图标。
library;

import 'package:flutter/material.dart';

import '../../models/release_watch.dart';
import '../../theme/app_theme.dart';
import '../../widgets/app_ui.dart';
import 'release_watch_format.dart';

/// 观察项卡片：版本摘要、上次检查时间、更新徽标与快捷动作。
class ReleaseWatchTile extends StatelessWidget {
  const ReleaseWatchTile({
    super.key,
    required this.repo,
    required this.checking,
    required this.onOpenNotes,
    required this.onCheck,
    required this.onDelete,
  });

  final WatchedRepo repo;
  final bool checking;
  final VoidCallback onOpenNotes;
  final VoidCallback onCheck;
  final VoidCallback onDelete;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final hasUpdate = repo.hasUpdate;
    return AppCard(
      radius: AppRadius.lg,
      padding: const EdgeInsets.all(AppMetrics.cardPadding),
      borderColor: hasUpdate ? palette.brand.withValues(alpha: 0.5) : null,
      onTap: repo.initialized ? onOpenNotes : null,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      repo.slug,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style:
                          AppText.cardTitle.copyWith(color: palette.textPrimary),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      repo.initialized
                          ? '最新版本 ${repo.displayLatest}'
                          : '等待首次获取…',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppText.meta.copyWith(color: palette.textMuted),
                    ),
                  ],
                ),
              ),
              if (hasUpdate)
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: AppSpacing.sm,
                    vertical: 3,
                  ),
                  decoration: BoxDecoration(
                    color: palette.brandTint,
                    borderRadius: BorderRadius.circular(AppRadius.pill),
                  ),
                  child: Text(
                    '${repo.unreadReleases.length} 条更新',
                    style: AppText.tiny.copyWith(color: palette.brand),
                  ),
                ),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          Text(
            '上次检查 ${repo.lastCheckedAt.isEmpty ? '尚未检查' : formatCheckTime(repo.lastCheckedAt)}'
            '${repo.lastChannel.isEmpty ? '' : ' · ${repo.lastChannel}'}',
            style: AppText.meta.copyWith(color: palette.textMuted),
          ),
          if (repo.latestPublishedAt.isNotEmpty) ...[
            const SizedBox(height: 2),
            Text(
              '最新版本发布于 ${formatReleaseTime(repo.latestPublishedAt)}',
              style: AppText.meta.copyWith(color: palette.textSubtle),
            ),
          ],
          if (repo.lastError.isNotEmpty) ...[
            const SizedBox(height: AppSpacing.sm),
            Text(
              '检查失败：${repo.lastError}',
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: AppText.meta.copyWith(color: palette.danger),
            ),
          ],
          const SizedBox(height: AppSpacing.xs),
          Row(
            children: [
              TextButton.icon(
                onPressed: repo.initialized ? onOpenNotes : null,
                icon: const Icon(Icons.article_outlined, size: 16),
                label: Text(hasUpdate ? '查看更新日志' : '更新日志'),
                style: TextButton.styleFrom(
                  padding: const EdgeInsets.symmetric(horizontal: 4),
                  minimumSize: const Size(0, AppMetrics.minTap),
                ),
              ),
              const Spacer(),
              if (checking)
                SizedBox(
                  width: AppMetrics.minTap,
                  height: AppMetrics.minTap,
                  child: Center(
                    child: SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: palette.brand,
                      ),
                    ),
                  ),
                )
              else
                IconBtn(
                  icon: Icons.refresh_rounded,
                  tooltip: '立即检查',
                  tonal: true,
                  onPressed: onCheck,
                ),
              const SizedBox(width: AppSpacing.xs),
              IconBtn(
                icon: Icons.delete_outline_rounded,
                tooltip: '取消观察',
                tint: palette.danger,
                onPressed: onDelete,
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// 删除确认弹窗。
Future<bool> confirmRemoveReleaseWatch(
  BuildContext context,
  String slug,
) async {
  final confirmed = await showDialog<bool>(
    context: context,
    builder: (dialogContext) => AlertDialog(
      title: const Text('取消观察'),
      content: Text('不再监测「$slug」的 Release？本地保存的版本记录会一并删除。'),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(dialogContext).pop(false),
          child: const Text('取消'),
        ),
        TextButton(
          onPressed: () => Navigator.of(dialogContext).pop(true),
          child: Text(
            '删除',
            style: TextStyle(color: dialogContext.palette.danger),
          ),
        ),
      ],
    ),
  );
  return confirmed ?? false;
}
