/// GitHub Release 观察功能的数据模型。
///
/// 订阅列表、上次看到的版本与未读更新日志都落在本地 `SharedPreferences`，
/// 不依赖配对连接；每条记录以 `owner/repo` 唯一标识。
library;

/// 网络通道选择策略。
///
/// 国内直连 `api.github.com` 经常超时，默认走 gh-proxy 国内加速通道；
/// 失败时依次回退备用加速节点、Atom 与直连。其它策略供手动切换。
enum ReleaseWatchChannel {
  auto('自动择优', 6),
  direct('直连 GitHub', 6),
  proxy('国内加速代理', 6),
  atom('Releases Atom', 6),
  custom('自定义镜像', 6);

  const ReleaseWatchChannel(this.label, this.defaultIntervalHours);

  /// 界面展示名称。
  final String label;

  /// 默认检查间隔（小时）。
  final int defaultIntervalHours;
}

/// 版本更新监控与下载加速的全局设置。
class ReleaseWatchSettings {
  const ReleaseWatchSettings({
    this.intervalHours = 6,
    this.channel = ReleaseWatchChannel.proxy,
    this.customPrefix = '',
    this.lastSuccessChannel = '',
  });

  /// 自动检查间隔（小时）。
  final int intervalHours;

  /// 用户选择的通道策略。
  final ReleaseWatchChannel channel;

  /// 自定义加速前缀，如 `https://gh-proxy.org/`。
  final String customPrefix;

  /// 上次成功返回数据的通道标记，自动模式下优先复用。
  final String lastSuccessChannel;

  ReleaseWatchSettings copyWith({
    int? intervalHours,
    ReleaseWatchChannel? channel,
    String? customPrefix,
    String? lastSuccessChannel,
  }) {
    return ReleaseWatchSettings(
      intervalHours: intervalHours ?? this.intervalHours,
      channel: channel ?? this.channel,
      customPrefix: customPrefix ?? this.customPrefix,
      lastSuccessChannel: lastSuccessChannel ?? this.lastSuccessChannel,
    );
  }

  Map<String, Object?> toJson() => {
        'intervalHours': intervalHours,
        'channel': channel.name,
        'customPrefix': customPrefix,
        'lastSuccessChannel': lastSuccessChannel,
      };

  factory ReleaseWatchSettings.fromJson(Map<String, Object?> json) {
    ReleaseWatchChannel? channel;
    for (final item in ReleaseWatchChannel.values) {
      if (item.name == json['channel']) {
        channel = item;
        break;
      }
    }
    final hours = (json['intervalHours'] as num?)?.toInt() ?? 6;
    return ReleaseWatchSettings(
      intervalHours: hours < 1 || hours > 72 ? 6 : hours,
      channel: channel ?? ReleaseWatchChannel.proxy,
      customPrefix: json['customPrefix'] as String? ?? '',
      lastSuccessChannel: json['lastSuccessChannel'] as String? ?? '',
    );
  }
}

/// 检查历史最多保留的条数（倒序）。
const releaseWatchHistoryLimit = 30;

/// 一次检查的时间与结果摘要；按时间倒序保留，便于核对「什么时候检查过」。
class WatchCheckRecord {
  const WatchCheckRecord({
    required this.at,
    required this.scope,
    required this.checked,
    required this.failed,
    required this.newReleases,
  });

  /// 检查完成时间（UTC ISO 8601 字符串）。
  final String at;

  /// 检查范围；刷新记录统一为 `全部`（保留字段以兼容历史本地数据）。
  final String scope;

  /// 成功获取版本的仓库数。
  final int checked;

  /// 检查失败的仓库数。
  final int failed;

  /// 本次新发现的更新条数。
  final int newReleases;

  Map<String, Object?> toJson() => {
        'at': at,
        'scope': scope,
        'checked': checked,
        'failed': failed,
        'newReleases': newReleases,
      };

  factory WatchCheckRecord.fromJson(Map<String, Object?> json) =>
      WatchCheckRecord(
        at: json['at'] as String? ?? '',
        scope: json['scope'] as String? ?? '全部',
        checked: (json['checked'] as num?)?.toInt() ?? 0,
        failed: (json['failed'] as num?)?.toInt() ?? 0,
        newReleases: (json['newReleases'] as num?)?.toInt() ?? 0,
      );
}

/// 单条 Release 摘要（用于展示更新日志）。
class WatchedRelease {
  const WatchedRelease({
    required this.tag,
    required this.title,
    required this.publishedAt,
    required this.notes,
    required this.htmlUrl,
    this.prerelease = false,
  });

  /// Release tag，例如 `v1.2.3`。
  final String tag;

  /// Release 标题；为空时界面退回 [tag]。
  final String title;

  /// 发布时间（ISO 8601 字符串），可能为空。
  final String publishedAt;

  /// 更新日志正文（已转为可读文本）。
  final String notes;

  /// 发布页地址。
  final String htmlUrl;

  /// 是否为预发布版本。
  final bool prerelease;

  /// 列表展示用的版本名。
  String get displayTitle => title.trim().isEmpty ? tag : title.trim();

  Map<String, Object?> toJson() => {
        'tag': tag,
        'title': title,
        'publishedAt': publishedAt,
        'notes': notes,
        'htmlUrl': htmlUrl,
        'prerelease': prerelease,
      };

  factory WatchedRelease.fromJson(Map<String, Object?> json) => WatchedRelease(
        tag: json['tag'] as String? ?? '',
        title: json['title'] as String? ?? '',
        publishedAt: json['publishedAt'] as String? ?? '',
        notes: json['notes'] as String? ?? '',
        htmlUrl: json['htmlUrl'] as String? ?? '',
        prerelease: json['prerelease'] == true,
      );
}

/// 一个被观察的 GitHub 仓库及其本地缓存的最新版本。
class WatchedRepo {
  const WatchedRepo({
    required this.id,
    required this.owner,
    required this.repo,
    required this.addedAt,
    this.latestTag = '',
    this.latestTitle = '',
    this.latestPublishedAt = '',
    this.latestNotes = '',
    this.latestUrl = '',
    this.lastCheckedAt = '',
    this.lastSuccessAt = '',
    this.lastChannel = '',
    this.lastError = '',
    this.unreadReleases = const [],
    this.initialized = false,
  });

  /// 本地稳定 id，当前取 `owner/repo` 的小写形式。
  final String id;
  final String owner;
  final String repo;
  final String addedAt;

  /// 已记录的最新版本（首次添加时写入基线，不算「有新版本」）。
  final String latestTag;
  final String latestTitle;
  final String latestPublishedAt;
  final String latestNotes;
  final String latestUrl;

  /// 最近一次尝试检查的时间 / 最近一次成功的时间。
  final String lastCheckedAt;
  final String lastSuccessAt;

  /// 最近一次成功使用的网络通道名称。
  final String lastChannel;

  /// 最近一次检查失败的原因；成功时清空。
  final String lastError;

  /// 自上次「标记已读」以来发现的新 Release，按时间倒序。
  final List<WatchedRelease> unreadReleases;

  /// 是否已完成首次基线采样。
  final bool initialized;

  /// 界面展示的 `owner/repo`。
  String get slug => '$owner/$repo';

  /// 是否存在尚未查看的更新。
  bool get hasUpdate => unreadReleases.isNotEmpty;

  /// 展示用的最新版本名。
  String get displayLatest => latestTitle.isEmpty ? latestTag : latestTitle;

  WatchedRepo copyWith({
    String? latestTag,
    String? latestTitle,
    String? latestPublishedAt,
    String? latestNotes,
    String? latestUrl,
    String? lastCheckedAt,
    String? lastSuccessAt,
    String? lastChannel,
    String? lastError,
    bool clearError = false,
    List<WatchedRelease>? unreadReleases,
    bool? initialized,
  }) {
    return WatchedRepo(
      id: id,
      owner: owner,
      repo: repo,
      addedAt: addedAt,
      latestTag: latestTag ?? this.latestTag,
      latestTitle: latestTitle ?? this.latestTitle,
      latestPublishedAt: latestPublishedAt ?? this.latestPublishedAt,
      latestNotes: latestNotes ?? this.latestNotes,
      latestUrl: latestUrl ?? this.latestUrl,
      lastCheckedAt: lastCheckedAt ?? this.lastCheckedAt,
      lastSuccessAt: lastSuccessAt ?? this.lastSuccessAt,
      lastChannel: lastChannel ?? this.lastChannel,
      lastError: clearError ? '' : (lastError ?? this.lastError),
      unreadReleases: unreadReleases ?? this.unreadReleases,
      initialized: initialized ?? this.initialized,
    );
  }

  Map<String, Object?> toJson() => {
        'id': id,
        'owner': owner,
        'repo': repo,
        'addedAt': addedAt,
        'latestTag': latestTag,
        'latestTitle': latestTitle,
        'latestPublishedAt': latestPublishedAt,
        'latestNotes': latestNotes,
        'latestUrl': latestUrl,
        'lastCheckedAt': lastCheckedAt,
        'lastSuccessAt': lastSuccessAt,
        'lastChannel': lastChannel,
        'lastError': lastError,
        'unreadReleases':
            unreadReleases.map((item) => item.toJson()).toList(),
        'initialized': initialized,
      };

  factory WatchedRepo.fromJson(Map<String, Object?> json) {
    final rawUnread = json['unreadReleases'] as List<dynamic>? ?? [];
    return WatchedRepo(
      id: json['id'] as String? ?? '',
      owner: json['owner'] as String? ?? '',
      repo: json['repo'] as String? ?? '',
      addedAt: json['addedAt'] as String? ?? '',
      latestTag: json['latestTag'] as String? ?? '',
      latestTitle: json['latestTitle'] as String? ?? '',
      latestPublishedAt: json['latestPublishedAt'] as String? ?? '',
      latestNotes: json['latestNotes'] as String? ?? '',
      latestUrl: json['latestUrl'] as String? ?? '',
      lastCheckedAt: json['lastCheckedAt'] as String? ?? '',
      lastSuccessAt: json['lastSuccessAt'] as String? ?? '',
      lastChannel: json['lastChannel'] as String? ?? '',
      lastError: json['lastError'] as String? ?? '',
      unreadReleases: rawUnread
          .whereType<Map<String, Object?>>()
          .map(WatchedRelease.fromJson)
          .toList(),
      initialized: json['initialized'] == true,
    );
  }
}
