#!/usr/bin/env node
// Pure logic checks for the Assistant5-compatible light mapping.  No device
// or native library is involved (the service's addon is replaced by a stub).

import assert from 'node:assert/strict';
import { DeviceService, _internals } from '../lib/service.js';

assert.deepEqual(_internals.scaleRgb([255, 255, 255], 0), [85, 85, 85]);
assert.deepEqual(_internals.scaleRgb([255, 255, 255], 1), [170, 170, 170]);
assert.deepEqual(_internals.scaleRgb([255, 255, 255], 2), [255, 255, 255]);

const calls = [];
const fake = {
  listDevices() {
    return {
      ok: true,
      raw: JSON.stringify({
        abc: { conn_type: -1, device_type: 'mouse', product_no: '1044', mac: 'aa:bb:cc:dd:ee:ff' },
      }),
    };
  },
  setLedRgb(...args) {
    calls.push(['setLedRgb', ...args]);
    return { ok: true, code: 0 };
  },
  setRgbBacklightParam(...args) {
    calls.push(['setRgbBacklightParam', ...args]);
    return { ok: true, code: 0 };
  },
  setLedIntensity(...args) {
    calls.push(['setLedIntensity', ...args]);
    return { ok: true, code: 0 };
  },
  setDpi(...args) {
    calls.push(['setDpi', ...args]);
    return { ok: true, code: 0 };
  },
  connect(key) {
    calls.push(['connect', key]);
    return { ok: true, code: 0 };
  },
  disconnect(key) {
    calls.push(['disconnect', key]);
    return { ok: true, code: 0 };
  },
};
const service = new DeviceService({ channel: 'mspeech', waitTimeoutMs: 0 });
service.addon = fake;
service.started = true;
service.startedAt = new Date().toISOString();

let result = await service.setLight({
  ledType: 3,
  colors: [[0, 255, 255], [255, 0, 0]],
  brightness: 1,
  waitMs: 0,
});
assert.equal(result.action, 'set_light');
assert.deepEqual(calls.at(-1), ['setLedRgb', 'abc', 3, 3000, [0, 170, 170, 170, 0, 0]]);

await service.setLight({ ledType: 0, waitMs: 0 });
assert.deepEqual(calls.at(-1), ['setLedRgb', 'abc', 0, 0, []]);

await service.setLight({ ledType: 1, colors: [[255, 255, 255]], brightness: 0, waitMs: 0 });
assert.deepEqual(calls.at(-1), ['setLedRgb', 'abc', 1, 0, [85, 85, 85]]);

await service.setBacklight({ index: 1, value: 170, waitMs: 0 });
assert.deepEqual(calls.at(-1), ['setRgbBacklightParam', 'abc', 1, 170]);

await service.setLedIntensity({ value: 128, waitMs: 0 });
assert.deepEqual(calls.at(-1), ['setLedIntensity', 'abc', 1, 128]);

await service.setScalar('set_dpi', 'setDpi', { value: 1600, waitMs: 0 });
assert.deepEqual(calls.at(-1), ['setDpi', 'abc', 1600]);

await assert.rejects(
  () => service.setLight({ ledType: 2, colors: [[0, 300, 0]], waitMs: 0 }),
  /RGB 通道必须在 0..255/,
);

// A disconnected / autoConnect:false session is absent from list_devices_json;
// connect/disconnect must still be able to pass its known key straight through.
service.addon.listDevices = () => ({ ok: true, raw: '{}' });
result = await service.connect({ device: 'known-key-not-in-ready-list', waitMs: 0 });
assert.equal(result.key, 'known-key-not-in-ready-list');
assert.deepEqual(calls.at(-1), ['connect', 'known-key-not-in-ready-list']);
result = await service.disconnect({ device: 'known-key-not-in-ready-list', waitMs: 0 });
assert.deepEqual(calls.at(-1), ['disconnect', 'known-key-not-in-ready-list']);
await assert.rejects(
  () => service.connect({ waitMs: 0 }),
  /当前没有就绪设备；connect\/disconnect 对未就绪设备请显式传 device=已知会话 key/,
);

console.log('PASS: light scaling, duration defaults, setter routing, validation');
