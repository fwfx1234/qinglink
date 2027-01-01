/// Release 文件后台下载队列：离开页面后仍继续下载，进度全局可查。
///
/// 下载由 [GithubDownloadService] 流式执行，复制到 `downloads/` 后写入
/// [downloadedFilesProvider]；失败保留在队列里可重试或忽略。
library;

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../models/github_downloads.dart';
import '../models/release_watch.dart';
import '../services/github_download_service.dart';
import 'downloaded_files_provider.dart';
import 'update_accel_provider.dart';

/// 下载任务状态。
enum DownloadTaskStatus { downloading, failed }

/// 一个进行中或失败的下载任务。
class DownloadTask {
  const DownloadTask({
    required this.id,
    required this.repo,
    required this.asset,
    required this.status,
    this.received = 0,
    this.total = 0,
    this.error = '',
  });

  /// 稳定任务 id：仓库 + 文件名。
  final String id;
  final String repo;
  final ReleaseAsset asset;
  final DownloadTaskStatus status;
  final int received;
  final int total;
  final String error;

  bool get downloading => status == DownloadTaskStatus.downloading;

  /// 0~1 的下载进度；总大小未知时为 0。
  double get progress {
    if (total <= 0) return 0;
    return (received / total).clamp(0.0, 1.0);
  }

  String get percentLabel =>
      total > 0 ? '${(progress * 100).round()}%' : formatBytes(received);

  String get sizeLabel => total > 0
      ? '${formatBytes(received)} / ${formatBytes(total)}'
      : formatBytes(received);

  DownloadTask copyWith({
    DownloadTaskStatus? status,
    int? received,
    int? total,
    String? error,
  }) {
    return DownloadTask(
      id: id,
      repo: repo,
      asset: asset,
      status: status ?? this.status,
      received: received ?? this.received,
      total: total ?? this.total,
      error: error ?? this.error,
    );
  }
}

/// 后台下载队列管理器。
class DownloadTasksNotifier extends StateNotifier<List<DownloadTask>> {
  DownloadTasksNotifier(this._ref) : super(const []);

  final Ref _ref;
  final Map<String, DownloadCancelToken> _tokens = {};

  /// 同一文件只保留一个进行中任务；失败任务重新下载时复用原条目。
  Future<void> start(
    ReleaseAsset asset, {
    required String repo,
    ReleaseWatchSettings? settings,
  }) async {
    final id = '$repo|${asset.name}';
    if (state.any((task) => task.id == id && task.downloading)) return;
    final task = DownloadTask(
      id: id,
      repo: repo,
      asset: asset,
      status: DownloadTaskStatus.downloading,
      total: asset.size,
    );
    _replace(task);
    final ReleaseWatchSettings accel =
        settings ?? _ref.read(updateAccelSettingsProvider);
    final token = DownloadCancelToken();
    _tokens[id] = token;
    try {
      final file = await GithubDownloadService.downloadAsset(
        asset: asset,
        accel: accel,
        cancelToken: token,
        onProgress: (received, total) {
          if (mounted) _progress(id, received, total);
        },
      );
      await _ref.read(downloadedFilesProvider.notifier).add(file);
      if (mounted) _remove(id);
    } catch (error) {
      if (!mounted) return;
      if (error is DownloadCancelledException) {
        _remove(id);
      } else {
        _replace(
          task.copyWith(status: DownloadTaskStatus.failed, error: '$error'),
        );
      }
    } finally {
      _tokens.remove(id);
    }
  }

  /// 取消进行中的任务；失败任务直接移除。
  void cancel(String id) {
    _tokens[id]?.cancel();
  }

  /// 忽略失败任务（进行中的会先取消）。
  void dismiss(String id) {
    _tokens[id]?.cancel();
    _remove(id);
  }

  /// 重试失败任务：按当前加速通道设置重新入队。
  Future<void> retry(DownloadTask task) {
    return start(task.asset, repo: task.repo);
  }

  void _replace(DownloadTask task) {
    state = [
      for (final item in state)
        if (item.id == task.id) task else item,
      if (!state.any((item) => item.id == task.id)) task,
    ];
  }

  void _progress(String id, int received, int total) {
    state = [
      for (final item in state)
        if (item.id == id)
          item.copyWith(
            received: received,
            total: total > 0 ? total : item.total,
          )
        else
          item,
    ];
  }

  void _remove(String id) {
    state = state.where((item) => item.id != id).toList();
  }
}

/// 后台下载队列 provider（应用级常驻，不随页面销毁）。
final downloadTasksProvider =
    StateNotifierProvider<DownloadTasksNotifier, List<DownloadTask>>(
      DownloadTasksNotifier.new,
    );
