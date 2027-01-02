/// PS5 局域网工具的数据模型。
///
/// 配置与扫描结果均为本地数据，不依赖 PC 配对；持久化落在 `SharedPreferences`。
library;

/// PS5 工具配置（仅存端口与从局域网扫描中选中的主机，不设手输 IP 入口）。
class Ps5ToolsConfig {
  const Ps5ToolsConfig({
    this.elfldrPort = 9021,
    this.localPort = 8080,
    this.selectedHostIp = '',
    this.selectedHostName = '',
    this.selectedHostMac = '',
    this.customPanels = const [],
  });

  factory Ps5ToolsConfig.fromJson(Map<String, dynamic> json) {
    return Ps5ToolsConfig(
      elfldrPort: (json['elfldrPort'] as num?)?.toInt() ?? 9021,
      localPort: (json['localPort'] as num?)?.toInt() ?? 8080,
      selectedHostIp: json['selectedHostIp'] as String? ?? '',
      selectedHostName: json['selectedHostName'] as String? ?? '',
      selectedHostMac: json['selectedHostMac'] as String? ?? '',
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

  /// 主机网卡 MAC（`AA:BB:CC:DD:EE:FF`），用于发送 Wake-on-LAN 唤醒封包；
  /// 由扫描结果或 ARP 自动解析得到，可留空（唤醒时再按 IP 解析）。
  final String selectedHostMac;
  final List<Ps5CustomPanel> customPanels;

  bool get hasHost => selectedHostIp.isNotEmpty;

  Map<String, dynamic> toJson() => {
    'elfldrPort': elfldrPort,
    'localPort': localPort,
    'selectedHostIp': selectedHostIp,
    'selectedHostName': selectedHostName,
    'selectedHostMac': selectedHostMac,
    'customPanels': customPanels.map((e) => e.toJson()).toList(),
  };

  Ps5ToolsConfig copyWith({
    int? elfldrPort,
    int? localPort,
    String? selectedHostIp,
    String? selectedHostName,
    String? selectedHostMac,
    List<Ps5CustomPanel>? customPanels,
  }) {
    return Ps5ToolsConfig(
      elfldrPort: elfldrPort ?? this.elfldrPort,
      localPort: localPort ?? this.localPort,
      selectedHostIp: selectedHostIp ?? this.selectedHostIp,
      selectedHostName: selectedHostName ?? this.selectedHostName,
      selectedHostMac: selectedHostMac ?? this.selectedHostMac,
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
    this.mac = '',
  });

  final String ip;
  final String hostId;
  final String hostName;

  /// UDP 9302 响应 `200` 为就绪，`620` 为待机；端口兜底发现时默认就绪。
  final bool ready;
  final List<int> onlinePorts;

  /// 从邻居表自动读取的网卡 MAC（无则留空，唤醒时再解析）。
  final String mac;

  String get displayName {
    if (hostName.isNotEmpty) return hostName;
    if (hostId.length >= 4) {
      return 'PS5 · ${hostId.substring(hostId.length - 4)}';
    }
    return 'PS5';
  }

  String get statusLabel => ready ? '就绪' : '待机';
}

/// 缓存目录中的单个文件。
class ElNinoCachedFile {
  const ElNinoCachedFile({required this.path, required this.sizeBytes});

  factory ElNinoCachedFile.fromJson(Map<String, dynamic> json) =>
      ElNinoCachedFile(
        path: json['path'] as String? ?? '',
        sizeBytes: (json['sizeBytes'] as num?)?.toInt() ?? 0,
      );

  /// 相对缓存根目录的路径，例如 `index.html`、`src/main.js`。
  final String path;
  final int sizeBytes;

  Map<String, dynamic> toJson() => {'path': path, 'sizeBytes': sizeBytes};
}

/// ElNino 破解网页缓存信息。
class ElNinoCacheInfo {
  const ElNinoCacheInfo({
    required this.fileCount,
    required this.totalBytes,
    required this.cachedAt,
    this.commitSha = '',
    this.files = const [],
  });

  factory ElNinoCacheInfo.fromJson(Map<String, dynamic> json) =>
      ElNinoCacheInfo(
        fileCount: (json['fileCount'] as num?)?.toInt() ?? 0,
        totalBytes: (json['totalBytes'] as num?)?.toInt() ?? 0,
        cachedAt: json['cachedAt'] as String? ?? '',
        commitSha: json['commitSha'] as String? ?? '',
        files:
            (json['files'] as List?)
                ?.whereType<Map<String, dynamic>>()
                .map(ElNinoCachedFile.fromJson)
                .toList() ??
            const [],
      );

  final int fileCount;
  final int totalBytes;
  final String cachedAt;
  final String commitSha;

  /// 缓存的具体文件清单（路径与大小），用于在界面展开查看。
  final List<ElNinoCachedFile> files;

  Map<String, dynamic> toJson() => {
    'fileCount': fileCount,
    'totalBytes': totalBytes,
    'cachedAt': cachedAt,
    'commitSha': commitSha,
    'files': files.map((file) => file.toJson()).toList(),
  };
}
