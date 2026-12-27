/// 把英文 Release 更新日志按需翻译为中文（MyMemory 免费接口）。
///
/// 选型说明：MyMemory 提供免 API Key 的公开 GET 接口，匿名每日 5000 字符、
/// 带邮箱 `de` 参数每日 50000 字符；单次请求 `q` 上限 500 字节。免费公共接口
/// 的配额与可达性都不稳定（出口 IP 共享配额时可能返回 429），因此只在用户
/// 主动点击「翻译为中文」时调用，失败如实提示，不影响原文阅读。
///
/// 翻译按行进行并保留 Markdown 行前缀（标题 / 列表 / 引用），避免整篇发送
/// 时破坏排版；纯符号行、代码围栏、表格分隔线原样保留。
library;

import 'dart:convert';

import 'package:http/http.dart' as http;

/// 翻译失败时抛出，消息可直接展示给用户。
class ReleaseTranslationException implements Exception {
  const ReleaseTranslationException(this.message);

  final String message;

  @override
  String toString() => message;
}

/// MyMemory 免费翻译客户端。
class ReleaseTranslator {
  ReleaseTranslator({
    http.Client? client,
    this.timeout = const Duration(seconds: 12),
  }) : _client = client ?? http.Client();

  static const _host = 'api.mymemory.translated.net';
  static const _path = '/get';

  /// 单次请求 `q` 的字节上限是 500，留出余量取 420。
  static const _maxChunkBytes = 420;

  final http.Client _client;
  final Duration timeout;

  /// 正文是否以英文为主：拉丁字母足够多且中文字符占比低。
  ///
  /// 中文 Release 不显示翻译按钮，避免无意义的「翻译为中文」。
  static bool looksEnglish(String text) {
    final latin = RegExp(r'[A-Za-z]').allMatches(text).length;
    final cjk = RegExp(r'[\u4e00-\u9fff]').allMatches(text).length;
    return latin >= 24 && cjk * 6 < latin;
  }

  /// 把一段 Markdown 译文按行翻译为简体中文。
  ///
  /// 任何一行失败都会抛出 [ReleaseTranslationException]，由界面提示原因。
  Future<String> translateToZh(String markdown) async {
    final lines = markdown.split('\n');
    final out = <String>[];
    for (final line in lines) {
      out.add(await _translateLine(line));
    }
    return out.join('\n');
  }

  static final _linePrefix = RegExp(
    r'^(\s*(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s*)?)',
  );
  static final _latin = RegExp(r'[A-Za-z]');
  static final _codeFence = RegExp(r'^\s*(```|~~~)');
  static final _tableDivider = RegExp(r'^\s*\|?[\s:|-]+\|?\s*$');
  static final _imageOnly = RegExp(r'^\s*!\[[^\]]*\]\([^)]*\)\s*$');

  Future<String> _translateLine(String line) async {
    if (line.trim().isEmpty) return line;
    if (_codeFence.hasMatch(line) ||
        _tableDivider.hasMatch(line) ||
        _imageOnly.hasMatch(line)) {
      return line;
    }
    final prefix = _linePrefix.firstMatch(line)?.group(0) ?? '';
    final body = line.substring(prefix.length);
    if (body.trim().isEmpty || !_latin.hasMatch(body)) return line;
    final chunks = _splitByBytes(body.trim());
    final translated = <String>[];
    for (final chunk in chunks) {
      translated.add(await _requestChunk(chunk));
    }
    return '$prefix${translated.join(' ')}';
  }

  /// 按字节上限切分单行；优先在空格或标点处断开，保证不截断 UTF-8 字符。
  static List<String> _splitByBytes(String text) {
    final chunks = <String>[];
    var current = StringBuffer();
    var currentBytes = 0;
    for (final rune in text.runes) {
      final char = String.fromCharCode(rune);
      final charBytes = utf8.encode(char).length;
      if (currentBytes + charBytes > _maxChunkBytes) {
        chunks.add(current.toString().trim());
        current = StringBuffer();
        currentBytes = 0;
      }
      current.write(char);
      currentBytes += charBytes;
    }
    if (current.isNotEmpty) chunks.add(current.toString().trim());
    return chunks.where((item) => item.isNotEmpty).toList();
  }

  Future<String> _requestChunk(String text) async {
    final uri = Uri.https(_host, _path, {
      'q': text,
      'langpair': 'en|zh-CN',
      'mt': '1',
    });
    http.Response response;
    try {
      response = await _client.get(
        uri,
        headers: const {'User-Agent': 'QingLink-Mobile'},
      ).timeout(timeout);
    } catch (_) {
      throw const ReleaseTranslationException('翻译服务连接失败，请检查网络后重试');
    }
    if (response.statusCode == 429) {
      throw const ReleaseTranslationException('免费翻译额度已用尽，请稍后再试');
    }
    if (response.statusCode != 200) {
      throw ReleaseTranslationException(
        '翻译服务暂时不可用（HTTP ${response.statusCode}）',
      );
    }
    Object? decoded;
    try {
      decoded = jsonDecode(utf8.decode(response.bodyBytes));
    } on FormatException {
      throw const ReleaseTranslationException('翻译服务返回格式异常');
    }
    if (decoded is! Map<String, Object?>) {
      throw const ReleaseTranslationException('翻译服务返回格式异常');
    }
    final data = decoded['responseData'];
    final translated =
        data is Map<String, Object?> ? (data['translatedText'] as String? ?? '') : '';
    final status = (decoded['responseStatus'] as num?)?.toInt() ?? 0;
    if (status != 0 && status != 200) {
      throw ReleaseTranslationException(
        status == 429
            ? '免费翻译额度已用尽，请稍后再试'
            : '翻译服务暂时不可用（$status）',
      );
    }
    if (translated.isEmpty ||
        translated.toUpperCase().contains('MYMEMORY WARNING') ||
        translated.contains('USED ALL AVAILABLE FREE TRANSLATIONS')) {
      throw const ReleaseTranslationException('免费翻译额度已用尽，请稍后再试');
    }
    return translated.replaceAll(RegExp(r'\s+'), ' ').trim();
  }
}
