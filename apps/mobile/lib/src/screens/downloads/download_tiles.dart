/// 仓库与下载页面共享的仓库行、已下载文件行与 Release 文件行。
library;

import 'package:flutter/material.dart';

import '../../models/github_downloads.dart';
import '../../models/release_watch.dart';
import '../../theme/app_theme.dart';
import '../../widgets/app_ui.dart';

/// 仓库下载入口行。
class RepoDownloadTile extends StatelessWidget {
  const RepoDownloadTile({super.key, required this.repo, required this.onTap});

  final WatchedRepo repo;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return AppCard(
      onTap: onTap,
      minHeight: AppMetrics.listRow,
      padding: const EdgeInsets.symmetric(
        horizontal: AppSpacing.md,
        vertical: AppSpacing.md,
      ),
      child: Row(
        children: [
          TileIcon(
            icon: Icons.inventory_2_outlined,
            color: repo.monitored ? palette.brand : palette.violet,
            size: 42,
            iconSize: 20,
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  repo.slug,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.rowTitle.copyWith(color: palette.textPrimary),
                ),
                const SizedBox(height: 4),
                Row(
                  children: [
                    StatusTag(
                      repo.monitored ? '监控中' : '未监控',
                      color: repo.monitored
                          ? palette.brand
                          : palette.textSubtle,
                    ),
                    if (repo.latestTag.isNotEmpty) ...[
                      const SizedBox(width: AppSpacing.sm),
                      Expanded(
                        child: Text(
                          repo.latestTag,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: AppText.meta.copyWith(
                            color: palette.textMuted,
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(width: AppSpacing.sm),
          Icon(
            Icons.chevron_right_rounded,
            size: 20,
            color: palette.textSubtle,
          ),
        ],
      ),
    );
  }
}

/// 手机已下载文件行。
class DownloadedFileTile extends StatelessWidget {
  const DownloadedFileTile({
    super.key,
    required this.file,
    required this.onDelete,
  });

  final DownloadedFile file;
  final VoidCallback onDelete;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return AppCard(
      padding: const EdgeInsets.symmetric(
        horizontal: AppSpacing.md,
        vertical: AppSpacing.md,
      ),
      child: Row(
        children: [
          TileIcon(
            icon: Icons.insert_drive_file_outlined,
            color: palette.brand,
            size: 40,
            iconSize: 19,
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  file.fileName,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.rowTitle.copyWith(color: palette.textPrimary),
                ),
                const SizedBox(height: 3),
                Text(
                  '${formatBytes(file.sizeBytes)}${file.tag.isEmpty ? '' : ' · ${file.tag}'}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.meta.copyWith(color: palette.textMuted),
                ),
                Text(
                  'SHA256 ${file.shortSha256}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.tiny.copyWith(color: palette.textSubtle),
                ),
              ],
            ),
          ),
          IconBtn(
            icon: Icons.delete_outline_rounded,
            tooltip: '删除',
            onPressed: onDelete,
          ),
        ],
      ),
    );
  }
}

/// Release 文件下载行。
class ReleaseFileTile extends StatelessWidget {
  const ReleaseFileTile({
    super.key,
    required this.file,
    required this.downloaded,
    required this.busy,
    required this.onDownload,
  });

  final ReleaseAsset file;
  final bool downloaded;
  final bool busy;
  final VoidCallback onDownload;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return AppCard(
      padding: const EdgeInsets.symmetric(
        horizontal: AppSpacing.md,
        vertical: AppSpacing.md,
      ),
      child: Row(
        children: [
          TileIcon(
            icon: Icons.description_outlined,
            color: downloaded ? palette.brand : palette.violet,
            size: 40,
            iconSize: 19,
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  file.name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.rowTitle.copyWith(color: palette.textPrimary),
                ),
                const SizedBox(height: 3),
                Text(
                  '${file.tag.isEmpty ? '' : '${file.tag} · '}${formatBytes(file.size)}'
                  '${file.shortDigest.isEmpty ? '' : ' · SHA256 ${file.shortDigest}'}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.meta.copyWith(color: palette.textMuted),
                ),
              ],
            ),
          ),
          const SizedBox(width: AppSpacing.sm),
          if (downloaded)
            StatusTag('已下载', color: palette.brand)
          else
            SizedBox(
              height: 44,
              child: SecondaryButton(
                label: busy ? '下载中…' : '下载',
                height: 44,
                onPressed: busy ? null : onDownload,
              ),
            ),
        ],
      ),
    );
  }
}
