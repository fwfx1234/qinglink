/// GitHub 访问加速：按通道偏好生成 API / 资产候选链接。
///
/// 与「版本更新监控」共用 [ReleaseWatchSettings]，只重写 GitHub 域名下的公开地址；
/// Gitee 本身国内可达，保持原样，且仅在版本与 GitHub 主仓库一致时用作镜像加速。
/// 所有候选都只转发同一份数据，下载后仍要经过字节数、SHA-256、包名、versionCode
/// 与签名指纹校验。
library;

import '../models/release_watch.dart';

/// 加速 URL 构造。
class GithubAccel {
  const GithubAccel._();

  /// 国内可用的 GitHub 加速前缀。
  static const proxyPrefix = 'https://gh-proxy.org/';
  static const proxyV6Prefix = 'https://v6.gh-proxy.org/';
  static const fastPrefix = 'https://ghfast.top/';

  /// 是否是 GitHub API 地址（API 只走 gh-proxy 节点，不走 ghfast）。
  static bool isGithubApi(String url) {
    return Uri.tryParse(url)?.host.toLowerCase() == 'api.github.com';
  }

  /// 是否属于需要加速的 GitHub 地址（API / 发布页 / 资产域名）。
  static bool isGithubUrl(String url) {
    final host = Uri.tryParse(url)?.host.toLowerCase() ?? '';
    return host == 'github.com' ||
        host == 'api.github.com' ||
        host.endsWith('.github.com') ||
        host == 'objects.githubusercontent.com';
  }

  /// 用 [prefix] 包装 GitHub 链接；非 GitHub 或前缀非法返回 `null`。
  ///
  /// 支持两种前缀写法：
  /// - `https://gh-proxy.org/` → 拼到完整 URL 前；
  /// - `https://gh-proxy.org/https://github.com` → 视为基址，只替换 host 部分。
  static String? wrap(String prefix, String url) {
    if (!isGithubUrl(url)) return null;
    final trimmed = prefix.trim();
    if (trimmed.isEmpty) return null;
    final normalized = trimmed.endsWith('/') ? trimmed : '$trimmed/';
    final parsed = Uri.tryParse(normalized);
    if (parsed == null ||
        (parsed.scheme != 'https' && parsed.scheme != 'http') ||
        parsed.host.isEmpty) {
      return null;
    }
    final asset = Uri.parse(url);
    final marker = 'github.com/';
    final at = normalized.indexOf(marker);
    if (at >= 0) {
      final base = normalized.substring(0, at + 'github.com'.length);
      return '$base${asset.path}${asset.hasQuery ? '?${asset.query}' : ''}';
    }
    return '$normalized$url';
  }

  /// 按通道优先级返回候选地址（保序去重）；首个失败时依次回退到下一个。
  ///
  /// 同一组候选可同时用于「检查更新」的 API 与「下载更新」的资产：
  /// 默认走 gh-proxy，再尝试备用节点与直连。
  static List<String> candidates(String url, ReleaseWatchSettings settings) {
    if (url.isEmpty || !isGithubUrl(url)) {
      return url.isEmpty ? const [] : [url];
    }
    final isApi = isGithubApi(url);
    final raw = switch (settings.channel) {
      ReleaseWatchChannel.direct || ReleaseWatchChannel.atom => <String>[url],
      ReleaseWatchChannel.custom => [
          if (settings.customPrefix.trim().isNotEmpty)
            wrap(settings.customPrefix, url),
          url,
        ],
      ReleaseWatchChannel.proxy || ReleaseWatchChannel.auto => [
          wrap(proxyPrefix, url),
          wrap(proxyV6Prefix, url),
          if (!isApi) wrap(fastPrefix, url),
          url,
        ],
    };
    return raw.whereType<String>().toSet().toList();
  }
}
