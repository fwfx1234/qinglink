/** nsh 面板入口：同一 bundle 按宿主参数渲染手柄面板或完整管理窗口。 */
import { host, mount } from "nsh";
import { AdminApp } from "./src/admin";
import { QuickPanel } from "./src/quick";

const params = host.params as { mode?: string } | undefined;
mount(params?.mode === "admin" ? AdminApp : QuickPanel);
