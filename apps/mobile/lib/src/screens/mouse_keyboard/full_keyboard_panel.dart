/// 手机端完整虚拟键盘面板。
///
/// 与「输入文字」软键盘互补：这里每点一个键就向 PC 发送一次 `key_event`，
/// 适合 F1–F12、方向键、组合快捷键这类不适合走 IME 文本差的输入。
/// 所有按键统一走 `ShortcutMapper.compose` → `key_event`，不使用 `key_press`
/// （Windows 的 `key_press` 名称映射表缺少 F 键分支）。
library;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../services/shortcut_mapper.dart';
import '../../theme/app_theme.dart';
import '../../widgets/app_text_styles.dart';

/// 弹出完整键盘面板；[onSend] 收到形如 `Ctrl + C`、`F5` 的快捷键标签。
Future<void> showFullKeyboardSheet(
  BuildContext context, {
  required ValueChanged<String> onSend,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    builder: (_) => _FullKeyboardSheet(onSend: onSend),
  );
}

/// 控制页底部的全键盘入口按钮（48×48 图标按钮）。
class FullKeyboardEntryButton extends StatelessWidget {
  const FullKeyboardEntryButton({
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
      width: 48,
      child: Tooltip(
        message: '全键盘',
        child: IconButton(
          onPressed: enabled ? onPressed : null,
          icon: const Icon(Icons.keyboard_rounded, size: 20),
          color: palette.brand,
          style: IconButton.styleFrom(
            backgroundColor: palette.brandTint,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(AppRadius.md),
              side: BorderSide(color: palette.brand.withValues(alpha: 0.45)),
            ),
          ),
        ),
      ),
    );
  }
}

/// 一行按键及其说明标题。
class _KeyRow {
  const _KeyRow(this.title, this.keys);

  final String title;
  final List<String> keys;
}

/// 完整键盘面板本体。
class _FullKeyboardSheet extends StatefulWidget {
  const _FullKeyboardSheet({required this.onSend});

  final ValueChanged<String> onSend;

  @override
  State<_FullKeyboardSheet> createState() => _FullKeyboardSheetState();
}

class _FullKeyboardSheetState extends State<_FullKeyboardSheet> {
  /// 当前选中的修饰键；发送一次主键后清空（一次性组合）。
  final Set<String> _activeModifiers = <String>{};

  // Insert（HID 0x49）在 Windows 普通桌面注入层没有扫描码映射，会发送失败，
  // 所以这里不提供；其余键均已被服务端与注入层支持。
  static const List<_KeyRow> _rows = <_KeyRow>[
    _KeyRow('功能键', <String>[
      'Esc',
      'F1',
      'F2',
      'F3',
      'F4',
      'F5',
      'F6',
      'F7',
      'F8',
      'F9',
      'F10',
      'F11',
      'F12',
    ]),
    _KeyRow('数字与符号', <String>[
      '`',
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      '0',
      '-',
      '=',
      'Backspace',
    ]),
    _KeyRow('字母', <String>[
      'Tab',
      'Q',
      'W',
      'E',
      'R',
      'T',
      'Y',
      'U',
      'I',
      'O',
      'P',
      '[',
      ']',
      r'\',
    ]),
    _KeyRow('', <String>[
      'A',
      'S',
      'D',
      'F',
      'G',
      'H',
      'J',
      'K',
      'L',
      ';',
      "'",
      'Enter',
    ]),
    _KeyRow('', <String>[
      'Z',
      'X',
      'C',
      'V',
      'B',
      'N',
      'M',
      ',',
      '.',
      '/',
      'Space',
    ]),
    _KeyRow('导航与方向', <String>[
      'Home',
      'End',
      'PageUp',
      'PageDown',
      'Delete',
      '↑',
      '↓',
      '←',
      '→',
    ]),
    _KeyRow('修饰键', <String>['Ctrl', 'Shift', 'Alt', 'Win']),
  ];

  bool _isModifier(String label) =>
      ShortcutMapper.modifierLabels.contains(label);

  void _toggleModifier(String label) {
    HapticFeedback.selectionClick();
    setState(() {
      if (!_activeModifiers.remove(label)) _activeModifiers.add(label);
    });
  }

  void _pressKey(String label) {
    // 修饰键只切换状态，不能作为主键发送（服务端会把 `Ctrl` 这类标签判为无效）。
    if (_isModifier(label)) return;
    HapticFeedback.selectionClick();
    widget.onSend(ShortcutMapper.compose(_activeModifiers, label));
    if (_activeModifiers.isNotEmpty) {
      setState(_activeModifiers.clear);
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final combo = _activeModifiers.isEmpty
        ? '无'
        : ShortcutMapper.modifierLabels
            .where(_activeModifiers.contains)
            .join(' + ');

    return SizedBox(
      height: MediaQuery.sizeOf(context).height * 0.72,
      child: Container(
        decoration: BoxDecoration(
          color: palette.background,
          borderRadius: const BorderRadius.vertical(top: Radius.circular(20)),
        ),
        child: SafeArea(
          top: false,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(
                  AppSpacing.lg,
                  AppSpacing.md,
                  AppSpacing.md,
                  AppSpacing.sm,
                ),
                child: Row(
                  children: [
                    Icon(
                      Icons.keyboard_rounded,
                      size: 20,
                      color: palette.brand,
                    ),
                    const SizedBox(width: 8),
                    Text(
                      '全键盘',
                      style: AppText.sectionTitle.copyWith(
                        color: palette.textPrimary,
                      ),
                    ),
                    const Spacer(),
                    Text(
                      '组合：$combo',
                      style: AppText.meta.copyWith(color: palette.textMuted),
                    ),
                    IconButton(
                      onPressed: () => Navigator.of(context).pop(),
                      icon: const Icon(Icons.close_rounded),
                      color: palette.textMuted,
                      tooltip: '关闭',
                    ),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
                child: Text(
                  '先点修饰键再点主键发送组合键，发送后修饰键自动清除；Shift 可输入大写字母与符号。',
                  style: AppText.meta.copyWith(color: palette.textMuted),
                ),
              ),
              const SizedBox(height: AppSpacing.sm),
              Expanded(
                child: LayoutBuilder(
                  builder: (context, constraints) {
                    const spacing = 6.0;
                    const minKeyWidth = 44.0;
                    final columns =
                        ((constraints.maxWidth + spacing) /
                                (minKeyWidth + spacing))
                            .floor()
                            .clamp(4, 14);
                    final keyWidth =
                        (constraints.maxWidth - spacing * (columns - 1)) /
                        columns;
                    return SingleChildScrollView(
                      padding: const EdgeInsets.fromLTRB(
                        AppSpacing.md,
                        AppSpacing.sm,
                        AppSpacing.md,
                        AppSpacing.lg,
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          for (final row in _rows) ...[
                            if (row.title.isNotEmpty) ...[
                              Padding(
                                padding: const EdgeInsets.only(
                                  left: 4,
                                  bottom: 6,
                                ),
                                child: Text(
                                  row.title,
                                  style: AppText.meta.copyWith(
                                    color: palette.textMuted,
                                  ),
                                ),
                              ),
                            ],
                            Padding(
                              padding: const EdgeInsets.only(bottom: AppSpacing.md),
                              child: Wrap(
                                spacing: spacing,
                                runSpacing: spacing,
                                children: [
                                  for (final key in row.keys)
                                    SizedBox(
                                      width: keyWidth,
                                      height: 44,
                                      child: _keyButton(context, key),
                                    ),
                                ],
                              ),
                            ),
                          ],
                        ],
                      ),
                    );
                  },
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _keyButton(BuildContext context, String label) {
    final palette = context.palette;
    final modifier = _isModifier(label);
    final active = modifier && _activeModifiers.contains(label);
    final borderRadius = BorderRadius.circular(AppRadius.md);
    return Material(
      color: active ? palette.brand : palette.surface2,
      borderRadius: borderRadius,
      child: InkWell(
        onTap: () => modifier ? _toggleModifier(label) : _pressKey(label),
        borderRadius: borderRadius,
        child: Center(
          child: Text(
            label,
            textAlign: TextAlign.center,
            style: AppText.meta.copyWith(
              color: active ? Colors.white : palette.textPrimary,
              fontSize: label.length > 4 ? 11 : 13,
            ),
          ),
        ),
      ),
    );
  }
}
