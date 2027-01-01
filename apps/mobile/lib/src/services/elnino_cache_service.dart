/// ElNino（BreadJS/elnino）14.00–14.42 破解网页整站缓存。
///
/// 通过 GitHub Git Trees API 枚举静态运行所需文件，逐文件镜像到手机私有目录；
/// 先写 staging 目录，成功后再原子替换旧缓存，失败不破坏已有内容。
library;

import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../models/ps5_tools.dart';
import '../models/release_watch.dart';
import 'github_accel.dart';

/// ElNino 静态站缓存服务。
class ElNinoCacheService {
  const ElNinoCacheService._();

  static const repo = 'BreadJS/elnino';
  static const branch = 'main';
  static const infoKey = 'ps5_tools_elnino_v1';
  static const rootFiles = {'index.html', 'styles.css', 'elfldr.elf'};
  static const allowedDirs = {'src/', 'payloads/', 'tools/', 'certs/'};

  /// 缓存根目录。
  static Future<Directory> cacheDir() async {
    final dir = Directory(
      '${(await getApplicationDocumentsDirectory()).path}/ps5_elnino_1400',
    );
    if (!dir.existsSync()) await dir.create(recursive: true);
    return dir;
  }

  /// 读取缓存元信息；无缓存返回 `null`。
  ///
  /// 旧版本元信息不含文件清单，此时实时扫描缓存目录补齐，保证界面能看到具体文件。
  static Future<ElNinoCacheInfo?> info() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(infoKey);
    if (raw == null) return null;
    try {
      final parsed = ElNinoCacheInfo.fromJson(
        jsonDecode(raw) as Map<String, dynamic>,
      );
      final dir = await cacheDir();
      final entry = File('${dir.path}/index.html');
      if (!entry.existsSync()) return null;
      if (parsed.files.isNotEmpty) return parsed;
      final files = await _scanFiles(dir);
      return ElNinoCacheInfo(
        fileCount: parsed.fileCount > 0 ? parsed.fileCount : files.length,
        totalBytes: parsed.totalBytes > 0
            ? parsed.totalBytes
            : files.fold<int>(0, (sum, file) => sum + file.sizeBytes),
        cachedAt: parsed.cachedAt,
        commitSha: parsed.commitSha,
        files: files,
      );
    } catch (_) {
      return null;
    }
  }

  /// 扫描缓存目录，返回按路径排序的文件清单与大小。
  static Future<List<ElNinoCachedFile>> _scanFiles(Directory dir) async {
    final result = <ElNinoCachedFile>[];
    if (!dir.existsSync()) return result;
    await for (final entity in dir.list(recursive: true, followLinks: false)) {
      if (entity is! File) continue;
      final relative = entity.path
          .substring(dir.path.length)
          .replaceAll(RegExp(r'^[/\\]+'), '')
          .replaceAll('\\', '/');
      if (relative.isEmpty) continue;
      result.add(
        ElNinoCachedFile(path: relative, sizeBytes: entity.lengthSync()),
      );
    }
    result.sort((a, b) => a.path.compareTo(b.path));
    return result;
  }

  /// 判断 Git Tree 中的路径是否属于静态站运行必需文件。
  static bool isRequiredFile(String path) {
    if (path.contains('..') || path.startsWith('/')) return false;
    if (rootFiles.contains(path)) return true;
    if (!allowedDirs.any(path.startsWith)) return false;
    if (path.toLowerCase().endsWith('.png') ||
        path.toLowerCase().endsWith('.jpg') ||
        path.toLowerCase().endsWith('.svg') ||
        path.toLowerCase().endsWith('.ico') ||
        path.toLowerCase().endsWith('.md')) {
      return false;
    }
    return !path.endsWith('boot.original.js');
  }

  /// 镜像整站到手机，返回缓存信息。
  static Future<ElNinoCacheInfo> sync({
    ReleaseWatchSettings accel = const ReleaseWatchSettings(),
    void Function(int done, int total)? onProgress,
  }) async {
    final tree = await _fetchTree(accel);
    final files = tree.paths.where(isRequiredFile).toList()..sort();
    if (!files.contains('index.html') || !files.contains('elfldr.elf')) {
      throw const HttpException('ElNino 仓库缺少 index.html 或 elfldr.elf');
    }

    final base = await cacheDir();
    final staging = Directory('${base.path}.staging');
    final backup = Directory('${base.path}.old');
    if (staging.existsSync()) await staging.delete(recursive: true);
    await staging.create(recursive: true);

    var done = 0;
    var totalBytes = 0;
    final cachedFiles = <ElNinoCachedFile>[];
    for (final path in files) {
      final bytes = await _downloadFile(path, accel);
      final out = File('${staging.path}/$path');
      await out.parent.create(recursive: true);
      await out.writeAsBytes(bytes);
      totalBytes += bytes.length;
      cachedFiles.add(ElNinoCachedFile(path: path, sizeBytes: bytes.length));
      onProgress?.call(++done, files.length);
    }
    cachedFiles.sort((a, b) => a.path.compareTo(b.path));

    if (backup.existsSync()) await backup.delete(recursive: true);
    if (base.existsSync()) await base.rename(backup.path);
    try {
      await staging.rename(base.path);
    } catch (error) {
      if (backup.existsSync()) await backup.rename(base.path);
      rethrow;
    }
    if (backup.existsSync()) await backup.delete(recursive: true);

    final info = ElNinoCacheInfo(
      fileCount: files.length,
      totalBytes: totalBytes,
      cachedAt: DateTime.now().toIso8601String(),
      commitSha: tree.sha,
      files: cachedFiles,
    );
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(infoKey, jsonEncode(info.toJson()));
    return info;
  }

  /// 删除缓存与元信息。
  static Future<void> clear() async {
    final dir = await cacheDir();
    if (dir.existsSync()) await dir.delete(recursive: true);
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(infoKey);
  }

  /// 获取 Git Trees 列表。
  static Future<_TreeResult> _fetchTree(ReleaseWatchSettings accel) async {
    final api =
        'https://api.github.com/repos/$repo/git/trees/$branch?recursive=1';
    Object? lastError;
    for (final url in GithubAccel.candidates(api, accel)) {
      try {
        final response = await http
            .get(
              Uri.parse(url),
              headers: const {
                'Accept': 'application/vnd.github+json',
                'User-Agent': 'QingLink-Mobile',
              },
            )
            .timeout(const Duration(seconds: 12));
        if (response.statusCode != 200) {
          lastError = HttpException('GitHub 返回 ${response.statusCode}');
          continue;
        }
        final decoded = jsonDecode(response.body) as Map<String, dynamic>;
        final list = decoded['tree'];
        if (list is! List) throw const FormatException('Tree 响应格式异常');
        final paths = <String>[];
        for (final item in list) {
          if (item is Map<String, dynamic> &&
              item['type'] == 'blob' &&
              item['path'] is String) {
            paths.add(item['path'] as String);
          }
        }
        return _TreeResult(paths, decoded['sha'] as String? ?? '');
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError ?? const HttpException('无法获取 ElNino 文件列表');
  }

  /// 下载单个静态文件，走与监控相同的加速通道候选。
  static Future<List<int>> _downloadFile(
    String path,
    ReleaseWatchSettings accel,
  ) async {
    final raw = 'https://raw.githubusercontent.com/$repo/$branch/$path';
    Object? lastError;
    for (final url in GithubAccel.candidates(raw, accel)) {
      try {
        final response = await http
            .get(Uri.parse(url))
            .timeout(const Duration(seconds: 15));
        if (response.statusCode == 200) return response.bodyBytes;
        lastError = HttpException('HTTP ${response.statusCode}: $path');
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError ?? HttpException('下载失败：$path');
  }
}

class _TreeResult {
  const _TreeResult(this.paths, this.sha);

  final List<String> paths;
  final String sha;
}
