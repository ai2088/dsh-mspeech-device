#!/usr/bin/env node
// Host-side checks for the UI remote without constructing a Cordis context.
// Object.create keeps the class methods while supplying a fully fake service.

import assert from 'node:assert/strict';
import { MspeechDeviceUiRemote } from '../lib/ui-remote.js';

const calls = [];
const leasedOwners = new Set();
let started = false;
const service = {
  uiStateRequests: 0,
  uiInvokeRequests: 0,
  get started() { return started; },
  acquire(owner) { leasedOwners.add(owner); started = true; calls.push(['acquire', owner]); return true; },
  release(owner) { leasedOwners.delete(owner); if (leasedOwners.size === 0) started = false; calls.push(['release', owner]); return started; },
  status() {
    return {
      lifecycle: started ? 'active' : 'inactive',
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
remote.uiLeases = new Map();
remote.imageCache = new Map();
remote.opSeq = 0;

let state = await remote.state('before-enter');
assert.equal(state.leaseActive, false);
assert.equal(leasedOwners.size, 0);
assert.equal(service.uiStateRequests, 1);

state = await remote.enter('lease-a');
assert.equal(state.leaseActive, true);
assert.equal(state.devices[0].key, 'dev-1');
assert.equal(state.channel, 'mspeech');
assert.equal(state.sdkVersion, '1.0.1');
assert.equal(state.recentWrites.length, 1);
assert.deepEqual([...leasedOwners], ['ui:lease-a']);
assert.deepEqual(calls.at(-1), ['list', { waitMs: 0 }]);

state = await remote.state('lease-a');
assert.equal(state.leaseActive, true);
assert.equal(service.uiStateRequests, 3);

let result = await remote.invoke('lease-a', { action: 'set_dpi', key: 'dev-1', value: 1600 });
assert.deepEqual(result, { ok: true, action: 'set_dpi' });
assert.deepEqual(calls.filter(([kind]) => kind === 'setScalar').at(-1), ['setScalar', 'set_dpi', 'setDpi', { device: 'dev-1', waitMs: 0, value: 1600 }]);
assert.equal(service.uiInvokeRequests, 1);
assert.deepEqual([...leasedOwners], ['ui:lease-a']);

result = await remote.invoke('lease-a', {
  action: 'set_light', key: 'dev-1', ledType: 3,
  colors: [[0, 255, 255], [255, 0, 0]], brightness: 2,
});
assert.equal(result.ok, true);
assert.deepEqual(calls.filter(([kind]) => kind === 'setLight').at(-1), ['setLight', {
  device: 'dev-1', waitMs: 0, ledType: 3,
  colors: [[0, 255, 255], [255, 0, 0]], brightness: 2, durationMs: undefined,
}]);

result = await remote.invoke('lease-a', { action: 'set_backlight', key: 'dev-1', index: 1, value: 170 });
assert.equal(result.ok, true);
assert.deepEqual(calls.filter(([kind]) => kind === 'setBacklight').at(-1), ['setBacklight', { device: 'dev-1', waitMs: 0, index: 1, value: 170 }]);

const saved = service.setScalar;
service.setScalar = async () => { throw new Error('设备拒绝写入'); };
result = await remote.invoke('lease-a', { action: 'set_polling_rate', key: 'dev-1', value: 500 });
service.setScalar = saved;
assert.equal(result.ok, false);
assert.match(result.error.message, /设备拒绝写入/);
assert.deepEqual([...leasedOwners], ['ui:lease-a']);

await assert.rejects(
  () => remote.invoke('lease-a', { action: 'set_dpi', key: '', value: 1600 }),
  /key|Too small/i,
);

let leaveResult = await remote.leave('lease-a');
assert.equal(leaveResult.ok, true);
assert.equal(leasedOwners.size, 0);
assert.equal(service.started, false);
result = await remote.invoke('lease-a', { action: 'set_dpi', key: 'dev-1', value: 1600 });
assert.equal(result.ok, false);
assert.match(result.error.message, /重新打开设备页面/);

// A lapsed lease must not be revived by a late state() request.
state = await remote.enter('lease-b');
remote.uiLeases.set('lease-b', Date.now() - 1);
state = await remote.state('lease-b');
assert.equal(state.leaseActive, false);
assert.equal(leasedOwners.size, 0);

const image = remote.image('1044');
assert.equal(image.ok, true);
assert.match(image.image, /^data:image\/png;base64,/);
assert.equal(remote.image('9999').ok, false);

await remote.enter('lease-c');
remote.dispose();
assert.equal(remote.uiLeases.size, 0);
assert.equal(leasedOwners.size, 0);

// Any error thrown while a write is in flight must still release the
// operation owner and leave the page lease intact.
service.setScalar = async () => { throw new Error('write exploded'); };
await remote.enter('lease-d');
result = await remote.invoke('lease-d', { action: 'set_dpi', key: 'dev-1', value: 1600 });
assert.equal(result.ok, false);
assert.deepEqual([...leasedOwners], ['ui:lease-d']);
await remote.leave('lease-d');

console.log('PASS: Host UI lease state/enter/state/invoke/leave, expiry, image and failure cleanup');
