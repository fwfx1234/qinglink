/// GitHub Release 观察的状态管理与本地持久化。
///
/// 订阅列表、上次看到的版本与未读更新日志统一写进 `SharedPreferences`，
/// 不依赖 PC 配对；自动检查在应用启动、页面恢复以及前台定时触发，
/// 真正把「有更新」留到用户点开日志后才清除。
library;

import 'dart:async';
import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../data/repositories/github_release_repository.dart';
import '../models/release_watch.dart';
import '../services/github_release_parser.dart';

/// 本地持久化键；改动需要兼容旧结构。
const releaseWatchStorageKey = 'github_release_watch_v1';

/// Release 观察的完整状态。
class ReleaseWatchState {
  const ReleaseWatchState({
    this.watches = const [],
    this.settings = const ReleaseWatchSettings(),
    this.checking = false,
    this.lastGlobalCheckAt = '',
  });

  final List<WatchedRepo> watches;
  final ReleaseWatchSettings settings;
  final bool checking;
  final String lastGlobalCheckAt;

  /// 所有观察项尚未查看的更新总数。
  int get unreadCount => watches.fold<int>(
        0,
        (sum, repo) => sum + repo.unreadReleases.length,
      );

  ReleaseWatchState copyWith({
    List<WatchedRepo>? watches,
    ReleaseWatchSettings? settings,
    bool? checking,
    String? lastGlobalCheckAt,
  }) {
    return ReleaseWatchState(
      watches: watches ?? this.watches,
      settings: settings ?? this.settings,
      checking: checking ?? this.checking,
      lastGlobalCheckAt: lastGlobalCheckAt ?? this.lastGlobalCheckAt,
    );
  }
}

/// 网络仓储 provider，便于按需替换。
final githubReleaseRepositoryProvider = Provider<GithubReleaseRepository>(
  (ref) => GithubReleaseRepository(),
);

/// Release 观察状态管理器。
class ReleaseWatchNotifier extends AsyncNotifier<ReleaseWatchState> {
  @override
  Future<ReleaseWatchState> build() async {
    final loaded = await _load();
    // 前台常驻轮询：每 15 分钟判断一次是否达到用户设定的检查间隔。
    // 应用完全退出后系统不保证后台执行，故不假称支持后台推送。
    final timer = Timer.periodic(
      const Duration(minutes: 15),
      (_) => checkAll(),
    );
    ref.onDispose(timer.cancel);
    return loaded;
  }

  GithubReleaseRepository get _repo => ref.read(githubReleaseRepositoryProvider);

  /// 添加仓库：先落盘占位，再立即抓取当前最新版本作为基线。
  ///
  /// 返回错误文案；成功返回 `null`。首次抓取不算「有新版本」。
  Future<String?> addRepo(String rawInput) async {
    final target = parseGithubRepoTarget(rawInput);
    if (target == null) return '请输入有效的 GitHub 仓库链接，例如 https://github.com/owner/repo';
    final current = _state;
    final id = target.slug.toLowerCase();
    if (current.watches.any((item) => item.id == id)) {
      return '已经在观察 $id 了';
    }
    final now = DateTime.now().toUtc().toIso8601String();
    final entry = WatchedRepo(
      id: id,
      owner: target.owner,
      repo: target.repo,
      addedAt: now,
      lastCheckedAt: now,
    );
    _set(current.copyWith(watches: [...current.watches, entry]));
    await _persist();
    await checkRepo(id, force: true);
    final saved = _state.watches.firstWhere((item) => item.id == id);
    return saved.lastError.isEmpty ? null : saved.lastError;
  }

  /// 删除一个观察项。
  Future<void> removeRepo(String id) async {
    final current = _state;
    _set(current.copyWith(
      watches: current.watches.where((item) => item.id != id).toList(),
    ));
    await _persist();
  }

  /// 手动/自动检查全部观察项；非 [force] 时受检查间隔限制。
  Future<void> checkAll({bool force = false}) async {
    if (state.isLoading) await future;
    final current = _state;
    if (current.checking || current.watches.isEmpty) return;
    if (!force && !_intervalElapsed(
        current.lastGlobalCheckAt, current.settings.intervalHours)) {
      return;
    }
    _set(current.copyWith(checking: true));
    try {
      await Future.wait(
        current.watches.map((item) => checkRepo(item.id, force: true)),
      );
      final now = DateTime.now().toUtc().toIso8601String();
      _set(_state.copyWith(checking: false, lastGlobalCheckAt: now));
    } catch (_) {
      // checkRepo 自身吞掉单条异常，这里只保证 checking 一定复位。
      _set(_state.copyWith(checking: false));
    }
    await _persist();
  }

  /// 检查单个仓库，更新最新版本号、未读更新日志与上次使用通道。
  Future<void> checkRepo(String id, {bool force = false}) async {
    final current = _state;
    final index = current.watches.indexWhere((item) => item.id == id);
    if (index < 0) return;
    final repo = current.watches[index];
    final now = DateTime.now().toUtc().toIso8601String();
    if (!force &&
        !_intervalElapsed(repo.lastCheckedAt, current.settings.intervalHours)) {
      return;
    }
    final target = parseGithubRepoTarget(repo.slug);
    if (target == null) return;

    try {
      final result = await _repo.fetchLatest(
        target,
        settings: current.settings,
      );
      final updated = _mergeCheckResult(
        repo,
        result.releases,
        result.channelLabel,
        now,
      );
      final watches = [..._state.watches];
      watches[index] = updated;
      var settings = _state.settings;
      if (settings.lastSuccessChannel != result.channelLabel) {
        settings = settings.copyWith(lastSuccessChannel: result.channelLabel);
      }
      _set(_state.copyWith(watches: watches, settings: settings));
    } catch (error) {
      final watches = [..._state.watches];
      watches[index] = repo.copyWith(
        lastCheckedAt: now,
        lastError: '$error',
      );
      _set(_state.copyWith(watches: watches));
    }
    await _persist();
  }

  /// 根据抓取结果更新基线、未读日志与成功通道。
  WatchedRepo _mergeCheckResult(
    WatchedRepo repo,
    List<WatchedRelease> releases,
    String channelLabel,
    String now,
  ) {
    final latest = releases.first;
    final fresh = repo.initialized
        ? releases.where((item) => _isNewerThanBaseline(item, repo)).toList()
        : <WatchedRelease>[];
    final merged = _mergeUnread(repo.unreadReleases, fresh);
    return repo.copyWith(
      latestTag: latest.tag,
      latestTitle: latest.title,
      latestPublishedAt: latest.publishedAt,
      latestNotes: latest.notes,
      latestUrl: latest.htmlUrl,
      lastCheckedAt: now,
      lastSuccessAt: now,
      lastChannel: channelLabel,
      clearError: true,
      unreadReleases: merged,
      initialized: true,
    );
  }

  /// 把新发现的 release 合并进未读列表，按 tag 去重并按发布时间倒序。
  static List<WatchedRelease> _mergeUnread(
    List<WatchedRelease> existing,
    List<WatchedRelease> fresh,
  ) {
    final seen = <String>{};
    final merged = <WatchedRelease>[];
    for (final item in [...fresh, ...existing]) {
      if (item.tag.isEmpty || !seen.add(item.tag)) continue;
      merged.add(item);
      if (merged.length >= 10) break;
    }
    merged.sort((a, b) => compareReleaseTime(b.publishedAt, a.publishedAt));
    return merged;
  }

  /// 只把发布时间晚于本地基线、且 tag 不同的 release 视为「有新版本」。
  static bool _isNewerThanBaseline(
    WatchedRelease candidate,
    WatchedRepo repo,
  ) {
    if (repo.latestTag.isEmpty) return true;
    if (candidate.tag == repo.latestTag) return false;
    final candidateTime = DateTime.tryParse(candidate.publishedAt);
    final baselineTime = DateTime.tryParse(repo.latestPublishedAt);
    if (candidateTime != null && baselineTime != null) {
      return candidateTime.isAfter(baselineTime);
    }
    return true;
  }

  /// 标记某个仓库的更新日志已读（保留最新版本号，仅清空未读徽标）。
  Future<void> acknowledge(String id) async {
    final current = _state;
    final watches = current.watches
        .map((item) => item.id == id
            ? item.copyWith(unreadReleases: const [])
            : item)
        .toList();
    _set(current.copyWith(watches: watches));
    await _persist();
  }

  /// 更新检查间隔、网络通道或自定义镜像前缀。
  Future<void> updateSettings({
    int? intervalHours,
    ReleaseWatchChannel? channel,
    String? customPrefix,
  }) async {
    final current = _state;
    _set(current.copyWith(
      settings: current.settings.copyWith(
        intervalHours: intervalHours,
        channel: channel,
        customPrefix: customPrefix,
      ),
    ));
    await _persist();
  }

  static bool _intervalElapsed(String lastAt, int intervalHours) {
    final last = DateTime.tryParse(lastAt);
    if (last == null) return true;
    return DateTime.now().toUtc().difference(last) >=
        Duration(hours: intervalHours);
  }

  ReleaseWatchState get _state =>
      state.valueOrNull ?? const ReleaseWatchState();

  void _set(ReleaseWatchState next) => state = AsyncData(next);

  Future<ReleaseWatchState> _load() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(releaseWatchStorageKey);
    if (raw == null || raw.isEmpty) return const ReleaseWatchState();
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map<String, Object?>) {
        return const ReleaseWatchState();
      }
      final rawWatches = decoded['watches'] as List<dynamic>? ?? [];
      final rawSettings = decoded['settings'] as Map<String, Object?>?;
      return ReleaseWatchState(
        watches: rawWatches
            .whereType<Map<String, Object?>>()
            .map(WatchedRepo.fromJson)
            .toList(),
        settings: rawSettings == null
            ? const ReleaseWatchSettings()
            : ReleaseWatchSettings.fromJson(rawSettings),
        lastGlobalCheckAt: decoded['lastGlobalCheckAt'] as String? ?? '',
      );
    } on FormatException {
      // 本地缓存损坏时回到空列表，避免整个应用启动失败。
      return const ReleaseWatchState();
    }
  }

  Future<void> _persist() async {
    final current = _state;
    final payload = <String, Object?>{
      'watches': current.watches.map((item) => item.toJson()).toList(),
      'settings': current.settings.toJson(),
      'lastGlobalCheckAt': current.lastGlobalCheckAt,
    };
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(releaseWatchStorageKey, jsonEncode(payload));
  }
}

/// Release 观察状态 provider。
final releaseWatchProvider =
    AsyncNotifierProvider<ReleaseWatchNotifier, ReleaseWatchState>(
  ReleaseWatchNotifier.new,
);
