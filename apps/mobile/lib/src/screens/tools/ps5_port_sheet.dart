/// PS5 端口配置弹层：elfldr 端口与手机本机服务端口。
///
/// 面板端口由内置常用端口目录与用户自定义入口统一探测，不在此处重复配置。
library;

import 'package:flutter/material.dart';

import '../../models/ps5_tools.dart';
import '../../theme/app_theme.dart';
import '../../widgets/app_sheet.dart';
import '../../widgets/app_ui.dart';

/// 打开端口配置弹层；返回保存后的配置，取消返回 `null`。
Future<Ps5ToolsConfig?> showPs5PortSheet(
  BuildContext context,
  Ps5ToolsConfig config,
) {
  final elfldr = TextEditingController(text: '${config.elfldrPort}');
  final local = TextEditingController(text: '${config.localPort}');
  return showAppSheet<Ps5ToolsConfig>(
    context,
    builder: (_) =>
        _PortSheetBody(config: config, elfldr: elfldr, local: local),
  );
}

class _PortSheetBody extends StatefulWidget {
  const _PortSheetBody({
    required this.config,
    required this.elfldr,
    required this.local,
  });

  final Ps5ToolsConfig config;
  final TextEditingController elfldr;
  final TextEditingController local;

  @override
  State<_PortSheetBody> createState() => _PortSheetBodyState();
}

class _PortSheetBodyState extends State<_PortSheetBody> {
  @override
  Widget build(BuildContext context) {
    return AppSheetBody(
      scrollable: true,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(child: Text('端口配置', style: AppText.cardTitle)),
              IconBtn(
                icon: Icons.close_rounded,
                tooltip: '关闭',
                onPressed: () => Navigator.of(context).maybePop(),
              ),
            ],
          ),
          const SizedBox(height: AppSpacing.md),
          Row(
            children: [
              Expanded(child: _portField('elfldr 端口', widget.elfldr)),
              const SizedBox(width: AppSpacing.md),
              Expanded(child: _portField('本机服务端口', widget.local)),
            ],
          ),
          const SizedBox(height: AppSpacing.lg),
          PrimaryButton(label: '保存', expand: true, onPressed: _save),
        ],
      ),
    );
  }

  Widget _portField(String label, TextEditingController controller) {
    final palette = context.palette;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: AppText.meta.copyWith(color: palette.textMuted)),
        const SizedBox(height: AppSpacing.xs),
        SizedBox(
          height: 48,
          child: TextField(
            controller: controller,
            keyboardType: TextInputType.number,
            decoration: InputDecoration(
              filled: true,
              fillColor: palette.surface2,
              contentPadding: const EdgeInsets.symmetric(
                horizontal: AppSpacing.md,
              ),
              enabledBorder: OutlineInputBorder(
                borderSide: BorderSide(color: palette.lineStrong),
                borderRadius: BorderRadius.circular(AppRadius.sm),
              ),
              focusedBorder: OutlineInputBorder(
                borderSide: BorderSide(color: palette.brand),
                borderRadius: BorderRadius.circular(AppRadius.sm),
              ),
            ),
            style: AppText.body.copyWith(color: palette.textPrimary),
          ),
        ),
      ],
    );
  }

  void _save() {
    int parse(TextEditingController controller, int fallback) {
      final value = int.tryParse(controller.text.trim());
      return value != null && value > 0 && value <= 65535 ? value : fallback;
    }

    Navigator.of(context).pop(
      widget.config.copyWith(
        elfldrPort: parse(widget.elfldr, widget.config.elfldrPort),
        localPort: parse(widget.local, widget.config.localPort),
      ),
    );
  }
}
