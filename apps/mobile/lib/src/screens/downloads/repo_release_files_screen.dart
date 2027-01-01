/// Release 文件列表页：展示所选仓库最新 Release 的全部文件并下载到手机。
///
/// 默认只展示最新一个 Release，可切换查看历史版本；下载由后台队列执行，
/// 离开页面后继续，进度与取消在文件行与「仓库与下载」页同步呈现。
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../models/github_downloads.dart';
import '../../models/release_watch.dart';
import '../../providers/download_manager_provider.dart';
import '../../providers/downloaded_files_provider.dart';
import '../../providers/release_watch_provider.dart';
import '../../services/github_download_service.dart';
import '../../theme/app_theme.dart';
import '../../widgets/app_sheet.dart';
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
  String? _error;
  List<ReleaseGroup> _releases = const [];
  String _selectedTag = '';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  ReleaseWatchSettings _settings() =>
      ref.read(releaseWatchProvider).valueOrNull?.settings ??
      const ReleaseWatchSettings();

  ReleaseGroup? get _selected {
    if (_releases.isEmpty) return null;
    for (final group in _releases) {
      if (group.tag == _selectedTag) return group;
    }
    return _releases.first;
  }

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
      final releases = await GithubDownloadService.fetchReleases(
        widget.repo,
        _settings(),
      );
      if (!mounted) return;
      setState(() {
        _releases = releases;
        final exists = releases.any((group) => group.tag == _selectedTag);
        _selectedTag = exists
            ? _selectedTag
            : (releases.isEmpty ? '' : releases.first.tag);
        _loading = false;
      });
    } catch (error) {
      if (mounted) {
        setState(() {
          _releases = const [];
          _loading = false;
          _error = '$error';
        });
      }
    }
  }

  Future<void> _pickRelease() async {
    if (_releases.length <= 1) return;
    final picked = await showAppSheet<String>(
      context,
      builder: (sheetContext) => AppSheetBody(
        scrollable: true,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(child: Text('选择版本', style: AppText.cardTitle)),
                IconBtn(
                  icon: Icons.close_rounded,
                  tooltip: '关闭',
                  onPressed: () => Navigator.of(sheetContext).maybePop(),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.md),
            for (var i = 0; i < _releases.length; i++) ...[
              _ReleaseOption(
                group: _releases[i],
                latest: i == 0,
                selected: _releases[i].tag == _selectedTag,
                onTap: () => Navigator.of(sheetContext).pop(_releases[i].tag),
              ),
              const SizedBox(height: AppSpacing.sm),
            ],
          ],
        ),
      ),
    );
    if (picked != null && mounted) setState(() => _selectedTag = picked);
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final group = _selected;
    final files = group?.assets ?? const <ReleaseAsset>[];
    final downloadedNames =
        (ref.watch(downloadedFilesProvider).valueOrNull ?? const [])
            .map((e) => e.fileName)
            .toSet();
    final tasks = ref.watch(downloadTasksProvider);
    final taskByName = {
      for (final task in tasks)
        if (task.repo == widget.repo) task.asset.name: task,
    };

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
              if (group != null) ...[
                _ReleaseHeader(
                  group: group,
                  latest: group.tag == _releases.first.tag,
                  canPick: _releases.length > 1,
                  onPick: _pickRelease,
                ),
                const SizedBox(height: AppSpacing.md),
              ],
              SectionHeading(
                title: '文件（${files.length}）',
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
              else if (files.isEmpty && !_loading)
                const EmptyState(icon: Icons.folder_open_rounded, title: '暂无文件')
              else
                for (final file in files) ...[
                  ReleaseFileTile(
                    file: file,
                    downloaded: downloadedNames.contains(file.name),
                    task: taskByName[file.name],
                    onDownload: () => ref
                        .read(downloadTasksProvider.notifier)
                        .start(file, repo: widget.repo, settings: _settings()),
                    onCancel: () {
                      final task = taskByName[file.name];
                      if (task != null) {
                        ref
                            .read(downloadTasksProvider.notifier)
                            .cancel(task.id);
                      }
                    },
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

/// 当前版本摘要与历史版本入口。
class _ReleaseHeader extends StatelessWidget {
  const _ReleaseHeader({
    required this.group,
    required this.latest,
    required this.canPick,
    required this.onPick,
  });

  final ReleaseGroup group;
  final bool latest;
  final bool canPick;
  final VoidCallback onPick;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return AppCard(
      padding: const EdgeInsets.all(AppSpacing.md),
      child: Row(
        children: [
          TileIcon(
            icon: Icons.sell_outlined,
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
                Row(
                  children: [
                    Flexible(
                      child: Text(
                        group.tag.isEmpty ? '未命名版本' : group.tag,
                        softWrap: true,
                        style: AppText.rowTitle.copyWith(
                          color: palette.textPrimary,
                        ),
                      ),
                    ),
                    if (latest) ...[
                      const SizedBox(width: AppSpacing.sm),
                      StatusTag('最新', color: palette.brand),
                    ],
                  ],
                ),
                if (group.dateLabel.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: 3),
                    child: Text(
                      group.dateLabel,
                      style: AppText.tiny.copyWith(color: palette.textMuted),
                    ),
                  ),
              ],
            ),
          ),
          if (canPick) ...[
            const SizedBox(width: AppSpacing.sm),
            SizedBox(
              height: 40,
              child: SecondaryButton(
                label: '历史版本',
                height: 40,
                onPressed: onPick,
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// 版本选择弹层中的一行。
class _ReleaseOption extends StatelessWidget {
  const _ReleaseOption({
    required this.group,
    required this.latest,
    required this.selected,
    required this.onTap,
  });

  final ReleaseGroup group;
  final bool latest;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return AppCard(
      onTap: onTap,
      color: selected ? palette.brandTint : palette.surface,
      borderColor: selected ? palette.brand : palette.line,
      padding: const EdgeInsets.symmetric(
        horizontal: AppSpacing.md,
        vertical: AppSpacing.sm,
      ),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  group.tag.isEmpty ? '未命名版本' : group.tag,
                  softWrap: true,
                  style: AppText.body.copyWith(
                    color: selected ? palette.brand : palette.textPrimary,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                Text(
                  '${group.dateLabel} · ${group.assets.length} 个文件',
                  style: AppText.tiny.copyWith(color: palette.textMuted),
                ),
              ],
            ),
          ),
          if (latest) StatusTag('最新', color: palette.brand),
          if (selected)
            Padding(
              padding: const EdgeInsets.only(left: AppSpacing.sm),
              child: Icon(Icons.check_rounded, size: 18, color: palette.brand),
            ),
        ],
      ),
    );
  }
}
