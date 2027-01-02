/// GitHub Release 任意文件下载、手机本地文件导入与本地列表持久化。
///
/// 与「版本更新监控」共享仓库配置与加速通道；下载先落到应用私有目录，
/// 完成后自动同步一份到手机公共 `Download/QingLink/`，不涉及 PS5 或 PC 配对。
/// 下载采用流式写盘，逐块回报进度并支持取消；
/// 先写 `.part` 临时文件，校验 SHA-256 通过后才替换正式文件。
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../models/github_downloads.dart';
import '../models/release_watch.dart';
import 'github_accel.dart';
import 'public_storage_service.dart';

/// 下载被用户取消时抛出。
class DownloadCancelledException implements Exception {
  const DownloadCancelledException();

  @override
  String toString() => '已取消下载';
}

/// 下载取消令牌：置位后流式读取在下个分块处中止并清理临时文件。
class DownloadCancelToken {
  bool _cancelled = false;

  bool get cancelled => _cancelled;

  void cancel() => _cancelled = true;
}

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

  /// 查询指定仓库最近 [releaseCount] 个 Release 及其全部文件资产。
  ///
  /// 返回按 GitHub 返回顺序（最新在前）的 Release 列表，不跨版本去重，
  /// 由页面默认只展示第一个（最新）版本，并允许切到历史版本。
  static Future<List<ReleaseGroup>> fetchReleases(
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
        final decoded = jsonDecode(utf8.decode(response.bodyBytes));
        if (decoded is! List) {
          throw const FormatException('Release 响应格式异常');
        }
        return _parseReleases(decoded);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError ?? const HttpException('无法获取 Release 列表');
  }

  /// 解析 Release JSON 为按版本分组的列表；没有可下载文件的版本不展示。
  static List<ReleaseGroup> _parseReleases(List<dynamic> releases) {
    final groups = <ReleaseGroup>[];
    for (final release in releases) {
      if (release is! Map<String, dynamic>) continue;
      final tag = release['tag_name'] as String? ?? '';
      final title = release['name'] as String? ?? '';
      final published = release['published_at'] as String? ?? '';
      final list = release['assets'];
      if (list is! List) continue;
      final assets = <ReleaseAsset>[];
      for (final item in list) {
        if (item is! Map<String, dynamic>) continue;
        final name = item['name'] as String? ?? '';
        final url = item['browser_download_url'] as String? ?? '';
        if (name.isEmpty || url.isEmpty) continue;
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
      if (assets.isNotEmpty) {
        groups.add(
          ReleaseGroup(
            tag: tag,
            title: title,
            publishedAt: published,
            assets: assets,
          ),
        );
      }
    }
    return groups;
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
    final saved = await PublicStorageService.saveToPhone(
      target.path,
      targetName,
    );
    return DownloadedFile(
      fileName: targetName,
      path: target.path,
      sizeBytes: bytes.length,
      sha256: sha256.convert(bytes).toString(),
      tag: '',
      downloadedAt: DateTime.now().toIso8601String(),
      publicUri: saved?.uri ?? '',
    );
  }

  /// 流式下载单个 Release 文件，边写盘边回报进度，并计算完整 SHA-256。
  ///
  /// 候选线路依次为全部内置加速节点与直连；单条线路失败自动回退下一条。
  /// Release 声明了 `digest` 时必须匹配，否则删除临时文件不落盘。
  static Future<DownloadedFile> downloadAsset({
    required ReleaseAsset asset,
    required ReleaseWatchSettings accel,
    void Function(int received, int total)? onProgress,
    DownloadCancelToken? cancelToken,
  }) async {
    final dir = await downloadDir();
    final safeName = asset.name.replaceAll(RegExp(r'[/\\]'), '_');
    final target = File('${dir.path}/$safeName');
    final part = File('${dir.path}/$safeName.part');
    final candidates = GithubAccel.candidates(asset.downloadUrl, accel);
    final errors = <String>[];
    for (final url in candidates) {
      if (cancelToken?.cancelled ?? false) {
        throw const DownloadCancelledException();
      }
      try {
        final result = await _downloadFrom(
          url: url,
          asset: asset,
          part: part,
          onProgress: onProgress,
          cancelToken: cancelToken,
        );
        if (target.existsSync()) await target.delete();
        await part.rename(target.path);
        final saved = await PublicStorageService.saveToPhone(
          target.path,
          safeName,
        );
        return DownloadedFile(
          fileName: safeName,
          path: target.path,
          sizeBytes: result.bytes,
          sha256: result.sha256,
          tag: asset.tag,
          downloadedAt: DateTime.now().toIso8601String(),
          publicUri: saved?.uri ?? '',
        );
      } on DownloadCancelledException {
        if (part.existsSync()) {
          try {
            await part.delete();
          } catch (_) {}
        }
        rethrow;
      } catch (error) {
        errors.add('${Uri.tryParse(url)?.host ?? url}：$error');
        if (part.existsSync()) {
          try {
            await part.delete();
          } catch (_) {}
        }
      }
    }
    throw HttpException(
      errors.isEmpty ? '下载失败' : '所有线路均下载失败（${errors.take(2).join('；')}）',
    );
  }

  /// 从单条线路下载到 `.part` 并校验摘要；失败抛异常由调用方回退下一条。
  static Future<({int bytes, String sha256})> _downloadFrom({
    required String url,
    required ReleaseAsset asset,
    required File part,
    void Function(int received, int total)? onProgress,
    DownloadCancelToken? cancelToken,
  }) async {
    final client = http.Client();
    try {
      final request = http.Request('GET', Uri.parse(url));
      request.headers['User-Agent'] = 'QingLink-Mobile';
      final response = await client
          .send(request)
          .timeout(const Duration(seconds: 20));
      if (response.statusCode != 200) {
        await response.stream.drain<void>().catchError((_) {});
        throw HttpException('HTTP ${response.statusCode}');
      }
      final headerTotal = response.contentLength ?? 0;
      final total = headerTotal > 0 ? headerTotal : asset.size;
      final sink = part.openWrite();
      var received = 0;
      var lastReport = 0;
      try {
        await for (final chunk in response.stream.timeout(
          const Duration(seconds: 30),
        )) {
          if (cancelToken?.cancelled ?? false) {
            throw const DownloadCancelledException();
          }
          sink.add(chunk);
          received += chunk.length;
          final now = DateTime.now().millisecondsSinceEpoch;
          if (now - lastReport >= 150 || (total > 0 && received >= total)) {
            lastReport = now;
            onProgress?.call(received, total > 0 ? total : received);
          }
        }
        await sink.flush();
      } finally {
        await sink.close();
      }
      if (received <= 0) throw const HttpException('下载内容为空');
      onProgress?.call(received, total > 0 ? total : received);
      final sha = (await sha256.bind(part.openRead()).first).toString();
      final expected = asset.digest.replaceFirst(RegExp(r'^sha256:'), '');
      if (expected.isNotEmpty && expected.toLowerCase() != sha) {
        throw const HttpException('SHA-256 与 Release 声明不符');
      }
      return (bytes: received, sha256: sha);
    } finally {
      client.close();
    }
  }
}
