#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const raw = fs.readFileSync(path.join(root, 'lib', 'device-catalog.json'), 'utf8');
const catalog = JSON.parse(raw);
const models = catalog.models;

assert.equal(catalog.schema, 1);
assert.equal(Object.keys(models).length, 69);
assert.equal(Object.values(models).filter((entry) => entry.image).length, 67);
assert.equal(Object.values(models).filter((entry) => entry.dpi).length, 50);
assert.equal(Object.values(models).filter((entry) => entry.polling).length, 12);
assert.equal(Object.values(models).filter((entry) => entry.light).length, 12);
assert.equal(raw.includes('"functions"'), false);
assert.equal(raw.includes('device_dpi'), false);

for (const [model, entry] of Object.entries(models)) {
  assert.ok(entry.name.zh && entry.name.en, `${model}: missing localized name`);
  if (entry.image) {
    const file = path.join(root, entry.image);
    assert.ok(fs.existsSync(file) && fs.statSync(file).size > 0, `${model}: missing image ${entry.image}`);
    assert.ok(entry.image.startsWith(`assets/devices/${model}/`), `${model}: image outside model folder`);
  }
  if (entry.dpi) {
    assert.ok(entry.dpi.options.length > 0);
    for (const option of entry.dpi.options) {
      assert.ok(Number.isFinite(option.value) && option.label.zh && option.label.en);
    }
  }
  if (entry.light) {
    assert.equal(entry.template, 2);
    assert.ok(entry.light.effects.length > 0);
    for (const color of entry.light.colors) {
      assert.equal(color.value.length, 3);
      assert.ok(color.value.every((channel) => Number.isInteger(channel) && channel >= 0 && channel <= 255));
    }
  }
}

assert.equal(models['1044'].name.zh, 'AM50 Pro');
assert.equal(models['1044'].dpi.multiLevel, true);
assert.deepEqual(models['1044'].dpi.options.map((option) => option.value), [800, 1200, 1600, 3200]);
assert.equal(models['1042'].dpi.multiLevel, true);
assert.equal(models['1012'].dpi.multiLevel, false);
assert.deepEqual(models['1012'].dpi.options.map((option) => option.value), [0, 1, 2, 3, 4, 5, 6]);
assert.deepEqual(models['1012'].dpi.options.map((option) => option.label.zh), ['800', '1200', '1600', '2000', '3000', '4000', '5000']);
assert.equal(models['1003'].dpi.multiLevel, false);
assert.equal(models['3007'].dpi, undefined);
assert.equal(models['3007'].polling, undefined);
assert.equal(models['3007'].light, undefined);
assert.equal(models['3007'].name.en, 'T8 Spark');

console.log('PASS: simplified catalog shape, AM50 custom DPI vs fixed-index DPI, images and capability uniqueness');
