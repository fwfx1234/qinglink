/// GitHub Release 读取仓储：多通道并行竞速与国内加速回退。
///
/// 默认走 gh-proxy 国内加速通道（含备用加速节点），失败时再回退 Atom 与直连，
/// 并记住成功的通道供下次优先使用。全部失败才向界面报错。
/// 所有通道只请求公开仓库的 Release 数据，不发送任何凭据。
library;

import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import '../../models/release_watch.dart';
import '../../services/github_release_parser.dart';

/// 一次成功抓取的结果。
class GithubReleaseFetchResult {
  const GithubReleaseFetchResult(this.releases, this.channelLabel);

  final List<WatchedRelease> releases;

  /// 实际返回数据的通道名，写入本地记录以便用户核对来源。
  final String channelLabel;
}

/// 所有通道均失败时抛出，消息汇总了各通道的失败原因。
class GitHubReleaseException implements Exception {
  const GitHubReleaseException(this.message);

  final String message;

  @override
  String toString() => message;
}

class _ReleaseChannel {
  const _ReleaseChannel(this.label, this.url, {this.isAtom = false});

  final String label;
  final String url;
  final bool isAtom;
}

class _ChannelOutcome {
  const _ChannelOutcome(this.label, this.releases);

  final String label;
  final List<WatchedRelease> releases;
}

/// 从多个候选通道中取第一个成功的结果。
class GithubReleaseRepository {
  GithubReleaseRepository({
    http.Client? client,
    this.timeout = const Duration(seconds: 8),
  }) : _client = client ?? http.Client();

  static const apiBase = 'https://api.github.com';
  static const githubBase = 'https://github.com';

  /// gh-proxy 提供的 API 加速前缀（国内可直连）。
  static const proxyApiBase = 'https://gh-proxy.org/https://api.github.com';
  static const proxyCnApiBase = 'https://v6.gh-proxy.org/https://api.github.com';
  static const proxyGithubBase = 'https://gh-proxy.org/https://github.com';

  final http.Client _client;
  final Duration timeout;

  /// 按 [settings] 构造候选通道并抓取_release 列表_。
  Future<GithubReleaseFetchResult> fetchLatest(
    GithubRepoTarget target, {
    ReleaseWatchSettings settings = const ReleaseWatchSettings(),
  }) async {
    final channels = _channelsFor(target, settings);
    if (channels.isEmpty) {
      throw const GitHubReleaseException('未配置可用的网络通道');
    }
    final outcome = await _race(channels, target);
    return GithubReleaseFetchResult(outcome.releases, outcome.label);
  }

  List<_ReleaseChannel> _channelsFor(
    GithubRepoTarget target,
    ReleaseWatchSettings settings,
  ) {
    final apiPath = target.apiReleasesPath;
    final atomPath = target.atomPath;
    final direct = _ReleaseChannel('直连 GitHub', '$apiBase$apiPath');
    final directAtom = _ReleaseChannel(
      'GitHub Atom',
      '$githubBase$atomPath',
      isAtom: true,
    );
    final proxy = _ReleaseChannel('加速代理', '$proxyApiBase$apiPath');
    final proxyCn = _ReleaseChannel('国内优选', '$proxyCnApiBase$apiPath');
    final proxyAtom = _ReleaseChannel(
      '加速代理 Atom',
      '$proxyGithubBase$atomPath',
      isAtom: true,
    );
    _ReleaseChannel? custom;
    if (settings.customPrefix.trim().isNotEmpty) {
      final url = _customUrl(settings.customPrefix.trim(), apiPath);
      if (url != null) custom = _ReleaseChannel('自定义镜像', url);
    }

    return switch (settings.channel) {
      ReleaseWatchChannel.direct => [direct, directAtom],
      ReleaseWatchChannel.proxy => [
          proxy,
          proxyCn,
          proxyAtom,
          directAtom,
          direct,
        ],
      ReleaseWatchChannel.atom => [directAtom, proxyAtom],
      ReleaseWatchChannel.custom => custom == null ? [] : [custom],
      ReleaseWatchChannel.auto => _autoChannels(
          preferred: settings.lastSuccessChannel,
          direct: direct,
          directAtom: directAtom,
          proxy: proxy,
          proxyCn: proxyCn,
          proxyAtom: proxyAtom,
          custom: custom,
        ),
    };
  }

  /// 自动模式分两轮：先竞速「上次成功通道 + 直连」，失败再放开全部备用通道。
  ///
  /// 这样正常情况下只发 1~2 个请求，避免每次都把四五个代理全打一遍。
  List<_ReleaseChannel> _autoChannels({
    required String preferred,
    required _ReleaseChannel direct,
    required _ReleaseChannel directAtom,
    required _ReleaseChannel proxy,
    required _ReleaseChannel proxyCn,
    required _ReleaseChannel proxyAtom,
    _ReleaseChannel? custom,
  }) {
    final backup = <_ReleaseChannel>[
      proxy,
      proxyCn,
      directAtom,
      proxyAtom,
      ?custom,
    ];
    // 首轮并发直连与两条加速通道：国内网络下不必等直连 8 秒超时才切代理。
    final first = <_ReleaseChannel>[direct, proxy, proxyCn];
    _ReleaseChannel? preferredChannel;
    for (final item in [...backup, ...first]) {
      if (item.label == preferred) {
        preferredChannel = item;
        break;
      }
    }
    final preferredItem = preferredChannel;
    if (preferredItem != null && !first.contains(preferredItem)) {
      first.insert(0, preferredItem);
    }
    final firstLabels = first.map((item) => item.label).toSet();
    backup.removeWhere((item) => firstLabels.contains(item.label));
    if (preferredItem != null && !first.contains(preferredItem)) {
      // 保持首轮 3 条并发：把上次成功的备用通道换进来，被换下的进第二轮。
      final displaced = first.removeLast();
      first.insert(0, preferredItem);
      backup.insert(0, displaced);
    }
    return [...first, ...backup];
  }

  /// 用户填入的前缀支持两种写法：
  /// - `https://gh-proxy.org/` → 拼到 `https://api.github.com` 前；
  /// - `https://gh-proxy.org/https://api.github.com` → 直接当作 API 基址。
  String? _customUrl(String prefix, String apiPath) {
    final normalized = prefix.endsWith('/') ? prefix : '$prefix/';
    final uri = Uri.tryParse(normalized);
    if (uri == null || (uri.scheme != 'https' && uri.scheme != 'http')) {
      return null;
    }
    if (normalized.contains('api.github.com/')) {
      final base = normalized.substring(0, normalized.indexOf('api.github.com/') +
          'api.github.com'.length);
      return '$base$apiPath';
    }
    return '$normalized$apiBase$apiPath';
  }

  Future<_ChannelOutcome> _race(
    List<_ReleaseChannel> channels,
    GithubRepoTarget target,
  ) async {
    // 第一轮只并发前 2 条（通常是上次成功通道与直连），失败再逐组补发剩余通道。
    // 分轮能显著降低国内网络下的无效请求数与 GitHub 未认证 API 限流压力。
    final errors = <String>[];
    const groupSize = 2;
    for (var start = 0; start < channels.length; start += groupSize) {
      final end = (start + groupSize < channels.length)
          ? start + groupSize
          : channels.length;
      final group = channels.sublist(start, end);
      final completer = Completer<_ChannelOutcome>();
      final groupErrors = <String>[];
      for (final channel in group) {
        _fetchOne(channel, target).then(
          (releases) {
            if (!completer.isCompleted) {
              completer.complete(_ChannelOutcome(channel.label, releases));
            }
          },
          onError: (Object error, StackTrace _) {
            final message = '${channel.label}：${_friendlyError(error)}';
            errors.add(message);
            groupErrors.add(message);
            if (!completer.isCompleted && groupErrors.length == group.length) {
              completer.completeError(
                GitHubReleaseException(errors.join('；')),
              );
            }
          },
        );
      }
      try {
        return await completer.future;
      } on GitHubReleaseException {
        continue;
      }
    }
    throw GitHubReleaseException(errors.isEmpty ? '所有通道均不可用' : errors.join('；'));
  }

  Future<List<WatchedRelease>> _fetchOne(
    _ReleaseChannel channel,
    GithubRepoTarget target,
  ) async {
    final response = await _client
        .get(
          Uri.parse(channel.url),
          headers: const {
            'User-Agent': 'QingLink-Mobile',
            'Accept': 'application/vnd.github+json, application/atom+xml',
          },
        )
        .timeout(timeout);
    if (response.statusCode != 200) {
      throw GitHubReleaseException(_statusMessage(response.statusCode));
    }
    // 代理返回有时不带 charset，response.body 会按 latin1 解码导致中文乱码。
    String body;
    try {
      body = utf8.decode(response.bodyBytes);
    } on FormatException {
      body = response.body;
    }
    final releaseList = channel.isAtom
        ? parseReleaseAtom(body, fallbackUrl: target.htmlUrl)
        : parseReleaseJson(body);
    if (releaseList.isEmpty) {
      throw const FormatException('该仓库还没有发布 Release');
    }
    return releaseList;
  }

  static String _statusMessage(int status) => switch (status) {
        403 => '访问受限或触发 API 限流（HTTP 403）',
        404 => '仓库不存在或未公开发布（HTTP 404）',
        >= 500 => '服务暂时异常（HTTP $status）',
        _ => 'HTTP $status',
      };

  static String _friendlyError(Object error) {
    if (error is GitHubReleaseException) return error.message;
    if (error is FormatException) return error.message;
    final text = error.toString().toLowerCase();
    if (text.contains('timeoutexception') || text.contains('timed out')) {
      return '连接超时';
    }
    if (text.contains('socketexception') ||
        text.contains('failed to host') ||
        text.contains('network')) {
      return '网络不可达';
    }
    if (text.contains('handshake') || text.contains('certificate')) {
      return 'TLS 握手失败';
    }
    return error.toString();
  }
}
