/// PS5 局域网端口探测、广播目标与同网段兜底扫描。
///
/// 只探测内置常用端口目录与自定义入口端口，不做全端口扫描；
/// 当 UDP 广播被路由器 AP 隔离阻断时，用同 /24 网段的 TCP 探测兜底发现主机。
/// 本机地址优先选择 Wi-Fi 网段的私有 IPv4，并与所选 PS5 主机处于同一 /24 时
/// 优先，避免在蜂窝/VPN 接口上取到不可达地址。
library;

import 'dart:async';
import 'dart:io';

import '../models/ps5_tools.dart';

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

  /// 广播目标：`255.255.255.255` + 本机各 IPv4 网段的 /24 定向广播。
  static Future<List<InternetAddress>> broadcastTargets() async {
    final targets = <InternetAddress>{InternetAddress('255.255.255.255')};
    for (final addr in await localIpv4()) {
      final parts = addr.address.split('.');
      if (parts.length != 4) continue;
      targets.add(InternetAddress('${parts[0]}.${parts[1]}.${parts[2]}.255'));
    }
    return targets.toList();
  }

  /// 与 [preferredHostIp]（或首选局域网地址）同 /24 的主机地址列表。
  static Future<List<String>> subnetHosts({String preferredHostIp = ''}) async {
    final addresses = await localIpv4(preferredHostIp: preferredHostIp);
    if (addresses.isEmpty) return const [];
    final parts = addresses.first.address.split('.');
    if (parts.length != 4) return const [];
    final prefix = '${parts[0]}.${parts[1]}.${parts[2]}';
    return [for (var host = 1; host <= 254; host++) '$prefix.$host'];
  }

  /// 同网段 TCP 兜底扫描：只查 [ports] 中任一端口在线的主机。
  ///
  /// [priorityHosts] 中的地址（如邻居表条目）优先探测，缩短发现等待。
  static Future<List<Ps5Host>> probeSubnet(
    List<int> ports, {
    Duration timeout = const Duration(milliseconds: 300),
    int concurrency = 32,
    String preferredHostIp = '',
    List<String> priorityHosts = const [],
    void Function(int checked, int total)? onProgress,
  }) async {
    final subnet = await subnetHosts(preferredHostIp: preferredHostIp);
    if (subnet.isEmpty || ports.isEmpty) return const [];
    final priority = priorityHosts.toSet();
    final hosts = [
      ...priority.where(subnet.contains),
      ...subnet.where((ip) => !priority.contains(ip)),
    ];
    final found = <Ps5Host>[];
    var cursor = 0;

    Future<void> worker() async {
      while (true) {
        final index = cursor++;
        if (index >= hosts.length) return;
        final ip = hosts[index];
        for (final port in ports) {
          if (await reachable(ip, port, timeout: timeout)) {
            final online = await onlinePorts(ip, ports, timeout: timeout);
            found.add(Ps5Host(ip: ip, ready: true, onlinePorts: online));
            break;
          }
        }
        onProgress?.call(index + 1, hosts.length);
      }
    }

    await Future.wait([for (var i = 0; i < concurrency; i++) worker()]);
    found.sort((a, b) => a.ip.compareTo(b.ip));
    return found;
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
