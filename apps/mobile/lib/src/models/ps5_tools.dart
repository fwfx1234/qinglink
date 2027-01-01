/// PS5 局域网工具的数据模型。
///
/// 配置与扫描结果均为本地数据，不依赖 PC 配对；持久化落在 `SharedPreferences`。
library;

/// PS5 工具配置（仅存端口与选中的扫描主机，不设手输 IP 入口）。
class Ps5ToolsConfig {
  const Ps5ToolsConfig({
    this.elfldrPort = 9021,
    this.localPort = 8080,
    this.selectedHostIp = '',
    this.selectedHostName = '',
    this.customPanels = const [],
  });

  factory Ps5ToolsConfig.fromJson(Map<String, dynamic> json) {
    return Ps5ToolsConfig(
      elfldrPort: (json['elfldrPort'] as num?)?.toInt() ?? 9021,
      localPort: (json['localPort'] as num?)?.toInt() ?? 8080,
      selectedHostIp: json['selectedHostIp'] as String? ?? '',
      selectedHostName: json['selectedHostName'] as String? ?? '',
      customPanels:
          (json['customPanels'] as List?)
              ?.whereType<Map<String, dynamic>>()
              .map(Ps5CustomPanel.fromJson)
              .toList() ??
          const [],
    );
  }

  final int elfldrPort;
  final int localPort;
  final String selectedHostIp;
  final String selectedHostName;
  final List<Ps5CustomPanel> customPanels;

  bool get hasHost => selectedHostIp.isNotEmpty;

  Map<String, dynamic> toJson() => {
    'elfldrPort': elfldrPort,
    'localPort': localPort,
    'selectedHostIp': selectedHostIp,
    'selectedHostName': selectedHostName,
    'customPanels': customPanels.map((e) => e.toJson()).toList(),
  };

  Ps5ToolsConfig copyWith({
    int? elfldrPort,
    int? localPort,
    String? selectedHostIp,
    String? selectedHostName,
    List<Ps5CustomPanel>? customPanels,
  }) {
    return Ps5ToolsConfig(
      elfldrPort: elfldrPort ?? this.elfldrPort,
      localPort: localPort ?? this.localPort,
      selectedHostIp: selectedHostIp ?? this.selectedHostIp,
      selectedHostName: selectedHostName ?? this.selectedHostName,
      customPanels: customPanels ?? this.customPanels,
    );
  }
}

/// 用户自行追加的管理面板入口。
class Ps5CustomPanel {
  const Ps5CustomPanel({
    required this.name,
    required this.port,
    this.path = '',
  });

  factory Ps5CustomPanel.fromJson(Map<String, dynamic> json) => Ps5CustomPanel(
    name: json['name'] as String? ?? '',
    port: (json['port'] as num?)?.toInt() ?? 0,
    path: json['path'] as String? ?? '',
  );

  final String name;
  final int port;
  final String path;

  String url(String hostIp) {
    final clean = path.startsWith('/') ? path : '/$path';
    return 'http://$hostIp:$port${path.isEmpty ? '/' : clean}';
  }

  Map<String, dynamic> toJson() => {'name': name, 'port': port, 'path': path};
}

/// 局域网扫描发现的 PS5 主机。
class Ps5Host {
  const Ps5Host({
    required this.ip,
    this.hostId = '',
    this.hostName = '',
    this.ready = true,
    this.onlinePorts = const [],
  });

  final String ip;
  final String hostId;
  final String hostName;
  final bool ready;
  final List<int> onlinePorts;

  String get displayName {
    if (hostName.isNotEmpty) return hostName;
    if (hostId.length >= 4) {
      return 'PS5 · ${hostId.substring(hostId.length - 4)}';
    }
    return 'PS5';
  }

  String get statusLabel => ready ? '就绪' : '待机';
}

/// ElNino 破解网页缓存信息。
class ElNinoCacheInfo {
  const ElNinoCacheInfo({
    required this.fileCount,
    required this.totalBytes,
    required this.cachedAt,
    this.commitSha = '',
  });

  factory ElNinoCacheInfo.fromJson(Map<String, dynamic> json) =>
      ElNinoCacheInfo(
        fileCount: (json['fileCount'] as num?)?.toInt() ?? 0,
        totalBytes: (json['totalBytes'] as num?)?.toInt() ?? 0,
        cachedAt: json['cachedAt'] as String? ?? '',
        commitSha: json['commitSha'] as String? ?? '',
      );

  final int fileCount;
  final int totalBytes;
  final String cachedAt;
  final String commitSha;

  Map<String, dynamic> toJson() => {
    'fileCount': fileCount,
    'totalBytes': totalBytes,
    'cachedAt': cachedAt,
    'commitSha': commitSha,
  };
}
