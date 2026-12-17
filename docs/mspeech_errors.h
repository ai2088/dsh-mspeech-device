/**
 * @file mspeech_errors.h
 * @brief mspeech SDK 统一错误码定义。
 *
 * mspeech-ble / mspeech-framework / mspeech-usb-manager / mspeech-device-manager
 * 的导出函数统一返回本头文件中的错误码：
 *   - 0 表示调用成功；
 *   - 负值表示失败，失败原因可通过对应库的 `mspeech_*_last_error()` 读取。
 *
 * mspeech-usb / mspeech-pcm 为兼容旧接口的布尔语义（返回 0/1），不使用本错误码。
 *
 * 编号说明：-9/-10/-18/-19/-24 为历史保留位，当前未使用；
 * 超时统一使用 -12（不另设 -24，避免同义重复）；
 * -29/-30/-31 由云端能力库（spark/voice/translator/ocr）使用
 * （-30 另被 mspeech-clipboard 复用为系统调用/平台操作失败）；
 * -32 由音频播放（mspeech-tts）使用；
 * -33 为权限不足（辅助功能/输入监控/屏幕录制缺失）。
 */

#ifndef MSPEECH_ERRORS_H
#define MSPEECH_ERRORS_H

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief SDK 统一错误码。
 */
typedef enum mspeech_error_code {
    /** 成功 */
    MSPEECH_ERR_SUCCESS = 0,
    /** 未找到设备（BLE 扫描/连接、USB 设备匹配失败） */
    MSPEECH_ERR_DEVICE_NOT_FOUND = -1,
    /** 连接失败 */
    MSPEECH_ERR_CONNECTION_FAILED = -2,
    /** 连接已断开 */
    MSPEECH_ERR_DISCONNECTED = -3,
    /** BLE GATT 层错误 */
    MSPEECH_ERR_GATT = -4,
    /** BLE 特征值不存在 */
    MSPEECH_ERR_CHARACTERISTIC_NOT_FOUND = -5,
    /** BLE 服务不存在 */
    MSPEECH_ERR_SERVICE_NOT_FOUND = -6,
    /** 写数据失败 */
    MSPEECH_ERR_WRITE_FAILED = -7,
    /** 订阅通知失败 */
    MSPEECH_ERR_NOTIFY_FAILED = -8,
    /** 平台层错误（含本地文件 I/O 失败） */
    MSPEECH_ERR_PLATFORM = -11,
    /** 操作超时（核心线程 2 秒未回包等） */
    MSPEECH_ERR_TIMEOUT = -12,
    /** 参数非法（空指针、越界、长度不符等） */
    MSPEECH_ERR_INVALID_PARAMETER = -13,
    /** 已在扫描中 */
    MSPEECH_ERR_ALREADY_SCANNING = -14,
    /** 当前未在扫描 */
    MSPEECH_ERR_NOT_SCANNING = -15,
    /** 未初始化（未 create / 未 start） */
    MSPEECH_ERR_NOT_INITIALIZED = -16,
    /** 字符串非法（非 UTF-8 或非 NUL 结尾） */
    MSPEECH_ERR_STRING_ERROR = -17,
    /** 句柄非法（NULL 或非本库 create 返回） */
    MSPEECH_ERR_INVALID_HANDLE = -20,
    /** 尚未启动（未调用 start） */
    MSPEECH_ERR_NOT_STARTED = -21,
    /** 设备 key 不存在（未知会话标识） */
    MSPEECH_ERR_DEVICE_KEY_NOT_FOUND = -22,
    /** 已初始化（重复初始化） */
    MSPEECH_ERR_ALREADY_INITIALIZED = -23,
    /** 调用方缓冲区不足 */
    MSPEECH_ERR_BUFFER_TOO_SMALL = -25,
    /** 设备/协议不支持该能力 */
    MSPEECH_ERR_UNSUPPORTED = -26,
    /** 设备未就绪（会话非 Ready 状态） */
    MSPEECH_ERR_NOT_CONNECTED = -27,
    /** 忙（前序异步操作未完成） */
    MSPEECH_ERR_BUSY = -28,
    /** Spark 云端鉴权失败（含鉴权上下文缺失） */
    MSPEECH_ERR_AUTH_FAILED = -29,
    /**
     * 云端请求/响应异常（网络、超时、格式）；
     * mspeech-clipboard 复用本码表示系统调用/平台操作失败（NSPasteboard 操作 / 投递链路失败）。
     */
    MSPEECH_ERR_CLOUD_ERROR = -30,
    /** serial_no 无法组装（设备信息缺失） */
    MSPEECH_ERR_DEVICE_INFO_UNAVAILABLE = -31,
    /** 音频播放设备/输出失败 */
    MSPEECH_ERR_AUDIO_PLAYBACK = -32,
    /** 权限不足（辅助功能/输入监控/屏幕录制缺失） */
    MSPEECH_ERR_PERMISSION_DENIED = -33,
    /** 设备/账号被云端拦截（MAC + SDK 渠道/版本，HTTP 403/401） */
    MSPEECH_ERR_SDK_BLOCKED = -34,
    /** 代理配置非法 */
    MSPEECH_ERR_NET_PROXY_CONFIG = -50,
    /** 代理 TCP 不可达 */
    MSPEECH_ERR_NET_PROXY_UNREACHABLE = -51,
    /** 代理认证失败（HTTP 407 / SOCKS5 auth） */
    MSPEECH_ERR_NET_PROXY_AUTH = -52,
    /** 代理 CONNECT/隧道失败 */
    MSPEECH_ERR_NET_PROXY_TUNNEL = -53,
    /** DNS 失败（仅直连/本地解析场景） */
    MSPEECH_ERR_NET_DNS = -54,
    /** TCP 连接失败 */
    MSPEECH_ERR_NET_TCP = -55,
    /** TLS 握手/证书失败 */
    MSPEECH_ERR_NET_TLS = -56,
    /** HTTP 状态/协议错误 */
    MSPEECH_ERR_NET_HTTP = -57,
    /** 连接/读取超时 */
    MSPEECH_ERR_NET_TIMEOUT = -58,
    /** 已取消 */
    MSPEECH_ERR_NET_CANCELLED = -59,
    /** 响应体超限 */
    MSPEECH_ERR_NET_RESPONSE_TOO_LARGE = -60,
    /** 不支持的代理/协议 */
    MSPEECH_ERR_NET_UNSUPPORTED = -61,
    /** 未知错误（含 FFI 边界 panic 兜底） */
    MSPEECH_ERR_UNKNOWN = -99
} mspeech_error_code;

#ifdef __cplusplus
}
#endif

#endif /* MSPEECH_ERRORS_H */
