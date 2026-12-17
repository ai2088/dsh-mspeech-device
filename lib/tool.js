import { randomUUID } from 'node:crypto';

const MAX_WAIT_MS = 15000;

const ACTIONS = ['status', 'list', 'get', 'refresh', 'request_work_mode', 'connect', 'disconnect',
  'set_dpi', 'set_polling_rate', 'set_sleep_time', 'set_wheel_mode', 'set_flip_page', 'set_laser_mode',
  'set_touchpad_sensitivity', 'set_light', 'set_backlight', 'set_led_intensity'];

const BASE_DEVICE_KEYS = ['action', 'device', 'waitMs'];
const SCALAR_ACTIONS = new Set([
  'set_dpi', 'set_polling_rate', 'set_sleep_time', 'set_wheel_mode',
  'set_flip_page', 'set_laser_mode', 'set_touchpad_sensitivity',
]);

function aborted(signal) {
  if (signal?.aborted) {
    const reason = signal.reason;
    if (reason instanceof Error) throw reason;
    const error = new Error('MSpeech 设备操作已中止');
    error.name = 'AbortError';
    throw error;
  }
}

function validateWait(args) {
  if (args.waitMs === undefined) return undefined;
  if (!Number.isInteger(args.waitMs) || args.waitMs < 0 || args.waitMs > MAX_WAIT_MS) {
    throw new TypeError(`waitMs 必须是 0..${MAX_WAIT_MS} 的整数`);
  }
  return args.waitMs;
}

function rejectUnknownKeys(action, args) {
  let allowed;
  if (action === 'status') allowed = ['action'];
  else if (action === 'list') allowed = ['action', 'waitMs'];
  else if (SCALAR_ACTIONS.has(action)) allowed = [...BASE_DEVICE_KEYS, 'value'];
  else if (action === 'set_backlight') allowed = [...BASE_DEVICE_KEYS, 'index', 'value'];
  else if (action === 'set_led_intensity') allowed = [...BASE_DEVICE_KEYS, 'index', 'value'];
  else if (action === 'set_light') allowed = [...BASE_DEVICE_KEYS, 'ledType', 'colors', 'brightness', 'durationMs'];
  else allowed = BASE_DEVICE_KEYS;
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) throw new TypeError(`action=${action} 不接受参数 ${key}`);
  }
}

function readDeviceArg(args) {
  if (args.device === undefined) return undefined;
  if (typeof args.device !== 'string' || args.device.trim() === '') {
    throw new TypeError('device 必须是非空字符串（会话 key、MAC 或型号）');
  }
  return args.device.trim();
}

function makeOutputSchema() {
  return {
    type: 'object',
    properties: { ok: { type: 'boolean' } },
    additionalProperties: true,
  };
}

export function createDeviceTool(service) {
  const parameters = {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ACTIONS,
        description:
          '操作。status=插件/动态库状态与卸载证据；list=列出就绪设备；get=读取完整设备快照；refresh=异步请求刷新快照；' +
          'connect/disconnect=按 key 连接/断开（显式 device 可以是未出现在 list 的已知 key）；request_work_mode=异步查询工作模式；' +
          'set_dpi/set_polling_rate/set_sleep_time/set_wheel_mode/set_flip_page/set_laser_mode/set_touchpad_sensitivity=发送 u32 设置；' +
          'set_light=设置 LED RGB 灯效（必填 ledType）；set_backlight=设置 RGB 背光参数（必填 index 和 value）；' +
          'set_led_intensity=设置 LED 亮度（必填 value，index 默认 1）。标量 set_* 均必填 value。',
      },
      device: {
        type: 'string',
        description:
          '会话 key（list/get 返回的 key；connect/disconnect 也接受已知但未就绪的 key）、MAC 地址或唯一型号，例如 abcd1234-…、ff:49:05:6f:e9:ff、1044。只有一台就绪设备时可省略。',
      },
      waitMs: {
        type: 'integer',
        description:
          '等待设备就绪的最长毫秒数（0..15000）。省略时使用插件配置的 waitTimeoutMs；设备刚开始连接时可增大。',
      },
      value: {
        type: 'integer',
        description:
          'u32 设置值：DPI、回报率、休眠时间、滚轮模式、翻页/激光/触控板灵敏度等；set_backlight 时为 0..255 的原始值；set_led_intensity 时为 0..255。',
      },
      index: {
        type: 'integer',
        description: 'set_backlight：0=灯效、1=亮度、2=速度；set_led_intensity：灯珠索引（省略表示 1）。',
      },
      ledType: {
        type: 'integer',
        enum: [0, 1, 2, 3, 4, 5],
        description:
          'set_light 必填。0=关闭；1=单色；2=语音灯/M520 单色灯；3=呼吸灯；4=触发灯效；5=离线录音灯。含义沿用 Assistant5 设备协议用法。',
      },
      colors: {
        type: 'array',
        items: { type: 'array', items: { type: 'integer' } },
        description:
          'set_light 的 RGB 颜色列表，如 [[0,255,255]] 或呼吸灯 [[0,255,255],[255,0,0]]；不传时单色默认青色，呼吸灯默认青/红。',
      },
      brightness: {
        type: 'integer',
        enum: [0, 1, 2],
        description: 'set_light 的 AM50 亮度缩放：0=1/3、1=2/3、2=不缩放（默认 2）。',
      },
      durationMs: {
        type: 'integer',
        description: 'set_light 的周期（毫秒）；呼吸灯缺省 3000，其余缺省 0。',
      },
    },
    required: ['action'],
    additionalProperties: false,
  };

  return {
    name: 'mspeech_device',
    description:
      '直接通过 MSpeechDriver-rs 的设备动态库查看和设置已连接的 MSpeech/SHOWCOME 鼠标、键盘或 USB 接收器，无需打开讯飞语音助手客户端。' +
      '可列出就绪设备、读取快照，并发送 DPI、回报率、休眠、滚轮/翻页/激光、触控板灵敏度和灯光设置。' +
      '设备管理器按需打开：每调用一次本工具（status 除外）会临时获取句柄，调用结束后释放；status 不获取句柄。' +
      '会话 key 只对当前这次打开有效，后续调用请用 device=<MAC 或型号> 选择设备。设备选择不确定时先执行 action="list"，' +
      '设置后用 action="get" 或重新连接核对缓存的设备快照。本工具不提供 OTA、录音、FTP、配对或 Agent 任务屏操作。',
    parameters,
    timeoutMs: Math.max(30_000, service.config.waitTimeoutMs + 15_000),
    output: {
      schema: makeOutputSchema(),
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
      },
    },
    async execute(input, exec) {
      aborted(exec?.signal);
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new TypeError('参数必须是对象');
      }
      const args = input;
      if (typeof args.action !== 'string' || !ACTIONS.includes(args.action)) {
        throw new TypeError(`action 必须是以下之一：${ACTIONS.join(', ')}`);
      }
      rejectUnknownKeys(args.action, args);
      const waitMs = validateWait(args);
      const options = {
        device: readDeviceArg(args),
        waitMs,
        signal: exec?.signal,
      };

      let result;
      const lease = args.action === 'status' ? null : `tool:${randomUUID()}`;
      if (lease) service.acquire(lease);
      try {
        switch (args.action) {
        case 'status':
          result = service.status();
          break;
        case 'list':
          result = await service.list({ waitMs, signal: exec?.signal });
          break;
        case 'get':
          result = await service.get(options);
          break;
        case 'refresh':
          result = await service.refresh(options);
          break;
        case 'request_work_mode':
          result = await service.requestWorkMode(options);
          break;
        case 'connect':
          result = await service.connect(options);
          break;
        case 'disconnect':
          result = await service.disconnect(options);
          break;
        case 'set_dpi':
          result = await service.setScalar('set_dpi', 'setDpi', { ...options, value: args.value });
          break;
        case 'set_polling_rate':
          result = await service.setScalar('set_polling_rate', 'setPollingRate', { ...options, value: args.value });
          break;
        case 'set_sleep_time':
          result = await service.setScalar('set_sleep_time', 'setSleepTime', { ...options, value: args.value });
          break;
        case 'set_wheel_mode':
          result = await service.setScalar('set_wheel_mode', 'setWheelMode', { ...options, value: args.value });
          break;
        case 'set_flip_page':
          result = await service.setScalar('set_flip_page', 'setFlipPage', { ...options, value: args.value });
          break;
        case 'set_laser_mode':
          result = await service.setScalar('set_laser_mode', 'setLaserMode', { ...options, value: args.value });
          break;
        case 'set_touchpad_sensitivity':
          result = await service.setScalar('set_touchpad_sensitivity', 'setTouchpadSensitivity', { ...options, value: args.value });
          break;
        case 'set_light':
          result = await service.setLight({
            ...options,
            ledType: args.ledType,
            colors: args.colors,
            brightness: args.brightness,
            durationMs: args.durationMs,
          });
          break;
        case 'set_backlight':
          result = await service.setBacklight({ ...options, index: args.index, value: args.value });
          break;
        case 'set_led_intensity':
          result = await service.setLedIntensity({ ...options, index: args.index, value: args.value });
          break;
          default:
            throw new Error(`unknown action: ${args.action}`);
        }
        aborted(exec?.signal);
        return result;
      } finally {
        if (lease) service.release(lease);
      }
    },
  };
}

export const _internals = { ACTIONS };
