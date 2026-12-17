/**
 * @file mspeech_framework.h
 * @brief libmspeech_framework（mspeech-framework）C ABI：设备协议会话（握手、
 *        鉴权、属性读写、OTA、按键/事件上报）。
 *
 * 返回值统一为 int32 错误码：0 成功，负值失败（见 mspeech_errors.h）；
 * 失败原因可通过 mspeech_framework_last_error() 读取。
 *
 * 线程模型：每个句柄内部持有核心线程（协议状态机）与派发线程（回调上抛）。
 *   - 所有 mspeech_framework_* 接口可从任意线程调用（内部经通道串行化到核心线程，
 *     单条命令最多等待 2 秒，超时返回 MSPEECH_ERR_TIMEOUT(-12)）；
 *   - 回调均在派发线程触发；回调内不得让异常越过 C 边界；回调内可调用
 *     mspeech_framework_destroy()/close()（内部延迟 join，不会自锁）；
 *   - event/action 回调的 data 为 8 字节小端 int64；correlated action（录音起停/
 *     0x9C/从机 OTA）为 12 字节 = value(8) + command_id(4)；info 回调 data 为
 *     原始字节；audio 回调 data 为编码音频帧。所有指针仅在本次回调期间有效。
 *
 * 典型流程：
 *   create(config, &handle) -> append_data(rx) / handshake()
 *   -> event(0x03)/action(0x14) 回调揭示连接与握手结果，state() 查询会话状态
 *   -> 属性读写命令 -> destroy(handle)
 */

#ifndef MSPEECH_FRAMEWORK_H
#define MSPEECH_FRAMEWORK_H

#include <stdint.h>

#include "mspeech_errors.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief 不透明会话句柄（由 mspeech_framework_create 创建）。
 */
typedef struct MSpeechFrameworkHandle MSpeechFrameworkHandle;

/**
 * @brief 事件 / 动作 / 信息类回调。
 * @param code 事件码，取值见 mspeech_framework_event_type / action_type / info_type。
 * @param data 负载指针，仅在本次回调期间有效；无负载时为 NULL。
 * @param size 负载字节数；无负载时为 0。
 * @param user 创建时传入的 user_data。
 */
typedef void (*MspeechFrameworkCallback)(int32_t code, const uint8_t *data, int32_t size,
                                         void *user);

/**
 * @brief 音频数据回调。
 * @param audio_type 音频编码类型：1 PCM / 2 ICO / 3 Opus。
 * @param channel 声道号。
 * @param data 音频负载，仅在本次回调期间有效。
 * @param size 负载字节数。
 * @param user 创建时传入的 user_data。
 */
typedef void (*MspeechFrameworkAudioCallback)(int32_t audio_type, int32_t channel,
                                              const uint8_t *data, int32_t size, void *user);

/**
 * @brief 向设备写数据的回调（由上层把数据交给实际链路，如 USB/BLE 的写接口）。
 * @param data 待写数据，仅在本次回调期间有效。
 * @param size 数据字节数。
 * @param user 创建时传入的 user_data。
 * @return 忽略（当前实现不使用返回值）。
 */
typedef int32_t (*MspeechFrameworkWriteCallback)(const uint8_t *data, int32_t size, void *user);

/**
 * @brief 会话创建配置。
 *
 * 所有回调均为可选（NULL 表示不上报该类回调）；user_data 在 destroy 之前必须保持有效。
 */
typedef struct MspeechFrameworkConfig {
    /** 设备 MAC（可读十六进制字符串），NULL 表示空。 */
    const char *mac;
    /** 已知协议类型，-1 表示自动探测。 */
    int32_t known_protocol_type;
    /** 回调透传的用户上下文。 */
    void *user_data;
    /** 写数据回调（必填，否则会话无法发送任何数据）。 */
    MspeechFrameworkWriteCallback write_cb;
    /** 事件回调。 */
    MspeechFrameworkCallback event_cb;
    /** 动作/命令反馈回调。 */
    MspeechFrameworkCallback action_cb;
    /** 扩展信息回调。 */
    MspeechFrameworkCallback info_cb;
    /** 音频数据回调。 */
    MspeechFrameworkAudioCallback audio_cb;
} MspeechFrameworkConfig;

/**
 * @brief 会话状态（mspeech_framework_state 返回值）。
 */
typedef enum mspeech_framework_session_state {
    /** 空闲（尚未握手） */
    MSPEECH_FRAMEWORK_STATE_IDLE = 0,
    /** 协议探测中 */
    MSPEECH_FRAMEWORK_STATE_PROBING = 1,
    /** 鉴权中 */
    MSPEECH_FRAMEWORK_STATE_AUTHENTICATING = 2,
    /** 握手中 */
    MSPEECH_FRAMEWORK_STATE_HANDSHAKING = 3,
    /** 就绪（可收发属性/命令） */
    MSPEECH_FRAMEWORK_STATE_READY = 4,
    /** 协议不支持 */
    MSPEECH_FRAMEWORK_STATE_UNSUPPORTED = 5,
    /** 会话失败 */
    MSPEECH_FRAMEWORK_STATE_FAILED = 6
} mspeech_framework_session_state;

/**
 * @brief 握手失败原因（mspeech_framework_failure_reason 返回值）。
 *
 * 仅当会话状态为 MSPEECH_FRAMEWORK_STATE_FAILED 时有意义；NOT_READY 表示鉴权期
 * 设备反复回 ERR_UNKNOW（未配对/上电未就绪），上层不应继续重试。
 */
typedef enum mspeech_framework_failure_reason {
    /** 未失败（或失败原因未知） */
    MSPEECH_FRAMEWORK_FAILURE_NONE = 0,
    /** 设备未就绪/未配对（ERR_UNKNOW 反复出现） */
    MSPEECH_FRAMEWORK_FAILURE_NOT_READY = 1,
    /** 鉴权/握手回执超时 */
    MSPEECH_FRAMEWORK_FAILURE_TIMEOUT = 2,
    /** 握手回执明确失败（协议/固件拒绝） */
    MSPEECH_FRAMEWORK_FAILURE_PROTOCOL = 3
} mspeech_framework_failure_reason_code;

/**
 * @brief 设备事件码（event_cb 的 code）。data 为 8 字节小端 int64。
 */
typedef enum mspeech_framework_event_type {
    /** 设备离开 */
    MSPEECH_FRAMEWORK_EVENT_LEFT = 0x01,
    /** 设备到达 */
    MSPEECH_FRAMEWORK_EVENT_ARRIVED = 0x02,
    /** BLE 已连接 */
    MSPEECH_FRAMEWORK_EVENT_BLE_CONNECTED = 0x03,
    /** BLE 已断开 */
    MSPEECH_FRAMEWORK_EVENT_BLE_DISCONNECTED = 0x04,
    /** sincheck 事件 */
    MSPEECH_FRAMEWORK_EVENT_SINCHECK = 0x05,
    /** 按键按下（value 为按键索引） */
    MSPEECH_FRAMEWORK_EVENT_KEY_DOWN = 0x06,
    /** 按键抬起（value 为按键索引） */
    MSPEECH_FRAMEWORK_EVENT_KEY_UP = 0x07,
    /** 激光模式变化 */
    MSPEECH_FRAMEWORK_EVENT_LASER = 0x08,
    /** agent 按键事件（长事件 Type 4） */
    MSPEECH_FRAMEWORK_EVENT_AGENT_KEY = 0x09
} mspeech_framework_event_type;

/**
 * @brief 命令反馈码（action_cb 的 code）。data 为 8 字节小端 int64。
 */
typedef enum mspeech_framework_action_type {
    /** 电量 */
    MSPEECH_FRAMEWORK_ACTION_BATTERY = 0x11,
    /** 读取回报率/DPI 类反馈（历史编号） */
    MSPEECH_FRAMEWORK_ACTION_DPI = 0x12,
    /** 设置 DPI 反馈 */
    MSPEECH_FRAMEWORK_ACTION_SET_DPI = 0x13,
    /** 握手结果（1 成功 / 0 失败） */
    MSPEECH_FRAMEWORK_ACTION_HANDSHAKE = 0x14,
    /** 开始录音反馈 */
    MSPEECH_FRAMEWORK_ACTION_START_RECORD = 0x15,
    /** 停止录音反馈 */
    MSPEECH_FRAMEWORK_ACTION_STOP_RECORD = 0x16,
    /** 鉴权结果（1 成功 / 0 失败） */
    MSPEECH_FRAMEWORK_ACTION_AUTHENTICATION = 0x17,
    /** 设置 LED RGB 反馈 */
    MSPEECH_FRAMEWORK_ACTION_LED_RGB = 0x18,
    /** 震动设置反馈 */
    MSPEECH_FRAMEWORK_ACTION_VIBRATION = 0x19,
    /** 自定义按键反馈 */
    MSPEECH_FRAMEWORK_ACTION_CUSTOM_KEY = 0x1A,
    /** sincheck 反馈 */
    MSPEECH_FRAMEWORK_ACTION_SINCHECK = 0x1B,
    /** 开始 OTA 反馈 */
    MSPEECH_FRAMEWORK_ACTION_START_OTA = 0x1C,
    /** OTA 数据更新反馈 */
    MSPEECH_FRAMEWORK_ACTION_UPDATE_OTA = 0x1D,
    /** 结束 OTA 反馈 */
    MSPEECH_FRAMEWORK_ACTION_END_OTA = 0x1E,
    /** 设置回报率反馈 */
    MSPEECH_FRAMEWORK_ACTION_SET_POLLING_RATE = 0x1F,
    /** 读取回报率反馈 */
    MSPEECH_FRAMEWORK_ACTION_GET_POLLING_RATE = 0x40,
    /** 设置 LED 亮度反馈 */
    MSPEECH_FRAMEWORK_ACTION_SET_LED_INTENSITY = 0x41,
    /** 设置 RGB 背光参数反馈 */
    MSPEECH_FRAMEWORK_ACTION_SET_RGB_BACKLIGHT_PARAM = 0x42,
    /** 设置激光模式反馈 */
    MSPEECH_FRAMEWORK_ACTION_SET_LASER = 0x43,
    /** 设置滚轮模式反馈 */
    MSPEECH_FRAMEWORK_ACTION_SET_WHEEL = 0x44,
    /** 读取滚轮模式反馈 */
    MSPEECH_FRAMEWORK_ACTION_GET_WHEEL = 0x45,
    /** 播放提示音反馈 */
    MSPEECH_FRAMEWORK_ACTION_SET_PLAYER_PLAY = 0x46,
    /** 设置播放音量反馈 */
    MSPEECH_FRAMEWORK_ACTION_SET_PLAYER_VOLUME = 0x47,
    /** 设置心率/心跳时间反馈 */
    MSPEECH_FRAMEWORK_ACTION_SET_HEART_RATE_TIME = 0x48,
    /** 设置键盘自定义 RGB 反馈 */
    MSPEECH_FRAMEWORK_ACTION_SET_KEYBOARD_CUSTOM_RGB = 0x49,
    /** 设置翻页模式反馈 */
    MSPEECH_FRAMEWORK_ACTION_SET_FLIP_PAGE = 0x4A,
    /** 设置自适应调制反馈 */
    MSPEECH_FRAMEWORK_ACTION_SET_ADAPTIVE_MODULATION = 0x50,
    /** 读取自适应调制反馈 */
    MSPEECH_FRAMEWORK_ACTION_GET_ADAPTIVE_MODULATION = 0x51,
    /** 读取触控板灵敏度反馈 */
    MSPEECH_FRAMEWORK_ACTION_TOUCHPAD_SENSITIVITY = 0x52,
    /** 设置触控板灵敏度反馈 */
    MSPEECH_FRAMEWORK_ACTION_SET_TOUCHPAD_SENSITIVITY = 0x53,
    /** OTA 进度（0..100） */
    MSPEECH_FRAMEWORK_ACTION_OTA_PROGRESSBAR = 0x99,
    /** 写设备 MAC 反馈 */
    MSPEECH_FRAMEWORK_ACTION_WRITE_DEVICE_MACADDR = 0x9A,
    /** 设置 UTC 时间戳反馈 */
    MSPEECH_FRAMEWORK_ACTION_SET_UTC_TIMESTAMP = 0x9B,
    /** 设置 FTP 传输开关反馈 */
    MSPEECH_FRAMEWORK_ACTION_SET_FTP_TRANSFER = 0x9C,
    /** 读取未同步文件数反馈 */
    MSPEECH_FRAMEWORK_ACTION_GET_UNSYNCED_FILE_COUNT = 0x9D
} mspeech_framework_action_type;

/**
 * @brief 扩展信息码（info_cb 的 code）。data 为原始字节（长度以 size 为准）。
 */
typedef enum mspeech_framework_info_type {
    /** 设备版本 */
    MSPEECH_FRAMEWORK_INFO_DEVICE_VERSION = 0x21,
    /** 设备 MAC 地址 */
    MSPEECH_FRAMEWORK_INFO_DEVICE_MACADDR = 0x22,
    /** Dongle 版本 */
    MSPEECH_FRAMEWORK_INFO_DONGLE_VERSION = 0x23,
    /** Dongle MAC 地址 */
    MSPEECH_FRAMEWORK_INFO_DONGLE_MACADDR = 0x24,
    /** 设备产品系列号 */
    MSPEECH_FRAMEWORK_INFO_DEVICE_PRODUCTNO = 0x25,
    /** 协议版本 */
    MSPEECH_FRAMEWORK_INFO_PROTOCOL_VERSION = 0x26,
    /** Dongle 产品系列号 */
    MSPEECH_FRAMEWORK_INFO_DONGLE_PRODUCTNO = 0x27,
    /** 主题 */
    MSPEECH_FRAMEWORK_INFO_MOUSE_THEME = 0x28,
    /** 翻页模式 */
    MSPEECH_FRAMEWORK_INFO_MOUSE_FLIP_PAGE = 0x29,
    /** 字幕上屏状态 */
    MSPEECH_FRAMEWORK_INFO_MOUSE_SUBTITLE_STATUS = 0x2A,
    /** 工作模式（鼠标/激光笔） */
    MSPEECH_FRAMEWORK_INFO_MOUSE_WORK_MODE = 0x2B,
    /** 自定义按键参数 */
    MSPEECH_FRAMEWORK_INFO_MOUSE_CUSTOM_KEY = 0x2C,
    /** 连接类型 */
    MSPEECH_FRAMEWORK_INFO_MOUSE_CONNECTION_TYPE = 0x2D,
    /** LED 亮度 */
    MSPEECH_FRAMEWORK_INFO_GET_LED_INTENSITY = 0x2E,
    /** RGB 背光参数 */
    MSPEECH_FRAMEWORK_INFO_GET_RGB_BACKLIGHT_PARAM = 0x2F,
    /** agent 模式 */
    MSPEECH_FRAMEWORK_INFO_AGENT_MODE = 0x30,
    /** 滚轮模式 */
    MSPEECH_FRAMEWORK_INFO_GET_WHEEL = 0x50
} mspeech_framework_info_type;

/* ============================ 生命周期 ============================ */

/**
 * @brief 返回 ABI 版本号。
 * @return 固定返回 1。
 */
int32_t mspeech_framework_abi_version(void);

/**
 * @brief 创建会话（启动核心线程与派发线程）。
 *
 * @param config 配置，不可为 NULL（其中的 write_cb 为必填）。
 * @param out_handle 输出句柄；失败时写入 NULL。
 * @return 0 成功；MSPEECH_ERR_INVALID_PARAMETER(-13) 参数为空；
 *         MSPEECH_ERR_STRING_ERROR(-17) mac 非法 UTF-8。
 */
int32_t mspeech_framework_create(const MspeechFrameworkConfig *config,
                                 MSpeechFrameworkHandle **out_handle);

/**
 * @brief 释放会话句柄（停线程并释放内存）。
 *
 * 单次调用：同一指针不可重复 destroy；可从派发线程回调内调用（内部延迟 join）。
 *
 * @param handle create 返回的句柄。
 * @return 0 成功；MSPEECH_ERR_INVALID_HANDLE(-20) 句柄为 NULL。
 */
int32_t mspeech_framework_destroy(MSpeechFrameworkHandle *handle);

/**
 * @brief 请求停止核心线程（幂等），句柄仍可继续 destroy。
 * @param handle create 返回的句柄。
 * @return 0 成功（重复调用也返回 0）；MSPEECH_ERR_INVALID_HANDLE(-20) 句柄为 NULL；
 *         MSPEECH_ERR_NOT_INITIALIZED(-16) 会话已销毁。
 */
int32_t mspeech_framework_close(MSpeechFrameworkHandle *handle);

/* ============================ 数据与握手 ============================ */

/**
 * @brief 追加一段来自链路的接收数据（内部自动组帧/解析）。
 *
 * 首次 append_data 会同时触发握手，因此上层通常无需额外调用 handshake()。
 *
 * @param handle create 返回的句柄。
 * @param data 接收数据；size > 0 时不可为 NULL。
 * @param size 数据长度（字节）。
 * @return 0 已入队；MSPEECH_ERR_INVALID_HANDLE(-20)；
 *         MSPEECH_ERR_INVALID_PARAMETER(-13) 数据为空；
 *         MSPEECH_ERR_DISCONNECTED(-3) 核心线程已退出。
 */
int32_t mspeech_framework_append_data(MSpeechFrameworkHandle *handle, const uint8_t *data,
                                      uint32_t size);

/**
 * @brief 主动发起握手（幂等）。
 *
 * 探测进行中重复调用不会重启探测；上次握手失败后再次调用会强制重新探测协议
 * （设备刚上电未就绪的恢复路径）。探测收到 ERR_UNKNOW 时自动 2s 间隔重试 2 次。
 *
 * @param handle create 返回的句柄。
 * @return 0 已入队；错误码同 mspeech_framework_append_data()。
 */
int32_t mspeech_framework_handshake(MSpeechFrameworkHandle *handle);

/**
 * @brief 查询当前会话状态（阻塞至多 2 秒）。
 * @param handle create 返回的句柄。
 * @return mspeech_framework_session_state 取值；超时 MSPEECH_ERR_TIMEOUT(-12)；
 *         其它错误码同 mspeech_framework_append_data()。
 */
int32_t mspeech_framework_state(MSpeechFrameworkHandle *handle);

/**
 * @brief 查询最近一次握手失败原因（阻塞至多 2 秒）。
 *
 * 仅在 mspeech_framework_state() 返回 MSPEECH_FRAMEWORK_STATE_FAILED(6) 时
 * 返回非 0；其余状态恒为 MSPEECH_FRAMEWORK_FAILURE_NONE。NOT_READY 时上层应
 * 停止重试，等待设备重新上报（APPEND/CONNECTED）后再重建会话。
 *
 * @param handle create 返回的句柄。
 * @return mspeech_framework_failure_reason_code 取值；超时 MSPEECH_ERR_TIMEOUT(-12)；
 *         其它错误码同 mspeech_framework_append_data()。
 */
int32_t mspeech_framework_failure_reason(MSpeechFrameworkHandle *handle);

/**
 * @brief 读取最近一次错误文本（UTF-8，NUL 结尾）。
 * @param out 输出缓冲；size > 0 时不可为 NULL。
 * @param size 缓冲字节数。
 * @return 写入的字节数（不含结尾 NUL）。
 */
int32_t mspeech_framework_last_error(char *out, uint32_t size);

/* ============================ OTA ============================ */

/**
 * @brief 启动 OTA。
 * @param handle create 返回的句柄。
 * @param session 16 字节 OTA 会话密钥，不可为 NULL。
 * @param session_size 必须为 16。
 * @param firmware 固件包，可为 NULL（firmware_size 为 0 时）。
 * @param firmware_size 固件字节数。
 * @return 0 已提交；MSPEECH_ERR_INVALID_PARAMETER(-13) 长度不符；其它错误码同上。
 */
int32_t mspeech_framework_start_ota(MSpeechFrameworkHandle *handle, const uint8_t *session,
                                    uint32_t session_size, const uint8_t *firmware,
                                    uint32_t firmware_size);

/**
 * @brief 提交一段 32 字节 OTA 数据。
 * @param data 32 字节数据，不可为 NULL。
 * @param size 必须为 32。
 * @return 0 已提交；MSPEECH_ERR_INVALID_PARAMETER(-13) 长度不符；其它错误码同上。
 */
int32_t mspeech_framework_update_ota_data(MSpeechFrameworkHandle *handle, const uint8_t *data,
                                          uint32_t size);

/**
 * @brief 结束 OTA。
 * @param value 1 表示成功结束，其它值表示失败结束。
 * @return 0 已提交；错误码同 mspeech_framework_append_data()。
 */
int32_t mspeech_framework_end_ota(MSpeechFrameworkHandle *handle, uint8_t value);

/* ============================ 扩展能力 ============================ */

/**
 * @brief 读取设备上报的 Wi-Fi 凭据。
 * @param handle create 返回的句柄。
 * @param ssid SSID 输出缓冲（UTF-8 + NUL）。
 * @param ssid_size SSID 缓冲字节数（需大于文本长度）。
 * @param password 密码输出缓冲（UTF-8 + NUL）。
 * @param password_size 密码缓冲字节数。
 * @return 0 成功；MSPEECH_ERR_BUFFER_TOO_SMALL(-25) 缓冲不足；
 *         MSPEECH_ERR_NOT_INITIALIZED(-16) 无凭据；MSPEECH_ERR_TIMEOUT(-12) 超时。
 */
int32_t mspeech_framework_get_wifi_credentials(MSpeechFrameworkHandle *handle, char *ssid,
                                               uint32_t ssid_size, char *password,
                                               uint32_t password_size);

/**
 * @brief 设置 LED RGB。
 * @param led_type 灯效类型（1 充电 / 2 语音 / 3 呼吸渐变）。
 * @param duration 每个颜色的间隔周期。
 * @param data RGB 数据；size > 0 时不可为 NULL。
 * @param size 数据字节数。
 * @return 0 已提交；错误码同 mspeech_framework_append_data()。
 */
int32_t mspeech_framework_set_led_rgb(MSpeechFrameworkHandle *handle, uint8_t led_type,
                                      uint32_t duration, const uint8_t *data, uint32_t size);

/**
 * @brief 设置震动。
 * @param status 开关（0 关闭 / 1 开启）。
 * @param vibration_type 震动类型（0 所有 / 1 连接 / 2 语音）。
 * @param level 强度等级。
 * @param duration 时长。
 * @return 0 已提交；错误码同 mspeech_framework_append_data()。
 */
int32_t mspeech_framework_set_vibration(MSpeechFrameworkHandle *handle, uint8_t status,
                                        uint8_t vibration_type, uint8_t level, uint32_t duration);

/**
 * @brief 读取自定义按键参数（结果经 info 回调 0x2C 上报）。
 * @param index 按键索引。
 * @return 0 已提交；错误码同 mspeech_framework_append_data()。
 */
int32_t mspeech_framework_get_custom_key(MSpeechFrameworkHandle *handle, uint8_t index);

/**
 * @brief 设置自定义按键。
 * @param type_ 1 标准按键 / 2 自定义按键。
 * @param index 按键索引。
 * @param key_type 0 normal key / 1 consume key。
 * @param data 按键协议数据；size > 0 时不可为 NULL。
 * @param size 数据字节数。
 * @return 0 已提交；错误码同 mspeech_framework_append_data()。
 */
int32_t mspeech_framework_set_custom_key(MSpeechFrameworkHandle *handle, uint8_t type_,
                                         uint8_t index, uint8_t key_type, const uint8_t *data,
                                         uint32_t size);

/**
 * @brief 读取 LED 亮度（结果经 info 回调 0x2E 上报）。
 * @param index 灯索引。
 * @return 0 已提交；错误码同 mspeech_framework_append_data()。
 */
int32_t mspeech_framework_get_led_intensity(MSpeechFrameworkHandle *handle, uint8_t index);

/**
 * @brief 设置 LED 亮度。
 * @param index 灯索引。
 * @param value 亮度值。
 * @return 0 已提交；错误码同 mspeech_framework_append_data()。
 */
int32_t mspeech_framework_set_led_intensity(MSpeechFrameworkHandle *handle, uint8_t index,
                                            uint8_t value);

/**
 * @brief 读取 RGB 背光参数（结果经 info 回调 0x2F 上报）。
 * @param index 参数索引。
 * @return 0 已提交；错误码同 mspeech_framework_append_data()。
 */
int32_t mspeech_framework_get_rgb_backlight_param(MSpeechFrameworkHandle *handle, uint8_t index);

/**
 * @brief 设置 RGB 背光参数。
 * @param index 参数索引。
 * @param value 参数值。
 * @return 0 已提交；错误码同 mspeech_framework_append_data()。
 */
int32_t mspeech_framework_set_rgb_backlight_param(MSpeechFrameworkHandle *handle, uint8_t index,
                                                  uint8_t value);

/**
 * @brief 写设备 MAC 地址。
 * @param mac ASCII 十六进制字符串（NUL 结尾），不可为 NULL。
 * @return 0 已提交；MSPEECH_ERR_INVALID_PARAMETER(-13) 含非十六进制字符；
 *         MSPEECH_ERR_STRING_ERROR(-17) 非法 UTF-8。
 */
int32_t mspeech_framework_write_device_mac(MSpeechFrameworkHandle *handle, const char *mac);

/**
 * @brief 设置 FTP 传输开关。
 * @param enable 0 关闭 / 1 开启。
 * @return 0 已提交；错误码同 mspeech_framework_append_data()。
 */
int32_t mspeech_framework_set_ftp_transfer(MSpeechFrameworkHandle *handle, uint8_t enable);

/**
 * @brief 设置 FTP 传输开关，并把本次 0x9C 命令的 command_id 写入 out_command_id。
 * @param enable 0 关闭 / 1 开启。
 * @param out_command_id 输出命令 id；写 0 表示老协议/不可关联，成功时为 >= 1。
 * @return 0 已提交；MSPEECH_ERR_INVALID_PARAMETER(-13) out_command_id 为空；
 *         其余错误码同 mspeech_framework_append_data()。
 */
int32_t mspeech_framework_set_ftp_transfer_with_id(MSpeechFrameworkHandle *handle, uint8_t enable,
                                                   uint32_t *out_command_id);

/**
 * @brief 心跳上报。
 * @param status 连接状态。
 * @return 0 已提交；错误码同 mspeech_framework_append_data()。
 */
int32_t mspeech_framework_heart_beat(MSpeechFrameworkHandle *handle, uint8_t status);

/* ============================ 无参命令 ============================ */

/** @brief 读取协议版本（结果经 info 回调 0x26 上报）。 */
int32_t mspeech_framework_get_protocol_version(MSpeechFrameworkHandle *handle);
/** @brief 读取 DPI（结果经 action 回调 0x12 上报）。 */
int32_t mspeech_framework_get_dpi(MSpeechFrameworkHandle *handle);
/** @brief 读取触控板灵敏度（结果经 action 回调 0x52 上报）。 */
int32_t mspeech_framework_get_touchpad_sensitivity(MSpeechFrameworkHandle *handle);
/** @brief 读取 agent 模式（结果经 info 回调 0x30 上报）。 */
int32_t mspeech_framework_get_agent_mode(MSpeechFrameworkHandle *handle);
/** @brief 清除任务状态。 */
int32_t mspeech_framework_set_task_status_clear(MSpeechFrameworkHandle *handle);
/** @brief 开始录音（音频经 audio 回调上报）。 */
int32_t mspeech_framework_start_record(MSpeechFrameworkHandle *handle);
/** @brief 停止录音。 */
int32_t mspeech_framework_stop_record(MSpeechFrameworkHandle *handle);
/** @brief 读取电量（结果经 action 回调 0x11 上报）。 */
int32_t mspeech_framework_get_battery(MSpeechFrameworkHandle *handle);
/** @brief 读取设备版本（结果经 info 回调 0x21 上报）。 */
int32_t mspeech_framework_get_device_version(MSpeechFrameworkHandle *handle);
/** @brief 读取 Dongle 版本（结果经 info 回调 0x23 上报）。 */
int32_t mspeech_framework_get_dongle_version(MSpeechFrameworkHandle *handle);
/** @brief 读取设备 MAC（结果经 info 回调 0x22 上报）。 */
int32_t mspeech_framework_get_device_macaddr(MSpeechFrameworkHandle *handle);
/** @brief 读取 Dongle MAC（结果经 info 回调 0x24 上报）。 */
int32_t mspeech_framework_get_dongle_macaddr(MSpeechFrameworkHandle *handle);
/** @brief 读取设备产品系列号（结果经 info 回调 0x25 上报）。 */
int32_t mspeech_framework_get_device_product_no(MSpeechFrameworkHandle *handle);
/** @brief 触发 sincheck。 */
int32_t mspeech_framework_start_sincheck(MSpeechFrameworkHandle *handle);
/** @brief 读取主题（结果经 info 回调 0x28 上报）。 */
int32_t mspeech_framework_get_theme(MSpeechFrameworkHandle *handle);
/** @brief 读取翻页模式（结果经 info 回调 0x29 上报）。 */
int32_t mspeech_framework_get_flip_page(MSpeechFrameworkHandle *handle);
/** @brief 读取字幕上屏状态（结果经 info 回调 0x2A 上报）。 */
int32_t mspeech_framework_get_subtitle_status(MSpeechFrameworkHandle *handle);
/** @brief 读取工作模式（结果经 info 回调 0x2B 上报）。 */
int32_t mspeech_framework_get_work_mode(MSpeechFrameworkHandle *handle);
/** @brief 读取回报率（结果经 action 回调 0x40 上报）。 */
int32_t mspeech_framework_get_polling_rate(MSpeechFrameworkHandle *handle);
/** @brief 读取激光模式（结果经事件回调 0x08 上报）。 */
int32_t mspeech_framework_get_laser_mode(MSpeechFrameworkHandle *handle);
/** @brief 读取滚轮模式（结果经 action 回调 0x45 上报）。 */
int32_t mspeech_framework_get_wheel_mode(MSpeechFrameworkHandle *handle);
/** @brief 读取播放音量。 */
int32_t mspeech_framework_get_player_volume(MSpeechFrameworkHandle *handle);
/** @brief 读取心跳时间。 */
int32_t mspeech_framework_get_time_heart_beat(MSpeechFrameworkHandle *handle);
/** @brief 读取自适应调制（结果经 action 回调 0x51 上报）。 */
int32_t mspeech_framework_get_adaptive_modulation(MSpeechFrameworkHandle *handle);
/** @brief 读取未同步文件数（结果经 action 回调 0x9D 上报）。 */
int32_t mspeech_framework_get_unsynced_file_count(MSpeechFrameworkHandle *handle);
/** @brief 上报宿主系统类型（由库内部按平台取值发送）。 */
int32_t mspeech_framework_set_os_type(MSpeechFrameworkHandle *handle);

/* ============================ u32 单值命令 ============================ */

/** @brief 设置 DPI。 */
int32_t mspeech_framework_set_dpi(MSpeechFrameworkHandle *handle, uint32_t value);
/** @brief 设置触控板灵敏度。 */
int32_t mspeech_framework_set_touchpad_sensitivity(MSpeechFrameworkHandle *handle, uint32_t value);
/** @brief 设置回报率。 */
int32_t mspeech_framework_set_polling_rate(MSpeechFrameworkHandle *handle, uint32_t value);
/** @brief 设置休眠时间。 */
int32_t mspeech_framework_set_sleep_time(MSpeechFrameworkHandle *handle, uint32_t value);
/** @brief 设置翻页模式。 */
int32_t mspeech_framework_set_flip_page(MSpeechFrameworkHandle *handle, uint32_t value);
/** @brief 设置激光模式。 */
int32_t mspeech_framework_set_laser_mode(MSpeechFrameworkHandle *handle, uint32_t value);
/** @brief 设置滚轮模式。 */
int32_t mspeech_framework_set_wheel_mode(MSpeechFrameworkHandle *handle, uint32_t value);
/** @brief 设置播放音量。 */
int32_t mspeech_framework_set_player_volume(MSpeechFrameworkHandle *handle, uint32_t value);
/** @brief 播放提示音（value 为音调索引）。 */
int32_t mspeech_framework_player_play(MSpeechFrameworkHandle *handle, uint32_t value);
/** @brief 设置心跳时间。 */
int32_t mspeech_framework_set_time_heart_beat(MSpeechFrameworkHandle *handle, uint32_t value);
/** @brief 设置自适应调制。 */
int32_t mspeech_framework_set_adaptive_modulation(MSpeechFrameworkHandle *handle, uint32_t value);
/** @brief 设置 UTC 时间戳。 */
int32_t mspeech_framework_set_utc_timestamp(MSpeechFrameworkHandle *handle, uint32_t value);
/** @brief 设置握手信息标志位。 */
int32_t mspeech_framework_set_handshake_info(MSpeechFrameworkHandle *handle, uint32_t value);

/* ============================ 复合参数命令 ============================ */

/**
 * @brief 设置 agent 模式。
 * @param index agent 模式索引。
 * @param model_name 模型名（NUL 结尾），不可为 NULL。
 * @return 0 已提交；MSPEECH_ERR_INVALID_PARAMETER(-13) 模型名为 NULL；
 *         MSPEECH_ERR_STRING_ERROR(-17) 非法 UTF-8。
 */
int32_t mspeech_framework_set_agent_mode(MSpeechFrameworkHandle *handle, uint8_t index,
                                         const char *model_name);

/**
 * @brief 上报任务状态快照。
 * @param overflow 溢出计数。
 * @param tasks 任务数组，每条 5 字节 [state, token(小端 u32)]；count > 0 时不可为 NULL。
 * @param count 任务条数，最多取 12 条。
 * @return 0 已提交；MSPEECH_ERR_INVALID_PARAMETER(-13) tasks 为空。
 */
int32_t mspeech_framework_set_task_status_snapshot(MSpeechFrameworkHandle *handle,
                                                   uint16_t overflow, const uint8_t *tasks,
                                                   uint32_t count);

/**
 * @brief 更新单条任务状态。
 * @param token 任务 token。
 * @param state 任务状态。
 * @return 0 已提交；错误码同 mspeech_framework_append_data()。
 */
int32_t mspeech_framework_set_task_status_state_set(MSpeechFrameworkHandle *handle, uint32_t token,
                                                    uint8_t state);

/**
 * @brief 设置录音通道大小。
 * @param size 通道大小。
 * @return 0 已提交；错误码同 mspeech_framework_append_data()。
 */
int32_t mspeech_framework_set_record_channel_size(MSpeechFrameworkHandle *handle, uint32_t size);

/* ==================== command_id 关联录音命令（ABI 2） ==================== */

/**
 * @brief 开始录音，并把本次命令的 command_id 写入 out_id。
 * @param out_id 输出命令 id；写 0 表示老协议（不可关联），成功时为 >= 1。
 * @return 0 已提交；MSPEECH_ERR_INVALID_PARAMETER(-13) out_id 为空。
 */
int32_t mspeech_framework_start_record_with_id(MSpeechFrameworkHandle *handle, uint32_t *out_id);

/**
 * @brief 停止录音，并把本次命令的 command_id 写入 out_id；语义同上。
 * @param out_id 输出命令 id；写 0 表示老协议（不可关联），成功时为 >= 1。
 * @return 0 已提交；MSPEECH_ERR_INVALID_PARAMETER(-13) out_id 为空。
 */
int32_t mspeech_framework_stop_record_with_id(MSpeechFrameworkHandle *handle, uint32_t *out_id);

/**
 * @brief 上报未同步文件数。
 * @param value 未同步文件数。
 * @return 0 已提交；错误码同 mspeech_framework_append_data()。
 */
int32_t mspeech_framework_set_unsynced_file_count(MSpeechFrameworkHandle *handle, uint32_t value);

/* ============================ 从机 OTA ============================ */

int32_t mspeech_framework_get_slave_device_version(MSpeechFrameworkHandle *handle);
int32_t mspeech_framework_slave_ota_command(MSpeechFrameworkHandle *handle, uint8_t phase, const uint8_t *target6, const uint8_t *data, uint32_t size);

#ifdef __cplusplus
}
#endif

#endif /* MSPEECH_FRAMEWORK_H */
