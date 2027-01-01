# 开发与排障

配套阅读：[`architecture.md`](architecture.md)（结构）、[`protocol/v2.md`](../protocol/v2.md)（手机协议）。

---

## 1. 环境要求

| 组件 | 要求 |
| --- | --- |
| 操作系统 | Windows 10/11 x64（桌面端、Windows 服务、系统控制都需要） |
| Rust | stable，需支持 edition 2024（当前验证于 1.96） |
| nsh CLI | 0.10；仅修改 `apps/desktop/nsh-panel` TSX 时需要，日常 `cargo build` 不需要 |
| Flutter/Dart | 仅移动端需要 |
| Visual C++ 构建工具 | `rusqlite` 使用 `bundled`，需要 C 编译器 |

---

## 2. 构建

### 2.1 桌面端

```powershell
# 仓库根目录
cargo build -p qinglink-desktop --bin QingLink
# 产物
target\debug\QingLink.exe
```

nsh 面板的 `dist/bundle.js` 与 `dist/capabilities.json` **入库**，由
`build.rs` 用 `include_str!` 直接嵌入 exe；构建期不跑 nsh CLI，也不依赖 Node。
新增或修改 `host.call` 时，必须同步改 `nsh.json`、重新 `nsh build`、再重新编译 exe，
三者缺一不可——否则 nsh 会以 `ERR_ACCESS_DENIED` 拦截调用，界面显示黄字。

`build.rs` 只在一个"内嵌资源已经过期"的情况下打 `cargo:warning`，不阻断构建：

- **服务资源旧于服务源码**：`apps/desktop/assets/input/QingLinkService.exe` 比
  `services/qinglink-service` 或 `crates/qinglink-windows` 的源码旧——按第 5 节
  「改了服务端代码」的步骤刷新。这两个源码树都在服务二进制里：管理协议在
  `services/`，图标管线在 `crates/qinglink-windows`，任何一处改动没重装服务，
  手机端和桌面端都会看到"没有图标"。
  该文件是构建产物、**不入库**（`.gitignore` 的 `/apps/desktop/assets/input/*.exe`）。
  全新 clone 里它根本不存在，这种情况 `build.rs` **不报警**（只有
  `QINGLINK_REQUIRE_INPUT_ASSETS=1` 才会让构建失败），症状出现在运行时：面板
  「修复服务」提示资源缺失，先按本文档 §2.3 生成它。

`build.rs` 还负责 Windows 资源：`qinglink.rc` 里只有两样东西——应用清单
（`1 RT_MANIFEST`）与应用图标（`1 ICON "assets/app-icon.ico"`）；`FILEVERSION` /
`FileVersion` 由 `qinglink_version::version_info_rc` 按当前构建号生成后嵌入（见 §2.4）。
版本号一变，`build.rs` 就会因 `../../crates/qinglink-version/build-number.txt` 变化而重跑。

**应用图标。** `apps/desktop/assets/app-icon.ico` 与移动端应用图标同源
（[`apps/mobile/design/icon/icon_v4.svg`](../apps/mobile/design/icon/icon_v4.svg)），
含 16/24/32/48/64/128/256 七个尺寸——只放一张大图会让任务栏与标题栏的 16px 图标靠位图
缩放糊掉。换图标只替换这一个文件，`build.rs` 已用 `cargo:rerun-if-changed` 监视它。
资源管理器、任务栏、Alt+Tab 与文件属性里的「更改图标」读的都是它。**注意托盘图标是另一套
资产**：`apps/desktop/assets/tray-icon.svg` 在运行时由 `resvg` 渲染，`--self-check` 还按它断言
`has_brand_blue` / `has_white_glyph`（见 [`architecture.md`](architecture.md) §6.1）；换托盘图标
要同时改这两处，换 exe 图标则不必碰托盘。

本仓库没有构建脚本：跨语言编排全部由 `build.rs` 承担，日常只用
`cargo` / `nsh` / `flutter` 的原生命令（[`AGENTS.md`](../AGENTS.md) §7）。

### 2.2 nsh 面板

```powershell
cd apps\desktop\nsh-panel
nsh check
nsh build -o dist
```

`nsh-panel/` 是标准 TSX 项目：`nsh.json`（元数据与 `capabilities.host`）、`App.tsx`
（按 `host.params.mode` 分发）、`src/quick*.tsx`（手柄快捷面板）、`src/admin*.tsx`
（完整管理窗口）、`src/types.ts` / `src/ui.tsx`（共享模块）、`.nsh/`（CLI 生成，不提交）、
`dist/`（产物，入库）。面板不需要 `node_modules`，也没有 npm 构建路径。

同一 bundle 服务两扇窗口：Xbox 键唤起的快捷面板注入 `mode = "quick"`，托盘右键「打开管理
窗口」注入 `mode = "admin"`。两者共用通用 host handler，管理窗口另挂 `admin_*` 与
`update_*` 两组 host handler。配色集中在 `src/types.ts` 的 `C`，组件只引用这些常量。面板固定为
浅色简约风，不再提供主题切换；修改配色时确认两扇窗口、四个快捷页签的选中态与提示文字仍然可读。
管理窗口里轮询与图标补齐等后台读取走 `admin_state.ts` 的 `invokeQuiet`（不切忙碌徽标、不写
失败横幅），只有用户动作才用 `invoke` 驱动顶栏状态与错误提示；读 signal 的区块同样必须是
普通函数调用，不能写成 JSX 组件标签。

**响应式约定。** nsh 会把 JSX 组件挂到独立 owner/响应式根，组件内部读取的顶层 signal
不在 App 的追踪作用域内，host 事件更新后不会重渲染。因此 `App.tsx` 中的页签渲染函数
必须是普通函数调用（`gamesTab()`），并让 signal 读取落在 App 的渲染作用域。根 View 的
`flex:1 + minHeight:0` 同样关键，否则内层 Scroll 高度坍塌为 0，列表不可见。

### 2.3 服务与移动端

```powershell
cargo build --release -p qinglink-service --bin QingLinkService
cd apps\mobile; flutter pub get; flutter run
```

发布时把服务放到 `apps/desktop/assets/input/QingLinkService.exe`，再以
`QINGLINK_REQUIRE_INPUT_ASSETS=1` 构建桌面端。该文件是 `services/` 的**构建产物，不入库**：
全新 clone 必须先按上面的 `cargo build -p qinglink-service` 加 `Copy-Item` 生成它。
服务建议做 Authenticode 签名，但安装**默认不校验**
签名——本机自建的未签名产物可以直接通过 nsh 面板「管理」页的「修复服务 / 重新授权」安装。要强制签名，在启动桌面端之前设置
`QINGLINK_REQUIRE_SIGNED_INPUT=1`，此时提权助手会拒绝未签名的服务资源或桌面端。无论哪种模式，
内嵌资源的 SHA256 都会核对。

### 2.4 版本号

桌面端、服务端与移动端统一使用**三位语义版本**，形如 `1.0.2`（见根 `Cargo.toml`
的 `[workspace.package] version` 与 `apps/mobile/pubspec.yaml` 的 `version` 前半段，
两者保持同步；移动端 pubspec 还须附带内部构建号，如 `1.0.2+10002`，
否则 Flutter 会把 Android `versionCode` 打成 1 而无法覆盖旧包，但界面与 tag
始终只显示三位）：

- 用户可见版本号与 Release tag 均为三位（`desktop-v1.0.1` / `mobile-v1.0.1`），
  **手工维护**：功能变了改 minor，只有修 bug 改 patch，破坏性变更改 major；
  不再把 `+构建号` 写进 tag 或界面。旧 tag（如 `mobile-v1.0.0+13`）仍被客户端兼容。
- 构建号只用于平台内部单调递增的整数（Windows 文件属性第四段 / Android versionCode），
  由三位版本按 `major*10000 + minor*100 + patch` 派生（如 `1.0.1` → `10001`），
  与移动端 `update_provider.dart` 的 `_expectedVersionCode` 保持同一公式。
  这样既保证 APK 的 versionCode 严格大于旧包，也不必把构建号暴露给用户。

桌面端**本地开发构建**的内部构建号仍由 `crates/qinglink-version/build.rs` 自动维护：
被跟踪的源码（`crates/*`、`apps/desktop/src`、`apps/desktop/nsh-panel`、
`apps/desktop/assets`、`services/qinglink-service/src`、`protocol/`，以及根 `Cargo.toml`、
桌面端的 `.rc` 与应用清单）指纹一变就加一，同一份源码重复构建不会变。`assets/input/`
下的服务二进制是构建产物，**不计入**指纹——否则刷新服务资源会让桌面端的号无谓地涨。
状态记在 `crates/qinglink-version/build-number.txt`（第一行构建号，第二行上次的源码指纹），
**它与代码一起提交**：每次改动跑一次构建，这个文件就会变，提交时带上即可。

**CI 发布构建是例外**：两条流水线从三位 tag 派生构建号（桌面端写入环境变量
`QINGLINK_CI_BUILD_NUMBER`，移动端传给 `flutter build apk --build-number`）。
此时 `build.rs` 直接用注入的构建号，既不算源码指纹也不写回状态文件——因为 CI
checkout 出来的文件修改时间全部重置，照常算指纹必然与仓库里存的对不上而白白自增，
导致产物版本与 tag 不一致。本地开发不设这个变量，行为不变。

版本号出现在四个地方，都取自同一份 `qinglink_version::VERSION`：

| 位置 | 字段 |
| --- | --- |
| 桌面端 Windows 文件属性 | `FILEVERSION` / `FileVersion` |
| 服务端 `GET /api/v2/health` | `app_version` |
| `--self-check` 输出 | `version` |
| Windows 文件属性（两个 exe） | `FILEVERSION` / `FileVersion` |

Windows 版本资源不再写死在 `.rc` 里：`apps/desktop/qinglink.rc` 只保留应用清单与应用图标
（`1 RT_MANIFEST` / `1 ICON`），版本信息由
`qinglink_version::version_info_rc` 在构建脚本中生成；服务端没有静态 `.rc`，完全由
`services/qinglink-service/build.rs` 生成。`0.1.0+13` 对应 `FILEVERSION 0,1,0,13`。

不要再用 `env!("CARGO_PKG_VERSION")` 展示版本：它只有语义版本，看不出两次改动。

检查更新时对比版本用 `qinglink_version::is_newer(candidate, current)`：先比语义版本三段，
相等再比内部构建号；三段已变时直接以三段为准，因此 `1.0.1+10001` 会高于
`1.0.0+144`。前端与移动端按同一套语义各自实现比较函数。

### 2.5 发布流水线

GitHub Actions 三条流水线各司其职，**构建发布与 Gitee 搬运彻底分离**：

| 流水线 | 触发 | 校验 | 构建与产物 |
| --- | --- | --- | --- |
| `.github/workflows/desktop-release.yml` | `desktop-v<三位语义版本>` | tag 版本 == `Cargo.toml` 的 `workspace.package.version` | Windows runner：从源码 `nsh check` / `nsh build` 重建面板产物 → 服务 → 刷新内嵌资源 → 桌面端；产出 `QingLink.exe` + `SHA256SUMS`，发布到 GitHub Release（源码到成品，不要求本机预先构建 `dist`） |
| `.github/workflows/mobile-release.yml` | `mobile-v<三位语义版本>` | tag 版本 == `pubspec.yaml` 的 `version` 前半段，且随附 `+<派生构建号>` | Ubuntu + Flutter：APK + 同名 `.apk.sha256`；先跑 `flutter analyze`，发布到 GitHub Release |
| `.github/workflows/sync-gitee.yml` | 手动触发（`workflow_dispatch`） | GitHub Release 资产 SHA-256 校验 | 不重编：单独搬运已有 Release 到 Gitee，可指定逗号分隔的 tag 列表，留空默认两端最新 |

两条发布流水线**不调用** Gitee 同步：跨境上传 40~50 MB 通常要 45~60 分钟且偶发 400/断流，
放在主发布末尾会拖慢构建、让已成功发布的版本误报失败。需要国内镜像时再单独运行
`sync-gitee.yml`，同步失败只影响该独立工作流，不影响 GitHub Release 与客户端升级。

两条发布流水线在创建 Release 前都会自动生成**只含功能变化**的正文（`body_path:
release-notes.md`）：取上一个同前缀 tag 到当前 tag 之间、改动落在对应端源码目录内的
`feat` / `fix` 提交，去掉 conventional commit 前缀，并过滤版本号、构建号、CI、文档等
维护性提交（最多 20 条；没有可展示条目时写「维护与稳定性改进」）。下载直链、文件
字节数、SHA-256 与排障说明**不写进 Release 正文**——这些信息由客户端通道逻辑与
`apps/mobile/README.md` 承载，Release 页面只回答「这个版本改了什么」。

Gitee 侧只**搬运**而不重编：GitHub 那一条已经用固定密钥签好名并跑过
`apksigner`、ZIP 与 zipalign 校验，桌面端也已内嵌固定版本的服务二进制，换一台 runner
重编只会引入签名与工具链差异。同步逻辑集中在复合动作
`.github/actions/sync-gitee-release/action.yml`：先从 GitHub Release 取回资产并做
`sha256sum -c`，再调用 Gitee Releases API 创建/复用同 tag Release 并附加资产，
全程在 GitHub runner 上完成，不依赖本机或 Gitee Go。两个 Release 的资产文件名完全相同，
客户端走同一套校验逻辑，`(APK 地址 + .sha256)` 的老客户端规则也照旧成立。

在 GitHub 仓库 Settings → Secrets and variables → Actions 配置密文变量 `GITEE_TOKEN`
（Gitee 私人访问令牌，需仓库读写权限），然后按需手动触发 `sync-gitee.yml`。
未配置时同步步骤只告警跳过。重跑或回填会复用已存在的 Gitee Release，同名资产已存在时
跳过上传，不会重复附加文件；脚本关闭 xtrace，令牌不会进入构建日志。Gitee 仓库需保留与
GitHub 相同的版本 tag（客户端按 tag 解析版本）。

GitHub 海外 runner 到 Gitee 的上传链路约 13~17 KB/s，一个 40~50 MB 安装包需要
45~60 分钟（单资产超时设为 1 小时）；这是跨境带宽限制，不是卡死。上传时把文件名中的
`+` 编码为 `%2B`，否则 Gitee 会把它解析成空格，导致客户端按精确文件名匹配失败。

移动端「检查更新」以 GitHub 主仓库为唯一版本真相源，API 查询与 APK / 清单下载
默认走内置加速节点（`gh-proxy.org` → `gh-proxy.com` → `v6.gh-proxy.org` →
`ghfile.geekertao.top` → 直连；可配自定义镜像、直连或自动择优），Gitee 仅作同版本加速镜像：
只有镜像的 tag 与版本号均与 GitHub 主仓库一致时才加入下载候选，不参与版本判定。
桌面端并发查询 GitHub 与 Gitee（版本高者优先、同版本优先 Gitee），其中 GitHub API 与更新
文件下载同样按上述内置加速节点顺序回退（见 `updater/accel.rs`）；下载与 SHA-256 校验始终
回到命中该 release 的渠道。桌面端更新文件先写 `.part` 临时文件、边下边算 SHA256，校验通过后
才落定到待安装目录；进度由文件计数与 `Content-Length` 字节进度共同折算。

桌面流水线把 tag 里的构建号写入 `QINGLINK_CI_BUILD_NUMBER`（见 §2.4），否则 CI checkout
后文件时间全变、指纹自增会让产物版本与 tag 对不上。**新增更新相关代码时**，发布前记得：
版本号递进（`Cargo.toml` / `pubspec.yaml`）、按本机构建更新并提交 `build-number.txt`、
确认两端 release asset 各只含两个文件：程序本体（`QingLink.exe` / APK）与校验清单
（GNU sha256sum 行格式，可用 `sha256sum -c` 校验）。桌面端清单名为 `SHA256SUMS`；
移动端刻意命名为 `<APK 文件名>.sha256`——旧版客户端只会请求「APK 地址 + `.sha256`」，
改名会让它们 404。客户端按精确文件名匹配这两个资产；不再发布独立更新器 exe，
旧客户端无法从新 release 自动更新。

移动端还有一条额外约束：**APK 必须由固定密钥签名，且签名方案 v1/v2/v3 全开**。
Android 只允许同包名 + 同签名的 APK 覆盖安装，而 runner 每次全新、AGP 默认 debug 密钥
每次现生成，等于发一版换一次签名，已安装的客户端会在更新时报签名冲突。密钥与密码刻意
随源码提交（`apps/mobile/android/keystore/qinglink-release.jks` + `key.properties`）。
另外 AGP 在 `minSdk >= 24` 时默认关闭 v1（JAR）签名，产物不含 `META-INF/*.RSA`，
部分安装器会提示「没有签名文件」，所以显式打开 v1/v2/v3。CI 打包后用
`apksigner verify -v --print-certs` 校验证书 SHA-256 并断言 v1、v2 均存在，另外跑
`unzip -t` 与 `zipalign -c 4`，任一不符直接失败。轮换密钥等于让老用户卸载重装，
改指纹时要同步改工作流。详见 `apps/mobile/README.md`。

移动端安装链路的两个约束：

- **只打真机 ABI**（`--target-platform android-arm,android-arm64`）。universal 包默认
  还带 x86_64 引擎（约 20 MB），只有模拟器会用；去掉后包体从 ~58 MB 降到 ~36 MB，
  慢链路下被截断的概率显著下降。
- **应用内安装走 `PackageInstaller`**（`apps/mobile/android/app/src/main/kotlin/com/qinglink/mobile/InstallChannel.kt`），
  不再用 `open_filex` 的 `ACTION_VIEW`：只有前者能把系统的真实失败原因
  （`INSTALL_PARSE_FAILED_NO_CERTIFICATES` 等）带回来。安装前客户端还会核对
  字节数 → SHA-256 → 包名 → versionCode → 签名者，坏包不会交给安装器。
  「安装包未包含任何证书」的语义是**一个证书都收不到**（文件被截断/不是 APK），
  与「签名不一致」（`INSTALL_FAILED_UPDATE_INCOMPATIBLE`）是两回事，排查见
  `apps/mobile/README.md`。

### 2.6 在 OpenIDEA 里开发与打包

项目级运行配置在 [`.openidea/run.toml`](../.openidea/run.toml)，打开仓库即自动加载，
配置选择器里可直接运行，无需再手敲命令：

| 配置 id | 名称 | 作用 |
| --- | --- | --- |
| `user:dev-desktop` | 开发 · 桌面端 | `cargo run --bin QingLink`，带 DEBUG 日志与启动面包屑 |
| `user:dev-desktop-clean` | 开发 · 桌面端（独立数据目录） | 同上，但 `QINGLINK_DATA_DIR=.tmp-data`，不污染真实配置 |
| `user:nsh-panel-build` | 构建 · nsh 面板 | `nsh build`，改 TSX 后先跑这条再编译 exe |
| `user:build-service-release` | 打包 · 服务（release） | 构建 `QingLinkService.exe` |
| `user:copy-service-asset` | 打包 · 刷新内嵌服务资源 | 复制服务 exe 到 `assets/input/` |
| `user:package-desktop` | 打包 · 桌面端（release，完整流程） | 依次构建服务 → 刷新资源 → release 构建桌面端 |
| `user:self-check` / `user:check-service` | 诊断 · 自检 / 服务管道 | 对应两个诊断开关 |
| `user:verify-fmt` / `user:verify-check` | 校验 · Rust 格式 / 全工作区编译 | 静态校验 |

个人专用配置（含被删除的检测配置）放 `.openidea/run.local.toml`，已由
`.openidea/.gitignore` 排除，不入库。`user:nsh-panel-build` 需要 nsh CLI 在 PATH 上；
其余配置只用 `cargo` / `powershell`，与本仓库"不新增包装脚本"的约定一致——run.toml 是
IDE 配置，不是脚本。

---

## 3. 运行

```powershell
# 直接运行（数据进 %LOCALAPPDATA%\QingLink）
target\debug\QingLink.exe

# 用独立数据目录，便于测试且不污染真实配置
$env:QINGLINK_DATA_DIR = "$PWD\.tmp-data"
target\debug\QingLink.exe
```

**在 workspace 根目录用 `cargo run --bin QingLink` 时日志会打在该终端。** debug 构建是
**console 子系统**进程（release 才是 GUI 子系统、无控制台窗口），因此它像普通命令行程序
一样继承启动它的终端，`tracing` 的 stderr 层直接可见，默认等级是 `info`：

```powershell
cargo run --bin QingLink              # 终端上直接看到 INFO 及以上的日志
$env:RUST_LOG = 'debug'               # 或 $env:QINGLINK_LOG_LEVEL = 'debug'
cargo run --bin QingLink              # 同一终端里追加 DEBUG 记录
```

裸级别名（`debug`）会被展开成 `QingLink=debug,qinglink=debug`——`EnvFilter` 的目标匹配
区分大小写，只写一个会丢掉另一半日志。不设任何变量时按 `info` 运行；`RUST_LOG` 与
`QINGLINK_LOG_LEVEL` 都只在**非空白**时才算设置，所以 shell 里留下一个空的 `RUST_LOG=`
不会把日志关掉。

> 历史实现曾在**所有**构建里使用 GUI 子系统，再于启动时 `AttachConsole(ATTACH_PARENT_PROCESS)`
> 并把标准句柄指向 `CONOUT$`。实测这条路必然丢日志：重定向到控制台就绕开了 `cargo run`
> 读的那个管道，而在低完整性会话里 `AttachConsole` 与 `CreateFileW("CONOUT$")` 都会失败。
> 已删除，改为按 profile 选择子系统。

启动后：

- 托盘出现 QingLink 图标（Windows 11 可能先放进折叠区，可拖到任务栏固定）；
- 按 Xbox 键唤起 nsh 手柄面板（托盘右键菜单第一项「打开手柄面板」同效）；
  托盘左键单击 = 打开 nsh 管理窗口（已打开则置前聚焦），右键 = 菜单（含手柄面板 / 管理窗口入口）；
- 手机发起配对时弹出置顶窗口显示配对码，配对成功 / 超时 / 取消后自动关闭
  （时序见 `docs/architecture.md` 9.4）。

**`Shell_NotifyIcon(NIM_ADD)` 被拒绝时会在日志里提示改用 Xbox 键面板**；拒绝后仍会按定时器
重试一段时间（覆盖"Explorer 刚重启"这类可恢复情况）。若是**重试无法修复**的拒绝——
最常见的是完整性级别不匹配——则不再空耗重试预算，立刻记录一条 `ERROR` 并给出处理办法。

**完整性级别由启动它的宿主决定。** 终端是 medium 不等于从它启动的子进程是 medium：
子进程继承父进程的令牌，而 low 进程无法创建 medium 子进程。启动日志与
`--self-check` 都会打印本进程与实际通知区域所有者的级别，直接以它为准：

```text
INFO QingLink: QingLink 桌面端启动 ... integrity=low shell_integrity=medium
```

| 端口 | 用途 |
| --- | --- |
| 3721 | 服务对外协议（HTTP + WS） |
| 3723 | UDP 局域网发现 |

**退出会请求服务停止**，这与"重启"不同。验证时若不想影响正在运行的服务，
请强制结束进程（`Stop-Process`）而不是走托盘菜单的"退出"。

**正在运行的实例会锁住 exe。** `cargo run` 在这种情况下的表现是构建阶段报
`error: failed to remove file ...\target\debug\QingLink.exe` / `拒绝访问。 (os error 5)`
然后立刻退出——这**不是**应用启动失败，而是 Windows 不允许覆盖正在运行的镜像：

```powershell
Stop-Process -Name QingLink -Force   # 或者从托盘菜单退出
cargo run --bin QingLink
```

即使 exe 没有被锁（源码未变，cargo 直接复用已有产物），第二次启动也会命中单实例检查：
进程写一条 `已有实例在运行，激活并退出` 后立即退出。

---

## 4. 自检

```powershell
# debug 构建是 console 子系统，直接继承终端，无需重定向
target\debug\QingLink.exe --self-check

# 只探一次服务命名管道，打印完整错误链与原始 OS 错误码
target\debug\QingLink.exe --check-service
```

`--self-check` 不会触碰服务，可以在应用运行期间执行；它对"托盘图标不显示"给出可判读的结论：

| 字段 | 判读 |
| --- | --- |
| `tray_icon.monochrome` | `true` = 图标已退化成单色，检查是否有人重新引入了黑色模板转换 |
| `tray_icon.has_brand_blue` / `has_white_glyph` | 品牌图形是否完整 |
| `tray_icon.icon_handle_ok` | 像素是否成功合成为 `HICON`；`false` 时 `icon_handle_error` 给出原因 |
| `tray_icon.png` | 渲染结果同时写成 PNG，可直接用眼睛确认 |
| `tray_registration.visible` | `Shell_NotifyIcon(NIM_ADD)` 是否被 shell 接受；**`false` = 图标没有注册** |
| `tray_registration.verified` | `Shell_NotifyIconGetRect` 是否确认图标已在通知区域（折叠区也算已注册） |
| `tray_registration.rect` | `GetRect` 返回的真实坐标；`null` 表示图标在折叠区或未注册 |
| `tray_registration.error_code` | 失败时 shell 的 `GetLastError`（`5` = 拒绝访问） |
| `tray_registration.integrity` | **本进程**令牌完整性；与任务栏不一致时图标一定注册不上 |
| `tray_registration.shell_integrity` | 通知区域所有者（通常是 `explorer.exe`）的完整性 |
| `tray_registration.attempts` | 已尝试的重试次数：启动时首次注册就被永久拒绝为 `0`（还没走过重试）；重试路径上为该轮已尝试次数 |
| `tray_registration.blocked_reason` | 非空 = 重试无法修复，字段本身就是处理办法 |
| `log_dir_writable` | 日志目录是否可写 |
| `panel.mode` | 固定为 `nsh`；桌面端没有浏览器 UI |
| `service.*` | 服务安装/运行/二进制哈希比对结果，以及回环健康协议 `network_ready` |

服务**管道**是否可连由 `--check-service` 单独回答（`--self-check` 刻意不触碰服务）。
它的 `probe.outcome` 直接给出结论：

| `probe.ok` | `probe.code` | 含义与处理 |
| --- | --- | --- |
| `true` | 服务端返回的结论码（`capabilities` 为 `OK`） | 管理通道可用，桌面端能完整工作 |
| `true` | `VERSION_MISMATCH` | 服务协议版本与桌面端不同，但**按兼容模式连接可用**；`service_version` / `desktop_version` 给出两侧版本，`outcome` 提示更新。支持的功能照常用，不支持的命令由服务端 `UNKNOWN_COMMAND` 单独拒绝 |
| `false` | `PIPE_UNREACHABLE` | 连不上管道或请求失败；`probe.error` 含完整错误链与 OS 错误码 |

版本不同**不再阻断连接**：旧服务缺少 `capabilities` 时用本地 `legacy_capabilities()` 兜底，
服务租约心跳也按兼容模式继续。`probe.outcome` 会按 `install_state` 把 `PIPE_UNREACHABLE` 再分成
"服务没装 / 未运行"与"环境禁止管道"两种处理建议；`probe.code` 本身不区分。

---

## 5. 排障

### 按 Xbox 键没有弹出面板

按顺序查：

1. 进程还在吗？`Get-Process QingLink`
2. 手柄监听是否启动？日志里搜 `gamepad watcher started`；缺失说明 XInput 不可用。
3. 面板状态机是否卡在过渡态？日志里搜 `Xbox 键在面板过渡态被忽略`；这是防双击在工作，
   松开再按即可，不需要重启。
4. 看日志：`%LOCALAPPDATA%\QingLink\logs\qinglink.<日期>.log`。

桌面端不再监听 HTTP，也没有浏览器界面；旧版内部 HTTP 端口不存在是正常的。

### 面板出现黄字错误

黄字通常来自 `host.call` 失败，按下面顺序定位：

1. 日志里搜 `面板前端错误` 与具体 host 函数名；前端错误已通过 `log_error` 回传。
2. 若报 `the embedding app did not answer`，说明 Rust handler 没有 `resolve` / `reject`。
3. 若报 `ERR_ACCESS_DENIED`，说明 `nsh.json` 的 `capabilities.host` 少声明了该函数，
   或 `dist/capabilities.json` 没有随 `nsh build` 更新。
4. 若报"服务未授权当前桌面端"，先看日志里的身份失败原因：哈希失配已由服务自愈，
   重新连接即可；若是映像路径不符或登记文件缺失，从托盘打开管理窗口，点侧边栏
   「安装 / 修复服务」。

### 托盘图标看不见

按顺序查，每一步都有明确判据：

1. **图标是不是被拒绝了？** 跑 `--self-check`，看 `tray_registration.visible`：
   - `false` → 图标没有注册成功（不是折叠区问题）。`error_code` 给出原因，`integrity` /
     `shell_integrity` 给出两边的完整性级别，`blocked_reason` 会直接写出处理办法。
   - 最常见的是**完整性级别不匹配**：进程以管理员运行而任务栏不是，或进程被降级。
     如果 `integrity=low` 而 `shell_integrity=medium`，说明启动宿主把它降级了。
     注意"我的终端是 medium"并不等于"它启动的进程是 medium"——子进程继承父进程的令牌，
     而 low 父进程无法创建 medium 子进程；本会话里 DSH 给的 pwsh 就是 low，从它启动
     `cargo run` 得到的必然是 low。请以应用自己测出的 `integrity` 为准：
     从资源管理器双击 `target\debug\QingLink.exe`，或在普通用户终端里执行
     `target\debug\QingLink.exe --self-check` 复核。应用使用 `asInvoker`，不会请求管理员
     权限；低完整性宿主无法通过应用自身的清单安全地提升到任务栏级别。
     同一次运行里的启动日志也会打出这两个级别：
     `INFO QingLink: QingLink 桌面端启动 ... integrity=low shell_integrity=medium`。
   - `true` 且 `verified=true` → `Shell_NotifyIconGetRect` 已确认图标在通知区域；
     `rect` 是它的真实坐标。
2. **先看 Windows 11 的折叠区**（任务栏的 `^` 或"其他系统托盘图标"），把它拖到任务栏上
   固定。注册被拒绝或重试停止时桌面端会在日志里提示改用 Xbox 键面板。
3. **图标像素对不对？** 确认 `--self-check` 的 `monochrome` 为 `false`、
   `icon_handle_ok` 为 `true`。`monochrome` 为 `true` 说明有人把图标转成了纯黑——这正是
   本项目历史上的真实缺陷，见 [`architecture.md` 第 6 节](architecture.md#6-托盘子系统含历史缺陷)。
4. **图标消失了又出现？** Explorer 重启会让图标消失；托盘窗口监听 `TaskbarCreated`，并在收到通知后重新执行 `NIM_ADD`（同时解除"永久拒绝"状态，因为新的通知区域可能与本进程同级）。启动时 Shell 尚未就绪导致的短暂失败也会定时重试；**重试无法修复的拒绝**（`error_code=5` 且完整性级别不一致）不会空耗预算，会立刻记录 `ERROR` 并提示按 Xbox 键唤起面板。

托盘不再依赖 `tray-icon` 之类的托盘 crate，而是直接用 Win32 外壳 API，原因和实现要点见
[`architecture.md` 第 6.1 / 6.1.1 节](architecture.md)。

### 面板提示"服务未安装/未连接"

这是**预期降级**，不是面板崩溃。检查：

```powershell
sc.exe query QingLinkService
```

若未安装，左键点击托盘打开管理窗口，点侧边栏「安装 / 修复服务」（会弹 UAC）。

### 游戏列表为空、设备与配对不可用

桌面端与服务之间走命名管道。有三个常见原因，`--check-service` 会把它们区分开：

1. 服务确实没运行；
2. **执行环境禁止打开命名管道**。受限沙箱会阻止子进程访问命名管道；日志里会出现
   `cannot connect to local pipe`，而 `install_state` 却报告服务正在运行——这个组合就是
   环境限制的典型特征，不是代码缺陷。
3. **装了旧版服务**（版本不匹配）。此时管道能连上、服务也在跑，但服务可能不认识部分
   v2 管理命令 DesktopCommand。桌面端按兼容模式连接，界面提示更新；支持的功能照常用，
   个别新命令由服务端 `UNKNOWN_COMMAND` 拒绝。`--check-service` 输出

   ```json
   "probe": { "ok": true, "code": "VERSION_MISMATCH", "outcome": "兼容模式可用：..." },
   "service_version": "0", "desktop_version": "2",
   "install_state": { "available": true, "service_binary_matches": true, "service_running": true }
   ```

   **要升级就重装**：在管理窗口点侧边栏「安装 / 修复服务」即可。修好的前提是
   `apps/desktop/assets/input/QingLinkService.exe` 本身是新的（见下节）。桌面端 exe 的
   授权会由服务自动刷新，无需额外重新授权。不升级也能用旧服务支持的那部分功能。

最快的确诊方式：

```powershell
target\debug\QingLink.exe --check-service
```

它会打印完整错误链（包含原始 OS 错误码，例如 `CreateFileW failed for local pipe:
Access is denied. (os error 5)`）。**"服务在运行 + 管道被拒"时不要重装服务**，
换个执行环境即可：在普通用户会话（Windows Terminal / VS Code 集成终端）中直接运行
`target\debug\QingLink.exe`，或让受限会话临时获得完全访问权限。

同一原因还会连带一件事，同样是预期降级而非故障：`--self-check` 的
`log_dir_writable` 为 `false`（写不进去数据目录），日志只落到 stderr，文本文件一天也
不会有。

### 手机显示"未检测到显示器"

`get_displays` 由**会话代理**在用户会话里执行。服务本体跑在 Session 0，那里没有交互
桌面，`EnumDisplayDevicesW` 枚举不到任何"连接到桌面"的显示器，所以服务进程自己做枚举
只能是空列表。排查顺序：

1. 确认会话代理存在：

   ```powershell
   Get-Process QingLinkService | Select-Object Id, SessionId
   ```

   应当有两行：服务本体 `SessionId 0`，会话代理 `SessionId 1`。只有一行说明代理没起来，
   在服务日志里搜 `Session agent launched` 与 `Failed to launch session agent`。
2. 代理随服务启动，有几秒延迟；开机后立刻打开控制中心可能失败一次，点右上角刷新即可。
3. 仍失败时看控制中心错误行的文案：`AGENT_REQUEST_TIMEOUT` 表示代理管道 3 秒内没应答；
   `未检测到连接到 Windows 桌面的显示器` 表示代理自己也没枚举到（PC 确实没接显示器，
   或代理被拉到了非交互会话）。

服务升级后必须让**服务与代理一起重启**（nsh 面板「管理」页的「修复服务 / 重新授权」），
只重启桌面端不会换掉正在运行的代理。

### 改了服务端代码，界面却仍显示"服务未连接"

`QingLinkService.exe` **不由桌面端的构建流程编译**，而是作为资源内嵌在
`apps/desktop/assets/input/`（构建产物，不入库）并由"安装 / 修复"释放到
`C:\Program Files\QingLink\Input`。因此只改 `services/` 或 `crates/` 是不会生效的，
"修复服务"也只会重新装回同一个旧二进制。

正确的顺序（顺序不可颠倒）：

```powershell
# 1. 先退出正在运行的桌面端（它占着 target\debug\QingLink.exe，不退出无法重新链接）

# 2. 重建服务并刷新内嵌资源
cargo build -p qinglink-service --bin QingLinkService
Copy-Item .\target\debug\QingLinkService.exe .\apps\desktop\assets\input\QingLinkService.exe -Force

# 3. 重建桌面端（build.rs 会重新内嵌资源；资源比服务源码旧时会打印 cargo:warning）
cargo build -p qinglink-desktop --bin QingLink

# 4. 启动新的桌面端（无需再手动重新授权）

# 5. 验证
target\debug\QingLink.exe --check-service   # 期望 probe.ok = true
```

第 3 步必须**最后**做：新 exe 首次连接服务时，若会话身份与映像路径校验通过但
`C:\Program Files\QingLink\Input\trusted-desktop.json` 里的 SHA256 与旧 exe 不符，服务会
自行原子刷新登记——因此重新打包后**不必再点「修复服务 / 重新授权」**。只有映像路径变化
（换了运行位置）或登记文件缺失时才需要提权重装：从托盘打开管理窗口，点侧边栏常驻的
「安装 / 修复服务」。若同时更新了服务二进制，也用这个入口补装。

### 退出桌面端后服务也没了

这是设计行为，不是故障：桌面端的**显式退出**会向服务下发 `shutdown`，服务连同它的会话代理
一起停止（`service_lifecycle::shutdown(true)`）；托盘"重启桌面端"只释放租约，不停服务。
下次启动桌面端时 `prepare_service()` 会走免提权的 `start_service_direct()` 把服务拉回来
（服务 ACL 授予交互用户 `SERVICE_START`），所以正常流程**不会**再弹 UAC——`sc.exe query
QingLinkService` 显示 STOPPED 时不必急着"修复服务"。

修复服务时若报 `无法安装 QingLinkService.exe: 另一个程序正在使用此文件 (os error 32)`，
说明停服务之后仍有 `QingLinkService.exe --session-agent` 子进程在退出中、继续映射着服务镜像。
安装已按 500ms 间隔重试最多 15 秒，正常情况下几秒内就会成功；只有超过重试窗口才会报这个错。

### 日志保留多少、从哪里看

日志不写数据库。桌面端先把日志追加到按天轮转的文本文件
`%LOCALAPPDATA%\QingLink\logs\qinglink.<日期>.log`，同时在进程内保留最近 5000 条环形缓冲，
供 `--self-check` 与命令行排障定位"刚刚发生了什么"；这份缓冲不跨重启，也不是用户界面的
数据来源。管理端删除后不再提供日志界面、下载接口或实时推送，排障直接看文本日志即可。

服务日志在 `%ProgramData%\QingLink\logs\QingLinkService.log.<日期>`。该目录对交互用户可读，
可用文本编辑器或 `Select-String` 直接查，不需要走管道，也就没有 64 KiB 帧上限的问题。
桌面端与服务的日志现在是两个独立文件，不再拼装"诊断包"。

进程内缓冲的 `id` 只在**当前进程内**单调递增（每次启动从 1 重新开始），跨重启不要用
`id` 比较新旧；真正需要跨进程对照时以日志行里的时间戳为准。

### 权限被拒的日志

```
QingLink cannot write logs to ...: 拒绝访问。 (os error 5); using stderr
```

日志落到 stderr，其余功能正常。常见于受限沙箱或数据目录 ACL 异常。debug 构建在终端里
运行时会看到这行；通过资源管理器双击启动时没有控制台，这行会丢失，此时用
`--self-check` 的 `log_dir_writable` 判断。

### `cargo run` 之后出现 `exit code: 1`

`exit code: 1` 只是 Cargo 对桌面端启动错误的汇总，不是具体原因。当前 debug 构建会在
返回 1 之前打印 `QingLink 启动失败：...`，请看它前面紧邻的那一行。若需要完整保留输出，
在 workspace 根目录执行：

```powershell
$env:QINGLINK_STARTUP_TRACE = '1'
$env:QINGLINK_LOG_LEVEL = 'debug'
cargo run --bin QingLink 2>&1 | Tee-Object .\qinglink-startup.log
```

正常启动不会退出，会常驻运行：托盘可交互、按 Xbox 键能唤起 nsh 面板、服务租约线程保持工作。
若仍立即退出，把 `qinglink-startup.log` 中最后一个 `[qinglink-startup]` 面包屑和
`QingLink 启动失败：` 行一并提供。

如果错误是 `Error code 14: Unable to open the database file`，通常表示当前终端的
Windows 完整性级别低于 `%LOCALAPPDATA%\QingLink` 文件，或数据库目录/文件不可写。
请从普通交互式 PowerShell 或 Windows Terminal 启动，不要从低完整性宿主启动；也不要把
桌面端设置为“以管理员身份运行”。可先验证：

```powershell
$env:QINGLINK_STARTUP_TRACE = '1'
.\target\debug\QingLink.exe --self-check
```

自检中的 `log_dir_writable` 必须为 `true`。如果只是开发环境的低完整性限制，可临时使用
workspace 下的可写目录验证程序本身：

```powershell
$env:QINGLINK_DATA_DIR = "$PWD\.qinglink-data"
cargo run --bin QingLink
```

### `cargo run` 之后"什么都没有"

按顺序排除三种完全不同的原因：

1. **终端没有任何输出** —— 检查是不是真的跑的是刚构建出的那个进程；被运行的实例锁住
   exe 时，输出是构建错误（见第 3 节），进程根本没起来。
2. **进程起来了但看不到日志** —— 只可能发生在没有父控制台时（双击启动、或从 GUI 直接
   拉起）。debug 构建是 console 子系统、从一开始就继承父进程的标准句柄，所以在终端里
   `cargo run` 的日志必然可见，`cmd /c QingLink.exe > file` 这类外层重定向也能正常收到；
   要同时看屏幕又落盘就用管道（`cargo run ... | Tee-Object`）。若仍不可见，把
   `--self-check` 的输出附上一起排查。
3. **日志有但托盘没有图标** —— 看第 4 节的 `tray_registration.visible` 判读，以及
   "托盘图标看不见"一节。NIM_ADD 被拒绝时应用只在日志里提示改用 Xbox 键面板，不会再打开浏览器。

若日志有了但**进程停在启动中间**（服务租约未创建、面板打不开），设
`QINGLINK_STARTUP_TRACE=1` 再跑一次，stderr 会逐阶段打印带耗时的面包屑：

```powershell
$env:QINGLINK_STARTUP_TRACE = '1'
target\debug\QingLink.exe
```

最后一个面包屑就是卡住的位置。正常值守则形如：

```text
[qinglink-startup] +  0.000s main entered
[qinglink-startup] +  0.034s preferences loaded
[qinglink-startup] +  0.048s logs initialised
[qinglink-startup] +  0.068s service transport started
[qinglink-startup] +  0.101s desktop state assembled
[qinglink-startup] +  0.112s entering the main loop
```

**启动路径上不允许出现无期限的阻塞操作。** 这条规矩来自一次真实的踩坑：日志历史曾经
放在独立的 `logs.db` 里，启动时打开 SQLite 连接池在数据目录被拒绝的环境下会**无限期
挂住**——进程活着、托盘没图标、日志为空，看起来像"什么都没启动"。现在日志只写文本文件。新增
任何启动期 IO（磁盘、管道、注册表、进程）时都要给它一个期限，或者挪出启动路径。

---

## 6. 校验

```powershell
cargo fmt --all --check
cargo check --workspace --all-targets

# nsh 面板与移动端静态检查
nsh check apps\desktop\nsh-panel
nsh build apps\desktop\nsh-panel -o apps\desktop\nsh-panel\dist
cd apps\mobile; flutter analyze
```

仓库**不需要新增测试代码，也不运行测试套件**（见 [`AGENTS.md`](../AGENTS.md) §4）；
既有测试文件保留，需要时自行运行。日常验证一律走上面的静态检查，`cargo test` 不在交付
门槛内，因此本文档不再固化通过/失败数字（它会随环境漂移）。

文件规模不在上表：本仓库**没有行数校验脚本**，自查命令只维护一份，见
[`AGENTS.md`](../AGENTS.md) §2.4——本文不复述，避免两处脚本各改一半。

`cargo clippy --workspace --all-targets` 当前是**干净**的（0 告警、0 错误）。工作区把
`unwrap_used` / `dbg_macro` / `todo` 设为 deny，把 `missing_docs`、
`missing_debug_implementations`、`missing_errors_doc`、`missing_panics_doc`、
`redundant_clone`、`needless_pass_by_value` 设为 warn；新增代码请保持零输出。

---

## 7. 改动的约定

改这个项目时请遵守以下几条，它们各自都对应一次真实的踩坑：

1. **不要 `unwrap()`。** 工作区 lint 把 `unwrap_used` 设为 `deny`。
2. **任何修改 `scanner_apps` 的路径都必须调用 `reload_visible_catalog`**，
   否则移动端会继续看到旧目录。
3. **携带敏感字段的事件类型要手写 `Debug`。** `PendingPairing` 刻意不实现 `Debug`，
   为的是 PIN 不可能被打进日志。
4. **不要在 main 线程之外做托盘操作**；保持唤醒的 `SetThreadExecutionState`
   只由服务常驻线程调用，桌面端不应再出现该 API。
5. **不要在主循环里做阻塞 IO**；管道调用最长 3 秒。
6. **nsh host handler 不直接碰只属于 main 线程的状态**；需要后台任务时先
   `call.into_reply()` 保存 `HostReply`，工作线程结束后 `resolve` / `reject`。
7. **新增日志 sink 时保持"失败即降级"**：日志坏了不能让应用起不来。
8. **改了协议或服务接口就同步改 `protocol/v2.md`、`protocol/requests.md` 与 schema**；
   改了 `host.call` 就同步改 `nsh.json` 并重建 `dist/`。文档是契约，不是事后说明。
9. **不要移除 `tray/icon.rs` 里的颜色处理**（见第 5 节）。
10. **不要给桌面端引入 HTTP 管理接口**；桌面端不监听 TCP。手机协议认证见
    `protocol/v2.md`，桌面端与服务的本地管道访问由服务 ACL 与桌面端 SHA256 登记约束。
11. **代码不得存在大文件、文档必须同步、不新增测试**——这三条是硬约束，完整判据分别见
    [`AGENTS.md`](../AGENTS.md) §2（含 §2.3 的棘轮清单与 §2.4 的自查命令）、§3.1（同步映射表）、
    §4。此处不重复，避免与权威表分叉。
12. **提交时带上 `crates/qinglink-version/build-number.txt`。** 它记录当前构建号与源码
    指纹；漏提交会让另一台机器从旧号继续，版本号出现回退（见 §2.4）。
