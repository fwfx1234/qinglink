/// 展示 Release 更新日志的底部弹层。
///
/// 有未读更新时列出所有新版本；没有未读时展示当前已记录的最后一个版本。
/// 正文按 Markdown 渲染（标题、列表、链接、代码块、表格），英文正文可
/// 按需点击「翻译为中文」（MyMemory 免费接口，失败如实提示）。
/// 关闭时返回 `true` 表示用户已查看，由调用方清除未读标记。
library;

import 'package:flutter/material.dart';
import 'package:flutter_markdown/flutter_markdown.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../models/release_watch.dart';
import '../../services/release_translator.dart';
import '../../theme/app_theme.dart';
import '../../utils/snackbar_extension.dart';
import '../../widgets/app_sheet.dart';
import '../../widgets/app_ui.dart';
import 'release_watch_format.dart';

/// 打开更新日志弹层。
Future<bool> showReleaseWatchNotesSheet(
  BuildContext context, {
  required WatchedRepo repo,
}) async {
  final result = await showAppSheet<bool>(
    context,
    builder: (_) => _ReleaseWatchNotesSheet(repo: repo),
  );
  return result ?? false;
}

class _ReleaseWatchNotesSheet extends StatelessWidget {
  const _ReleaseWatchNotesSheet({required this.repo});

  final WatchedRepo repo;

  @override
  Widget build(BuildContext context) {
    final hasUnread = repo.unreadReleases.isNotEmpty;
    final items = hasUnread
        ? repo.unreadReleases
        : [
            WatchedRelease(
              tag: repo.latestTag,
              title: repo.latestTitle,
              publishedAt: repo.latestPublishedAt,
              notes: repo.latestNotes,
              htmlUrl: repo.latestUrl,
            ),
          ];
    return AppSheetBody(
      scrollable: true,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SheetHeader(
            title: hasUnread ? '${repo.slug} 的新版本' : '${repo.slug} 最新版本',
            description: hasUnread
                ? '发现 ${repo.unreadReleases.length} 条更新，向下查看全部日志'
                : '当前记录版本：${repo.displayLatest}',
          ),
          for (final release in items) ...[
            _ReleaseNotesCard(release: release),
            const SizedBox(height: AppSpacing.md),
          ],
          PrimaryButton(
            label: hasUnread ? '已读并关闭' : '关闭',
            icon: Icons.check_rounded,
            expand: true,
            onPressed: () => Navigator.of(context).pop(true),
          ),
        ],
      ),
    );
  }
}

class _ReleaseNotesCard extends StatefulWidget {
  const _ReleaseNotesCard({required this.release});

  final WatchedRelease release;

  @override
  State<_ReleaseNotesCard> createState() => _ReleaseNotesCardState();
}

class _ReleaseNotesCardState extends State<_ReleaseNotesCard> {
  final _translator = ReleaseTranslator();
  String? _translated;
  bool _showTranslated = false;
  bool _translating = false;
  bool _disclosed = false;

  String get _notes => widget.release.notes.trim();

  Future<void> _onTranslatePressed() async {
    if (_translated != null) {
      setState(() => _showTranslated = !_showTranslated);
      return;
    }
    if (_translating) return;
    if (!_disclosed) {
      _disclosed = true;
      context.showInfoSnackBar('将把更新日志发送给 MyMemory 免费翻译服务，每日额度有限');
    }
    setState(() => _translating = true);
    try {
      final result = await _translator.translateToZh(_notes);
      if (!mounted) return;
      setState(() {
        _translated = result;
        _showTranslated = true;
      });
    } on ReleaseTranslationException catch (error) {
      if (mounted) context.showErrorSnackBar(error.message);
    } catch (_) {
      if (mounted) context.showErrorSnackBar('翻译失败，请稍后重试');
    } finally {
      if (mounted) setState(() => _translating = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final release = widget.release;
    final notes = _notes;
    final translated = _translated;
    final shown = _showTranslated && translated != null ? translated : notes;
    final canTranslate = notes.isNotEmpty &&
        (translated != null || ReleaseTranslator.looksEnglish(notes));
    return AppCard(
      radius: AppRadius.lg,
      padding: const EdgeInsets.all(AppMetrics.cardPadding),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  release.displayTitle,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.cardTitle.copyWith(color: palette.textPrimary),
                ),
              ),
              const SizedBox(width: AppSpacing.sm),
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: AppSpacing.sm,
                  vertical: 2,
                ),
                decoration: BoxDecoration(
                  color: palette.brandTint,
                  borderRadius: BorderRadius.circular(AppRadius.pill),
                ),
                child: Text(
                  release.tag,
                  style: AppText.tiny.copyWith(color: palette.brand),
                ),
              ),
            ],
          ),
          if (release.publishedAt.isNotEmpty) ...[
            const SizedBox(height: AppSpacing.xs),
            Text(
              '发布于 ${formatReleaseTime(release.publishedAt)}'
              '${release.prerelease ? ' · 预发布' : ''}',
              style: AppText.meta.copyWith(color: palette.textMuted),
            ),
          ],
          const SizedBox(height: AppSpacing.md),
          if (notes.isEmpty)
            Text(
              '这个版本没有填写更新说明。',
              style: AppText.body.copyWith(color: palette.textMuted),
            )
          else
            MarkdownBody(
              data: shown,
              selectable: true,
              styleSheet: _markdownStyle(context),
              onTapLink: (_, href, _) {
                if (href != null && href.isNotEmpty) {
                  _openUrl(context, href);
                }
              },
            ),
          if (_showTranslated && translated != null)
            Padding(
              padding: const EdgeInsets.only(top: AppSpacing.sm),
              child: Text(
                '由 MyMemory 免费翻译，仅供参考',
                style: AppText.meta.copyWith(color: palette.textSubtle),
              ),
            ),
          const SizedBox(height: AppSpacing.sm),
          Wrap(
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: AppSpacing.sm,
            children: [
              if (canTranslate)
                TextButton.icon(
                  onPressed: _translating ? null : _onTranslatePressed,
                  icon: _translating
                      ? SizedBox(
                          width: 14,
                          height: 14,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: palette.brand,
                          ),
                        )
                      : const Icon(Icons.translate_rounded, size: 16),
                  label: Text(
                    _translating
                        ? '翻译中…'
                        : translated == null
                            ? '翻译为中文'
                            : (_showTranslated ? '显示原文' : '显示译文'),
                  ),
                  style: TextButton.styleFrom(
                    padding: const EdgeInsets.symmetric(vertical: 4),
                  ),
                ),
              if (release.htmlUrl.isNotEmpty)
                TextButton.icon(
                  onPressed: () => _openUrl(context, release.htmlUrl),
                  icon: const Icon(Icons.open_in_new_rounded, size: 16),
                  label: const Text('在浏览器打开发布页'),
                  style: TextButton.styleFrom(
                    padding: const EdgeInsets.symmetric(vertical: 4),
                  ),
                ),
            ],
          ),
        ],
      ),
    );
  }

  MarkdownStyleSheet _markdownStyle(BuildContext context) {
    final palette = context.palette;
    final body = AppText.body.copyWith(color: palette.textPrimary);
    return MarkdownStyleSheet(
      p: body,
      pPadding: const EdgeInsets.only(bottom: AppSpacing.sm),
      h1: AppText.sectionTitle.copyWith(color: palette.textPrimary),
      h2: AppText.sectionTitle.copyWith(color: palette.textPrimary),
      h3: AppText.cardTitle.copyWith(color: palette.textPrimary),
      h4: AppText.cardTitle.copyWith(color: palette.textPrimary),
      h5: AppText.cardTitle.copyWith(color: palette.textPrimary),
      h6: AppText.cardTitle.copyWith(color: palette.textMuted),
      em: body.copyWith(fontStyle: FontStyle.italic),
      strong: body.copyWith(fontWeight: FontWeight.w700),
      a: body.copyWith(color: palette.brand),
      code: AppText.meta.copyWith(
        color: palette.textPrimary,
        backgroundColor: palette.surface2,
      ),
      codeblockDecoration: BoxDecoration(
        color: palette.surface2,
        borderRadius: BorderRadius.circular(AppRadius.sm),
      ),
      codeblockPadding: const EdgeInsets.all(AppSpacing.sm),
      blockquote: AppText.meta.copyWith(color: palette.textMuted),
      blockquoteDecoration: BoxDecoration(
        color: palette.surface2,
        border: Border(left: BorderSide(color: palette.brand, width: 3)),
      ),
      blockquotePadding: const EdgeInsets.all(AppSpacing.sm),
      listBullet: body,
      tableHead: AppText.meta.copyWith(
        color: palette.textPrimary,
        fontWeight: FontWeight.w600,
      ),
      tableBody: AppText.meta.copyWith(color: palette.textPrimary),
      tableBorder: TableBorder.all(color: palette.line, width: 0.5),
      blockSpacing: AppSpacing.sm,
    );
  }

  Future<void> _openUrl(BuildContext context, String url) async {
    final uri = Uri.tryParse(url);
    if (uri == null ||
        !(await canLaunchUrl(uri)) ||
        !(await launchUrl(uri, mode: LaunchMode.externalApplication))) {
      if (context.mounted) context.showErrorSnackBar('无法打开链接');
    }
  }
}
