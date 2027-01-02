/// 手机本地已下载文件的状态管理；由仓库下载页与发送 payload 页共享。
library;

import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../models/github_downloads.dart';
import '../services/github_download_service.dart';

/// 已下载文件列表管理器。
class DownloadedFilesNotifier extends AsyncNotifier<List<DownloadedFile>> {
  @override
  Future<List<DownloadedFile>> build() =>
      GithubDownloadService.loadDownloaded();

  /// 加入新文件并持久化（同名覆盖元数据）。
  Future<void> add(DownloadedFile file) async {
    final current = state.valueOrNull ?? const [];
    final next = [file, ...current.where((e) => e.fileName != file.fileName)];
    state = AsyncData(next);
    await GithubDownloadService.saveDownloaded(next);
  }

  /// 记录文件已同步到手机公共下载目录的 URI。
  Future<void> markSaved(String fileName, String publicUri) async {
    final current = state.valueOrNull ?? const [];
    final next = [
      for (final item in current)
        item.fileName == fileName ? item.copyWith(publicUri: publicUri) : item,
    ];
    state = AsyncData(next);
    await GithubDownloadService.saveDownloaded(next);
  }

  /// 删除本地文件与列表项。
  Future<void> remove(DownloadedFile file) async {
    try {
      final target = File(file.path);
      if (target.existsSync()) await target.delete();
    } catch (_) {}
    final current = state.valueOrNull ?? const [];
    final next = current.where((e) => e.fileName != file.fileName).toList();
    state = AsyncData(next);
    await GithubDownloadService.saveDownloaded(next);
  }
}

final downloadedFilesProvider =
    AsyncNotifierProvider<DownloadedFilesNotifier, List<DownloadedFile>>(
      DownloadedFilesNotifier.new,
    );
