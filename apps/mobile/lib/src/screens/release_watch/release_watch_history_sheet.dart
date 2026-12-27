/// 检查历史弹层：展示每次检查的时间与结果摘要。
library;

import 'package:flutter/material.dart';

import '../../models/release_watch.dart';
import '../../theme/app_theme.dart';
import '../../widgets/app_sheet.dart';
import '../../widgets/app_ui.dart';

/// 打开检查记录弹层；返回 `true` 表示用户主动关闭。
Future<bool> showReleaseWatchHistorySheet(
  BuildContext context, {
  required List<WatchCheckRecord> history,
}) async {
  final result = await showAppSheet<bool>(
    context,
    builder: (_) => _ReleaseWatchHistorySheet(history: history),
  );
  return result ?? false;
}

class _ReleaseWatchHistorySheet extends StatelessWidget {
  const _ReleaseWatchHistorySheet({required this.history});

  final List<WatchCheckRecord> history;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return AppSheetBody(
      scrollable: true,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          SheetHeader(
            title: '检查记录',
            description: '自动检查、下拉刷新与手动检查的时间都会保存在本地，最多 $releaseWatchHistoryLimit 条',
          ),
          if (history.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: AppSpacing.xl),
              child: Text(
                '还没有检查记录，下拉刷新或点击顶部「全部检查」即可开始记录。',
                textAlign: TextAlign.center,
                style: AppText.meta.copyWith(color: palette.textMuted),
              ),
            )
          else
            for (var i = 0; i < history.length; i++) ...[
              SheetOption(
                title: formatCheckTime(history[i].at),
                subtitle: _summary(history[i]),
                icon: history[i].failed > 0
                    ? Icons.error_outline_rounded
                    : Icons.check_circle_outline_rounded,
                trailing: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 96),
                  child: Text(
                    history[i].scope,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    textAlign: TextAlign.end,
                    style: AppText.tiny.copyWith(color: palette.textSubtle),
                  ),
                ),
              ),
              if (i < history.length - 1)
                Divider(
                  height: 1,
                  color: palette.line,
                ),
            ],
          const SizedBox(height: AppSpacing.md),
        ],
      ),
    );
  }

  static String _summary(WatchCheckRecord record) {
    final parts = <String>[
      '成功 ${record.checked}',
      if (record.failed > 0) '失败 ${record.failed}',
      if (record.newReleases > 0) '发现 ${record.newReleases} 条新版本',
    ];
    return parts.join(' · ');
  }
}

/// 把检查时间（UTC ISO 8601）转成带时分秒的本地文案。
String formatCheckTime(String raw) {
  final parsed = DateTime.tryParse(raw);
  if (parsed == null) return raw;
  final local = parsed.toLocal();
  String two(int value) => value.toString().padLeft(2, '0');
  final date = '${local.year}-${two(local.month)}-${two(local.day)}';
  final clock = '${two(local.hour)}:${two(local.minute)}:${two(local.second)}';
  return local.year == DateTime.now().year ? '${date.substring(5)} $clock' : '$date $clock';
}
