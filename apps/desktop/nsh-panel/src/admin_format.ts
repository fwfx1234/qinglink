/** 管理窗口的展示格式化：状态文本、链路名称与字节数。 */

export function stringify(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value || "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  return JSON.stringify(value);
}

/** 服务链路状态的中文名。 */
export function linkLabel(service: any): string {
  if (!service) return "未读取";
  if (service.connected) return "已连接";
  switch (service.state) {
    case "connecting":
      return "连接中";
    case "protocol_mismatch":
      return "兼容模式（协议版本不同）";
    case "unauthorized":
      return "未授权（需修复服务）";
    case "unreachable":
      return "无法连接服务";
    default:
      return stringify(service.state);
  }
}

/** 人类可读的字节数。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 相对时间：把「距今秒数」格式化成中文短语。 */
export function elapsedLabel(seconds: number | null | undefined): string {
  if (typeof seconds !== "number" || seconds < 0) return "尚未检查";
  if (seconds < 5) return "刚刚";
  if (seconds < 60) return `${Math.floor(seconds)} 秒前`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  return `${Math.floor(seconds / 3600)} 小时前`;
}
