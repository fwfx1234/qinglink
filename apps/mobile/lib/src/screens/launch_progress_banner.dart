/// 启动进度条：钉在主壳底部、所有页签上方，持续展示当前启动任务与已等待秒数。
///
/// 进度事实来自 `launchFeedbackProvider`；本组件只负责渲染，不持有计时器。
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../providers/launch_feedback.dart';
import '../theme/app_theme.dart';
import '../widgets/app_text_styles.dart';

class LaunchProgressBanner extends ConsumerWidget {
  const LaunchProgressBanner({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = ref.watch(launchFeedbackProvider);
    final progress = state.progress;
    if (progress == null) return const SizedBox.shrink();
    final palette = context.palette;
    final nowMs = state.tick > 0
        ? state.tick
        : DateTime.now().millisecondsSinceEpoch;
    final elapsedMs = (nowMs - progress.startedAt.millisecondsSinceEpoch).clamp(
      0,
      1 << 31,
    ).toInt();
    final seconds = elapsedMs ~/ 1000;
    final fraction = (elapsedMs / (progress.timeoutSeconds * 1000))
        .clamp(0.0, 1.0)
        .toDouble();
    final label = progress.phase == LaunchPhase.steam
        ? 'Steam 正在启动「${progress.name}」… $seconds 秒 / ${progress.timeoutSeconds} 秒'
        : '正在启动「${progress.name}」… $seconds 秒 / ${progress.timeoutSeconds} 秒';

    return Material(
      color: palette.surface,
      elevation: 6,
      shadowColor: palette.shadow,
      borderRadius: BorderRadius.circular(AppRadius.md),
      child: Container(
        padding: const EdgeInsets.fromLTRB(
          AppSpacing.md,
          AppSpacing.sm + 2,
          AppSpacing.md,
          AppSpacing.sm + 2,
        ),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(AppRadius.md),
          border: Border.all(color: palette.line),
        ),
        child: Row(
          children: [
            SizedBox(
              width: 18,
              height: 18,
              child: CircularProgressIndicator(
                strokeWidth: 2,
                color: palette.brand,
                backgroundColor: palette.surface3,
              ),
            ),
            const SizedBox(width: AppSpacing.sm + 2),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    label,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: AppText.body.copyWith(color: palette.textPrimary),
                  ),
                  const SizedBox(height: 6),
                  ClipRRect(
                    borderRadius: BorderRadius.circular(2),
                    child: LinearProgressIndicator(
                      value: fraction,
                      minHeight: 3,
                      backgroundColor: palette.surface3,
                      color: palette.brand,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
