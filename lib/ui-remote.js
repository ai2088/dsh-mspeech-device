import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import catalog from './device-catalog.json' with { type: 'json' };
import { UI_NAMESPACE, UI_REQUEST, UI_SERVICE } from './ui-protocol.js';

const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UI_LEASE_TTL_MS = 15_000;
const SWEEP_INTERVAL_MS = 3_000;
const IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

/**
 * Host entry points for the device UI.
 *
 * Handle ownership is lease-based: a visible page calls enter() and renews its
 * lease through state()/invoke(); leave() releases it immediately, and a
 * page that disappears without a clean unmount is released by TTL. Agent tool
 * calls own a separate short lease managed in lib/tool.js. All entry points use
 * the same DeviceService, so there is still exactly one manager per process.
 */
export class MspeechDeviceUiRemote extends TypertRemoteService {
  constructor(ctx, service) {
    super(ctx, UI_SERVICE, { namespace: UI_NAMESPACE });
    this.service = service;
    this.uiLeases = new Map();
    this.imageCache = new Map();
    this.opSeq = 0;
    this.sweepTimer = setInterval(() => this.pruneLeases(), SWEEP_INTERVAL_MS);
    this.sweepTimer.unref?.();
  }

  _owner(leaseId) {
    return `ui:${leaseId}`;
  }

  _pruneExpired(now = Date.now()) {
    for (const [leaseId, expiresAt] of this.uiLeases) {
      if (expiresAt < now) this._releaseLease(leaseId);
    }
  }

  _releaseLease(leaseId) {
    if (!this.uiLeases.delete(leaseId)) return;
    this.service.release(this._owner(leaseId));
  }

  _touch(leaseId, create) {
    this._pruneExpired();
    const existing = this.uiLeases.has(leaseId);
    if (!existing && !create) return false;
    this.uiLeases.set(leaseId, Date.now() + UI_LEASE_TTL_MS);
    if (!existing || !this.service.started) this.service.acquire(this._owner(leaseId));
    return true;
  }

  pruneLeases() {
    this._pruneExpired();
  }

  async _buildState(leaseActive) {
    const status = this.service.status();
    let devices = [];
    let error = status.error?.message ?? null;

    if (this.service.started) {
      try {
        const listed = await this.service.list({ waitMs: 0 });
        devices = listed.devices;
      } catch (reason) {
        if (error === null) error = reason instanceof Error ? reason.message : String(reason);
      }
    }

    return {
      fetchedAt: Date.now(),
      lifecycle: status.lifecycle,
      error,
      channel: status.config.channel,
      sdkVersion: status.library?.build?.version ?? null,
      devices,
      recentWrites: (status.recentWrites ?? []).slice(-8),
      leaseActive,
    };
  }

  async enter(leaseId) {
    this._touch(leaseId, true);
    this.service.uiStateRequests += 1;
    return this._buildState(true);
  }

  async state(leaseId) {
    const leaseActive = this._touch(leaseId, false);
    this.service.uiStateRequests += 1;
    return this._buildState(leaseActive);
  }

  async invoke(leaseId, request) {
    const input = UI_REQUEST.parse(request);
    if (!this._touch(leaseId, false)) {
      return {
        ok: false,
        action: input.action,
        error: { message: '设备页面会话已释放，请重新打开设备页面。' },
      };
    }
    this.service.uiInvokeRequests += 1;

    const operationOwner = `ui-op:${leaseId}:${++this.opSeq}`;
    this.service.acquire(operationOwner);
    try {
      const key = input.key;
      const base = { device: key, waitMs: 0 };
      let result;
      switch (input.action) {
        case 'refresh':
          await this.service.refresh(base);
          break;
        case 'request_work_mode':
          await this.service.requestWorkMode(base);
          break;
        case 'set_dpi':
          await this.service.setScalar('set_dpi', 'setDpi', { ...base, value: input.value });
          break;
        case 'set_polling_rate':
          await this.service.setScalar('set_polling_rate', 'setPollingRate', { ...base, value: input.value });
          break;
        case 'set_sleep_time':
          await this.service.setScalar('set_sleep_time', 'setSleepTime', { ...base, value: input.value });
          break;
        case 'set_light':
          await this.service.setLight({
            ...base,
            ledType: input.ledType,
            colors: input.colors,
            brightness: input.brightness,
            durationMs: input.durationMs,
          });
          break;
        case 'set_backlight':
          await this.service.setBacklight({ ...base, index: input.index, value: input.value });
          break;
        case 'set_led_intensity':
          await this.service.setLedIntensity({ ...base, index: input.index, value: input.value });
          break;
        default:
          throw new Error(`unsupported UI action: ${input.action}`);
      }
      result = { ok: true, action: input.action };
      return result;
    } catch (reason) {
      return {
        ok: false,
        action: input.action,
        error: { message: reason instanceof Error ? reason.message : String(reason) },
      };
    } finally {
      this.service.release(operationOwner);
    }
  }

  async leave(leaseId) {
    this._pruneExpired();
    this._releaseLease(leaseId);
    return { ok: true };
  }

  image(model) {
    const entry = Object.hasOwn(catalog.models, model) ? catalog.models[model] : null;
    if (!entry?.image) return { ok: false, error: { message: 'no device image for this model' } };
    if (this.imageCache.has(model)) return { ok: true, image: this.imageCache.get(model) };

    // The path comes from the plugin-owned catalog; still verify it stays under
    // the plugin root before turning it into a data URL for the Client.
    const filePath = path.resolve(PLUGIN_DIR, entry.image);
    if (filePath !== PLUGIN_DIR && !filePath.startsWith(`${PLUGIN_DIR}${path.sep}`)) {
      return { ok: false, error: { message: 'invalid device image path' } };
    }
    let bytes;
    try {
      bytes = fs.readFileSync(filePath);
    } catch (reason) {
      return { ok: false, error: { message: `device image unavailable: ${reason instanceof Error ? reason.message : String(reason)}` } };
    }
    const mime = IMAGE_MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
    const dataUrl = `data:${mime};base64,${bytes.toString('base64')}`;
    this.imageCache.set(model, dataUrl);
    return { ok: true, image: dataUrl };
  }

  dispose() {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
    for (const leaseId of [...this.uiLeases.keys()]) this._releaseLease(leaseId);
    this.imageCache.clear();
  }
}
