/// 展示 Release 更新日志的底部弹层。
///
/// 有未读更新时列出所有新版本；没有未读时展示当前已记录的最后一个版本。
/// 关闭时返回 `true` 表示用户已查看，由调用方清除未读标记。
library;

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../models/release_watch.dart';
import '../../theme/app_theme.dart';
import '../../utils/snackbar_extension.dart';
import '../../widgets/app_sheet.dart';
import '../../widgets/app_ui.dart';

/// 打开更新日志弹层。
Future<bool> showReleaseWatchNotesSheet(
  BuildContext context, {
  required WatchedRepo repo,
}) async {
  final result = await showAppSheet<bool>(
    context,
    builder: (_) => _ReleaseWatchNotesSheet(repo: repo),
  );
  return result ?? false;
}

class _ReleaseWatchNotesSheet extends StatelessWidget {
  const _ReleaseWatchNotesSheet({required this.repo});

  final WatchedRepo repo;

  @override
  Widget build(BuildContext context) {
    final hasUnread = repo.unreadReleases.isNotEmpty;
    final items = hasUnread
        ? repo.unreadReleases
        : [
            WatchedRelease(
              tag: repo.latestTag,
              title: repo.latestTitle,
              publishedAt: repo.latestPublishedAt,
              notes: repo.latestNotes,
              htmlUrl: repo.latestUrl,
            ),
          ];
    return AppSheetBody(
      scrollable: true,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SheetHeader(
            title: hasUnread ? '${repo.slug} 的新版本' : '${repo.slug} 最新版本',
            description: hasUnread
                ? '发现 ${repo.unreadReleases.length} 条更新，向下查看全部日志'
                : '当前记录版本：${repo.displayLatest}',
          ),
          for (final release in items) ...[
            _ReleaseNotesCard(release: release),
            const SizedBox(height: AppSpacing.md),
          ],
          PrimaryButton(
            label: hasUnread ? '已读并关闭' : '关闭',
            icon: Icons.check_rounded,
            expand: true,
            onPressed: () => Navigator.of(context).pop(true),
          ),
        ],
      ),
    );
  }
}

class _ReleaseNotesCard extends StatelessWidget {
  const _ReleaseNotesCard({required this.release});

  final WatchedRelease release;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final notes = release.notes.trim();
    return AppCard(
      radius: AppRadius.lg,
      padding: const EdgeInsets.all(AppMetrics.cardPadding),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  release.displayTitle,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.cardTitle.copyWith(color: palette.textPrimary),
                ),
              ),
              const SizedBox(width: AppSpacing.sm),
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: AppSpacing.sm,
                  vertical: 2,
                ),
                decoration: BoxDecoration(
                  color: palette.brandTint,
                  borderRadius: BorderRadius.circular(AppRadius.pill),
                ),
                child: Text(
                  release.tag,
                  style: AppText.tiny.copyWith(color: palette.brand),
                ),
              ),
            ],
          ),
          if (release.publishedAt.isNotEmpty) ...[
            const SizedBox(height: AppSpacing.xs),
            Text(
              '发布于 ${formatReleaseTime(release.publishedAt)}'
              '${release.prerelease ? ' · 预发布' : ''}',
              style: AppText.meta.copyWith(color: palette.textMuted),
            ),
          ],
          const SizedBox(height: AppSpacing.md),
          SelectableText(
            notes.isEmpty ? '这个版本没有填写更新说明。' : notes,
            style: AppText.body.copyWith(color: palette.textMuted),
          ),
          if (release.htmlUrl.isNotEmpty) ...[
            const SizedBox(height: AppSpacing.sm),
            TextButton.icon(
              onPressed: () => _openUrl(context, release.htmlUrl),
              icon: const Icon(Icons.open_in_new_rounded, size: 16),
              label: const Text('在浏览器打开发布页'),
              style: TextButton.styleFrom(
                padding: const EdgeInsets.symmetric(vertical: 4),
              ),
            ),
          ],
        ],
      ),
    );
  }

  Future<void> _openUrl(BuildContext context, String url) async {
    final uri = Uri.tryParse(url);
    if (uri == null ||
        !(await canLaunchUrl(uri)) ||
        !(await launchUrl(uri, mode: LaunchMode.externalApplication))) {
      if (context.mounted) context.showErrorSnackBar('无法打开发布页');
    }
  }
}

/// 把 ISO 8601 时间转成简短的本地展示文案。
String formatReleaseTime(String raw) {
  final parsed = DateTime.tryParse(raw);
  if (parsed == null) return raw;
  final local = parsed.toLocal();
  final now = DateTime.now();
  final date = '${local.year}-${local.month.toString().padLeft(2, '0')}'
      '-${local.day.toString().padLeft(2, '0')}';
  if (local.year == now.year &&
      local.month == now.month &&
      local.day == now.day) {
    return '$date ${local.hour.toString().padLeft(2, '0')}'
        ':${local.minute.toString().padLeft(2, '0')}';
  }
  return date;
}
