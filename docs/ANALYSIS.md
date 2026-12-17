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
- 高层的 `set_light` 和 `set_backlight` 按 Assistant5 的底层参数规则做了转换，但 `set_dpi` 等 u32 设置保持原始值，不做权限/型号 quirk 校验；
- 设备快照不经过 `map_device_snapshot` 的 UI 映射；summary 只选取主要字段，`get` 返回原始 SDK 快照。

## 3. 本插件的桥接设计

- `native/src/addon.cpp` 是 Node-API 原生扩展。
  - 从宿主进程运行期解析 `napi_*` 符号（`dlsym(RTLD_DEFAULT)` / `GetProcAddress(GetModuleHandle(NULL))`）；不链接 `node.lib`，因此 macOS 可以做一个 universal 二进制，Windows 可交叉编译而不依赖 node.exe 延迟加载。
  - `open(options)`：定位 `<sdkRoot>/<平台>/<动态库>`；记录并设置 `MSPEECH_SDK_DIR`、`MSPEECH_CHANNEL`；`dlopen`/`LoadLibraryExW`；解析所需符号（缺少符号时列出清单）；校验 ABI=2；读取 `build_info`；`mspeech_dm_create`；`mspeech_dm_start`。
  - 设备回调 `onDmEvent`：只把事件复制到 C++ 环形缓冲，不跨线程调用 JS。`status()` 显示最近 12 条事件、总计数和最近事件时间，便于诊断连接状态。
  - 设备读取：JSON 缓冲从 8 KiB 开始，遇 `-25` 指数扩大到 4 MiB；写入：u32、u8 对、RGB 字节数组的严格范围检查由 C++/JS 双重校验。
  - `close()`：`stop` → `destroy` → `dlclose`/`FreeLibrary` → 恢复环境；记录 `stopCode`、`destroyCode`、`handleReleased`、`unloaded`、`stillLoaded`、`fullyUnloaded`。`close()` 幂等。若 `destroy` 或平台卸载 API 失败，不会强卸/丢引用，并报告未完全关闭。
- `lib/service.js`：配置校验、单设备选择（key / MAC / 型号）、等待会话与初始快照、写操作语义、tracking `recentWrites`。
  - **connect/disconnect**：SDK 的 `list_devices_json` 只返回 Ready 会话，因此这两个动作显式传 `device` 时只把它当作已知 key 直接交给 `mspeech_dm_connect` / `mspeech_dm_disconnect`；若该 key 恰好在 Ready 列表里，也会先解析 MAC/型号别名。省略 `device` 时仍要求恰好一台 Ready 设备。注意：这只是把非 Ready key 也交给 SDK 决定，**并不意味着 SDK 一定能重连**；实测 AM50 BLE 在 `disconnect` 后 `connect` 返回 `-22`（见验证记录），重新扫描需禁用再启用插件或重启 DSH。
- `lib/tool.js`：`mspeech_device` 工具定义、参数检查、把各 action 分派到同一 service。
- `index.js`：`ctx.effect` 安装期间 `service.start()`；cleanup 与 `process` exit 钩子调用 `service.dispose()`。不要在该进程内再实例化第二个 `DeviceService`（addon 的 `ALREADY_OPEN` 会阻止单进程双 BLE 实例）。
- `lib/ui-protocol.js` / `lib/ui-remote.js`：面向界面的两个 Typert Remote 方法 `state()`、`invoke(request)`。`state` 只读快照与 `recentWrites`；`invoke` 通过白名单 action 调用同一个 `DeviceService`，不新增第二个句柄。`ui.*Requests` 计数写入 `mspeech_device status`，用于确认界面确实在调用 Host。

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

环境：macOS arm64，DSH `0.3.0-rc.3`，Electron Node `v24.22.3`；独立脚本使用 Node `v22.17.1`。

1. **独立桥测试**：`node scripts/test-addon.mjs --channel mspeech --wait 4000` 通过；打开后 `open=true`、`handleHeld=true`、`libraryLoaded=true`、ABI=2；关闭后 `open=false`、`handleHeld=false`、`libraryLoaded=false`、`lastClose.ok=true`、`destroyCode=0`、`handleReleased=true`、`unloaded=true`；同进程再次 open/close 成功；删除后再调 close 返回 `alreadyClosed=true`。
2. **真实设备（第一次打开，channel=mspeech）**：1 秒内发现 BLE AM50 Pro，key `会话 key`，型号 `1044`，MAC `ff:49:05:6f:e9:ff`，版本 `1.1.1.9`；`get` 读到 DPI 2100、回报率 125、电池 3724 mV、theme light_effect=3、rgb=[0,255,255]、brightness=255。`showcome` 频道下没有发现该设备（符合其 BLE 白名单不含 AM50 的配置）。
3. **DPI 写入实测**：`setDpi(key,1600)` 返回 `ok`；同一个打开的连接内 `get` 仍显示 2100（SDK 缓存未确认）；关闭并重新打开后初始快照读到 1600；随后 `setDpi(key,2100)` 恢复，并在当前重新打开的 DSH 插件快照里读到 2100。测试把设置恢复到了原值。
4. **DSH 内工具**：`mspeech_device` 已出现在 `cordis_inspect Tool.listTools`；通过实际 DSH 工具调用 `status` → `list` → `get` → `set_dpi(2100)` 均成功；`status.session` 当前 `deviceCount=1`、`handleHeld=true`。
5. **DSH 插件生命周期**：用 `plugin_manager set_plugin target=include:mspeech-device enabled=false` 禁用后重新启用；重新启用后的工具 `status` 显示 `lifecycle=active`，`lastClose` 为 `ok=true, stopCode=0, destroyCode=0, handleReleased=true, unloaded=true`，并重新发现设备，说明旧句柄/单例被正确清理，没有 `ALREADY_OPEN`。
6. **macOS 卸载观察**：在独立测试里，`dlclose` 返回成功，`handleHeld`/`libraryLoaded` 都变 false，`lastClose.ok=true`、`handleReleased=true`，但 `libraryMapped=true`（`dlopen(RTLD_NOLOAD)` 仍能找到镜像）且 `lastClose.fullyUnloaded=false`；多次 open/close 仍成功。镜像为何仍可见（平台 dyld 行为、内部其它引用等）未定位；`stillLoaded` / `fullyUnloaded` 只报告这一事实，不能据此断言引用计数为零。Windows 的运行时行为未在真机验证。
7. **connect 边界（AM50 BLE）**：在 DSH 工具中先 `disconnect(device=会话 key)` 成功，`list` 返回 0 台；立即用同一 key 调用 `connect` 得到 SDK `-22 MSPEECH_ERR_DEVICE_KEY_NOT_FOUND`。禁用再启用插件后自动扫描重新连接（`deviceCount=1`、lifecycle=active）。因此工具、README 和错误提示不再把 `connect` 描述成任意已知 key 都能重新发现设备；`connect` 仅对管理器仍跟踪的 key 有意义。
8. **DSH *Client* 界面（真实运行中页面）**：`cordis_inspect Slots.listSubTree` 显示 `sidebar.panellist` 的 `mspeech-device-panel`、`settings.section` 的 `mspeech-device-settings`、`main` 的 `mspeech-device-panel` 均为 `active:true`。`mspeech_device action=status` 的 `ui.stateRequests` 在运行期间由 3 增长到 106，证明 Client bundle 不仅编译成功，而且正在通过 Typert Remote 调用 Host 的 `state()`（不是只做了静态 slot 注册）。此阶段 `ui.invokeRequests=0`，因为未通过真实鼠标点击面板。
9. **UI 自动化测试**：`node scripts/test-ui.mjs` 用 jsdom + React 19 渲染真实 `view.jsx`，验证 DPI 1600 预设→应用、回报率 500→应用、呼吸/单色灯光应用参数、错误提示、空设备状态、中英文切换以及控制器失败结果；`node scripts/test-ui-remote.mjs` 验证 Host `state/invoke` 的 action 映射、Zod 输入校验和失败结果。静态检查 `node --check dist/client.js` 通过，打包后的 client bundle 注册了 `apply`/`inject` 两个导出。

## 6. DSH 桌面端界面

参考 [SonicloudTech/dsh-sonicloud-device](https://github.com/SonicloudTech/dsh-sonicloud-device)（clone 时 `25e06d6`）的实现思路：

- `package.json` 的 `dsh.client.platform = 'web'` + `exports['./client']`，用 esbuild 把 React/Client 源打成 CJS 形态的 `dist/client.js`，外面包一层 `window.__ModuleLoader__.load({id, factory(require){...}})`；`react` 留给宿主的模块表。
- 客户端同时注册 `settings.section`（及同 id 的 `settings.section.icon`）和 `sidebar.panellist` + `main`（相同 key），用户既可以从侧边栏打开独立面板，也可以在设置里找到同一份界面。注册归子作用域持有，由插件卸载时的 `ui.dispose()`/`unmountRemote()` 清理。
- Host 使用 `TypertRemoteService`；`ctx.typert.register(TYPERT)` 注册描述符，客户端用 `ctx.remote.$mount(REMOTE)` 挂载后再 `ctx.inject(['remote.mspeechDevice','slots'], ...)` 使用命名空间。Host/Client 共享同一份 `DeviceService`，UI 不接触原生动态库或第二个设备管理器。
- Reference 用 stream/`watch` 推送状态并依赖 DSH 的 UI primitives；本插件为兼容 0.3.0-rc.3 和避免直接依赖会变的 Client 组件包，改为轮询 `state()`（2 s）和通用 `invoke(request)` 两个 Remote 方法，控件全部自绘并使用 `--dsw-alias-*` 主题 token。页面只覆盖最常用的 DPI、回报率和 AM50 灯光；其余仍由 `mspeech_device` 工具调用同一个 Host service。
- 型号能力按当前交付证据门控：AM50 Pro（1044）的预设来自 Assistant5 缓存权限表（DPI 800/1200/1600/3200；回报率 BLE 125、USB 125/500/1000/2000、有线 125/500/1000/2000/4000；灯效仅 1/3，UI 另提供 0=关闭）。未知型号不显示预设、不显示 `set_light` 控件，只保留自定义数值输入并提示可能被设备忽略；灯光卡提示改用原始工具，避免把 T8 背光误走 `set_light`。`touched` 草稿只在用户编辑时锁定，写入成功或外部读数变化后会重新同步（且编辑中的草稿不会被轮询覆盖）。
- Client 源在 `src/client/`：`view.jsx` 设备摘要、DPI/回报率数值卡、灯光卡、最近写入；`controller.js` 负责轮询、错误状态、并发 busy guard；`i18n.js` 注册 `zh`/`en` 字典；`icon.jsx` 提供资源内 SVG。`dist/client.js` 已预构建并随包发布，普通用户无需 `npm install` 或构建。

## 7. 尚未验证 / 边界

- Windows x64 运行期（二进制已交叉编译，符号导出已验证，但无法在本机运行 Windows Node/Electron）。
- macOS x86_64 运行期（addon 已是 universal，设备 dylib 为 x86_64 thin，未在 Intel 进程执行）。
- SHOWCOME 真实设备、T8 背光设备；`set_light`/`set_backlight`/`set_led_intensity` 的真机写入（当前只做了参数语义与编译路径核对）。
- `set_dpi` 之后同连接快照不更新的 AM50 延迟是设备/SDK 行为，不是本桥的缓存；可重新连接验证。
- DSH 的插件详情页/图标在当前环境没有浏览器控制工具，因此未截图；已核对 manifest 的资源导出、locale 和 SVG 语法，渲染外观等待用户启用后查看。
- 界面像素布局和真实鼠标点击路径尚未截图验证（CUA 在本机没有辅助功能/屏幕录制权限）。已验证真实 Client 的 slot 注册与 `state()` 轮询；`invoke` 的 Host 映射和 React 交互分别有测试，但没有在真实页面上点击按钮完成端到端写入。
