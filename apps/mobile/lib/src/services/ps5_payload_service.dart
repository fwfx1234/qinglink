/// PS5 局域网 payload 投递服务。
///
/// 9021 elfldr 是裸 TCP socket 服务，靠前 4 字节 magic 识别 ELF/SELF，
/// 不解析 HTTP 请求行与请求头；因此必须用 [Socket] 直发原始字节，
/// 文件来源由 [GithubDownloadService] 统一管理，不依赖 PC 配对。
library;

import 'dart:io';
import 'dart:typed_data';

import '../models/github_downloads.dart';
import 'ps5_port_probe.dart';

/// PS5 payload 投递服务。
class Ps5PayloadService {
  const Ps5PayloadService._();

  /// 手机当前局域网 IPv4（优先 Wi-Fi 网段），取不到返回空串。
  static Future<String> localIp() => Ps5PortProbe.primaryLanIp();

  /// 向 elfldr TCP 端口直发 ELF/SELF 原始字节（仅内存执行，不落盘）。
  ///
  /// elfldr 读取完 payload 后可能立即关闭连接，不返回任何响应；
  /// 因此以「成功连上并写完全部字节」作为发送成功的判据。
  static Future<void> sendToElfldr({
    required String hostIp,
    required int port,
    required DownloadedFile file,
  }) async {
    final bytes = await File(file.path).readAsBytes();
    if (!_hasSupportedMagic(bytes)) {
      throw FormatException(
        '不是 elfldr 支持的 ELF/SELF 文件：${file.fileName}',
      );
    }

    final socket = await Socket.connect(
      hostIp,
      port,
      timeout: const Duration(seconds: 8),
      sourceAddress: InternetAddress.anyIPv4,
    );
    var flushed = false;
    try {
      socket.setOption(SocketOption.tcpNoDelay, true);
      // 服务端读取完可能直接关闭连接，避免 done 产生未捕获异常。
      socket.done.catchError((_) {});
      socket.add(bytes);
      await socket.flush();
      flushed = true;
      await socket
          .close()
          .timeout(const Duration(seconds: 2))
          .catchError((Object error) {
        if (error is SocketException && _isPostSendDisconnect(error)) return;
        throw error;
      });
    } on SocketException catch (error) {
      if (!flushed || !_isPostSendDisconnect(error)) rethrow;
    } finally {
      socket.destroy();
    }
  }

  /// elfldr 识别的三种 magic：ELF、PS4 SELF、PS5 SELF。
  static bool _hasSupportedMagic(Uint8List bytes) {
    if (bytes.length < 4) return false;
    final a = bytes[0], b = bytes[1], c = bytes[2], d = bytes[3];
    return a == 0x7f && b == 0x45 && c == 0x4c && d == 0x46 || // \x7fELF
        a == 0x4f && b == 0x45 && c == 0x3d && d == 0x1d || // PS4 SELF
        a == 0x54 && b == 0x14 && c == 0xf5 && d == 0xee; // PS5 SELF
  }

  /// 数据已写入后服务端主动断连属于正常结束。
  static bool _isPostSendDisconnect(SocketException error) {
    final message = error.message.toLowerCase();
    return message.contains('broken pipe') ||
        message.contains('connection reset') ||
        message.contains('software caused connection abort');
  }
}
