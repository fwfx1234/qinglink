/// 添加 GitHub 仓库观察的底部弹层。
///
/// 输入时实时规范化链接并预览 `owner/repo`；只有解析通过才允许提交。
library;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../services/github_release_parser.dart';
import '../../theme/app_theme.dart';
import '../../widgets/app_sheet.dart';
import '../../widgets/app_ui.dart';

/// 打开添加弹层；返回用户填写的原始输入，取消返回 `null`。
Future<String?> showReleaseWatchAddSheet(BuildContext context) {
  return showAppSheet<String>(
    context,
    builder: (_) => const _ReleaseWatchAddSheet(),
  );
}

class _ReleaseWatchAddSheet extends StatefulWidget {
  const _ReleaseWatchAddSheet();

  @override
  State<_ReleaseWatchAddSheet> createState() => _ReleaseWatchAddSheetState();
}

class _ReleaseWatchAddSheetState extends State<_ReleaseWatchAddSheet> {
  final _controller = TextEditingController();
  final _focus = FocusNode();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _focus.requestFocus());
  }

  @override
  void dispose() {
    _controller.dispose();
    _focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final target = parseGithubRepoTarget(_controller.text);
    final hasInput = _controller.text.trim().isNotEmpty;
    return AppSheetBody(
      scrollable: true,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SheetHeader(
            title: '添加 GitHub 仓库',
            description: '粘贴仓库主页或 Releases 链接，自动监测新版本',
          ),
          TextField(
            controller: _controller,
            focusNode: _focus,
            keyboardType: TextInputType.url,
            autofillHints: const [AutofillHints.url],
            inputFormatters: [
              FilteringTextInputFormatter.deny(RegExp(r'\s')),
            ],
            onChanged: (_) => setState(() {}),
            onSubmitted: target == null ? null : (_) => _submit(target.slug),
            decoration: InputDecoration(
              hintText: 'https://github.com/owner/repo',
              prefixIcon: const Icon(Icons.link_rounded, size: 20),
              contentPadding: const EdgeInsets.symmetric(
                horizontal: AppSpacing.md,
                vertical: AppSpacing.md,
              ),
            ),
          ),
          const SizedBox(height: AppSpacing.sm),
          Text(
            target == null
                ? (hasInput
                    ? '链接格式不对，支持完整 GitHub 链接或 owner/repo'
                    : '也可以直接填 owner/repo，例如 flutter/flutter')
                : '识别结果：${target.slug}',
            style: AppText.meta.copyWith(
              color: target == null
                  ? (hasInput ? palette.danger : palette.textMuted)
                  : palette.brand,
            ),
          ),
          const SizedBox(height: AppSpacing.md),
          Row(
            children: [
              Text(
                '试一试：',
                style: AppText.meta.copyWith(color: palette.textSubtle),
              ),
              const SizedBox(width: AppSpacing.xs),
              ActionChip(
                label: const Text('flutter/flutter'),
                visualDensity: VisualDensity.compact,
                onPressed: () {
                  _controller.text = 'https://github.com/flutter/flutter';
                  setState(() {});
                },
              ),
            ],
          ),
          const SizedBox(height: AppSpacing.lg),
          PrimaryButton(
            label: '添加并获取最新版本',
            icon: Icons.add_rounded,
            expand: true,
            onPressed: target == null ? null : () => _submit(target.slug),
          ),
        ],
      ),
    );
  }

  void _submit(String value) => Navigator.of(context).pop(value);
}
