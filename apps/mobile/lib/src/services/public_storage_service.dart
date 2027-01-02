/// 手机公共下载目录保存服务。
///
/// Android 10+ 通过原生 MediaStore.Downloads 同步到 `Download/QingLink/`，
/// 无需存储权限；失败或需要自选位置时回退到系统「另存为」（SAF 流式写入）。
library;

import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';

/// 保存到手机公共存储的结果。
class PublicSaveResult {
  const PublicSaveResult({
    required this.uri,
    required this.displayName,
    required this.path,
    this.alreadyExists = false,
  });

  final String uri;
  final String displayName;
  final String path;
  final bool alreadyExists;
}

/// 手机公共存储服务。
class PublicStorageService {
  const PublicStorageService._();

  static const _channel = MethodChannel('com.qinglink.mobile/public_storage');
  static const publicFolder = 'Download/QingLink';

  /// 把 [path] 指向的文件复制到手机公共 `Download/QingLink/`；失败返回 null。
  static Future<PublicSaveResult?> saveToPhone(
    String path,
    String fileName,
  ) async {
    if (!Platform.isAndroid) return null;
    try {
      final raw = await _channel.invokeMapMethod<String, Object>(
        'save',
        {'path': path, 'fileName': fileName},
      );
      if (raw == null) return null;
      return PublicSaveResult(
        uri: raw['uri'] as String? ?? '',
        displayName: raw['displayName'] as String? ?? fileName,
        path: raw['path'] as String? ?? publicFolder,
        alreadyExists: raw['alreadyExists'] == true,
      );
    } on PlatformException {
      return null;
    }
  }

  /// 系统「另存为」流式写文件到用户选择的手机存储位置；取消返回 null。
  static Future<Uri?> saveAsViaPicker(String path, String fileName) async {
    if (!FilePicker.supportsSaveFileFromStream) return null;
    try {
      return await FilePicker.saveFileFromStream(
        fileName: fileName,
        data: File(path).openRead().map(Uint8List.fromList),
        dialogTitle: '保存到手机存储',
      );
    } catch (_) {
      return null;
    }
  }
}
