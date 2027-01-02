# 轻联 QingLink Mobile

轻联手机端用于发现并控制局域网内的 Windows PC。应用通过 UDP 广播发现电脑，以稳定 `pc_id` 绑定设备，并在 PC 地址变化时自动更新连接。

## 首次配对

1. 手机发现 QingLink PC 后调用 `POST /api/v2/pairing/requests`。
2. PC 上必须已运行并解锁桌面端：桌面端会弹出置顶的配对窗口显示 6 位匹配码，60 秒内有效，配对成功或超时后该窗口自动关闭；桌面端未运行或锁屏时该接口返回 423 `PAIRING_REQUIRES_DESKTOP`。
3. 手机确认匹配码并获得长期 token、PC id 和 MAC 地址。请求响应本身**不含** token：令牌只在确认阶段下发。
4. token 写入 Android Keystore / iOS Keychain 支持的安全存储，控制通道连接 `/api/v2/events` 和 `/api/v2/input`。

配对失败按 `error.code` 分支（如 `INVALID_PIN`、`PAIRING_BUSY`、`DEVICE_MISMATCH`），
映射文案集中在 `lib/src/core/errors/pairing_failures.dart`，不要把内部错误码直接展示给用户。

## 会话关闭

服务端下发 `{"type":"session_closed","data":{"code":...}}`：`REVOKED` 清除令牌重新配对，
`REPLACED` 提示已在其他客户端登录，`SERVICE_PAUSED` / `SERVICE_STOPPING` 保留令牌并退避重连，
PC 恢复后自动连回。完整表格见仓库根目录 `protocol/v2.md`。

协议详情见仓库根目录 `protocol/v2.md`。

## 未连接电脑时可用的功能

连接状态有两套口径：`AuthState.isAuthenticated` 是粘滞的（配对过就为真），
`connectionReadyProvider` 是实时的（当前 WebSocket 链路是否就绪）。路由守卫
（`lib/src/app/routes.dart`）只拦真正需要 PC 的页面，其余页面离线也能进：

| 离线可用 | 数据/动作归属 | 入口 |
| --- | --- | --- |
| 遥控器管理、按键与信号、控制流程 | 手机本地持久化 + 手机红外硬件（`MethodChannel('com.qinglink.mobile/ir')`），不经过 PC | 「更多」→ 电视遥控 |
| 快捷键方案编辑（增删改、切换、固定到首页） | 本地 `SharedPreferences`，映射表也在本地 | 「更多」→ 快捷键方案 |
| 偏好设置（输入、电视联动、PIN 保存/清除、唤醒电脑、重新发现） | 本地存储 / 局域网 UDP，不依赖配对连接 | 「更多」→ 设置 |
| 连接诊断、检查更新、应用版本 | 读本地状态 / GitHub、Gitee Releases | 「更多」→ 连接诊断；设置 → 检查更新 |
| 版本更新监控、仓库与下载、PS5 工具（Web 面板、发送 payload、离线破解网页） | 手机本地存储 / 局域网扫描 / GitHub Releases | 「工具」 |

需要 PC 的页面（控制页、控制中心、进程管理、应用库、扫描目录）保持门控：按钮置灰或落到
`UnconnectedState`，文案说明「数据保存在电脑上」或「需要连接电脑」。**不用内存旧数据冒充
实时状态**——应用库、收藏与进程列表的数据所有者都是 PC，手机端只是视图。

设置页的「电源」四宫格是发给 PC 的远程动作，离线时整体置灰并标注「需要连接电脑」；
「唤醒电脑」走 Wake-on-LAN，反而是离线时的正确动作，保持可用。

首页 Dock 与控制页的「当前窗口」由服务端 `foreground_changed` 事件实时更新
（`SystemController` 订阅主通道事件写入 `foreground`），不再只在进页面/下拉刷新时拉取；
`get_foreground` 请求仅用于键盘面板读取输入框基线文本。

## 应用库的三条约定

手机端不持有业务数据。下面几件事全部由服务端（`QingLinkService`）拥有，换手机、
换浏览器看到的是同一份：

- **目录分类**：`list_launcher_items` 的 `kind` 用 `app`（软件）、`game`（游戏）
  和 `favorite`（常用）。「库」页只暴露这三组加「最近 / 已屏蔽」。
- **常用与置顶**：`set_scanner_app_favorite` / `set_scanner_app_pinned` 把"我的库"
  写到 PC，手机端只读不存。旧版本存在 `SharedPreferences` 的 `quick_apps` 会在
  首次进「库」时自动迁移到服务端，随后本地副本被清空（见
  `lib/src/providers/favorites_controller.dart`）。
- **屏蔽**：`set_scanner_app_hidden` 把用不到的程序从手机列表里收起来（数据仍在 PC 上），
  `list_blocked_scanner_apps` 列出来供恢复。这是让列表变短的主要手段。
- **图标**：列表按需取图；`list_scanner_app_icons` 列出 PC 上可选的图标文件，
  `refresh_scanner_app_icon` 带或不带 `icon_path` 都能单独修好一个条目的图标
  （不带时按 Steam 官方封面 → 快捷方式图标 → 程序内嵌资源 → 同目录 PNG/ICO →
  系统默认图标 的顺序解析）；也可以浏览 PC 任意目录里的图片，或直接上传手机相册里的
  图片（见下文「换图标」）。服务端返回的图标恒为 128×128 正方形且素材铺满画布，
  所以手机端只要用固定尺寸的 `BoxFit.contain` 容器即可，不必再为不同条目调整尺寸。

扫描目录时 `scan_game_directory` / `add_scanned_games` 都接受 `kind`：目录扫描不再一律
当成游戏，服务端也不会为了确认选择而重扫一遍目录。

## 手机端与服务端的字段契约

下面几条是手机端与服务端最容易写错的地方，改动这两端时一起核对：

- **重命名**用 `rename_scanner_app` 的 `new_name` 字段（不是 `name`）；空名恢复扫描名。
- **窗口列表**用 `list_windows`（`force_refresh` 可绕过缓存），响应信封是
  `{"type":"window_list","data":[{...}]}`：`data` 是**数组**，不是 `{"windows":[...]}` 对象；
  数组元素的句柄字段名是 `id`。切换窗口再把该值作为 `focus_window` 的 `hwnd` 回传。
- **新增条目**（`add_scanner_app`）必须带 `category`：忽略大小写等于 `game` 归入游戏，
  其余归入软件。手机端跟随当前分区提交，避免刚加的程序落在另一个分区里。
- **游戏启动分辨率**：游戏条目菜单可设置主显示器的分辨率与刷新率；保存到 PC 目录，
  启动前应用、所有已配置游戏退出后恢复。并行启动时采用首个已配置游戏的模式，切换失败仍启动游戏。
- **启动反馈**：点按启动后主壳底部会出现进度条（`LaunchProgressBanner`），显示
  「正在启动「名称」… N 秒 / 20 秒」；Steam 条目收到服务端 `launch_state` 的 `handoff`
  后切换为「Steam 正在启动「名称」… N 秒 / 90 秒」，直到 `launched`（成功提示）或
  `unconfirmed`（按警告提示说明可能仍在登录/更新/校验）。启动请求 20 秒超时，Steam
  确认看门狗 100 秒；同一时刻只允许一个启动任务，连点会提示正在启动的名称。非 Steam
  条目以请求成功为已启动，旧服务端不推事件时等待 2 秒后按“已交给 Steam 启动”收尾。
- **扫描完成**由服务端主动推送 `{"type":"launcher_catalog_ready","kind":"app|game"}`；
  `LibraryController` 订阅该事件并按当前分区重拉一页，用户不必手动刷新。手机端不轮询扫描结果。
- **快捷键面板**通过 `key_event` 发送原始 HID 用法码与修饰键掩码（标签到用法码的翻译在
  `lib/src/services/shortcut_mapper.dart`）。服务端没有名为 `shortcut` 的命令，无法翻译的标签
  要给出可读提示，不能发一条服务端不认识的请求。
- **控制页全键盘**：底部「全键盘」按钮打开完整虚拟键盘面板，覆盖字母、数字、标点、
  F1–F12、方向键、导航键与 Ctrl/Shift/Alt/Win 修饰键。先点修饰键再点主键发送组合键
  （如 `Ctrl + C`），发送后修饰键自动清除；Shift 同时负责大写字母与 `!@#$` 等符号。
  所有按键统一由 `ShortcutMapper.compose` 组合后走 `key_event`，不经过 `key_press`
  （Windows 侧 `key_press` 名称表不含 F 键）；Insert（HID 0x49）在普通桌面缺少扫描码映射，
  因此面板不提供该键。它与「输入文字」面板互补：前者逐键发送，后者负责中文等 IME 输入。
  控制页底部只有**一个**「输入文字」入口（品牌描边按钮），全键盘按钮是它的补充，不要再放
  一个 `compact` 图标按钮造成重复。
- **控制入口在锁屏时可用**：首页「控制」瓦片只要求已连接电脑，不要求 PC 已解锁——
  锁屏时正需要用控制页的键盘输入解锁密码。未认证时给出提示，不会静默吞掉点击。
- **写操作命令**（重命名 / 删除 / 屏蔽 / 常用 / 置顶 / 新增）由 `LauncherController` 统一收口成
  "返回 `bool` 或 `null`、不抛异常"：这些动作都在弹窗关闭后的异步回调里执行，异常逃逸只会变成
  控制台里的未捕获错误，用户看到的是"点一下就报错"。
- **换图标只提供"选择"，不提供"填写"**：面板列出 PC 上检测到的候选图标文件，也可以浏览 PC
  任意目录里的图片（`png` / `jpg` / `bmp` / `ico`），两者都带缩略图——手机看不到 PC 的文件
  内容，缩略图由 `get_icon_preview` 按路径取（只解码、不落库，见 `protocol/v2.md`）。选中后
  仍用 `refresh_scanner_app_icon` 带 `icon_path` 落库。换完必须重新同步列表：`icon_source`
  在列表数据里，不刷新的话条目上显示的图标来源不会更新。变更标记由调用方持有
  （`showIconPickerSheet` 返回 `bool`），所以面板被拖拽关闭也照样触发这次刷新。
- **手机相册图片直接当图标**：面板里的「从手机相册选一张图」走
  `set_scanner_app_icon` 的 `image_base64`，不需要 PC 上有对应文件。控制通道单帧上限是
  128 KiB，超限是断开连接而不是回错误码，所以载荷一律先过
  `lib/src/utils/icon_upload_image.dart`：缩放长边到 256 像素、编成 PNG、压在 96 KiB 以内
  （超预算继续降到 128 / 96），再 base64。服务端会再规范化一次，两侧结果一致。上传成功后
  `icon_path` 在 PC 上被清空、来源记 `manual`，条目与其他客户端立刻看到同一张图。
- **快捷键方案的按键通过软键盘点选**（`ShortcutMapper.keyGroups`），不是手打：标签写错了服务端
  只会回 `INVALID_REQUEST`，编辑器会在生成前组合并校验按键，避免写出服务端无法识别的标签。
- **首页应用顺序**：首页最多显示 12 张应用卡片。服务端最近启动记录中的第一项固定在首位，
  后面按置顶列表补齐并去重；只有首张卡片显示“上次使用”。
- **快捷键自由组合**：快捷键方案编辑器使用软键盘按钮组合修饰键和主键，例如依次选择 `Alt`
  与 `Z` 会生成 `Alt + Z`，支持多修饰键、字母、数字、符号、功能键、方向键和导航键。
  方案卡片里的快捷键标签可直接加入或移出首页；首页最多固定 12 个，按加入顺序保存到本机设置，
  点首页按钮会发送该组合键。删除方案中的组合时，只有其他方案也不再引用它才会从首页移除。
- **分辨率与刷新率**：控制中心通过 `get_displays` 读取**1080p 及以上的可选模式**——枚举到的
  真实分辨率（1080p、1440p、1600p、带鱼屏、4K 都算）全部保留，不再按固定白名单裁剪；同一
  分辨率下按整 Hz 归档刷新率（相差 1Hz 视为同一档，59/60、119/120 会合并），每档最多 4 个
  刷新率并列可选；当前模式不在列表里时服务端会把它最后追加进去，保证能高亮也能切回来。
  多显示器时先选屏再选模式；选择后用扁平的
  `display_id`、`width`、`height`、`refresh_millihz` 字段调用 `set_display_mode`，失败原因
  直接显示在提示里，列表读取失败时分组内会出现错误行与重试入口。
- **保持唤醒**：控制中心新增独立分组，`get_keep_awake` 读取 PC 上服务进程的开关，
  `set_keep_awake`（`enabled`）切换，成功后按回包的 `keep_awake_status` 更新；状态未读到时
  开关禁用，避免把「未知」当成「已关闭」。该开关由服务进程用一条常驻线程持有
  （`SetThreadExecutionState` 是 per-thread 状态），持久化在服务库并在启动时恢复；
  桌面端托盘/设置页经管理 IPC 读写同一开关，按快照同步，不再各自持有独立状态；
  协议见 `protocol/v2.md`「保持唤醒」。
- **定时休眠与定时唤醒**：控制中心新增「定时休眠与唤醒」分组，通过 `get_power_schedule` /
  `set_power_schedule`（`schedule`）读写服务进程统一持有的计划，支持倒计时休眠（15/30/60/120
  分钟）、每日固定时刻休眠、每日固定时刻唤醒与两者组合，展示下次触发时刻；休眠写盘（S4）
  与定时唤醒互斥。计划由服务进程持久化并调度，桌面端管理窗口「设置」页与这里共用同一份，
  协议见 `protocol/v2.md`「定时休眠与定时唤醒」。
- **触控板手势**：轻点 = 左键单击，长按 400ms 不动后松手 = 右键单击，长按后移动超过 3px
  进入拖拽（左键按下 → 移动 → 抬起）。**拖拽松手不再补发右键**：长按拖动的语义是"按住左键
  搬运"，补一次右键会让资源管理器在放下文件后弹出上下文菜单。
- **复制 / 粘贴 / 全选**：控制页底部与键盘面板底部各有一组按钮，作用对象是 PC 当前选中的内容
  （发送 `Ctrl + C` / `Ctrl + V` / `Ctrl + A`），不做手机与 PC 之间的剪贴板同步。
- **输入框回填**：面板**先滑出**，同时并行用 `get_foreground` 的 `focus_text` 读取 PC 焦点
  输入框已有文字，回来后作为手机输入框的基线（文本通常比面板晚几十到几百毫秒出现；用户若已
  抢先输入，迟到的原文直接丢弃、不覆盖）。服务端只认编辑框的 `ValuePattern`，密码框、只读
  输入框、只暴露文本树的自绘控件与占位提示都按空基线处理；Chromium 系（Chrome / Edge /
  Electron / WebView2）额外按结构判断——带子元素的 `Edit` 是富文本编辑器，`Value` 里可能混着
  占位提示，一律不回填，而纯 `<input>` / `<textarea>`（地址栏、搜索框、普通表单）照旧回填。
  每次打开面板都重新请求，请求失败一律当空，不复用上一次的结果，面板上会有灰字提示。尾部
  追加/退格按差异发送；在中间改字会退化为"Ctrl+A 全选后整体重写"，代价是 PC 侧撤销栈被清空。
- **PC 侧鼠标状态**：服务端推送 `input_state` 事件，触控板左上角显示"左键按住"之类的角标；
  进入拖拽时若 PC 侧左键已按住，不再重复下发按下。
- **自动唤起键盘**：PC 焦点第一次落进输入框时，服务端推送 `focus_input`，控制页收到后直接打开
  键盘面板，把手机当输入工具用。服务端只在"进入"的边沿推送，所以客户端不做去重：焦点离开
  不收起，同一个输入框里继续点也不会重弹；面板已经开着时忽略该事件；手机退到后台或锁屏时
  不响应。自动弹出会抢走用户正在进行的触控操作，因此**设置页「输入」分组提供开关**
  （`auto_open_keyboard`，默认开启）；关掉后 `focus_input` 事件一律丢弃，键盘仍可点控制页的
  键盘按钮手动打开。**焦点在弹层入场动画结束后才请求**（首帧请求会让 Android 丢掉这次输入法 show），
  Android 上 400ms / 800ms 仍未看到输入法时最多补发两次 `TextInput.show`；打开面板时照旧用
  `focus_text` 建基线（密码框拿到空基线，打字仍能正常发送）。

## 设置

S8 是**手机端唯一的设置界面**，不再有第二处开关：

- 分组顺序：电源 → 解锁与唤醒（PIN、唤醒后自动解锁、唤醒电脑）→ 输入（自动弹出键盘、
  自然滚动、鼠标速度）→ 电视联动（跟随电脑开机 / 关机）→ 连接信息（重新发现、设备、
  地址、版本）→ 断开当前连接 / 清除所有设置。
- 设置页**未连接电脑时也可进入**（路由白名单）：本地偏好、PIN 配置、WoL 唤醒、重新发现都可用；
  只有「电源」四宫格标注「需要连接电脑」并置灰，「断开当前连接」只在实时链路就绪时显示。
- 入口只有两个，都指向同一页：控制页顶栏齿轮（`mouse_keyboard/connection_status_bar.dart`
  的 `onOpenSettings` → `AppRoutes.settings`）与「更多」页的「设置」行。齿轮以前弹的是只含
  「鼠标速度 + 自然滚动」的局部面板，导致「自动弹出键盘」这类开关被藏在另一条路径上。
- 鼠标速度原先只存在于控制页的局部面板；现在并入设置页的「输入」分组，控制页仍通过
  `settingsProvider` 的监听同步灵敏度，改完回到控制页即刻生效，那个局部面板已删除。
- 新增开关只加在 `screens/settings_input_section.dart` / `screens/settings_tv_section.dart`，
  不要在其他页面复制一份状态。

## 检查更新

设置页「连接信息」分组提供**检查更新**入口（`AppRoutes.update` →
`screens/update_screen.dart`），这个页面不要求已配对。版本号不再写死在设置页，
由 `appVersionProvider`（`providers/app_version_provider.dart`）通过
`package_info_plus` 从平台读取。

应用启动约 3 秒后会**自动检查一次**（`main.dart` 用外部 `ProviderContainer` 在首帧后
触发），设置页的「检查更新」是随时可重复执行的手动入口。**发现新版本立即后台下载**，
下载完成后停在「安装」等待用户操作；安装会中断当前使用，所以始终手动触发。

更新来源是本项目的 GitHub Releases 与 Gitee Releases，只认 `mobile-v` 前缀的 tag：

- tag 格式 `mobile-v<三位语义版本>`，例如 `mobile-v1.0.2`；必须与 `pubspec.yaml`
  的 `version` 前三位一致，且 pubspec 须附带 `+<派生构建号>`（如 `1.0.2+10002`），
  否则 Flutter 会把 Android `versionCode` 打成 1、旧包无法覆盖安装。CI 会严格校验，
  不一致直接失败；历史 `mobile-v1.0.0+13` 这类带构建号的 tag 仍被兼容。
- 版本比较按 `major.minor.patch` 三段进行，相同再比历史 tag 的显式构建号。
  Android versionCode 由 `major*10000 + minor*100 + patch` 派生（与客户端
  `_expectedVersionCode` 同公式）。只接受 tag 版本**严格新于**当前版本且带 APK
  资产的正式 release（跳过 draft 和 prerelease）。
- 两条渠道并发查询，各自失败互不影响：只有两条都失败才报错；版本不同取更高者，
  版本相同优先有可安装 APK 的那条，再优先 Gitee（国内速度）。下载与校验都回到
  产生该 release 的渠道，页面「渠道」一栏显示实际来源。
- 版本基础设施见根目录 `docs/development.md` 的「发布流水线」。

**Android** 是完整链路：检查 → 后台下载 → 校验 → 手动安装。

- CI 产出两个资产：`QingLink-mobile-<版本>-android.apk` 与同名校验清单
  `QingLink-mobile-<版本>-android.apk.sha256`（GNU sha256sum 行格式）。
  清单文件名跟着 APK 走是刻意的：旧版客户端只会请求「APK 地址 + `.sha256`」，
  换成 `SHA256SUMS` 会让它们 404、彻底断掉升级路径。新客户端两种命名都认
  （优先 `SHA256SUMS`，回落同名 `.sha256`）。
  下载前先解析清单取 APK 的期望哈希，下载完成后逐块计算 SHA256，
  不一致就报错且不保留安装入口。
- APK 落在应用私有目录 `updates/`，安装走原生 `PackageInstaller` 会话（通道
  `com.qinglink.mobile/install`，见 `android/.../InstallChannel.kt`）。不用
  `ACTION_VIEW` 拉系统安装器，因为那条路只会回 done/failed，把系统的真实原因吞掉。
- `AndroidManifest.xml` 声明 `REQUEST_INSTALL_PACKAGES`，Android 8+ 首次安装仍需用户在
  系统弹窗里允许「安装未知应用」；权限被拒时界面给出提示，不自动重试。
- 下载不是自动安装：完成后停在「安装」按钮，由用户决定何时打断当前操作去安装。
- 国内下载与检查加速（默认 gh-proxy，可选/可配置）：检查更新页底部「下载加速设置」
  与「版本更新监控」共用同一套通道偏好（`providers/update_accel_provider.dart`、
  `services/github_accel.dart`，存于 `github_release_watch_v1` 的 `settings`）：
  - 版本判定始终以 GitHub 主仓库为准；「检查更新」的 Releases API 与 APK、校验清单
    下载都按通道偏好生成候选线路：默认依次尝试内置加速节点 `gh-proxy.org`、
    `gh-proxy.com`、`v6.gh-proxy.org`、`ghfile.geekertao.top`，全部失败再回退直连；
  - 也可手动选「直连 GitHub」「自定义镜像」（填自建反代或加速前缀）或「自动择优」；
    切换后立即生效，不必重启。
  - Gitee 只是加速渠道，不参与版本判定：仅当镜像的 tag 与版本号和 GitHub 主仓库
    完全一致时，才作为一条同版本下载备选线路插入；版本号不一致或查询失败直接忽略。
  - 校验清单与 APK 按同一候选顺序配对尝试，保证两者来自同一线路；任一线路失败
    自动回退下一条，下载后仍逐项核对字节数、SHA256、包名、versionCode 与签名。
  - 下载走流式写入临时文件（`.part`），按令牌取消，完成后核对 digest 再原子落定；
  - Gitee 镜像由独立的「同步已有 Release 到 Gitee」工作流按需手动搬运（不连累
    主发布，跨境上传慢或失败也不影响 GitHub Release）；未同步时客户端仍默认走
    内置加速节点下载。Release 正文只展示功能变化，不再写下载直链。

### 发布签名

Android 只允许「同包名 + 同签名」的 APK 覆盖安装。签名一变，已安装的用户就只能
卸载重装，本地数据全丢；而 CI 每次都跑在全新的 runner 上，AGP 默认的 debug 密钥
是现生成的（证书 DN 为 `CN=Android Debug`），等于**发一次版换一次签名**——
这正是 `1.0.0+6` 及更早版本在应用内更新时报「签名冲突」的原因。

因此固定一份发布密钥，CI 与本地共用：

- `android/keystore/qinglink-release.jks`（PKCS12，RSA 4096，有效期 10000 天，
  alias `qinglink`）与 `android/key.properties` **都随源码提交**。
- `android/app/build.gradle.kts` 读 `key.properties` 生成 `release` 签名配置，
  `buildTypes.release` 用它；只有配置缺失时才退回 debug（仅供本地试验）。
- 签名方案**v1 + v2 + v3 全开**。AGP 在 `minSdk >= 24` 时会默认关掉 v1（JAR 签名），
  产物里就没有 `META-INF/*.RSA`、`*.SF`、`MANIFEST.MF` 这套签名文件 —— 部分安装器
  和定制 ROM 只认这套 JAR 签名，会直接提示「安装包没有签名文件 / 未包含任何证书」。
  v1 只是兼容兜底，不削弱 v2/v3。
- CI 打包后调用 `apksigner verify -v --print-certs`，既校验证书 SHA-256，也断言
  v1 与 v2 签名都存在、`META-INF` 里确实有 `.RSA`/`.SF`，任一条件不满足直接失败。

> 排查提示：`apksigner verify` 只在目标平台需要时才校验 v1。本应用 minSdk 是 24，
> 默认范围下 v1 恒显示 `false`，**不代表没签**。要确认 v1，得加
> `--min-sdk-version 21`，或者直接看 APK 里有没有 `META-INF/CERT.RSA`。

当前指纹（证书 SHA-256）：

```
93:17:DC:EC:24:EE:30:C4:40:F3:BB:27:50:5A:70:E0:0C:46:B0:5F:CA:71:C9:6D:8A:02:6F:AF:A9:D3:08:D7
```

密钥是**刻意公开**的：它丢失意味着所有老用户永久无法在应用内更新，代价远大于
公开的风险；更新渠道本身仍受仓库权限与 Release 内 SHA256 清单保护。真要轮换
（例如上架应用商店改用 Play App Signing）就等于让老用户卸载重装一次，需同步改
CI 里的期望指纹。

`1.0.0+7` 是第一个使用固定签名的版本，从更早的版本升级必须先卸载一次；
`1.0.0+8` 起签名方案补齐 v1，从 +7 起可正常覆盖升级。

### 安装报「没有证书」怎么查

`INSTALL_PARSE_FAILED_NO_CERTIFICATES`（系统文案「安装包未包含任何证书」）说的
不是「签名方案不对」，而是**一个证书都收不到**：只有文件缺尾部（下载被截断）、
或者根本不是 APK（被代理/中转替换成 HTML 错误页、从云盘里直接打开流式副本）才会
出现。签名不一致是另一句报错（`INSTALL_FAILED_UPDATE_INCOMPATIBLE`）。

按这个顺序查：

1. 对照 GitHub Release 资产列表里的文件大小，明显偏小就是没下完，重新下载；
2. 用同名的 `.apk.sha256` 清单核对 SHA-256；
3. 应用内安装已改走 `PackageInstaller`（`android/.../InstallChannel.kt`）：失败时
   会带系统原始原因与状态码，而且下载完成后先核对**字节数 → SHA-256 → 包名 →
   versionCode → 签名者**，不合格的包根本不会交给安装器。

为降低慢链路被截断的概率，`1.0.0+9` 起只打真机用得到的 ABI
（`android-arm` + `android-arm64`），包体从约 58 MB 降到约 36 MB；代价是
x86_64 模拟器装不了，需要时本地自行指定 `--target-platform`。

**iOS** 只做检查和跳转：GitHub Release 无法用于 iOS 侧载，release 里也没有 iOS 安装包，
所以检测到新版本后只展示版本号、更新说明和「前往发布页」按钮，不提供下载与安装。
当前自动流水线也只产出 Android APK；iOS 包仍按原有方式单独发布。

相关实现：`models/update_info.dart`（版本解析与 release 模型，含 `UpdateChannel`）、
`data/repositories/update_repository.dart`（GitHub / Gitee API、流式下载、SHA256 校验）、
`providers/update_provider.dart`（双渠道并发查询与择优、状态机、下载自检与安装动作）、
`services/apk_installer.dart`（原生安装通道的 Dart 封装）。

## 版本更新监控

「工具」→「版本更新监控」（路由 `AppRoutes.releaseWatch`）用于关注任意公开 GitHub 仓库的
新版本，与本应用自身的「检查更新」是两套独立功能，未配对电脑时也能使用。

- 添加方式：粘贴仓库主页、`/releases`、`/releases/tag/...`、`releases.atom` 链接，
  或直接填 `owner/repo`；解析出 `owner/repo` 后立即抓取当前最新版本作为基线。
- 本地存储：观察列表、上次看到的 `tag / 标题 / 发布时间 / 更新日志 / 发布页`、
  未读更新、检查间隔与加速通道全部以 JSON 存在 `SharedPreferences`
  （键 `github_release_watch_v1`），不写安全存储、不依赖 PC。每个仓库各自记录
  `lastCheckedAt / lastSuccessAt`，在列表项里直接展示「上次检查」时间与来源通道。
- 列表项：只展示仓库名、版本摘要与检查时间，不请求或展示项目图标；
  统一历史记录面板已移除，检查时间只随各自条目展示。
- 更新日志渲染：Release 正文按 Markdown 渲染（`flutter_markdown`，标题、列表、
  链接、代码块与表格），Atom 兜底通道的 HTML 正文会先转成基础 Markdown；点击正文
  链接用系统浏览器打开，不提供翻译功能。
- 更新判定：首次采样只建基线、不报「有新版本」；之后按发布时间晚于基线且 `tag` 不同
  判定新 Release，合并去重后按时间倒序展示更新日志。打开日志弹层并关闭即清除未读角标，
  「工具」页入口会显示未读条数。
- 检查入口与时间：顶栏并列「全部检查」「添加仓库」两个按钮；下拉刷新直接触发全部检查。
  自动检查（应用启动 5 秒后、从后台恢复、前台每 15 分钟轮询，按每个仓库自己的
  `lastCheckedAt` 判断是否已满检查间隔，默认每 6 小时，可在 1 / 6 / 12 / 24 小时之间调整）、
  下拉刷新、顶栏「全部检查」与单仓「立即检查」都会更新对应仓库的上次检查时间；
  列表项各自显示「上次检查 今天 HH:mm · 通道」，不再维护统一的刷新历史。
  状态条只展示当前检查间隔与所选通道，右侧设置图标调整监控设置；切换通道后清空
  上一次成功线路，保存即生效。
  应用完全退出后没有系统级后台定时任务，不承诺离线推送。
- 国内网络加速：默认「国内加速代理」通道按顺序尝试内置节点
  `gh-proxy.org`、`gh-proxy.com`、`v6.gh-proxy.org`、`ghfile.geekertao.top` 访问
  `api.github.com` / `github.com` / Raw 地址，全部失败再回退 Atom 与直连；
  也支持手动选择「自动择优」「直连」「Releases Atom」或填自定义镜像前缀
  （自建反代 / 其它加速域名）。所有通道只读取公开 Release 元信息，不发送账号凭据；
  失败原因按通道汇总展示在卡片上。这里的通道偏好同时作用于「检查更新」的 API
  与 APK / 校验清单下载（见上文「国内下载与检查加速」）。
- 相关实现：`models/release_watch.dart`（设置、观察项与 Release 模型）、
  `services/github_release_parser.dart`（链接规范化、JSON 与 Atom 解析、HTML 正文转 Markdown）、
  `data/repositories/github_release_repository.dart`（多通道竞速与回退）、
  `providers/release_watch_provider.dart`（持久化、更新判定、定时检查与单仓检查时间）、
  `screens/release_watch/*`（页面、添加/日志/设置弹层、时间格式化与生命周期触发）。

## 工具模块与 PS5 工具

「工具」Tab（`screens/tools_tab.dart`）用数据驱动的可扩展网格渲染入口，目前包含
「版本更新监控」「仓库与下载」「PS5 工具」，后续新增工具只需在 `_ToolEntry` 列表追加一项。
仓库与下载是**通用能力，不属于 PS5**；PS5 功能按三级收纳（工具 Tab → PS5 工具 → 具体工具），
**不依赖 PC 配对、不放进「设置」**。产品契约见 [`docs/ps5-tools-prd.md`](../docs/ps5-tools-prd.md)，
交互稿见 [`docs/design/ps5-tools-prototype.html`](../docs/design/ps5-tools-prototype.html)。

| 功能 | 路由 | 做什么 |
| --- | --- | --- |
| 仓库与下载 | `AppRoutes.repoDownloads` | 「仓库」标签列出可下载仓库（含进行中的后台下载队列，可取消 / 重试 / 忽略）；「已下载」标签列出手机本地文件，可保存到手机存储 / 另存 / 删除 |
| 仓库配置 | `AppRoutes.repoConfig` | 添加 / 删除仓库，逐库设置「监控」「可下载」两个开关，配置检查频率与加速通道；与 `releaseWatchProvider` 共用数据 |
| Release 文件列表 | `AppRoutes.repoReleaseFiles?repo=...` | 默认只展示最新 Release，可切换历史版本；列出全部文件（不限扩展名、同名去重），长文件名完整换行；下载走后台队列并可取消 / 重试，完成后计算 SHA-256 |
| PS5 工具（二级） | `AppRoutes.ps5Tools` | 主机摘要卡（点击打开扫描页）+「唤醒 PS5」主按钮 + Web 面板 / 发送 payload / 离线破解入口 + 端口配置 |
| 扫描本地主机 | `AppRoutes.ps5Scan` | 自动扫描局域网 PS5（UDP 9302 广播 → ARP 邻居单播 → 同 /24 端口兜底），展示名称 / 就绪或待机 / IP / MAC / 在线面板标签，选中后写回本地配置；无手输 IP 入口 |
| Web 管理面板 | `AppRoutes.ps5Panels` | 只展示探测在线的面板（内置目录命名 + 自定义入口），应用内 WebView 打开、复制地址；已选中主机时进入页面自动探测 |
| 面板 WebView | `AppRoutes.ps5PanelWeb?url=...&title=...` | 应用内加载面板；Android 接管文件选择框，可直接从「已下载文件」或手机文件选取 payload 上传；加载失败兜底重试 / 系统浏览器打开 |
| 发送 payload | `AppRoutes.ps5Send` | 单列表 + 手机文件导入，贴底「发到 elfldr」主操作 |
| 离线破解网页 14.00 | `AppRoutes.ps5Exploit` | ElNino 整站缓存（可展开查看具体文件与大小）+ 手机本机 HTTP 服务 + Android 前台保活 + 服务态直发 `elfldr.elf`；展示局域网地址并支持配置服务端口、启停服务与后台保活提示 |

关键网络与存储契约：

- **主机扫描与唤醒**：PS5 主机只能从局域网扫描获得，无手输 IP / 名称 / MAC 入口。
  `services/ps5_scan_service.dart` 依次执行：① UDP `9302` 广播 `SRCH`（255.255.255.255 +
  本机各网卡 /24 定向广播，源端口 9303–9319），解析 `200` 就绪 / `620` 待机及 `host-id` /
  `host-name` / `host-type`，并对发现主机探测面板端口；② 无结果时由 `Ps5ArpResolver.neighbors()`
  读取本机 ARP 邻居表，对表内 IP 单播 `SRCH` 确认 PS5 并直接获得 MAC（抗 AP 隔离）；
  ③ 仍无结果时 `Ps5PortProbe.probeSubnet` 扫同 /24 内置与自定义面板端口（邻居地址优先）。
  选中后 `Ps5ToolsConfigNotifier.selectHost` 写回 `selectedHostIp` / `selectedHostName` /
  `selectedHostMac`（换主机清空旧 MAC）。用 `Ps5WakeService` 经 `utils/wake_on_lan.dart`
  发 Wake-on-LAN 魔术封包（UDP 9，优先与主机同 /24 的网卡）；MAC 为空时由
  `Ps5ArpResolver.resolve` 按 IP 发 UDP 探测触发 ARP，依次读 `/proc/net/arp`、
  `ip neigh show`、`arp -n` 自动解析并回写 MAC，失败提示并重新打开扫描页。
- **elfldr 直发**：`services/ps5_payload_service.dart` 以裸 TCP `Socket.connect(<PS5_IP>, 9021)`
  直发 ELF / PS4 SELF / PS5 SELF 原始字节（校验前 4 字节 magic，不附带任何 HTTP 头，
  因 elfldr 不解析 HTTP），仅内存执行、不落盘；不做应用侧通用面板上传 API。
- **应用内面板上传**：`webview_flutter` 在应用内打开 Web 面板，Android 通过
  `AndroidWebViewController.setOnShowFileSelector` + `screens/tools/ps5_panel_file_selector.dart`
  接管 `<input type="file">`，把应用私有 `downloads/` 中的已下载 payload 以 `file://` URI
  交给面板自身上传逻辑（也可转系统文件选择器）；`webview_flutter_android` 开启
  `setAllowFileAccess` / `setAllowContentAccess`，取消选择回传空列表释放回调。
- **面板端口目录**：`services/ps5_port_catalog.dart` 内置 8084/5055/8080/8085/9090/7070/8888/9999
  等常用 Web 工具端口，仅用于探测与在线后显示名称；自定义入口同样参与探测，不命中不展示。
- **仓库双开关**：`WatchedRepo.monitored` 控制自动检查与未读计数；`WatchedRepo.downloadable`
  控制是否出现在「仓库与下载」列表中，二者独立配置，默认均为 `true`。
- **后台下载队列**：`providers/download_manager_provider.dart` 的 `downloadTasksProvider`
  持有跨页面存活的下载任务（流式 `.part` 临时文件 + 进度节流 + 取消令牌 + SHA-256 校验），
  离开 Release 文件页或仓库页不会中断进度；失败任务可重试，进行中任务可取消。
- **手机文件导入**：`GithubDownloadService.importLocalFile` 把所选文件复制到应用私有目录 `downloads/`
  并计算 SHA-256，同名自动加序号，避免系统临时文件失效与覆盖已有下载。
- **手机公共存储保存**：Release 下载与手机导入完成后，由 `PublicStorageService` 自动同步一份到
  手机公共 `Download/QingLink/`（`DownloadedFile.publicUri` 记录 MediaStore URI）。
  Android 10+ 走原生 `PublicStorageChannel` 的 `MediaStore.Downloads`，无需存储权限；
  Android 9 及以下按需申请 `WRITE_EXTERNAL_STORAGE` 写公共 Download 目录并触发媒体扫描。
  已下载文件行提供「保存到手机 / 另存到手机」：未保存时优先同步公共目录，已保存或同步失败时
  走 `FilePicker.saveFileFromStream` 系统「另存为」自选位置，流式写入不占大内存。
- **本机静态服务**：`LocalStaticServer` 绑定 `0.0.0.0:<端口>`（默认 8080，可在 PS5 工具与
  离线破解页配置并持久化），启动前校验端口范围（1–65535）与 `ps5_elnino_1400/index.html`
  存在，运行中改端口会先停旧服务再按新端口重启，失败回滚并提示；界面展示的地址由
  `Ps5PortProbe.primaryLanIp(preferredHostIp: 主机 IP)` 选出局域网地址（优先 wlan/eth、
  排除 rmnet/tun 等虚拟网卡、同 /24 加分），只服务 `ps5_elnino_1400/` 并拦截目录穿越；
  Android 侧由 `Ps5ForegroundService.kt` 前台服务 + WakeLock 保活（iOS 不支持后台常驻），
  未开启保活时页面给出提示。
- **离线缓存明细**：`ElNinoCacheService` 缓存元信息缺文件列表时实时扫描目录补齐，
  卡片提供「查看文件（N）/ 收起文件（N）」展开具体相对路径与字节数。
- **本地数据**：`SharedPreferences` 的 `ps5_tools_config_v1` / `github_downloads_v1` / `ps5_tools_elnino_v1`
  与应用私有目录 `downloads/`、`ps5_elnino_1400/`；Android 明文 HTTP 由 `network_security_config.xml` 放行。

## 进程页图标

进程页（`lib/src/screens/processes_tab.dart`）的图标**按行懒取**，不随进程列表返回：

- 每行通过 `get_process_icon`（按 PID）请求，`ProcessIconController`
  （`lib/src/providers/process_icon_controller.dart`）按小写 exe 路径缓存：同一个程序
  的多个 PID 只请求一次、也只解码一次。
- 一次最多 2 个在途请求、最多排队 64 行：滑动时 build 出的行很多，放开并发会让服务端
  的图标解析占住输入通道。
- 服务端只返回程序自带的内嵌资源或同目录素材；解析不到的进程保留占位图标
  （`ProcessIcon` 退化成 `TileIcon`），不当成错误提示给用户。
- 服务端明确拒绝（旧版本没有这条命令）会记一条"这个路径没有图标"；连接层异常（断线、
  超时）不记，等行重建时自动重试。下拉刷新会清掉失败记录再试一次。

协议字段与 `source` 取值见仓库根目录 `protocol/v2.md` 的「进程图标」。

## 工程结构

`apps/mobile` 是一个标准 Flutter 工程，有几处需要说明：

- `android/`、`ios/` 是**交付目标**。
- `windows/` 是 `flutter create` 生成的桌面脚手架，**只用于在 PC 上快速预览界面，不是
  交付目标**；不要往里面加平台特有逻辑。
- `design/` 只放应用图标源文件（`icon/*.svg`，含出血版），**不参与构建**。
  图标按 `design/icon/*.svg` 导出到各平台尺寸目录；历史上那个依赖本机 `sharp` 路径的
  生成脚本已经删除。
- `test/` 是既有测试文件，按 [`AGENTS.md`](../../AGENTS.md) §4 保留；但交付门槛是
  `flutter analyze`，不是测试套件。

## 开发

```bash
flutter pub get
flutter analyze   # 静态检查：本仓库的交付门槛
flutter run
flutter test      # 既有测试，可选；AGENTS.md §4 不要求运行测试套件
```

## 界面设计系统

界面按 `docs/design/DESIGN-SPEC.md` 实现，色值、字号、尺寸的**唯一权威来源是该文档第 1~4 节**，
代码侧只在下面几个文件里落成 token，业务代码不要写死色值和字号。

| 内容 | 位置 | 说明 |
| --- | --- | --- |
| 语义色板 | `lib/src/theme/app_palette.dart` | `AppPalette.dark` / `.light`：背景、表面、描边、文字、品牌色、状态色、弹层遮罩等 |
| 当前主题色门面 | `lib/src/theme/app_theme.dart` | `AppColors.primary` 等；由 `MaterialApp.builder` 按实际亮度注入，因此随明暗切换 |
| 字号体系 | `lib/src/widgets/app_text_styles.dart` | H1 26 / H2 18 / Body 14 / Meta 12 / Caption 10 |
| 圆角·间距·尺寸 | `lib/src/theme/app_theme.dart` | `AppRadius` / `AppSpacing` / `AppMetrics`（页面 16、点按区 44、主按钮 48、列表行 56） |

几条必须遵守的落地规则：

- **不要新增 `const` 里引用主题色的写法**。`AppColors.xxx` 是随主题变化的 getter，不是编译期常量；
  需要 `const` 的地方用 `context.palette.xxx` 或写字面色值。
- **窗口控制贴底**。首页是常驻底部 Dock 条（`WindowDockSection`），控制页在触控区下方
  （`ActiveWindowSection`），两者共用 `lib/src/widgets/window_controls.dart` 的按钮组；
  不要把「列表/最小化/最大化/关闭」搬回页面上部。
- **顶栏只放“我在哪”**。`HomeTopBar` 只渲染「轻联 QingLink」+ 页面标题 + 主题切换，
  主操作（添加、扫描、启动）一律落在拇指区。
- **图标用真实图形**。程序图标走 `AppIcon` / `ProcessIcon` 按需从 PC 取，取不到才退回图标底衬，
  不要用“色块 + 一个字母”占位。
- **长文本一律 `maxLines: 1` + `overflow: ellipsis`**（窗口标题、路径、进程名）。
- **轻提示走顶部覆盖层**。所有 `show*SnackBar` 扩展方法最终调用 `widgets/top_toast.dart` 的
  `showTopToast`：提示钉在安全区顶部、高度随内容增长，同一时刻只保留一条。不要再给
  `SnackBar` 配一个"接近屏高"的底部 margin 把它顶到上方——提示一旦换行就会超出屏幕、
  内容被裁掉（历史缺陷）。

### 屏幕实现状态

S1~S14 已按设计稿逐张实现（暗/亮两套走同一套 token，切换不重建页面）：

| 屏 | 页面 | 关键文件 |
| --- | --- | --- |
| S1 | 首页 | `screens/home_*.dart`、`widgets/window_controls.dart` |
| S2 | 库 | `screens/library_*.dart` |
| S3 | 控制中心 | `screens/control_center_screen.dart`、`screens/control_center/*` |
| S4 | 控制（触控板） | `screens/mouse_keyboard*` |
| S5 | 更多 | `screens/more_tab.dart` |
| S6 | 进程管理 | `screens/processes_tab.dart` |
| S7 | 配对与连接 | `screens/pairing_screen.dart`（全屏页，非弹窗） |
| S8 | 设置 | `screens/settings_tab.dart`、`screens/settings_*.dart` |
| S9 | 快捷键方案 | `screens/shortcuts_screen.dart` |
| S10 | 电视遥控 | `screens/ir/tv_remote_screen.dart`、`ir/ir_remote_panel.dart` |
| S11 | 遥控器管理 | `screens/ir/ir_remote_manage_screen.dart` |
| S12 | 扫描结果 | `screens/scan_folder_screen.dart` |
| S13 | 按键与信号 | `screens/ir/ir_command_screen.dart` |
| S14 | 控制流程 | `screens/ir/ir_macro_screen.dart` |
| S15 | 工具面板 | `screens/tools_tab.dart`（底部导航第 3 个 Tab，可扩展工具网格） |
| S16 | PS5 工具 | `screens/tools/ps5_tools_screen.dart` |
| S17 | Web 管理面板 | `screens/tools/ps5_panels_screen.dart`、`ps5_panel_web_screen.dart`、`ps5_panel_file_selector.dart` |
| S18 | 仓库与下载（仓库 / 已下载 / 后台下载队列） | `screens/downloads/repo_downloads_screen.dart`、`download_tiles.dart` |
| S19 | 仓库配置（监控 / 可下载） | `screens/downloads/repo_config_screen.dart` |
| S20 | Release 文件列表（最新 / 历史切换） | `screens/downloads/repo_release_files_screen.dart`、`download_tiles.dart` |
| S21 | 发送 payload | `screens/tools/ps5_send_screen.dart`、`ps5_send_tiles.dart` |
| S22 | 离线破解网页 14.00 | `screens/tools/ps5_exploit_screen.dart`、`ps5_exploit_cards.dart` |
| S23 | 扫描本地主机 | `screens/tools/ps5_scan_screen.dart` |

底部导航为「首页 / 库 / 工具 / 更多」四项，「更多」页不再重复放版本更新监控入口。

- **二/三级页顶栏**用 `screens/common/sub_page_widgets.dart` 的 `SubTopBar`：
  只含返回键与标题，不放主操作（遵循 `DESIGN-SPEC.md` R1）。
- **其他次级页顶栏**统一为「返回键（44 tonal）+ 左对齐 H1 标题 + 右侧一个主操作」，
  主操作是品牌色文字按钮或 `＋新增` 实心小按钮，不再用居中 AppBar。
- **弹层**一律走 `widgets/app_sheet.dart` 的 `showAppSheet`：圆角 22、把手 36×4、
  左右 20、底部安全区 +16、遮罩 `scrim`；内容用 `SheetHeader` / `SheetOption` 拼，
  不要各自调用 `showModalBottomSheet`。

## 尺寸密度与真机核对（2026-11）

设计稿画布是 **390dp 宽**（iPhone 类机型），而目标安卓机逻辑宽度多为 **360dp**，
同一套 dp 值在 360dp 屏上会被整体放大 ~8%，观感偏「大」。因此全站尺寸在 SPEC 基础上
统一收了一档（≈0.92）：H1 26→24、H2 18→16、Body/Card/Row 14→13、Meta/Label 12→11、
行高 60→56、列表图标 44→40、快捷瓦片 48→44、常用应用图标 56→48、底部导航 68→62、
窗口键 40×36→36×32。点按区下限仍是 `AppMetrics.minTap = 44`，不要再往下压。

**量尺寸别靠眼睛**：用一种能打印截图横向边界 / 内容行带（`bands` 与 `edges` 两种模式）
并放大局部的量图工具，直接比对设计稿与真机的 dp 值，比肉眼估准得多。首页就是靠它定位到
三处「多出来」的留白：状态卡 78→56（内边距 16→8、图标 44→40）、快捷网格行距
90→76（`mainAxisExtent` 76→70、间距 14→6）、常用应用行距 100→84（extent 84→74、
间距 16→10）。**设计稿的行距是硬指标，别用 `SizedBox` 随手估。**

> 当时用的是开发机上的两个一次性脚本（放在截图目录里，**不在版本控制内**——该目录已被
> `.gitignore` 忽略，克隆仓库的人拿不到）。不必重建：任何能输出上述两种视图的工具都能
> 达到同样效果，需要的是方法而不是那份代码。

同类问题还有两处结构性偏差，已按设计稿改正：

- 进程列表原本「每行一张卡片 + 6dp 间隔」，设计稿是「每个分组一张整卡、行间 1dp 分隔线」，
  现在按 `_ProcessGroup` 分组渲染。
- 电视遥控的方向盘原为固定 280，占屏宽 84%（设计稿约 50%），摇杆 72×184（设计稿 60×84）。
  现在方向盘取 `min(可用短边, 屏宽×0.56, 200)`，摇杆 60×84、电源键 60、静音键 52。

两个真机踩到的坑，记在这里避免重犯：

- **`BoxDecoration` 同时给 `border` 和 `borderRadius` 时，子内容会整块不绘制。**
  表现是列表首/末行变成一条空白卡片（高度对、内容全无）。库列表的「一张卡片多行」因此
  改成：`DecoratedBox` 只画直角描边，圆角由外层 `ClipRRect` 裁（见 `library_tiles.dart`）。
- **飞书/系统通知会盖住顶栏**。真机截图对不上顶栏时，先确认不是「已连接到无线调试」这类
  抬头通知，必要时临时 `adb shell settings put global heads_up_notifications_enabled 0`，
  拍完记得改回 1。
