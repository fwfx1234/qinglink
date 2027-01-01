/// PS5 局域网主机发现。
///
/// 发送 PS5 原生 UDP 设备发现报文（`SRCH` 到 9302），解析 200/620 响应；
/// 再对发现的主机探测 [panelPorts]（内置常用端口目录 + 自定义入口端口）。
/// 广播无结果时由 [Ps5PortProbe.probeSubnet] 做同网段 TCP 兜底扫描。
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import '../models/ps5_tools.dart';
import 'ps5_port_probe.dart';

/// UDP 设备发现服务。
class Ps5ScanService {
  const Ps5ScanService._();

  static const discoveryPort = 9302;
  static const sourcePortStart = 9303;
  static const sourcePortEnd = 9319;

  /// PS5 设备发现报文（`\0` 结尾）。
  static final List<int> discoveryRequest = utf8
      .encode('SRCH * HTTP/1.1\ndevice-discovery-protocol-version:00030010\n\n')
      .followedBy([0])
      .toList();

  /// 扫描局域网主机；[panelPorts] 传内置常用端口与自定义端口的并集。
  static Future<List<Ps5Host>> scan({
    List<int> panelPorts = const [
      8084,
      5055,
      8080,
      8085,
      9090,
      7070,
      8888,
      9999,
    ],
    Duration responseTimeout = const Duration(seconds: 3),
    bool allowSubnetFallback = true,
    void Function(String stage)? onStage,
  }) async {
    final discovered = await _discoverUdp(
      panelPorts: panelPorts,
      timeout: responseTimeout,
      onStage: onStage,
    );
    if (discovered.isNotEmpty) return discovered;

    if (!allowSubnetFallback) return const [];
    onStage?.call('同网段端口扫描');
    return Ps5PortProbe.probeSubnet(panelPorts);
  }

  /// UDP 广播发现并解析响应，再补充常用面板端口状态。
  static Future<List<Ps5Host>> _discoverUdp({
    required List<int> panelPorts,
    required Duration timeout,
    void Function(String stage)? onStage,
  }) async {
    final socket = await _bindSourceSocket();
    if (socket == null) return const [];
    onStage?.call('UDP 广播发现');

    final hosts = <String, Ps5Host>{};
    socket.listen((event) {
      if (event != RawSocketEvent.read) return;
      final datagram = socket.receive();
      if (datagram == null) return;
      final host = _parseResponse(datagram);
      if (host == null) return;
      final existing = hosts[host.ip];
      if (existing == null || (host.ready && !existing.ready)) {
        hosts[host.ip] = host;
      }
    }, onError: (_) {});

    try {
      final targets = await Ps5PortProbe.broadcastTargets();
      for (final target in targets) {
        socket.send(discoveryRequest, target, discoveryPort);
      }
      await Future<void>.delayed(timeout);
    } finally {
      socket.close();
    }

    final result = <Ps5Host>[];
    for (final host in hosts.values) {
      final online = await Ps5PortProbe.onlinePorts(host.ip, panelPorts);
      result.add(
        Ps5Host(
          ip: host.ip,
          hostId: host.hostId,
          hostName: host.hostName,
          ready: host.ready,
          onlinePorts: online,
        ),
      );
    }
    result.sort((a, b) => a.ip.compareTo(b.ip));
    return result;
  }

  /// 优先绑定 PS5 协议建议的源端口区间，失败则退回系统分配端口。
  static Future<RawDatagramSocket?> _bindSourceSocket() async {
    for (var port = sourcePortStart; port <= sourcePortEnd; port++) {
      try {
        final socket = await RawDatagramSocket.bind(
          InternetAddress.anyIPv4,
          port,
          reuseAddress: true,
        );
        socket.broadcastEnabled = true;
        return socket;
      } on SocketException {
        continue;
      }
    }
    try {
      final socket = await RawDatagramSocket.bind(InternetAddress.anyIPv4, 0);
      socket.broadcastEnabled = true;
      return socket;
    } on SocketException {
      return null;
    }
  }

  /// 解析 PS5 发现响应（`HTTP/1.1 200 Ok` 就绪 / `620` 待机）。
  static Ps5Host? _parseResponse(Datagram event) {
    final text = String.fromCharCodes(event.data);
    if (!text.contains('HTTP/1.1')) return null;
    final ready = text.contains('HTTP/1.1 200');
    final standby = text.contains('HTTP/1.1 620');
    if (!ready && !standby) return null;
    final ip = event.address.address;
    if (ip.isEmpty) return null;
    String field(String name) {
      final match = RegExp(
        '$name:\\s*(\\S+)',
        caseSensitive: false,
      ).firstMatch(text);
      return match?.group(1)?.trim() ?? '';
    }

    return Ps5Host(
      ip: ip,
      hostId: field('host-id'),
      hostName: field('host-name'),
      ready: ready,
    );
  }
}
