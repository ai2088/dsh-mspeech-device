/**
 * @file mspeech_device_manager.h
 * @brief libmspeech_device_manager（mspeech-device-manager）C ABI：统一设备管理器。
 *
 * 本库在 create 时按 `MSPEECH_SDK_DIR` 环境变量（缺省 `./sdk/lib/mspeech`，
 * 兼容旧 `./python/dynamic_library` 与 `./dynamic_library`）下的
 * `macos`/`windows`/`linux` 子目录动态加载 libmspeech_ble /
 * libmspeech_usb / libmspeech_pcm / libmspeech_framework / libmspeech_usb_manager
 * 五个兄弟库，对外提供扫描、连接、握手、属性读写、OTA 等一体化接口；
 * 业务侧只需持有本库句柄。
 *
 * 返回值统一为 int32 错误码：0 成功，负值失败（见 mspeech_errors.h）；
 * 失败原因可通过 mspeech_dm_last_error() 读取。
 *
 * 会话标识（key）：BLE 会话为设备地址字符串；USB 为接收器/子设备标识，
 * 具体取值由回调 key 参数给出，不可自行假设格式。
 *
 * 线程模型：create 后内部持有核心线程与派发线程；所有接口可从任意线程调用，
 * 单条命令最多等待 2 秒（超时 MSPEECH_ERR_TIMEOUT(-12)）；回调均在派发线程触发，
 * data/key 指针仅在回调期间有效；可从回调内调用 destroy()（内部延迟 join）。
 *
 * 典型流程：
 *   create(cfg, cb, user, &handle) -> start()
 *   -> 回调 996/997（USB 设备）或事件 code=3（BLE 连接）建立会话
 *   -> 回调 fw 动作码 0x14 握手成功 / cb::DEVICE_INFO(1000) 就绪
 *   -> 属性读写 / refresh_device_info -> stop() -> destroy()
 */

#ifndef MSPEECH_DEVICE_MANAGER_H
#define MSPEECH_DEVICE_MANAGER_H

#include <stdint.h>

#include "mspeech_errors.h"

/* 回调 code 会复用 framework 的事件/动作/信息码，故引入其枚举定义；
 * 本库不导出 mspeech_framework_* 符号（framework 由本库运行时加载）。 */
#include "mspeech_framework.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief 不透明管理器句柄（由 mspeech_dm_create 创建）。
 */
typedef struct MSpeechDmHandle MSpeechDmHandle;

/**
 * @brief 统一事件回调。
 * @param code 事件码：framework 事件/动作/信息码（mspeech_framework.h），
 *             或设备管理器扩展码（mspeech_dm_event_code）。
 * @param data 负载指针，仅在本次回调期间有效；无负载时为 NULL。
 *             数值类 code 为 8 字节小端 int64；JSON/info 类为原始字节。
 * @param size 负载字节数。
 * @param key 会话标识（NUL 结尾），仅在本次回调期间有效。
 * @param command_id 可关联命令回执（录音起停 / `MSPEECH_FRAMEWORK_ACTION_SET_FTP_TRANSFER`
 *                   / 从机 OTA）对应的命令 id，用于把回执精确关联回发起该命令的会话；
 *                   `0` 表示无关联（老协议）。其余事件恒为 0。
 * @param user 创建时传入的 user_data。
 */
typedef void (*MspeechDmCallback)(int32_t code, const uint8_t *data, int32_t size, const char *key,
                                  uint32_t command_id, void *user);

/**
 * @brief 设备管理器扩展回调码（与 framework 码共用同一 code 空间）。
 */
typedef enum mspeech_dm_event_code {
    /** USB 链路回收（当前实现未上抛） */
    MSPEECH_DM_EVENT_USB_UNINIT = 994,
    /** USB 接收器热插拔（key 为接收器标识） */
    MSPEECH_DM_EVENT_USB_HOTPLUG = 995,
    /** 单联 USB 子设备上线 */
    MSPEECH_DM_EVENT_DEVICE_SINGLE = 996,
    /** 多联 USB 子设备上线 */
    MSPEECH_DM_EVENT_DEVICE_MULTI = 997,
    /** 录音通道重置（当前实现未上抛） */
    MSPEECH_DM_EVENT_RECORD_RESET = 998,
    /** USB 链路失败（当前实现未上抛） */
    MSPEECH_DM_EVENT_USB_FAIL = 999,
    /** 会话就绪/设备信息刷新通知，负载为 8 字节小端值 */
    MSPEECH_DM_EVENT_DEVICE_INFO = 1000,
    /** t1 子设备热插拔（key 为接收器标识） */
    MSPEECH_DM_EVENT_DEVICE_HOTPLUG = 1001,
    /** 录音 PCM 数据，负载为音频帧字节 */
    MSPEECH_DM_EVENT_PCM_DATA = 1002,
    /** 原始链路数据（当前实现未上抛） */
    MSPEECH_DM_EVENT_RAW_DATA = 1003,
    /** BLE 扫描到设备（当前实现静默忽略，不上抛） */
    MSPEECH_DM_EVENT_BLE_FOUND = 1004,
    /** BLE 收到数据（当前实现未上抛） */
    MSPEECH_DM_EVENT_BLE_READ = 1005,
    /** BLE 写入完成（当前实现未上抛） */
    MSPEECH_DM_EVENT_BLE_WRITE = 1006,
    /** BLE 设备移除（含回连窗口结束） */
    MSPEECH_DM_EVENT_BLE_REMOVED = 1007,
    /** BLE 已连接（当前实现未上抛） */
    MSPEECH_DM_EVENT_BLE_CONNECTED = 1008,
    /** 重启 USB 扫描（当前实现未上抛） */
    MSPEECH_DM_EVENT_RESTART_USB_SCAN = 1009,
    /** 子设备断开（USB 接收器上报），负载为 JSON 字节 */
    MSPEECH_DM_EVENT_DISCONNECT = 0x43
} mspeech_dm_event_code;

/**
 * @brief 设备管理器配置（create 时可传 NULL 使用默认值）。
 */
typedef struct MspeechDmConfig {
    /** BLE 设备名白名单，多个以 '|' 分隔；NULL 表示默认（渠道名单）。Windows 上
     *  外部与渠道名单均为空时不上报/不自动连接任何 BLE 设备。 */
    const char *device_names;
    /** 非 0 时仅扫描系统已配对 BLE 设备（当前仅 Windows 生效）。 */
    int32_t paired_only;
    /** 非 0 时启用 USB 链路。 */
    int32_t enable_usb;
    /** 非 0 时启用 BLE 链路。 */
    int32_t enable_ble;
    /** USB 扫描间隔（毫秒）；0 表示默认 5000ms。 */
    uint32_t usb_scan_interval_ms;
    /** 标志位：bit0 = auto_connect（默认开启）。 */
    uint32_t flags;
} MspeechDmConfig;

/**
 * @brief 返回 ABI 版本号。
 * @return 固定返回 2（ABI 2 起回调带 `command_id`、start/stop_record 返回 command_id）。
 */
int32_t mspeech_dm_abi_version(void);

/**
 * @brief 返回构建/渠道信息 JSON（无需 handle，可在 create 之前调用）。
 *
 * 形如：
 * ```json
 * {"channel":"mspeech","channel_name":"MSpeech","version":"0.1.0",
 *  "build_channel":"mspeech","build_version":"0.1.0",
 *  "usb":{"vendor_id":9344,"product_id":26264,"product_ids":[26264]},
 *  "ble":{"device_names":[]},
 *  "cloud":{"uc_base_url":"https://uc.madaogo.com",
 *           "chatapi_base_url":"https://chatapi.madaogo.com"},
 *  "overridden_by_env":false}
 * ```
 *
 * `usb.product_ids` 为渠道 USB 扫描 PID 列表（首项即 `product_id`，单值字段保留兼容；
 * 缺省配置单 PID 时为 `[product_id]`）。`cloud` 为当前渠道实际使用的云端域名
 * （showcome 为 `uc.ishowcome.com` / `chatapi.ishowcome.com`）。
 *
 * 渠道与版本由构建期 `MSPEECH_CHANNEL` / `MSPEECH_VERSION` 注入（渠道差异项见
 * 仓库根 `config/channels.json`）；运行期可用同名环境变量覆盖，此时 `channel`/`version`
 * 为有效值而 `build_*` 保持编译期取值，`overridden_by_env` 为 true。
 *
 * @param out 输出缓冲区；不可为 NULL。
 * @param size 缓冲区字节数；不足返回 MSPEECH_ERR_BUFFER_TOO_SMALL(-25)。
 * @return 0 成功，其它为错误码。
 */
int32_t mspeech_dm_build_info_json(char *out, uint32_t size);

/**
 * @brief 加载五库并创建管理器。
 *
 * @param cfg 配置，可为 NULL（使用默认配置）。
 * @param cb 事件回调，可为 NULL。
 * @param user 透传给回调的用户上下文，destroy 前必须保持有效。
 * @param out 输出句柄；失败时写入 NULL。
 * @return 0 成功；MSPEECH_ERR_INVALID_PARAMETER(-13) out 为空或配置非法；
 *         MSPEECH_ERR_NOT_INITIALIZED(-16) 兄弟库缺失或加载失败。
 */
int32_t mspeech_dm_create(const MspeechDmConfig *cfg, MspeechDmCallback cb, void *user,
                          MSpeechDmHandle **out);

/**
 * @brief 启动：开始扫描并按配置自动连接/握手/鉴权/刷新。
 *
 * stop 之后可再次调用重新启用。
 *
 * @return 0 成功；负错误码见头文件约定。
 */
int32_t mspeech_dm_start(MSpeechDmHandle *handle);

/**
 * @brief 停止扫描、断开全部会话并清空缓存（幂等）。
 *
 * 句柄仍可再次 start；内部线程只在 destroy 时关闭。
 *
 * @return 0 成功；负错误码见头文件约定。
 */
int32_t mspeech_dm_stop(MSpeechDmHandle *handle);

/**
 * @brief 释放句柄（停线程并释放内存）。
 *
 * 单次调用：同一指针不可重复 destroy；可从派发线程回调内调用（内部延迟 join）。
 *
 * @return 0 成功；MSPEECH_ERR_INVALID_HANDLE(-20) 句柄为 NULL。
 */
int32_t mspeech_dm_destroy(MSpeechDmHandle *handle);

/**
 * @brief 主动连接指定会话（BLE 重连 / t2 子设备经接收器 / t1 子设备触发 USB 扫描）。
 * @param key 会话标识（NUL 结尾），不可为 NULL。
 * @return 0 成功；MSPEECH_ERR_DEVICE_KEY_NOT_FOUND(-22) key 未知。
 */
int32_t mspeech_dm_connect(MSpeechDmHandle *handle, const char *key);

/**
 * @brief 主动断开指定会话（不删除接收器配对信息）。
 * @param key 会话标识（NUL 结尾），不可为 NULL。
 * @return 0 成功；MSPEECH_ERR_DEVICE_KEY_NOT_FOUND(-22) key 未知。
 */
int32_t mspeech_dm_disconnect(MSpeechDmHandle *handle, const char *key);

/**
 * @brief 返回当前会话数。
 * @return 会话数（>=0）；负错误码见头文件约定。
 */
int32_t mspeech_dm_device_count(MSpeechDmHandle *handle);

/**
 * @brief 请求串行刷新会话信息（仅 Ready 会话；繁忙时 latest-wins）。
 * @param key 会话标识（NUL 结尾），不可为 NULL。
 * @return 0 成功；MSPEECH_ERR_DEVICE_KEY_NOT_FOUND(-22) key 未知；
 *         MSPEECH_ERR_NOT_CONNECTED(-27) 会话未就绪。
 */
int32_t mspeech_dm_refresh_device_info(MSpeechDmHandle *handle, const char *key);

/**
 * @brief 读取指定会话的快照 JSON。
 * @param key 会话标识（NUL 结尾），不可为 NULL。
 * @param buf 输出缓冲（UTF-8 JSON + NUL）。
 * @param len 缓冲字节数。
 * @return 0 成功；MSPEECH_ERR_DEVICE_KEY_NOT_FOUND(-22) key 未知；
 *         MSPEECH_ERR_NOT_CONNECTED(-27) 会话未就绪；
 *         MSPEECH_ERR_BUFFER_TOO_SMALL(-25) 缓冲不足。
 */
int32_t mspeech_dm_get_device_info_json(MSpeechDmHandle *handle, const char *key, char *buf,
                                        int32_t len);

/**
 * @brief 读取全部会话快照 JSON（`{key: snapshot}`）。
 * @param buf 输出缓冲（UTF-8 JSON + NUL）。
 * @param len 缓冲字节数。
 * @return 0 成功；MSPEECH_ERR_BUFFER_TOO_SMALL(-25) 缓冲不足。
 */
int32_t mspeech_dm_list_devices_json(MSpeechDmHandle *handle, char *buf, int32_t len);

/**
 * @brief 进程级全部设备快照 JSON `{key: {product_no?, mac?}}`（无 handle）。
 *
 * 跨库读取：设备会话缓存到 product_no/mac 时写入，会话移除时删除；
 * 供云端能力库（voice/translator）组装 serial_no 使用。
 * @param buf 输出缓冲（NUL 结尾 UTF-8）。
 * @param len 缓冲字节数；不足返回 MSPEECH_ERR_BUFFER_TOO_SMALL(-25)。
 */
int32_t mspeech_dm_get_all_devices_json(char *buf, int32_t len);

/**
 * @brief 读取缓存的自定义按键回包 JSON（11 字节数组）。
 * @param key 会话标识（NUL 结尾），不可为 NULL。
 * @param index 按键索引。
 * @param buf 输出缓冲。
 * @param len 缓冲字节数。
 * @return 0 成功；MSPEECH_ERR_DEVICE_KEY_NOT_FOUND(-22) key 未知或缓存缺失；
 *         MSPEECH_ERR_BUFFER_TOO_SMALL(-25) 缓冲不足。
 */
int32_t mspeech_dm_get_custom_key(MSpeechDmHandle *handle, const char *key, uint8_t index,
                                  char *buf, int32_t len);

/**
 * @brief 读取最近一次错误文本（UTF-8，NUL 结尾）。
 * @param out 输出缓冲；size > 0 时不可为 NULL。
 * @param size 缓冲字节数。
 * @return 写入的字节数（不含结尾 NUL）。
 */
int32_t mspeech_dm_last_error(char *out, uint32_t size);

/* ============================ 整数属性读取 ============================ */
/* 以下接口读取缓存的整数属性：未就绪返回 MSPEECH_ERR_NOT_CONNECTED(-27)，
 * 字段缺失返回 MSPEECH_ERR_DEVICE_KEY_NOT_FOUND(-22)。 */

/** @brief 读取电量。 */
int32_t mspeech_dm_get_battery(MSpeechDmHandle *handle, const char *key, int64_t *out);
/** @brief 读取 DPI。 */
int32_t mspeech_dm_get_dpi(MSpeechDmHandle *handle, const char *key, int64_t *out);
/** @brief 读取回报率。 */
int32_t mspeech_dm_get_polling_rate(MSpeechDmHandle *handle, const char *key, int64_t *out);
/** @brief 读取工作模式。 */
int32_t mspeech_dm_get_work_mode(MSpeechDmHandle *handle, const char *key, int64_t *out);

/**
 * @brief 主动查询工作模式（1035/1042 切换演示笔/鼠标后同步缓存）。
 *
 * 回包经 `INFO_MOUSE_WORK_MODE` 更新设备快照，不阻塞等待结果。
 */
int32_t mspeech_dm_request_work_mode(MSpeechDmHandle *handle, const char *key);
/** @brief 读取翻页模式。 */
int32_t mspeech_dm_get_flip_page(MSpeechDmHandle *handle, const char *key, int64_t *out);
/** @brief 读取激光模式。 */
int32_t mspeech_dm_get_laser_mode(MSpeechDmHandle *handle, const char *key, int64_t *out);
/** @brief 读取 LED 亮度。 */
int32_t mspeech_dm_get_led_intensity(MSpeechDmHandle *handle, const char *key, int64_t *out);
/** @brief 读取触控板灵敏度。 */
int32_t mspeech_dm_get_touchpad_sensitivity(MSpeechDmHandle *handle, const char *key, int64_t *out);

/* ============================ u32 属性设置 ============================ */

/** @brief 设置 DPI。 */
int32_t mspeech_dm_set_dpi(MSpeechDmHandle *handle, const char *key, uint32_t value);
/** @brief 设置回报率。 */
int32_t mspeech_dm_set_polling_rate(MSpeechDmHandle *handle, const char *key, uint32_t value);
/** @brief 设置休眠时间。 */
int32_t mspeech_dm_set_sleep_time(MSpeechDmHandle *handle, const char *key, uint32_t value);
/** @brief 设置翻页模式。 */
int32_t mspeech_dm_set_flip_page(MSpeechDmHandle *handle, const char *key, uint32_t value);
/** @brief 设置激光模式。 */
int32_t mspeech_dm_set_laser_mode(MSpeechDmHandle *handle, const char *key, uint32_t value);
/** @brief 设置滚轮模式。 */
int32_t mspeech_dm_set_wheel_mode(MSpeechDmHandle *handle, const char *key, uint32_t value);
/** @brief 设置触控板灵敏度。 */
int32_t mspeech_dm_set_touchpad_sensitivity(MSpeechDmHandle *handle, const char *key,
                                            uint32_t value);
/** @brief 设置 UTC 时间戳。 */
int32_t mspeech_dm_set_utc_timestamp(MSpeechDmHandle *handle, const char *key, uint32_t value);

/* ============================ (index, value) 属性设置 ============================ */

/** @brief 设置 LED 亮度。 */
int32_t mspeech_dm_set_led_intensity(MSpeechDmHandle *handle, const char *key, uint8_t index,
                                     uint8_t value);
/** @brief 设置 RGB 背光参数。 */
int32_t mspeech_dm_set_rgb_backlight_param(MSpeechDmHandle *handle, const char *key, uint8_t index,
                                           uint8_t value);

/* ============================ 复合参数命令 ============================ */

/**
 * @brief 设置 LED RGB。
 * @param key 会话标识（NUL 结尾），不可为 NULL。
 * @param led_type 灯效类型。
 * @param duration 每个颜色的间隔周期。
 * @param data RGB 数据；size > 0 时不可为 NULL。
 * @param size 数据字节数。
 */
int32_t mspeech_dm_set_led_rgb(MSpeechDmHandle *handle, const char *key, uint8_t led_type,
                               uint32_t duration, const uint8_t *data, uint32_t size);

/**
 * @brief 设置自定义按键。
 * @param key 会话标识（NUL 结尾），不可为 NULL。
 * @param custom_type 1 标准按键 / 2 自定义按键。
 * @param key_index 按键索引。
 * @param key_type 0 normal key / 1 consume key。
 * @param data 按键协议数据；size > 0 时不可为 NULL。
 * @param size 数据字节数。
 */
int32_t mspeech_dm_set_custom_key(MSpeechDmHandle *handle, const char *key, uint8_t custom_type,
                                  uint8_t key_index, uint8_t key_type, const uint8_t *data,
                                  uint32_t size);

/**
 * @brief 写设备 MAC（ASCII 十六进制字符串，core 侧校验）。
 * @param key 会话标识（NUL 结尾），不可为 NULL。
 * @param mac MAC 字符串（NUL 结尾），不可为 NULL。
 */
int32_t mspeech_dm_write_device_mac(MSpeechDmHandle *handle, const char *key, const char *mac);

/* ============================ Agent / 任务屏（TK10 v0.4.4） ============================ */

/**
 * @brief 设置 Agent 模式（0x05 key 0x2D）。
 * @param key 会话标识（NUL 结尾），不可为 NULL。
 * @param index Agent 平台索引（0 普通 / 1 codex / 2 claude / 3 opencode / 10 千问 / 11 WorkBuddy / 12 豆包）。
 * @param model_name 模型名（NUL 结尾 UTF-8）；framework 内部转 UTF-16LE，不可为 NULL。
 */
int32_t mspeech_dm_set_agent_mode(MSpeechDmHandle *handle, const char *key, uint8_t index,
                                  const char *model_name);

/** @brief 查询 Agent 模式（0x06 key 0x2D；成功结果经 info 0x30 回调）。 */
int32_t mspeech_dm_get_agent_mode(MSpeechDmHandle *handle, const char *key);

/** @brief 清空任务屏（0x05 key 0x2E Type 0x00）。 */
int32_t mspeech_dm_set_task_status_clear(MSpeechDmHandle *handle, const char *key);

/**
 * @brief 上报任务屏全量快照（0x05 key 0x2E Type 0x01）。
 * @param overflow 溢出计数。
 * @param tasks 任务数组，每条 5 字节 [state, token(小端 u32)]；count > 0 时不可为 NULL。
 * @param count 任务条数，最多取 12 条。
 */
int32_t mspeech_dm_set_task_status_snapshot(MSpeechDmHandle *handle, const char *key,
                                            uint16_t overflow, const uint8_t *tasks,
                                            uint32_t count);

/** @brief 更新单条任务状态（0x05 key 0x2E Type 0x02）。 */
int32_t mspeech_dm_set_task_status_state_set(MSpeechDmHandle *handle, const char *key,
                                             uint32_t token, uint8_t state);

/* ============================ 录音 / OTA ============================ */

/**
 * @brief 开始录音（音频经 MSPEECH_DM_EVENT_PCM_DATA(1002) 上报）。
 * @return `>= 1` 本次命令的 command_id（与回调里的 command_id 对应）；
 *         `0` 老协议（不可关联）；`< 0` 错误码。
 */
int32_t mspeech_dm_start_record(MSpeechDmHandle *handle, const char *key);
/**
 * @brief 停止录音。
 * @return 语义同 mspeech_dm_start_record。
 */
int32_t mspeech_dm_stop_record(MSpeechDmHandle *handle, const char *key);
/** @brief 结束设备 OTA（value 由核心按结果决定）。 */
int32_t mspeech_dm_end_ota(MSpeechDmHandle *handle, const char *key);
/**
 * @brief 设置设备未同步文件数。
 * @param count 文件数（u32）。
 * @return 0 成功；结果经回调码 0x9E（value = err_code）异步上报。
 */
int32_t mspeech_dm_set_unsynced_file_count(MSpeechDmHandle *handle, const char *key, uint32_t count);
/** @brief 结束接收器 OTA。 */
int32_t mspeech_dm_end_receiver_ota(MSpeechDmHandle *handle, const char *key);

/**
 * @brief 读取固件文件并启动设备 OTA（版本从文件名解析）。
 * @param path 固件文件路径（NUL 结尾），不可为 NULL。
 */
int32_t mspeech_dm_start_ota(MSpeechDmHandle *handle, const char *key, const char *path);

/**
 * @brief 读取固件文件并启动接收器 OTA（版本从文件名解析）。
 * @param path 固件文件路径（NUL 结尾），不可为 NULL。
 */
int32_t mspeech_dm_start_receiver_ota(MSpeechDmHandle *handle, const char *key, const char *path);

/* ============================ 多联接收器操作 ============================ */

/**
 * @brief t2 接收器广播扫描子设备（mac6 为保留形参）。
 * @param mac6 6 字节保留值，不可为 NULL。
 * @param timer_ms 扫描时长（毫秒）。
 * @param rssi 扫描距离阈值（dB）。
 */
int32_t mspeech_dm_scan_dongle_device(MSpeechDmHandle *handle, const char *key, const uint8_t *mac6,
                                      uint32_t timer_ms, uint8_t rssi);

/**
 * @brief t2 接收器连接指定子设备。
 * @param mac6 子设备 MAC，6 字节，不可为 NULL。
 */
int32_t mspeech_dm_connect_dongle_device(MSpeechDmHandle *handle, const char *key,
                                         const uint8_t *mac6);

/**
 * @brief t2 接收器移除指定子设备。
 * @param mac6 子设备 MAC，6 字节，不可为 NULL。
 */
int32_t mspeech_dm_remove_dongle_device(MSpeechDmHandle *handle, const char *key,
                                        const uint8_t *mac6);

/**
 * @brief t2 接收器查询已配对/已连接子设备（结果经 CONNECTED 事件回放）。
 */
int32_t mspeech_dm_request_connected_devices(MSpeechDmHandle *handle, const char *key);

/**
 * @brief t2 接收器一键清空全部配对信息（透传 usb_manager `RESET_DEVICE`）。
 *
 * 与逐个 `mspeech_dm_remove_dongle_device` 不同，本接口不依赖子设备 mac：
 * 接收器会解除全部已配对设备（含当前离线、不在设备列表中的设备）。调用成功后
 * 该接收器的子会话立即在本地清空，不等待接收器回报 DISCONNECT。
 *
 * @param key 接收器会话标识（NUL 结尾），须为多联（t2）接收器，不可为 NULL。
 */
int32_t mspeech_dm_reset_dongle_device(MSpeechDmHandle *handle, const char *key);

/* ============================ 快传（FTP 热点 / WiFi 凭证） ============================ */

/**
 * @brief 通知设备开启/关闭 FTP 热点（文件快传用）。
 *
 * 仅对 Ready 会话的设备协议 framework 下发；t1/t3 接收器本体命令返回
 * MSPEECH_ERR_UNSUPPORTED(-26)。
 *
 * @param handle 由 mspeech_dm_create 创建的句柄，不可为 NULL。
 * @param key 会话标识（NUL 结尾），不可为 NULL。
 * @param enable 0 关闭 / 1 开启；其余值返回 MSPEECH_ERR_INVALID_PARAMETER(-13)。
 * @return 0 成功；MSPEECH_ERR_INVALID_HANDLE(-20) 句柄无效；
 *         MSPEECH_ERR_INVALID_PARAMETER(-13) 参数非法；
 *         MSPEECH_ERR_DEVICE_KEY_NOT_FOUND(-22) key 未知；
 *         MSPEECH_ERR_UNSUPPORTED(-26) 会话类型不支持（如接收器本体）；
 *         MSPEECH_ERR_NOT_CONNECTED(-27) 会话未就绪。
 */
int32_t mspeech_dm_set_ftp_transfer(MSpeechDmHandle *handle, const char *key, int32_t enable);

/**
 * @brief 通知设备开启/关闭 FTP 热点，并返回本次 0x9C 命令的 command_id。
 *
 * 与 mspeech_dm_set_ftp_transfer 相同的下发语义；宿主可把返回的 id 传给
 * mspeech_transfer_notify_device_action_correlated()，拒绝其它会话的迟到 ACK。
 *
 * @param handle 由 mspeech_dm_create 创建的句柄，不可为 NULL。
 * @param key 会话标识（NUL 结尾），不可为 NULL。
 * @param enable 0 关闭 / 1 开启。
 * @return > 0 本次 command_id；0 老协议/无关联；负值为错误码（同
 *         mspeech_dm_set_ftp_transfer）。
 */
int32_t mspeech_dm_set_ftp_transfer_with_id(MSpeechDmHandle *handle, const char *key,
                                            int32_t enable);

/**
 * @brief 查询设备快传功能未同步的文件数。
 *
 * 命令异步下发；结果经 `mspeech_dm_get_device_info_json()` 快照字段
 * `unsynced_file_count` 暴露，同时以 framework action 0x9D 上抛。
 *
 * @param handle 由 mspeech_dm_create 创建的句柄，不可为 NULL。
 * @param key 会话标识（NUL 结尾），不可为 NULL。
 * @return 0 已提交；MSPEECH_ERR_INVALID_HANDLE(-20) 句柄无效；
 *         MSPEECH_ERR_INVALID_PARAMETER(-13) 参数非法；
 *         MSPEECH_ERR_DEVICE_KEY_NOT_FOUND(-22) key 未知；
 *         MSPEECH_ERR_UNSUPPORTED(-26) 会话类型不支持（如接收器本体）；
 *         MSPEECH_ERR_NOT_CONNECTED(-27) 会话未就绪。
 */
int32_t mspeech_dm_get_unsynced_file_count(MSpeechDmHandle *handle, const char *key);

/**
 * @brief 读取设备 WiFi 凭证（SSID 与密码分别写入调用方缓冲区）。
 *
 * 凭证由 framework 本地计算，不是设备回包；SSID/密码均为 UTF-8 + NUL 结尾。
 * 两块缓冲先整体校验容量、后写入：任一块放不下（含结尾 NUL）即返回
 * MSPEECH_ERR_BUFFER_TOO_SMALL(-25)，且**两块缓冲均不写入**。
 *
 * @param handle 由 mspeech_dm_create 创建的句柄，不可为 NULL。
 * @param key 会话标识（NUL 结尾），不可为 NULL。
 * @param out_ssid SSID 输出缓冲；ssid_len > 0 时不可为 NULL。
 * @param ssid_len SSID 缓冲字节数（含结尾 NUL）；为 0 时返回 -25。
 * @param out_pwd 密码输出缓冲；pwd_len > 0 时不可为 NULL。
 * @param pwd_len 密码缓冲字节数（含结尾 NUL）；为 0 时返回 -25。
 * @return 0 成功；MSPEECH_ERR_INVALID_HANDLE(-20) 句柄无效；
 *         MSPEECH_ERR_INVALID_PARAMETER(-13) 参数非法（NULL key/负长度/
 *         NULL 缓冲但声明了容量）；
 *         MSPEECH_ERR_DEVICE_KEY_NOT_FOUND(-22) key 未知；
 *         MSPEECH_ERR_BUFFER_TOO_SMALL(-25) 任一缓冲不足（零写入）；
 *         MSPEECH_ERR_UNSUPPORTED(-26) 会话类型不支持（如接收器本体）或凭证不可用；
 *         MSPEECH_ERR_NOT_CONNECTED(-27) 会话未就绪；设备超时等框架内部错误亦折叠为 -26。
 */
int32_t mspeech_dm_get_wifi_credentials(MSpeechDmHandle *handle, const char *key, char *out_ssid,
                                        int32_t ssid_len, char *out_pwd, int32_t pwd_len);

int32_t mspeech_dm_request_slave_versions(MSpeechDmHandle *handle, const char *key);
int32_t mspeech_dm_slave_ota_command(MSpeechDmHandle *handle, const char *key, uint8_t phase, const uint8_t *target6, const uint8_t *data, uint32_t size);
/* 释放从机 OTA 在途标记（start ACK 失败/超时后由宿主调用）；不发设备帧。 */
int32_t mspeech_dm_abort_slave_ota(MSpeechDmHandle *handle, const char *key);

#ifdef __cplusplus
}
#endif

#endif /* MSPEECH_DEVICE_MANAGER_H */
