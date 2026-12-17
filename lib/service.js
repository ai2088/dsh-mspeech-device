import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { getBatteryLevel } from './battery.js';

const require = createRequire(import.meta.url);
const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const DEFAULT_CONFIG = Object.freeze({
  channel: 'mspeech',
  enableUsb: true,
  enableBle: true,
  pairedOnly: false,
  autoConnect: true,
  usbScanIntervalMs: 0,
  deviceNames: '',
  waitTimeoutMs: 3000,
  sdkRoot: '',
});

const CHANNELS = new Set(['mspeech', 'showcome', 'longwan']);
const MAX_WAIT_MS = 15000;
const MAX_RECENT_WRITES = 20;
const MAX_LIGHT_COLORS = 5;
const DEFAULT_LIGHT_COLOR = [0, 255, 255];
const DEFAULT_BREATHE_COLORS = [[0, 255, 255], [255, 0, 0]];

const CONNECTION_NAMES = Object.freeze({
  '-1': 'ble',
  '1': 'usb',
  '2': 'usb',
  '3': 'cable',
});

/**
 * Validate the row config and fill defaults.  A bad value fails loudly during
 * plugin activation instead of silently changing which devices are scanned.
 */
export function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const cfg = { ...DEFAULT_CONFIG, ...input };

  if (typeof cfg.channel !== 'string' || !CHANNELS.has(cfg.channel)) {
    throw new TypeError(`mspeech-device: channel 必须是 ${[...CHANNELS].join(' / ')} 之一`);
  }
  for (const key of ['enableUsb', 'enableBle', 'pairedOnly', 'autoConnect']) {
    if (typeof cfg[key] !== 'boolean') {
      throw new TypeError(`mspeech-device: ${key} 必须是布尔值`);
    }
  }
  if (!Number.isInteger(cfg.usbScanIntervalMs) || cfg.usbScanIntervalMs < 0 || cfg.usbScanIntervalMs > 30_000) {
    throw new TypeError('mspeech-device: usbScanIntervalMs 必须是 0..30000 的整数');
  }
  if (typeof cfg.deviceNames !== 'string') {
    throw new TypeError('mspeech-device: deviceNames 必须是字符串，多个名称用 | 分隔');
  }
  if (!Number.isInteger(cfg.waitTimeoutMs) || cfg.waitTimeoutMs < 0 || cfg.waitTimeoutMs > MAX_WAIT_MS) {
    throw new TypeError(`mspeech-device: waitTimeoutMs 必须是 0..${MAX_WAIT_MS} 的整数`);
  }
  if (typeof cfg.sdkRoot !== 'string') {
    throw new TypeError('mspeech-device: sdkRoot 必须是字符串');
  }
  cfg.deviceNames = cfg.deviceNames.trim();
  cfg.sdkRoot = cfg.sdkRoot.trim();
  return cfg;
}

function addonFilename(platform = process.platform, arch = process.arch, manifest = null) {
  if (manifest !== null && typeof manifest === 'object') {
    const keyed = manifest[`${platform}-${arch}`];
    if (typeof keyed === 'string' && keyed !== '' && !keyed.includes('/') && !keyed.includes('\\')) return keyed;
    if (platform === 'darwin' && typeof manifest.darwin === 'string' && manifest.darwin !== '' &&
        !manifest.darwin.includes('/') && !manifest.darwin.includes('\\')) return manifest.darwin;
  }
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) return 'mspeech_device-darwin.node';
  if (platform === 'win32' && arch === 'x64') return 'mspeech_device-win32-x64.node';
  return null;
}

function loadAddon() {
  let manifest = null;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'addon', 'manifest.json'), 'utf8'));
  } catch {
    manifest = null;
  }
  const filename = addonFilename(process.platform, process.arch, manifest);
  if (filename === null) {
    throw new Error(`不支持的平台组合 ${process.platform}/${process.arch}；当前插件只包含 macOS（arm64/x64）与 Windows x64`);
  }
  const addonPath = path.join(PLUGIN_DIR, 'addon', filename);
  if (!fs.existsSync(addonPath)) {
    throw new Error(`缺少原生桥 ${addonPath}；请重新运行 scripts/build-addon.mjs`);
  }
  return { addonPath, addon: require(addonPath) };
}

function errorFromResult(result, fallback = 'MSpeech 设备操作失败') {
  const error = (result && result.error) || {};
  const parts = [error.code, error.sdkName, error.sdkCode].filter((part) => part !== undefined && part !== null && part !== '');
  const label = parts.length > 0 ? `（${parts.join(' / ')}）` : '';
  const message = error.message || fallback;
  return new Error(`${message}${label}`);
}

function keyOperationFailure(result, fallback) {
  const error = errorFromResult(result, fallback);
  if (result?.error?.sdkCode === -22) {
    error.message += '；SDK 当前不跟踪该会话 key（可能已经过期）。重新启用插件以重新扫描、等待自动连接通常比 connect 更可靠。';
  }
  return error;
}

function parseBuildInfo(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseDevices(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw || '{}');
  } catch (error) {
    throw new Error(`设备快照不是合法 JSON：${error.message}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('设备快照不是 JSON 对象');
  }
  return Object.entries(parsed).map(([key, snapshot]) => ({ key, snapshot }));
}

function normalizeMac(value) {
  return typeof value === 'string' ? value.replace(/[^0-9a-f]/gi, '').toLowerCase() : '';
}

// A session becomes Ready before the SDK's asynchronous initial refresh has
// filled DPI, battery, theme, etc.  Waiting for at least one informative field
// makes list/get useful right after a device appears, without waiting for a
// device's complete field set.
function hasInformativeSnapshot(device) {
  const snapshot = device.snapshot || {};
  if (snapshot.product_no === undefined || snapshot.product_no === null) return false;
  return ['dpi', 'polling_rate', 'battery', 'work_mode', 'theme',
    'rgb_backlight', 'led_intensity', 'touchpad_sensitivity', 'flip_page', 'laser_mode']
    .some((field) => snapshot[field] !== undefined);
}

function numeric(input, name, { min = 0, max = 0xffffffff, fallback, required = true } = {}) {
  let value = input;
  if (value === undefined) {
    if (required) throw new TypeError(`缺少参数 ${name}`);
    return fallback;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new TypeError(`${name} 必须是 ${min}..${max} 的整数`);
  }
  value = Number(value);
  return value;
}

function integerArray(value) {
  if (!Array.isArray(value)) return null;
  if (!value.every((item) => typeof item === 'number' && Number.isInteger(item))) return null;
  return value;
}

function parseRgbColors(raw, fallback) {
  const colors = raw === undefined ? fallback : raw;
  if (!Array.isArray(colors) || colors.length === 0) {
    throw new TypeError('colors 必须非空，格式为 [[r,g,b], ...]');
  }
  if (colors.length > MAX_LIGHT_COLORS) {
    throw new TypeError(`colors 最多 ${MAX_LIGHT_COLORS} 组`);
  }
  const normalized = [];
  for (const color of colors) {
    const channels = integerArray(color);
    if (channels === null || channels.length !== 3) {
      throw new TypeError('colors 中每组必须是 [r,g,b] 三个整数');
    }
    if (channels.some((channel) => channel < 0 || channel > 255)) {
      throw new TypeError('RGB 通道必须在 0..255');
    }
    normalized.push(channels);
  }
  return normalized;
}

function scaleRgb(rgb, brightness) {
  const factor = brightness === 0 ? 1 / 3 : brightness === 1 ? 2 / 3 : 1;
  return rgb.map((channel) => Math.trunc(channel * factor));
}

function summarizeDevice(key, snapshot) {
  const theme = snapshot && typeof snapshot.theme === 'object' && snapshot.theme !== null ? snapshot.theme : null;
  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const receiver = isObject(snapshot.receiver) ? snapshot.receiver : null;
  const model = snapshot.product_no !== undefined && snapshot.product_no !== null ? String(snapshot.product_no) : null;
  const battery = snapshot.battery ?? null;
  const batteryPercent = battery !== null && Number.isFinite(Number(battery))
    ? getBatteryLevel(model, Number(battery))
    : null;
  return {
    key,
    model,
    mac: snapshot.mac ?? null,
    connection: CONNECTION_NAMES[String(snapshot.conn_type)] ?? 'unknown',
    deviceType: snapshot.device_type ?? null,
    dpi: snapshot.dpi ?? null,
    pollingRate: snapshot.polling_rate ?? null,
    batteryMillivolts: battery,
    batteryPercent,
    firmwareVersion: snapshot.version ?? null,
    workMode: snapshot.work_mode ?? null,
    lightEffect: snapshot.light_effect ?? theme?.light_effect ?? null,
    lightColor: snapshot.theme?.rgb ?? snapshot.light_color ?? null,
    lightBrightness: snapshot.light_brightness ?? theme?.brightness ?? null,
    lightSpeed: snapshot.light_speed ?? null,
    ledIntensity: snapshot.led_intensity ?? null,
    touchpadSensitivity: snapshot.touchpad_sensitivity ?? null,
    flipPage: snapshot.flip_page ?? null,
    laserMode: snapshot.laser_mode ?? null,
    ...(batteryPercent !== null && batteryPercent <= 20 && batteryPercent < 120
      ? { lowBattery: true }
      : {}),
    receiver: receiver === null
      ? null
      : {
          dongleVersion: receiver.dongle_version ?? snapshot.dongle_version ?? null,
          dongleProductNo: receiver.dongle_product_no ?? snapshot.dongle_product_no ?? null,
          dongleMac: receiver.dongle_mac ?? snapshot.dongle_mac ?? null,
        },
  };
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class DeviceService {
  constructor(rawConfig, logger = null) {
    this.config = normalizeConfig(rawConfig);
    this.logger = logger;
    this.addon = null;
    this.addonPath = null;
    this.loadError = null;
    this.started = false;
    this.startedAt = null;
    this.disposed = false;
    this.leases = new Set();
    this.recentWrites = [];
    this.uiStateRequests = 0;
    this.uiInvokeRequests = 0;
  }

  log(level, message) {
    const sink = this.logger;
    if (sink && typeof sink[level] === 'function') {
      try {
        sink[level](message);
        return;
      } catch {
        // Fall through to stdout if the logger was disposed with the fiber.
      }
    }
    // Keep startup diagnostics visible even if the named logger is unavailable.
    (level === 'error' ? console.error : console.log)(`[mspeech-device] ${message}`);
  }

  start() {
    if (this.started) return true;
    // A released page may open the manager again through the same service.
    this.disposed = false;
    try {
      const loaded = loadAddon();
      this.addonPath = loaded.addonPath;
      this.addon = loaded.addon;
    } catch (error) {
      this.loadError = error instanceof Error ? error.message : String(error);
      this.log('error', `原生桥加载失败：${this.loadError}`);
      return false;
    }

    const sdkRoot = this.config.sdkRoot
      ? path.resolve(PLUGIN_DIR, this.config.sdkRoot)
      : path.join(PLUGIN_DIR, 'native', 'showcome');
    let result;
    try {
      result = this.addon.open({
        sdkRoot,
        channel: this.config.channel,
        enableUsb: this.config.enableUsb,
        enableBle: this.config.enableBle,
        pairedOnly: this.config.pairedOnly,
        autoConnect: this.config.autoConnect,
        usbScanIntervalMs: this.config.usbScanIntervalMs,
        deviceNames: this.config.deviceNames,
      });
    } catch (error) {
      this.loadError = error instanceof Error ? error.message : String(error);
      this.log('error', `打开设备管理器失败：${this.loadError}`);
      return false;
    }
    if (!result || result.ok !== true) {
      this.loadError = errorFromResult(result, '打开 MSpeech 设备管理器失败').message;
      this.log('error', `打开设备管理器失败：${this.loadError}`);
      return false;
    }

    this.started = true;
    this.startedAt = new Date().toISOString();
    this.loadError = null;
    const build = parseBuildInfo(result.buildInfo);
    this.log(
      'info',
      `设备管理器已启动；channel=${this.config.channel}，SDK=${build?.version ?? '?'}，ABI=${result.abiVersion ?? '?'}，` +
        `USB=${this.config.enableUsb ? 'on' : 'off'}，BLE=${this.config.enableBle ? 'on' : 'off'}；` +
        `动态库=${result.libraryPath ?? sdkRoot}`,
    );
    return true;
  }

  /**
   * Lease-scoped handle ownership. The first owner opens the manager; the last
   * owner release closes it. UI page visibility and tool calls both use leases,
   * so switching away from the device page releases the native handle instead
   * of keeping it for the lifetime of the plugin.
   */
  acquire(owner) {
    if (typeof owner !== 'string' || owner.trim() === '') throw new TypeError('lease owner must be a non-empty string');
    this.leases.add(owner);
    if (this.started) return true;
    const opened = this.start();
    if (!opened) this.leases.delete(owner);
    return opened;
  }

  release(owner) {
    this.leases.delete(owner);
    if (this.leases.size === 0 && this.started) this.dispose();
    return this.started;
  }

  /** Plugin teardown: close even if a client did not get to send leave(). */
  shutdown() {
    this.leases.clear();
    this.dispose();
  }

  /**
   * Synchronously destroy the device-manager handle and call dlclose/FreeLibrary.
   * A plugin unload and Node's exit hook both call this; both paths are idempotent.
   */
  dispose() {
    this.disposed = true;
    this.started = false;
    if (this.addon === null) return;
    let outcome;
    try {
      outcome = this.addon.close();
    } catch (error) {
      this.log('error', `关闭设备管理器失败：${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (outcome?.ok === true) {
      const retained = outcome.stillLoaded === true
        ? '（卸载 API 已成功，但进程内仍能查到该库的镜像映射；fullyUnloaded=false，原因未在本环境进一步定位）'
        : '';
      this.log('info', `已停止扫描并释放设备句柄，已调用动态库卸载 API${retained}${outcome.alreadyClosed ? '（原本已关闭）' : ''}`);
    } else {
      this.log('error', `关闭设备管理器未完全成功：${JSON.stringify(outcome?.error ?? outcome)}`);
    }
  }

  _requireAddon() {
    if (this.addon === null) {
      throw new Error(this.loadError ?? 'MSpeech 原生桥未加载');
    }
    if (this.started === false) {
      throw new Error(this.loadError ?? 'MSpeech 设备管理器当前未启动');
    }
  }

  _requireSuccess(result, fallback) {
    if (!result || result.ok !== true) throw errorFromResult(result, fallback);
    return result;
  }

  _callWrite(action, writeFn, extra = {}) {
    this._requireAddon();
    let result;
    try {
      result = writeFn();
    } catch (error) {
      throw new Error(`${action} 调用异常：${error instanceof Error ? error.message : String(error)}`);
    }
    this._requireSuccess(result, `${action} 失败`);
    const record = {
      at: new Date().toISOString(),
      action,
      key: extra.key ?? null,
      ...extra,
    };
    this.recentWrites.push(record);
    if (this.recentWrites.length > MAX_RECENT_WRITES) this.recentWrites.shift();
    return result;
  }

  _wait(waitMs) {
    const configured = this.config.waitTimeoutMs;
    if (waitMs === undefined) return configured;
    return numeric(waitMs, 'waitMs', { min: 0, max: MAX_WAIT_MS });
  }

  async _devices(waitMs, signal) {
    this._requireAddon();
    const deadline = Date.now() + this._wait(waitMs);
    for (;;) {
      const result = this.addon.listDevices();
      this._requireSuccess(result, '读取设备列表失败');
      const devices = parseDevices(result.raw);
      if (Date.now() >= deadline || devices.some(hasInformativeSnapshot)) {
        return devices.map(({ key, snapshot }) => ({ key, snapshot, summary: summarizeDevice(key, snapshot) }));
      }
      if (signal?.aborted) throw signal.reason ?? new Error('Aborted');
      await sleep(Math.min(200, Math.max(1, deadline - Date.now())), signal);
    }
  }

  _select(devices, selector) {
    if (selector !== undefined && (typeof selector !== 'string' || selector.trim() === '')) {
      throw new TypeError('device 必须是会话 key、MAC 或型号字符串');
    }
    const available = devices.map((device) => `${device.key}（${device.summary.model ?? '?'}，MAC ${device.summary.mac ?? '?'}）`).join('；');
    if (!selector) {
      if (devices.length === 1) return devices[0];
      if (devices.length === 0) {
        throw new Error('当前没有就绪的 MSpeech 设备。请确认鼠标/接收器已开机且未被讯飞语音助手客户端独占，然后增大 waitMs 重试。');
      }
      throw new Error(`当前有 ${devices.length} 台就绪设备，请用 device 指定：${available}`);
    }
    const wanted = selector.trim();
    const exact = devices.find((device) => device.key === wanted);
    if (exact) return exact;
    const normalized = normalizeMac(wanted);
    if (normalized !== '') {
      const byMac = devices.filter((device) => normalizeMac(device.snapshot.mac) === normalized);
      if (byMac.length === 1) return byMac[0];
      if (byMac.length > 1) throw new Error(`MAC ${wanted} 匹配到多台设备，请改用会话 key：${available}`);
    }
    const byModel = devices.filter((device) => String(device.snapshot.product_no ?? '') === wanted);
    if (byModel.length === 1) return byModel[0];
    if (byModel.length > 1) throw new Error(`型号 ${wanted} 匹配到多台设备，请改用会话 key：${available}`);
    throw new Error(`没有匹配 "${wanted}" 的就绪设备。当前可用：${available || '无'}`);
  }

  status() {
    const runtime = {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
    };
    if (this.addon === null) {
      return {
        ok: true,
        lifecycle: this.loadError ? 'failed' : this.disposed ? 'closed' : 'inactive',
        runtime,
        addonPath: this.addonPath,
        error: this.loadError ? { stage: 'addon', message: this.loadError } : null,
        config: this.config,
        recentWrites: this.recentWrites,
        ui: {
          stateRequests: this.uiStateRequests,
          invokeRequests: this.uiInvokeRequests,
          activeLeases: this.leases.size,
        },
      };
    }
    let raw;
    try {
      raw = this.addon.status();
    } catch (error) {
      return {
        ok: true,
        lifecycle: 'failed',
        runtime,
        addonPath: this.addonPath,
        error: { stage: 'status', message: error instanceof Error ? error.message : String(error) },
        config: this.config,
        recentWrites: this.recentWrites,
        ui: {
          stateRequests: this.uiStateRequests,
          invokeRequests: this.uiInvokeRequests,
          activeLeases: this.leases.size,
        },
      };
    }
    let lifecycle;
    let error = raw.lastOpenError
      ? { stage: 'open', message: raw.lastOpenError }
      : this.loadError
        ? { stage: 'open', message: this.loadError }
        : null;
    if (raw.open === true) {
      lifecycle = this.disposed ? 'failed' : 'active';
      if (this.disposed) {
        error = {
          stage: 'close',
          message: raw.lastClose?.error ?? '插件已请求关闭，但设备管理器句柄仍被持有。',
        };
      }
    } else if (raw.lastOpenError) {
      lifecycle = 'failed';
    } else if (this.disposed) {
      lifecycle = 'closed';
    } else {
      lifecycle = 'inactive';
    }
    return {
      ok: true,
      lifecycle,
      runtime,
      addonPath: this.addonPath,
      error,
      library: {
        path: raw.libraryPath || null,
        sdkRoot: raw.sdkRoot || null,
        abiVersion: raw.abiVersion || null,
        build: parseBuildInfo(raw.buildInfo),
        loaded: raw.libraryLoaded === true,
        mapped: raw.libraryMapped === true,
        loadedAt: this.startedAt,
        lastClose: raw.lastClose ?? null,
      },
      session: {
        open: raw.open === true,
        started: raw.started === true,
        handleHeld: raw.handleHeld === true,
        deviceCount: raw.deviceCount ?? 0,
        eventCount: raw.eventCount ?? 0,
        lastEventAt: raw.lastEventAt ?? null,
        recentEvents: raw.events ?? [],
      },
      config: this.config,
      recentWrites: this.recentWrites,
      ui: {
        stateRequests: this.uiStateRequests,
        invokeRequests: this.uiInvokeRequests,
        activeLeases: this.leases.size,
      },
    };
  }

  async list(options = {}) {
    const devices = await this._devices(options.waitMs, options.signal);
    return {
      ok: true,
      count: devices.length,
      devices: devices.map((device) => device.summary),
      ...(devices.length === 0
        ? { note: '没有就绪设备。确认设备/接收器已连接、设备未休眠，并且没有另一个进程占用 BLE；可增大 waitMs 后重试。' }
        : {}),
    };
  }

  async get(options = {}) {
    const devices = await this._devices(options.waitMs, options.signal);
    const selected = this._select(devices, options.device);
    return {
      ok: true,
      key: selected.key,
      device: { key: selected.key, ...selected.snapshot },
      summary: selected.summary,
      note: '快照是 SDK 缓存，设置写入后可能需重新连接才会回读到设备的新值。',
    };
  }

  async refresh(options = {}) {
    const devices = await this._devices(options.waitMs, options.signal);
    const selected = this._select(devices, options.device);
    this._requireAddon();
    const result = this.addon.refresh(selected.key);
    this._requireSuccess(result, '请求刷新设备信息失败');
    return {
      ok: true,
      accepted: true,
      key: selected.key,
      action: 'refresh',
      note: '刷新请求已提交，设备信息经回调异步更新。',
    };
  }

  async requestWorkMode(options = {}) {
    const devices = await this._devices(options.waitMs, options.signal);
    const selected = this._select(devices, options.device);
    this._requireAddon();
    const result = this.addon.requestWorkMode(selected.key);
    this._requireSuccess(result, '查询工作模式失败');
    return { ok: true, accepted: true, key: selected.key, action: 'request_work_mode' };
  }

  async setScalar(action, addonMethod, options = {}) {
    const devices = await this._devices(options.waitMs, options.signal);
    const selected = this._select(devices, options.device);
    const value = numeric(options.value, 'value', { min: 0, max: 0xffffffff });
    this._requireAddon();
    const result = this._callWrite(action, () => this.addon[addonMethod](selected.key, value), {
      key: selected.key,
      value,
      model: selected.summary.model,
      mac: selected.summary.mac,
    });
    return this._writeResult(action, selected, { value, valueName: 'value', sdkResult: result });
  }

  async setBacklight(options = {}) {
    const devices = await this._devices(options.waitMs, options.signal);
    const selected = this._select(devices, options.device);
    const index = numeric(options.index, 'index', { min: 0, max: 2 });
    const value = numeric(options.value, 'value', { min: 0, max: 255 });
    this._requireAddon();
    const result = this._callWrite('set_backlight', () => this.addon.setRgbBacklightParam(selected.key, index, value), {
      key: selected.key,
      index,
      value,
      model: selected.summary.model,
      mac: selected.summary.mac,
    });
    return this._writeResult('set_backlight', selected, {
      index,
      value,
      indexMeaning: ['effect', 'brightness', 'speed'][index],
      sdkResult: result,
    });
  }

  async setLedIntensity(options = {}) {
    const devices = await this._devices(options.waitMs, options.signal);
    const selected = this._select(devices, options.device);
    const index = options.index === undefined ? 1 : numeric(options.index, 'index', { min: 0, max: 255 });
    const value = numeric(options.value, 'value', { min: 0, max: 255 });
    this._requireAddon();
    const result = this._callWrite('set_led_intensity', () => this.addon.setLedIntensity(selected.key, index, value), {
      key: selected.key,
      index,
      value,
      model: selected.summary.model,
      mac: selected.summary.mac,
    });
    return this._writeResult('set_led_intensity', selected, { index, value, sdkResult: result });
  }

  async setLight(options = {}) {
    const devices = await this._devices(options.waitMs, options.signal);
    const selected = this._select(devices, options.device);
    const ledType = numeric(options.ledType, 'ledType', { min: 0, max: 5 });
    const brightness = options.brightness === undefined ? 2 : numeric(options.brightness, 'brightness', { min: 0, max: 2 });
    let colors = [];
    if (ledType !== 0) {
      colors = parseRgbColors(
        options.colors,
        ledType === 3 ? DEFAULT_BREATHE_COLORS.map((color) => color.slice()) : [DEFAULT_LIGHT_COLOR.slice()],
      );
      if (ledType === 3 && colors.length > 2) {
        throw new TypeError('ledType=3（呼吸灯）最多接受 2 组 RGB 颜色');
      }
    }
    const scaled = colors.map((color) => scaleRgb(color, brightness));
    const data = ledType === 0 ? [] : scaled.flat();
    const durationMs = options.durationMs === undefined
      ? (ledType === 3 ? 3000 : 0)
      : numeric(options.durationMs, 'durationMs', { min: 0, max: 0xffffffff });
    this._requireAddon();
    const result = this._callWrite('set_light', () => this.addon.setLedRgb(selected.key, ledType, durationMs, data), {
      key: selected.key,
      ledType,
      durationMs,
      colors,
      brightness,
      model: selected.summary.model,
      mac: selected.summary.mac,
    });
    return this._writeResult('set_light', selected, {
      ledType,
      durationMs,
      brightness,
      colors,
      scaledColors: scaled,
      dataBytes: data.length,
      sdkResult: result,
    });
  }

  async connect(options = {}) {
    const key = await this._knownKey(options);
    this._requireAddon();
    const result = this.addon.connect(key);
    if (!result || result.ok !== true) throw keyOperationFailure(result, '连接设备失败');
    return { ok: true, accepted: true, key, action: 'connect' };
  }

  async disconnect(options = {}) {
    const key = await this._knownKey(options);
    this._requireAddon();
    const result = this.addon.disconnect(key);
    if (!result || result.ok !== true) throw keyOperationFailure(result, '断开设备失败');
    return { ok: true, accepted: true, key, action: 'disconnect' };
  }

  /**
   * connect/disconnect operate on keys that may NOT be in the Ready-only
   * list (autoConnect off, or just disconnected).  Use a literal known key as
   * a fallback; only try the Ready list to resolve convenient aliases or to
   * select the sole Ready device when `device` was omitted.
   */
  async _knownKey(options) {
    const provided = options.device;
    if (provided !== undefined) {
      if (typeof provided !== 'string' || provided.trim() === '') {
        throw new TypeError('device 必须是非空字符串（会话 key、MAC 或型号）');
      }
      try {
        const ready = await this._devices(0, options.signal);
        return this._select(ready, provided).key;
      } catch (error) {
        if (options.signal?.aborted) throw options.signal.reason ?? error;
        // Only a simple "no match" may fall back to a literal key.  Ambiguous
        // model matches, SDK read failures, and cancellation must surface.
        if (error instanceof Error && error.message.startsWith('没有匹配')) return provided.trim();
        throw error;
      }
    }
    const ready = await this._devices(options.waitMs, options.signal);
    if (ready.length === 0) {
      throw new Error('当前没有就绪设备；connect/disconnect 对未就绪设备请显式传 device=已知会话 key。');
    }
    return this._select(ready, undefined).key;
  }

  _writeResult(action, selected, info) {
    return {
      ok: true,
      accepted: true,
      action,
      key: selected.key,
      device: { model: selected.summary.model, mac: selected.summary.mac, connection: selected.summary.connection },
      ...info,
      note: '写入调用已被 SDK 接受。设备快照是缓存，可能不会立刻反映新值；可重新连接后读取验证。',
    };
  }
}

export const _internals = {
  addonFilename,
  parseBuildInfo,
  parseDevices,
  summarizeDevice,
  normalizeMac,
  scaleRgb,
};
