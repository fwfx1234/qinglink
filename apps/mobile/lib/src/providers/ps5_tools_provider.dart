/// PS5 工具面板的状态管理。
///
/// 配置、已下载 payload、ElNino 缓存与本机 HTTP 服务均为应用本地状态，
/// 与「版本更新监控」共享仓库和加速通道，但不依赖 PC 配对连接。
library;

import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../models/ps5_tools.dart';
import '../models/release_watch.dart';
import '../services/elnino_cache_service.dart';
import '../services/local_static_server.dart';
import '../services/ps5_foreground_service.dart';
import '../services/ps5_port_catalog.dart';
import '../services/ps5_scan_service.dart';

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

  /// 选中扫描到的主机。
  Future<void> selectHost(Ps5Host host) => save(
    state.valueOrNull?.copyWith(
          selectedHostIp: host.ip,
          selectedHostName: host.displayName,
        ) ??
        Ps5ToolsConfig(
          selectedHostIp: host.ip,
          selectedHostName: host.displayName,
        ),
  );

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

/// 主机扫描状态。
class Ps5ScanState {
  const Ps5ScanState({
    this.scanning = false,
    this.hosts = const [],
    this.stage = '',
  });

  final bool scanning;
  final List<Ps5Host> hosts;
  final String stage;
}

/// 主机扫描状态管理器。
class Ps5ScanNotifier extends StateNotifier<Ps5ScanState> {
  Ps5ScanNotifier(this._ref) : super(const Ps5ScanState());

  final Ref _ref;

  /// 执行局域网扫描（只探常用面板端口）。
  Future<void> scan() async {
    if (state.scanning) return;
    final config =
        _ref.read(ps5ToolsConfigProvider).valueOrNull ?? const Ps5ToolsConfig();
    state = const Ps5ScanState(scanning: true, stage: 'UDP 广播发现');
    try {
      final hosts = await Ps5ScanService.scan(
        panelPorts: ps5ProbePorts(config),
        onStage: (stage) {
          if (mounted) state = Ps5ScanState(scanning: true, stage: stage);
        },
      );
      if (mounted) {
        state = Ps5ScanState(scanning: false, hosts: hosts, stage: '扫描完成');
      }
    } catch (_) {
      if (mounted) {
        state = const Ps5ScanState(scanning: false, stage: '扫描失败');
      }
    }
  }
}

final ps5ScanProvider = StateNotifierProvider<Ps5ScanNotifier, Ps5ScanState>(
  Ps5ScanNotifier.new,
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
    this.busy = false,
    this.foreground = false,
  });

  final bool running;
  final int port;
  final bool busy;
  final bool foreground;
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
  Future<void> start() async {
    if (state.busy || state.running) return;
    state = const Ps5LocalServerState(busy: true);
    try {
      final config =
          _ref.read(ps5ToolsConfigProvider).valueOrNull ??
          const Ps5ToolsConfig();
      final root = await ElNinoCacheService.cacheDir();
      final port = await _server.start(port: config.localPort, root: root);
      final foreground = await Ps5ForegroundService.start();
      state = Ps5LocalServerState(
        running: true,
        port: port,
        foreground: foreground,
      );
    } catch (_) {
      await _server.stop();
      await Ps5ForegroundService.stop();
      state = const Ps5LocalServerState();
      rethrow;
    }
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
