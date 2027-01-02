/// 发送 payload 独立页：单列表 + 手机文件导入 + 贴底主操作。
///
/// 来源为「仓库与下载」保存到手机的文件或手机其他来源文件；
/// 仅通过 9021 elfldr 内存执行，发送前二次确认。
library;

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../models/github_downloads.dart';
import '../../models/ps5_tools.dart';
import '../../providers/downloaded_files_provider.dart';
import '../../providers/ps5_tools_provider.dart';
import '../../services/github_download_service.dart';
import '../../services/ps5_payload_service.dart';
import '../../theme/app_theme.dart';
import '../../utils/app_dialogs.dart';
import '../../utils/save_downloaded_file.dart';
import '../../utils/snackbar_extension.dart';
import '../../widgets/app_ui.dart';
import '../common/sub_page_widgets.dart';
import 'ps5_send_tiles.dart';

/// 发送 payload 页面。
class Ps5SendScreen extends ConsumerStatefulWidget {
  const Ps5SendScreen({super.key});

  @override
  ConsumerState<Ps5SendScreen> createState() => _Ps5SendScreenState();
}

class _Ps5SendScreenState extends ConsumerState<Ps5SendScreen> {
  String? _selectedName;
  bool _busy = false;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final config =
        ref.watch(ps5ToolsConfigProvider).valueOrNull ?? const Ps5ToolsConfig();
    final files = ref.watch(downloadedFilesProvider).valueOrNull ?? const [];
    final selected = files
        .where((item) => item.fileName == _selectedName)
        .firstOrNull;
    final canAct = config.hasHost && selected != null && !_busy;

    return Scaffold(
      backgroundColor: palette.background,
      body: SafeArea(
        bottom: false,
        child: Column(
          children: [
            Expanded(
              child: ListView(
                padding: const EdgeInsets.fromLTRB(
                  AppMetrics.pagePadding,
                  0,
                  AppMetrics.pagePadding,
                  AppSpacing.lg,
                ),
                children: [
                  const SubTopBar(title: '发送 payload'),
                  StatusStrip(
                    title:
                        'PS5 · ${config.hasHost ? config.selectedHostIp : '未选择主机'}',
                    online: config.hasHost,
                  ),
                  const SizedBox(height: AppSpacing.md),
                  PrimaryButton(
                    label: '＋ 手机文件',
                    icon: Icons.folder_open_rounded,
                    height: 48,
                    expand: true,
                    busy: _busy,
                    onPressed: _busy ? null : _pickFiles,
                  ),
                  const SizedBox(height: AppSpacing.lg),
                  SectionHeading(title: '已下载（${files.length}）'),
                  if (files.isEmpty)
                    const EmptyState(
                      icon: Icons.folder_open_rounded,
                      title: '暂无已下载文件',
                    )
                  else
                    for (final file in files) ...[
                      Ps5SendFileTile(
                        file: file,
                        selected: _selectedName == file.fileName,
                        onSelect: () =>
                            setState(() => _selectedName = file.fileName),
                        onSave: () => _save(file),
                        onDelete: () => _delete(file),
                      ),
                      const SizedBox(height: AppSpacing.md),
                    ],
                ],
              ),
            ),
            SafeArea(
              top: false,
              child: Container(
                padding: const EdgeInsets.fromLTRB(
                  AppMetrics.pagePadding,
                  AppSpacing.sm,
                  AppMetrics.pagePadding,
                  AppSpacing.md,
                ),
                decoration: BoxDecoration(
                  color: palette.background,
                  border: Border(top: BorderSide(color: palette.line)),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (selected != null)
                      Padding(
                        padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                        child: Text(
                          selected.fileName,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: AppText.meta.copyWith(
                            color: palette.textMuted,
                          ),
                        ),
                      ),
                    PrimaryButton(
                      label: '发到 elfldr',
                      icon: Icons.bolt_rounded,
                      height: 52,
                      expand: true,
                      onPressed: canAct ? () => _send(config, selected) : null,
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _pickFiles() async {
    try {
      final pickedFiles = await FilePicker.pickFiles(type: FileType.any);
      if (pickedFiles.isEmpty || !mounted) return;
      setState(() => _busy = true);
      DownloadedFile? first;
      for (final picked in pickedFiles) {
        final path = picked.path;
        if (path == null) continue;
        final file = await GithubDownloadService.importLocalFile(
          path: path,
          fileName: picked.name,
        );
        await ref.read(downloadedFilesProvider.notifier).add(file);
        first ??= file;
      }
      final imported = first;
      if (imported != null && mounted) {
        setState(() => _selectedName = imported.fileName);
        context.showSuccessSnackBar('已导入 ${pickedFiles.length} 个文件');
      }
    } catch (error) {
      if (mounted) context.showErrorSnackBar('导入失败：$error');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _send(Ps5ToolsConfig config, DownloadedFile file) async {
    final ok = await showConfirmDialog(
      context,
      title: '发到 elfldr',
      message: '仅本次运行、不落盘，确认发送 ${file.fileName}？',
      confirmLabel: '发送',
    );
    if (!ok || !mounted) return;
    setState(() => _busy = true);
    try {
      await Ps5PayloadService.sendToElfldr(
        hostIp: config.selectedHostIp,
        port: config.elfldrPort,
        file: file,
      );
      if (mounted) context.showSuccessSnackBar('已发送到 elfldr');
    } catch (error) {
      if (mounted) context.showErrorSnackBar('发送失败：$error');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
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
    if (!ok) return;
    await ref.read(downloadedFilesProvider.notifier).remove(file);
    if (_selectedName == file.fileName && mounted) {
      setState(() => _selectedName = null);
    }
  }
}
