/// Release 文件列表页：展示所选仓库最近 Release 中的全部文件并下载到手机。
///
/// 不限文件扩展名；下载仅保存到应用私有目录。
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../models/github_downloads.dart';
import '../../models/release_watch.dart';
import '../../providers/downloaded_files_provider.dart';
import '../../providers/release_watch_provider.dart';
import '../../services/github_download_service.dart';
import '../../theme/app_theme.dart';
import '../../utils/snackbar_extension.dart';
import '../../widgets/app_ui.dart';
import '../common/sub_page_widgets.dart';
import 'download_tiles.dart';

/// 仓库 Release 文件列表页面。
class RepoReleaseFilesScreen extends ConsumerStatefulWidget {
  const RepoReleaseFilesScreen({super.key, required this.repo});

  final String repo;

  @override
  ConsumerState<RepoReleaseFilesScreen> createState() =>
      _RepoReleaseFilesScreenState();
}

class _RepoReleaseFilesScreenState
    extends ConsumerState<RepoReleaseFilesScreen> {
  bool _loading = false;
  bool _downloading = false;
  String? _downloadingName;
  String? _error;
  List<ReleaseAsset> _files = const [];

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  ReleaseWatchSettings _settings() =>
      ref.read(releaseWatchProvider).valueOrNull?.settings ??
      const ReleaseWatchSettings();

  Future<void> _load() async {
    if (widget.repo.isEmpty) {
      if (mounted) setState(() => _error = '未提供仓库');
      return;
    }
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final files = await GithubDownloadService.fetchAssets(
        widget.repo,
        _settings(),
      );
      if (mounted) {
        setState(() {
          _files = files;
          _loading = false;
        });
      }
    } catch (error) {
      if (mounted) {
        setState(() {
          _files = const [];
          _loading = false;
          _error = '$error';
        });
      }
    }
  }

  Future<void> _download(ReleaseAsset asset) async {
    if (_downloading) return;
    setState(() {
      _downloading = true;
      _downloadingName = asset.name;
    });
    try {
      final file = await GithubDownloadService.downloadAsset(
        asset: asset,
        accel: _settings(),
      );
      await ref.read(downloadedFilesProvider.notifier).add(file);
      if (mounted) context.showSuccessSnackBar('已保存 ${file.fileName}');
    } catch (error) {
      if (mounted) context.showErrorSnackBar('下载失败：$error');
    } finally {
      if (mounted) {
        setState(() {
          _downloading = false;
          _downloadingName = null;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final files = ref.watch(downloadedFilesProvider).valueOrNull ?? const [];
    final downloadedNames = files.map((e) => e.fileName).toSet();

    return Scaffold(
      backgroundColor: palette.background,
      body: SafeArea(
        bottom: false,
        child: RefreshIndicator(
          onRefresh: _load,
          child: ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.fromLTRB(
              AppMetrics.pagePadding,
              0,
              AppMetrics.pagePadding,
              AppSpacing.xxl,
            ),
            children: [
              SubTopBar(title: widget.repo),
              const SizedBox(height: AppSpacing.sm),
              SectionHeading(
                title: '文件（${_files.length}）',
                trailing: _loading
                    ? SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: palette.brand,
                        ),
                      )
                    : null,
              ),
              if (_error != null)
                EmptyState(
                  icon: Icons.error_outline_rounded,
                  title: '加载失败',
                  message: _error,
                  action: SecondaryButton(label: '重试', onPressed: _load),
                )
              else if (_files.isEmpty && !_loading)
                const EmptyState(icon: Icons.folder_open_rounded, title: '暂无文件')
              else
                for (final file in _files) ...[
                  ReleaseFileTile(
                    file: file,
                    downloaded: downloadedNames.contains(file.name),
                    busy: _downloading && _downloadingName == file.name,
                    onDownload: () => _download(file),
                  ),
                  const SizedBox(height: AppSpacing.md),
                ],
            ],
          ),
        ),
      ),
    );
  }
}
