#!/usr/bin/env node
// Headless rendering checks for the Client UI. The view source is bundled with
// the real esbuild options except React is shared with the test's react-dom.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { DeviceUiController } from '../src/client/controller.js';
import { dictionaries } from '../src/client/i18n.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempView = path.join(root, `.ui-test-view-${process.pid}.mjs`);

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
const { window } = dom;
Object.defineProperty(globalThis, 'window', { value: window, configurable: true });
Object.defineProperty(globalThis, 'document', { value: window.document, configurable: true });
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
Object.defineProperty(globalThis, 'HTMLElement', { value: window.HTMLElement, configurable: true });
Object.defineProperty(globalThis, 'Node', { value: window.Node, configurable: true });
Object.defineProperty(globalThis, 'Event', { value: window.Event, configurable: true });
Object.defineProperty(globalThis, 'KeyboardEvent', { value: window.KeyboardEvent, configurable: true });
Object.defineProperty(window.document, 'visibilityState', { value: 'visible', configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const am50 = {
  key: 'dev-1044',
  model: '1044',
  mac: 'ff:49:05:6f:e9:ff',
  connection: 'usb',
  deviceType: 'mouse',
  dpi: 2100,
  pollingRate: 125,
  batteryMillivolts: 3724,
  batteryPercent: 93.7,
  firmwareVersion: '1.1.1.9',
  lightEffect: 3,
  lightColor: [0, 255, 255],
  lightBrightness: 255,
};

const dongle = {
  key: 'receiver',
  model: null,
  mac: null,
  connection: 'usb',
  deviceType: 'dongle',
  receiver: { dongleProductNo: '5017', dongleMac: '4d:49:05:8f:b5:b9' },
};

let viewModule;
let React;
let ReactDOMClient;
let rootHandle;
let container;
const listeners = new Set();
let state = {
  loading: false,
  data: {
    fetchedAt: Date.now(),
    lifecycle: 'active',
    error: null,
    channel: 'mspeech',
    sdkVersion: '1.0.1',
    devices: [am50, dongle],
    recentWrites: [],
    leaseActive: true,
  },
  transportError: null,
  busy: null,
};
const invocations = [];
const life = { activate: 0, deactivate: 0 };
const controller = {
  subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  snapshot() { return state; },
  publish(patch) { state = { ...state, ...patch }; for (const listener of [...listeners]) listener(); },
  activate() { life.activate += 1; },
  deactivate() { life.deactivate += 1; },
  async invoke(request) {
    invocations.push(request);
    if (controller.nextResult) return controller.nextResult;
    return { ok: true };
  },
  async refresh() {},
  nextResult: null,
};
const imageCalls = [];
const api = {
  async image(model) {
    imageCalls.push(model);
    return { ok: true, value: { ok: true, image: 'data:image/png;base64,AAAA' } };
  },
};

let language = 'zh';
let localeSnapshot = { active: 'zh' };
const localeListeners = new Set();
const locale = {
  subscribe(listener) { localeListeners.add(listener); return () => localeListeners.delete(listener); },
  getSnapshot() { return localeSnapshot; },
  bind() {
    return (key, params = {}) => {
      let text = dictionaries[language][key] ?? key;
      for (const [name, value] of Object.entries(params)) text = text.replace(`{${name}}`, String(value));
      return text;
    };
  },
};
function setLanguage(next) {
  language = next;
  localeSnapshot = { active: next };
  for (const listener of [...localeListeners]) listener();
}

function section(heading) {
  return [...container.querySelectorAll('section')].find((node) => node.querySelector('h3')?.textContent === heading);
}
function buttonByText(scope, text) {
  return [...scope.querySelectorAll('button')].find((button) => button.textContent.trim() === text);
}
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}
async function click(button) {
  await React.act(async () => {
    button.click();
    await settle();
  });
}
async function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  await React.act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}
async function changeSelect(select, value) {
  await React.act(async () => {
    select.value = String(value);
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
    await settle();
  });
}
function publishDevices(devices, extra = {}) {
  controller.publish({ data: { ...state.data, devices, ...extra } });
}

try {
  await build({
    absWorkingDir: root,
    entryPoints: ['src/client/view.jsx'],
    outfile: tempView,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    jsx: 'transform',
    loader: { '.css': 'text', '.json': 'json' },
    external: ['react', 'react-dom', 'react-dom/client'],
  });
  React = await import('react');
  ReactDOMClient = await import('react-dom/client');
  viewModule = await import(pathToFileURL(tempView).href);
  const { act } = React;

  container = window.document.createElement('div');
  window.document.body.append(container);
  await act(async () => {
    rootHandle = ReactDOMClient.createRoot(container);
    rootHandle.render(React.createElement(viewModule.MspeechSettings, { controller, locale, api }));
    await settle();
  });
  assert.equal(life.activate, 1);
  assert.match(container.textContent, /马道智能设备/);
  assert.match(container.textContent, /AM50 Pro\(e9:ff\)/);
  assert.equal(container.querySelector('.ms-instant-row'), null);
  assert.equal(container.querySelector('.ms-recent'), null);
  const hero = container.querySelector('.ms-hero');
  assert.match(hero.textContent, /94%/);
  assert.doesNotMatch(hero.textContent, /93\.7|3\.72 V|型号|当前 DPI|当前回报率/);
  assert.equal(hero.querySelector('.ms-battery-track'), null);
  assert.deepEqual([...hero.querySelectorAll('.ms-facts dt')].map((node) => node.textContent), ['连接方式', '电量', 'MAC / 序列号', '固件版本']);
  assert.match(hero.textContent, /USB/);
  assert.match(hero.textContent, /ff:49:05:6f:e9:ff/);
  assert.match(hero.textContent, /1\.1\.1\.9/);
  assert.ok(container.querySelector('img.ms-device-photo'));
  assert.deepEqual(imageCalls, ['1044']);
  assert.equal(container.querySelectorAll('.ms-device-switch button').length, 0);

  const dpi = section('DPI');
  assert.ok(dpi);
  assert.match(dpi.textContent, /可自定义/);
  assert.equal(dpi.querySelectorAll('.ms-chip').length, 4);
  assert.ok(dpi.querySelector('input'));
  assert.equal(buttonByText(dpi, '应用'), undefined);

  await click(buttonByText(dpi, '1600'));
  assert.deepEqual(invocations.at(-1), { action: 'set_dpi', key: 'dev-1044', value: 1600 });
  assert.equal(dpi.querySelector('input').value, '1600');

  await setInputValue(dpi.querySelector('input'), '2100');
  await act(async () => {
    dpi.querySelector('input').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
  });
  assert.deepEqual(invocations.at(-1), { action: 'set_dpi', key: 'dev-1044', value: 2100 });
  assert.match(container.textContent, /DPI 设置已发送/);

  await act(async () => { publishDevices([{ ...am50, dpi: 2100 }, dongle]); });
  assert.equal(dpi.querySelector('input').value, '2100');
  await setInputValue(dpi.querySelector('input'), '1200');
  await act(async () => { publishDevices([{ ...am50, dpi: 1400 }, dongle]); });
  assert.equal(dpi.querySelector('input').value, '1200');

  const polling = section('回报率');
  assert.ok(polling);
  assert.ok(buttonByText(polling, '2000 Hz'));
  await click(buttonByText(polling, '500 Hz'));
  assert.deepEqual(invocations.at(-1), { action: 'set_polling_rate', key: 'dev-1044', value: 500 });

  const light = section('灯光');
  assert.ok(light);
  assert.deepEqual([...light.querySelectorAll('select option')].map((option) => option.value), ['0', '1', '3']);
  assert.equal(light.querySelectorAll('.ms-swatches').length, 2);
  await changeSelect(light.querySelector('select'), 1);
  assert.deepEqual(invocations.at(-1), {
    action: 'set_light', key: 'dev-1044', ledType: 1,
    colors: [[0, 255, 255]], brightness: 2,
  });
  assert.equal(light.querySelectorAll('.ms-swatches').length, 1);
  await click(light.querySelector('button[aria-label="时尚红"]'));
  assert.deepEqual(invocations.at(-1), {
    action: 'set_light', key: 'dev-1044', ledType: 1,
    colors: [[255, 0, 0]], brightness: 2,
  });
  await click(buttonByText(light, '弱'));
  assert.deepEqual(invocations.at(-1), {
    action: 'set_light', key: 'dev-1044', ledType: 1,
    colors: [[255, 0, 0]], brightness: 0,
  });

  // Failed writes revert the optimistic selection rather than pretending success.
  controller.nextResult = { ok: false, error: '模拟写入失败' };
  const beforeFailure = invocations.length;
  await click(buttonByText(dpi, '800'));
  assert.ok(invocations.length > beforeFailure);
  assert.match(container.textContent, /操作失败：模拟写入失败/);
  assert.equal(buttonByText(dpi, '800').getAttribute('aria-pressed'), 'false');
  assert.equal(dpi.querySelector('input').value, '1200');
  controller.nextResult = null;

  // AM30 (1012) has fixed DPI levels. The UI shows the level label but writes
  // the option's api_value, which is an index for this model.
  const am30 = {
    ...am50, key: 'dev-1012', model: '1012', mac: 'ff:49:05:36:9c:41',
    dpi: 1, pollingRate: 125, lightEffect: 0, lightColor: [0, 0, 0], lightBrightness: 170,
    batteryMillivolts: 3980, batteryPercent: 94,
  };
  await act(async () => { publishDevices([am30, dongle]); await settle(); });
  assert.match(container.textContent, /AM30\(9c:41\)/);
  const fixedDpi = section('DPI');
  assert.match(fixedDpi.textContent, /固定档位/);
  assert.equal(fixedDpi.querySelector('input'), null);
  assert.equal(fixedDpi.querySelectorAll('.ms-chip').length, 7);
  assert.equal(buttonByText(fixedDpi, '1200').getAttribute('aria-pressed'), 'true');
  await click(buttonByText(fixedDpi, '2000'));
  assert.deepEqual(invocations.at(-1), { action: 'set_dpi', key: 'dev-1012', value: 3 });
  assert.match(container.textContent, /2000/);

  // AM60 (1042) is multi-level and has only 3 USB polling options.
  const am60 = {
    ...am50, key: 'dev-1042', model: '1042', mac: 'ff:49:05:8f:ed:95',
    dpi: 1600, pollingRate: 1000, lightEffect: 1, lightColor: [255, 0, 255], lightBrightness: 255,
    batteryMillivolts: 4079, batteryPercent: 96,
  };
  await act(async () => { publishDevices([am60, dongle]); await settle(); });
  assert.match(container.textContent, /AM60\(ed:95\)/);
  assert.doesNotMatch(container.querySelector('.ms-hero').textContent, /1042/);
  assert.match(container.querySelector('.ms-hero').textContent, /96%/);
  const dpiAm60 = section('DPI');
  assert.match(dpiAm60.textContent, /可自定义/);
  assert.equal(dpiAm60.querySelectorAll('.ms-chip').length, 4);
  const pollingAm60 = section('回报率');
  assert.deepEqual([...pollingAm60.querySelectorAll('.ms-chip')].map((button) => button.textContent.trim()), ['125 Hz', '500 Hz', '1000 Hz']);

  // If a keyboard without controls is listed first, the initial selection
  // prefers the first device that actually has settings.
  const t8 = {
    ...am50, key: 'dev-3007', model: '3007', mac: 'ff:49:05:21:be:54',
    deviceType: 'keyboard', dpi: null, pollingRate: null, lightEffect: 5,
    lightColor: null, lightBrightness: 255, batteryMillivolts: 4252, batteryPercent: 100,
  };
  await act(async () => { publishDevices([], { recentWrites: [] }); await settle(); });
  assert.match(container.textContent, /没有就绪的设备/);
  await act(async () => { publishDevices([t8, am60]); await settle(); });
  assert.match(container.textContent, /AM60\(ed:95\)/);
  assert.ok(section('灯光'));

  // Device title is localized from the catalog.
  await act(async () => { setLanguage('en'); });
  assert.match(container.textContent, /AM60\(ed:95\)/);
  assert.match(container.textContent, /View your devices/);
  assert.equal(container.querySelector('.ms-instant-row'), null);
  const wired = { ...am60, key: 'wired', model: '1016', dpi: 0, pollingRate: null, lightEffect: null };
  await act(async () => { publishDevices([wired, dongle]); await settle(); });
  assert.match(container.textContent, /M211 Wired\(ed:95\)/);

  await act(async () => { rootHandle.unmount(); });
  rootHandle = null;
  assert.ok(life.deactivate >= 1);

  // Controller lifecycle with a fake lease API. activate() opens, state()
  // polls, invoke() writes, deactivate() leaves, and no timer remains.
  const apiCalls = [];
  const apiController = {
    async enter(leaseId) {
      apiCalls.push(['enter', leaseId]);
      return { ok: true, value: { leaseActive: true, lifecycle: 'active', devices: [] } };
    },
    async state(leaseId) {
      apiCalls.push(['state', leaseId]);
      return { ok: true, value: { leaseActive: true, lifecycle: 'active', devices: [] } };
    },
    async invoke(leaseId, request) {
      apiCalls.push(['invoke', leaseId, request]);
      if (request.action === 'set_dpi') return { ok: true, value: { ok: false, error: { message: '模拟设备拒绝' } } };
      return { ok: true, value: { ok: true, action: request.action } };
    },
    async leave(leaseId) { apiCalls.push(['leave', leaseId]); return { ok: true }; },
  };
  const theController = new DeviceUiController(apiController);
  theController.activate();
  await theController.ensureLease();
  assert.equal(theController.snapshot().data.lifecycle, 'active');
  await theController.refresh();
  const failed = await theController.invoke({ action: 'set_dpi', key: 'dev-1', value: 1600 });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /模拟设备拒绝/);
  assert.equal(theController.snapshot().busy, null);
  theController.deactivate();
  await settle();
  assert.ok(apiCalls.some(([kind]) => kind === 'leave'));
  assert.equal(theController.timer, null);
  theController.dispose();

  console.log('PASS: catalog UI, photo hero, immediate DPI/polling/light writes, fixed-index DPI, localization and controller');
} finally {
  if (rootHandle) await React.act(async () => { rootHandle.unmount(); });
  fs.rmSync(tempView, { force: true });
  dom.window.close();
}
