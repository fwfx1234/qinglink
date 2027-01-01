# QingLink 架构

本文档描述 QingLink 当前的进程划分、数据归属与模块职责。**如果只读一份文档就
要改这个项目，读这一份。** 手机协议细节见 [`protocol/v2.md`](../protocol/v2.md) 与
[`protocol/requests.md`](../protocol/requests.md)，构建与排障见 [`development.md`](development.md)。

---

## 1. 设计原则

这四条原则解释了后面所有的结构决定，改动代码时请先确认没有违反它们。

1. **数据只有一个所有者：服务。**
   应用目录、用户重命名、隐藏状态、已配对设备全部由 `QingLinkService.exe`
   （LocalSystem）读写。桌面端和移动端都是它的客户端。
2. **控制端可以换，数据不跟着走。**
   换一台手机、换一个桌面端、甚至换一台 PC 上的另一个用户会话，只要连的是
   同一台 PC，看到的就是同一份数据。这是"数据跟随 PC"的字面含义。
3. **桌面端是薄壳。**
   它只做四件事：托盘图标、配对提示窗口、Xbox 键唤起的 nsh 面板、日志采集与服务租约。
   它**不**直接读写业务数据——它对业务数据（`qinglink.db`、`config\`）没有权限，
   这正是结构上强制这条原则的原因。唯一例外是 `%ProgramData%\QingLink\logs\`：
   那里 ACL 额外给 `BUILTIN\Users` 授予只读，排障时可直接读服务日志（见第 3 节）。
4. **日志与界面绝不能让核心功能起不来。**
   日志目录不可写、前端没构建、托盘注册失败，都必须降级而不是让进程退出。

---

## 2. 组件与数据流

```text
┌──────────────────────────────────────────────────────────────┐
│ QingLinkService.exe          LocalSystem，开机自启 Windows 服务│
│                                                              │
│  · SQLite 数据所有者（应用目录、令牌、设备）                    │
│  · 游戏启动模式协调与进程监视；退出后恢复显示模式                │
│  · Steam 启动确认：launch_scanner_app 后推 launch_state 事件    │
│  · 局域网协议：TCP 3721（HTTP + WS /api/v2/*）                 │
│  · 局域网发现：UDP 3723                                       │
│  · 命名管道服务端 \\.\pipe\QingLinkControlV2（桌面管理通道）     │
│  · 会话输入代理（安全桌面 / 登录前输入）                        │
└───────────┬──────────────────────────────┬───────────────────┘
            │ 命名管道（授权桌面端）          │ TCP/UDP（已配对手机）
            │ DesktopCommand/ServiceResponse│ /api/v2/*
┌───────────┴──────────────────┐   ┌───────┴───────────────────┐
│ QingLink.exe                 │   │ 移动端 App (Flutter)       │
│ 普通用户权限                  │   │ · 控制端，不持有业务数据     │
│                              │   └───────────────────────────┘
│  · 系统托盘图标               │
│  · 配对提示弹窗               │
│  · nsh 手柄面板（唯一可见界面）│
│  · 日志采集与持久化            │
│  · 与服务的租约心跳            │
└──────────────────────────────┘
```

### 两套对外接口的边界

| 接口 | 端口 | 使用者 | 能改业务数据吗 |
| --- | --- | --- | --- |
| `WS /api/v2/events`、`/api/v2/*` | 3721 | 移动端 App | 是：重命名、新增、删除、隐藏、常用/置顶、图标；另有启动应用、管理进程、键鼠 |
| UDP 发现 | 3723 | 移动端 App | 否 |

桌面端与服务端之间只有授权命名管道，不暴露任何 HTTP 端口。桌面端面板与移动端共同读写
**同一份服务端目录数据**（`scanner_apps`），差别只在界面与暴露的字段，不在权限；
完整命令清单见 5.2 节。

---

## 3. 数据存在哪里

| 数据 | 位置 | 所有者 | 说明 |
| --- | --- | --- | --- |
| 应用目录、重命名、隐藏、删除标记、常用/置顶、游戏启动显示模式 | `%ProgramData%\QingLink\qinglink.db` → `scanner_apps` | 服务 | 全部客户端共享 |
| 游戏运行期间的显示器恢复快照 | 同上 → `settings` 的 `launch_display.snapshot` | 服务 | 服务启动或游戏退出时恢复 |
| 最近启动时间与次数 | 同上 → `launcher_usage` | 服务 | `item_id` → `last_launched_at`、`launch_count`，"最近/最常用"排序用 |
| 每类扫描完成时间 | 同上 → `scanner_scan_state` | 服务 | `kind` → `completed_at`；快照的 `scan` 字段由它而来 |
| Steam 游戏 | 同上 → `steam_games` | 服务 | |
| 已配对设备与令牌 | 同上 → `tokens_v2` | 服务 | |
| PC 身份、配对 PIN | `%ProgramData%\QingLink\config\` | 服务 | |
| 桌面端设置（调试日志、手柄窗口） | `%LOCALAPPDATA%\QingLink\qinglink.db` → `settings` | 桌面端 | 每用户 |
| 保持唤醒开关 | `%ProgramData%\QingLink\qinglink.db` → `settings.power.keep_awake` | 服务 | 全局，桌面端与移动端共用 |
| 定时休眠与唤醒计划 | `%ProgramData%\QingLink\qinglink.db` → `settings.power.schedule`、`settings.power.sleep_deadline` | 服务 | 全局，桌面端与移动端共用；由后台调度线程执行 |
| 桌面端日志文本（可读，也是唯一的历史） | `%LOCALAPPDATA%\QingLink\logs\qinglink.<日期>.log` | 桌面端 | 按天轮转，长期保留 |
| 服务端日志文本 | `%ProgramData%\QingLink\logs\QingLinkService.log.<日期>` | 服务 | 桌面端**只读**直读，不经命名管道 |
| 移动端首页快捷键 | 手机 `SharedPreferences` → `home_shortcuts` | 移动端 | 最多保存 12 个组合及加入顺序；方案页可直接固定或移除，触发仍通过服务端 `key_event` |

`%ProgramData%\QingLink` 的 ACL 只给 SYSTEM 与内置管理员完全权限
（`crates/qinglink-storage/src/paths.rs` 里用 `icacls` 强制），业务数据
（`qinglink.db`、`config\`）因此对普通用户权限的桌面端**在结构上不可写**，
它不可能绕过服务直接改业务数据。唯一的例外是 `logs\` 子树：同一个函数额外给
`BUILTIN\Users` 授予 `(OI)(CI)(RX)`，好让桌面端排障时能直接读到
`QingLinkService.log.<日期>` 说明原因，而不是只报一句"服务失败"。

`QINGLINK_DATA_DIR` 环境变量可以覆盖数据目录，用于测试与便携部署。

### 3.1 `scanner_apps` 的关键字段

```sql
id              TEXT PRIMARY KEY   -- 可能是 exe 路径，所以绝不放进 URL 路径段
name            TEXT NOT NULL      -- 扫描得到的原始名（重命名不写这里）
original_name   TEXT NOT NULL      -- 同上，保留用于恢复
display_name    TEXT               -- 用户重命名；NULL/空 表示"用 name"
exe_path        TEXT NOT NULL
icon_base64     TEXT               -- 懒提取；扫描时不批量提图标。恒为 128×128 PNG：
                                   -- 素材居中、最长边铺满画布（见 protocol/v2.md 的图标约定）
icon_path       TEXT               -- 图标取自哪个文件；手动指定时就是该路径
icon_source     TEXT               -- manual/steam/shortcut/executable/image/shell/none
icon_updated_at INTEGER            -- 上次解析图标的 Unix 秒，客户端据此破图标缓存
args            TEXT NOT NULL      -- 启动参数 JSON
category        TEXT               -- 忽略大小写等于 'game' 归 game，否则归 app
source          TEXT               -- StartMenu/Desktop/Steam/Custom/User...
is_hidden       INTEGER            -- 隐藏：不出现在移动端，但数据与重命名都保留
is_deleted      INTEGER            -- 软删除：可被后续扫描重新发现
is_user_added   INTEGER
is_favorite     INTEGER            -- 常用（"我的库"）
is_pinned       INTEGER            -- 置顶到手机首页；置顶会自动加入常用
launch_width    INTEGER            -- 可选的游戏启动分辨率宽度
launch_height   INTEGER            -- 可选的游戏启动分辨率高度
launch_refresh_millihz INTEGER     -- 可选的刷新率，单位毫赫兹
created_at      INTEGER NOT NULL
updated_at      INTEGER NOT NULL
```

**读取时永远用 `COALESCE(NULLIF(display_name,''), name)`。**
所以"恢复原名称"的实现就是 `display_name = ''`，不需要额外分支。

`kind` 只有两个值，由 `AppScanner::catalog_kind(category)` 判定：
`category` **忽略大小写**等于 `game` → `game`，否则 `app`。移动端内部还分
steam/software/other 等更细的标签，管理面不暴露这些。

---

## 4. 桌面端进程模型

`apps/desktop` 是**一个进程、多个角色**。理解线程归属是修改它的前提。

```text
main 线程（也是唯一拥有 Windows 消息队列的线程）
├─ 托盘图标：创建、持有、销毁都必须在这个线程
├─ 配对提示弹窗：手机发起配对时显示，配对成功 / 超时 / 取消后自动隐藏
├─ Windows 消息泵：空闲 50ms 抽一次，有 nsh 窗口打开时 8ms 抽一次；托盘与弹窗事件都依赖它
├─ 主循环：处理 TrayAction / PromptEvent / 手柄事件 / 状态同步
├─ 托盘气泡通知：后台动作（重启服务、切换保持唤醒等）经 mpsc 通道把结论投回主循环，
│  由主循环在 `TrayController::notify` 上弹 Shell_NotifyIcon(NIF_INFO) 气泡；失败不再只写日志
├─ Xbox 键面板：手柄事件到达时弹出 nsh 面板（屏幕右侧抽屉：无边框置顶窗内嵌 AppView，
│  从右滑入/滑出（动画负责显示，不用 SWP_SHOWWINDOW 抢先露出）+ 浅色简约风格；
│  宿主窗用 WS_EX_TOOLWINDOW，不进任务栏。四个页签：游戏 / 窗口 / 进程 / 管理；
│  支持启动/关闭游戏、切换与关闭窗口、结束进程、睡眠、修复服务与重新授权。
│  非模态：`show()` 建窗后立即返回，主循环每拍 `tick()` 轮询手柄/键盘并收口关闭请求；
│  物理按下/松开边沿锁存，关闭后清掉积压 Guide 事件，不用时间节流。
│  游戏/窗口/进程图标按 id 或路径缓存；前端错误经 log_error 上报桌面端日志；
│  列表全部后台拉取，不阻塞建窗
└─ 管理窗口（`nsh_admin.rs`）：同样非模态，托盘左键或右键菜单打开；与手柄面板共用
   同一份 bundle 与 `pump_messages()`，两窗可同时存在、互不阻塞
└─ 退出序列（`exit.rs`）：停 IPC worker → 释放服务租约（不停服务）→ 数据库 → 日志 flush（最后）

qinglink-gamepad 线程（1 个）
└─ 16ms 轮询 XInput：Xbox 键（Guide）上升沿经事件通道交给 main 线程；物理按钮位写入
   共享 `GamepadInput` 供主循环按上升沿处理；摇杆 Y 轴单独按 8000 吸附 / 5000 释放的
   滞回换算成滚动方向（-1/0/+1）写入同一句柄，由面板的加速度状态机每拍读取。摇杆不再
   伪装成方向键：推一下立即动一格、推住 300ms 后按 150ms→40ms 递减间隔连发（Xbox Fast
   Scroll / Steam 按住连发手感），左右轴不参与导航（切页签交给 LB/RB）。每根摇杆轴取所有
   手柄中偏转绝对值最大的值，避免手柄不在首槽位（槽位 0 常被虚拟设备占位）时摇杆恒为
   中位、完全无响应。DLL 缺失或序号不可用时静默禁用，不阻断启动

qinglink-panel-task（临时，按需）
└─ 两扇 nsh 窗口的 host.call 各起一个短线程（`spawn_task` 统一用 catch_unwind 兜底，
   panic 时写日志，避免线程静默死亡）：列游戏 / 启动游戏走 ServiceClient 管道，
   结束进程走 qinglink-windows::process::kill，窗口枚举/激活/关闭与睡眠走
   qinglink-windows（platform_windows / power::sleep），服务状态与修复由
   input_install 提供；结果用 HostReply 应答并用 HostChannel.send 推回 TSX。
   启动游戏是两段式（`nsh_panel/launch.rs`）：handler 立即受理并应答，后台线程最多等
   15 秒服务应答，成功 / 失败 / 超时后经 `launch_state` 事件回传终态；单飞互斥避免连点
   重复拉起。Steam 游戏多一段确认：`steam.exe -applaunch` 只把请求交给 Steam 客户端，
   所以成功先回 `handoff`，再由 `nsh_panel/launch_watch.rs` 以启动前进程基线 + 安装目录
   / 可执行文件名匹配轮询进程表，最多 90 秒，出现游戏进程回 `launched`，到点未出现回
   `unconfirmed`。引擎回调线程绝不阻塞。

qinglink-service-ipc 线程（1 个）
└─ 桌面侧命令经队列串行发出，每次调用独立连接命名管道；服务端每个连接交给
   独立处理线程（见 5.2），慢请求只阻塞它自己

服务租约线程（1 个，ServiceLifecycleManager）
├─ 启动时准备服务（版本不匹配只提醒、不阻断授权），之后每 2 秒发一次心跳 / 注册父进程
└─ 失败按指数退避重试（上限 15 秒）；环境受限与协议不匹配各只报一次
   退出只停租约线程：服务由 SCM 独立管理，不随桌面端退出而停止

临时线程
├─ 提权服务操作（阻塞在 UAC 辅助进程上）
├─ 服务安装状态体检
├─ 配对取消（`qinglink-pairing-cancel`）：主线程不能等的那次管道往返
└─ 文件选择对话框（`qinglink-file-picker`，Shell 选择器要求单线程套间）
```

**这里没有日志写库线程。** 日志不写数据库（见 7.1 节），落盘由
`tracing_appender` 的 non-blocking writer 自己持有的线程完成，桌面端只保留一个
`WorkerGuard` 保证退出时 flush。

推论：

- **不要把托盘操作移出 main 线程**，它要求同线程创建/销毁。保持唤醒的
  `SetThreadExecutionState` 已改由服务进程的常驻线程独占，桌面端一律不得调用。
- **不要在 main 线程上等同步 IO。** 管道调用会阻塞最多 3 秒；配对弹窗的
  「取消配对」因此走 `pairing/cancel.rs` 的专用线程，结论经事件通道回到主循环。
- **不要在主循环里做阻塞 IO。** 管道调用会阻塞最多 3 秒。
- **面板不直接调用只属于 main 线程的东西**：窗口、托盘与配对弹窗只在 main 线程创建/销毁；
  面板需要的本机动作一律经 `HostChannel` 交给后台线程。
- **手柄事件只在 main 线程落地**：轮询线程只发 Xbox 键事件；两扇 nsh 窗口（手柄面板与
  管理窗口）都**非模态**，窗口与 `AppView` 只在 main 线程创建/销毁。`show()` 建窗后立即
  返回，主循环每拍调用 `pump_messages()` 派发托盘/窗口消息，再依次 `nsh_panel::tick()`
  与 `nsh_admin::tick()`：前者读取共享 `GamepadInput` 的按钮边沿与 `GetAsyncKeyState`，
  转成**语义 host 事件**推给 TSX：`nav`（dx 切页签 / dy 移光标）、`confirm`（A 确认）、
  `back`（B 返回/关窗口）、`request_kill`（X 键 / Delete 结束进程，进程页对当前选中项
  执行 kill_process，与确认键解耦防误触）、`input_mode`（最近输入设备，驱动底部按键图例
  实时切换手柄/键盘/鼠标文案）。摇杆 Y 轴单独走 `nsh_panel/stick_scroll.rs` 的加速度
  状态机 `nav`（推一下动一格、推住连续滚动并加速），不与物理方向键共用上升沿；摇杆左右
  轴不产生导航（切页签交给 LB/RB 与物理方向键左右）。XInput 的 Y 轴向上为正 → 列表上一项。
  Xbox 键再次
  按下也关闭（`previous` 初值含当前键态，须松开再按），
  关闭后清掉积压事件；窗口过程与后台动作只置位 `CLOSE_REQUESTED`，真正销毁统一在主循环
  的 `tick()` 收口，因此两扇窗口可同时打开，主循环消息泵不会因弹窗暂停。
  不用键盘消息交给 nsh 焦点系统，因为 nsh 的 View 焦点只由 Tab 移动、方向键默认滚动——
  自绘光标（游戏前端模型）才可手柄操控。
- **面板不阻塞引擎/UI 线程**：`HostChannel` 的回调在 nsh 引擎线程运行且必须立即返回，
  因此列游戏 / 启动 / 结束进程 / 枚举与切换窗口 / 服务状态与修复都在
  `nsh_panel/bridge.rs` 起的后台线程里做；列游戏 / 启动走
  `ServiceClient::call_blocking`（管道），睡眠、`process::kill`、`enum_windows` /
  `focus_window` 是 `qinglink-windows` 的本地调用，结果经 `HostReply` 应答并经
  `host.on` 推回 TSX。切换窗口/启动游戏成功后调 `request_close()` 关面板，避免置顶面板挡住目标窗口。
  nsh 的 `shader` feature（wgpu）已关闭：它会引入 windows 0.61/0.62 两个 `windows-core`
  版本，在 D3D12 处类型冲突；面板只用基础 View/Text，不需要着色器。

---

## 5. 桌面端模块职责

```text
apps/desktop/src/
├── main.rs              唯一入口：进程起始时刻 + 启动顺序接线（cli → bootstrap → main_loop → exit）
├── startup.rs           命令行参数（--startup / --restart-parent / --self-check / --check-service）
├── cli.rs               命令行模式分发：提权辅助进程 / 服务探针 / 正常启动的分流
├── bootstrap.rs         启动装配：数据目录 → 日志 → 数据库 → 桌面状态 → 托盘 → 服务租约
├── main_loop.rs         主循环：托盘事件、配对弹窗、手柄事件、tooltip 同步、Windows 消息泵
├── gamepad.rs           手柄输入（XInputGetStateEx 动态加载 + 后台轮询 + GamepadInput 共享句柄）
├── nsh_panel.rs         Xbox 键唤起的快捷面板：置顶宿主窗口 + nsh AppView 子窗口 + 主循环 tick 输入轮询
│   ├── bridge.rs        HostChannel 装配与异步应答（host.call 必须 resolve/reject；含修复服务与音量）
│   ├── launch.rs        启动游戏两段式 handler：立即受理、15 秒服务超时、launch_state 状态与单飞互斥
│   ├── launch_watch.rs  Steam 启动确认：进程基线 + 安装目录/可执行文件名匹配，90 秒内轮询游戏进程是否出现
│   ├── admin_bridge.rs  完整管理窗口的 admin_* host handler（快照三项并发读取 / 应用 / 6 线程并发图标 / 设备 / 日志 / action）
│   ├── admin_actions.rs 管理窗口 action 表（重命名 / 隐藏 / 常用 / 置顶 / 删除 / 刷新图标 / 撤销设备 / 设置开关等）
│   ├── games.rs         游戏列表、图标缓存、最近启动、启动/结束
│   ├── icon.rs          图标载荷 → data: URL；ICO 容器经解码转 PNG，失败保留 image/x-icon 兜底
│   ├── keyboard.rs      键盘轮询（方向 / Tab / Enter / Esc / Y）映射为与手柄同一套 host 事件
│   ├── media.rs         音量输出通道切换与精简分辨率候选选择 host handler（本机 Win32 直接调用）
│   └── system.rs        窗口/进程枚举与分组、图标解析与缓存、结束进程/关窗
├── nsh_admin.rs         托盘左键打开的完整管理窗口：普通可最小化窗口 + 同一 bundle（mode=admin），非模态可与面板并存
├── state.rs             桌面端共享状态：设置镜像、安全输入安装状态、日志系统与偏好
├── nsh-panel/           面板 TSX 源码与构建产物（nsh CLI 编译为 dist/bundle.js + dist/capabilities.json，均在构建期嵌入二进制）
│   ├── nsh.json         面板元数据与 host 能力声明
│   ├── App.tsx          入口：按 host.params.mode 分发 QuickPanel / AdminApp
│   └── src/             types.ts / ui.tsx / quick*.tsx / admin*.tsx（快捷面板、管理窗口与其子页面）
├── exit.rs              退出序列：停 IPC worker → 释放服务租约（不停服务）→ 数据库 → 日志 flush
├── startup_trace.rs     QINGLINK_STARTUP_TRACE 面包屑（`trace_step`）
├── self_check.rs        --self-check 诊断：托盘图标像素统计 + 注册结果 + PNG
├── preferences.rs       桌面端自己的设置（debug_log 与 panel.gamepad 手柄窗口开关）
├── service_lifecycle.rs 与服务的租约：注册父进程、心跳、退出只释放租约（不停服务）
├── input_install.rs     提权辅助进程入口（`--install-input` 分支），与 input_install/ 同目录
├── input_install/       安全输入服务的安装/修复/启停（含提权辅助进程）
├── service/             命名管道客户端
│   ├── mod.rs           ServiceError（错误按稳定原因分类，调用方不解析错误文本）
│   └── client/          请求-响应、快照轮询与 IPC 线程
│       ├── mod.rs       模块边界：子模块声明与对外重导出
│       ├── handle.rs    交给主循环与面板的调用句柄：发命令、等回执
│       ├── inner.rs     worker 线程与调用方共享的运行时内核
│       ├── runtime.rs   worker 线程生命周期：启动、停机、退出时释放队列
│       ├── worker.rs    worker 主循环：排空调用队列、按退避重连、驱动快照刷新
│       ├── transport.rs 阻塞式传输抽象与真实命名管道实现
│       ├── envelope.rs  请求/响应信封：编解码、协议版本校验与能力协商
│       ├── snapshot.rs  周期快照刷新：状态迁移与变更事件派发
│       └── state.rs     ServiceLinkState / 快照视图 / 事件类型
├── logging/             日志子系统（9 个文件）
│   ├── mod.rs           LogSystem 门面 + 级别热切换 + 文件轮转
│   ├── entry.rs         LogEntry / LogLevel
│   ├── buffer.rs        内存环形缓冲 + 查询谓词 LogFilter + summary()
│   ├── collector.rs     tracing Layer：写入 buffer/broadcast
│   ├── subscriber.rs    订阅器装配 + 日志级别解析 + `set_hook` 崩溃兜底
│   ├── directory.rs     桌面端与服务端两个日志目录的列举（不可读时返回空列表）
│   ├── log_file.rs      文件名白名单校验 + 有界读取（排障时共用）
│   ├── service_log.rs   解析 `QingLinkService` 的滚动文本日志并分页
│   └── system.rs        组装完成的日志系统：内存 sink + 运行时级别开关
├── updater/             自更新执行器（见 9.5）
│   ├── mod.rs           UpdatePhase 状态机 + 快照视图 + 后台任务调度
│   ├── channels.rs      GitHub / Gitee 双渠道并发检查与择优
│   ├── accel.rs         GitHub 加速前缀与候选回退（API / 资产统一：四节点 → 直连）
│   ├── release.rs       GitHub / Gitee 通用的 release 解析、选版与资产匹配
│   ├── github.rs        GitHub Releases API 查询（经 accel 候选通道，JSON 解析失败即换路）
│   ├── gitee.rs         Gitee Releases API 查询
│   ├── http.rs          进程内 WinHTTP 的最小 HTTPS GET（超时、Content-Length 与字节进度回调）
│   ├── checksum.rs      `SHA256SUMS` 解析与校验
│   ├── download.rs      候选回退下载 `.part` + 流式 SHA-256 + 文件级 / 字节级进度
│   ├── install.rs       触发安装：拉起新副本并请求主循环退出
│   └── self_update.rs   `--self-update` 执行器：覆盖目标、重登记服务信任、拉起新进程
├── tray/                托盘子系统
│   ├── mod.rs           模块边界：子模块声明与公开 API 重导出
│   ├── controller.rs    TrayController：窗口/菜单/图标的持有与生命周期
│   ├── window.rs        隐藏消息窗口、窗口过程、事件分发与右键菜单弹出
│   ├── shell.rs         Shell_NotifyIcon 调用与失败判读、重试预算
│   ├── report.rs        注册报告/状态模型、blocked_reason 分类、tooltip 文本
│   ├── menu.rs          菜单定义与 TrayAction 映射
│   └── icon.rs          SVG 光栅化（**必须保留颜色**，见第 6 节）
└── pairing/             配对提示弹窗（见 9.4）
    ├── mod.rs           PairingPrompt 状态机 + PromptEvent
    ├── window.rs        可见窗口与窗口过程（点击 → 事件）
    ├── layout.rs        窗口几何、DPI 换算、子控件创建
    ├── fonts.rs         由系统消息字体派生的两套字体
    ├── cancel.rs        「取消配对」的专用线程
    └── text.rs          弹窗文案
```

### 5.1 服务客户端（`service/`）

设计要点，改它之前请先读这段：

- 每个请求带 `oneshot` 回执通道，调用者拿到**自己的**响应，而不是抢一个共享的
  "最新响应"槽。老的实现是后者，这是它无法收敛的根源之一。
- 队列有界（64）。服务不可用时**快速失败**，不排队等几分钟再执行。
- **变更类命令从不重放。** 超时不代表没执行，所以把失败告诉调用者，让下一次快照
  重新给出事实。
- 能力协商：`Capabilities` 的每个字段都带 `#[serde(default)]`，所以新桌面端连旧
  服务时会得到 `catalog_management: false` 而不是解码失败。桌面端据此对不可用
  命令返回 `UNSUPPORTED`。
- **主线程不能 await。** 配对弹窗的「取消配对」走 `ServiceClient::call_blocking`：
  前置检查、`oneshot` 回执与队列都和 `call` 完全一致，只是改在专用线程上轮询回执，
  不依赖 Tokio 运行时；界面更新仍旧只在主线程发生。

### 5.2 服务端管理命令

`crates/qinglink-protocol/src/service_ipc/command.rs` 的 `DesktopCommand` 是桌面端与服务的
全部管理词汇表（`service_ipc.rs` 只是子模块声明与重导出的门面）：

| 命令 | 作用 | 能力位 |
| --- | --- | --- |
| `Capabilities` | 协商 | — |
| `GetSnapshot { desktop_unlocked }` | 暂停/网络/待配对 | — |
| `SetPaused { paused }` | 暂停对外服务 | `pause` |
| `SetKeepAwake { enabled }` | 保持唤醒开关（开关由服务常驻线程持有） | `keep_awake` |
| `GetPowerSchedule` / `SetPowerSchedule { schedule }` | 定时休眠与唤醒计划（服务统一持久化并调度） | `power_schedule` |
| `CancelPairing { pairing_id }` | 取消配对 | `pairing` |
| `ListDevices { offset, limit }` | 设备分页（含总数） | `devices` |
| `RevokeDevice { device_id }` | 撤销并断开连接 | `devices` |
| `GetCatalog { offset, limit }` | 仅可见应用（移动端视图） | `catalog` |
| `ListApps { kind, offset, limit, query, include_hidden, favorite_only }` | 管理视图，含隐藏；`favorite_only` 只要常用 | `catalog_management` |
| `GetApp { id }` | 单条详情 | `catalog_management` |
| `RenameApp { id, name }` | 写 `display_name`；空名恢复原名 | `catalog_management` |
| `SetAppHidden { id, hidden }` | 可见性 | `catalog_management` |
| `SetAppFavorite { id, favorite }` | 加入 / 移出常用（"我的库"） | `catalog_management` |
| `SetAppPinned { id, pinned }` | 置顶 / 取消置顶到手机首页（置顶自动加入常用） | `catalog_management` |
| `DeleteApp { id }` | 软删除 | `catalog_management` |
| `RescanApps { kind }` | 触发后台扫描 | `catalog_management` |
| `GetAppIcon { id }` | base64 图标 | `catalog_management` |
| `RefreshAppIcon { id, icon_path }` | 重解析并落库图标；`icon_path` 为空走自动来源链 | `app_icon_manage` |
| `ListAppIcons { id }` | 该条目可选的图标文件候选 | `app_icon_manage` |
| `GetCatalogStats` | 分类计数 | `catalog_management` |
| `AddApp { path, name, kind, args }` | 新增自定义条目，id 由规范化路径派生 | `app_add` |
| `LaunchApp { id }` | 在本机启动条目（转发到交互会话） | `app_launch` |

`Capabilities` 的全部字段（都带 `#[serde(default)]`，缺字段即 `false`）：

| 能力位 | 覆盖的命令 |
| --- | --- |
| `management` | **所有**命令的前置条件，为 `false` 时一个命令都不发 |
| `pairing` | `CancelPairing` |
| `pause` | `SetPaused` |
| `devices` | `ListDevices`、`RevokeDevice` |
| `catalog` | `GetCatalog` |
| `catalog_management` | `ListApps`、`GetApp`、`RenameApp`、`SetAppHidden`、`SetAppFavorite`、`SetAppPinned`、`DeleteApp`、`RescanApps`、`GetAppIcon`、`GetCatalogStats` |
| `app_add` | `AddApp` |
| `app_launch` | `LaunchApp` |
| `app_icon_manage` | `RefreshAppIcon`、`ListAppIcons` |
| `keep_awake` | `SetKeepAwake`，以及快照里的 `keep_awake` 字段 |

`Capabilities` 与 `GetSnapshot` 本身不受能力位约束（`management` 除外）。

新增命令一律通过新的能力位（`catalog_management` / `app_add` / `app_launch` /
`app_icon_manage`）门控：旧服务缺字段即为
`false`，桌面端在发命令之前就会返回 `UNSUPPORTED`，界面据此引导"修复服务（升级）"，
而不是把未知命令当成故障。

### 5.2.1 链路状态分类

链路状态由 `apps/desktop/src/service/client/state.rs` 的 `ServiceLinkState` 分类，供主循环
与面板判断该显示"正在连接"还是引导修复。两端是正常的，中间三种失败互不相同：

| 状态 | 判据 | 正确处置 |
| --- | --- | --- |
| `connected` | 收到过快照且握手成功 | — |
| `connecting` | 还没收到过快照，也还没记录过失败（进程刚启动） | 显示"正在连接"，不要引导重装 |
| `protocol_mismatch` | 应答的 `version` 缺失或不等于 `SERVICE_IPC_VERSION`；或应答 `UNKNOWN_COMMAND` | 重装（修复）服务 |
| `unauthorized` | 应答 `UNAUTHORIZED_DESKTOP`（映像路径不符 / 登记文件缺失等身份异常） | 检查安装目录与映像路径；哈希失配已由服务自愈，不再依赖重装 |
| `unreachable` | 传输层失败（管道缺失/被拒/超时） | 安装、启动，或检查执行环境 |

分类之前必须让旧协议的应答**能被解码**：`ServiceResponse` 的 `version` / `request_id`
带 `#[serde(default)]`，否则缺少这两个字段的旧响应会在传输层抛错，被误报成
"cannot receive pipe response"，把真正的版本问题藏起来。

服务端实现在 `services/qinglink-service/src/windows_service_impl/management/`：分发入口是
`command::dispatch`，`catalog_edit` 承担目录写操作，`apps` / `icons` / `devices` /
`pairing` / `catalog` / `lookup` / `record` / `page` / `snapshot` 各管一摊。
**任何修改 `scanner_apps` 的路径都必须调用 `reload_visible_catalog`**，否则内存里
的可见目录缓存不会更新，移动端会继续看到旧数据。`catalog_edit::publish_catalog_change`
统一做这件事，并为两个 kind 都广播 `LauncherCatalogReady` 事件。

控制面还有四项"读 PC 状态 / 改本机状态"的能力，都**不新增 WS 请求类型**（焦点事件只新增推送，
读取走既有代理管道）：

- `get_foreground` 的响应带可选的 `focus_text`：用 UI Automation 读焦点输入框已有文本。
  只认 `Edit` 控件 + `ValuePattern`，密码框、只读、不提供 Value 模式的控件（组合框、
  只暴露文本树的自绘控件）与占位提示（空白归一后比较）一律不返回——`TextPattern` 读的是
  控件文本树，Chromium 系会把 `placeholder` 混在里面，用它回填等于把提示文字当成正文。
  Chromium 系另外按**结构**判断：焦点 `Edit` 带子元素就是 contenteditable 富文本编辑器，
  同样不回填（它的 `Value` 里可能混着占位提示、UIA 无法区分）；纯 `<input>` / `<textarea>`
  是叶子节点，浏览器地址栏、搜索框与普通表单照旧回填。服务进程在 Session 0 下经会话代理
  读取，普通桌面进程直接读本会话。
  前台窗口切换由 `service/window_monitor.rs` 在变化边沿广播 `foreground_changed`（不带
  `focus_text`）：移动端 `SystemController` 订阅主通道事件并写入 `foreground`，首页 Dock
  与控制页窗口卡据此实时刷新，不再依赖进页面/下拉刷新时的 `get_foreground` 拉取。窗口
  操作（最小化/最大化/关闭）用的 `hwnd` 也取自这份 state，因此事件及时到达同样避免操作到
  旧窗口。键盘面板的输入框基线仍每次单独请求 `get_foreground`，不使用事件里的旧值。
- 物理鼠标按键状态由 `service/input_state_monitor.rs` 的后台线程每 250ms 轮询
  `GetAsyncKeyState`，仅在变化时广播 `input_state` 事件，并每 10 秒补发一次让后连上来的
  客户端也能对齐。
- 焦点是否进入输入框走**事件**，不轮询：会话代理里挂 `EVENT_OBJECT_FOCUS`（只收
  `OBJID_CLIENT`），钩子回调只置位一个本进程事件，工作线程被唤醒后读一次
  `has_focus_input()`（只判"焦点元素有没有可写的 `ValuePattern`"，不取文本），
  仅在上升沿（没焦点 → 有焦点）置位跨会话事件 `Global\QingLinkFocusInput`。
  服务进程的 `service/focus_monitor.rs` 阻塞 `WaitForSingleObject` 等这个事件，
  醒来就广播 `focus_input`（无载荷）。空闲时两侧线程都阻塞，不占 CPU，也没有管道流量。
  回调里**不读 UIA**：代理是单线程串行处理管道请求的，一次卡顿会堵住后续所有鼠标 /
  键盘注入，所以真正的读取放在工作线程上。
- **Steam 游戏启动确认走 `launch_state` 事件**（`server/launch_feedback.rs`）：
  `launch_scanner_app` 成功受理 Steam 条目后先广播 `handoff`，再用启动前进程基线 +
  `steamapps\common\<游戏目录>` 前缀 / 主程序文件名匹配新出现的进程（每秒一次，
  最多 90 秒）：出现回 `launched`，到点仍未出现回 `unconfirmed` 并带 `message` 说明。
  无法判断匹配条件的条目直接回 `launched`，不空等确认窗口；同步失败仍由请求的 error
  响应返回。匹配判据与桌面端 `nsh_panel/launch_watch.rs` 相同，两处分开实现是因为
  桌面端不依赖 `qinglink-server`；确认线程只读进程表并广播事件，不阻塞 WS 会话线程。
  手机端由 `LaunchFeedbackController` 订阅该事件，在底部进度条展示提交（20 秒上限）与
  Steam 确认（90 秒上限，看门狗 100 秒）两阶段；非 Steam 条目仍以请求成功为已启动。
- **显示枚举与切换统一走 `qinglink_windows::display` 门面**：Session 0 的服务进程没有
  交互桌面，`EnumDisplayDevicesW` 在那里枚举不到任何"连接到桌面"的显示器，
  `ChangeDisplaySettingsExW` 也不会作用到用户桌面。门面按 `running_in_session_zero()`
  决定本地执行还是把 `get_displays` / `set_display_mode` 转发给会话代理；游戏启动分辨率
  的快照、切换与恢复共用这条路径，所以手机上看到的显示器与服务端切换的是同一块屏。
  列表本身只保留**真实枚举到**的 1080p 及以上模式（不设分辨率上限），同一分辨率按整 Hz
  归档刷新率、最多 4 条，当前模式不在范围内时原样附上；`set_display_mode` 仍按枚举到的
  全量模式校验，存量低分辨率配置不受影响。规则与取舍见
  [`protocol/v2.md`](../protocol/v2.md)「显示设置」。

上述读状态能力复用既有请求与事件通道，不新增 `requests_ws.rs` 的请求枚举。保持唤醒与
定时电源计划新增 `get_keep_awake` / `set_keep_awake` / `get_power_schedule` /
`set_power_schedule` 四个请求类型；为让 `requests_ws.rs` 降到 500 行硬上限以内并移出
§2.3 清单，字段较多的 `GetProcesses` / `AddScannedGames` / `AddCustomDir` /
`UpdateCustomDir` / `AddScannerApp` 载荷已按职责拆到 `requests_ws_catalog.rs` 与
`requests_ws_device.rs`，枚举变体改为引用这些具名载荷类型，线格式不变。

单次响应帧上限 64 KiB（命名管道帧限制），因此分页函数会**按序列化后的字节数**
收缩当前页并返回精确的 `next_offset`，绝不静默丢行。

服务端并发与目录查询（`service_main` / `app_db/query.rs`）：

- **每个连接一个处理线程**：accept 循环把连接交给 `qinglink-ipc-client` 线程执行
  `dispatch::handle_client`，最多同时 16 个（`ClientSlots` RAII 名额，满载按 10ms
  轮询等空位，停机即放弃）；线程句柄定期清理，停机时先 join 所有处理线程，再停网络与
  会话代理。慢请求（整表、图标解析、扫描持锁、3 秒读取超时）因此只阻塞它自己的连接，
  不再堵住桌面端每 500ms 的快照、配对与心跳。
- **目录读取下推到 SQL**：`ListApps` / `GetCatalog` / 隐藏列表 / `GetCatalogStats` /
  `GetApp` / 单条按 id 或规范化路径查找 / `AddApp` 查重都不再先把整表（含
  `icon_base64`）读进内存再过滤。`list_apps` 在 SQL 内完成 kind / 隐藏 / 常用 / 查询词
  LIKE（转义 `%`、`_`、`\`）过滤、按显示名排序、`LIMIT/OFFSET` 与 `COUNT(*)`；
  `catalog_counts` 用 `GROUP BY is_game` 一次聚合；`find_app` 按主键或规范化路径单行
  命中。摘要类型 `DbAppSummary` 只带 `has_icon` 布尔位，不携带图标载荷。
  `AppState::admin_catalog()` 全表接口保留给图标回填等初始化路径，管理命令不再调用它。

### 5.3 crate 清单与职责

7 个 crate 加两个可执行入口；"内部依赖"一列是各自 `Cargo.toml` 的真实取值，
依赖方向规则见 [`.opencode/rules/architecture.md`](../.opencode/rules/architecture.md) §1。

| crate / 入口 | 职责 | 内部依赖 |
| --- | --- | --- |
| `crates/qinglink-protocol` | 跨语言 wire 类型与 JSON schema；本地管理 IPC 协议 `service_ipc.rs` | 无（叶子） |
| `crates/qinglink-domain` | 纯领域类型与状态机（设备配对状态机、领域错误） | 无（叶子） |
| `crates/qinglink-storage` | SQLite 连接池与迁移、`AppPaths`、数据目录 ACL | 无（叶子） |
| `crates/qinglink-version` | 桌面端与服务端共用的产品版本号：语义版本 + 自增构建号，含 Windows 版本资源生成；`is_newer` 供检查更新比较版本 | 无（叶子） |
| `crates/qinglink-discovery` | 局域网发现（UDP 3723 广播请求 + 单播应答） | `qinglink-protocol` |
| `crates/qinglink-windows` | Windows 平台封装：输入注入、显示/音频、进程与电源、安全桌面、单实例、完整性 | `qinglink-protocol` |
| `crates/qinglink-server` | 局域网 `/api/v2/*` 的 HTTP/WS、认证、扫描与目录服务、`scanner_apps` 读写 | `qinglink-protocol`、`qinglink-domain`、`qinglink-storage`、`qinglink-version`、`qinglink-windows` |
| `services/qinglink-service`（`QingLinkService.exe`） | LocalSystem 服务：业务数据所有者、TCP 3721 / UDP 3723、命名管道管理面、会话输入代理 | `qinglink-protocol`、`qinglink-discovery`、`qinglink-server`、`qinglink-storage`、`qinglink-version`、`qinglink-windows` |
| `apps/desktop`（`QingLink.exe`） | 托盘 + nsh 手柄面板 + 日志 + 服务租约与命令代理 | `qinglink-protocol`、`qinglink-storage`、`qinglink-version`、`qinglink-windows`（**不依赖** `qinglink-server`） |

### 5.4 三端职责与构建编排

仓库里有三门语言、四个可独立构建的单元。**产物被谁内嵌，就住在谁下面**——这与 Tauri
把 Rust 放进 `src-tauri/` 是同一种安排：

| 单元 | 目录 | 构建器 | 产物 | 约束 |
| --- | --- | --- | --- | --- |
| Rust 库 | `crates/` | Cargo | 无独立产物 | 依赖方向见 §5.3 与 [`.opencode/rules/architecture.md`](../.opencode/rules/architecture.md) §1 |
| Rust 服务 | `services/qinglink-service` | Cargo | `target\*\QingLinkService.exe` | sidecar：签名后进 `apps/desktop/assets/input/`，由桌面端内嵌安装；该副本是构建产物，**不入库** |
| Rust 桌面端 | `apps/desktop` | Cargo + `build.rs` | `target\*\QingLink.exe` | 内嵌 nsh 面板产物、服务 exe 与自更新执行器；**不依赖** `qinglink-server` |
| nsh 面板 | `apps/desktop/nsh-panel` | nsh CLI 0.10 | `dist/bundle.js` + `dist/capabilities.json` | 标准 NSH TSX 项目；产物入库，由 `build.rs` 用 `include_str!` 嵌入 exe |
| Flutter | `apps/mobile` | Flutter | `apps/mobile/build/**` | android / ios 是交付目标；`windows/` 仅本地调试 |

**构建编排的位置。** 跨语言编排全部在 [`apps/desktop/build.rs`](../apps/desktop/build.rs)：
它把预先编译好的 nsh 面板产物嵌进 exe，服务二进制按约定从
`apps/desktop/assets/input/` 或 `target/{debug,release}/` 取用（前者是构建产物，不入库，见上表）。
服务资源比源码旧时会打 `cargo:warning`。**因此本项目不设脚手架脚本**，构建、运行、校验、
发布一律用语言原生命令，规则见 [`AGENTS.md`](../AGENTS.md) §7。

---

## 6. 托盘子系统（含历史缺陷）

### 6.1 为什么会"托盘图标不显示"

这是本项目真实踩过的坑，五个原因叠加（第 4 条是历史原因，那种实现已经不在代码里）：

1. **图标被转成了纯黑。**
   早期代码把光栅化结果的每个像素 RGB 强制设为 0，只保留 alpha。品牌图标是
   "蓝色圆角方块 + 白色链接图案"，两个元素因此都变成黑色，最终得到一个
   **纯黑方块**：在深色任务栏上完全隐形，在浅色任务栏上只是一个没有细节的黑块。
   `tray/icon.rs` 现在**刻意保留颜色**，模块注释里写明了不要重新引入模板化转换。
2. **托盘注册必须以 shell 的返回值为准。** 当前实现每次调用
   `Shell_NotifyIconW(NIM_ADD)` 都记录其返回值与 `GetLastError`；启动时的短暂失败会由窗口定时器
   重试，收到 `TaskbarCreated` 广播时会重新注册，但不会调用几何探测来臆测图标是否存在。
3. **注册成功与用户当前是否看见图标是两件事。** `Shell_NotifyIcon(NIM_ADD)` 被接受之后，
   再用 `Shell_NotifyIconGetRect` 问一次"图标在哪"：返回坐标说明它确实在通知区域，
   返回错误说明它可能仍在折叠区。两类信息都进报告（`visible` / `verified` / `rect`），
   而不是靠几何探测猜。
4. **历史原因（`tray-icon` 已移除）：依赖那个库时失败是静默的。** 它创建的是
   **隐藏的顶层窗口**（`WS_OVERLAPPED` + `CW_USEDEFAULT`，尺寸 0），并且在 `NIM_ADD`
   失败时**刻意不报错**（它假设"任务栏可能还没准备好，等 `TaskbarCreated` 再说"）。
   结果是：注册被 shell 拒绝、图标只进了折叠区、图标根本没创建，三种情况在它那里
   长得一模一样。现在托盘直接实现在 Win32 外壳 API 上（见下），每一次
   `Shell_NotifyIcon` 的返回值和 `GetLastError` 都会被记录并进入自检报告。换成任何
   托盘 crate 都不会改变这一点：所有实现最终调用的都是同一个 `Shell_NotifyIcon(NIM_ADD)`。
5. **完整性级别不匹配是唯一无法在应用内绕过的失败。** 通知区域只接受与它同级的进程注册
   图标：低于它（受限令牌、低完整性沙箱）或高于它（管理员）都会得到
   `GetLastError=5`。实测在 low 会话里直接调 `Shell_NotifyIconW`、三种标准写法（含/不含
   `NIF_SHOWTIP`、设置/不设置 `NOTIFYICON_VERSION_4`）**全部**返回 FALSE + 5，所以这是
   shell/OS 层面的判决，换实现、加轮询都无济于事。应用能做的是**立刻说清原因**：
   `blocked_reason()` 把"永久拒绝"与"Explorer 还没就绪"分开，前者不再空耗重试预算。

### 6.1.1 直接实现（不走托盘 crate）

`tray/` 只需要五样东西，全部由自己持有，因此每一步都能报告结果：

| 组成 | 做法 | 为什么不用库 |
| --- | --- | --- |
| 接收消息的窗口 | `CreateWindowExW(WS_EX_NOACTIVATE \| WS_EX_TOOLWINDOW, …)` 隐藏顶层窗口 | 不出现在任务栏/Alt-Tab，不抢焦点，同时能接收 Explorer 广播的 `TaskbarCreated` 消息 |
| 图标注册 | `Shell_NotifyIconW(NIM_ADD)`，检查返回值 + `GetLastError` | 失败必须可见，而不是被吞掉 |
| 注册结果核验 | `Shell_NotifyIconGetRect(NOTIFYICONIDENTIFIER)` | 文档化的"图标到底在不在通知区域"查询；它把"注册被拒 / 已被接受但折叠"分开，而不是靠几何探测臆测 |
| 坐标与右键菜单 | `NIM_SETVERSION(NOTIFYICON_VERSION_4)` + `TrackPopupMenu` | v4 才会在回调里带上图标的屏幕坐标，菜单才能贴着图标弹出；设置失败会带 `GetLastError` 记录为警告 |
| 失败分类 | `blocked_reason()` 纯函数：`GetLastError=5` + 完整性级别不一致 = 重试无法修复 | 可恢复失败（Explorer 刚启动）继续按定时器重试；永久失败立刻报错，不空耗 20×250ms 预算 |

图标句柄也不是直接用位图：`icon::bitmap_from_rgba` 用 `CreateDIBSection`（32bpp、
`biHeight` 为负的 top-down）+ 全零掩码位图，再经 `CreateIconIndirect` 合成真正的
`HICON`。把位图当图标交给 shell 会得到一个不可见或纯黑的方块。

### 6.2 自检

```powershell
QingLink.exe --self-check        # 像素统计 + 注册结果 + 服务安装状态
QingLink.exe --check-service     # 单独探一次服务命名管道
```

`--self-check` 输出 JSON 到 stdout（debug 构建是 console 子系统，直接继承终端），
日志走 stderr，所以 `> 文件` 拿到的仍然是一份干净 JSON。字段含义：

| 字段 | 判读 |
| --- | --- |
| `tray_icon.size_px` / `opaque_pixels` / `transparent_pixels` / `distinct_colours` | 像素统计基数；`distinct_colours` 按每通道高 4 位量化后计数 |
| `tray_icon.monochrome` | `true` 表示图标已经退化成单色 → 检查是否有人重新引入了黑色转换 |
| `tray_icon.has_brand_blue` / `has_white_glyph` | 品牌图形是否完整 |
| `tray_icon.icon_handle_ok` | 像素是否成功合成为 `HICON`；`false` 时 `icon_handle_error` 给出原因 |
| `tray_icon.png` | 同时把渲染结果写成 PNG，可以直接用眼睛看 |
| `tray_registration.visible` | `Shell_NotifyIcon(NIM_ADD)` 是否被 shell 接受；`false` = 图标没有注册 |
| `tray_registration.verified` | `Shell_NotifyIconGetRect` 是否确认图标已在通知区域（折叠区也算已注册） |
| `tray_registration.rect` | `GetRect` 返回的真实坐标；`null` = 在折叠区或未注册 |
| `tray_registration.icon_size` | 光栅化图标的像素边长 |
| `tray_registration.error_code` | 上一条失败时的 `GetLastError`（`5` = 拒绝访问） |
| `tray_registration.integrity` / `.shell_integrity` | 本进程与通知区域所有者各自的完整性；不一致时图标一定注册不上 |
| `tray_registration.attempts` | 启动时首次注册就被永久拒绝为 `0`（还没走过重试）；重试路径上为该轮已尝试的重试次数 |
| `tray_registration.blocked_reason` | 非空 = 重试无法修复，字段内容就是处理办法 |
| `tray_registration.detail` | 人类可读的注册结论；从未尝试注册时为"尚未注册" |
| `log_dir_writable` | 日志目录是否可写 |
| `panel.mode` | 固定为 `nsh`；桌面端没有浏览器 UI |
| `service.*` | 安装/运行/哈希比对与 `network_ready`（回环健康协议） |

**完整性级别是"进程实际跑在哪一级"的唯一权威答案。** 启动日志与这份报告都会打印它；
终端是 medium 不代表它启动的子进程是 medium（子进程继承父令牌，low 进程无法创建 medium
子进程），所以排查时以这两个字段为准，而不是以终端或任务管理器为准。

`--check-service` 回答另一个问题：管理管道是否可连。它打印 `probe.ok`、
`probe.code`、完整错误链，以及服务安装状态，因此"服务在运行但管道被环境拒绝"
可以一眼确诊，而不是去重装一个本来正常的服务。

### 6.3 菜单

五项入口，其余管理功能都在 nsh 窗口里：

| 菜单项 | 行为 |
| --- | --- |
| 打开手柄面板 | 唤起 nsh 手柄面板（与 Xbox 键相同） |
| 打开管理窗口 | 打开完整管理窗口；已打开时置前并聚焦 |
| 重启服务 | 提权重启 `QingLinkService`，结果通过 install-state 事件回流；同时经托盘气泡提示"正在请求管理员授权 / 服务已重启 / 重启失败原因"，重复点击或状态不可用也有提示 |
| 保持唤醒 | 勾选项，经桌面管理 IPC 的 `set_keep_awake` 切换服务进程的开关；勾选状态按管理快照同步，成功 / 未生效 / 失败均弹托盘气泡 |
| 退出 | 退出桌面端，服务继续运行（见 6.4） |

托盘气泡由 `TrayController::notify` 调用 `Shell_NotifyIcon(NIM_MODIFY, NIF_INFO)` 发出，
只能在 main 线程操作；`重启服务` / `保持唤醒` 的后台线程不直接碰托盘，而是把
`TrayNotice`（`Info` / `Warning` / `Error`）投进主循环的 mpsc 通道，由主循环每拍排空后
统一弹出。托盘图标尚未注册成 `visible` 时气泡无法挂载，只记日志；`打开手柄面板` 失败
同样走这条通知而不是只写日志。

托盘菜单与移动端控制中心的「保持唤醒」是**同一个开关**：由 `QingLinkService` 进程
用一条常驻线程持有 `SetThreadExecutionState`（系统 + 显示器），状态持久化在服务库
`settings.power.keep_awake` 并在服务启动时恢复。桌面端不再自己调用该系统 API：
托盘经 `set_keep_awake` 命令写入，按管理快照的 `keep_awake` 字段跟随状态变化，
因此手机端切换后 PC 端也会同步。旧服务没有该能力位时，桌面端开关判为不支持。

左键单击直接打开**管理窗口**（`TrayAction::OpenAdmin`）：左键 `WM_LBUTTONUP` 不再走
`OpenUi`，右键才 `TrackPopupMenu`（菜单从不挂在左键上）；管理窗口已打开时再次左键只做
`focus_existing()`（恢复显示并置前聚焦），不重建窗口。

菜单句柄由 `TrayMenu` 持有并在 `Drop` 时 `DestroyMenu`；命令 id 从 1 开始，因为
`TrackPopupMenu` 用 0 表示"用户取消了菜单"——用 0 做 id 会让每次取消都像点了第一项。

### 6.4 退出语义

- **退出**：停 IPC worker → 释放服务租约（**不停止服务**）→ 关数据库 → flush 日志。
  服务由 SCM 独立管理，心跳缺失不会让它退出，因此退出桌面端后手机远程与安全输入照常可用。
- **唯一的服务关闭入口**：管理窗口「维护 → 关闭服务」（`admin_action("stop_service")` →
  `input_install::stop_service_elevated()`），提权经 SCM 停止，会弹 UAC。托盘与管理窗口的
  退出都不停服务；**停止后手机远程与安全输入不可用，需重启服务恢复**。
- **托盘「重启服务」**：只提权重启 `QingLinkService`，不替换桌面端进程；桌面端继续持有托盘与面板。

桌面端不再监听 HTTP，因此没有"先回包再退出"的等待窗口。自更新则由新 exe 副本以
`--self-update` 在启动早期执行：等旧进程退出 → 覆盖目标 → 尽力提权刷新服务二进制 →
拉起新进程。提权失败只记告警、不再让升级失败：新 exe 首连时服务会自动重登记哈希。
这整个流程在装配托盘之前完成，不会占用单实例，也不会启动服务租约。

---

## 7. 日志子系统

### 7.1 两个内存 sink + 一个文件 sink

```text
tracing::info!(..)
      │
      ├─► LogCollector ──────► LogBuffer（5000 条，排障时查"刚刚发生了什么"）
      ├─► fmt layer ────────► 按天轮转的文本文件（历史，长期保留）
      └─► fmt layer ────────► stderr（开发终端；GUI 子系统里写失败也不影响任何东西）
```

console 子系统与 GUI 子系统共用同一套图层：debug 构建是 console 子系统，因此 stderr 直接
落到运行 `cargo run` 的那个终端；release 构建是 GUI 子系统、没有控制台，这一层的写入
不会到达任何地方（无代价）。**等级默认 `info`**；环境变量按 `QINGLINK_LOG_LEVEL`
优先、其次 `RUST_LOG` 的顺序取值，且只在非空白时接管（`logging/mod.rs:618-629`）。
只有轮转文件真正打开成功时才安装文件层：目录不可用时不再"回退到 stderr"，
而是根本不装文件层，避免与控制台层把每条记录写两遍。

**日志不写数据库。** 早期实现把结构化历史放进独立的 `logs.db`，由后台线程批量写入。
那套设计有两个问题：启动时打开 SQLite 池是**无期限的阻塞操作**，数据目录慢、被占用或
被拒绝时应用会卡在启动阶段（表现为"进程活着但端口不开、什么都没有"）；而且用进程内
id 当主键 + `INSERT OR REPLACE` 时，每次重启都会覆盖上一会话的同号记录，历史实际只有
最后一次运行。改成文本文件后，这两类问题都不存在：文件是操作系统保证的追加写，人能直接
读，进程崩了也在。

内存 buffer 满时丢最旧的，不影响文件 sink。磁盘侧不设闸：文本文件按天轮转，保留由
使用者自己清理（这是刻意的——日志的价值在于"事情发生之后还能查到"）。

### 7.2 背压链路

只有内存 buffer 这一道闸：固定 5000 条，最旧的被覆盖。没有 WebSocket 推送，也就没有
200ms 合帧与 `logs/dropped` 事件；nsh 面板的 `log_error` 只是把前端异常写进同一条日志链。

### 7.3 为什么磁盘日志不会拖慢启动

`tracing_appender` 的 `RollingFileAppender` 在目录不可写或文件被占用时**返回错误**，
`file_layer()` 随即只返回一个"没有文件层"的图层（控制台层照常工作）。整个初始化过程
没有数据库连接池、没有重试等待，所以日志系统在数十毫秒内必定完成（见第 9.1 节的启动面包屑）。

### 7.4 查询

排障查询只看内存缓冲，按**写入顺序倒序**——实现是 `entries.iter().rev()`，顺序由
进程内单调递增的 `id` 决定，而不是按 `timestamp_ms` 排序（同毫秒内的多条记录因此
仍按写入次序稳定排列）。`level` 过滤用**显式成员判断**而不是字符串比较——按字典序
`"ERROR" < "INFO"`，直接比较会把严重度顺序弄反。更早的记录直接读按天轮转的文本文件。

### 7.5 级别热切换

`EnvFilter` 通过 `reload` 句柄在运行时切换，两个位置都由**同一段展开逻辑**生成：
`debug` ↔ `info` 都经 `env_directive()` 变成 `QingLink=<级别>,qinglink=<级别>`，
所以启动默认与后续热切换不可能各说各话。裸级别名（如 `QINGLINK_LOG_LEVEL=debug`）必须展开
成大小写两个前缀：`EnvFilter` 的目标匹配区分大小写，而本程序的目标是 `QingLink`、
依赖是 `qinglink_*`，只写一个会把自己所有日志丢掉。

---

## 8. nsh 面板子系统

桌面端没有 HTTP 服务、没有浏览器 UI，也不监听任何 TCP 管理端口。可见界面是两扇 nsh 窗口：
按 Xbox 键唤起的**手柄快捷面板**（`nsh_panel.rs`）与托盘左键（或右键菜单「打开管理窗口」）
打开的**完整管理窗口**（`nsh_admin.rs`）。两者共用同一份 bundle 与 host handler，通过
`host.params.mode`（`quick` / `admin`）分发到不同 TSX 组件；管理窗口是普通可最小化窗口，
不抢手柄面板，也不进手柄面板的抽屉动画。配对弹窗只是入口与补充。

### 8.1 标准 NSH 项目结构

`apps/desktop/nsh-panel/` 是一个标准 TSX 项目：

```text
nsh-panel/
├── nsh.json          name / id / version / build / nsh 版本约束 / capabilities.host
├── App.tsx           入口：按 host.params.mode 分发 QuickPanel / AdminApp
├── App.test.tsx      历史测试（断言旧版单一面板文案；既有文件保留，不作为当前 UI 判据）
├── tsconfig.json     继承 ./.nsh/tsconfig.json
├── .gitignore        忽略 .nsh/ 与 target/
├── src/
│   ├── types.ts      DTO（含音频输出 / 显示器与模式）、分组标签、配色、导航节流与启动超时常量
│   ├── input_pacer.ts  导航输入节流器（领先触发 + 有界尾缘队列，连按不丢）
│   ├── ui.tsx        快捷面板无状态 UI 组件（Header / TabBar / Row / ActionRow / SectionTitle / Spinner / LoadingBlock / Footer / KeyHints）
│   ├── quick.tsx     手柄快捷面板外壳（品牌头、页签栏、页签内容与底部提示条）
│   ├── quick_signals.ts 快捷面板信号、加载态、提示条与 host.call 封装（invoke 超时/忙碌标记）
│   ├── quick_state.ts  页签切换与 TTL 刷新、导航节流、确认动作、进程页展示模型
│   ├── quick_launch.ts 快捷面板启动接线（把面板 invoke / 提示条 / 延时关面板注入共享状态机）
│   ├── launch_flow.ts 启动游戏共享状态机（提交 / Steam 确认两阶段进度、看门狗、launch_state 状态与 handoff 切换）
│   ├── quick_tabs.tsx  四个页签与分辨率选择视图（进程页用虚拟化 List；首次加载占位）
│   ├── admin.tsx     完整管理窗口骨架：分组侧边导航（状态 / 内容 / 系统）、顶栏状态徽标与设置 / 诊断页
│   ├── admin_overview.tsx 概览页：服务状态、目录统计、待配对与安装概览
│   ├── admin_state.ts  管理窗口信号、分页加载、静默调用与图标版本缓存、更新轮询、action 调用与启动流程接线
│   ├── admin_format.ts 展示格式化：状态文本、链路名称、字节数与相对时间
│   ├── admin_ui.tsx  管理窗口基础组件（Badge / Button / Card / StatCard / DataRow / ToggleRow / AppGlyph 等）
│   ├── admin_apps.tsx  应用页：分类 / 搜索 / 添加路径 / 详情编辑 / 图标候选
│   ├── admin_update.tsx 程序更新页：版本对比、阶段说明、下载进度条、上下文主操作与更新说明
│   └── admin_panels.tsx 设备页与日志页
└── dist/             nsh build 产物：bundle.js、bundle.nshc、capabilities.json、app.json
```

`.nsh/` 由 nsh CLI 生成，不编辑也不提交。面板不依赖 `node_modules`；需要改 TSX 时安装
nsh 0.10 CLI，执行 `nsh check apps/desktop/nsh-panel` 与
`nsh build apps/desktop/nsh-panel -o apps/desktop/nsh-panel/dist`。`dist/` **入库**，供本机
直接 `cargo` 编译（`build.rs` 用 `include_str!` 嵌入而不重跑 nsh CLI）；发布流水线以源码为准，
会自行重建 `dist` 再嵌入 exe，不要求提交与源码完全一致的产物。

### 8.2 能力声明与嵌入

`nsh.json` 的 `capabilities.host` 列出面板可调用的每个 host 函数；`dist/capabilities.json`
由 nsh CLI 同步生成。`Bundle::source()` 不会自动读取磁盘上的 capabilities，必须在加载时
显式传入：

```rust
let bundle = Bundle::source(PANEL_BUNDLE.to_owned())
    .with_capabilities_json(Some(PANEL_CAPABILITIES))
    .map_err(anyhow::Error::msg)?;
view.load(bundle.into());
```

漏掉这一步，所有 `host.call` 都会被 nsh 以 `ERR_ACCESS_DENIED` 拦截，表现为界面黄字。
新增 host 函数必须同时改 `nsh.json`、重新 build、重新编译 exe；三者缺一不可。

### 8.3 数据流与应答

首屏参数由 `HostChannel.set_params` 注入本地窗口列表；游戏、进程与服务状态由面板打开后的
后台任务拉取，经 `channel.send` 推给 TSX。所有 `host.call` 都必须在 Rust 侧 `resolve` 或
`reject`，否则 TSX 侧会报 `the embedding app did not answer`。

面板前端捕获到的异常经 `log_error` 回传桌面端日志，避免错误只停在界面上。图标统一由
`nsh_panel/icon.rs` 的 `icon_data_url` 转成 `data:` URL 后随列表返回，前端不做文件读取：
游戏列表图标走与手机端相同的 `GetAppIcon` 链路（管理窗口经 `admin_app_icons` 批量拉取，
复用 `games::fetch_icon`），管理窗口应用列表与快捷面板拿到的是同一份后端图标；ICO 容器
（魔数 `00 00 01 00`）经 `base64_image_to_icon_base64` 解码转成 PNG，失败时保留
`data:image/x-icon` 兜底。缓存按游戏 id 与 `icon_updated_at`、窗口/进程按 exe 路径进行。

`nsh.json` 当前声明的 host 能力共 33 项：基础面板与系统动作、`admin_snapshot` / `admin_apps` /
`admin_app_icons` / `admin_icon_candidates` / `admin_devices` / `admin_logs` / `admin_action`，
程序更新 `update_status` / `update_check` / `update_download` / `update_install`，
以及媒体控制 `get_audio_outputs` / `cycle_audio_output` / `get_displays` /
`get_display_options` / `apply_display_mode`。

**图标载荷预算与服务端一致**：规范化与协议共用 `MAX_ICON_BYTES = 40 KiB`（解码后；base64
约 53 KiB）。桌面管理 IPC 的单帧是 64 KiB（按序列化 JSON 计），旧预算 128 KiB 的载荷
编码后约 174 KiB，永远写不出单帧，服务端只能以“pipe JSON payload exceeds 64 KiB”失败。
规范化按 128 → 96 → 72 → 64 依次降边长重新编码直到装入预算；`GetAppIcon` 读到存量超预算
图标时不再原样返回，而是回退重解析并写回数据库与缓存，保证所有客户端拿到的图标都能
装进一帧。

### 8.4 手柄快捷面板：外观与交互

快捷面板是屏幕右侧抽屉：896px 宽、占满屏高，浅色简约风，`WS_EX_TOOLWINDOW` 不进任务栏、
`AnimateWindow` 负责滑入/滑出。四个页签（游戏 / 窗口 / 进程 / 管理）由 `Header` + `TabBar`
承载，页签可直接点击切换。前三个页签是列表操作：启动 / 结束游戏、切换 / 关闭窗口、结束进程；
进程页按「应用 / 后台进程 / Windows 进程」分组，Y 键切换用户 / 全部进程。管理页按
「电源 / 音量与输出 / 显示 / 服务」分组列出动作：让电脑睡眠、音量减小 / 增大 / 静音、
**切换输出通道**、**切换分辨率**、修复服务 / 重新授权。底部 `Footer` 是固定高度，避免打开
瞬间文案位置跳动；启动中时升级为进度条（旋转指示 + 已等待秒数 / 超时上限 + 细进度线）。

页签数据采用 stale-while-revalidate：面板打开时后台已推送首屏列表，切页签直接命中缓存，
超过 2 秒 TTL 才静默刷新（同一时刻只允许一个刷新在途），失败不更新 TTL；首次为空时显示
旋转占位（正在读取游戏 / 窗口 / 进程列表），而不是误报“暂无 / 没有”。进程页使用虚拟化
`List`：分组标题与进程条目扁平化为一个模型数组，只渲染视口附近的行，选中项按可见范围用
`scrollToIndex` 滚动，避免数百个进程行在切页时整表重建造成卡顿。

**启动游戏**为两段式状态机（`launch_flow.ts` 共享实现，快捷面板经 `quick_launch.ts` 接线）：
前端按下确认后立即在行内显示旋转指示与「启动中… 已等待 N 秒」，底部提示条展示
「N 秒 / 20 秒」进度；
`launch` handler 受理即应答，后台线程调用服务最多等 15 秒（只覆盖转交启动：切换显示模式
与创建进程），成功 / 失败 / 超时经 `launch_state` 事件回传。成功先显示「已启动「名称」，
即将进入游戏…」约 700ms 再关闭面板；失败或超时保留面板并显示原因，超时后静默刷新游戏
列表同步运行状态；前端 20 秒看门狗只兜底宿主异常。单飞互斥（前端信号 + Rust
`ACTIVE_LAUNCH`）保证连按不会重复拉起进程。

Steam 游戏多一段「确认」阶段：`LaunchApp` 对 `steam:` 条目走 `steam.exe -applaunch`，
返回只代表请求已交给 Steam，游戏进程在冷启动 Steam、云同步、着色器编译与反作弊驱动
加载后才会出现，通常 10~60 秒。因此成功先推 `handoff`，前端把进度条切到「Steam 正在
启动「名称」… N 秒 / 90 秒」；Rust 用启动前进程基线与 `steamapps\common\<游戏目录>` /
可执行文件名匹配，每秒轮询一次进程表，最多 90 秒：出现游戏进程回 `launched`（进入关闭
流程），到点未出现回 `unconfirmed`（保留面板、按错误语气提示可能需要登录/更新/校验，
并刷新游戏列表，不当作失败）。前端确认阶段看门狗为 100 秒。

交互同时支持手柄、键盘与鼠标：

- **手柄**：主循环每拍（`nsh_panel::tick`）读共享 XInput 缓存并转成语义事件：LB/RB 切页签、
  方向键移动自绘光标、A 确认、B 返回 / 关窗口、Y 切进程筛选、**X 结束进程**（进程页当前
  选中项，`request_kill` 事件，与确认键解耦防误触）、Xbox 键关闭。所有按钮先经
  `nsh_panel/button_edge.rs` 连续稳定 40ms 采样再取上升沿（滤除肩键微动弹跳与 XInput 单帧
  丢位造成的切页连击），初值含当前键态。前端把输入分成两类处理（`input_pacer.ts`）：
  **导航输入**（LB/RB/左右切页 90ms、方向/摇杆 16ms）用「领先触发 + 有界尾缘队列」节流，
  首次立即生效，冷却窗口内的输入排队补发而不丢弃（连按两下页签走两格，最多排队 4 项），
  对标 lodash `throttle { leading: true, trailing: true }` 并把尾缘从合并一次升级为计数队列；
  debounce 只适合搜索这类“等输入静止”的场景，用在页签/光标的离散增量上会延迟首次按键
  并吞掉中间操作，因此不采用。**提交动作**（A/Enter 确认、返回等）才在 120ms 冷却窗口内
  丢弃连击，防止误触重复执行。Guide 键锁存到物理松开，`clear_pending()` 排空积压事件，
  避免“关闭后立刻重新打开”。**摇杆只做列表上下滚动**：在轮询线程按 8000 吸附 / 5000
  释放的滞回把 Y 轴换算成滚动方向（-1/0/+1），两根摇杆取 Y 偏转更大者、每根轴取所有手柄
  中偏转最大者（防止手柄不在首槽位时摇杆失效）；XInput 的 Y 轴向上为正 → 列表上一项。
  方向交给 `nsh_panel/stick_scroll.rs` 每拍驱动：**推一下立即动一格**（即时反馈），**推住
  300ms 后开始连发**，间隔从 150ms 按 0.82 衰减到最快 40ms（约 25 格/秒，对标 Xbox Fast
  Scroll / Steam Input 按住连发），方向反转或回中即重置计时、再次推动重新从"立即一格"开始。
  物理方向键仍走上升沿（推一下动一格），摇杆左右轴不产生导航——切页签统一交给 LB/RB 与
  方向键左右，符合业界"摇杆滚列表、肩键切页"的惯例。手柄窗口开关关闭时，Xbox 键不再唤起
  面板（管理窗口仍可由托盘打开）。
- **键盘**：`nsh_panel/keyboard.rs` 在同一个 `tick` 里用 `GetAsyncKeyState` 轮询方向键 / Tab /
  Enter / Esc / Y / Delete 的上升沿，映射为与手柄同一套 `nav` / `confirm` / `back` /
  `toggle_filter` / `request_kill`（Delete 结束进程）事件；建窗时 `keyboard::reset()` 以当前
  按下键为基线，不从历史按键触发。
- **鼠标**：`Row`、`TabBar`、`Header` 关闭按钮与 `ActionRow` 均可直接点击，点击即执行
  对应确认 / 切页 / 关闭动作；进程页点击选中项同样结束进程（复用 `killCurrent`）。
- **按键图例实时切换**：手柄、键盘、鼠标三类输入在产生语义事件时都调用
  `set_input_mode(channel, mode)`，后端仅在设备切换时推 `input_mode` 事件；前端 `Footer`
  据此实时显示对应文案（手柄 A/X/B、键盘 Enter/Delete/Esc、鼠标点击）。面板打开时
  `reset_input_mode()` 把后端基线清零，确保首次真实输入必定刷新一次图例。

媒体控制由 `nsh_panel/media.rs` 的 host handler 实现：`get_audio_outputs` / `get_displays`
主动推送当前输出通道与显示器模式快照；`cycle_audio_output` 在枚举到的输出设备中把
默认设备切到下一个并重新读取。分辨率切换不再全量循环：选择「切换分辨率」后进入专用
选择视图，`get_display_options` 按分辨率档位把同一分辨率的多个刷新率压成最多 2 条
（最高刷新率 + 当前模式），合计不超过 8 条候选；手柄上下选、A 确认，由
`apply_display_mode` 按序号应用并重新读取推送结果。两者均调用
`qinglink_windows::platform_windows` 的实现并向前端推送 `message` 提示。

### 8.5 完整管理窗口

托盘左键单击（或右键菜单「打开管理窗口」）调用 `nsh_admin::show()`，在主线程创建普通
`WS_OVERLAPPEDWINDOW | WS_EX_APPWINDOW` 窗口（80% 屏宽高、最小 1040×720、居中、可最小化），
复用同一 bundle 但注入 `mode = "admin"`。窗口已存在时 `show()` 不重建，改为
`focus_existing()`：恢复显示、`AllowSetForegroundWindow` + `SetForegroundWindow` 并把
焦点交给子 `AppView` 窗口。

界面采用左侧 208px 分组导航（按「状态 / 内容 / 系统」分组的七个分区）加右侧内容区：概览 / 应用 /
设备 / 日志 / 程序更新 / 设置 / 诊断；顶栏右侧只保留忙碌、启动进度与最近提示三类状态胶囊。
概览页（`admin_overview.tsx`）展示服务与链路状态、目录统计、待配对卡片、安装与修复；应用页支持
「游戏 / 应用」分类筛选、搜索、添加应用路径、重命名、隐藏、常用、置顶、刷新图标、
从候选图标（`ListAppIcons`，含 ICO 文件）中指定、启动与删除；设备页展示已配对设备并支持
撤销与取消配对，待确认配对显示 PIN；日志页支持搜索、查询与清空内存日志；程序更新页
展示当前/最新版本对比、阶段说明、下载进度条（百分比与字节数）、更新说明与错误，
主按钮按阶段切换为「检查更新 / 立即安装」（下载按钮仅在待下载时可用，见 §9.5）。设置页的
开机自启（注册表）、手柄窗口（持久化偏好，关闭后 Xbox 键不再唤起手柄面板）、保持唤醒
（服务进程）、定时休眠与定时唤醒（服务进程统一持久化与调度，与手机端共用一份计划）、
调试日志（持久化偏好）与诊断页的重启服务、安装状态均通过 `admin_bridge.rs`
的 host handler 完成：

设置类开关（手柄窗口、调试日志）一律**先持久化成功再更新内存镜像**：持久化失败时镜像
保持不变，避免界面已切换、Xbox 键唤起逻辑却已改变的错乱。持久化偏好写入若首次报
`attempt to write a readonly database`（长连接可能因数据库文件被外部检查点/替换而失效），
`Preferences` 会丢弃连接池、重建连接重试一次（`DatabaseService::recycle`）。

`admin_snapshot` / `admin_apps` / `admin_app_icons` / `admin_icon_candidates` /
`admin_devices` / `admin_logs` / `admin_action` / `update_status` / `update_check` /
`update_download` / `update_install`。`admin_action` 把具体动作转交
`nsh_panel/admin_actions.rs` 的 `run_action`；应用页的「启动条目」不走 `admin_action`，
而是与快捷面板共用 `launch_flow.ts` 的启动状态机（`host.call("launch")` + `launch_state`
事件），顶部状态徽标显示「正在启动 / Steam 正在启动 … N 秒 / 上限」进度与成功、超时、
未确认结果，启动成功后不自动关窗。`admin_app_icons` 按
`{id, has_icon, icon_updated_at}` 取最多 100 条有图标的条目，用 6 个线程并发调用
`games::fetch_icon` 返回 `icons` 映射（原串行实现单条最多 2 秒，叠起来超过前端 15 秒
超时，整页被判失败）；`admin_apps` 与 `admin_logs` 均参数化支持分页与过滤。所有
`admin_*` handler 都在 `spawn_task` 的后台线程执行，panic 时记日志并 `reject`，不让
前端 Promise 悬挂。

`admin_snapshot` 对服务端只做短超时读取并降级：`GetSnapshot` / `GetCatalogStats` /
`input_install::inspect()` 三项在 `thread::scope` 内**并行**读取（总耗时取最慢一项，不再串行
叠加 1.5s + 1.5s + 0.5s 健康探测），前两项失败时对应字段为 `null`、原因写入 `remote_error`，
本机设置、安装状态与日志统计照常返回，窗口不会停在“正在读取服务状态…”。前端把用户动作与
后台读取分开：轮询 `update_status`、图标补齐走 `invokeQuiet`（不切「处理中」徽标、不写失败
横幅）；`reload` 带递增序号丢弃切页后的过期应答；应用图标按 `id → icon_updated_at` 版本缓存，
只补拉新增或图标已变化的条目，且按每批 20 个、批间隔 60ms 分批写回信号（`applyIconBatches`），
避免一次写回让列表同一帧挂载全部图片。应用页与日志页的长列表使用虚拟化 `List`（与快捷面板
进程页同一做法）：行内图标、选中态通过 `children` 绑定按行更新，右侧详情在独立绑定作用域读
选中态——图标到达与点选条目只重渲染对应行或详情块，不再整页重建、不丢列表滚动位置；顶栏
状态胶囊（`StatusPills`）挂在独立响应式根上，启动进度每 250ms 的 tick 只重跑胶囊区绑定。
更新状态轮询仅在 `busy` 时每 500ms 拉取，且字段（除
`last_check_secs`）无变化时不写信号，避免整窗重复渲染。界面侧概览 / 应用 / 设备 / 日志 / 程序更新 /
设置 / 诊断各页在首次加载失败时展示 `LoadState` 错误态，已有内容加载失败时展示 `ErrorBanner`，
两者只保留“重新读取”；**安装 / 修复服务的入口全窗口唯一，常驻左侧边栏**
（`admin_action("repair")`），不依赖任何服务数据。因此服务未授权、旧版或离线时，
侧边栏入口始终可见可用，而不是只显示空页。

窗口过程处理 `WM_CLOSE`（请求关闭并复位状态）与 `WM_SIZE`（把子 `AppView` 窗口同步到
客户区尺寸）。创建显示后立即 `SetFocus(Some(view.hwnd()))`，修复默认焦点落在宿主顶层窗口
导致无法键入的问题；`nsh_admin::is_open()` 供托盘判断，`request_exit()` 供面板「退出桌面端」
真正结束进程（`show()` 返回后由主循环读取 `take_exit_requested()` 决定退出）。

### 8.6 服务版本兼容模式

桌面端与服务 IPC 版本不同时不再阻断连接：`envelope.rs` 的 `exchange()` 记告警后按兼容模式
继续，旧服务缺 `capabilities` 时用 `legacy_capabilities()` 兜底；`ServiceLinkState::ProtocolMismatch`
只表示"版本不同、可用能力受限"，`ServiceStatus.version_mismatch` 供界面提示升级。服务租约
心跳同样按兼容模式继续，命令级失败由服务端 `UNKNOWN_COMMAND` 单独拒绝——支持的功能照常可用。

---

## 9. 关键时序

### 9.1 启动

```text
提权辅助进程（--input-service-control）最先处理并退出
→ 参数解析 → --check-service 则探管道并退出（这两步都在任何子系统之前）
（debug 构建是 console 子系统，日志与这些命令的输出直接落在启动它的终端上）
→ 数据目录 resolve
→ 日志系统 → --self-check 则诊断并退出
  （文件层打不开则只保留控制台层，不退出，也不会阻塞）
→ 等待重启父进程（仅 --restart-parent）
→ 单实例互斥体（已存在则激活对方并退出）
→ 会话检查（判定当前会话是否受支持）
→ 数据库迁移 → 注册 qinglink/data
→ Preferences 读取 → 应用调试日志级别（保持唤醒不再走偏好）
→ ServiceRuntime（IPC 线程）
→ 设置镜像（autostart 读注册表；保持唤醒初值 false，等管理快照同步）
→ 桌面状态装配（设置镜像 + 安全输入安装状态 + 更新状态；消费自更新结果文件，无失败则后台检查更新）
→ 托盘创建（NIM_ADD 被拒后：可恢复则定时重试，完整性级别不匹配则立刻报错并提示按 Xbox 键）
→ 配对提示窗口创建（失败则记录警告，桌面端没有 PIN 展示入口）
→ 手柄 Xbox 键监听启动（失败只降级为"快捷键不可用"，不影响启动）
→ 服务租约线程（准备服务并开始心跳，不提权；版本不匹配只提醒不阻断；管道被环境拒绝时明确说明原因）
→ 主循环
```

这段顺序由 `cli.rs`（前两行）、`bootstrap.rs`（数据目录 → 服务租约）、`main_loop.rs`（主循环）
与 `exit.rs`（退出）实现，`main.rs` 只做接线；退出顺序（IPC → 服务租约 → 数据库 → 日志 flush）
同理见 `exit.rs`。改顺序必须同时改这里和代码。

注意顺序：**日志在数据库之前**（这样后面任何一步失败都还有 stderr 可看）；
**单实例在数据库 / 服务 / 托盘之前**（第二次启动只通知持有者并退出，不做任何初始化）；
**会话检查也排在数据库之前**，不受支持的会话不必先打开数据库。

设 `QINGLINK_STARTUP_TRACE=1` 时每个阶段都会往 stderr 打一条带耗时的面包屑，
"进程活着但什么都没发生"因此可以定位到具体一行而不需要调试器。单条格式是
`[qinglink-startup] +{:>7.3}s pid={} {step}`（`startup_trace.rs` 的 `trace_step`），正常启动路径共 17 条；
耗时随机器变化，下面是形状示例：

```text
[qinglink-startup] +  0.000s pid=12345 main entered
[qinglink-startup] +  0.009s pid=12345 startup options parsed
[qinglink-startup] +  0.023s pid=12345 data directory resolved
[qinglink-startup] +  0.034s pid=12345 logs initialised
[qinglink-startup] +  0.041s pid=12345 single instance acquired
[qinglink-startup] +  0.052s pid=12345 session checked
[qinglink-startup] +  0.061s pid=12345 application database migrated
[qinglink-startup] +  0.068s pid=12345 application database registered
[qinglink-startup] +  0.079s pid=12345 preferences loaded
[qinglink-startup] +  0.081s pid=12345 service transport started
[qinglink-startup] +  0.082s pid=12345 install state probing started
[qinglink-startup] +  0.084s pid=12345 desktop state assembled
[qinglink-startup] +  0.128s pid=12345 tray registration attempted
[qinglink-startup] +  0.128s pid=12345 pairing prompt created
[qinglink-startup] +  0.128s pid=12345 gamepad watcher started
[qinglink-startup] +  0.129s pid=12345 service lease thread started
[qinglink-startup] +  0.129s pid=12345 entering the main loop
```

`--restart-parent`、`--check-service`、`--self-check` 与提权辅助进程会各插入一条
自己的面包屑（`restart parent exited` / `running the service probe` /
`running the self check` / `helper command dispatched`），所以实测条数可能多于 17。
手柄监听或配对弹窗创建失败时不产出对应面包屑，因此实测条数也可能少于 17。

### 9.2 重命名一个应用

```text
移动端 WS rename_app {id, name}
→ 服务端校验（≤128 字符、无控制字符；空名表示恢复原名）
→ 服务写 display_name → reload_visible_catalog → 广播 LauncherCatalogReady
→ 服务返回 {id, name, renamed}
→ 手机收到 catalog_changed → 重新拉取当前页
→ 桌面端面板下次打开时经 ServiceClient 拉取，看到同一份新名字
```

桌面端面板不提供目录写入，只读服务事实；这保证手机与 PC 上的展示来自同一处数据。

### 9.3 触发扫描

```text
移动端 WS scan_apps {kind}
→ 服务检查是否正在游戏（是则 CONFLICT）
→ 服务起后台线程扫描（scan_gate 串行化，避免两个扫描抢磁盘）
→ 立即返回 accepted
→ 扫描完成后 reload_visible_catalog + 广播
→ 手机收到 catalog_changed(reason=scan_finished) → 刷新列表与统计
→ 桌面端面板下一次拉取游戏列表时看到新条目
```

### 9.4 配对弹窗

```text
手机 POST /api/v2/pairing/requests
→ 服务生成 6 位配对码（crates/qinglink-server/src/server/pairing.rs）
→ 桌面端每 500ms 的快照轮询读到 pending_pairing（含码与 expires_at_unix）
→ 主循环 sync_pairing_prompt：出现新请求 → pairing/window.rs 弹出置顶窗口

手机输入配对码并 confirm，或请求到期（60 秒）
→ 服务快照里 pending_pairing 变 None
→ 主循环的下一次 sync 隐藏窗口（最迟一次轮询 + 一个 50ms 节拍）

窗口上的「取消配对」
→ WM_COMMAND → PromptEvent::CancelRequested
→ 主循环起 qinglink-pairing-cancel 线程 → ServiceClient::call_blocking(CancelPairing)
→ 结论经 PromptEvent::CancelFinished 回到主循环 → 记录日志 + 隐藏窗口
```

要点：

- **窗口不自己判断结局。** 配对成功、超时、被取消、桌面锁屏、服务断开，最终都表现为
  `pending_pairing == None`，所以只有一条隐藏路径；新增结束条件不必再改窗口。
- **取消后不能被迟到快照弹回来。** 取消是异步的，而快照最多滞后 500ms；控制器记下被
  压住的 `request_id`，直到它真正从快照里消失。
- **锁屏不下发 PIN。** 服务在 `desktop_unlocked == false` 时把 `pending_pairing` 清空，
  因此锁屏时既不会弹窗也不会有可用的配对码（与 §10 一致）。
- **PIN 不进日志。** `PendingPairing` 没有 `Debug`，`PairingPrompt` 的手写 `Debug`
  只打印 `request_id`（与 §8.6 同一约定）。
- 窗口创建失败不是启动失败，但桌面端没有第二处 PIN 展示入口，配对会按超时结束。

### 9.5 程序自更新

更新源按 tag 前缀分流：`desktop-v<语义版本>+<构建号>` 与
`mobile-v<语义版本>+<构建号>`。桌面端只认前者，移动端只认后者，互不干扰。检查时拉取
releases 列表，按通道前缀过滤，用 `qinglink_version::is_newer`（桌面）或
`ParsedVersion`（移动端）比较；`+` 后的构建号参与比较——它是源码改动的递增序号。
桌面端与移动端均并发查 GitHub 与 Gitee（同 tag、同文件名，GitHub Actions 发布后直接搬运到 Gitee），
单渠道失败降级，版本高者优先，版本相同优先可安装者（移动端）、再优先 Gitee（国内下载
更快）；下载与校验始终回到命中渠道，不跨渠道混用地址。

**GitHub 加速（桌面端）**：`updater/accel.rs` 与移动端 `GithubAccel` 共用同一组内置加速前缀
（`gh-proxy.org`、`gh-proxy.com`、`v6.gh-proxy.org`、`ghfile.geekertao.top`），对
`api.github.com` / `github.com` / `*.githubusercontent.com` 等地址按「四节点 → 直连」生成
候选。GitHub API 检查（`http::get_text` + JSON 解析）与更新文件下载（`download.rs`）逐个尝试
候选：某节点返回错误页（非 JSON）、HTTP 非 2xx、连接超时或下载后 SHA256 不符，都删除临时
文件并换下一个候选，全部失败才汇总各通道原因报错。`http.rs` 为 WinHTTP 会话设置解析 / 连接
6s、发送 15s、接收 30s 超时，避免死节点拖住流程；并读取 `Content-Length`、在每个数据块写入
后回调字节进度，与文件级进度共同驱动 `UpdateView.progress`。更新文件先写 `<name>.part`，
流式 SHA256 校验通过后再原子改名为正式文件名，绝不留下半截或未校验的更新文件。

桌面端在管理窗口「程序更新」页提供完整的检查/下载/安装入口（见 17.9 节界面分区）：
`nsh_panel/update.rs` 复用 `updater/` 的双渠道查询、清单校验与下载模块，状态写入
`DesktopState::update`（`SharedUpdateState`），前端经 `update_status` 轮询进度，
`update_check` / `update_download` / `update_install` 三个动作分别派生后台线程；`check` /
`download` / `auto_check` 在派生前先同步写入 `checking` / `downloading` 状态，前端调用返回后
立刻能读到 `busy` 并开始轮询（否则线程启动竞态会让轮询在第一拍看到空闲而停止）。启动阶段
`bootstrap` 自动检查一次；发现新版本即自动下载并校验，停在 `ready` 等待用户手动安装。
安装刻意不自动执行——它会退出桌面端并要求 UAC，必须是一次明确的用户操作。

安装触发后由新 exe 副本以 `--self-update` 启动独立进程完成替换：

1. 新 exe 副本等旧进程退出 → 用自身覆盖目标路径。
2. **尽力提权刷新服务二进制**：成功则同步更新内嵌服务；失败（用户取消 UAC / 受限会话）
   只记告警，不阻断升级。桌面端哈希无需在此登记——服务在身份校验通过时自行刷新
   `trusted-desktop.json`，新 exe 首连即可恢复授权（见 §10）。
3. 拉起新进程。替换必须由另一个进程完成（Windows 无法覆盖运行中的 exe），执行器逻辑
   已编译进桌面端本体，不再单独发布更新器 exe。
4. 结果经 `--result` 文件回传：先写结果再拉起，新进程在 `bootstrap` 阶段消费该文件，
   失败原因写入 `SharedUpdateState` 供更新页展示；服务二进制未刷新时可在管理窗口点
   侧边栏「安装 / 修复服务」补装。

下载用 **进程内 WinHTTP**（`windows` crate 的 `Win32_Networking_WinHttp`）而非引入 HTTP client
crate 或派生子进程：本项目是纯 Windows 程序，reqwest 会为 wasm 目标拖进用不到的依赖
（web-sys 等），在受限网络下拉不下来。WinHTTP 随系统自带、自动遵循系统代理与 TLS
（Schannel），全程无子进程、无闪窗。

早期版本曾借 `powershell.exe -Command Invoke-WebRequest` 下载，但在装有 HIPS 类安全软件
（如火绒）的机器上会被拦：桌面程序派生 PowerShell 执行网络请求时，子进程以退出码 5 静默
退出、stderr 为空（手动终端执行却正常），"检查更新"因此恒失败。改 WinHTTP 后彻底规避此
类进程派生拦截。请求开启 `WINHTTP_OPTION_REDIRECT_POLICY_DEFAULT` 跟随 GitHub→CDN 的重定向
（禁止 HTTPS→HTTP 降级），显式带 `User-Agent`（GitHub API 要求），并检查 HTTP 状态码，
4xx/5xx 直接失败以免把错误页当更新文件写入。`update.rs` 的 fail 分支记日志，失败原因可见。

响应体一律落盘再用 Rust 读回：`http::get_text` 走临时文件
（`%TEMP%\qinglink-<pid>-<纳秒>-<序号>.tmp`），按 UTF-8 读回后即删，避免编码转换歧义。

移动端流程：设置页「检查更新」进入独立页面；双渠道并发查询后，Android 从命中渠道下载
APK 并校验后经 `PackageInstaller` 安装（`InstallChannel.kt`，需 `REQUEST_INSTALL_PACKAGES`），
失败时带回系统原始原因；iOS 无法侧载，只提供跳转到命中渠道 Release 页面的入口。

---

## 10. 安全边界

- 桌面端不监听任何 HTTP 端口；唯一管理通道是授权命名管道。服务端核对三项身份：管道
  DACL（SYSTEM / 管理员 / 交互用户）、会话 SID 与交互会话、令牌用户属于该会话用户。
  映像路径与哈希（`trusted-desktop.json`）都不再是硬身份凭据：只要 DACL + 会话 SID +
  令牌用户三项通过，路径或哈希失配只记提醒，由服务以 LocalSystem 权限原子重写登记文件
  刷新为当前实际映像，因此重新打包 / 自升级 / 换位置启动后首连即恢复授权，无需提权重装。
  服务二进制版本与桌面端内嵌资源不一致时同样只记提醒、按兼容模式授权（旧版服务仍能应答
  心跳与管理命令），不作为拒绝条件。真正的安全边界是 DACL + 会话 SID + 令牌用户三项，未放宽。
- 业务数据（`qinglink.db`、`config\`）的 ACL 只给 SYSTEM 与管理员，普通用户进程无法
  绕过服务改写；`logs\` 子树额外给普通用户只读，那只是诊断文本，不含业务状态。
- 管道请求由服务端做桌面身份校验（`authorization::desktop`，核对会话与令牌完整性）。
- 配对 PIN 在桌面已锁屏时不下发（快照会清空 `pending_pairing`）。
- nsh 面板的 `capabilities.host` 白名单决定它能调用哪些宿主函数；未声明的 `host.call`
  由 nsh 运行时拦截，不靠前端自觉。
- 桌面管理 IPC 响应帧有 64 KiB 上限（按序列化 JSON 计）：分页函数按字节收缩；图标载荷
  统一受 `MAX_ICON_BYTES = 40 KiB`（解码后）预算约束，超预算时按 128 → 96 → 72 → 64
  降边长重编码，存量超预算图标读取时回退重解析，防止一条记录撑爆帧或写入失败。

---

## 11. 有意不做的事

写下来是为了避免后来者"顺手补上"：

- **桌面端不直连业务数据库。** 没权限，也不该有。
- **桌面端不提供 HTTP 管理接口。** 浏览器管理端删除后只保留服务对外协议与两扇 nsh 窗口；
  再加回回环 API 会重新引入一套需要维护的契约。
- **托盘只保留五项高频入口。** 打开手柄面板、打开管理窗口、重启服务、保持唤醒、退出；
  管理表格集中在管理窗口，手柄面板不放配置项。
- **服务版本不同不再拒绝连接。** 按兼容模式继续，只提示升级；命令级能力缺失单独失败，
  不再让整个管理链路不可用。
- **面板不直接读写业务数据。** 它只发 host.call，由 Rust 侧经授权管道访问服务。
- **日志目录不可写时不阻止启动。**
