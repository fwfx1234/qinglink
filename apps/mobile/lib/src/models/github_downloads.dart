/// GitHub Release 文件下载与手机本地文件的通用数据模型。
///
/// 与 PS5 无关：下载结果保存在应用私有目录，可供仓库下载页与发送 payload 页共享。
library;

/// GitHub Release 中的可下载文件资产（不限扩展名）。
class ReleaseAsset {
  const ReleaseAsset({
    required this.name,
    required this.tag,
    required this.downloadUrl,
    this.size = 0,
    this.digest = '',
    this.publishedAt = '',
  });

  final String name;
  final String tag;
  final String downloadUrl;
  final int size;
  final String digest;
  final String publishedAt;

  String get shortDigest {
    final hex = digest.replaceFirst(RegExp(r'^sha256:'), '');
    return hex.length > 12 ? hex.substring(0, 12) : hex;
  }
}

/// 一个 Release 及其全部可下载文件；页面默认只展示最新一个。
class ReleaseGroup {
  const ReleaseGroup({
    required this.tag,
    required this.title,
    required this.publishedAt,
    required this.assets,
  });

  final String tag;
  final String title;
  final String publishedAt;
  final List<ReleaseAsset> assets;

  /// 界面展示名：标题为空时退回 tag。
  String get displayName => title.trim().isEmpty ? tag : title.trim();

  /// 简短的发布时间（仅日期部分）。
  String get dateLabel {
    final parsed = DateTime.tryParse(publishedAt);
    if (parsed == null) return publishedAt;
    final local = parsed.toLocal();
    String two(int value) => value.toString().padLeft(2, '0');
    return '${local.year}-${two(local.month)}-${two(local.day)}';
  }
}

/// 已保存到手机本地的文件（来自 Release 下载或手机导入）。
class DownloadedFile {
  const DownloadedFile({
    required this.fileName,
    required this.path,
    required this.sizeBytes,
    required this.sha256,
    required this.tag,
    required this.downloadedAt,
    this.publicUri = '',
  });

  factory DownloadedFile.fromJson(Map<String, dynamic> json) => DownloadedFile(
    fileName: json['fileName'] as String? ?? '',
    path: json['path'] as String? ?? '',
    sizeBytes: (json['sizeBytes'] as num?)?.toInt() ?? 0,
    sha256: json['sha256'] as String? ?? '',
    tag: json['tag'] as String? ?? '',
    downloadedAt: json['downloadedAt'] as String? ?? '',
    publicUri: json['publicUri'] as String? ?? '',
  );

  final String fileName;
  final String path;
  final int sizeBytes;
  final String sha256;
  final String tag;
  final String downloadedAt;

  /// 手机公共下载目录中的副本 URI（MediaStore）；空串表示尚未保存到手机存储。
  final String publicUri;

  String get shortSha256 =>
      sha256.length >= 12 ? sha256.substring(0, 12) : sha256;

  DownloadedFile copyWith({String? publicUri}) => DownloadedFile(
    fileName: fileName,
    path: path,
    sizeBytes: sizeBytes,
    sha256: sha256,
    tag: tag,
    downloadedAt: downloadedAt,
    publicUri: publicUri ?? this.publicUri,
  );

  Map<String, dynamic> toJson() => {
    'fileName': fileName,
    'path': path,
    'sizeBytes': sizeBytes,
    'sha256': sha256,
    'tag': tag,
    'downloadedAt': downloadedAt,
    'publicUri': publicUri,
  };
}

/// 把字节数格式化为易读体积。
String formatBytes(int bytes) {
  if (bytes < 1024) return '$bytes B';
  if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(1)} KB';
  return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
}
