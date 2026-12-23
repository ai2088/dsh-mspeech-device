# 马道智能设备（DSH 插件）

在 DSH 对话里直接查看和设置已连接的 MSpeech / SHOWCOME 鼠标、键盘与 USB 接收器，无需启动讯飞语音助手客户端。

插件把 MSpeechDriver-rs 的 `mspeech_device` 设备动态库封装为 Host 工具和 DSH 桌面设置界面，并内置 macOS（arm64 / x64）与 Windows x64 的 Node-API 桥和设备依赖。打开设备页面时按需加载动态库、扫描并自动连接；切出设备页面后释放句柄并调用平台卸载 API，不长期占用设备。

- 包名：`@local/dsh-mspeech-device`
- Host 工具：`mspeech_device`
- 支持的 DSH：`^0.3.0-rc.3`（已在 `0.3.0-rc.3`、`0.3.0-rc.4` 验证）
- 支持平台：macOS arm64 / x64、Windows x64（Linux 不支持）

## 安装

### 从 GitHub 安装

在 DSH 中打开 **插件 → 添加插件**，填入仓库地址：

```text
https://github.com/ai2088/dsh-mspeech-device
```

也可使用 DSH CLI（建议固定 commit）：

```sh
dsh plugin --profile <profile> add github:ai2088/dsh-mspeech-device#<commit-sha>
```

> 仓库为私有时，安装者需要拥有 GitHub 访问权限。公开后上述方式可直接使用。

### 从压缩包安装

在仓库目录执行 `npm pack` 生成一个自包含的 `.tgz`，把它发给对方后在 **添加插件** 中填入绝对路径；或使用：

```sh
dsh plugin --profile <profile> add /absolute/path/to/local-dsh-mspeech-device-0.3.2.tgz
```

压缩包已包含原生桥与设备动态库，**无需**安装 Node、Rust，也无需运行构建脚本。

## 快速开始

安装并启用插件后新开一个对话，可以直接对助手说：

- “列出 MSpeech 设备”
- “把 MSpeech 鼠标的 DPI 设为 1600”
- “查看 MSpeech 设备状态”

也可以让助手调用 `mspeech_device`：

```json
{"action": "list"}
{"action": "get", "device": "1044"}
{"action": "set_dpi", "value": 1600}
{"action": "set_light", "ledType": 3, "colors": [[0, 255, 255], [255, 0, 0]], "brightness": 2}
```

默认频道是 `mspeech`，已用 **AM50 Pro（型号 1044，BLE）** 验证。若使用 SHOWCOME/PK200 等设备，需要按下文把 `channel` 改为 `showcome`。

## 桌面界面

插件显示名称为 **马道智能设备**。启用插件后，不需要先和助手对话；打开设备页面时才会临时打开设备管理器：

- 左侧边栏的 **马道智能设备** 图标（独立面板）；或
- **设置 → 马道智能设备**。

### 设备详情与即时设置

- 设备详情区展示官方设备图片、真实名称，以及同级排列的 4 项事实：**连接方式、电量、MAC / 序列号、固件版本**。真实名称来自 Assistant5 的 permission 配置，格式为 `型号名(MAC 末两段)`，例如 `AM50 Pro(e9:ff)`；多设备时用同一格式的按钮切换。UI 会过滤 USB 接收器条目本身，只列可设置的设备。型号、当前 DPI 和当前回报率不在设备详情区重复展示，它们分别在 DPI / 回报率设置卡中呈现。
- 电量百分比按 MD-FastAPI `get_device_battery_level` 的规则计算：AM60（1042）使用 22 点实测放电 LUT 线性插值；干电池、键盘、特殊鼠标和标准设备使用各自的分段曲线；5000 mV 的充电中虚拟值返回 120。界面只显示四舍五入后的整数百分比（例如 `98%`，120 按 100% 显示），不显示电压、小数或电量条。`mspeech_device` 的 `list` / `get` summary 也返回 `batteryPercent`（`batteryMillivolts` 保留）。
- **DPI**：按 permission 的 `device_dpi` 区分两种设备。`multi_level:true`（AM50 Pro、AM60、AM50 Ultra 等 5 个型号）标为“可自定义”，可点击预设或输入自定义整数；`multi_level:false`（AM30、M610、M211 等）标为“固定档位”，只显示配置档位，点击显示 DPI 标签但写入 `api_value` 索引（例如 AM30 的 `2000` 档写入 `3`）。没有 `device_dpi` 的键盘/领麦不显示 DPI 控件。
- **回报率**：按 permission 的 `device_polling_rate` 和当前连接方式（USB / BLE / 有线）显示该型号支持的档位，点击立即写入；没有配置时不显示该卡。
- **灯光**：当前按 permission 中模板 2 的 RGB 灯光配置开放：灯效（关闭 + 配置的 effect 选项）、颜色（配置的 `colors` 选项，呼吸模式有第二色）、有 `brightness` 配置的型号显示亮度档位。T8 的 RGB 背光、M520 的 0..5 索引颜色等仍由 `mspeech_device` 工具处理；没有可视化能力的型号不会显示错误的灯光控件。
- **立即生效**：没有“应用 / 应用灯光”按钮。点击 DPI 档位、回报率、灯效、颜色或亮度会立即调用同一个 Host `DeviceService` 写入；自定义 DPI 输入按 Enter 生效（移出输入框且焦点不在当前卡片时也会生效）。写入中控件会临时禁用；失败时撤销该控件的乐观选择并显示错误。
- 顶部有状态徽标和刷新按钮；页尾显示频道、SDK 版本和读数缓存提示。页面使用自身滚动容器，窗口高度不足时可以滚动查看全部设置；不显示最近写入模块。

页面数据来自随插件提交的 `lib/device-catalog.json` 和 `assets/devices/`：这是从 Assistant5 `docs/permission` 的 69 个权限包提取的简化目录，移除了 `functions`、`device_keys`、`supported_features` 等大部分字段，只保留名称、分类/模板、图片、DPI、回报率与模板 2 灯光选项。每个型号保留配置 `device_images` 顺序中第一个可用的官方 PNG（67 个有本地图片；`3018`、`ai_std` 没有本地图片，显示占位图）。图片由 Host `image(model)` Remote 按需以 data URL 返回，不打包进 JS bundle。重新生成目录：`node scripts/build-device-catalog.mjs /path/to/Assistant5/docs/permission`。

界面不直接加载动态库，也不另外连接设备：它的每次状态读取和设置写入都经 Host 上同一个 `DeviceService` 和设备管理器完成。页面可见时客户端 `enter(leaseId)` 获取 Host 租约，`state()` 每 2 秒续租；页面切出/隐藏/卸载时 `leave(leaseId)`，最后一个租约释放后 Host 才 `dispose()` 停扫描、销毁管理器并调用平台卸载 API。页面意外消失时 15 秒 TTL 兜底清理。`status.ui.activeLeases` 可查看当前租约数；页面未打开时 `status.ui.stateRequests` 不会增长。

当前界面聚焦常用设置；休眠时间、滚轮、翻页、激光、触控板、T8 背光和 LED 亮度等仍通过 `mspeech_device` 工具操作。界面实现参考了 [SonicloudTech/dsh-sonicloud-device](https://github.com/SonicloudTech/dsh-sonicloud-device) 的 Client bundle + settings/sidebar slots + Host Typert Remote 模式；适配 DSH `0.3.0-rc.3` 时改为自绘控件、主题 token 和 `enter/state/invoke/leave/image` Remote 方法。细节见 [docs/ANALYSIS.md](docs/ANALYSIS.md)。

## 配置

配置位于 bundle 的 `cordis.patch.yml` 中 `mspeech-device` 这一行。插件没有独立配置表单（设备设置见上面的桌面界面）；修改配置后请禁用再启用插件（或重启 DSH）以加载新配置。

如果想保留自己的配置、避免更新插件后被覆盖，可在当前 profile 的 `cordis.patch.yml` 顶层覆盖同一 `id`：

```yaml
- id: mspeech-device
  name: '@local/dsh-mspeech-device'
  config:
    channel: showcome
```

### 频道

内置二进制是 showcome 渠道构建，但内嵌了全部渠道配置；实际使用的频道由运行期 `MSPEECH_CHANNEL` 决定。

| `channel` | 说明 |
|---|---|
| `mspeech`（默认） | AM50 Pro 等设备；USB `0x2480:0x6698`，BLE 名称白名单为空。 |
| `showcome` | SHOWCOME / PK200 等设备；USB `0x2480:0x6798` / `0x679c`，BLE 白名单 `A200|PK200|H200|H300`。 |
| `longwan` | 二进制内含其配置，但尚未实机验证。 |

同一台 BLE 设备不要让两个宿主（例如 DSH 与语音助手客户端）同时占用控制链路。

### 其他字段

| 字段 | 默认 | 说明 |
|---|---|---|
| `enableUsb` | `true` | 启用 USB 链路扫描。 |
| `enableBle` | `true` | 启用 BLE 扫描/自动连接。 |
| `pairedOnly` | `false` | Windows 上仅处理系统已配对 BLE 设备；macOS 无效果。 |
| `autoConnect` | `true` | 发现后自动连接；关闭后不会自动重连。普通使用建议保持开启。 |
| `usbScanIntervalMs` | `0` | USB 扫描间隔；0 使用 SDK 默认，最大 30000。 |
| `deviceNames` | `""` | 追加 BLE 广播名白名单，多个用 `\|` 分隔；空串只用渠道默认。 |
| `waitTimeoutMs` | `3000` | 等待就绪设备与初始快照的默认毫秒数（0..15000）；工具可用 `waitMs` 覆盖。 |
| `sdkRoot` | `""` | 可选 SDK 根目录（含 `macos_arm64/`、`macos_x64/` 或 `windows_x64/`）；相对路径按插件目录解析。 |

## 工具参考

`mspeech_device` 的参数 `device` 可省略（仅一台就绪设备时）、传 MAC 地址或唯一型号。MAC 匹配会忽略分隔符和大小写。除 `status` 外，每次工具调用都会临时打开设备管理器并在结束后释放，因此 `list` / `get` 返回的会话 key 只对本次调用有效；后续调用请用 MAC 或唯一型号选择设备（如果设备页面正打开，会话 key 在页面租约期间通常仍可用，但不要依赖）。

| `action` | 主要参数 | 用途 |
|---|---|---|
| `status` | — | 插件、动态库、句柄、事件和最近关闭/写入状态及卸载证据。**不获取句柄**；从未打开时 `lifecycle=inactive`，释放后为 `closed`；`ui.activeLeases` 显示当前租约数。 |
| `list` | `waitMs?` | 列出就绪设备；等待初始快照里出现 DPI、电池或主题等字段。 |
| `get` | `device?`, `waitMs?` | 读取完整设备快照。 |
| `refresh` | `device?`, `waitMs?` | 异步请求刷新设备信息。 |
| `request_work_mode` | `device?`, `waitMs?` | 查询工作模式（演示笔/鼠标）。 |
| `connect` / `disconnect` | `device?`, `waitMs?` | 对 SDK 仍跟踪的会话 key 主动连接/断开（不删除配对信息）。 |
| `set_dpi` / `set_polling_rate` / `set_sleep_time` / `set_wheel_mode` / `set_flip_page` / `set_laser_mode` / `set_touchpad_sensitivity` | `device?`, `value`, `waitMs?` | 对应的 u32 设备设置。 |
| `set_light` | `device?`, `ledType`, `colors?`, `brightness?`, `durationMs?` | LED RGB 灯效。`ledType`：0 关、1 单色、2 语音灯/M520 单色、3 呼吸、4 触发、5 离线录音。呼吸默认 3000 ms，其余默认 0 ms。 |
| `set_backlight` | `device?`, `index`, `value`, `waitMs?` | RGB 背光参数。`index`：0 灯效、1 亮度、2 速度；`value` 为 0..255 原始值（亮度常用 0/85/170/255）。 |
| `set_led_intensity` | `device?`, `index?`, `value`, `waitMs?` | LED 亮度；`index` 默认 1，`value` 0..255。 |

`set_light` 的 `colors` 格式为 `[[r,g,b], ...]`；单色默认青色，呼吸默认青/红。`brightness` 支持 0/1/2，分别按 Assistant5 的规则缩放为 1/3、2/3、不缩放。`ledType=3` 最多接受 2 组颜色。

`list` / `get` 的设备 summary 包含 `batteryPercent`（按上述 MD-FastAPI 规则计算，充电中为 120）和 `batteryMillivolts`。`lowBattery` 现在按百分比 ≤20 判断。

### 行为说明

- **写入后快照可能滞后**：AM50 BLE 上写入 DPI 后，同连接内 `get` 可能仍读到旧缓存；断开并重连后 SDK 会读到新值。写入结果里的 `note` 与 `status.recentWrites` 用于提示/追踪。不要仅凭同连接内的旧快照判定写入失败。
- **`connect` 不是重新扫描入口**：BLE `disconnect` 后旧 key 调用 `connect` 会得到 SDK `-22`。需要重新发现设备时，切出设备页面再重新进入即可释放句柄并重新扫描；也可以禁用再启用插件或重启 DSH。`autoConnect=false` 时尤其不要依赖旧 key 兜底。
- **不提供的操作**：OTA、录音、配对/移除、FTP、Agent/任务屏和自定义按键写入。设备控制路径不发起网络请求。
- **动态库来源**：设备库/头文件来自 MSpeechDriver-rs；macOS 产物对应提交 `4b69a03`，Windows 产物对应 Assistant5 提交 `b8f1a194`。详见 [docs/ANALYSIS.md](docs/ANALYSIS.md)。

## 生命周期与卸载

1. **插件激活时不打开设备管理器**。`index.js` 只创建 `DeviceService` 与 UI Remote；没有租约时 `lifecycle=inactive`，不加载动态库、不占句柄。
2. **设备页面可见时持有租约**：Client 根据 `IntersectionObserver` + `visibilitychange` 判断页面是否真正显示，调用 `activate()` 后发送 `enter(leaseId)`；Host 给该 lease 加 owner，并调用 `DeviceService.acquire(owner)`。第一个 owner 才会读取 `addon/manifest.json`、加载 `mspeech_device-*.node` 桥与设备动态库，设置 `MSPEECH_SDK_DIR`/`MSPEECH_CHANNEL`，调用 `mspeech_dm_create`、`mspeech_dm_start`。页面每 2 秒的 `state()` 会续租。
3. **切出页面释放**：页面卸载/隐藏时 Client 调用 `leave(leaseId)`；最后一个 owner 释放后 `DeviceService.release()` 立即 `dispose()`：`mspeech_dm_stop` → `mspeech_dm_destroy` → `dlclose` / `FreeLibrary`，恢复环境变量。关闭是幂等的。页面异常消失时，UI 租约 15 秒 TTL 每 3 秒清理兜底。
4. **工具按调用持有**：`mspeech_device` 除 `status` 外的每次 `execute` 会 `acquire('tool:<uuid>')` 并在 `finally` 里 `release`；与页面共享同一个 `DeviceService`，owner 引用计数保证页面打开时工具调用不会提前关闭管理器，反之亦然。`status` 不获取句柄。
5. 插件禁用、重载或 DSH 退出时：清理全部租约并 `shutdown()`，强制关闭管理器（即使有 UI 未来得及发 `leave`）。重新打开页面时会再次加载并扫描。
6. 可调用 `mspeech_device(action="status")` 查看 `lifecycle`、`ui.activeLeases`、`library.lastClose`、`handleHeld`、`library.loaded/mapped` 等状态。

**已知现象（macOS）**：关闭后 `stopCode=0`、`destroyCode=0`、`handleReleased=true`、`unloaded=true`，`library.loaded=false`；但进程内仍可能查到镜像映射（`stillLoaded=true`、`fullyUnloaded=false`）。该观察不能证明引用计数已归零或排除其它引用，原因尚未定位。多次打开/关闭目前正常。

## 验证边界

已在本机 macOS arm64、DSH `0.3.0-rc.3` 与 `0.3.0-rc.4` 验证：

- 早期版本在 AM50 Pro（1044，BLE，`mspeech` 频道）上验证了 `list` / `get`、DPI 写入 1600 后重连读回、恢复 2100、`stop/destroy` 返回 0 与句柄释放。
- **0.3.0 按需打开**：插件禁用再启用后、设备页面未打开时，`status` 为 `lifecycle=inactive`、`addonPath=null`、`error=null`、`ui.activeLeases=0`、`stateRequests=0`；调用 `mspeech_device list` 后立即变回 `closed`、`loaded=false`、`handleHeld=false`、`lastClose.ok=true`、`activeLeases=0`，证明工具只临时持有句柄。
- **0.3.0 页面租约**：真实 DSH 窗口的 Orca 截图/AX 树确认标题“马道智能设备”、`已连接 3 台`、`AM60(ed:95)` / `AM30(9c:41)` / `T8 星火版(be:54)`、AM60 官方产品图、设备详情字段、可自定义 DPI、回报率与灯光卡片。页面显示期间 `status` 为 `lifecycle=active`、`activeLeases=1`、`stateRequests` 持续增长；切到会话后立即变为 `closed`、`handleHeld=false`、`loaded=false`、`activeLeases=0`、`stateRequests` 停止增长；再打开页面又变为 `active` 并重新扫描。
- **0.3.1 阶段设备详情**：真实 DSH 窗口曾确认 AM30(9c:41) 的详情不再显示型号、当前 DPI/当前回报率；最近写入模块与右上角“选择即可生效”提示已移除，电量值来自 MD-FastAPI 规则。
- **0.3.2 设备详情布局**：详情改为同级 4 项事实（连接方式、电量、MAC / 序列号、固件版本），电量只显示整数百分比，无电压、小数和电量条。jsdom 测试断言标签顺序、整数值、无电压文本和 MAC/连接同级结构。Orca 无法在另一 Stage Manager 舞台后台点击，0.3.2 最新布局尚未重新获取真实窗口截图。
- `npm test` 通过：MD-FastAPI 电量曲线（AM60 22 点 LUT、干电池/键盘/特殊鼠标/标准，含 summary 集成）、简化目录（69 型号/67 图/50 DPI/12 回报率/12 灯光）、工具逻辑、Host UI Remote 租约与图片 RPC、jsdom React 界面测试（真实名称、图片、电量、即时 DPI/回报率/灯光写入、固定档位写入索引、失败回滚、自动选中与中英文）。
- 已核对 `dist/client.js` 语法和 `window.__ModuleLoader__.load` 注册导出。
- **0.3.0-rc.4 升级恢复**：升级后 `dist/client.js` 与 `dist/build.json` 从工作树丢失，Host `include:mspeech-device` 仍为 `active`，但 Client 没有注册到 `sidebar.panellist`，左侧入口消失。执行 `npm run build` 恢复构建产物，并在插件管理器中关闭再启用 `mspeech-device` 后，`sidebar.panellist` 和 `main` 的 `mspeech-device-panel` 注册恢复；真实窗口显示“马道智能设备”侧边栏入口，页面显示 `已连接 2 台`（AM60 USB 与 AM50 Pro 蓝牙）、设备详情、DPI、回报率和灯光卡片，`status` 显示 `lifecycle=active`、`activeLeases=1`。

尚未验证：

- Windows x64、macOS x64 运行期；
- SHOWCOME/PK200 等真机设备；T8 背光、M520 索引色、语音灯/离线灯/LED 亮度的可视化控制（仍通过工具参数）；
- **真实 UI 点击触发的 `invoke`**：Orca 后台 AX 点击在本机 Electron 页面返回 `unverified (suspected noop)`，坐标点击被另一 Stage Manager 舞台拒绝，`ui.invokeRequests` 仍为 0。真实页面已确认 `enter/state/leave` 和租约切换；`invoke` 的 Host 映射与 React 控件调用链由自动化测试覆盖；
- 窄窗口、浅色主题以及滚动到灯光卡底部未截图检查；已为页面根容器添加 `height:100%; max-height:100vh; overflow-y:auto` 的独立滚动样式，但更小窗口下的实际滚动尚未截图验证；0.3.1 的 1718×987 暗色窗口截图已确认产品图、电量与卡片布局，0.3.2 的新事实网格由自动化测试覆盖；
- `set_light` / `set_backlight` / `set_led_intensity` 的真机写入效果（参数语义与 Assistant5 映射有单元测试）。

## DSH 升级后左侧入口消失

若升级 DSH 后 Host 工具仍在，但左侧边栏没有“马道智能设备”：

1. 在插件目录运行 `npm run build`，确认 `dist/client.js` 存在。
2. 在 DSH 的插件管理中把 `mspeech-device` 关闭再启用，或重启 DSH，让 Client 模块重新注册。
3. 重载 DSH 窗口。

`0.3.0-rc.4` 升级时遇到过一次 `dist` 构建产物在工作树中丢失：`engines.dsh` 的 `^0.3.0-rc.3` 范围接受 `0.3.0-rc.4`，Host 插件也保持 `active`，所以不是版本兼容性拒绝。重建产物并重新注册 Client 后页面恢复。

## 开发

```sh
npm install                         # Client 构建/dev 测试依赖
npm run build                       # 构建 dist/client.js（提交的预构建 Client）
npm test                            # 目录、工具逻辑、UI Remote、jsdom 界面测试
node scripts/build-device-catalog.mjs /path/to/Assistant5/docs/permission  # 重新生成简化设备目录与图片
node scripts/build-addon.mjs        # 重建 macOS universal + Windows x64 Node-API 桥
node scripts/test-tool-logic.mjs    # 灯光映射/setter 路由的 stub 测试
node scripts/test-addon.mjs --channel mspeech --wait 4000
```

`scripts/test-addon.mjs` 会启动真实设备管理器并可能自动连接设备（不写设置）。`build-addon.mjs` 会生成带内容摘要的 `.node` 文件并更新 `addon/manifest.json`，以便插件热重载时不会复用旧原生模块。

```text
index.js                   Host 插件入口与生命周期
lib/service.js             设备服务、配置校验、工具调用逻辑
lib/battery.js             MD-FastAPI 电量百分比规则（LUT/分段曲线）
lib/tool.js                mspeech_device 工具定义
lib/ui-protocol.js         UI Remote 描述符、参数校验与 Typert 注册
lib/ui-remote.js           Host UI Remote：enter/state/invoke/leave/image 与租约
lib/device-catalog.json    从 Assistant5 permission 简化的 69 个设备型号目录
assets/devices/            设备详情页使用的官方产品图（每个型号 1 张）
src/client/               React 界面源码：侧边栏面板、设置页和状态控制器
dist/client.js            预构建的 Client bundle（由 npm run build 生成）
scripts/build-device-catalog.mjs  permission → 简化目录/图片 生成器
scripts/test-battery.mjs   电量曲线与 summary 集成测试
native/src/addon.cpp       Node-API 原生桥（动态加载设备库）
addon/                     已编译的 macOS/Windows 原生桥
native/showcome/           设备动态库及运行时依赖
docs/                      C ABI 头文件、实现与验证分析
```

## 许可

本项目原创的插件桥接、工具层、Client 界面、脚本和文档采用 [MIT License](LICENSE)。随包分发的 MSpeechDriver-rs 设备库/头文件、libusb 和 Microsoft VC runtime 不属于上述 MIT 授权范围，分别遵循其原项目条款；Client 内打包的 `zod` 为 MIT 许可；设备名称、能力配置和产品图片来自 Assistant5 `docs/permission`。详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 和 [licenses/](licenses/)。
