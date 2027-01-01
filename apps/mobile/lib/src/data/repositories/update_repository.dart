/// 更新数据源：GitHub / Gitee Releases 的读取与 APK 下载。
///
/// 两个平台用同一套解析：只认 `mobile-v` 前缀的 tag；从 asset 里找 `.apk`，再找它的
/// 校验清单——优先 `SHA256SUMS`，没有则退回与 APK 同名的 `<apk>.sha256`
/// （旧版发布沿用的命名，已安装的旧客户端只能读这个）。两侧的发布资产同名，
/// 所以校验逻辑与本地 APK 自检完全共用。
/// 下载走 `http` 包的流式响应，逐块写入文件并回报进度，避免整包进内存。
library;

import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;

import '../../models/release_watch.dart';
import '../../models/update_info.dart';
import '../../services/github_accel.dart';

/// 默认 GitHub Releases API 地址。
const githubReleaseApiUrl =
    'https://api.github.com/repos/fwfx1234/qinglink/releases?per_page=30';

/// Gitee Releases API 地址。Gitee 的 release 对象与 GitHub 同名字段
/// （`tag_name` / `assets[].browser_download_url` / `assets[].size`）。
const giteeReleaseApiUrl =
    'https://gitee.com/api/v5/repos/fwfx1234/qinglink/releases?per_page=30';

/// Gitee 仓库的发布页前缀；API 未返回 `html_url` 时按 tag 拼出页面地址。
const giteeReleasePageUrl = 'https://gitee.com/fwfx1234/qinglink/releases/tag';

/// 更新仓库。URL 集中在此，便于测试时替换。
class UpdateRepository {
  /// [apiUrl] 可注入以便测试；默认指向本项目 GitHub Releases。
  UpdateRepository({
    http.Client? client,
    this.apiUrl = githubReleaseApiUrl,
    this.channel = UpdateChannel.github,
    this.releasePageBase = 'https://github.com/fwfx1234/qinglink/releases/tag',
    this.settings = const ReleaseWatchSettings(),
  }) : _client = client ?? http.Client();

  static const _tagPrefix = 'mobile-v';
  static const _manifestAsset = 'SHA256SUMS';

  final http.Client _client;

  /// Releases API 地址。
  final String apiUrl;

  /// 渠道标记，决定错误文案与下载时回到哪个数据源。
  final UpdateChannel channel;

  /// 发布页地址前缀，用于 API 没给 `html_url` 时兜底。
  final String releasePageBase;

  /// 访问通道偏好；GitHub 的 API 与资产都按此生成加速候选，Gitee 保持原样。
  final ReleaseWatchSettings settings;

  /// 检查是否有比 [currentVersion] 更新的移动端 release。
  ///
  /// GitHub 主仓库按 [settings] 的加速通道依次请求（默认内置加速节点），
  /// 避免国内直连 `api.github.com` 超时；Gitee 镜像仅用于同版本资产加速。
  Future<ReleaseInfo?> check(String currentVersion) async {
    final releases = _decodeList(await _fetchReleasesJson());
    final current = ParsedVersion.parse(currentVersion);
    ReleaseInfo? newest;

    for (final release in releases) {
      final map = release as Map<String, dynamic>?;
      if (map == null || map['draft'] == true || map['prerelease'] == true) {
        continue;
      }
      final tag = map['tag_name'] as String? ?? '';
      if (!tag.startsWith(_tagPrefix)) continue;
      final version = tag.substring(_tagPrefix.length);
      if (version.isEmpty) continue;
      final parsed = ParsedVersion.parse(version);
      if (!parsed.isNewerThan(current)) continue;

      final info = _toReleaseInfo(map, tag, version);
      if (info == null) continue;
      if (newest == null ||
          ParsedVersion.parse(
            info.version,
          ).isNewerThan(ParsedVersion.parse(newest.version))) {
        newest = info;
      }
    }
    return newest;
  }

  /// 按 [settings] 的加速候选依次请求 Releases API；首个返回 200 的线路生效。
  Future<String> _fetchReleasesJson() async {
    final candidates = GithubAccel.candidates(apiUrl, settings);
    if (candidates.isEmpty) throw '检查更新失败：未配置可用网络通道';
    final errors = <String>[];
    for (final url in candidates) {
      try {
        final response = await _client
            .get(
              Uri.parse(url),
              headers: const {'User-Agent': 'QingLink-Mobile'},
            )
            .timeout(const Duration(seconds: 12));
        if (response.statusCode == 200) {
          try {
            return utf8.decode(response.bodyBytes);
          } on FormatException {
            return response.body;
          }
        }
        errors.add(_httpFailure('检查更新失败', response.statusCode));
      } catch (error) {
        final text = error.toString().toLowerCase();
        errors.add(
          text.contains('timeout')
              ? '连接超时'
              : (text.contains('socketexception') || text.contains('network')
                    ? '网络不可达'
                    : '$error'),
        );
      }
    }
    throw errors.isEmpty ? '检查更新失败：所有线路均不可用' : errors.take(3).join('；');
  }

  /// 仅当镜像存在与 GitHub 主仓库 [tag] / [version] 完全一致的 release 时返回。
  ///
  /// Gitee 只是加速渠道，不能决定版本；版本号不一致时一律返回 `null`。
  Future<ReleaseInfo?> findMatchingMirror(String tag, String version) async {
    final releases = _decodeList(await _fetchReleasesJson());
    final expected = ParsedVersion.parse(version);
    for (final item in releases) {
      final map = item as Map<String, dynamic>?;
      if (map == null || map['draft'] == true || map['prerelease'] == true) {
        continue;
      }
      if ((map['tag_name'] as String? ?? '') != tag) continue;
      final candidateVersion = tag.startsWith(_tagPrefix)
          ? tag.substring(_tagPrefix.length)
          : tag;
      if (candidateVersion.isEmpty ||
          ParsedVersion.parse(candidateVersion).compareTo(expected) != 0) {
        continue;
      }
      final info = _toReleaseInfo(map, tag, candidateVersion);
      if (info != null && info.hasApk) return info;
    }
    return null;
  }

  /// 下载 APK 到 [destination]，逐块回报进度（已下载字节 / 总字节，总数未知为 0）。
  Future<void> downloadApk(
    String url,
    File destination,
    void Function(int downloaded, int total)? onProgress,
  ) async {
    final request = http.Request('GET', Uri.parse(url));
    request.headers['User-Agent'] = 'QingLink-Mobile';
    final response = await _client
        .send(request)
        .timeout(const Duration(minutes: 10));
    if (response.statusCode != 200) {
      throw _httpFailure('下载更新失败', response.statusCode);
    }
    final total = response.contentLength ?? 0;
    var downloaded = 0;
    final sink = destination.openWrite();
    try {
      await for (final chunk in response.stream) {
        sink.add(chunk);
        downloaded += chunk.length;
        onProgress?.call(downloaded, total);
      }
    } finally {
      await sink.close();
    }
  }

  /// 校验本地 APK 的 SHA256 是否与期望值一致。
  Future<void> verifyChecksum(File file, String expected) async {
    final digest = await sha256.bind(file.openRead()).first;
    if (digest.toString().toLowerCase() != expected.toLowerCase()) {
      throw '更新包校验失败：哈希与发布页不一致';
    }
  }

  /// 读取并解析 SHA256SUMS 清单，返回 `小写文件名 → 小写哈希` 映射。
  Future<Map<String, String>> fetchChecksums(String url) async {
    final response = await _client
        .get(Uri.parse(url), headers: const {'User-Agent': 'QingLink-Mobile'})
        .timeout(const Duration(seconds: 30));
    if (response.statusCode != 200) {
      throw _httpFailure('获取校验清单失败', response.statusCode);
    }
    final result = <String, String>{};
    for (final rawLine in response.body.split(RegExp(r'\r?\n'))) {
      final line = rawLine.trim();
      if (line.isEmpty) continue;
      if (line.startsWith('\\')) throw '校验清单含不支持的转义文件名';
      final parts = line.split(RegExp(r'\s+'));
      if (parts.length < 2) throw '校验清单格式无效';
      final hash = parts[0];
      if (!RegExp(r'^[0-9a-fA-F]{64}$').hasMatch(hash)) {
        throw '校验清单存在无效哈希';
      }
      // GNU sha256sum 二进制模式输出 `hash *file`，文本模式输出 `hash  file`；
      // 剥掉可能粘在文件名前的星号分隔符。
      var name = parts.sublist(1).join(' ').toLowerCase();
      if (name.startsWith('*')) name = name.substring(1);
      if (result.containsKey(name)) throw '校验清单存在重复文件名';
      result[name] = hash.toLowerCase();
    }
    if (result.isEmpty) throw '校验清单为空';
    return result;
  }

  /// 把 HTTP 状态码翻成能指导下一步的说法：404 基本都是发布页少了文件。
  String _httpFailure(String action, int status) => switch (status) {
    404 => '$action：${channel.label} 发布页缺少对应文件（HTTP 404）',
    403 => '$action：${channel.label} 访问受限，请稍后再试（HTTP 403）',
    >= 500 => '$action：${channel.label} 服务异常（HTTP $status）',
    _ => '$action：${channel.label} HTTP $status',
  };

  List<dynamic> _decodeList(String body) {
    final decoded = jsonDecode(body);
    if (decoded is! List) throw '${channel.label} 响应格式无效';
    return decoded;
  }

  ReleaseInfo? _toReleaseInfo(
    Map<String, dynamic> map,
    String tag,
    String version,
  ) {
    final assets = map['assets'] as List<dynamic>? ?? [];
    Map<String, dynamic>? apk;
    for (final item in assets) {
      final asset = item as Map<String, dynamic>?;
      if (asset == null) continue;
      final name = asset['name'] as String? ?? '';
      if (name.endsWith('.apk')) {
        apk = asset;
        break;
      }
    }
    if (apk == null) return null;

    final apkName = apk['name'] as String? ?? 'app-release.apk';
    // 清单有两种合法命名：统一的 SHA256SUMS，或跟 APK 同名的 `.sha256`。
    // 后者是旧版发布沿用的写法，旧客户端会按「APK 地址 + .sha256」直接取，
    // 所以新发布仍产出这个文件名；这里两种都认，SHA256SUMS 优先。
    Map<String, dynamic>? manifest;
    for (final item in assets) {
      final asset = item as Map<String, dynamic>?;
      if (asset == null) continue;
      final name = asset['name'] as String? ?? '';
      if (name == _manifestAsset) {
        manifest = asset;
        break;
      }
      if (name == '$apkName.sha256') manifest = asset;
    }

    // 没有清单也要把版本报出来：下载入口会禁用，但「前往发布页」仍可用，
    // 比静默当成「已是最新」更诚实。
    final htmlUrl = map['html_url'] as String? ?? '';
    return ReleaseInfo(
      tag: tag,
      version: version,
      channel: channel,
      // Gitee 的 release 列表不一定带 html_url，按 tag 拼发布页；GitHub 用原值。
      htmlUrl: htmlUrl.isNotEmpty ? htmlUrl : '$releasePageBase/$tag',
      notes: map['body'] as String? ?? '',
      apkUrl: apk['browser_download_url'] as String? ?? '',
      apkName: apkName,
      checksumUrl: manifest?['browser_download_url'] as String? ?? '',
      apkSize: (apk['size'] as num?)?.toInt() ?? 0,
    );
  }
}
