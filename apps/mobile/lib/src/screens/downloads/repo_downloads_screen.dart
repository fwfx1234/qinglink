/// 仓库与下载页（通用能力，非 PS5 专属）。
///
/// 「仓库」标签展示所有开启可下载的仓库；「已下载」标签展示手机本地文件。
/// 下载与加速通道复用「版本更新监控」配置。
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../app/routes.dart';
import '../../models/github_downloads.dart';
import '../../providers/download_manager_provider.dart';
import '../../providers/downloaded_files_provider.dart';
import '../../providers/release_watch_provider.dart';
import '../../theme/app_theme.dart';
import '../../utils/app_dialogs.dart';
import '../../utils/save_downloaded_file.dart';
import '../../utils/snackbar_extension.dart';
import '../../widgets/app_ui.dart';
import '../common/sub_page_widgets.dart';
import 'download_tiles.dart';

/// 仓库与下载页面。
class RepoDownloadsScreen extends ConsumerStatefulWidget {
  const RepoDownloadsScreen({super.key});

  @override
  ConsumerState<RepoDownloadsScreen> createState() =>
      _RepoDownloadsScreenState();
}

class _RepoDownloadsScreenState extends ConsumerState<RepoDownloadsScreen> {
  bool _filesTab = false;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final state =
        ref.watch(releaseWatchProvider).valueOrNull ??
        const ReleaseWatchState();
    final repos = state.downloadableWatches;
    final files = ref.watch(downloadedFilesProvider).valueOrNull ?? const [];
    final tasks = ref.watch(downloadTasksProvider);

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
            const SubTopBar(title: '仓库与下载'),
            const SizedBox(height: AppSpacing.sm),
            Row(
              children: [
                Expanded(
                  child: _TabButton(
                    label: '仓库（${repos.length}）',
                    active: !_filesTab,
                    onTap: () => setState(() => _filesTab = false),
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: _TabButton(
                    label: '已下载（${files.length}）',
                    active: _filesTab,
                    onTap: () => setState(() => _filesTab = true),
                  ),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.md),
            if (tasks.isNotEmpty) ...[
              for (final task in tasks) ...[
                ActiveDownloadTile(
                  task: task,
                  onCancel: () =>
                      ref.read(downloadTasksProvider.notifier).cancel(task.id),
                  onRetry: () =>
                      ref.read(downloadTasksProvider.notifier).retry(task),
                  onDismiss: () =>
                      ref.read(downloadTasksProvider.notifier).dismiss(task.id),
                ),
                const SizedBox(height: AppSpacing.sm),
              ],
              const SizedBox(height: AppSpacing.xs),
            ],
            if (!_filesTab) ...[
              if (repos.isEmpty)
                EmptyState(
                  icon: Icons.inventory_2_outlined,
                  title: '暂无可下载仓库',
                  action: Padding(
                    padding: const EdgeInsets.only(top: AppSpacing.md),
                    child: PrimaryButton(
                      label: '仓库配置',
                      icon: Icons.add_rounded,
                      height: 48,
                      onPressed: () => context.push(AppRoutes.repoConfig),
                    ),
                  ),
                )
              else
                for (final repo in repos) ...[
                  RepoDownloadTile(
                    repo: repo,
                    onTap: () => context.push(
                      '${AppRoutes.repoReleaseFiles}?repo=${Uri.encodeComponent(repo.id)}',
                    ),
                  ),
                  const SizedBox(height: AppSpacing.md),
                ],
            ] else if (files.isEmpty)
              const EmptyState(
                icon: Icons.folder_open_rounded,
                title: '暂无已下载文件',
              )
            else
              for (final file in files) ...[
                DownloadedFileTile(
                  file: file,
                  onSave: () => _save(file),
                  onDelete: () => _delete(file),
                ),
                const SizedBox(height: AppSpacing.md),
              ],
            const SizedBox(height: AppSpacing.lg),
            PrimaryButton(
              label: '仓库配置',
              icon: Icons.tune_rounded,
              height: 52,
              expand: true,
              onPressed: () => context.push(AppRoutes.repoConfig),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _save(DownloadedFile file) async {
    final message = await saveDownloadedFileToPhone(ref: ref, file: file);
    if (message != null && mounted) context.showSuccessSnackBar(message);
  }

  Future<void> _delete(DownloadedFile file) async {
    final ok = await showConfirmDialog(
      context,
      title: '删除文件',
      message: '删除本地文件 ${file.fileName}？',
      confirmLabel: '删除',
      danger: true,
    );
    if (ok) {
      await ref.read(downloadedFilesProvider.notifier).remove(file);
    }
  }
}

class _TabButton extends StatelessWidget {
  const _TabButton({
    required this.label,
    required this.active,
    required this.onTap,
  });

  final String label;
  final bool active;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return SizedBox(
      height: 44,
      child: OutlinedButton(
        onPressed: onTap,
        style: OutlinedButton.styleFrom(
          backgroundColor: active ? palette.brandTint : palette.surface2,
          foregroundColor: active ? palette.brand : palette.textMuted,
          side: BorderSide(color: active ? palette.brand : palette.lineStrong),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(AppRadius.md),
          ),
        ),
        child: Text(
          label,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: AppText.body.copyWith(
            color: active ? palette.brand : palette.textMuted,
            fontWeight: active ? FontWeight.w700 : FontWeight.w500,
          ),
        ),
      ),
    );
  }
}
