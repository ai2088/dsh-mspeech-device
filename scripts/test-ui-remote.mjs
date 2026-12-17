#!/usr/bin/env node
// Host-side checks for the UI remote without constructing a Cordis context.
// Object.create keeps the class methods while supplying a fully fake service.

import assert from 'node:assert/strict';
import { MspeechDeviceUiRemote } from '../lib/ui-remote.js';

const calls = [];
const service = {
  uiStateRequests: 0,
  uiInvokeRequests: 0,
  started: true,
  status() {
    return {
      lifecycle: 'active',
      error: null,
      config: { channel: 'mspeech' },
      library: { build: { version: '1.0.1' } },
      recentWrites: [{ action: 'set_dpi', key: 'dev-1', value: 1600, at: '2026-01-01T00:00:00.000Z' }],
    };
  },
  async list(options) { calls.push(['list', options]); return { devices: [{ key: 'dev-1', dpi: 2100 }] }; },
  async refresh(options) { calls.push(['refresh', options]); },
  async setScalar(action, method, options) { calls.push(['setScalar', action, method, options]); },
  async setLight(options) { calls.push(['setLight', options]); },
  async setBacklight(options) { calls.push(['setBacklight', options]); },
  async setLedIntensity(options) { calls.push(['setLedIntensity', options]); },
};
const remote = Object.create(MspeechDeviceUiRemote.prototype);
remote.service = service;

let state = await remote.state();
assert.equal(service.uiStateRequests, 1);
assert.equal(state.lifecycle, 'active');
assert.equal(state.devices[0].key, 'dev-1');
assert.equal(state.channel, 'mspeech');
assert.equal(state.sdkVersion, '1.0.1');
assert.deepEqual(calls.at(-1), ['list', { waitMs: 0 }]);
assert.equal(state.recentWrites.length, 1);

let result = await remote.invoke({ action: 'set_dpi', key: 'dev-1', value: 1600 });
assert.deepEqual(result, { ok: true, action: 'set_dpi' });
assert.deepEqual(calls.at(-1), ['setScalar', 'set_dpi', 'setDpi', { device: 'dev-1', waitMs: 0, value: 1600 }]);
assert.equal(service.uiInvokeRequests, 1);

result = await remote.invoke({
  action: 'set_light', key: 'dev-1', ledType: 3,
  colors: [[0, 255, 255], [255, 0, 0]], brightness: 2,
});
assert.equal(result.ok, true);
assert.deepEqual(calls.at(-1), ['setLight', {
  device: 'dev-1', waitMs: 0, ledType: 3,
  colors: [[0, 255, 255], [255, 0, 0]], brightness: 2, durationMs: undefined,
}]);

result = await remote.invoke({ action: 'set_backlight', key: 'dev-1', index: 1, value: 170 });
assert.equal(result.ok, true);
assert.deepEqual(calls.at(-1), ['setBacklight', { device: 'dev-1', waitMs: 0, index: 1, value: 170 }]);

const saved = service.setScalar;
service.setScalar = async () => { throw new Error('设备拒绝写入'); };
result = await remote.invoke({ action: 'set_polling_rate', key: 'dev-1', value: 500 });
service.setScalar = saved;
assert.equal(result.ok, false);
assert.match(result.error.message, /设备拒绝写入/);
assert.equal(service.uiInvokeRequests, 4);

await assert.rejects(
  () => remote.invoke({ action: 'set_dpi', key: '', value: 1600 }),
  /key|Too small/i,
);

const savedList = service.list;
service.list = async () => { throw new Error('list failed'); };
state = await remote.state();
service.list = savedList;
assert.deepEqual(state.devices, []);
assert.match(state.error, /list failed/);

console.log('PASS: Host UI state/invoke mapping, validation and failure result');
