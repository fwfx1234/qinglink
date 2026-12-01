import 'package:flutter/material.dart';

import '../../theme/app_theme.dart';
import '../../widgets/app_text_styles.dart';

/// 打开远程软键盘面板的主按钮（控制页底部「输入文字」，品牌浅底 + 品牌描边）。
///
/// 面板内容由 KeyboardSheetPresenter / KeyboardInputSheet 负责，本类只转发点击。
class KeyboardEntryButton extends StatelessWidget {
  const KeyboardEntryButton({
    super.key,
    required this.enabled,
    required this.onPressed,
  });

  final bool enabled;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return SizedBox(
      height: 48,
      width: double.infinity,
      child: Tooltip(
        message: '输入文字',
        child: OutlinedButton.icon(
          onPressed: enabled ? onPressed : null,
          icon: const Icon(Icons.keyboard_outlined, size: 18),
          label: Text(
            '输入文字',
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: AppText.body.copyWith(color: palette.brand),
          ),
          style: OutlinedButton.styleFrom(
            foregroundColor: palette.brand,
            backgroundColor: palette.brandTint,
            side: BorderSide(color: palette.brand.withValues(alpha: 0.45)),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(AppRadius.md),
            ),
          ),
        ),
      ),
    );
  }
}
