#!/usr/bin/env node
// Standalone lifecycle smoke test (no DSH required).
//
//   node scripts/test-addon.mjs
//   node scripts/test-addon.mjs --channel showcome --wait 5000
//
// It opens the manager, waits briefly for a ready device, closes it, checks
// that the handle and loader reference are gone, then opens/closes once more
// to prove the singleton can be recreated in the same process.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
function arg(name, fallback) {
  const at = argv.indexOf(name);
  return at >= 0 && argv[at + 1] ? argv[at + 1] : fallback;
}

const channel = arg('--channel', process.env.MSPEECH_CHANNEL || 'mspeech');
const waitMs = Number(arg('--wait', '1500'));
let manifest = null;
try {
  manifest = JSON.parse(fs.readFileSync(path.join(root, 'addon', 'manifest.json'), 'utf8'));
} catch {
  manifest = null;
}
let platformFile = manifest?.[`${process.platform}-${process.arch}`] ?? null;
if (platformFile === null && process.platform === 'darwin' && manifest?.darwin) platformFile = manifest.darwin;
if (platformFile === null) {
  platformFile = process.platform === 'darwin' && ['arm64', 'x64'].includes(process.arch)
    ? 'mspeech_device-darwin.node'
    : process.platform === 'win32' && process.arch === 'x64'
      ? 'mspeech_device-win32-x64.node'
      : null;
}

if (platformFile === null) {
  console.log(`SKIP: unsupported platform ${process.platform}/${process.arch}`);
  process.exit(0);
}
const addonPath = path.join(root, 'addon', platformFile);
if (!fs.existsSync(addonPath)) {
  console.error(`missing ${addonPath}; run node scripts/build-addon.mjs`);
  process.exit(1);
}
const addon = createRequire(import.meta.url)(addonPath);
const sdkRoot = process.env.MSPEECH_SDK_ROOT || path.join(root, 'native', 'showcome');

const initial = addon.status();
assert.equal(initial.open, false);
assert.equal(initial.handleHeld, false);
console.log('runtime:', JSON.stringify({ platform: process.platform, arch: process.arch, node: process.version }));
console.log('addon:', addonPath);

function open() {
  const result = addon.open({
    sdkRoot,
    channel,
    enableUsb: true,
    enableBle: true,
    pairedOnly: false,
    autoConnect: true,
    usbScanIntervalMs: 0,
  });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  const status = addon.status();
  assert.equal(status.open, true);
  assert.equal(status.handleHeld, true);
  assert.equal(status.libraryLoaded, true);
  assert.equal(status.abiVersion, 2);
  console.log('opened:', JSON.stringify({ channel: status.channel, abi: status.abiVersion, buildInfo: JSON.parse(status.buildInfo) }));
  return status;
}

function inspect(quiet = false) {
  const list = addon.listDevices();
  assert.equal(list.ok, true, JSON.stringify(list.error));
  const devices = JSON.parse(list.raw);
  if (!quiet) {
    console.log('ready devices:', Object.keys(devices).length);
    for (const [key, snapshot] of Object.entries(devices)) {
      console.log(JSON.stringify({
        key,
        model: snapshot.product_no,
        mac: snapshot.mac,
        connection: snapshot.conn_type === -1 ? 'ble' : snapshot.conn_type === 3 ? 'cable' : 'usb',
        dpi: snapshot.dpi,
        battery: snapshot.battery,
        version: snapshot.version,
        theme: snapshot.theme,
      }));
    }
  }
  return devices;
}

async function waitForInformative() {
  const deadline = Date.now() + Math.max(0, waitMs);
  let devices = inspect();
  let previous = JSON.stringify(devices);
  while (Date.now() < deadline) {
    if (Object.values(devices).some((d) => d.product_no !== undefined && (d.dpi !== undefined || d.battery !== undefined))) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
    devices = inspect(true);
    const current = JSON.stringify(devices);
    if (current !== previous) {
      console.log('snapshot update:', current);
      previous = current;
    }
  }
  return devices;
}

let status = open();
await waitForInformative();
status = addon.status();
console.log('events before close:', status.eventCount);

let closed = addon.close();
console.log('close #1:', JSON.stringify(closed));
assert.equal(closed.ok, true, JSON.stringify(closed));
assert.equal(closed.handleReleased, true);
assert.equal(closed.unloaded, true);
if (process.platform !== 'darwin') assert.equal(closed.fullyUnloaded, true);
status = addon.status();
assert.equal(status.open, false);
assert.equal(status.handleHeld, false);
assert.equal(status.libraryLoaded, false);
if (process.platform !== 'darwin') assert.equal(status.libraryMapped, false);
console.log('after close #1:', JSON.stringify({ open: status.open, handleHeld: status.handleHeld, libraryLoaded: status.libraryLoaded, libraryMapped: status.libraryMapped, fullyUnloaded: closed.fullyUnloaded }));

// Recreate in the same process.  This catches BLE-slot or Rust statics that
// were not released by destroy().  On macOS the image mapping may also still
// be discoverable after dlclose; that observation alone does not identify why.
status = open();
await new Promise((resolve) => setTimeout(resolve, 250));
closed = addon.close();
console.log('close #2:', JSON.stringify(closed));
assert.equal(closed.ok, true, JSON.stringify(closed));
assert.equal(addon.status().handleHeld, false);

const secondClose = addon.close();
assert.equal(secondClose.ok, true);
assert.equal(secondClose.alreadyClosed, true);
assert.equal(addon.status().open, false);
console.log('PASS: load -> start -> list -> destroy -> dlclose/FreeLibrary -> recreate -> close');
