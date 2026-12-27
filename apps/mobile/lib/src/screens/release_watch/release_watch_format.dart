/// 版本更新监控页的时间格式化工具。
///
/// 统一以手机本地时区展示：发布时间只到日期（当天带时分），检查时间精确到分钟，
/// 方便在列表项里直接看出「上次什么时候检查的」。
library;

/// 把 ISO 8601 时间转成简短的本地展示文案（用于版本发布时间）。
String formatReleaseTime(String raw) {
  final parsed = DateTime.tryParse(raw);
  if (parsed == null) return raw;
  final local = parsed.toLocal();
  final now = DateTime.now();
  final date = '${local.year}-${local.month.toString().padLeft(2, '0')}'
      '-${local.day.toString().padLeft(2, '0')}';
  if (local.year == now.year &&
      local.month == now.month &&
      local.day == now.day) {
    return '$date ${local.hour.toString().padLeft(2, '0')}'
        ':${local.minute.toString().padLeft(2, '0')}';
  }
  return date;
}

/// 把检查时间（UTC ISO 8601）转成带时分的本地文案。
///
/// 当天显示「今天 HH:mm」、当年显示「MM-dd HH:mm」、跨年补全年份。
String formatCheckTime(String raw) {
  final parsed = DateTime.tryParse(raw);
  if (parsed == null) return raw;
  final local = parsed.toLocal();
  final now = DateTime.now();
  String two(int value) => value.toString().padLeft(2, '0');
  final clock = '${two(local.hour)}:${two(local.minute)}';
  if (local.year == now.year &&
      local.month == now.month &&
      local.day == now.day) {
    return '今天 $clock';
  }
  if (local.year == now.year) {
    return '${two(local.month)}-${two(local.day)} $clock';
  }
  return '${local.year}-${two(local.month)}-${two(local.day)} $clock';
}
