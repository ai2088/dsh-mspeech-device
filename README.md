# MSpeech 设备控制（DSH 插件）

这是一个 DSH Host 插件：它把 MSpeechDriver-rs 的 `mspeech_device` 动态库（设备域库）装进插件包，激活时加载并启动设备管理器，之后在 DSH 对话里通过 `mspeech_device` 工具直接读取和设置设备，不需要打开讯飞语音助手客户端。

- 插件包：`@local/dsh-mspeech-device`
- Host 工具：`mspeech_device`
- 内置动态库：macOS arm64/x64、Windows x64
- 支持的 DSH：`^0.3.0-rc.3`

## 启动、连接、关闭

1. 插件激活时读取 `addon/manifest.json`，同步加载其中的 macOS universal 或 Windows x64 Node-API 桥（文件名 `mspeech_device-*.node`，带内容摘要后缀，避免热重载复用旧 `.node` 缓存）。
2. 桥接层用 `dlopen` / `LoadLibraryExW` 加载 `native/showcome/<平台>/libmspeech_device.dylib` / `mspeech_device.dll`；设置当前进程的 `MSPEECH_SDK_DIR` 和 `MSPEECH_CHANNEL`，然后调用 `mspeech_dm_create`、`mspeech_dm_start`。设备管理器启动即开始扫描，并按配置自动连接、握手、鉴权和刷新快照。
3. 工具调用只操作这个已经打开的设备管理器；不会额外创建第二个 BLE 实例。
4. 插件被禁用、重载或 DSH 退出时，插件的 `ctx.effect` disposer / `process` exit 钩子会同步调用 `mspeech_dm_stop`、`mspeech_dm_destroy`，释放 `MSpeechDmHandle`，恢复先前环境变量，再调用 `dlclose` / `FreeLibrary`。关闭是幂等的。
5. 管理器对象创建后立即将原生桥的加载状态记录在 `mspeech_device(action="status")`。状态中的 `library.lastClose` 是最近一次关闭的结果。

> 本机实测：关闭返回 `stopCode=0`、`destroyCode=0`、`handleReleased=true`、`unloaded=true`，随后 `library.loaded=false`；但 `library.mapped` / `lastClose.stillLoaded` 仍为 true，`lastClose.fullyUnloaded=false`，也就是进程内仍能查到该库的镜像映射。该观察**不能**单独证明引用计数已归零或排除其它引用，镜像保留的原因未在本环境进一步定位。多次打开/关闭仍能成功；Windows 的 `FreeLibrary` 路径未在 Windows 真机运行验证。

## 配置

配置写入 bundle 的 `cordis.patch.yml` 中 `mspeech-device` 这一行。插件是 Host-only，没有自带客户端配置表单；改完值后可通过禁用再启用插件（或重启 DSH）让新配置生效。若要避免更新插件时被覆盖，可在 profile 的 `cordis.patch.yml` 里用相同 row id 覆盖 `config`（profile 层在该 bundle 层之后应用）。

例如把当前 profile 的频道改为 `showcome`（profile patch 顶层）：

```yaml
- id: mspeech-device
  name: '@local/dsh-mspeech-device'
  config:
    channel: showcome
```

| 字段 | 默认 | 说明 |
|---|---|---|
| `channel` | `mspeech` | 运行期 `MSPEECH_CHANNEL`。内置二进制是一个包含 `mspeech`、`showcome`、`longwan` 配置的 SHOWCOME 渠道构建；`mspeech` 扫描 `0x2480:0x6698`，`showcome` 扫描 `0x2480:0x6798` 与 `0x2480:0x679c`。 |
| `enableUsb` | `true` | 启用 USB 链路扫描。 |
| `enableBle` | `true` | 启用 BLE 扫描/自动连接。 |
| `pairedOnly` | `false` | Windows 上仅处理系统已配对 BLE 设备（macOS 无效果）。与 Assistant5 的桥接默认值一致。 |
| `autoConnect` | `true` | 扫描发现后自动连接。关闭后不会自动重连；`list` 只显示 Ready 设备，`connect` 只对 SDK 仍跟踪的 key 有效，普通使用建议保持开启。 |
| `usbScanIntervalMs` | `0` | USB 扫描间隔，0 使用 SDK 默认；最大 30000。 |
| `deviceNames` | `""` | 追加到渠道 BLE 白名单的额外广播名，多个用 `|` 分隔。空串表示只用渠道默认。 |
| `waitTimeoutMs` | `3000` | `mspeech_device` 等待就绪设备及初始快照的默认时限（工具调用还可用 `waitMs` 覆盖，0..15000）。 |
| `sdkRoot` | `""` | 可选覆盖。指向含 `macos_arm64/`、`macos_x64/` 或 `windows_x64/` 的 SDK 根目录；空串使用内置 `native/showcome`，相对路径按插件目录解析。 |

频道以**运行时环境变量**为准：打包的二进制是 SHOWCOME 渠道产物，但同一二进制内嵌了全部渠道配置；`channel: mspeech` 会把本次进程的`MSPEECH_CHANNEL`固定为 `mspeech`，关闭时恢复原值。本机当前连接的是 AM50 Pro（型号 `1044`），它在 `mspeech` 频道下可通过 BLE 连接；若使用 `showcome` 且设备是 PK200 等 SHOWCOME 型号，请将 `channel` 改为 `showcome`。同一台 BLE 设备不要让两个宿主同时占用控制链路。

## 工具用法

先让 agent 调用 `mspeech_device`，或者直接说“列出 MSpeech 设备”“把 MSpeech 鼠标 DPI 设为 1600”。常用动作：

| `action` | 参数 | 用途 |
|---|---|---|
| `status` | — | 原生桥/动态库/ABI/构建信息、句柄、事件计数、近期事件和近期写入记录。 |
| `list` | `waitMs?` | 列出就绪设备摘要；会等待初始快照里出现 DPI/电池/主题等信息。 |
| `get` | `device?`, `waitMs?` | 读取一台设备的完整快照。 |
| `refresh` | `device?`, `waitMs?` | 请求设备信息刷新（异步更新快照）。 |
| `request_work_mode` | `device?`, `waitMs?` | 查询工作模式（演示笔/鼠标），结果经回调更新快照。 |
| `connect` / `disconnect` | `device?`, `waitMs?` | 对 SDK 当前仍跟踪的会话 key 主动连接/断开（不删除配对信息）。显式传 `device=key` 时会直接下发，不要求该会话在 Ready 列表里；但 SDK 对已过期/未知的 key 会返回 `-22`。断开后若要重新发现设备，请禁用再启用插件（或重启 DSH）。只有一台 Ready 设备时省略 `device` 才会自动选它。 |
| `set_dpi` | `device?`, `value`, `waitMs?` | 发送 DPI 设置，`value` 为 u32。 |
| `set_polling_rate` | 同上 | 设置回报率。 |
| `set_sleep_time` | 同上 | 设置休眠时间（SDK 原始 u32 值）。 |
| `set_wheel_mode` / `set_flip_page` / `set_laser_mode` / `set_touchpad_sensitivity` | 同上 | 其余 u32 设备设置。 |
| `set_light` | `device?`, `ledType`, `colors?`, `brightness?`, `durationMs?`, `waitMs?` | AM50 风格 LED RGB 灯效。`ledType`：0 关闭、1 单色、2 语音灯/M520 单色、3 呼吸、4 触发、5 离线录音。`brightness`：0/1/2 = 1/3、2/3、不缩放（与 Assistant5 一致）。呼吸灯默认 3000 ms；其余默认 0。 |
| `set_backlight` | `device?`, `index`, `value`, `waitMs?` | T8 风格 RGB 背光参数。`index`：0 灯效、1 亮度、2 速度；`value` 为 0..255 原始值（亮度常用 0/85/170/255）。 |
| `set_led_intensity` | `device?`, `index?`, `value`, `waitMs?` | LED 亮度，`index` 默认 1，`value` 0..255。 |

`device` 可以省略（只有一台就绪设备时）、传会话 key、MAC 或唯一型号（如 `1044`）。MAC 匹配会忽略分隔符和大小写。多台设备同时就绪时请传 key。

**连接/断开边界（本机 AM50 BLE 实测）**：对当前会话调用 `disconnect` 后 `list` 返回 0 台；随后用旧 key 调用 `connect` 得到 SDK 错误 `-22 MSPEECH_ERR_DEVICE_KEY_NOT_FOUND`（`mspeech_device` 已把 key 原样传给 SDK）。SDK 的 `connect` 只对仍在会话表里的 key 有效，不是“重新扫描”入口；需要重新连接时请禁用再启用插件或重启 DSH，让管理器重新扫描自动连接。`autoConnect=false` 时更不要依赖旧 key 兜底。

设备的写操作与 Assistant5 的 `DeviceWrite` 语义对应：DPI、回报率、休眠、滚轮/翻页/激光/触控板使用 `mspeech_dm_set_*`；灯光用 `mspeech_dm_set_led_rgb`、`mspeech_dm_set_rgb_backlight_param`、`mspeech_dm_set_led_intensity`。工具的 `set_light` 会按 Assistant5 的 `scale_rgb` 规则（`Math.trunc(channel * factor)`）缩放 RGB，再拼成扁平字节数组。

**快照延迟**：设备返回的设置 ACK 不一定会立刻让 SDK 缓存刷新（本机 AM50 Pro 的 DPI 写入即如此：写后同连接内 `get` 仍可能读到旧缓存，但断开/重连后新连接读到新 DPI）。所以工具结果的 `note` 会提示用重连或后续 `get` 验证；不要把写入后立刻读到的旧快照当作设置失败的唯一依据。`status.recentWrites` 会保留最近的工具写入记录。

## 已验证的边界

- 本机 macOS arm64 + 已连接的 AM50 Pro（型号 1044，BLE，mspeech 频道）验证了：插件工具层的 `list`/`get`、DPI 写入（1600，重连后读回 1600；已恢复 2100）、关闭路径（`stop/destroy` 返回 0、句柄释放、卸载 API 返回成功、`fullyUnloaded=false` 的记录）以及禁用→启用后重新扫描并重新连接。
- 未验证：真实 Windows x64 运行时、x64 macOS 运行时、SHOWCOME/PK200 实际设备、T8 背光设备，以及 `set_light`、`set_backlight`、`set_led_intensity` 的真机写入效果。Windows 原生桥已交叉编译并检查导出，未在 Windows 上加载执行。
- 不提供 OTA、录音、配对/移除、FTP、Agent/任务屏或自定义按键写入；避免把设备固件/权限边界外的操作暴露给模型。
- 不发起网络请求。SDK 的设备控制路径只在本机运行。

## 分享给别人

在插件目录执行 `npm pack` 会生成一个自包含的 `.tgz`（约 6.2 MB，已包含原生桥、设备动态库、locales、图标和文档）；本工作区已经生成 `local-dsh-mspeech-device-0.1.0.tgz`。把它通过可信渠道发给对方，对方在 DSH 打开 **插件 → 添加插件**，填入 `.tgz` 的**绝对路径**即可；若其版本只接受目录，就解压后填包含 `package.json` 的目录绝对路径。无需构建、安装 Node 或打开 Assistant5。也可以 `dsh plugin --profile <profile> add /absolute/path/to/xxx.tgz`。

对方的环境需要是 macOS（arm64 或 x64）或 Windows x64、DSH `^0.3.0-rc.3`。Linux 不在支持范围。安装后默认频道仍是 `mspeech`；若对方用的是 SHOWCOME/PK200 等设备，按上面的配置说明把 `channel` 设为 `showcome` 并让配置生效。若对方下载到的是外部文件且系统阻止了未签名/未公证的原生库，需要按其安全策略签名或放行。

要给整个团队长期更新，可把插件目录放进 Git 仓库（保留 `addon/` 和 `native/` 二进制），或改成自己的 npm scope 后发布到 npm 仓库；改包名时必须同时改 `cordis.patch.yml` 中 `mspeech-device` 行的 `name`。发布前建议同步更新 `version` 并运行 `node scripts/build-addon.mjs`。

## 文件与来源

- 设备动态库和 C ABI 头文件来自 `MSpeechDriver-rs`；使用其 showcome 渠道构建产物（与 `MSpeechDriver-rs` 提交 `4b69a03` 的 `release/showcome/dynamic` 和 Assistant5 提交 `b8f1a194` 的 Windows 产物对应）。详细哈希与来源见 `docs/ANALYSIS.md`。
- `native/showcome/macos_arm64/` 与 `macos_x64/` 各含 `libmspeech_device.dylib` 和 `libusb-1.0.dylib`。
- `native/showcome/windows_x64/` 含 `mspeech_device.dll`、`libusb-1.0.dll`、`vcruntime140.dll`、`vcruntime140_1.dll`。
- 第三方许可见 `licenses/` 和 `THIRD_PARTY_NOTICES.md`。
- `scripts/build-addon.mjs` 可重建 Node-API 桥并把内容摘要文件名写入 `addon/manifest.json`；`scripts/test-addon.mjs` 做生命周期冒烟测试（会启动扫描并可能自动连接设备，不写设置）；`scripts/test-tool-logic.mjs` 用 stub 检查灯光映射和 setter 路由。
