/// Release 观察的应用级生命周期触发。
///
/// 应用启动后以及每次从后台回到前台时，按用户设定的间隔自动检查一次；
/// 页面内还有 15 分钟一次的常驻轮询（见 `ReleaseWatchNotifier.build`）。
/// 放在应用根节点而不是观察页里，是为了让用户停在其它页面时也能收到更新。
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../providers/release_watch_provider.dart';

/// 包裹在应用根节点外侧的生命周期监听器。
class ReleaseWatchBootstrap extends ConsumerStatefulWidget {
  const ReleaseWatchBootstrap({super.key, required this.child});

  final Widget child;

  @override
  ConsumerState<ReleaseWatchBootstrap> createState() =>
      _ReleaseWatchBootstrapState();
}

class _ReleaseWatchBootstrapState
    extends ConsumerState<ReleaseWatchBootstrap> with WidgetsBindingObserver {
  Timer? _startupTimer;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    // 避开首帧渲染与配对初始化，与「检查更新」的 3 秒启动检查错开。
    _startupTimer = Timer(const Duration(seconds: 5), _checkIfDue);
  }

  @override
  void dispose() {
    _startupTimer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _checkIfDue();
  }

  void _checkIfDue() {
    if (!mounted) return;
    unawaited(ref.read(releaseWatchProvider.notifier).checkAll());
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
