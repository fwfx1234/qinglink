/// GitHub 仓库链接规范化与 Release 数据解析。
///
/// 支持 GitHub REST API 的 JSON 数组与 `releases.atom` 订阅源两种格式；
/// 后者在国内往往比 `api.github.com` 更易连通，作为 API 失败时的兜底通道。
/// Atom 是固定结构的 XML，这里用定向正则提取字段，避免引入额外 XML 依赖。
library;

import 'dart:convert';

import '../models/release_watch.dart';

/// 从用户输入中解析出的 GitHub 仓库目标。
class GithubRepoTarget {
  const GithubRepoTarget(this.owner, this.repo);

  final String owner;
  final String repo;

  String get slug => '$owner/$repo';

  /// Releases API 路径（不含域名，便于拼接直连或代理前缀）。
  String get apiReleasesPath =>
      '/repos/$owner/$repo/releases?per_page=10';

  /// Releases Atom 路径（不含域名）。
  String get atomPath => '/$owner/$repo/releases.atom';

  /// GitHub 发布页地址。
  String get htmlUrl => 'https://github.com/$owner/$repo/releases';
}

/// 合法的所有者 / 仓库名片段：字母、数字、`_`、`.`、`-`。
final RegExp _segment = RegExp(r'^[A-Za-z0-9_][A-Za-z0-9_.-]*$');

/// 解析用户粘贴的 GitHub 链接或 `owner/repo` 简写。
///
/// 接受：完整仓库主页、`/releases`、`/releases/tag/...`、`releases.atom`、
/// 带 `www.` 或省略协议的链接，以及 `owner/repo`。
/// 非法输入返回 `null`，由界面给出格式提示。
GithubRepoTarget? parseGithubRepoTarget(String raw) {
  var input = raw.trim();
  if (input.isEmpty) return null;
  input = input.replaceFirst(RegExp(r'\.git$'), '');
  input = input.replaceFirst(RegExp(r'/+$'), '');
  input = input.replaceFirst(RegExp(r'^https?://', caseSensitive: false), '');
  input = input.replaceFirst(RegExp(r'^www\.'), '');

  String? owner;
  String? repo;
  if (input.startsWith('github.com/')) {
    final parts = input.substring('github.com/'.length).split('/');
    if (parts.length >= 2) {
      owner = parts[0];
      repo = parts[1];
    }
  } else {
    final parts = input.split('/');
    if (parts.length == 2) {
      owner = parts[0];
      repo = parts[1];
    }
  }
  if (owner == null || repo == null) return null;
  if (!_segment.hasMatch(owner) || !_segment.hasMatch(repo)) return null;
  if (owner == '.' || owner == '..' || repo == '.' || repo == '..') {
    return null;
  }
  return GithubRepoTarget(owner, repo);
}

/// 解析 GitHub / Gitee 风格的 Release JSON 数组。
///
/// 跳过草稿，保留预发布（界面会标注），按发布时间倒序，最多返回 10 条。
List<WatchedRelease> parseReleaseJson(String body) {
  final decoded = jsonDecode(body);
  if (decoded is! List) throw FormatException('Release 响应不是数组');
  final result = <WatchedRelease>[];
  for (final item in decoded) {
    if (item is! Map<String, Object?>) continue;
    if (item['draft'] == true) continue;
    final tag = (item['tag_name'] as String? ?? '').trim();
    if (tag.isEmpty) continue;
    final htmlUrl = item['html_url'] as String? ?? '';
    result.add(
      WatchedRelease(
        tag: tag,
        title: (item['name'] as String? ?? '').trim(),
        publishedAt: (item['published_at'] as String? ?? '').trim(),
        notes: (item['body'] as String? ?? '').trim(),
        htmlUrl: htmlUrl,
        prerelease: item['prerelease'] == true,
      ),
    );
    if (result.length >= 10) break;
  }
  result.sort((a, b) => compareReleaseTime(b.publishedAt, a.publishedAt));
  return result;
}

/// 解析 `releases.atom`：`<entry>` 中取 tag、时间、发布页与 HTML 正文。
List<WatchedRelease> parseReleaseAtom(
  String body, {
  String fallbackUrl = '',
}) {
  final result = <WatchedRelease>[];
  final entryPattern = RegExp(
    r'<entry\b[^>]*>(.*?)</entry>',
    dotAll: true,
    caseSensitive: false,
  );
  for (final match in entryPattern.allMatches(body)) {
    final entry = match.group(1) ?? '';
    final title = _decodeXmlText(_extractTag(entry, 'title'));
    final updated = _decodeXmlText(_extractTag(entry, 'updated'));
    final href = _extractAlternateLink(entry);
    // Atom 的 <content type="html"> 整体被 XML 转义，先解一层实体再做标签剥离。
    final content = stripHtmlTags(_decodeXmlText(_extractTag(entry, 'content')));
    var tag = '';
    final tagMatch = RegExp(r'/releases/tag/([^"?#<]+)').firstMatch(href);
    if (tagMatch != null) {
      tag = Uri.decodeComponent(tagMatch.group(1) ?? '');
    }
    if (tag.isEmpty) tag = title;
    if (tag.isEmpty) continue;
    result.add(
      WatchedRelease(
        tag: tag,
        title: title,
        publishedAt: updated,
        notes: content.trim(),
        htmlUrl: href.isNotEmpty ? href : fallbackUrl,
        prerelease: false,
      ),
    );
    if (result.length >= 10) break;
  }
  if (result.isEmpty && body.contains('<feed')) {
    throw const FormatException('Atom 订阅源没有可解析的 Release');
  }
  result.sort((a, b) => compareReleaseTime(b.publishedAt, a.publishedAt));
  return result;
}

/// 比较两个 ISO 8601 发布时间；无法解析的字符串退回字典序。
int compareReleaseTime(String a, String b) {
  if (a == b) return 0;
  final left = DateTime.tryParse(a);
  final right = DateTime.tryParse(b);
  if (left != null && right != null) return left.compareTo(right);
  return a.compareTo(b);
}

/// 提取 XML 标签内容（允许带属性，如 `<content type="html">`）。
String _extractTag(String xml, String name) {
  final pattern = RegExp(
    r'<' + name + r'\b[^>]*>(.*?)</' + name + r'>',
    dotAll: true,
    caseSensitive: false,
  );
  final match = pattern.firstMatch(xml);
  return match?.group(1) ?? '';
}

/// 提取 Atom `<link rel="alternate" href="..."/>` 的发布页地址。
String _extractAlternateLink(String entry) {
  final links = RegExp(r'<link\b[^>]*>', caseSensitive: false)
      .allMatches(entry);
  for (final link in links) {
    final raw = link.group(0) ?? '';
    if (!raw.contains('rel="alternate"')) continue;
    final href = RegExp(r'href="([^"]+)"').firstMatch(raw)?.group(1);
    if (href != null && href.isNotEmpty) return href;
  }
  return '';
}

/// 解码常见 XML / HTML 实体。
String _decodeXmlText(String raw) {
  return raw
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"')
      .replaceAll('&apos;', "'")
      .replaceAll('&#39;', "'")
      .replaceAll('&nbsp;', ' ')
      .replaceAll('&amp;', '&');
}

/// 把 Release 正文的 HTML 片段转成适合手机阅读的纯文本。
String stripHtmlTags(String html) {
  var text = html
      .replaceAll(RegExp(r'<(script|style)\b[^>]*>.*?</\1>',
          dotAll: true, caseSensitive: false), '')
      .replaceAll(RegExp(r'<br\s*/?>', caseSensitive: false), '\n')
      .replaceAll(RegExp(r'</(p|div|li|h[1-6]|tr|pre)>',
          caseSensitive: false), '\n')
      .replaceAll(RegExp(r'<li\b[^>]*>', caseSensitive: false), '• ')
      .replaceAll(RegExp(r'<[^>]+>'), '');
  text = _decodeXmlText(text);
  text = text.replaceAllMapped(RegExp(r'&#(\d+);'), (match) {
    final code = int.tryParse(match.group(1) ?? '');
    return code == null ? match.group(0) ?? '' : String.fromCharCode(code);
  });
  // 压缩连续空行，保留 Markdown 段落结构。
  return text
      .replaceAll(RegExp(r'[ \t]+\n'), '\n')
      .replaceAll(RegExp(r'\n{3,}'), '\n\n')
      .trim();
}
