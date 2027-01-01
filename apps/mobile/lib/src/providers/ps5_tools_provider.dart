/// PS5 工具面板的状态管理。
///
/// 配置、ElNino 缓存与本机 HTTP 服务均为应用本地状态，与「版本更新监控」
/// 共享仓库和加速通道，但不依赖 PC 配对连接。主机地址与 MAC 由用户手动填写，
/// 不再提供局域网扫描。
library;

import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../models/ps5_tools.dart';
import '../models/release_watch.dart';
import '../services/elnino_cache_service.dart';
import '../services/local_static_server.dart';
import '../services/ps5_foreground_service.dart';
import '../services/ps5_port_probe.dart';

/// 配置持久化键。
const ps5ConfigKey = 'ps5_tools_config_v1';

/// 配置状态管理器。
class Ps5ToolsConfigNotifier extends AsyncNotifier<Ps5ToolsConfig> {
  @override
  Future<Ps5ToolsConfig> build() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(ps5ConfigKey);
    if (raw == null || raw.isEmpty) return const Ps5ToolsConfig();
    try {
      return Ps5ToolsConfig.fromJson(jsonDecode(raw) as Map<String, dynamic>);
    } catch (_) {
      return const Ps5ToolsConfig();
    }
  }

  /// 保存并持久化配置。
  Future<void> save(Ps5ToolsConfig next) async {
    state = AsyncData(next);
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(ps5ConfigKey, jsonEncode(next.toJson()));
  }

  /// 保存手动填写的主机：IP、显示名与用于唤醒的 MAC（均可留空清除）。
  Future<void> saveHost({
    required String ip,
    required String name,
    required String mac,
  }) async {
    final current = state.valueOrNull ?? const Ps5ToolsConfig();
    await save(
      current.copyWith(
        selectedHostIp: ip.trim(),
        selectedHostName: name.trim(),
        selectedHostMac: mac.trim().toUpperCase(),
      ),
    );
  }

  /// 追加自定义面板入口。
  Future<void> addPanel(Ps5CustomPanel panel) async {
    final current = state.valueOrNull ?? const Ps5ToolsConfig();
    await save(
      current.copyWith(customPanels: [...current.customPanels, panel]),
    );
  }

  /// 删除自定义面板入口。
  Future<void> removePanel(int index) async {
    final current = state.valueOrNull ?? const Ps5ToolsConfig();
    if (index < 0 || index >= current.customPanels.length) return;
    final next = [...current.customPanels]..removeAt(index);
    await save(current.copyWith(customPanels: next));
  }
}

final ps5ToolsConfigProvider =
    AsyncNotifierProvider<Ps5ToolsConfigNotifier, Ps5ToolsConfig>(
      Ps5ToolsConfigNotifier.new,
    );

/// ElNino 缓存状态管理器。
class Ps5CacheNotifier extends AsyncNotifier<ElNinoCacheInfo?> {
  @override
  Future<ElNinoCacheInfo?> build() => ElNinoCacheService.info();

  /// 同步整站缓存；加速通道沿用「版本更新监控」设置。
  Future<void> sync(
    ReleaseWatchSettings settings, {
    void Function(int done, int total)? onProgress,
  }) async {
    final info = await ElNinoCacheService.sync(
      accel: settings,
      onProgress: onProgress,
    );
    state = AsyncData(info);
  }

  /// 清除缓存。
  Future<void> clear() async {
    await ElNinoCacheService.clear();
    state = const AsyncData(null);
  }
}

final ps5CacheProvider =
    AsyncNotifierProvider<Ps5CacheNotifier, ElNinoCacheInfo?>(
      Ps5CacheNotifier.new,
    );

/// 本机静态服务状态。
class Ps5LocalServerState {
  const Ps5LocalServerState({
    this.running = false,
    this.port = 0,
    this.host = '',
    this.busy = false,
    this.foreground = false,
  });

  final bool running;

  /// 实际监听端口（启动成功后为绑定端口）。
  final int port;

  /// 提供给 PS5 访问的局域网 IPv4 地址。
  final String host;
  final bool busy;
  final bool foreground;

  /// 完整访问地址；未启动或未取到局域网地址时为空串。
  String get baseUrl =>
      running && host.isNotEmpty && port > 0 ? 'http://$host:$port/' : '';
}

/// 本机静态服务管理器（随应用存活，页面退出不停止）。
class Ps5LocalServerNotifier extends StateNotifier<Ps5LocalServerState> {
  Ps5LocalServerNotifier(this._ref) : super(const Ps5LocalServerState()) {
    _ref.onDispose(() async {
      await _server.stop();
      await Ps5ForegroundService.stop();
    });
  }

  final Ref _ref;
  final LocalStaticServer _server = LocalStaticServer();

  /// 启动静态服务并尝试开启 Android 前台保活。
  ///
  /// 启动前校验缓存与局域网地址；任何一步失败都回滚到停止态并抛出可读原因。
  Future<void> start() async {
    if (state.busy || state.running) return;
    state = const Ps5LocalServerState(busy: true);
    try {
      final config =
          _ref.read(ps5ToolsConfigProvider).valueOrNull ??
          const Ps5ToolsConfig();
      final cache = await ElNinoCacheService.info();
      if (cache == null) {
        throw StateError('破解网页尚未缓存，请先缓存离线网页');
      }
      final host = await Ps5PortProbe.primaryLanIp(
        preferredHostIp: config.selectedHostIp,
      );
      if (host.isEmpty) {
        throw StateError('未获取到局域网地址，请确认手机已连接 Wi-Fi');
      }
      final root = await ElNinoCacheService.cacheDir();
      final port = await _server.start(port: config.localPort, root: root);
      final foreground = await Ps5ForegroundService.start();
      state = Ps5LocalServerState(
        running: true,
        port: port,
        host: host,
        foreground: foreground,
      );
    } catch (error) {
      await _server.stop();
      await Ps5ForegroundService.stop();
      state = const Ps5LocalServerState();
      rethrow;
    }
  }

  /// 配置变更后重启服务：原本在运行则按新端口重新启动，否则仅复位状态。
  Future<void> restart() async {
    if (!state.running) return;
    await _server.stop();
    await Ps5ForegroundService.stop();
    state = const Ps5LocalServerState();
    await start();
  }

  /// 停止静态服务与前台保活。
  Future<void> stop() async {
    state = const Ps5LocalServerState(busy: true);
    await _server.stop();
    await Ps5ForegroundService.stop();
    state = const Ps5LocalServerState();
  }
}

final ps5LocalServerProvider =
    StateNotifierProvider<Ps5LocalServerNotifier, Ps5LocalServerState>(
      Ps5LocalServerNotifier.new,
    );
