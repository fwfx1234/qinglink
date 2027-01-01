/// PS5 局域网 payload 投递服务。
///
/// 通过 9021 elfldr 发送原始字节（仅内存执行、不落盘）；
/// 文件来源由 [GithubDownloadService] 统一管理，不依赖 PC 配对。
library;

import 'dart:io';

import 'package:http/http.dart' as http;

import '../models/github_downloads.dart';
import 'ps5_port_probe.dart';

/// PS5 payload 投递服务。
class Ps5PayloadService {
  const Ps5PayloadService._();

  /// 手机当前局域网 IPv4，取不到返回空串。
  static Future<String> localIp() async {
    final addresses = await Ps5PortProbe.localIpv4();
    return addresses.isEmpty ? '' : addresses.first.address;
  }

  /// 向 9021 elfldr 发送 ELF 原始字节（仅内存执行，不落盘）。
  static Future<void> sendToElfldr({
    required String hostIp,
    required int port,
    required DownloadedFile file,
  }) async {
    final bytes = await File(file.path).readAsBytes();
    final response = await http
        .post(
          Uri.parse('http://$hostIp:$port/'),
          headers: const {'Content-Type': 'application/octet-stream'},
          body: bytes,
        )
        .timeout(const Duration(seconds: 15));
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw HttpException('elfldr 返回 HTTP ${response.statusCode}');
    }
  }
}
