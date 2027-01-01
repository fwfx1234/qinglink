/// 手机端启动反馈：持续展示启动进度，并等待 Steam 游戏的进程确认。
///
/// 非 Steam 条目：请求成功即视为已启动（服务端同步拉起进程后回包）。
/// Steam 条目：服务端把请求交给 Steam 后推 `launch_state` 事件（`handoff` →
/// `launched` / `unconfirmed`，最多 90 秒）；本控制器按事件推进进度并在到点时
/// 由看门狗兜底，避免界面永远停在“启动中”。
library;

import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/network/remote_command_exception.dart';
import 'remote_command_bus.dart';

/// 提交阶段的超时上限（秒）：请求本身必须在这个时间内回包。
const int kLaunchDispatchSeconds = 20;

/// 交给 Steam 后的进程确认窗口（秒），与服务端确认线程一致。
const int kLaunchSteamConfirmSeconds = 90;

/// 看门狗比服务端确认窗口多留的余量（秒），只兜底事件丢失或旧服务端。
const int kLaunchSteamWatchdogSeconds = kLaunchSteamConfirmSeconds + 10;

/// 启动阶段：`dispatch` 等待服务受理；`steam` 已交给 Steam，等待游戏进程出现。
enum LaunchPhase { dispatch, steam }

/// 启动结果提示的语义级别。
enum LaunchTone { success, warning, error, info }

/// 当前进行中的启动任务，控制器与进度条共用同一份事实。
class LaunchProgress {
  const LaunchProgress({
    required this.id,
    required this.name,
    required this.startedAt,
    required this.phase,
    required this.timeoutSeconds,
  });

  final String id;
  final String name;
  final DateTime startedAt;
  final LaunchPhase phase;
  final int timeoutSeconds;

  LaunchProgress copyWith({
    DateTime? startedAt,
    LaunchPhase? phase,
    int? timeoutSeconds,
  }) => LaunchProgress(
    id: id,
    name: name,
    startedAt: startedAt ?? this.startedAt,
    phase: phase ?? this.phase,
    timeoutSeconds: timeoutSeconds ?? this.timeoutSeconds,
  );
}

/// 启动动作的最终结论：调用方按语义级别弹统一的顶部轻提示。
class LaunchOutcome {
  const LaunchOutcome(this.tone, this.message);

  final LaunchTone tone;
  final String message;
}

/// 启动反馈状态：进度为空表示当前没有启动任务。
class LaunchFeedbackState {
  const LaunchFeedbackState({this.progress, this.tick = 0});

  final LaunchProgress? progress;

  /// 进度刷新节拍（毫秒时间戳），驱动进度条秒数刷新。
  final int tick;

  LaunchFeedbackState copyWith({
    LaunchProgress? progress,
    bool clearProgress = false,
    int? tick,
  }) => LaunchFeedbackState(
    progress: clearProgress ? null : progress ?? this.progress,
    tick: tick ?? this.tick,
  );
}

class LaunchFeedbackController extends StateNotifier<LaunchFeedbackState> {
  LaunchFeedbackController(this._bus) : super(const LaunchFeedbackState()) {
    _events = _bus.events.listen(_onEvent);
  }

  final RemoteCommandBus _bus;
  StreamSubscription<Map<String, dynamic>>? _events;
  Timer? _ticker;
  Timer? _watchdog;
  Timer? _handoffGrace;
  Completer<LaunchOutcome>? _pending;

  /// 当前若已有启动任务则返回给本次点击的提示；没有进行中的任务时返回 `null`。
  LaunchOutcome? busyOutcome(String id) {
    final active = state.progress;
    if (active == null) return null;
    return LaunchOutcome(
      LaunchTone.warning,
      active.id == id
          ? '正在启动「${active.name}」，请稍候…'
          : '请等待「${active.name}」启动完成',
    );
  }

  /// 发起一次启动并返回最终结论；调用方 await 期间进度条会持续更新。
  Future<LaunchOutcome> launch({
    required String id,
    required String name,
    required bool steam,
  }) {
    final busy = busyOutcome(id);
    if (busy != null) return Future.value(busy);
    final pending = Completer<LaunchOutcome>();
    _pending = pending;
    _begin(id: id, name: name);
    unawaited(_send(id: id, name: name, steam: steam));
    return pending.future;
  }

  void _begin({required String id, required String name}) {
    final now = DateTime.now();
    state = LaunchFeedbackState(
      progress: LaunchProgress(
        id: id,
        name: name,
        startedAt: now,
        phase: LaunchPhase.dispatch,
        timeoutSeconds: kLaunchDispatchSeconds,
      ),
      tick: now.millisecondsSinceEpoch,
    );
    _ticker?.cancel();
    _ticker = Timer.periodic(const Duration(milliseconds: 250), (_) {
      if (state.progress == null) return;
      state = state.copyWith(tick: DateTime.now().millisecondsSinceEpoch);
    });
    _armWatchdog(
      kLaunchDispatchSeconds,
      '启动超时（$kLaunchDispatchSeconds 秒未响应），游戏可能仍在后台启动',
    );
  }

  Future<void> _send({
    required String id,
    required String name,
    required bool steam,
  }) async {
    try {
      await _bus.request(
        {'type': 'launch_scanner_app', 'id': id},
        timeout: const Duration(seconds: kLaunchDispatchSeconds),
      );
    } catch (error) {
      if (!_isActive(id)) return;
      _finish(LaunchOutcome(LaunchTone.error, '启动失败：${_describe(error)}'));
      return;
    }
    if (!_isActive(id)) return;
    if (!steam) {
      _finish(LaunchOutcome(LaunchTone.success, '已启动「$name」'));
      return;
    }
    // `handoff` 可能比响应先到；已经在确认阶段时不再挂宽限计时。
    if (state.progress?.phase == LaunchPhase.steam) return;
    _handoffGrace?.cancel();
    _handoffGrace = Timer(const Duration(seconds: 2), () {
      if (!_isActive(id) || state.progress?.phase != LaunchPhase.dispatch) return;
      // 旧服务端不推 `launch_state`：请求成功即按已交给 Steam 处理，不让进度条空转 90 秒。
      _finish(LaunchOutcome(LaunchTone.success, '已交给 Steam 启动「$name」'));
    });
  }

  void _onEvent(Map<String, dynamic> event) {
    if (event['type'] != 'launch_state') return;
    final id = event['id'];
    final active = state.progress;
    if (id is! String || active == null || active.id != id) return;
    switch (event['state']) {
      case 'handoff':
        _enterSteamPhase(active);
      case 'launched':
        _finish(LaunchOutcome(LaunchTone.success, '已启动「${active.name}」'));
      case 'unconfirmed':
        final detail = event['message'];
        _finish(
          LaunchOutcome(
            LaunchTone.warning,
            detail is String && detail.isNotEmpty
                ? detail
                : '已交给 Steam 启动，$kLaunchSteamConfirmSeconds 秒内未检测到游戏进程；'
                      'Steam 可能仍在登录、更新或校验文件',
          ),
        );
    }
  }

  void _enterSteamPhase(LaunchProgress active) {
    if (active.phase == LaunchPhase.steam) return;
    _handoffGrace?.cancel();
    _handoffGrace = null;
    final now = DateTime.now();
    state = state.copyWith(
      progress: active.copyWith(
        startedAt: now,
        phase: LaunchPhase.steam,
        timeoutSeconds: kLaunchSteamConfirmSeconds,
      ),
      tick: now.millisecondsSinceEpoch,
    );
    _armWatchdog(
      kLaunchSteamWatchdogSeconds,
      '启动确认超时（$kLaunchSteamWatchdogSeconds 秒未响应），请在 Steam 中确认游戏状态',
    );
  }

  void _armWatchdog(int seconds, String message) {
    _watchdog?.cancel();
    _watchdog = Timer(Duration(seconds: seconds), () {
      if (_pending == null) return;
      _finish(LaunchOutcome(LaunchTone.error, message));
    });
  }

  bool _isActive(String id) {
    final active = state.progress;
    return active != null && active.id == id && _pending != null;
  }

  void _finish(LaunchOutcome outcome) {
    _watchdog?.cancel();
    _watchdog = null;
    _handoffGrace?.cancel();
    _handoffGrace = null;
    _ticker?.cancel();
    _ticker = null;
    state = const LaunchFeedbackState();
    final pending = _pending;
    _pending = null;
    if (pending != null && !pending.isCompleted) pending.complete(outcome);
  }

  String _describe(Object error) {
    if (error is TimeoutException) return '请求超时，游戏可能仍在后台启动';
    if (error is RemoteCommandException) return error.message;
    return error.toString().replaceFirst(RegExp(r'^(Bad state|Exception):\s*'), '');
  }

  @override
  void dispose() {
    _watchdog?.cancel();
    _handoffGrace?.cancel();
    _ticker?.cancel();
    final events = _events;
    _events = null;
    if (events != null) unawaited(events.cancel());
    final pending = _pending;
    _pending = null;
    if (pending != null && !pending.isCompleted) {
      pending.complete(const LaunchOutcome(LaunchTone.warning, '启动状态已重置'));
    }
    super.dispose();
  }
}

final launchFeedbackProvider =
    StateNotifierProvider<LaunchFeedbackController, LaunchFeedbackState>(
      (ref) => LaunchFeedbackController(ref.watch(remoteCommandBusProvider)),
    );
