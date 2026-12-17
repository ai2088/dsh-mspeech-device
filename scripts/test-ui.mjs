#!/usr/bin/env node
// Headless rendering checks for the Client UI.  The view source is bundled with
// the same esbuild options as the real Client bundle except React is shared
// with the test's react-dom instance.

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
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const device = {
  key: 'dev-1',
  model: '1044',
  mac: 'aa:bb:cc:dd:ee:ff',
  connection: 'ble',
  deviceType: 'mouse',
  dpi: 2100,
  pollingRate: 125,
  batteryMillivolts: 3724,
  firmwareVersion: '1.1.1.9',
  workMode: null,
  lightEffect: 3,
  lightColor: [0, 255, 255],
  lightBrightness: 255,
  lightSpeed: null,
  ledIntensity: null,
  touchpadSensitivity: null,
  flipPage: null,
  laserMode: null,
  receiver: null,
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
    devices: [device],
    recentWrites: [],
  },
  transportError: null,
  busy: null,
};
const invocations = [];
const controller = {
  subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  snapshot() { return state; },
  publish(patch) { state = { ...state, ...patch }; for (const listener of [...listeners]) listener(); },
  async invoke(request) {
    invocations.push(request);
    if (controller.nextResult) return controller.nextResult;
    return { ok: true };
  },
  async refresh() {},
  nextResult: null,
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
async function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  await React.act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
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
    loader: { '.css': 'text' },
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
    rootHandle.render(React.createElement(viewModule.MspeechSettings, { controller, locale }));
  });

  assert.match(container.textContent, /MSpeech 设备/);
  assert.match(container.textContent, /AM50 Pro/);
  assert.match(container.textContent, /3\.72 V/);
  assert.match(container.textContent, /2100/);
  assert.ok(section('DPI'));
  assert.ok(section('灯光'));

  const dpi = section('DPI');
  await act(async () => { buttonByText(dpi, '1600').click(); });
  assert.equal(dpi.querySelector('input').value, '1600');
  await act(async () => {
    buttonByText(dpi, '应用').click();
    await Promise.resolve();
  });
  assert.deepEqual(invocations.at(-1), { action: 'set_dpi', key: 'dev-1', value: 1600 });
  assert.match(container.textContent, /DPI 设置已发送/);
  // After a successful write the draft stays, until a later device reading arrives.
  await act(async () => {
    controller.publish({ data: { ...state.data, devices: [{ ...device, dpi: 1600 }] } });
  });
  assert.equal(dpi.querySelector('input').value, '1600');
  await act(async () => {
    controller.publish({ data: { ...state.data, devices: [{ ...device, dpi: 1300 }] } });
  });
  assert.equal(dpi.querySelector('input').value, '1300');
  // An external change must not overwrite a draft the user is currently editing.
  await setInputValue(dpi.querySelector('input'), '1200');
  await act(async () => {
    controller.publish({ data: { ...state.data, devices: [{ ...device, dpi: 1400 }] } });
  });
  assert.equal(dpi.querySelector('input').value, '1200');
  await act(async () => {
    buttonByText(dpi, '应用').click();
    await Promise.resolve();
  });
  assert.deepEqual(invocations.at(-1), { action: 'set_dpi', key: 'dev-1', value: 1200 });

  const polling = section('回报率');
  assert.deepEqual([...polling.querySelectorAll('.ms-chip')].map((button) => button.textContent), ['125']);
  await setInputValue(polling.querySelector('input'), '500');
  assert.equal(polling.querySelector('input').value, '500');
  await act(async () => {
    buttonByText(polling, '应用').click();
    await Promise.resolve();
  });
  assert.deepEqual(invocations.at(-1), { action: 'set_polling_rate', key: 'dev-1', value: 500 });

  const light = section('灯光');
  assert.deepEqual([...light.querySelectorAll('select option')].map((option) => option.value), ['0', '1', '3']);
  assert.equal(light.querySelectorAll('.ms-swatches').length, 2);
  await act(async () => {
    buttonByText(light, '应用灯光').click();
    await Promise.resolve();
  });
  assert.deepEqual(invocations.at(-1), {
    action: 'set_light', key: 'dev-1', ledType: 3,
    colors: [[0, 255, 255], [255, 0, 0]], brightness: 2,
  });
  assert.match(container.textContent, /灯光设置已发送/);

  const select = light.querySelector('select');
  await act(async () => {
    select.value = '1';
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  assert.equal(light.querySelectorAll('.ms-swatches').length, 1);
  await act(async () => { light.querySelector('button[aria-label="红色"]').click(); });
  await act(async () => {
    buttonByText(light, '应用灯光').click();
    await Promise.resolve();
  });
  assert.deepEqual(invocations.at(-1), {
    action: 'set_light', key: 'dev-1', ledType: 1,
    colors: [[255, 0, 0]], brightness: 2,
  });
  await act(async () => {
    controller.publish({ data: { ...state.data, devices: [{ ...device, lightEffect: 0, lightColor: [0, 255, 255] }] } });
  });
  assert.equal(light.querySelector('select').value, '0');
  assert.equal(light.querySelectorAll('.ms-swatches').length, 0);

  controller.nextResult = { ok: false, error: '模拟写入失败' };
  await act(async () => {
    buttonByText(section('DPI'), '应用').click();
    await Promise.resolve();
  });
  assert.match(container.textContent, /操作失败：模拟写入失败/);
  controller.nextResult = null;

  // A device model without capability data gets no preset chips and no RGB
  // light controls (the raw tool still remains available).
  const unknownDevice = {
    ...device, key: 'dev-2', model: '9999', dpi: null, pollingRate: null,
    lightEffect: 7, lightColor: null, lightBrightness: null,
  };
  await act(async () => {
    controller.publish({ data: { ...state.data, devices: [unknownDevice] } });
  });
  assert.equal(section('DPI').querySelectorAll('.ms-chip').length, 0);
  assert.equal(section('回报率').querySelectorAll('.ms-chip').length, 0);
  assert.match(container.textContent, /当前设备型号暂未开放可视化灯光控制/);
  assert.equal(section('灯光').querySelector('select'), null);

  await act(async () => {
    controller.publish({ data: { ...state.data, devices: [], recentWrites: [] } });
  });
  assert.match(container.textContent, /没有就绪的 MSpeech 设备/);
  await act(async () => {
    controller.publish({ data: { ...state.data, devices: [device] } });
  });

  await act(async () => { setLanguage('en'); });
  assert.match(container.textContent, /MSpeech devices/);
  assert.match(container.textContent, /1 connected/i);

  await act(async () => { rootHandle.unmount(); });
  rootHandle = null;

  // Controller unit checks with a fake remote API.
  let apiStateCalls = 0;
  const apiRequests = [];
  const controllerUnderTest = new DeviceUiController({
    async state() {
      apiStateCalls += 1;
      return { ok: true, value: { lifecycle: 'active', devices: [] } };
    },
    async invoke(request) {
      apiRequests.push(request);
      return request.action === 'refresh'
        ? { ok: true, value: { ok: true, action: 'refresh' } }
        : { ok: true, value: { ok: false, error: { message: '模拟设备拒绝' } } };
    },
  });
  controllerUnderTest.start();
  await controllerUnderTest.refresh();
  assert.ok(apiStateCalls >= 1);
  assert.equal(controllerUnderTest.snapshot().data.lifecycle, 'active');
  const failed = await controllerUnderTest.invoke({ action: 'set_dpi', key: 'dev-1', value: 1600 });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /模拟设备拒绝/);
  assert.equal(controllerUnderTest.snapshot().busy, null);
  controllerUnderTest.dispose();

  console.log('PASS: UI render, DPI/polling/light actions, error state, locale switch, controller');
} finally {
  if (rootHandle) {
    await React.act(async () => { rootHandle.unmount(); });
  }
  fs.rmSync(tempView, { force: true });
  dom.window.close();
}
