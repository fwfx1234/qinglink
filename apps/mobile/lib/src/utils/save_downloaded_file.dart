/// 把已下载文件保存到手机公共存储，并同步已保存状态。
library;

import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../models/github_downloads.dart';
import '../providers/downloaded_files_provider.dart';
import '../services/public_storage_service.dart';

/// 优先同步到 `Download/QingLink/`；失败或已保存过（需要另存位置）时走系统「另存为」。
///
/// 返回成功提示文案；用户取消另存为时返回 null。
Future<String?> saveDownloadedFileToPhone({
  required WidgetRef ref,
  required DownloadedFile file,
}) async {
  if (!Platform.isAndroid) return '当前平台不支持保存到手机存储';
  if (!File(file.path).existsSync()) return '源文件已不存在';

  if (file.publicUri.isEmpty) {
    final saved = await PublicStorageService.saveToPhone(
      file.path,
      file.fileName,
    );
    if (saved != null) {
      await ref
          .read(downloadedFilesProvider.notifier)
          .markSaved(file.fileName, saved.uri);
      return saved.alreadyExists
          ? '手机存储中已有同名文件'
          : '已保存到手机 ${PublicStorageService.publicFolder}';
    }
  }

  final uri = await PublicStorageService.saveAsViaPicker(
    file.path,
    file.fileName,
  );
  if (uri == null) return null;
  return '已保存到手机存储';
}
