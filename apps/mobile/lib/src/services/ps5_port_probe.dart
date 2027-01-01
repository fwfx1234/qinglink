/// PS5 局域网端口探测与同网段兜底扫描。
///
/// 只探测内置常用端口目录与自定义入口端口，不做全端口扫描；
/// 当 UDP 广播被路由器 AP 隔离阻断时，用同 /24 网段的 TCP 探测兜底发现主机。
library;

import 'dart:async';
import 'dart:io';

import '../models/ps5_tools.dart';

/// TCP 端口探测工具。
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

  /// 本机所有 IPv4 地址。
  static Future<List<InternetAddress>> localIpv4() async {
    final interfaces = await NetworkInterface.list(
      includeLoopback: false,
      type: InternetAddressType.IPv4,
    );
    return [
      for (final nic in interfaces)
        for (final addr in nic.addresses)
          if (!addr.isLoopback) addr,
    ];
  }

  /// 广播目标：`255.255.255.255` + 本机各 IPv4 网段的 /24 定向广播。
  static Future<List<InternetAddress>> broadcastTargets() async {
    final targets = <InternetAddress>{InternetAddress('255.255.255.255')};
    for (final addr in await localIpv4()) {
      final parts = addr.address.split('.');
      if (parts.length != 4) continue;
      final subnetBroadcast = '${parts[0]}.${parts[1]}.${parts[2]}.255';
      targets.add(InternetAddress(subnetBroadcast));
    }
    return targets.toList();
  }

  /// 与本机首个 IPv4 同 /24 网段的主机地址列表（排除网络号与广播地址）。
  static Future<List<String>> subnetHosts() async {
    final addresses = await localIpv4();
    if (addresses.isEmpty) return const [];
    final parts = addresses.first.address.split('.');
    if (parts.length != 4) return const [];
    final prefix = '${parts[0]}.${parts[1]}.${parts[2]}';
    return [for (var host = 1; host <= 254; host++) '$prefix.$host'];
  }

  /// 同网段 TCP 兜底扫描：只查 [ports] 中任一端口在线的主机。
  static Future<List<Ps5Host>> probeSubnet(
    List<int> ports, {
    Duration timeout = const Duration(milliseconds: 300),
    int concurrency = 32,
    void Function(int checked, int total)? onProgress,
  }) async {
    final hosts = await subnetHosts();
    if (hosts.isEmpty || ports.isEmpty) return const [];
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
}
