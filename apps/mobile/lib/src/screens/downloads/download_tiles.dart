/// 仓库与下载页面共享的仓库行、已下载文件行与 Release 文件行。
library;

import 'package:flutter/material.dart';

import '../../models/github_downloads.dart';
import '../../models/release_watch.dart';
import '../../providers/download_manager_provider.dart';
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
    required this.onSave,
    required this.onDelete,
  });

  final DownloadedFile file;
  final VoidCallback onSave;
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
                  maxLines: 2,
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
                if (file.publicUri.isNotEmpty)
                  Text(
                    '已保存到手机 Download/QingLink',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppText.tiny.copyWith(color: palette.brand),
                  ),
              ],
            ),
          ),
          IconBtn(
            icon: file.publicUri.isEmpty
                ? Icons.save_alt_rounded
                : Icons.download_done_rounded,
            tooltip: file.publicUri.isEmpty ? '保存到手机' : '另存到手机',
            onPressed: onSave,
          ),
          const SizedBox(width: AppSpacing.xs),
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

/// Release 文件下载行：文件名完整换行展示，下载中显示真实进度。
class ReleaseFileTile extends StatelessWidget {
  const ReleaseFileTile({
    super.key,
    required this.file,
    required this.downloaded,
    required this.task,
    required this.onDownload,
    required this.onCancel,
  });

  final ReleaseAsset file;
  final bool downloaded;
  final DownloadTask? task;
  final VoidCallback onDownload;
  final VoidCallback onCancel;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final downloading = task?.downloading ?? false;
    final failed = task?.status == DownloadTaskStatus.failed;
    return AppCard(
      padding: const EdgeInsets.all(AppSpacing.md),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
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
                      softWrap: true,
                      style: AppText.rowTitle.copyWith(
                        color: palette.textPrimary,
                      ),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      '${file.tag.isEmpty ? '' : '${file.tag} · '}${formatBytes(file.size)}'
                      '${file.shortDigest.isEmpty ? '' : ' · SHA256 ${file.shortDigest}'}',
                      softWrap: true,
                      style: AppText.meta.copyWith(color: palette.textMuted),
                    ),
                    if (failed) ...[
                      const SizedBox(height: 4),
                      Text(
                        '下载失败：${task!.error}',
                        softWrap: true,
                        style: AppText.tiny.copyWith(color: palette.danger),
                      ),
                    ],
                  ],
                ),
              ),
              const SizedBox(width: AppSpacing.sm),
              if (downloaded && !downloading)
                StatusTag('已下载', color: palette.brand)
              else if (downloading)
                SizedBox(
                  height: 44,
                  child: SecondaryButton(
                    label: '取消',
                    height: 44,
                    onPressed: onCancel,
                  ),
                )
              else
                SizedBox(
                  height: 44,
                  child: SecondaryButton(
                    label: failed ? '重试' : '下载',
                    height: 44,
                    onPressed: onDownload,
                  ),
                ),
            ],
          ),
          if (downloading) ...[
            const SizedBox(height: AppSpacing.sm),
            _ProgressLine(
              progress: task!.total > 0 ? task!.progress : null,
              label: '${task!.percentLabel} · ${task!.sizeLabel}',
            ),
          ],
        ],
      ),
    );
  }
}

/// 后台下载队列行：进行中显示进度，失败显示原因与重试/忽略。
class ActiveDownloadTile extends StatelessWidget {
  const ActiveDownloadTile({
    super.key,
    required this.task,
    required this.onCancel,
    required this.onRetry,
    required this.onDismiss,
  });

  final DownloadTask task;
  final VoidCallback onCancel;
  final VoidCallback onRetry;
  final VoidCallback onDismiss;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final downloading = task.downloading;
    return AppCard(
      color: downloading ? palette.surface : palette.dangerTint,
      borderColor: downloading ? palette.line : palette.danger,
      padding: const EdgeInsets.all(AppSpacing.md),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              TileIcon(
                icon: downloading
                    ? Icons.downloading_rounded
                    : Icons.error_outline_rounded,
                color: downloading ? palette.brand : palette.danger,
                size: 36,
                iconSize: 18,
              ),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      task.asset.name,
                      softWrap: true,
                      style: AppText.rowTitle.copyWith(
                        color: palette.textPrimary,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      downloading
                          ? '${task.repo} · ${task.percentLabel} · ${task.sizeLabel}'
                          : '${task.repo} · 下载失败：${task.error}',
                      softWrap: true,
                      style: AppText.tiny.copyWith(
                        color: downloading ? palette.textMuted : palette.danger,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: AppSpacing.sm),
              SizedBox(
                height: 40,
                child: SecondaryButton(
                  label: downloading ? '取消' : '重试',
                  height: 40,
                  onPressed: downloading ? onCancel : onRetry,
                ),
              ),
              if (!downloading)
                IconBtn(
                  icon: Icons.close_rounded,
                  tooltip: '忽略',
                  onPressed: onDismiss,
                ),
            ],
          ),
          if (downloading) ...[
            const SizedBox(height: AppSpacing.sm),
            _ProgressLine(
              progress: task.total > 0 ? task.progress : null,
              label: task.percentLabel,
            ),
          ],
        ],
      ),
    );
  }
}

/// 细进度条 + 说明文字。
class _ProgressLine extends StatelessWidget {
  const _ProgressLine({required this.progress, required this.label});

  final double? progress;
  final String label;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ClipRRect(
          borderRadius: BorderRadius.circular(AppRadius.pill),
          child: LinearProgressIndicator(
            value: progress,
            minHeight: 6,
            backgroundColor: palette.surface2,
            valueColor: AlwaysStoppedAnimation<Color>(palette.brand),
          ),
        ),
        const SizedBox(height: 5),
        Text(
          label,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: AppText.tiny.copyWith(color: palette.textMuted),
        ),
      ],
    );
  }
}
