/// 手机本机静态 HTTP 服务：把已缓存的 ElNino 网页提供给 PS5 浏览器。
///
/// 只绑定 IPv4 任意地址的指定端口、只服务缓存目录并拦截目录穿越；
/// 优先由 Android 前台服务保活（见 `ps5_foreground_service.dart`）。
library;

import 'dart:io';

/// 本机静态文件服务。
class LocalStaticServer {
  HttpServer? _server;
  Directory? _root;

  bool get isRunning => _server != null;

  /// 当前实际监听端口，未启动时返回 `0`。
  int get boundPort => _server?.port ?? 0;

  /// 启动服务；[root] 必须是已缓存的静态站目录。
  Future<int> start({required int port, required Directory root}) async {
    if (port <= 0 || port > 65535) {
      throw const FormatException('端口应在 1–65535 之间');
    }
    if (!root.existsSync() || !File('${root.path}/index.html').existsSync()) {
      throw const FileSystemException('破解网页尚未缓存');
    }
    if (_server != null) {
      if (_server!.port == port && _root?.path == root.path) {
        return _server!.port;
      }
      await stop();
    }
    final server = await HttpServer.bind(InternetAddress.anyIPv4, port);
    _server = server;
    _root = root;
    server.listen(_handle);
    return server.port;
  }

  /// 停止服务并释放端口。
  Future<void> stop() async {
    final server = _server;
    _server = null;
    _root = null;
    if (server != null) await server.close(force: true);
  }

  Future<void> _handle(HttpRequest request) async {
    final root = _root;
    if (root == null) {
      request.response.statusCode = HttpStatus.serviceUnavailable;
      await request.response.close();
      return;
    }
    try {
      final rawPath = Uri.decodeComponent(request.uri.path);
      if (rawPath.contains('..') || rawPath.startsWith('\\')) {
        request.response.statusCode = HttpStatus.forbidden;
        await request.response.close();
        return;
      }
      var relative = rawPath.startsWith('/') ? rawPath.substring(1) : rawPath;
      if (relative.isEmpty || relative.endsWith('/')) {
        relative = '${relative}index.html';
      }
      final rootResolved = root.resolveSymbolicLinksSync();
      final file = File('${root.path}/$relative');
      if (!file.existsSync()) {
        request.response.statusCode = HttpStatus.notFound;
        await request.response.close();
        return;
      }
      final resolved = file.resolveSymbolicLinksSync();
      if (!(resolved == rootResolved ||
          resolved.startsWith('$rootResolved/'))) {
        request.response.statusCode = HttpStatus.notFound;
        await request.response.close();
        return;
      }
      final bytes = await file.readAsBytes();
      request.response.statusCode = HttpStatus.ok;
      request.response.headers.contentType = _contentType(file.path);
      request.response.headers.contentLength = bytes.length;
      request.response.headers.set('Cache-Control', 'no-cache');
      request.response.add(bytes);
      await request.response.close();
    } catch (_) {
      try {
        request.response.statusCode = HttpStatus.internalServerError;
        await request.response.close();
      } catch (_) {}
    }
  }

  /// 按扩展名返回 MIME；`.elf` 必须是 `application/octet-stream`。
  static ContentType _contentType(String path) {
    final lower = path.toLowerCase();
    if (lower.endsWith('.html')) {
      return ContentType('text', 'html', charset: 'utf-8');
    }
    if (lower.endsWith('.css')) {
      return ContentType('text', 'css', charset: 'utf-8');
    }
    if (lower.endsWith('.js')) {
      return ContentType('text', 'javascript', charset: 'utf-8');
    }
    if (lower.endsWith('.json')) {
      return ContentType('application', 'json', charset: 'utf-8');
    }
    if (lower.endsWith('.txt')) {
      return ContentType('text', 'plain', charset: 'utf-8');
    }
    if (lower.endsWith('.svg')) return ContentType('image', 'svg+xml');
    if (lower.endsWith('.png')) return ContentType('image', 'png');
    return ContentType('application', 'octet-stream');
  }
}
