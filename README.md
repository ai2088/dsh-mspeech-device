# MSpeech 设备控制（DSH 插件）

在 DSH 对话里直接查看和设置已连接的 MSpeech / SHOWCOME 鼠标、键盘与 USB 接收器，无需启动讯飞语音助手客户端。

插件把 MSpeechDriver-rs 的 `mspeech_device` 设备动态库封装为 Host 工具，并内置 macOS（arm64 / x64）与 Windows x64 的 Node-API 桥和设备依赖。安装后插件启动即加载动态库、扫描并自动连接设备；禁用插件或退出 DSH 时释放句柄并调用平台卸载 API。

- 包名：`@local/dsh-mspeech-device`
- Host 工具：`mspeech_device`
- 支持的 DSH：`^0.3.0-rc.3`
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
dsh plugin --profile <profile> add /absolute/path/to/local-dsh-mspeech-device-0.2.0.tgz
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

启用插件后，不需要先和助手对话，直接打开界面即可设置：

- 左侧边栏的 **MSpeech 设备** 图标（独立面板）；或
- **设置 → MSpeech 设备**。

界面包含：

- 设备摘要：型号、连接方式、MAC、电量、固件、当前 DPI 和回报率；
- 多设备切换；顶部状态徽标和刷新按钮；
- **DPI**：AM50 Pro（1044）提供 `800 / 1200 / 1600 / 3200` 预设，也可输入自定义整数；其他型号只显示自定义输入；
- **回报率**：AM50 Pro（1044）按连接方式给出预设：BLE 仅 `125 Hz`，USB `125 / 500 / 1000 / 2000 Hz`，有线 `125 / 500 / 1000 / 2000 / 4000 Hz`；也可输入自定义值；其他型号只显示自定义输入；
- **灯光**：当前为 AM50 Pro（1044）开放可视化灯效：关闭、单色、呼吸；5 种预设颜色；呼吸模式支持第二种颜色；弱/正常/强三档亮度。其他型号显示“未开放”提示，继续用 `mspeech_device` 工具发送原始灯光或 T8 背光参数；
- 最近写入记录和“读数来自设备缓存，写入后可能要重连才更新”的提示。

界面不直接加载动态库，也不另外连接设备：它的每次状态读取和设置写入都经 Host 上同一个 `DeviceService` 和设备管理器完成。因此页面里的设置与 `mspeech_device` 工具共享同一个句柄、同一份写入记录和同一个生命周期。界面每 2 秒轮询一次状态，可在 `mspeech_device(action="status")` 的 `ui.stateRequests` / `ui.invokeRequests` 中看到调用计数。

当前界面聚焦常用设置；休眠时间、滚轮、翻页、激光、触控板、T8 背光和 LED 亮度等仍通过 `mspeech_device` 工具操作。界面实现参考了 [SonicloudTech/dsh-sonicloud-device](https://github.com/SonicloudTech/dsh-sonicloud-device) 的 Client bundle + settings/sidebar slots + Host Typert Remote 模式；适配 DSH `0.3.0-rc.3` 时改为自绘控件、主题 token 和 `state()` / `invoke(request)` 两个 Remote 方法。细节见 [docs/ANALYSIS.md](docs/ANALYSIS.md)。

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

`mspeech_device` 的参数 `device` 可省略（仅一台就绪设备时）、传会话 key、MAC 地址或唯一型号。MAC 匹配会忽略分隔符和大小写；多设备同时就绪时请传会话 key。

| `action` | 主要参数 | 用途 |
|---|---|---|
| `status` | — | 插件、动态库、句柄、事件和最近关闭/写入状态及卸载证据。 |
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

### 行为说明

- **写入后快照可能滞后**：AM50 BLE 上写入 DPI 后，同连接内 `get` 可能仍读到旧缓存；断开并重连后 SDK 会读到新值。写入结果里的 `note` 与 `status.recentWrites` 用于提示/追踪。不要仅凭同连接内的旧快照判定写入失败。
- **`connect` 不是重新扫描入口**：BLE `disconnect` 后旧 key 调用 `connect` 会得到 SDK `-22`。需要重新发现设备时请禁用再启用插件或重启 DSH。`autoConnect=false` 时尤其不要依赖旧 key 兜底。
- **不提供的操作**：OTA、录音、配对/移除、FTP、Agent/任务屏和自定义按键写入。设备控制路径不发起网络请求。
- **动态库来源**：设备库/头文件来自 MSpeechDriver-rs；macOS 产物对应提交 `4b69a03`，Windows 产物对应 Assistant5 提交 `b8f1a194`。详见 [docs/ANALYSIS.md](docs/ANALYSIS.md)。

## 生命周期与卸载

1. 插件激活时读取 `addon/manifest.json`，加载内容摘要命名的 `mspeech_device-*.node` 桥；再用 `dlopen` / `LoadLibraryExW` 加载设备动态库，设置 `MSPEECH_SDK_DIR`、`MSPEECH_CHANNEL`，调用 `mspeech_dm_create`、`mspeech_dm_start`。
2. 所有工具操作复用同一个已打开的设备管理器，避免重复创建 BLE 实例。
3. 插件禁用、重载或 DSH 退出时：`mspeech_dm_stop` → `mspeech_dm_destroy` → `dlclose` / `FreeLibrary`，恢复环境变量。关闭是幂等的。
4. 可调用 `mspeech_device(action="status")` 查看 `library.lastClose`、`handleHeld`、`library.loaded/mapped` 等状态。

**已知现象（macOS）**：关闭后 `stopCode=0`、`destroyCode=0`、`handleReleased=true`、`unloaded=true`，`library.loaded=false`；但进程内仍可能查到镜像映射（`stillLoaded=true`、`fullyUnloaded=false`）。该观察不能证明引用计数已归零或排除其它引用，原因尚未定位。多次打开/关闭目前正常。

## 验证边界

已在本机 macOS arm64 + AM50 Pro（型号 1044，BLE，`mspeech` 频道）验证：

- `list` / `get` 真实设备快照；
- DPI 写入 1600，重连后读回 1600，随后恢复 2100；
- 禁用 → 启用插件后重新扫描并自动重连；
- 关闭时 `stop/destroy` 返回 0、句柄释放、平台卸载 API 返回成功。
- 运行中的 DSH Client 已加载预构建界面：`sidebar.panellist`、`main`、`settings.section` 均有本插件的活跃注册；Host Remote 的 `ui.stateRequests` 持续增长（实测从 3 到 106），说明界面正在通过 DSH Remote 实时读取设备状态。
- 界面逻辑通过 jsdom + React 测试，覆盖 DPI / 回报率 / 灯光应用、错误提示、语言切换和控制器状态；Host UI Remote 的 `state` / `invoke` 参数映射另有单元测试。

尚未验证：

- Windows x64 运行期（已交叉编译并检查导出符号，但未在 Windows 实际加载运行）；
- macOS x64 运行期；
- SHOWCOME/PK200、T8 背光设备；
- `set_light` / `set_backlight` / `set_led_intensity` 的真机写入效果（参数语义与 Assistant5 映射有单元测试）。
- 实际窗口中的像素级布局/截图（本会话没有可用的截图权限）以及用真实鼠标点击面板触发 `invoke`（Remote 映射和 React 交互已分别测试）。

## 开发

```sh
npm install                         # Client 构建/dev 测试依赖
npm run build                       # 构建 dist/client.js（提交的预构建 Client）
node scripts/test-ui.mjs            # jsdom 中的 React 渲染与交互测试
node scripts/test-ui-remote.mjs     # Host UI Remote 的 state/invoke 映射测试
node scripts/build-addon.mjs        # 重建 macOS universal + Windows x64 Node-API 桥
node scripts/test-tool-logic.mjs    # 灯光映射/setter 路由的 stub 测试
node scripts/test-addon.mjs --channel mspeech --wait 4000
```

`scripts/test-addon.mjs` 会启动真实设备管理器并可能自动连接设备（不写设置）。`build-addon.mjs` 会生成带内容摘要的 `.node` 文件并更新 `addon/manifest.json`，以便插件热重载时不会复用旧原生模块。

```text
index.js                   Host 插件入口与生命周期
lib/service.js             设备服务、配置校验、工具调用逻辑
lib/tool.js                mspeech_device 工具定义
lib/ui-protocol.js         UI Remote 描述符、参数校验与 Typert 注册
lib/ui-remote.js           Host UI Remote：state() / invoke(request)
src/client/               React 界面源码：侧边栏面板、设置页和状态控制器
dist/client.js            预构建的 Client bundle（由 npm run build 生成）
native/src/addon.cpp       Node-API 原生桥（动态加载设备库）
addon/                     已编译的 macOS/Windows 原生桥
native/showcome/           设备动态库及运行时依赖
docs/                      C ABI 头文件、实现与验证分析
```

## 许可

本项目原创的插件桥接、工具层、Client 界面、脚本和文档采用 [MIT License](LICENSE)。随包分发的 MSpeechDriver-rs 设备库/头文件、libusb 和 Microsoft VC runtime 不属于上述 MIT 授权范围，分别遵循其原项目条款；Client 内打包的 `zod` 为 MIT 许可；详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 和 [licenses/](licenses/)。
