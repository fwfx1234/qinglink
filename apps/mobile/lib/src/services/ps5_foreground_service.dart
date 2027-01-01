/// Android 前台常驻服务通道：让本机破解网页服务在切后台后继续可用。
///
/// 对应原生实现 `Ps5ForegroundService.kt`；iOS 等平台不支持后台常驻 HTTP 服务，
/// [isSupported] 为 `false` 时调用方不得假装保活成功。
library;

import 'dart:io';

import 'package:flutter/services.dart';

/// 前台服务保活封装。
class Ps5ForegroundService {
  const Ps5ForegroundService._();

  static const MethodChannel _channel =
      MethodChannel('com.qinglink.mobile/ps5_service');

  /// 仅 Android 支持前台保活服务。
  static bool get isSupported => Platform.isAndroid;

  /// 启动前台服务（含 WakeLock）；失败返回 `false`。
  static Future<bool> start() async {
    if (!isSupported) return false;
    try {
      await _channel.invokeMethod<void>('start');
      return true;
    } on PlatformException {
      return false;
    } catch (_) {
      return false;
    }
  }

  /// 停止前台服务并释放 WakeLock。
  static Future<void> stop() async {
    if (!isSupported) return;
    try {
      await _channel.invokeMethod<void>('stop');
    } on PlatformException {
      // 服务本就未启动时忽略。
    } catch (_) {}
  }
}
