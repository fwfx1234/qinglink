/// 移动端更新模型：GitHub / Gitee Release 的版本解析与比较。
///
/// 版本号形如 `1.0.0+2`（来自 pubspec.yaml）。语义版本三段与 `+` 后的构建号都参与
/// 比较——本项目的构建号是随源码改动递增的序号，忽略它会把 `1.0.0+2` → `1.0.0+3`
/// 误判成同版本。与桌面端 `qinglink_version::is_newer` 保持同一套语义。
library;

/// 更新渠道。两端发布同一批资产，客户端按同一套规则同时查询，任一渠道不可用时
/// 另一条仍能完成更新；版本相同的 release 优先选可下载的，再优先国内可达的 Gitee。
enum UpdateChannel {
  github('GitHub'),
  gitee('Gitee');

  const UpdateChannel(this.label);

  /// 界面展示用的名称。
  final String label;
}

/// 解析后的版本号四元组，可直接按字典序比较。
class ParsedVersion implements Comparable<ParsedVersion> {
  const ParsedVersion(this.major, this.minor, this.patch, this.build);

  final int major;
  final int minor;
  final int patch;
  final int build;

  /// 从 `1.0.0+2` 这样的字符串解析；任一段无效按 0 处理。
  factory ParsedVersion.parse(String value) {
    final plus = value.indexOf('+');
    final core = plus >= 0 ? value.substring(0, plus) : value;
    final build = plus >= 0 ? value.substring(plus + 1) : '0';
    final parts = core.split('.');
    int at(int index) =>
        index < parts.length ? int.tryParse(parts[index]) ?? 0 : 0;
    return ParsedVersion(at(0), at(1), at(2), int.tryParse(build) ?? 0);
  }

  @override
  int compareTo(ParsedVersion other) {
    if (major != other.major) return major.compareTo(other.major);
    if (minor != other.minor) return minor.compareTo(other.minor);
    if (patch != other.patch) return patch.compareTo(other.patch);
    return build.compareTo(other.build);
  }

  /// 本版本是否比 [other] 更新。
  bool isNewerThan(ParsedVersion other) => compareTo(other) > 0;

  @override
  String toString() => '$major.$minor.$patch+$build';
}

/// Release 中检查更新所需的字段（GitHub 与 Gitee 共用）。
class ReleaseInfo {
  const ReleaseInfo({
    required this.tag,
    required this.version,
    required this.channel,
    required this.htmlUrl,
    required this.notes,
    required this.apkUrl,
    required this.apkName,
    required this.checksumUrl,
    this.apkSize = 0,
  });

  /// 完整 tag，例如 `mobile-v1.0.0+3`。
  final String tag;

  /// 去掉前缀的版本号，例如 `1.0.0+3`。
  final String version;

  /// 这条 release 来自哪个渠道，下载与校验必须回到同一个渠道取。
  final UpdateChannel channel;

  /// release 页面地址（iOS 与手动下载用）。
  final String htmlUrl;

  /// 更新说明。
  final String notes;

  /// APK 下载地址；没有 APK 资产时为空。
  final String apkUrl;

  /// APK 文件名。
  final String apkName;

  /// 校验清单 `SHA256SUMS` 的下载地址。
  final String checksumUrl;

  /// APK 的字节数，来自 Release 资产的 `size`。0 表示发布页没给（早期 release）。
  ///
  /// 拿它做下载完整性断言：下到一半断流时文件会明显偏小，这种包如果直接交给
  /// 安装器，系统只会说「安装包未包含任何证书」，看不出是没下完。
  final int apkSize;

  bool get hasApk => apkUrl.isNotEmpty && checksumUrl.isNotEmpty;
}
