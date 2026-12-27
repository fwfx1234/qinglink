/// 更新下载的网络加速设置：与 Release 观察共用同一套通道偏好。
library;

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../models/release_watch.dart';
import 'release_watch_provider.dart';

/// 当前生效的通道设置；Release 观察尚未加载完成时退回默认值（自动含国内加速）。
final updateAccelSettingsProvider = Provider<ReleaseWatchSettings>((ref) {
  return ref.watch(releaseWatchProvider).valueOrNull?.settings ??
      const ReleaseWatchSettings();
});
