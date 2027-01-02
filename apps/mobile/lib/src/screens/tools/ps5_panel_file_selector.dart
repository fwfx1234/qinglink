/// WebView 文件上传选择器：把应用私有「已下载」payload 与手机文件交给面板上传。
///
/// Android WebView 的系统文件选择器看不到应用私有目录，因此接管
/// `onShowFileSelector`，优先提供已下载文件列表，并兜底调起系统文件选择器。
/// 取消时必须返回空列表，以释放 WebView 的 ValueCallback，否则文件输入框会卡死。
library;

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';

import '../../models/github_downloads.dart';
import '../../providers/downloaded_files_provider.dart';
import '../../theme/app_theme.dart';
import '../../widgets/app_sheet.dart';
import '../../widgets/app_ui.dart';

/// 弹层结果：直接返回文件 URI，或转调系统文件选择器。
class _SheetResult {
  const _SheetResult(this.uris, {this.openPhonePicker = false});

  final List<String> uris;
  final bool openPhonePicker;
}

/// 响应 WebView 的文件选择请求，返回可供 WebView 读取的文件 URI 列表。
Future<List<String>> pickFilesForWebView({
  required BuildContext context,
  required WidgetRef ref,
  required FileSelectorParams params,
}) async {
  final allowMultiple = params.mode == FileSelectorMode.openMultiple;
  final files =
      ref.read(downloadedFilesProvider).valueOrNull ?? const <DownloadedFile>[];

  final result = await showAppSheet<_SheetResult>(
    context,
    builder: (_) => _PanelFilePickerSheet(
      files: files,
      allowMultiple: allowMultiple,
    ),
  );
  if (result == null) return const [];
  if (!result.openPhonePicker) return result.uris;

  try {
    final picked = await FilePicker.pickFiles(type: FileType.any);
    final chosen = allowMultiple ? picked : picked.take(1);
    return [
      for (final item in chosen)
        if (item.path != null && item.path!.isNotEmpty)
          _toWebViewUri(item.path!),
    ];
  } catch (_) {
    return const [];
  }
}

/// 把本地路径转换为 WebView `filePathCallback` 可识别的 URI。
String _toWebViewUri(String path) {
  if (path.startsWith('content://') || path.startsWith('file://')) return path;
  return Uri.file(path).toString();
}

/// 上传文件来源选择弹层。
class _PanelFilePickerSheet extends ConsumerStatefulWidget {
  const _PanelFilePickerSheet({
    required this.files,
    required this.allowMultiple,
  });

  final List<DownloadedFile> files;
  final bool allowMultiple;

  @override
  ConsumerState<_PanelFilePickerSheet> createState() =>
      _PanelFilePickerSheetState();
}

class _PanelFilePickerSheetState extends ConsumerState<_PanelFilePickerSheet> {
  final _selected = <String>[];

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final files = ref.watch(downloadedFilesProvider).valueOrNull ??
        widget.files;
    return ConstrainedBox(
      constraints: BoxConstraints(
        maxHeight: MediaQuery.sizeOf(context).height * 0.72,
      ),
      child: AppSheetBody(
        scrollable: true,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SheetHeader(
              title: '选择上传文件',
              trailing: IconBtn(
                icon: Icons.close_rounded,
                tooltip: '取消',
                onPressed: () => Navigator.of(context).pop(),
              ),
            ),
            SheetOption(
              title: '手机文件',
              icon: Icons.folder_open_rounded,
              subtitle: '从手机存储选择',
              onTap: () => Navigator.of(context).pop(
                const _SheetResult([], openPhonePicker: true),
              ),
            ),
            const Divider(height: AppSpacing.lg),
            if (files.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(
                  vertical: AppSpacing.lg,
                ),
                child: Text(
                  '暂无已下载文件',
                  textAlign: TextAlign.center,
                  style: AppText.meta.copyWith(color: palette.textMuted),
                ),
              )
            else
              for (final file in files) _fileOption(file),
            if (widget.allowMultiple && _selected.isNotEmpty) ...[
              const SizedBox(height: AppSpacing.md),
              PrimaryButton(
                label: '确认（${_selected.length}）',
                expand: true,
                onPressed: () => Navigator.of(context).pop(
                  _SheetResult([for (final path in _selected) _toWebViewUri(path)]),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _fileOption(DownloadedFile file) {
    final selected = _selected.contains(file.path);
    return SheetOption(
      title: file.fileName,
      subtitle: formatBytes(file.sizeBytes),
      trailing: selected
          ? Icon(Icons.check_circle_rounded, color: context.palette.brand)
          : null,
      onTap: () => _pick(file),
    );
  }

  void _pick(DownloadedFile file) {
    if (!widget.allowMultiple) {
      Navigator.of(context).pop(_SheetResult([_toWebViewUri(file.path)]));
      return;
    }
    setState(() {
      if (_selected.contains(file.path)) {
        _selected.remove(file.path);
      } else {
        _selected.add(file.path);
      }
    });
  }
}
