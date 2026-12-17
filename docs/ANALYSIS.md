# MSpeech 设备业务与 Assistant5 调用链分析

本文记录制作本插件前对两个项目的核对结果，以及插件实际用到的 ABI / 参数语义。路径相对各自仓库根。

## 1. MSpeechDriver-rs 的设备分层

设备路径是：

`mspeech-usb` / `mspeech-pcm` / `mspeech-ble` → `mspeech-core` + `mspeech-framework` → `mspeech-usb-manager` → `mspeech-device-manager` → `mspeech-device`（域库）。

- `sdk/include/mspeech_device_manager.h` 是统一设备管理器 `mspeech_dm_*` ABI 的源头。
- `crates/mspeech-device/src/lib.rs` 不实现新业务，只把 device-manager / framework / usb / pcm / usb-manager / ble / transfer 的导出聚合到 `mspeech_device`（cdylib）。文件头注释明确写明：`#[no_mangle]` 的成员 C ABI 由 wrapper 统一导出，域 ABI 版本为 1。
- `crates/mspeech-device-manager/src/runtime.rs` 的 `FfiTransport::load_from` 会先看 SDK 目录下是否存在 `mspeech_device` 动态库：如果存在，USB / PCM / Framework / USB manager / BLE 五组 API **全部从同一个 `mspeech_device` 解析**；否则才加载五个单独库。因此打包 `mspeech_device` 就够了，但它会通过 `MSPEECH_SDK_DIR` 再 `dlopen` 自己来取得成员函数。
- SDK 目录由 `crates/mspeech-core/src/platform.rs` 决定：`macos_arm64`、`macos_x64`、`windows_x64`（另支持 `windows_x86`/`windows_arm64`），找不到时回退旧名 `macos`/`windows`。插件把 `native/showcome/<平台>/` 组织成这个布局，并在 `create` 前设置 `MSPEECH_SDK_DIR` 到 `native/showcome`。
- `MSPEECH_CHANNEL` 和 `MSPEECH_VERSION` 是运行期可覆盖项，会改变渠道的 USB PID、BLE 白名单和 cloud/build_info。构建产物内嵌 `config/channels.json` 的全部渠道配置；showcome 构建同样带着 `mspeech`、`showcome`、`longwan` 配置，所以一个二进制就可以按 `channel` 切换。本插件激活期间固定 `MSPEECH_CHANNEL` 为配置值，关闭时恢复原环境。

### 关键 C ABI

| 符号 | 用途 |
|---|---|
| `mspeech_dm_abi_version` | 返回 ABI 版本；当前为 2。插件加载时强制检查。 |
| `mspeech_dm_build_info_json` | 返回实际 channel、构建 channel、USB PID 列表、BLE 名称、版本等，无需 handle。 |
| `mspeech_dm_create` / `start` / `stop` / `destroy` | 加载五组 API；创建线程与句柄；启动扫描/自动连接/刷新；停止并断开；停线程并释放句柄。 |
| `mspeech_dm_list_devices_json` | 返回 `{key: snapshot}`，**只包含 Ready 会话**。 |
| `mspeech_dm_get_device_info_json` | 单会话快照；未知 key `-22`，未 Ready `-27`，缓冲不足 `-25`。 |
| `mspeech_dm_refresh_device_info` | 异步刷新；结果通过回调更新缓存。 |
| `mspeech_dm_set_dpi` / `set_polling_rate` / `set_sleep_time` / `set_wheel_mode` / `set_flip_page` / `set_laser_mode` / `set_touchpad_sensitivity` | u32 设置，ACK 乐观确认。 |
| `mspeech_dm_set_led_rgb` | `(led_type, duration, data[size])`；LED 颜色/灯效。 |
| `mspeech_dm_set_rgb_backlight_param` | `(index, value)`；T8 背光参数：0 灯效 / 1 亮度 / 2 速度。 |
| `mspeech_dm_set_led_intensity` | `(index, value)`；亮度/灯珠强度。 |

返回值：0 成功、负值 SDK 错误，错误文本通过 `mspeech_dm_last_error` 读取。C ABI 明确所有调用可从任意线程发起，单条最多等待 2 秒；回调在派发线程执行，`data`/`key` 指针只在回调期间有效。插件没有在回调线程直接调用 JS，而是把事件复制到 C++ 互斥保护的有界环形缓冲，供工具轮询。

### 状态与快照

- `mspeech_dm_start` 负责开扫描和自动连接；`list_devices_json` 只在握手/鉴权完成进入 `Ready` 后才显示设备，故刚启动时可能为空。
- 快照来自 SDK 的 `DeviceInfoCache`（`crates/mspeech-core/src/cache.rs`），字段是异步刷新出来的。首次 ready 时通常先有 `product_no`/`mac`/`version`，随后 `battery`、`polling_rate`、`dpi`、`theme`，再是 `rgb_backlight`、工作模式等。插件的 `list` 会等待至少一个 DPI/电池/灯效/回报率类字段再返回，避免刚发现会话时读到全空摘要。
- `dpi` 和 `theme` 等设置通过 `remember_set_value` 记录 pending，等回调 `confirm_set_value` 成功后更新缓存。实际 AM50 Pro 固件上观察到：`set_dpi` 返回成功，但同一条 BLE 连接内缓存没有收到确认、仍然是旧值；断开重连后设备上报了新 DPI（详见验证）。因此工具结果必须提示“快照可能滞后”，不能把同连接立即读到的旧值直接当作失败或最终设备值。
- `theme_json` 对 ≥8 字节的 theme 回包输出 `{light_effect, rgb:[r,g,b], brightness}`。快照里的 `rgb_backlight` 是 GET 0x1d 的原始字节，SDK 还会按 `last_rgb_backlight_index` 映射成 `light_effect`/`light_brightness`/`light_speed`。

## 2. Assistant5 的调用细节

（分析时 Assistant5 仓库根为 `ad92b678`；文件位置和函数名如下。随后另一个进程在检查期间把该工作树切到了 `main-dev`，所以验证使用 `git show` 的提交对象 `b8f1a194` 找 Windows 产物，避免依赖不断变化的工作树。）

### 桥接与句柄

- `src-tauri/crates/mspeech-sdk-bridge/src/dm.rs`
  - `DmApi::load()` 通过 `SdkLibrary::load_domain_or(SdkDomain::Device, "mspeech_device_manager")` 优先加载 `mspeech_device` 域库，检查 `mspeech_dm_abi_version == 2`。
  - `DmConfig` 字段：`device_names`、`paired_only`、`enable_usb`、`enable_ble`、`usb_scan_interval_ms`、`auto_connect`；`Default` 是 `paired_only=false`、USB/BLE 都开、自动连接开。
  - `DmSession::spawn` 包装 `MspeechDmConfig`（`flags` 的低位 = auto_connect），传回调 `dm_trampoline`；`DmSession::start()` 调 `mspeech_dm_start`；`Drop` 调 `mspeech_dm_destroy`。`spawn` 前若环境没有 `MSPEECH_SDK_DIR`，会设为 `paths::sdk_root()`。
  - `DmSession::apply(DmWrite)` 直接选 `api.set_*`：`Dpi` → `set_dpi`；`LedRgb {led_type,duration,data}` → `set_led_rgb`；`LedIntensity/RgbBacklightParam` → `(index,value)`；`WheelMode` 等 → 对应 u32 设置。
  - getter 系列（`get_dpi/get_polling_rate/...`）从 `mspeech_device_manager.h` 的缓存读取，快照读取则经 `list_devices_json` / `get_device_info_json`。
- `src-tauri/src/app/setup.rs` 在启动早期设置 `MSPEECH_SDK_DIR`（原生目录）和 `MSPEECH_CHANNEL`（若环境 absent，则取 `option_env!("MSPEECH_CHANNEL")` 或 `"mspeech"`）。这解释了为什么同一个 showcome 产物会报告 `build_channel=showcome` 但 `channel=mspeech`，以及为什么设置 `MSPEECH_CHANNEL` 很重要。

### 设置写入链

- `src-tauri/src/commands/batch_m2.rs` 的 `device_set_info` 校验参数，调用 `orchestrator::settings::apply_set_info`；`ServiceSink` 把 `orchestrator::api::DeviceWrite` 交给全局 `DeviceService`。业务层把“设备写入”和“本地持久化（设置、key function、权限）”分开；设备挂掉并被替换后会用本地设置回填。
- `src-tauri/crates/orchestrator/src/api.rs` 定义 `DeviceWrite`（Dpi、PollingRate、SleepTime、LedRgb、LedIntensity、RgbBacklightParam、FlipPage、LaserMode、TouchpadSensitivity、CustomKey、WheelMode、AgentMode 等）。
- `src-tauri/crates/orchestrator/src/settings/mod.rs::apply_set_info_with_permission` 的语义：
  - **DPI**：`dpi` 必须为整数；如果权限开启 multi_level，`dpi_levels` 必须包含该值；然后 `DeviceWrite::Dpi(dpi as u32)`，并持久化 `dpi_level(s)`。型号 `36/37` 有固件版本 quirk（`map_dpi_quirk`：2→1、1→0、其余→2），本插件不自动应用这些型号特例，只暴露原始 u32 语义。
  - **回报率 / 休眠**：直接 `PollingRate` / `SleepTime`，休眠值来自 `dormancy`。
  - **AM50 灯光**：`light_effect` 0 → `set_led_rgb(0, 0, [])`（关灯）；1 → `set_led_rgb(1, 0, scale(rgb, brightness))`；4/5 → `set_led_rgb(4/5, 0, scaled)`；其余（含 3=呼吸）→ `set_led_rgb(3, 3000, scaled 1~2 色)`。`breathe_random != 0` 时使用 `BREATH_MODE_DEFAULT_COLORS` 的 5 色缩放；否则 `light_color` 默认 `[[0,255,255],[255,0,0]]`，1 色与 2 色都支持。`scale_rgb`：brightness 0→1/3、1→2/3、其他→1，逐通道 `as i64` 截断。
  - **语音灯光**：`voice_light != 0` → `set_led_rgb(2, 0, scaled cyan)`，否则 `set_led_rgb(2, 0, [])`。
  - **离线灯**：AM50 Ultra+ 用 `set_led_intensity(index=1..3, value)`；三档 brightness 0/1/2 → raw 85/170/255；offline 0 全开、1 只亮第二组、2 全 0。
  - **M210 LED 亮度**：`set_led_intensity(index=1, value 0..255)`。
  - **T8 RGB 背光**：`rgb_backlight_param` 的 `light_effect` → index 0；`light_brightness` 的 API 档 0..3 → 原始 0/85/170/255 → index 1；`light_speed` → index 2。它们互斥，按优先顺序写。
  - `DeviceWrite::LedRgb` 的 `data` 是紧凑 RGB 字节序列（不是 JSON 字符串），传给 C ABI 时再以 `data.as_ptr(), data.len() as u32` 发送。
- `src-tauri/crates/orchestrator/src/info.rs::map_device_snapshot` 把 SDK 快照映射成 UI 字段：例如 `battery` 是 mV → 百分比，`conn_type` -1→ble, 1/2→usb, 3→cable；`theme`、`light_effect`、`light_brightness`、`light_speed` 可回退从 `rgb_backlight` 字节取；`receiver` 里取 dongle 三元组。
- `src-tauri/crates/orchestrator/src/agent/led.rs` 的状态灯也走 `DeviceWrite::LedRgb`：关灯是 `led_type=0,duration=0,data=[]`；工作/等待用呼吸 type 3，成功/失败用单色 type 1。这验证了“空数据 + type 0”表示关灯的用法。

### 与插件实现直接对应的区别

Assistant5 维护本地数据库和云端权限，会依据 `permission_config.template` 过滤 UI 上能改哪些项，并在写入失败时标记 ignored。本插件是设备控制工具，不做云端权限/持久化，因此：

- 不把 Assistant5 的后台业务状态（登录、设置保留、按键分发、OTA 等）复制进 DSH；
- 工具对一个显式的设备 key 直接发送 SDK 设置；
- 高层的 `set_light` 和 `set_backlight` 按 Assistant5 的底层参数规则做了转换，`set_dpi` 等工具的 u32 设置保持原始值，不做权限/型号 quirk 校验；
- 桌面界面读取由 permission 简化的 `device-catalog.json` 来决定名称、图片、DPI 语义、回报率和灯光选项。对于 `device_dpi.multi_level:false` 的型号，界面按钮显示 DPI 标签但发送配置里的 `api_value` 索引（与 Assistant5 的固定档位写入一致）；`multi_level:true` 的型号直接发送 DPI 值；
- 设备快照不经过 `map_device_snapshot` 的 UI 映射；summary 只选取主要字段，`get` 返回原始 SDK 快照。

## 3. 本插件的桥接设计

- `native/src/addon.cpp` 是 Node-API 原生扩展。
  - 从宿主进程运行期解析 `napi_*` 符号（`dlsym(RTLD_DEFAULT)` / `GetProcAddress(GetModuleHandle(NULL))`）；不链接 `node.lib`，因此 macOS 可以做一个 universal 二进制，Windows 可交叉编译而不依赖 node.exe 延迟加载。
  - `open(options)`：定位 `<sdkRoot>/<平台>/<动态库>`；记录并设置 `MSPEECH_SDK_DIR`、`MSPEECH_CHANNEL`；`dlopen`/`LoadLibraryExW`；解析所需符号（缺少符号时列出清单）；校验 ABI=2；读取 `build_info`；`mspeech_dm_create`；`mspeech_dm_start`。
  - 设备回调 `onDmEvent`：只把事件复制到 C++ 环形缓冲，不跨线程调用 JS。`status()` 显示最近 12 条事件、总计数和最近事件时间，便于诊断连接状态。
  - 设备读取：JSON 缓冲从 8 KiB 开始，遇 `-25` 指数扩大到 4 MiB；写入：u32、u8 对、RGB 字节数组的严格范围检查由 C++/JS 双重校验。
  - `close()`：`stop` → `destroy` → `dlclose`/`FreeLibrary` → 恢复环境；记录 `stopCode`、`destroyCode`、`handleReleased`、`unloaded`、`stillLoaded`、`fullyUnloaded`。`close()` 幂等。若 `destroy` 或平台卸载 API 失败，不会强卸/丢引用，并报告未完全关闭。
- `lib/service.js`：配置校验、单设备选择（key / MAC / 型号）、等待会话与初始快照、写操作语义、tracking `recentWrites`。
  - **connect/disconnect**：SDK 的 `list_devices_json` 只返回 Ready 会话，因此这两个动作显式传 `device` 时只把它当作已知 key 直接交给 `mspeech_dm_connect` / `mspeech_dm_disconnect`；若该 key 恰好在 Ready 列表里，也会先解析 MAC/型号别名。省略 `device` 时仍要求恰好一台 Ready 设备。注意：这只是把非 Ready key 也交给 SDK 决定，**并不意味着 SDK 一定能重连**；实测 AM50 BLE 在 `disconnect` 后 `connect` 返回 `-22`（见验证记录），重新扫描需切出再进入设备页面、禁用再启用插件或重启 DSH。
  - **lease 方法**：`acquire(owner)` 加入 owner 集合，第一个 owner 才调用 `start()`；`release(owner)` 在最后一个 owner 离开时 `dispose()`；`shutdown()` 清空 owner 并关闭。`start()` 可在同一 service 的 lease 周期之间重复调用。
- `lib/tool.js`：`mspeech_device` 工具定义、参数检查、把各 action 分派到同一 service。除 `status` 外的每次 `execute` 会 `acquire('tool:<uuid>')` 并在 `finally` 中 `release`；`status` 不获取句柄。
- `index.js`：插件激活时只创建 `DeviceService` 与 `MspeechDeviceUiRemote`，**不调用 `service.start()`**；cleanup 与 `process` exit 钩子调用 `uiRemote.dispose()`/`service.shutdown()`。不要在该进程内再实例化第二个 `DeviceService`（addon 的 `ALREADY_OPEN` 会阻止单进程双 BLE 实例）。
- `lib/ui-protocol.js` / `lib/ui-remote.js`：面向界面的五个 Typert Remote 方法 `enter(leaseId)`、`state(leaseId)`、`invoke(leaseId, request)`、`leave(leaseId)`、`image(model)`。`uiLeases` 管理 15 秒 TTL 的 UI lease；`state` 只读快照与 `recentWrites`，不自动为已过期 lease 续命；`invoke` 通过白名单 action 调用同一个 `DeviceService` 并持有一个短命 operation owner；`image` 从 `assets/devices` 读取官方图片返回 data URL。`ui.*Requests` 与 `ui.activeLeases` 写入 `mspeech_device status`，用于确认界面确实在调用 Host。
- `lib/device-catalog.json` + `assets/devices/`：由 `scripts/build-device-catalog.mjs` 从 Assistant5 permission 生成的简化设备目录（69 型号）和每型号第一张本地官方图片（67 张）。Client 只读取目录；图片通过 `image` Remote 按需加载。

## 4. 动态库来源与哈希

| 文件 | 来源 | SHA-256 |
|---|---|---|
| `native/showcome/macos_arm64/libmspeech_device.dylib` | `MSpeechDriver-rs` `release/showcome/dynamic/darwin_arm64/libmspeech_device.dylib` | `34528519f3aa6289984f8e13c37bdd1f59dec6cc1b3925a4bdff717b736a53f3` |
| `native/showcome/macos_x64/libmspeech_device.dylib` | `release/showcome/dynamic/darwin_x86_64/libmspeech_device.dylib` | `b072a52969ca9a481fa9c0b0055d91d90250a30197c134ddc383f49669affa3f` |
| `native/showcome/windows_x64/mspeech_device.dll` | Assistant5 `b8f1a194:src-tauri/native/windows/mspeech_device.dll`（SDK 4b69a03 showcome 构建） | `c726d0e632e01fa03aefcc913ce756f53f61ea68ca7b16cd1d4670df70607d13` |
| `native/showcome/macos_{arm64,x64}/libusb-1.0.dylib` | `MSpeechDriver-rs release/showcome/dynamic/darwin_*/libusb-1.0.dylib` | `66149dacfe5a2dafafc59a549cd88b70bddd604125b108eac1506bcb77dd340f` |

Windows 的 `mspeech_device.dll`、`libusb-1.0.dll`、`vcruntime140*.dll` 从 Assistant5 的 `b8f1a194` 提交对象中取出，和 README 的 showcome 全量产物哈希一致；没有依赖当前正在切换的工作树文件。动态库内部 `mspeech_dm_build_info_json` 在 showcome 构建下会报告 `usb.product_ids=[26520,26524]`、`ble.device_names=[A200,PK200,H200,H300]`；在运行期把 `MSPEECH_CHANNEL` 设为 `mspeech` 后，同一二进制的 build_info 显示 `channel=mspeech`、`usb.product_ids=[26264]`、`ble.device_names=[]`。

> 构建通道和运行通道不同，因此 `buildInfo.build_channel` 是 `showcome`，默认运行时 `buildInfo.channel` 是 `mspeech`，`overridden_by_env=true`；这是 SDK 设计允许的，不是误加载。

## 5. 验证记录

环境：macOS arm64，DSH `0.3.0-rc.3`，Electron Node `v24.22.3`；独立脚本使用 Node `v22.17.1`。设备页通过 Orca Computer Use 在后台读取 DSH 的 AX 树/窗口截图（未使用 `--restore-window`）。

1. **独立桥测试**：`node scripts/test-addon.mjs --channel mspeech --wait 4000` 通过；打开后 `open=true`、`handleHeld=true`、`libraryLoaded=true`、ABI=2；关闭后 `open=false`、`handleHeld=false`、`libraryLoaded=false`、`lastClose.ok=true`、`destroyCode=0`、`handleReleased=true`、`unloaded=true`；同进程再次 open/close 成功；删除后再调 close 返回 `alreadyClosed=true`。
2. **真实设备（0.2.0 时期，channel=mspeech）**：1 秒内发现 BLE AM50 Pro，key 为会话 key，型号 `1044`，MAC `ff:49:05:6f:e9:ff`，版本 `1.1.1.9`；`get` 读到 DPI 2100、回报率 125、电池 3724 mV、theme light_effect=3、rgb=[0,255,255]、brightness=255。`showcome` 频道下没有发现该设备（符合其 BLE 白名单不含 AM50 的配置）。
3. **DPI 写入实测（0.2.0 时期）**：`setDpi(key,1600)` 返回 `ok`；同一个打开的连接内 `get` 仍显示 2100（SDK 缓存未确认）；关闭并重新打开后初始快照读到 1600；随后 `setDpi(key,2100)` 恢复，并在重新打开的 DSH 插件快照里读到 2100。测试把设置恢复到了原值。
4. **按需打开与工具租约（0.3.0）**：禁用再启用插件后、设备页面未打开时，`mspeech_device(action="status")` 返回 `lifecycle=inactive`、`addonPath=null`、`error=null`、`ui={stateRequests:0, invokeRequests:0, activeLeases:0}`。随后单独调用 `mspeech_device(action="list", waitMs=3000)` 成功（返回 4 条，含 2 个接收器与 AM30 等），调用结束后立即 `status` 显示 `lifecycle=closed`、`loaded=false`、`handleHeld=false`、`lastClose.ok=true`、`stopCode=0`、`destroyCode=0`、`handleReleased=true`、`unloaded=true`、`activeLeases=0`。这验证了工具调用期间临时打开、结束后释放，而不是插件启动即常驻。
5. **页面租约与切出释放（0.3.0）**：用 Orca 后台点击侧边栏 **马道智能设备** 后，AX 树显示标题“马道智能设备”、`已连接 3 台`、设备按钮 `AM60(ed:95)` / `AM30(9c:41)` / `T8 星火版(be:54)`、AM60 官方产品图与 `设备详情` 数据；`status` 显示 `lifecycle=active`、`activeLeases=1`，`ui.stateRequests` 由 19 继续增长到 156。点击侧边栏会话切到对话后，`status` 变为 `lifecycle=closed`、`handleHeld=false`、`loaded=false`、`activeLeases=0`，`stateRequests` 停在 26 不再增长。再点回 **马道智能设备** 后页面重新打开、`lifecycle=active`、`activeLeases=1`、`stateRequests` 再次增长；HMR 后默认优先选中有可调项的 AM60（而不是没有控件的 T8）。UI 顶部按钮名称、真实设备名、图片、DPI/回报率/灯光卡片和“选择即可生效，无需点击应用”提示均在真实窗口中观察到。
6. **设备目录与 UI 能力**：`node scripts/test-device-catalog.mjs` 校验 69 个型号、67 张本地产品图、50 个 DPI 配置、12 个回报率配置、12 个模板 2 灯光配置；确认 AM50 Pro(1044) 的 `multi_level:true` 与自定义选项，AM30(1012) 的 `multi_level:false` 且 `options.api_value` 为 0..6，T8(3007) 没有 DPI/回报率/灯光配置。`node scripts/test-ui.mjs` 用 jsdom + React 19 渲染真实 `view.jsx`，验证目录驱动的名称 `AM50 Pro(e9:ff)`/`AM30(9c:41)`/`AM60(ed:95)`、产品图 RPC、即时 DPI/回报率/灯光调用、固定档位写入索引（AM30 点击 2000 写入 3）、失败撤销乐观选择、设备切换、中英文、无控件型号与自动选中策略。
7. **Host UI Remote**：`node scripts/test-ui-remote.mjs` 覆盖 `enter/state/invoke/leave` 租约、state 不续租时不会复活已过期租约、action 映射与 Zod 校验、`set_light` 参数、`image('1044')` 返回 PNG data URL、写操作异常时 operation owner 的清理；`node --check dist/client.js` 通过，构建后的 bundle 暴露 `apply`/`inject`。
8. **macOS 卸载观察**：在独立测试里，`dlclose` 返回成功，`handleHeld`/`libraryLoaded` 都变 false，`lastClose.ok=true`、`handleReleased=true`，但 `libraryMapped=true`（`dlopen(RTLD_NOLOAD)` 仍能找到镜像）且 `lastClose.fullyUnloaded=false`；多次 open/close 仍成功。镜像为何仍可见（平台 dyld 行为、内部其它引用等）未定位；`stillLoaded` / `fullyUnloaded` 只报告这一事实，不能据此断言引用计数为零。Windows 的运行时行为未在真机验证。
9. **connect 边界（AM50 BLE）**：在 DSH 工具中先 `disconnect(device=会话 key)` 成功，`list` 返回 0 台；立即用同一 key 调用 `connect` 得到 SDK `-22 MSPEECH_ERR_DEVICE_KEY_NOT_FOUND`。禁用再启用插件后自动扫描重新连接。因此工具、README 和错误提示不再把 `connect` 描述成任意已知 key 都能重新发现设备；`connect` 仅对管理器仍跟踪的 key 有意义。切出设备页面再重新进入现在也会释放句柄并重新扫描。
10. **0.3.1 详情布局与电量**：真实 DSH 窗口（Orca AX/截图）显示 AM30(9c:41) 的新详情：`USB · MAC ff:49:05:36:9c:41`、电量 `93.7%` / `3.97 V` 与电量条、固件 `1.2.0.7`；型号、当前 DPI、当前回报率不再出现在详情区；最近写入模块和右上角“选择即可生效”提示已移除。固定档位 DPI 显示 7 个按钮且 1600 档为选中状态。电量值来自新增 `batteryPercent` 字段，与 MD-FastAPI 的 1042/其他型号测试样例一致；`scripts/test-battery.mjs` 通过。
11. **0.3.2 精简详情布局**：`DeviceHero` 改为同级 4 项事实：连接方式、电量、MAC / 序列号、固件版本；电量只显示四舍五入后的整数百分比（120 按 100% 显示），移除电压、小数和电量条；型号、当前 DPI、当前回报率继续不在详情区。`scripts/test-ui.mjs` 断言标签顺序、`94%`（输入 93.7）、无 `3.72 V` 文本、无电量条节点、MAC 与连接方式和电量同级。0.3.2 重载后 DSH 回到会话页；Orca 后台坐标点击因窗口处于另一 Stage Manager 舞台被拒绝，未能重新获取真实窗口截图。

## 6. DSH 桌面端界面与设备目录

参考 [SonicloudTech/dsh-sonicloud-device](https://github.com/SonicloudTech/dsh-sonicloud-device)（clone 时 `25e06d6`）的实现思路：

- `package.json` 的 `dsh.client.platform = 'web'` + `exports['./client']`，用 esbuild 把 React/Client 源打成 CJS 形态的 `dist/client.js`，外面包一层 `window.__ModuleLoader__.load({id, factory(require){...}})`；`react` 留给宿主的模块表。
- 客户端同时注册 `settings.section`（及同 id 的 `settings.section.icon`）和 `sidebar.panellist` + `main`（相同 key）；注册归子作用域持有，由插件卸载时的 `ui.dispose()`/`unmountRemote()` 清理。
- Host 使用 `TypertRemoteService`；`ctx.typert.register(TYPERT)` 注册描述符，客户端用 `ctx.remote.$mount(REMOTE)` 挂载后再 `ctx.inject(['remote.mspeechDevice','slots'], ...)` 使用命名空间。Remote 方法：`enter(leaseId)`、`state(leaseId)`、`invoke(leaseId, request)`、`leave(leaseId)`、`image(model)`；`state()` 只读快照与 `recentWrites`，`invoke` 通过白名单 action 调用同一个 `DeviceService`，不新增第二个句柄。
- 租约模型：客户端 `useActivateWhileVisible` 同时监听 `IntersectionObserver` 与 `visibilitychange`，只有设备页面真正显示时才 `activate()`（共享控制器按可见视图引用计数）。`activate` 发 `enter` 获取 Host lease；`state()` 每次续租（每 2 秒）；页面卸载/隐藏/切出时 `deactivate` 发 `leave`。Host 用 `uiLeases` 记录 owner `ui:<leaseId>`，15 秒 TTL、每 3 秒清理；`DeviceService.acquire/release` 维护 owner 集合，最后一个 owner 释放才 `dispose()`。工具除 `status` 外每次调用 acquire 一个 `tool:<uuid>` owner、finally release；`status` 不获取句柄。
- 设备目录：`scripts/build-device-catalog.mjs` 从 Assistant5 `docs/permission` 的 69 个 JSON 生成 `lib/device-catalog.json` 并复制每个型号 `device_images` 顺序中第一个本地可用的官方图片到 `assets/devices/<model>/`。只保留 name（zh/en）、category/template、image、dpi、polling、light；删去 `functions`、`device_keys`、`supported_features` 等。`image(model)` 由 Host 按需读取并以 data URL 返回，Client 只缓存当前页面的模型图，不把 7.7 MB 图片打进 bundle。
- DPI 能力按目录区分：`multi_level:true`（1044/1042/1031/1047/1049）显示“可自定义”，预设/自定义值都直接写 DPI 值；`multi_level:false` 显示“固定档位”，按钮标签是 DPI（如 1200），发送的是配置 `api_value` 索引（AM30 的 2000→3）。无 `device_dpi` 的型号不显示 DPI 卡。回报率按 `device_polling_rate` 的 usb/ble/cable 与当前连接选择选项；模板 2 灯光按 `device_light.effect/colors/brightness` 生成选项，额外提供 0=关闭；其他模板（T8 背光、M520 索引色等）不显示错误控件。未知型号不显示预设/灯光控件，只显示设备实时信息和工具提示。
- 即时设置：所有离散控件点击后直接 `invoke`，没有 Apply 按钮；自定义 DPI 输入按 Enter 或移出输入卡后提交；写入期间禁用控件并显示“应用中…”，失败时回滚该控件的乐观选择。成功/失败只用顶部 banner 反馈；页面不显示最近写入模块，也不显示右上角“选择即可生效”提示。Controller 仍只接受单飞 invoke；新数据到达时仅在用户未编辑自定义 DPI 草稿的情况下同步输入框。
- 设备详情布局：`DeviceHero` 用两栏卡片（移动端单列）展示 218px 产品图 lightbox、`设备详情` overline、真实名称 `名称(末两段 MAC)`，以及一个 2×2 的 `.ms-facts` 网格：连接方式、电量、MAC / 序列号、固件版本四项同级。电量只显示四舍五入后的整数百分比（如 98%，120 按 100% 显示），不显示电压、小数、电量条或额外低电量文案；低电量时仅百分比颜色用 warning token。型号、当前 DPI 和当前回报率不在设备详情区重复展示（它们在各自设置卡中显示）。`isSettableDevice` 过滤 `deviceType=dongle` 接收器条目并隐藏识别中的空条目；初始选择优先第一个有控件的设备，防止先落到 T8 这类无控件的键盘。
- 滚动：`.ms-root` 使用 `height:100%; max-height:100vh; overflow-y:auto`，因此主面板/设置页在窗口较小时由页面自身滚动（对应参考插件 `dsh-mouse-panel { height:100%; overflow:hidden auto; }` 的做法），不再被宿主裁切。
- 电量百分比：`lib/battery.js` 移植 MD-FastAPI `api/v5/app/config/tools.py::get_battery_level` 的规则：AM60（1042）22 点 LUT；干电池型号列表（M110/1001/1004/1007/1008/1010/1040/1038/1041/1027/1030/1039）；键盘（3007/3009）；特殊鼠标（1031/1044）；其余使用标准曲线；5000 mV 充电中按接口约定返回 120。`summarizeDevice` 输出 `batteryPercent`（API 语义保留），`lowBattery` 按 ≤20% 计算；UI 只显示整数百分比（120 按 100%）。测试 `scripts/test-battery.mjs` 对齐 MD-FastAPI 的 22 点锚点、插值、钳位、充电/无效值及其他型号类别。
- Client 源在 `src/client/`：`view.jsx`（DeviceHero/DPI/回报率/灯光）、`controller.js`（可见性激活、enter/state/invoke/leave、busy guard、错误状态）、`i18n.js`（`zh`/`en` 字典）、`icon.jsx`。`dist/client.js` 已预构建并随包发布，普通用户无需 `npm install` 或构建。

## 7. 尚未验证 / 边界

- Windows x64 运行期（二进制已交叉编译，符号导出已验证，但无法在本机运行 Windows Node/Electron）。
- macOS x86_64 运行期（addon 已是 universal，设备 dylib 为 x86_64 thin，未在 Intel 进程执行）。
- SHOWCOME/PK200 等真机设备；T8 背光、M520 索引色、语音灯光/离线灯、LED 亮度的可视化控制尚未进入界面（仍由工具参数处理）。
- `set_dpi` 之后同连接快照不更新的 AM50 延迟是设备/SDK 行为，不是本桥的缓存；可重新连接验证。
- **真实 UI 点击写入仍未完成端到端验证**：Orca 后台 AX 元素点击在本机 Electron 页面返回 `unverified (suspected noop)`，坐标点击因窗口处于另一 Stage Manager 舞台被拒绝；`ui.invokeRequests` 仍为 0。`state()` 轮询、`enter/leave` 租约与页面切换已在真实页面验证；`invoke` 的 Host 映射由 `test-ui-remote.mjs` 覆盖，React 控件到 `controller.invoke` 的调用链由 `test-ui.mjs` 覆盖。真实窗口的视觉检查为 1718x987 暗色主题截图（Orca，0.3.1 详情布局）；`.ms-root` 已加独立滚动样式，但更小窗口、浅色主题和滚动到灯光卡底部尚未截图验证。
- DSH 插件详情页的图标/预览未在当前界面另行截图；已核对 locale 和 SVG 语法。
