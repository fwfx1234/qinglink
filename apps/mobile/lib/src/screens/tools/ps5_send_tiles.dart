/// 发送 payload 页的文件选择项。
library;

import 'package:flutter/material.dart';

import '../../models/github_downloads.dart';
import '../../theme/app_theme.dart';
import '../../widgets/app_ui.dart';

/// 可选文件项：点击选择，右侧可删除。
class Ps5SendFileTile extends StatelessWidget {
  const Ps5SendFileTile({
    super.key,
    required this.file,
    required this.selected,
    required this.onSelect,
    required this.onSave,
    required this.onDelete,
  });

  final DownloadedFile file;
  final bool selected;
  final VoidCallback onSelect;
  final VoidCallback onSave;
  final VoidCallback onDelete;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return AppCard(
      onTap: onSelect,
      padding: const EdgeInsets.symmetric(
        horizontal: AppSpacing.md,
        vertical: AppSpacing.md,
      ),
      child: Row(
        children: [
          Icon(
            selected
                ? Icons.check_circle_rounded
                : Icons.radio_button_unchecked_rounded,
            size: 22,
            color: selected ? palette.brand : palette.textSubtle,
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
