/// 局域网 ARP 解析：读取邻居表获取设备 MAC，供 PS5 扫描与唤醒使用。
///
/// 流程：先向目标 IP 发几个 UDP 探测包促使内核发起 ARP 请求（PS5 待机时
/// 网卡仍在线会应答），再轮询本机邻居表读取对应 MAC。依次读取
/// `/proc/net/arp`、`ip neigh show`、`arp -n` 三种来源：Android 10+ 可能
/// 拒绝读 `/proc/net/arp`，iOS 沙箱没有命令行工具，全部失败时返回 `null`。
/// 邻居表同时用于扫描兜底：AP 隔离阻断广播时，可从已通信过的设备里筛出 MAC。
library;

import 'dart:async';
import 'dart:io';

/// 按 IP 解析局域网设备的 MAC 地址。
class Ps5ArpResolver {
  const Ps5ArpResolver._();

  /// 常见 MAC 文本形式（`AA:BB:CC:DD:EE:FF` 或 `AA-BB-...`）。
  static final RegExp _macPattern = RegExp(
    r'(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}',
  );

  /// `ip neigh show` 行：`IP dev IFACE lladdr MAC STATE`。
  static final RegExp _ipNeighLine = RegExp(
    r'^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+.*?\blladdr\s+'
    r'([0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5})',
  );

  /// `arp -n` 行中的首个 IPv4。
  static final RegExp _ipPattern = RegExp(r'\b(\d{1,3}(?:\.\d{1,3}){3})\b');

  /// 邻居表轮询次数与间隔：内核 ARP 重试通常在一秒内出结果。
  static const int _attempts = 6;
  static const Duration _interval = Duration(milliseconds: 300);

  /// 触发 ARP 时发送探测包的端口（Wake-on-LAN、PS5 发现、HTTP 各发一次）。
  static const List<int> _probePorts = [9, 9302, 80];

  /// 解析 [hostIp] 对应的 MAC；解析不到返回 `null`。
  static Future<String?> resolve(String hostIp) async {
    final ip = hostIp.trim();
    if (ip.isEmpty) return null;
    await _probe(ip);
    for (var i = 0; i < _attempts; i++) {
      final mac = (await neighbors())[ip];
      if (mac != null) return mac;
      await Future<void>.delayed(_interval);
    }
    return null;
  }

  /// 读取邻居表中的所有 IPv4 → MAC 映射；全部来源不可用时返回空表。
  static Future<Map<String, String>> neighbors() async {
    for (final source in [_procNeighbors, _ipNeighbors, _arpNeighbors]) {
      final table = await source();
      if (table != null && table.isNotEmpty) return table;
    }
    return const {};
  }

  /// 发送 UDP 探测包触发内核 ARP 请求；失败不阻断后续读取邻居表。
  static Future<void> _probe(String ip) async {
    final target = InternetAddress.tryParse(ip);
    if (target == null) return;
    RawDatagramSocket? socket;
    try {
      socket = await RawDatagramSocket.bind(InternetAddress.anyIPv4, 0);
      for (final port in _probePorts) {
        socket.send(const [0], target, port);
      }
    } catch (_) {
      // 无网络权限或地址不可达时忽略，仍尝试读取已有邻居表。
    } finally {
      socket?.close();
    }
  }

  /// 读取 `/proc/net/arp`：`IP type flags hwaddr mask device`。
  static Future<Map<String, String>?> _procNeighbors() async {
    try {
      final file = File('/proc/net/arp');
      if (!await file.exists()) return null;
      final lines = await file.readAsLines();
      final table = <String, String>{};
      for (final line in lines.skip(1)) {
        final cols = line.trim().split(RegExp(r'\s+'));
        if (cols.length < 4) continue;
        final flags =
            int.tryParse(cols[2].replaceFirst('0x', ''), radix: 16) ?? 0;
        // flags 的 0x2 位表示条目已完成（ARP 已应答）。
        if ((flags & 0x2) == 0) continue;
        final mac = _normalize(cols[3]);
        if (mac != null) table[cols[0]] = mac;
      }
      return table;
    } catch (_) {
      // Android 10+ 可能对 /proc/net/arp 返回 EACCES，降级到其它方式。
      return null;
    }
  }

  /// 执行 `ip neigh show`（Linux / 多数 Android）。
  static Future<Map<String, String>?> _ipNeighbors() async {
    try {
      final result = await Process.run('ip', [
        'neigh',
        'show',
      ]).timeout(const Duration(seconds: 2));
      if (result.exitCode != 0) return null;
      final table = <String, String>{};
      for (final line in result.stdout.toString().split('\n')) {
        final match = _ipNeighLine.firstMatch(line);
        if (match == null) continue;
        final mac = _normalize(match.group(2)!);
        if (mac != null) table[match.group(1)!] = mac;
      }
      return table;
    } catch (_) {
      return null;
    }
  }

  /// 执行 `arp -n`（部分系统与 toybox 自带）。
  static Future<Map<String, String>?> _arpNeighbors() async {
    try {
      final result = await Process.run('arp', [
        '-n',
      ]).timeout(const Duration(seconds: 2));
      if (result.exitCode != 0) return null;
      final table = <String, String>{};
      for (final line in result.stdout.toString().split('\n')) {
        final ip = _ipPattern.firstMatch(line)?.group(1);
        if (ip == null) continue;
        final mac = _normalize(_macPattern.firstMatch(line)?.group(0) ?? '');
        if (mac != null) table[ip] = mac;
      }
      return table;
    } catch (_) {
      // 命令不存在或无权限执行。
      return null;
    }
  }

  /// 统一为冒号分隔的大写形式，过滤全 0 / 广播这类无效地址。
  static String? _normalize(String raw) {
    final match = _macPattern.firstMatch(raw.trim());
    if (match == null) return null;
    final mac = match.group(0)!.toUpperCase().replaceAll('-', ':');
    if (mac == '00:00:00:00:00:00' || mac == 'FF:FF:FF:FF:FF:FF') return null;
    return mac;
  }
}
