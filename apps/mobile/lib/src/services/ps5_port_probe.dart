/// PS5 局域网端口探测与本机局域网地址选择。
///
/// 只探测内置常用端口目录与自定义入口端口，不做全端口扫描；主机地址由用户
/// 手动填写，不再依赖 UDP 广播发现。本机地址优先选择 Wi-Fi 网段的私有 IPv4，
/// 并与所选 PS5 主机处于同一 /24 时优先，避免在蜂窝/VPN 接口上取到不可达地址。
library;

import 'dart:async';
import 'dart:io';

/// TCP 端口探测与本机地址工具。
class Ps5PortProbe {
  const Ps5PortProbe._();

  /// 探测单个端口是否可接受 TCP 连接。
  static Future<bool> reachable(
    String ip,
    int port, {
    Duration timeout = const Duration(milliseconds: 350),
  }) async {
    try {
      final socket = await Socket.connect(
        ip,
        port,
        timeout: timeout,
        sourceAddress: InternetAddress.anyIPv4,
      );
      socket.destroy();
      return true;
    } on SocketException {
      return false;
    } on TimeoutException {
      return false;
    } catch (_) {
      return false;
    }
  }

  /// 并发探测一台主机的常用面板端口，返回在线端口列表。
  static Future<List<int>> onlinePorts(
    String ip,
    List<int> ports, {
    Duration timeout = const Duration(milliseconds: 400),
  }) async {
    final results = await Future.wait(
      ports.map((port) => reachable(ip, port, timeout: timeout)),
    );
    final online = <int>[];
    for (var i = 0; i < ports.length; i++) {
      if (results[i]) online.add(ports[i]);
    }
    return online..sort();
  }

  /// 本机所有非回环 IPv4 地址，按「更可能是局域网 Wi-Fi 地址」排序。
  ///
  /// [preferredHostIp] 用于同网段加权（与 PS5 同一 /24 的地址排最前）。
  static Future<List<InternetAddress>> localIpv4({
    String preferredHostIp = '',
  }) async {
    final interfaces = await NetworkInterface.list(
      includeLoopback: false,
      type: InternetAddressType.IPv4,
    );
    final entries = <({int score, String name, InternetAddress address})>[];
    for (final nic in interfaces) {
      for (final addr in nic.addresses) {
        if (addr.isLoopback) continue;
        entries.add((
          score: _score(nic.name, addr.address, preferredHostIp),
          name: nic.name,
          address: addr,
        ));
      }
    }
    entries.sort((a, b) {
      final byScore = b.score.compareTo(a.score);
      if (byScore != 0) return byScore;
      return a.name.compareTo(b.name);
    });
    return [for (final entry in entries) entry.address];
  }

  /// 首选局域网 IPv4；没有可用地址时返回空串。
  static Future<String> primaryLanIp({String preferredHostIp = ''}) async {
    final addresses = await localIpv4(preferredHostIp: preferredHostIp);
    return addresses.isEmpty ? '' : addresses.first.address;
  }

  /// 虚拟网卡 / 蜂窝接口关键字：分数下调，避免被选作局域网地址。
  static const _virtualHints = [
    'rmnet',
    'ccmni',
    'pdp',
    'tun',
    'ppp',
    'p2p',
    'dummy',
    'clat',
    'v4-',
  ];

  static int _score(String name, String ip, String preferredHostIp) {
    final lower = name.toLowerCase();
    var score = 0;
    if (lower.startsWith('wlan') ||
        lower.contains('wifi') ||
        lower.startsWith('wl')) {
      score += 30;
    } else if (lower.startsWith('eth') || lower.startsWith('en')) {
      score += 20;
    }
    if (lower.contains('p2p')) score -= 40;
    for (final hint in _virtualHints) {
      if (lower.startsWith(hint) || lower.contains(hint)) {
        score -= 30;
        break;
      }
    }
    if (_isPrivateIpv4(ip)) score += 10;
    final local = ip.split('.');
    final target = preferredHostIp.split('.');
    if (local.length == 4 &&
        target.length == 4 &&
        local[0] == target[0] &&
        local[1] == target[1] &&
        local[2] == target[2]) {
      score += 50;
    }
    return score;
  }

  /// 是否私有 IPv4（10/8、172.16/12、192.168/16）。
  static bool _isPrivateIpv4(String ip) {
    final parts = ip.split('.');
    if (parts.length != 4) return false;
    final a = int.tryParse(parts[0]);
    final b = int.tryParse(parts[1]);
    if (a == null || b == null) return false;
    if (a == 10) return true;
    if (a == 192 && b == 168) return true;
    if (a == 172 && b >= 16 && b <= 31) return true;
    return false;
  }
}
