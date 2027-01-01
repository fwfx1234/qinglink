/// PS5 唤醒服务：向局域网发送 Wake-on-LAN 魔法封包。
///
/// PS5 处于待机并开启「启用网络唤醒 / 保持与互联网连接」时，网卡会监听
/// 魔法封包；需要所选主机的 MAC 地址。未配置 MAC 时先按主机 IP 做一次
/// 局域网 ARP 解析尝试自动补全，解析不到再提示手动填写。封包同时发往
/// 受限广播、本机所在 /24 的定向广播与主机单播地址，提高跨网段/多层
/// 交换机下的到达率。
library;

import '../utils/wake_on_lan.dart';
import 'ps5_arp_resolver.dart';
import 'ps5_port_probe.dart';

/// 唤醒结果：实际使用的 MAC 地址，以及它是否为自动解析得到。
class Ps5WakeOutcome {
  const Ps5WakeOutcome({required this.macAddress, required this.resolved});

  /// 实际写入魔术封包的 MAC（大写冒号格式）。
  final String macAddress;

  /// `true` 表示由 [Ps5ArpResolver] 按 IP 自动解析，`false` 表示来自用户配置。
  final bool resolved;
}

/// 未填写 MAC 且 ARP 解析失败时抛出，界面据此引导用户手动填写。
class Ps5MacUnresolvedException implements Exception {
  const Ps5MacUnresolvedException(this.message);

  final String message;

  @override
  String toString() => message;
}

/// PS5 Wake-on-LAN 工具。
class Ps5WakeService {
  const Ps5WakeService._();

  /// 默认唤醒端口。
  static const wakePort = 9;

  /// 校验 MAC 地址格式（`AA:BB:CC:DD:EE:FF`、`AA-BB-...` 或 12 位十六进制）。
  static bool isValidMac(String mac) => WakeOnLan.isValidMacAddress(mac);

  /// 校验 IPv4 地址格式（四段 0–255）。
  static bool isValidIpv4(String ip) {
    final parts = ip.trim().split('.');
    if (parts.length != 4) return false;
    for (final part in parts) {
      if (part.isEmpty || !RegExp(r'^\d{1,3}$').hasMatch(part)) return false;
      final value = int.tryParse(part);
      if (value == null || value < 0 || value > 255) return false;
    }
    return true;
  }

  /// 发送唤醒封包。
  ///
  /// [macAddress] 为空或格式无效时，按 [hostIp] 做一次 ARP 解析自动补全；
  /// IP 非法抛 [FormatException]，解析不到 MAC 抛 [Ps5MacUnresolvedException]。
  static Future<Ps5WakeOutcome> wake({
    required String hostIp,
    String macAddress = '',
  }) async {
    final ip = hostIp.trim();
    final configuredMac = macAddress.trim();
    if (!isValidIpv4(ip)) {
      throw const FormatException('请先填写有效的 PS5 主机 IP');
    }
    var mac = configuredMac;
    var resolved = false;
    if (!isValidMac(mac)) {
      final detected = await Ps5ArpResolver.resolve(ip);
      if (detected == null) {
        throw const Ps5MacUnresolvedException(
          '未能自动解析主机 MAC，请手动填写（可在路由器设备列表或 PS5 系统信息中查看）',
        );
      }
      mac = detected;
      resolved = true;
    }
    final localIp = await Ps5PortProbe.primaryLanIp(preferredHostIp: ip);
    final baseIp = localIp.isEmpty ? ip : localIp;
    await WakeOnLan.wake(
      macAddress: mac,
      port: wakePort,
      address: ip,
      networks: [
        WakeNetwork(
          macAddress: mac,
          ipv4Address: baseIp,
          prefixLength: 24,
          broadcastAddress: getSubnetBroadcast(baseIp, 24),
        ),
      ],
    );
    return Ps5WakeOutcome(macAddress: mac, resolved: resolved);
  }
}
