#!/usr/bin/env node
// Mirrors MD-FastAPI tests/test_v5_battery_level_tools.py and adds the other
// model groups from utils.constants so UI percentages stay in sync.
import assert from 'node:assert/strict';
import { getBatteryLevel, AM60_BATTERY_LUT } from '../lib/battery.js';
import { _internals } from '../lib/service.js';

assert.equal(AM60_BATTERY_LUT.length, 22);
for (const [mv, expected] of [[4148, 100], [4010, 90], [3905, 80], [3768, 65], [3652, 50], [3559, 30], [3510, 20], [3428, 10], [3208, 2], [3007, 0]]) {
  assert.equal(getBatteryLevel('1042', mv), expected, `AM60 anchor ${mv}`);
}
assert.equal(getBatteryLevel('1042', 3700), 58);
assert.equal(getBatteryLevel('1042', 3450), 13);
assert.equal(getBatteryLevel('1042', 4200), 100);
assert.equal(getBatteryLevel('1042', 3000), 0);
assert.equal(getBatteryLevel('1042', 5000), 120);
assert.equal(getBatteryLevel('1042', 0), 0);

assert.equal(getBatteryLevel('9999', 4100), 100);
assert.equal(getBatteryLevel('9999', 3700), 80);
assert.equal(getBatteryLevel('9999', 3400), 10);
assert.equal(getBatteryLevel('9999', 2900), 0);
assert.equal(getBatteryLevel('9999', 5000), 120);
assert.equal(getBatteryLevel('1031', 4100), 100);
assert.equal(getBatteryLevel('1044', 4100), 100);
assert.equal(getBatteryLevel('1044', 3724), 38);
assert.equal(getBatteryLevel('1012', 3980), 94);
assert.equal(getBatteryLevel('M110', 1350), 100);
assert.equal(getBatteryLevel('M110', 875), 5);
assert.equal(getBatteryLevel('3007', 4200), 100);
assert.equal(getBatteryLevel('3007', 3600), 47);
assert.equal(getBatteryLevel('3007', 3400), 10);
assert.equal(getBatteryLevel('3007', 4252), 100);
assert.equal(getBatteryLevel('1044', null), null);
assert.equal(getBatteryLevel('1044', -1), null);

const summary = _internals.summarizeDevice('key', { product_no: '1042', battery: 3700, conn_type: 1 });
assert.equal(summary.batteryPercent, 58);
assert.equal(summary.lowBattery, undefined);
const low = _internals.summarizeDevice('key', { product_no: '1044', battery: 3000, conn_type: 1 });
assert.equal(low.batteryPercent, 0);
assert.equal(low.lowBattery, true);

console.log('PASS: MD-FastAPI battery curves (AM60 LUT, dry cell, keyboard, special mouse, standard) and summary integration');
