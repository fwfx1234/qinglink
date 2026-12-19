import { expect, open, test } from "nsh/test";

test("面板渲染品牌标题、页签与操作提示", async () => {
  const app = await open("./App.tsx");
  const texts = app.texts();
  expect(texts).toContain("QingLink");
  expect(texts).toContain("游戏");
  expect(texts).toContain("窗口");
  expect(texts).toContain("管理");
  expect(texts).toContain("GAMEPAD COMMAND CENTER");
  expect(texts).toContain("XBOX 关闭");
  expect(texts).toContain("修复服务 / 重新授权");
});

test("无数据时显示游戏空态与修复提示", async () => {
  const app = await open("./App.tsx");
  const texts = app.texts();
  expect(texts).toContain("暂无游戏");
  expect(texts).toContain("在手机 App 添加游戏后按 B 返回重新打开");
});

test("面板使用简约现代浅色背景", async () => {
  const app = await open("./App.tsx");
  // 最外层 View 铺满并着浅色背景。
  const root = app.viewStyle("id:root");
  expect(root).not.toBeNull();
  expect(root?.backgroundColor).toBe("#f4f6fbff");
});
