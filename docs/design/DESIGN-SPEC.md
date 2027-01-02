# QingLink 界面设计交付说明

> 面向开发（含 AI 开发 agent）。读完这份文档 + 对照 `screens/` 里的图，就能开始实现，不需要再问设计稿细节。

---

## 0. 先看这里：这份交付包怎么用

```
docs/design/
├── DESIGN-SPEC.md          ← 本文件。token、尺寸、屏清单、代码映射
├── sheets-dark-light.pdf   ← 弹层 24 页（第 1~12 页暗色、13~24 页亮色，每页 2 组）
├── ps5-tools-prototype.html ← 工具模块与 PS5 工具交互稿（S15~S22，已实现，暗/亮双主题；PNG 待导出）
└── screens/
    ├── S01-home-dark.png   ← 单屏 2x 导出，文件名规则：S{两位序号}-{页面}-{dark|light}.png
    ├── S01-home-light.png
    └── ... 共 28 张（14 屏 × 2 主题）
```

**推荐工作方式**：改哪一屏，就先打开对应的那张 PNG（2x，尺寸 780×1688），再对照本文第 2 节的 token 和第 5 节的映射表，去改对应的 Dart 文件；桌面 nsh 面板则对照 `apps/desktop/nsh-panel/` 的 TSX 文件。不要凭记忆写色值。

**设计源文件（需要看层级/量间距时）**：`https://ardot.tencent.com/file/742668064059515`
画布分区：`(0,0)` 双主题规范 · `(1836,0)` 组件库 · `(0,3720)` 暗色 S1~S14 · `(0,5700)` 次级页暗色 · `(0,6900)` 亮色 · `(0,8950)` 次级页亮色 · `(3400,0)` 弹层暗色 · `(3400,4700)` 弹层亮色。
桌面 nsh 手柄面板的视觉基线就是 `apps/desktop/nsh-panel/` 的 TSX 代码，本文只保留 token 与尺寸约定。

---

## 1. 基准与硬约束

| 项 | 值 |
|---|---|
| 手机基准尺寸 | **390 × 844**（iPhone 14/15 逻辑像素），圆角 34 |
| 状态栏 | 高 62 |
| 顶栏 Nav | 高 56，左右内边距 18 |
| 页面 Body | 左右内边距 18 |
| 底部 TabBar | 高 95（含手势条），页面底部预留 96 |
| nsh 面板基准 | 宽 896，高 = 屏幕高度，右侧抽屉，无侧栏 |
| 最小点按区 | **44 × 44** |
| 主按钮高 | 52 |
| 列表行高 | 60（密集列表可 48，如按键表） |

**R1 — 高频操作贴底。** 主操作必须落在拇指自然弧内（纵向 y ≥ 0.6×H）。顶栏只承载"我在哪"和只读状态，不放主操作。
**R2 — 单手。** 所有高频入口在屏幕下半部；页面顶部不做需要精确点按的小目标。
**R3 — 图标不得用字母/汉字占位。** 程序图标用真实品牌 SVG，文件图标用真实文件类型图形。见第 6 节。

---

## 2. 颜色 token

设计稿取值（**这是唯一权威来源**，不要用旧代码里的值）：

| Token | 暗色 | 亮色 | 说明 |
|---|---|---|---|
| `bg.base` | `#0A0D0D` | `#F5F7F7` | 页面背景 |
| `bg.surface` | `#121414` | `#FFFFFF` | 卡片 |
| `bg.raised` | `#1A1C1C` | `#FAFCFC` | 卡片内的次级块、按钮底 |
| `bg.icon-btn` | `#141717` | `#EFF3F1` | 图标按钮底座 |
| `line` | `#212626` | `#E7ECEA` | 常规分隔线、卡片描边 |
| `line.strong` | `#303836` | `#D9DEDB` | 强调描边、输入框边框 |
| `text.high` | `#EDF2F0` | `#0D1212` | 标题、正文 |
| `text.mid` | `#8F9996` | `#5C6963` | 次要说明 |
| `text.low` | `#5E6B66` | `#8C9694` | 路径、时间戳、占位 |
| `brand.500` | `#36D9A1` | `#12A87A` | 品牌主色（亮色压深保证对比度） |
| `brand.tint` | `#0F2921` | `#E5F5F0` | 品牌色浅底（选中态、强调块） |
| `on-brand` | `#08120E` | `#FFFFFF` | 品牌色底上的文字 |
| `accent.info` | `#59C7E8` | `#0D94B8` | 信息、速度、音量 |
| `accent.violet` | `#A88CF5` | `#7D5CE0` | 快捷键、脚本类 |
| `state.warn` | `#F2B557` | `#B87503` | 进行中、警示 |
| `state.danger` | `#FF6B6E` | `#D93B3D` | 危险操作、离线 |
| `danger.tint` | `#2E1113` | `#FDECEC` | 危险按钮底座 |
| `scrim` | `rgba(0,0,0,.62)` | `rgba(13,23,18,.32)` | 弹层遮罩 |

### 代码落点

上表已全部落在 `apps/mobile/lib/src/theme/app_palette.dart` 的 `AppPalette.dark` / `.light`，
`AppColors.primary` 等门面值由 `app_theme.dart` 按实际亮度注入。改色值时两处同步：
本表与 `app_palette.dart`——这是唯一的替换口径，不存在"旧值待迁移"。

> 触控板渐变不在 token 体系内，同样在 `AppPalette`（`touchpadStart` / `touchpadEnd` / `touchpadBorder`）：
> 暗 `#1E3A2E → #101A16`、描边 `#2A4F3E`；亮 `#D3EFE2 → #EAF8F1`、描边 `#B1D9C8`。

### nsh 手柄面板（896 × 屏幕高度）

视觉基线是 `apps/desktop/nsh-panel/src/types.ts` 的 `C` 与 `src/ui.tsx` 的组件写法。
面板只有浅色简约风，**没有暗色/亮色切换，也没有 CSS 变量表**：所有颜色集中在 `C`，
组件不得散写色值。

| Token | 值 | 用途 |
|---|---|---|
| `bg` / `surface` / `surfaceAlt` | `#f4f6fb` / `#ffffff` / `#eef1f7` | 页面底 / 卡片 / 次级块 |
| `card` / `cardActive` | `#ffffff` / `#e8f1ff` | 普通行 / 选中行 |
| `border` / `borderActive` | `#e2e7f0` / `#2f6bff` | 发丝描边 / 焦点描边 |
| `accent` / `accentSoft` / `accentDim` | `#2f6bff` / `#dce8ff` / `#5b86d6` | 强调文字与图标 / 衬底 / 次要强调 |
| `text` / `textSoft` / `muted` / `faint` | `#16203a` / `#3d4964` / `#6b7690` / `#9aa4ba` | 四级文本，标题到占位 |
| `danger` / `dangerSoft` | `#e5484d` / `#fde9ea` | 结束进程、关闭窗口等危险动作 |
| `gold` / `goldSoft` | `#b8791c` / `#fbf0da` | 提示与警示文字 |
| `running` | `#1aa36b` | 运行中状态点 |

`accent` 是唯一强调色，只用于选中态、焦点与可操作项；状态色不参与导航强调。
改动色值时同时检查四个页签的选中行、危险动作与空态提示仍然可读。

---

## 3. 字体

中文 `Noto Sans SC`（回退 `PingFang SC`），数字与拉丁 `Inter`。字号为逻辑像素。

| 级别 | 字号 / 行高 | 字重 | 用途 |
|---|---|---|---|
| H1 | 26 / 32 | SemiBold 600 | 页面标题 |
| H2 | 18 / 26 | SemiBold 600 | 分组标题 |
| Body | 14 / 22 | Medium 500 | 正文、卡片标题 |
| Meta | 12 / 18 | Regular 400 | 辅助说明、路径 |
| Caption | 10 / 14 | Regular 400 | 标签、角标 |

## 4. 间距 · 圆角

- **间距**：4 / 8 / 12 / 16 / 20 / 24 / 32（8pt 栅格）。组件内部用 `gap`，不用 `margin`。
- **圆角**：元素 10 · 卡片 14 · 大卡 18 · 弹层与面板 22 · 胶囊 999。
- **弹层**：顶部圆角 22，把手 36×4，内容左右 20，底部安全区额外 +16。

---

## 5. 屏幕清单与代码映射

### 移动端（14 屏 × 2 主题）

| 屏 | 设计稿名称 | 图片文件 | 对应代码（相对 `apps/mobile/lib/src/`） |
|---|---|---|---|
| S1 | 首页 | `S01-home-{dark,light}.png` | `screens/home_tab.dart`、`screens/home_status_card.dart`、`screens/home_quick_actions.dart`、`screens/home_common_apps.dart`、`widgets/app_remote_controls.dart`、`widgets/active_window.dart` |
| S2 | 库 | `S02-library-{dark,light}.png` | `screens/library_tab.dart`、`screens/library_tiles.dart`、`screens/library_sheets.dart`、`screens/library_dialogs.dart` |
| S3 | 控制中心 | `S03-control-center-{dark,light}.png` | `screens/control_center_screen.dart`、`screens/control_center/display_section.dart` |
| S4 | 控制（触控板） | `S04-touchpad-{dark,light}.png` | `screens/mouse_keyboard_screen.dart`、`screens/mouse_keyboard/touchpad_surface.dart`、`screens/mouse_keyboard/clipboard_action_buttons.dart`、`screens/mouse_keyboard/keyboard_entry_button.dart` |
| S5 | 更多 | `S05-more-{dark,light}.png` | `screens/more_tab.dart` |
| S6 | 进程管理 | `S06-processes-{dark,light}.png` | `screens/processes_tab.dart`、`widgets/process_icon.dart` |
| S7 | 配对与连接 | `S07-pairing-{dark,light}.png` | `screens/pairing_screen.dart`、`screens/home_connection.dart` |
| S8 | 设置 | `S08-settings-{dark,light}.png` | `screens/settings_tab.dart`、`screens/settings_input_section.dart` |
| S9 | 快捷键方案 | `S09-shortcuts-{dark,light}.png` | `screens/shortcuts_screen.dart`、`screens/shortcut_preset_sheet.dart` |
| S10 | 电视遥控 | `S10-tv-remote-{dark,light}.png` | `screens/ir/tv_remote_screen.dart`、`screens/ir/tv_quick_panel.dart` |
| S11 | 遥控器管理 | `S11-remote-manage-{dark,light}.png` | `screens/ir/ir_remote_manage_screen.dart` |
| S12 | 扫描结果 | `S12-scan-result-{dark,light}.png` | `screens/scan_folder_screen.dart` |
| S13 | 按键与信号 | `S13-keys-signals-{dark,light}.png` | `screens/ir/ir_command_screen.dart` |
| S14 | 控制流程 | `S14-flows-{dark,light}.png` | `screens/ir/ir_macro_screen.dart` |

### 工具模块与 PS5 工具屏（S15~S23，已实现）

产品需求见 [`../ps5-tools-prd.md`](../ps5-tools-prd.md)，视觉基线见
[`ps5-tools-prototype.html`](ps5-tools-prototype.html)（同样遵循上表 token 与尺寸；
`screens/S15~S23-*.png` 待从交互稿导出）。工具 Tab 为数据驱动的可扩展网格且不重复标题；
「仓库与下载」「仓库配置」「Release 文件列表」是通用 GitHub 能力，不属于 PS5，默认只展示
最新 Release、可切换历史版本，下载进入后台队列。
PS5 功能按三级收纳，主机只能由局域网扫描发现并选择（UDP 9302 广播 → ARP 邻居单播 →
同 /24 端口兜底，无手输 IP / MAC 入口），选中后支持 Wake-on-LAN 唤醒（MAC 由邻居表
自动读取或唤醒时 ARP 解析，失败引导重新扫描）；内置常用工具端口目录仅用于探测、在线才展示，
页面不放提示说明文案，底部 TabBar 只在一级页显示：

| 屏 | 层级 | 名称 | 对应代码（`apps/mobile/lib/src/`） |
|---|---|---|---|
| S15 | 一级 | 工具面板（可扩展网格） | `screens/tools_tab.dart` |
| S16 | 二级 | PS5 工具（主机摘要 / 唤醒） | `screens/tools/ps5_tools_screen.dart` |
| S17 | 三级 | Web 管理面板 | `screens/tools/ps5_panels_screen.dart` |
| S18 | 三级 | 仓库与下载（仓库 / 已下载 / 后台下载队列） | `screens/downloads/repo_downloads_screen.dart`、`download_tiles.dart` |
| S19 | 三级 | 仓库配置（监控 / 可下载） | `screens/downloads/repo_config_screen.dart` |
| S20 | 三级 | Release 文件列表（最新 / 历史切换） | `screens/downloads/repo_release_files_screen.dart`、`download_tiles.dart` |
| S21 | 三级 | 发送 payload | `screens/tools/ps5_send_screen.dart`、`ps5_send_tiles.dart` |
| S22 | 三级 | 离线破解网页 14.00 | `screens/tools/ps5_exploit_screen.dart`、`ps5_exploit_cards.dart` |
| S23 | 三级 | 扫描本地主机（发现 / 选择） | `screens/tools/ps5_scan_screen.dart` |

### nsh 手柄面板（896 × 屏幕高度）

两扇 nsh 窗口都不做设计稿交付，**视觉基线就是代码本身**：`App.tsx`、`src/quick.tsx`、
`src/admin.tsx`、`src/admin_overview.tsx`、`src/admin_update.tsx`、`src/admin_ui.tsx`、
`src/admin_apps.tsx`、`src/admin_panels.tsx`、`src/types.ts`、`src/ui.tsx` 与 `nsh.json`，token 见上一节。

**手柄快捷面板**（896 × 屏幕高度）四个页签依次是游戏 / 窗口 / 进程 / 管理，顶部 `Header`
带关闭按钮、页签可点击；前三个页签是高频列表动作，管理页按「电源 / 音量与输出 / 显示 /
服务」分组列出睡眠、音量加减 / 静音、切换输出通道、切换分辨率与修复服务。操作同时支持
手柄（A 确认、B 返回或关闭、LB/RB 切页、方向键移动、Y 切进程筛选）、键盘（方向 / Tab /
Enter / Esc / Y）与鼠标点击。列表行图标前置，不展示游戏路径；选中项自动滚动，最近启动过
的游戏排在前面。底部 `Footer` 是固定高度，避免打开瞬间文案跳动。进程页按「应用 / 后台
进程 / Windows 进程」分组。

**完整管理窗口**（80% 屏宽高、最小 1040×720）由托盘左键单击或右键菜单打开，鼠标键盘
操作：左侧 200px 导航六分区（带图标）——概览 / 应用 / 设备 / 日志 / 设置 / 诊断，右侧滚动
内容区；应用页左侧分类（游戏 / 应用）与搜索列表、右侧详情编辑与候选图标（含 ICO）；
设备页与日志页各自承载配对 PIN、撤销与搜索清理。与快捷面板共用同一份 token 与 `C` 配色。

### 关键结构：S1 首页（自上而下）

状态栏 62 → Nav 56 → Body（设备状态卡 · 快捷操作 4 宫格 · 常用应用 3×4 网格）→ **Dock 窗口条 64** → TabBar 95。

> Dock 窗口条是这一版的核心改动：窗口控制（列表/最小化/最大化/关闭）是高频操作，被从设备卡里提出来做成常驻底部条，落在拇指区（y≈690–742）。设备状态卡回归纯展示。

### 关键结构：S4 控制页（自上而下）

状态栏 62 → Nav 56 → 连接状态条 32 → **触控区（撑满剩余，约 522）** → 当前窗口卡 64（含 4 个窗口按钮）→ 底部三键 46（复制 / 粘贴 / 输入文字）。窗口控制同样落在拇指区（y≈716）。

---

## 6. 弹层清单（暗/亮各一套）

查看位置：`sheets-dark-light.pdf`（第 1~12 页暗色、13~24 页亮色，每页 2 组），或设计稿 `(3400,0)` / `(3400,4700)`。

| 弹层 | 对应代码（相对 `apps/mobile/lib/src/`） |
|---|---|
| 显示模式 | `screens/control_center/display_mode_sheet.dart` |
| 音频输出 | `screens/control_center/display_section.dart` |
| 结束进程 | `screens/processes_tab.dart` |
| 快捷键方案表单 | `screens/shortcut_preset_sheet.dart` |
| 启动参数 | `screens/library_sheets.dart` |
| 删除程序 | `screens/library_dialogs.dart` |
| 启动分辨率 | `screens/library_launch_mode_sheet.dart` |
| 选择程序（文件浏览器） | `widgets/file_picker_sheet.dart` |
| 添加按键 | `screens/ir/ir_command_dialog.dart` |
| 新增控制流程 | `screens/ir/ir_macro_dialog.dart` |
| 电视快速面板 | `screens/ir/tv_quick_panel.dart` |
| 窗口列表 | `utils/remote_actions.dart` |
| 鼠标设置 | `screens/settings_input_section.dart`（从控制页 `ConnectionStatusBar.onOpenSettings` 跳设置页） |
| Windows 登录密码 | `screens/settings_tab.dart` |
| 新增遥控器 / 删除遥控器 | `screens/ir/ir_remote_manage_screen.dart` |
| 从常用移除 / 添加到库 / 重命名 | `screens/library_dialogs.dart` |
| 图标选择 | `widgets/icon_picker_sheet.dart` |
| 键盘输入 | `screens/mouse_keyboard/keyboard_input_sheet.dart` |
| 解锁 PIN | `screens/pairing_screen.dart`（配对流程内联，无独立弹层） |

**弹层通用规格**：把手 36×4 → 标题 14 SemiBold + 说明 12 → 选项行 56 → 危险项置底 → 安全区 +16。关闭方式：下拉 / 点遮罩 / 系统返回。破坏性操作必须二次确认，默认焦点在「取消」。

---

## 7. 图标实现要求

**这条最容易做错，务必遵守。**

1. **程序图标用真实品牌图形**，禁止"品牌色底 + 一个汉字/字母"的占位。已覆盖：赛博朋克 2077（黄 C）、原神（金四芒星）、Steam（圆环+活塞）、VS Code（蓝折角）、资源管理器（黄文件夹）、Chrome（三色圆+蓝心）、终端（框+`>_`）、Photoshop（深蓝底蓝框 Ps）、剪映（绿剪刀）、网易云（红音符）、OBS（同心环）、微信（双气泡）。
2. **文件浏览器**：文件夹用真实文件夹形状（`#E8B44A`），exe 用黄色程序块（`#FCEE0A` + 黑色 C），不要用通用方块。
3. **进程页**同样需要真实程序图标，通过 `widgets/process_icon.dart` 从 exe 路径取图标，取不到时才降级到首字母块。
4. 图标绘制避免 SVG 解析陷阱：`path` 不能以前导小数点开头（`.113` 会被判为 degenerate）；父容器是 flex 时子节点 `x/y` 会失效，必须用 `primaryAxisAlignItems/counterAxisAlignItems: CENTER` 居中。

---

## 8. 交互硬规则（10 条）

1. **主操作贴底** — 主按钮永远在拇指弧内，顶栏只放"我在哪"与只读状态。
2. **状态先行** — 离线 / 锁定 / UAC 三种中断用整卡表达，一屏只出现一张状态卡。
3. **即时反馈** — 命令 120ms 内出按下态；成功轻提示 2s；失败给原因并可重试，不停留在转圈。
4. **防误触** — 关机 / 结束进程 / 删除条目必须确认；危险按钮与主按钮不同排、不同色。
5. **乐观更新** — 收藏、置顶、开关先改 UI，失败回滚并说明原因。
6. **手势** — 列表项长按出菜单；弹层下拉关闭；长列表滚到底自动加载下一页。
7. **输入** — 控制页弹层常驻退格 / 删除 / 回车；PC 焦点进入输入框时自动唤起键盘。
8. **空态即引导** — 没数据时给"下一步做什么"的按钮，不放只有插画的空页。
9. **主题** — 跟随系统 / 浅色 / 深色三档，切换即时生效；两套主题层级关系完全一致。
10. **可用性** — 点按区 ≥ 44，正文对比度 ≥ 4.5:1，动效 160–220ms ease-out，尊重"减少动态"。

### 触控板手势（S4）

轻点 = 左键；双指滑动 = 滚动；长按 400ms = 右键；长按后移动 = 拖选。**不要**在底部再放左键/右键/拖拽锁按钮——手势已覆盖，重复摆放会挤掉触控面积。

---

## 9. 验收清单

- [ ] 亮暗两套都实现，切换不重载、不闪白
- [ ] 所有色值取自第 2 节，且与 `app_palette.dart` 一致
- [ ] 每个屏幕的图片逐张对照过，无遗漏区块
- [ ] 弹层全部实现，含空态与危险确认
- [ ] 程序/进程/文件图标为真实图形，无字母占位
- [ ] 最小点按区 44，长文本 `maxLines` 处理不截断
- [ ] 高频操作（窗口控制、主按钮）在 y ≥ 0.6H
