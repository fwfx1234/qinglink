# 工具模块与 PS5 工具产品需求文档（PRD）

> 状态：**已按 2027-01-02 修订实现（待真机验证）**。配套交互稿：`docs/design/ps5-tools-prototype.html`。
> 目标读者：产品评审人、开发 agent；代码映射见 `docs/design/DESIGN-SPEC.md` §5。

---

## 1. 背景与目标

手机端「工具」Tab 承载本地与局域网能力，全部不依赖 PC 配对，不放进「设置」：

1. **通用 GitHub 仓库管理**：在手机上管理多个仓库，逐库配置「监控」与「可下载」，
   默认只展示最新 Release，可切换历史版本；下载走后台队列（离开页面不中断），
   完成后自动同步一份到手机公共下载目录 `Download/QingLink/` 并支持另存到其他位置；
2. **PS5 主机扫描与唤醒**：局域网扫描发现 PS5 主机（UDP 9302 广播 → ARP 邻居单播 →
   同 /24 TCP 常用面板端口兜底），从结果中选择，不手输 IP / 名称 / MAC；MAC 由邻居表自动
   读取或唤醒时 ARP 解析；可用 Wake-on-LAN 魔术封包唤醒 PS5；
3. **Web 管理面板**：内置常用端口目录仅供探测，**不展示未在线的面板**，探测在线才显示；
   同时支持自定义入口；进入页面且已选中主机时自动探测；
4. **发送 payload**：独立功能，从「已下载」（含 GitHub 下载与手机导入）选文件，发到 `elfldr`；
5. **离线破解网页**：缓存 14.00 破解静态站，可展开查看具体缓存文件；本机 HTTP 服务展示
   局域网地址、端口可配置并确保服务正常启动，之后由手机提供给 PS5。

**信息架构分层**：一级「工具」Tab（可扩展工具网格）→ 二级「PS5 工具」→ 三级具体工具。
GitHub 仓库下载**不属于 PS5 功能**，与「版本更新监控」并列在工具 Tab 内。

**非目标**：不做固件升级/降级引导、不做存档与游戏列表同步、不做通用面板文件上传、
不做跨网络远程下发、不替代 PS5 上各管理面板自身功能、不提供手输 IP / MAC 的主机添加入口。

---

## 2. 机制调研结论（设计依据）

| 环节 | 机制 | 端口 / 端点 |
| --- | --- | --- |
| 主机发现 | PS5 原生 UDP 设备发现 `SRCH`（200 就绪 / 620 待机，含 `host-id`、`host-name`）；ARP 邻居单播与同 /24 TCP 常用面板端口兜底 | UDP `9302`（源端口 9303–9319）+ 本机邻居表 |
| 主机选择 | 从扫描结果选中并写回 IP / 显示名称 / MAC（MAC 可空） | 本地持久化 `ps5_tools_config_v1` |
| 主机唤醒 | Wake-on-LAN 魔术封包（UDP 广播，优先从与主机同 /24 的网卡发出）；MAC 为空时按 IP 做 ARP 解析 | UDP `9`（探测端口 `9` / `9302` / `80`） |
| 面板探测 | 内置端口目录仅用于探测，在线才展示；自定义端口一并探测 | 8084、5055、8080、8085、9090、7070、8888、9999 等 |
| 14.00 破解入口 | ElNino 纯静态站（14.00–14.42），根目录含 `elfldr.elf` | PS5 浏览器访问 `http://<手机局域网IP>:<本地端口>/` |
| 内存加载 payload | elfldr 是裸 TCP socket 服务，按前 4 字节 magic 识别 ELF / PS4 SELF / PS5 SELF，不解析 HTTP；直发原始字节并立即执行，仅本次运行不落盘 | `TCP <PS5_IP>:9021` 直发原始字节 |
| Payload Manager | 0.6.7 Web 面板，提供 `/api/v1/info` 探测；虽有 `/manage:upload?filename=...&mode=new`（原始二进制 + `X-PLDMGR-Request: 1`），但**仅属于该单一面板**，不是通用面板上传协议 | `GET http://<PS5_IP>:8084/` |

**由此产生的产品约束**：

- 主机来源只有局域网扫描（UDP 9302 广播 → ARP 邻居单播 → 同 /24 TCP 端口兜底），
  不提供手输 IP / 名称 / MAC 的入口；
- 所有面板端口（含内置与自定义）**只在探测在线后出现在界面上**；
- 仓库与版本更新监控共用 `releaseWatchProvider.watches` 单一数据源，每条记录有两个独立开关：
  「监控」（是否自动检查更新与计入未读）和「可下载」（是否出现在仓库下载列表）；
- 下载与发送分离：下载只负责把文件保存到手机（后台队列，可取消 / 重试），完成后同步一份到
  公共下载目录 `Download/QingLink/`；发送从同一份本地文件列表或手机文件选择；
- 破解网页整站镜像（含相对路径资源），本机 HTTP 服务根目录必须能返回 `elfldr.elf`；服务地址
  展示使用局域网 IP（排除 rmnet/tun 等虚拟网卡），端口可配置且启动前校验缓存与端口范围。

---

## 3. 信息架构

```
一级：底部导航（4 项）首页 / 库 / 工具 / 更多
└── 工具 Tab（S15，数据驱动的可扩展工具网格；标题不重复）
    ├── 版本更新监控（已有，AppRoutes.releaseWatch）
    │   └── 仓库配置（S19，AppRoutes.repoConfig：监控 / 可下载双开关）
    ├── 仓库与下载（原 Release 下载，通用能力，非 PS5 专属，AppRoutes.repoDownloads）
    │   ├── 仓库标签：展示「可下载」的仓库与进行中的后台下载队列
    │   │   └── Release 文件列表（S20，AppRoutes.repoReleaseFiles?repo=...）
    │   └── 已下载标签：手机本地文件列表（来自 Release 下载或手机导入，可删除）
    └── PS5 工具（二级 S16，AppRoutes.ps5Tools，唯一 PS5 入口）
        ├── PS5 主机卡（已选中主机的名称 / IP / MAC 摘要，点击打开扫描页）
        │   └── 扫描本地主机（三级 S23，AppRoutes.ps5Scan：发现结果列表与选择，无手输表单）
        ├── 「唤醒 PS5」主按钮（已选中主机即发魔术封包；MAC 留空时自动 ARP 解析，失败引导重新扫描）
        ├── Web 管理面板（三级 S17，AppRoutes.ps5Panels）
        │   └── 面板 WebView（AppRoutes.ps5PanelWeb：应用内打开与文件上传）
        ├── 发送 payload（三级 S21，AppRoutes.ps5Send）
        ├── 离线破解网页 · 14.00（三级 S22，AppRoutes.ps5Exploit）
        └── 端口配置入口（elfldr 端口与本机服务端口）

全局弹层：PS5 端口配置（elfldr 端口、本机服务端口；面板由内置目录 + 自定义入口管理）
```

**扩展约定**：工具 Tab 由单一 `ToolEntry` 列表驱动渲染网格，后续新增工具只需在该列表追加一项，
无需改动页面结构。页面不放提示、说明、操作指引与合规文案，只保留功能元素。

---

## 4. 用户旅程

### J0 · 扫描选择主机并唤醒 PS5

「工具」→「PS5 工具」→ 点击主机卡（或「扫描主机并唤醒」）→ 进入「扫描本地主机」
并自动开始扫描：先 UDP 9302 广播 `SRCH` 发现就绪 / 待机主机，无结果时读 ARP 邻居表
单播探测，仍无结果则扫同 /24 常用面板端口 → 结果列表展示名称、状态、IP、MAC 与在线
面板标签 → 点「选择」写回本地配置并返回，主按钮变为「唤醒 PS5」→ 点击后：已缓存 MAC
直接发送魔术封包；MAC 为空则按 IP 做 ARP 解析，成功回写 MAC 并发送，失败提示并重新
打开扫描页 → 发送后经 `Ps5WakeService` 发 Wake-on-LAN 魔术封包（UDP 9），提示
「已发送唤醒封包」。
选中主机后，Web 面板等页面无需再扫描即可直接探测。

### J1 · 打开 Web 管理面板

「工具」→「PS5 工具」→「Web 管理面板」→ 进入时（已选中主机）自动探测，列表只显示
**探测在线**的面板（内置端口命中时显示对应工具名，自定义入口命中时显示自定义名称）→
点击「打开」在应用内 WebView 打开（面板的文件选择框可直接选应用已下载 payload 上传，
加载失败时兜底「系统浏览器打开」），或「复制地址」。
「自定义入口」弹层可添加/删除 `名称 + 端口 + 路径`，添加后同样参与探测，在线才展示。

### J2 · 仓库管理与下载到手机（非 PS5）

「工具」→「仓库与下载」→「仓库」标签看到所有开启「可下载」的仓库与进行中的后台下载
→ 点击「仓库配置」添加/删除仓库，逐库切换「监控」「可下载」两个开关
→ 返回点击某仓库 →「Release 文件列表」默认只展示**最新 Release** 的全部文件
（不限扩展名，长文件名完整换行）→ 点击「下载」进入后台下载队列，离开页面不中断，
进行中可「取消」，失败可「重试」→ 完成后核对 SHA-256 落入手机私有目录，并自动同步一份到
手机公共 `Download/QingLink/` →「已下载」标签可查看、删除手机中的文件，或点「保存到手机 /
另存到手机」导出到系统存储。需要旧文件时用标题栏「历史版本」切换旧 Release。

### J3 · 发送 payload

「工具」→「PS5 工具」→「发送 payload」→ 单一文件列表列出所有已下载/导入文件，
点「＋ 手机文件」调起系统选择器导入其他来源文件并自动选中 →
底部固定主操作「发到 elfldr」（9021，二次确认）。未选择主机或未选文件时置灰。

### J4 · 缓存破解网页并离线破解

「工具」→「PS5 工具」→「离线破解网页（14.00）」→
缓存卡片上「缓存破解网页 / 更新缓存」通过 Git Trees API 整站镜像 ElNino
（staging 原子替换）→ 点击「查看文件（N）」展开具体缓存文件与大小 →
启动本机 HTTP 服务后展示 `http://<手机局域网IP>:<端口>/` 与「复制地址」；
页面内可配置本机服务端口，运行中改端口会自动重启服务；Android 前台服务保活。
页面**不设顶栏「更新缓存」重复入口**。

---

## 5. 功能规格

### F0 · 主机扫描、唤醒与端口配置

- **局域网扫描（S23，`services/ps5_scan_service.dart`）**：不设手输 IP 表单。依次执行
  ① UDP `9302` 广播 `SRCH * HTTP/1.1\ndevice-discovery-protocol-version:00030010\n\n\0`
  （向 `255.255.255.255` 与本机各网卡 /24 定向广播，源端口优先 9303–9319，等待 3 秒），
  解析 `HTTP/1.1 200` 就绪 / `620` 待机及 `host-id` / `host-name`，并校验 `host-type` 为 PS5；
  ② 广播无结果时读取本机 ARP 邻居表，对表内 IP 单播 `SRCH` 确认 PS5 并直接获得 MAC
  （可绕过路由器 AP 隔离）；③ 仍无结果时用 `Ps5PortProbe.probeSubnet` 扫同 /24 常用面板
  端口（邻居表地址优先），命中即视为在线主机。对发现的主机并发探测面板端口并带上 MAC。
- **扫描页与选择**：进入页面自动扫描一次，状态条展示当前阶段；结果列表展示名称（host-name
  或 `PS5 · hostId 后四位`）、就绪/待机标签、IP、MAC 与在线面板标签，提供「重新扫描」；
  选中后 `Ps5ToolsConfigNotifier.selectHost` 写入 `selectedHostIp` / `selectedHostName` /
  `selectedHostMac`（更换主机时清空旧 MAC），仅持久化在 `ps5_tools_config_v1`。
- **Wake-on-LAN 唤醒**：`Ps5WakeService.wake` 使用 `WakeOnLan.wake` 发送魔术封包（UDP 9），
  源地址取 `Ps5PortProbe.primaryLanIp(preferredHostIp: 主机 IP)`（优先 wlan/eth、
  排除 rmnet/tun 等虚拟网卡、与主机同 /24 加分），并同时向同 /24 广播地址发送；返回值
  `Ps5WakeOutcome` 标出实际使用的 MAC 与是否为自动解析。
- **ARP 自动解析 MAC**：扫描或唤醒时 MAC 为空或格式无效，`services/ps5_arp_resolver.dart`
  先向主机 IP 的 UDP `9` / `9302` / `80` 端口发探测包促使内核发起 ARP，再以 300ms 间隔
  轮询最多 6 次读取邻居表：`/proc/net/arp`（只认 flags `0x2` 条目）→ `ip neigh show` →
  `arp -n`，取到的 MAC 统一为大写冒号格式并过滤全 0 / 广播地址。解析成功即回写
  `Ps5ToolsConfig.selectedHostMac`；全部失败 `wake` 抛 `Ps5MacUnresolvedException`，
  界面提示并重新打开扫描页（不提供手输 MAC）。
- **未选择主机 / 未缓存 MAC**：主机卡显示「未选择主机 · 点击扫描」或主机 IP · MAC 摘要；
  主按钮在未选中主机时为「扫描主机并唤醒」，点击打开扫描页；已选中时为「唤醒 PS5」，
  MAC 留空走自动解析。
- **端口配置弹层**：elfldr 端口（默认 9021）、手机本机服务端口（默认 8080，合法范围
  1–65535）；服务运行中修改端口会先停旧服务再按新端口重启，失败回滚并提示。
  GitHub 加速通道继承「版本更新监控」设置。

### F1 · Web 管理面板（S17）

- **自动探测**：已选中主机时进入页面自动探测一次，也可手动重新探测。
- **已发现面板**：只渲染当前主机在线端口命中的条目，名称优先取自定义入口，其次取内置目录，
  兜底显示 `面板 · <端口>`；每项提供「打开」「复制地址」。
- **内置端口目录（隐藏）**：仅供探测与在线后命名，不展示未命中条目。默认目录：
  `8084 Payload Manager`、`5055 HEN / Toolbox`、`8080 Pizza-HEN / websrv`、
  `8085 EvoX`、`9090 etaHEN DPI`、`7070 Prospero Manager`、`8888 Web 文件管理器 / Zhttp`、
  `9999 CheatRunner`。端口可随社区工具演进在 `Ps5PortCatalog` 中维护。
- **自定义入口**：以 `名称 + 端口 + 路径` 追加/删除，参与探测，仅在线时出现在已发现面板中。
- **应用内打开与文件上传**：「打开」进入 `AppRoutes.ps5PanelWeb?url=...&title=...`
  应用内 WebView（Android 开启文件访问与内容访问，加载失败提供「重试 / 系统浏览器打开」）。
  Android 端接管 `setOnShowFileSelector`：弹层提供「已下载文件」（应用私有目录中的 Release
  下载与手机导入文件，直接以 `file://` URI 回传 WebView）与「手机文件」（系统文件选择器，
  默认复制到应用缓存后回传）；多选按 `FileSelectorMode` 决定，取消返回空列表释放回调。
  应用侧仍不自行实现任何特定面板的上传 API，上传完全由面板自身页面完成。
- **未选择主机**：页面显示「未选择主机」空态并引导回 PS5 工具扫描选择主机。

### F2 · 仓库配置（S19）

- 与「版本更新监控」「仓库与下载」共用 `releaseWatchProvider.watches`，以 `owner/repo` 唯一标识；
- 每条仓库两个独立开关：
  - **监控**：开启后参与自动检查（默认 6 小时、前台轮询）与工具 Tab 未读徽标；关闭后停止检查与计数；
  - **可下载**：开启后出现在「仓库与下载」的仓库列表；关闭后仅保留在仓库配置中；
- 支持添加（GitHub 链接或 `owner/repo`）与删除（同时从监控与下载列表移除）；
- 「监控与通道设置」配置检查间隔与 GitHub 加速通道（内置节点 `gh-proxy.org` /
  `gh-proxy.com` / `v6.gh-proxy.org` / `ghfile.geekertao.top` + 直连回退）；
  「版本更新监控」页只显示监控中的仓库。

### F3 · 仓库与下载（S18 / S20）

- **仓库列表**：展示 `downloadable == true` 的仓库，显示 `owner/repo`、监控标记与最新 tag；
  有后台下载任务时在标签下方出现任务行（进度、取消 / 重试 / 忽略）；底部提供「仓库配置」入口。
- **已下载列表**：展示应用私有目录中的全部 `DownloadedFile`（Release 下载 + 手机导入），
  显示文件名（最多两行）、大小、来源 tag、SHA-256 前缀、是否已同步到手机公共存储；
  提供「保存到手机 / 另存到手机」与「删除」操作。
- **Release 文件列表**：默认只显示**最新 Release**（按发布时间取第一个非空 assets 的版本），
  标题栏提供「历史版本」选择旧 Release 切换；文件名完整换行不截断；全部扩展名参与
  （同名按版本内去重）；点击下载进入后台下载队列 `downloadTasksProvider`，流式写
  `.part` 临时文件、进度节流刷新、  支持取消与失败重试，离开页面不中断；完成后核对
  `digest`（SHA-256）并落定到手机私有目录 `downloads/`，随后通过
  `PublicStorageService` 同步一份到手机公共 `Download/QingLink/`（Android 10+ 走
  `MediaStore.Downloads` 无需权限；Android 9 及以下申请 `WRITE_EXTERNAL_STORAGE`）。
- **加速与错误**：复用 `ReleaseWatchSettings`；每条线路按内置加速节点 → 直连依次回退，
  失败原因按通道汇总；下载中断、取消或 SHA-256 不符时删除半成品，不进入本地文件列表。

### F4 · 发送 payload（S21）

- **单列表来源**：显示所有已下载与已导入文件，支持单选与删除；顶部「＋ 手机文件」调起系统
  文件选择器（可多选、不限类型），复制到私有目录、算 SHA-256 后加入列表并自动选中；
- **贴底主操作**：底部固定显示当前文件名与「发到 elfldr」按钮（9021 TCP 裸字节内存执行，
  发送前校验 ELF/SELF magic 并二次确认）；
- **不做通用面板上传**：8084 Payload Manager 的 `manage:upload` 仅适用于该特定面板，
  5055 HEN / Toolbox 及其他面板无统一上传协议，故不提供「上传到管理面板」动作。

### F5 · 离线破解网页 14.00（S22）

- **缓存**：`BreadJS/elnino` Git Trees 镜像静态运行所需文件，跳过 `docs/`、图片与
  `boot.original.js`；先写 `.staging` 再原子替换，失败保留旧缓存；同步完成后把文件清单
  （相对路径 + 字节数）写入 `ElNinoCacheInfo.files`，旧元信息缺清单时实时扫描目录补齐。
- **唯一缓存入口**：缓存卡片主按钮在未缓存时为「缓存破解网页」，已缓存时为「更新缓存」，
  另有「清除缓存」；卡片可展开「查看文件（N）/ 收起文件（N）」列出每个缓存文件与大小；
  顶栏不放「更新缓存」重复按钮。
- **本机服务**：绑定 `0.0.0.0:<端口>`，启动前校验端口范围与 `ps5_elnino_1400/index.html`
  存在，缺失时拒绝启动并提示先缓存；运行时若端口或根目录变化会先停止旧服务再按新配置启动，
  失败回滚；服务卡片显示「端口 X · 局域网地址 `http://<局域网IP>:<端口>/`」与「复制地址」，
  可配置端口、启停服务并直发匹配的 `elfldr.elf`；Android 未开启前台保活时给出提示。
- **生命周期**：Android 前台服务 + WakeLock 保活，用户显式停止或应用退出时结束；iOS 不支持后台常驻。

---

## 6. 异常、边界与合规

| 场景 | 预期表现 |
| --- | --- |
| 未选择主机 | 主机卡显示「未选择主机 · 点击扫描」，唤醒主按钮为「扫描主机并唤醒」，发送类按钮置灰，面板页显示空态 |
| 扫描无结果 / 扫描失败 | 状态条与空态显示结果或失败，底部「重新扫描」可重试；不提供手输 IP 兜底 |
| 未缓存 MAC | 点击唤醒按 IP 自动 ARP 解析，成功则回写 MAC 并发送封包 |
| ARP 解析不到 MAC（跨网段 / 设备离线 / 系统限制） | 提示「未能自动解析主机 MAC，请重新扫描主机或确认手机与 PS5 在同一局域网」并打开扫描页，不提供手填 MAC |
| 主机处于待机 | 扫描结果标记「待机」；已缓存 MAC 可先 Wake-on-LAN 唤醒；面板/发送类操作按超时处理 |
| 手机不在 Wi-Fi / 无局域网地址 | 本机服务启动失败并提示，不显示不可达地址；界面明确提示原因 |
| 未缓存离线网页或缺少 index.html | 本机服务拒绝启动并提示先缓存 |
| 端口配置非法 | 端口弹层校验 1–65535，非法值不保存 |
| 内置/自定义端口未命中 | 该面板不出现在「已发现面板」列表中 |
| 面板 WebView 加载失败 | 展示「面板加载失败」与原始地址，提供「重试」和「系统浏览器打开」兜底 |
| WebView 文件选择被取消 | 回传空列表释放 `ValueCallback`，文件选择框可再次点击，不卡死 |
| payload 不是 ELF/SELF 或 elfldr 未监听 | 发送前校验 magic 并提示「不是 elfldr 支持的 ELF/SELF 文件」；连接失败/超时展示底层错误，不报「已发送」 |
| GitHub 限流 / 加速失败 | 依次尝试内置加速节点与直连，保留已有文件与缓存 |
| 下载取消 / 中断 / 校验不符 | 删除 `.part` 半成品，任务标记失败可重试，不进入本地文件列表 |
| 选中的手机文件被系统清理 | 导入时复制到私有目录，不受原路径失效影响 |
| 公共存储写入失败 / Android 9 拒绝存储权限 | 私有目录副本仍可正常发送与上传；手动点「保存到手机」时回退系统「另存为」选择位置，不阻断下载 |
| 缓存更新失败 | 不破坏已有缓存，保留旧版本可继续启动服务 |

**合规边界**：破解与 payload 操作仅用于用户自己合法拥有的设备。

---

## 7. 视觉与交互规范

沿用 `docs/design/DESIGN-SPEC.md`：390×844、状态栏 62、顶栏 56、左右边距 18、
底部 TabBar 95、最小点按区 44、主按钮高 52、圆角 10/14/18/22，暗/亮双主题同结构。
高频主操作贴底，顶栏只放返回与标题，不放主操作。页面不放提示说明文案。

| 屏 | 层级 | 名称 | 对应页面 |
| --- | --- | --- | --- |
| S15 | 一级 | 工具面板（可扩展网格） | `screens/tools_tab.dart` |
| S16 | 二级 | PS5 工具（主机摘要 / 唤醒 / 管理入口） | `screens/tools/ps5_tools_screen.dart` |
| S17 | 三级 | Web 管理面板 | `screens/tools/ps5_panels_screen.dart`、`ps5_panel_web_screen.dart`、`ps5_panel_file_selector.dart` |
| S18 | 三级 | 仓库与下载（仓库 / 已下载 / 后台下载队列） | `screens/downloads/repo_downloads_screen.dart`、`download_tiles.dart` |
| S19 | 三级 | 仓库配置（监控 / 可下载） | `screens/downloads/repo_config_screen.dart` |
| S20 | 三级 | Release 文件列表（最新 / 历史切换） | `screens/downloads/repo_release_files_screen.dart`、`download_tiles.dart` |
| S21 | 三级 | 发送 payload | `screens/tools/ps5_send_screen.dart`、`ps5_send_tiles.dart` |
| S22 | 三级 | 离线破解网页 14.00 | `screens/tools/ps5_exploit_screen.dart`、`ps5_exploit_cards.dart` |
| S23 | 三级 | 扫描本地主机（发现 / 选择） | `screens/tools/ps5_scan_screen.dart` |

配套实现：`models/{ps5_tools,release_watch,github_downloads}.dart`、
`providers/{ps5_tools,download_manager,release_watch,downloaded_files}_provider.dart`、
`services/{ps5_scan_service,ps5_arp_resolver,ps5_wake_service,ps5_port_probe,ps5_port_catalog,ps5_payload_service,github_download_service,public_storage_service,elnino_cache_service,local_static_server,ps5_foreground_service}.dart`，
依赖 `webview_flutter` / `webview_flutter_android` 承载面板页，
以及 Android 前台保活 `Ps5ForegroundService.kt`（通道 `com.qinglink.mobile/ps5_service`）。

---

## 8. 验收标准

遵循 `AGENTS.md`：新增源码单文件 ≤ 500 行（Dart 建议 ≤ 400）、函数 ≤ 120 行；
不新增测试代码与脚本；文档与代码同批更新。

- [ ] 工具 Tab 数据驱动网格且标题不重复，卡片高度无多余空白；「版本更新监控」与「仓库与下载」为并列通用能力；
- [ ] 仓库配置可逐库设置「监控」「可下载」两个开关；监控页只看监控中，仓库下载页只看可下载；
- [ ] Release 文件列表默认只显示最新版本、可切换历史版本，长文件名完整展示；
- [ ] 下载进入后台队列，离开页面不中断，可取消 / 重试，完成后核对 SHA-256，自动同步一份到手机公共 `Download/QingLink/` 并可手动保存到手机 / 另存 / 删除；
- [ ] 下载与检查走内置加速节点（四节点 + 直连回退），可配置自定义镜像与直连；
- [ ] PS5 主机仅由局域网扫描发现并选中（UDP 9302 广播 → ARP 邻居单播 → 同 /24 端口兜底），无手输 IP / MAC 入口；支持 Wake-on-LAN 唤醒；
- [ ] 发送 payload 单列表 + 手机文件导入 + 贴底主操作，以裸 TCP 直发 9021 并校验 ELF/SELF magic；无应用侧通用面板上传 API；
- [ ] 内置常用工具端口仅用于探测，探测到才展示；自定义入口同样参与探测并仅在线展示；
- [ ] 面板「打开」进入应用内 WebView，文件选择框可选「已下载文件」或「手机文件」上传，加载失败可重试或切系统浏览器；
- [ ] 离线破解页可展开查看具体缓存文件，显示局域网地址，服务端口可配置且启动失败有明确提示；
- [ ] 破解页仅缓存卡片含「缓存破解网页 / 更新缓存」，无顶栏重复入口；Android 前台保活；页面无提示说明文案；
- [ ] `flutter analyze` 与行数自查通过，交互稿、DESIGN-SPEC 与 PRD 同步；
- [ ] 局域网链路仍标注「待真机验证」。
