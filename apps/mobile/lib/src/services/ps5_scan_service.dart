/// PS5 局域网主机发现。
///
/// 依次尝试三条通路：① PS5 原生 UDP 设备发现报文（`SRCH` 到 9302，解析
/// 200 就绪 / 620 待机与 `host-id`、`host-name`）；② 读取本机 ARP 邻居表，
/// 对已通信设备单播 `SRCH` 确认 PS5（可绕过路由器 AP 隔离并直接获得 MAC）；
/// ③ 同 /24 网段 TCP 探测内置常用面板端口与自定义入口端口兜底。
/// 全程不提供手输 IP 入口，主机只能来自扫描结果。
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import '../models/ps5_tools.dart';
import 'ps5_arp_resolver.dart';
import 'ps5_port_probe.dart';

/// 局域网主机发现服务。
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

  /// 扫描局域网 PS5；[panelPorts] 传内置常用端口与自定义端口的并集。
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
    String preferredHostIp = '',
    void Function(String stage)? onStage,
  }) async {
    onStage?.call('UDP 广播发现');
    final udp = await _discover(
      targets: await Ps5PortProbe.broadcastTargets(),
      panelPorts: panelPorts,
      timeout: responseTimeout,
    );
    if (udp.isNotEmpty) return udp;
    if (!allowSubnetFallback) return const [];

    final neighbors = await Ps5ArpResolver.neighbors();
    if (neighbors.isNotEmpty) {
      onStage?.call('邻居表单播探测');
      final unicast = await _discover(
        targets: [
          for (final ip in neighbors.keys)
            if (InternetAddress.tryParse(ip) != null) InternetAddress(ip),
        ],
        panelPorts: panelPorts,
        timeout: const Duration(milliseconds: 900),
        macs: neighbors,
      );
      if (unicast.isNotEmpty) return unicast;
    }

    onStage?.call('同网段端口扫描');
    final fallback = await Ps5PortProbe.probeSubnet(
      panelPorts,
      preferredHostIp: preferredHostIp,
      priorityHosts: neighbors.keys.toList(),
    );
    return [
      for (final host in fallback)
        Ps5Host(
          ip: host.ip,
          ready: host.ready,
          onlinePorts: host.onlinePorts,
          mac: neighbors[host.ip] ?? '',
        ),
    ];
  }

  /// 向 [targets] 发送发现报文并监听响应，再补充面板端口状态。
  static Future<List<Ps5Host>> _discover({
    required List<InternetAddress> targets,
    required List<int> panelPorts,
    required Duration timeout,
    Map<String, String> macs = const {},
  }) async {
    if (targets.isEmpty) return const [];
    final socket = await _bindSourceSocket();
    if (socket == null) return const [];

    final hosts = <String, Ps5Host>{};
    final subscription = socket.listen((event) {
      if (event != RawSocketEvent.read) return;
      final datagram = socket.receive();
      if (datagram == null) return;
      final host = _parseResponse(
        datagram,
        mac: macs[datagram.address.address] ?? '',
      );
      if (host == null) return;
      final existing = hosts[host.ip];
      if (existing == null || (host.ready && !existing.ready)) {
        hosts[host.ip] = host;
      }
    }, onError: (_) {});

    try {
      for (final target in targets) {
        socket.send(discoveryRequest, target, discoveryPort);
      }
      await Future<void>.delayed(timeout);
    } finally {
      await subscription.cancel();
      socket.close();
    }

    if (hosts.isEmpty) return const [];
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
          mac: host.mac,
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
  static Ps5Host? _parseResponse(Datagram event, {String mac = ''}) {
    final text = utf8.decode(event.data, allowMalformed: true);
    if (!text.contains('HTTP/1.1')) return null;
    final ready = text.contains('HTTP/1.1 200');
    final standby = text.contains('HTTP/1.1 620');
    if (!ready && !standby) return null;
    final ip = event.address.address;
    if (ip.isEmpty) return null;
    String field(String name) {
      final match = RegExp(
        r'^\s*' + name + r':\s*(\S+)',
        caseSensitive: false,
        multiLine: true,
      ).firstMatch(text);
      return match?.group(1)?.trim() ?? '';
    }

    final hostType = field('host-type');
    if (hostType.isNotEmpty && !hostType.toUpperCase().contains('PS5')) {
      return null;
    }
    return Ps5Host(
      ip: ip,
      hostId: field('host-id'),
      hostName: field('host-name'),
      ready: ready,
      mac: mac,
    );
  }
}
