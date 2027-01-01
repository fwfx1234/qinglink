/**
 * 快捷面板的启动游戏接线：共享状态机在 `launch_flow.ts`，这里注入面板自己的
 * invoke / 提示条 / 成功延时关面板 / 超时刷新列表。
 */
import { createLaunchFlow } from "./launch_flow";
import { invoke, showMessage } from "./quick_signals";

const flow = createLaunchFlow({
  call: (name, data, timeoutMs, label) => invoke(name, data, timeoutMs, true, label),
  notify: showMessage,
  closePanel: () => {
    void invoke("close_panel", null, 1500, true, "关闭面板");
  },
  refresh: () => {
    void invoke("list_games", null, 8000, true, "刷新游戏");
  },
  launchedMessage: (name) => `已启动「${name}」，即将进入游戏…`,
});

export const launching = flow.launching;
export const launchedId = flow.launchedId;
export const launchTick = flow.tick;
export const startLaunch = flow.start;
export const handleLaunchState = flow.handleState;
