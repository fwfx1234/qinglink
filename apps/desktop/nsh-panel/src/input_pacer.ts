/**
 * 离散导航输入的节流器：领先触发（leading）+ 尾缘排队（trailing），不丢弃输入。
 *
 * 设计取舍（对照业界做法）：
 * - **debounce（防抖）**：等输入安静一段时间后才执行。适合搜索框等「只要最终结果」的场景，
 *   对页签/光标导航是错的——第一次按键会被延迟到防抖窗口结束，手感明显发粘。
 * - **节流（throttle）**：lodash 默认 `{ leading: true, trailing: true }`，首次立即执行，
 *   冷却窗口内的调用合并到窗口结束再补发一次。这里把「合并成一次」升级为**有界队列**：
 *   页签/方向都是离散增量，每次按压都携带方向，连按两下必须走两格；只留一个尾缘会把
 *   第二下吞掉。队列上限 `maxPending` 防止狂按后的补偿延迟，超出时丢弃最旧的待处理项。
 * - **物理层防抖**：按键触点弹跳与 XInput 单帧丢位已在 Rust 端 `button_edge.rs` 用 40ms
 *   稳定采样滤掉；前端不再用「冷却窗口内直接丢弃」的假节流，否则一次有效按压会被吞。
 */
export interface Pacer<T> {
  /** 提交一次输入；冷却中会排入尾缘队列。 */
  push(value: T): void;
  /** 丢弃尚未补发的排队项并取消定时器（面板关闭 / 模式切换时清理）。 */
  reset(): void;
}

/**
 * 创建有界队列节流器。
 *
 * - `intervalMs`：两次实际生效之间的最小间隔；
 * - `maxPending`：尾缘最多排队多少个待处理输入（默认 4，约一屏页签数量）。
 */
export function createPacer<T>(
  intervalMs: number,
  onFire: (value: T) => void,
  maxPending = 4,
): Pacer<T> {
  let lastAt = -Number.MAX_VALUE;
  const queue: T[] = [];
  let timer: number | null = null;

  const drain = () => {
    timer = null;
    const next = queue.shift();
    if (next === undefined) return;
    lastAt = Date.now();
    onFire(next);
    if (queue.length > 0) timer = setTimeout(drain, intervalMs);
  };

  return {
    push(value: T) {
      queue.push(value);
      while (queue.length > maxPending) queue.shift();
      if (timer !== null) return;
      const wait = intervalMs - (Date.now() - lastAt);
      if (wait <= 0) drain();
      else timer = setTimeout(drain, wait);
    },
    reset() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      queue.length = 0;
      lastAt = -Number.MAX_VALUE;
    },
  };
}
