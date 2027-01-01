/// GitHub Release 任意文件下载、手机本地文件导入与本地列表持久化。
///
/// 与「版本更新监控」共享仓库配置与加速通道；下载只保存到手机私有目录，
/// 不涉及 PS5 或 PC 配对。
library;

import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../models/github_downloads.dart';
import '../models/release_watch.dart';
import 'github_accel.dart';

/// 手机本地下载服务。
class GithubDownloadService {
  const GithubDownloadService._();

  static const downloadedKey = 'github_downloads_v1';
  static const legacyDownloadedKey = 'ps5_tools_payloads_v1';

  /// 手机本地文件存储目录。
  static Future<Directory> downloadDir() async {
    final dir = Directory(
      '${(await getApplicationDocumentsDirectory()).path}/downloads',
    );
    if (!dir.existsSync()) await dir.create(recursive: true);
    return dir;
  }

  /// 读取已下载列表，自动剔除文件已丢失的条目，并兼容旧存储键。
  static Future<List<DownloadedFile>> loadDownloaded() async {
    final prefs = await SharedPreferences.getInstance();
    final raw =
        prefs.getStringList(downloadedKey) ??
        prefs.getStringList(legacyDownloadedKey) ??
        const [];
    final result = <DownloadedFile>[];
    for (final item in raw) {
      try {
        final file = DownloadedFile.fromJson(
          jsonDecode(item) as Map<String, dynamic>,
        );
        if (File(file.path).existsSync()) result.add(file);
      } catch (_) {
        continue;
      }
    }
    return result;
  }

  /// 保存已下载列表到本地。
  static Future<void> saveDownloaded(List<DownloadedFile> items) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setStringList(
      downloadedKey,
      items.map((e) => jsonEncode(e.toJson())).toList(),
    );
  }

  /// 查询指定仓库最近 [releaseCount] 个 Release 中的全部文件资产。
  static Future<List<ReleaseAsset>> fetchAssets(
    String repo,
    ReleaseWatchSettings accel, {
    int releaseCount = 10,
  }) async {
    final trimmed = repo.trim();
    if (!RegExp(r'^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$').hasMatch(trimmed)) {
      throw const FormatException('仓库格式应为 owner/repo');
    }
    final api =
        'https://api.github.com/repos/$trimmed/releases?per_page=$releaseCount';
    final candidates = GithubAccel.candidates(api, accel);
    Object? lastError;
    for (final url in candidates) {
      try {
        final response = await http
            .get(
              Uri.parse(url),
              headers: const {
                'Accept': 'application/vnd.github+json',
                'User-Agent': 'QingLink-Mobile',
              },
            )
            .timeout(const Duration(seconds: 10));
        if (response.statusCode != 200) {
          lastError = Exception('GitHub 返回 ${response.statusCode}');
          continue;
        }
        final decoded = jsonDecode(response.body);
        if (decoded is! List) {
          throw const FormatException('Release 响应格式异常');
        }
        return _parseAssets(decoded);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError ?? const HttpException('无法获取 Release 列表');
  }

  /// 解析 Release JSON 中的全部文件资产；同名文件按最近 Release 去重。
  static List<ReleaseAsset> _parseAssets(List<dynamic> releases) {
    final assets = <ReleaseAsset>[];
    final seen = <String>{};
    for (final release in releases) {
      if (release is! Map<String, dynamic>) continue;
      final tag = release['tag_name'] as String? ?? '';
      final published = release['published_at'] as String? ?? '';
      final list = release['assets'];
      if (list is! List) continue;
      for (final item in list) {
        if (item is! Map<String, dynamic>) continue;
        final name = item['name'] as String? ?? '';
        final url = item['browser_download_url'] as String? ?? '';
        if (name.isEmpty || url.isEmpty || !seen.add(name)) continue;
        assets.add(
          ReleaseAsset(
            name: name,
            tag: tag,
            downloadUrl: url,
            size: (item['size'] as num?)?.toInt() ?? 0,
            digest: item['digest'] as String? ?? '',
            publishedAt: published,
          ),
        );
      }
    }
    return assets;
  }

  /// 从手机文件系统导入一个文件到应用私有目录并计算完整 SHA-256。
  static Future<DownloadedFile> importLocalFile({
    required String path,
    required String fileName,
  }) async {
    final source = File(path);
    if (!source.existsSync()) {
      throw const HttpException('所选文件已不存在');
    }
    final bytes = await source.readAsBytes();
    if (bytes.isEmpty) throw const HttpException('不能导入空文件');
    final dir = await downloadDir();
    final baseName = fileName.replaceAll(RegExp(r'[/\\]'), '_');
    var targetName = baseName;
    var suffix = 2;
    while (File('${dir.path}/$targetName').existsSync()) {
      final dot = baseName.lastIndexOf('.');
      final stem = dot > 0 ? baseName.substring(0, dot) : baseName;
      final ext = dot > 0 ? baseName.substring(dot) : '';
      targetName = '${stem}_$suffix$ext';
      suffix++;
    }
    final target = File('${dir.path}/$targetName');
    await target.writeAsBytes(bytes);
    return DownloadedFile(
      fileName: targetName,
      path: target.path,
      sizeBytes: bytes.length,
      sha256: sha256.convert(bytes).toString(),
      tag: '',
      downloadedAt: DateTime.now().toIso8601String(),
    );
  }

  /// 下载单个 Release 文件并计算完整 SHA-256。
  ///
  /// Release API 提供 `digest` 时先做完整性比对，不符则不落盘。
  static Future<DownloadedFile> downloadAsset({
    required ReleaseAsset asset,
    required ReleaseWatchSettings accel,
  }) async {
    final dir = await downloadDir();
    final safeName = asset.name.replaceAll(RegExp(r'[/\\]'), '_');
    final file = File('${dir.path}/$safeName');
    final candidates = GithubAccel.candidates(asset.downloadUrl, accel);
    Object? lastError;
    List<int>? bytes;
    for (final url in candidates) {
      try {
        final response = await http
            .get(Uri.parse(url))
            .timeout(const Duration(seconds: 25));
        if (response.statusCode == 200 && response.bodyBytes.isNotEmpty) {
          bytes = response.bodyBytes;
          break;
        }
        lastError = HttpException('HTTP ${response.statusCode}');
      } catch (error) {
        lastError = error;
      }
    }
    if (bytes == null) {
      throw lastError ?? const HttpException('下载失败');
    }

    final sha = sha256.convert(bytes).toString();
    final expected = asset.digest.replaceFirst(RegExp(r'^sha256:'), '');
    if (expected.isNotEmpty && expected.toLowerCase() != sha) {
      throw const HttpException('SHA-256 与 Release 声明不符');
    }
    await file.writeAsBytes(bytes);
    return DownloadedFile(
      fileName: safeName,
      path: file.path,
      sizeBytes: bytes.length,
      sha256: sha,
      tag: asset.tag,
      downloadedAt: DateTime.now().toIso8601String(),
    );
  }
}
