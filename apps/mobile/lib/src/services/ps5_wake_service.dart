/// PS5 唤醒服务：向局域网发送 Wake-on-LAN 魔法封包。
///
/// PS5 处于待机并开启「启用网络唤醒 / 保持与互联网连接」时，网卡会监听
/// 魔法封包；需要所选主机的 MAC 地址。封包同时发往受限广播、本机所在 /24
/// 的定向广播与主机单播地址，提高跨网段/多层交换机下的到达率。
library;

import '../utils/wake_on_lan.dart';
import 'ps5_port_probe.dart';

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

  /// 发送唤醒封包；地址或 MAC 无效时抛出 [FormatException]。
  static Future<void> wake({
    required String hostIp,
    required String macAddress,
  }) async {
    final ip = hostIp.trim();
    final mac = macAddress.trim();
    if (!isValidIpv4(ip)) {
      throw const FormatException('请先填写有效的 PS5 主机 IP');
    }
    if (!isValidMac(mac)) {
      throw const FormatException('请填写有效的 PS5 MAC 地址');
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
  }
}
