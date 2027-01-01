/// PS5 常用 Web 工具端口目录（仅用于探测，不展示未在线条目）。
///
/// 内置目录 + 用户自定义入口合并探测；只有在线的端口才会在「Web 管理面板」出现。
library;

import '../models/ps5_tools.dart';

/// 内置端口条目：仅参与探测和在线后的名称映射，界面不预设任何面板卡片。
class Ps5KnownPanel {
  const Ps5KnownPanel(this.port, this.name);

  final int port;
  final String name;
}

/// 社区常用 PS5 Web 工具端口。
const List<Ps5KnownPanel> ps5KnownPanels = [
  Ps5KnownPanel(8084, 'Payload Manager'),
  Ps5KnownPanel(5055, 'HEN / Toolbox'),
  Ps5KnownPanel(8080, 'Pizza-HEN / websrv'),
  Ps5KnownPanel(8085, 'EvoX'),
  Ps5KnownPanel(9090, 'etaHEN DPI'),
  Ps5KnownPanel(7070, 'Prospero Manager'),
  Ps5KnownPanel(8888, 'Web 文件管理器 / Zhttp'),
  Ps5KnownPanel(9999, 'CheatRunner'),
];

/// 合并内置端口与自定义入口端口，去重后用于面板探测。
List<int> ps5ProbePorts(Ps5ToolsConfig config) {
  final ports = <int>{
    for (final panel in ps5KnownPanels) panel.port,
    for (final custom in config.customPanels) custom.port,
  };
  ports.removeWhere((port) => port <= 0 || port > 65535);
  final sorted = ports.toList()..sort();
  return sorted;
}

/// 在线端口的展示名称：自定义入口优先，其次内置目录，兜底显示端口号。
String ps5PanelName(int port, Ps5ToolsConfig config) {
  for (final custom in config.customPanels) {
    if (custom.port == port && custom.name.isNotEmpty) return custom.name;
  }
  for (final known in ps5KnownPanels) {
    if (known.port == port) return known.name;
  }
  return '面板 · $port';
}

/// 在线端口对应的访问路径：自定义入口可指定路径，默认根路径。
String ps5PanelPath(int port, Ps5ToolsConfig config) {
  for (final custom in config.customPanels) {
    if (custom.port == port && custom.path.isNotEmpty) {
      return custom.path.startsWith('/') ? custom.path : '/${custom.path}';
    }
  }
  return '/';
}
