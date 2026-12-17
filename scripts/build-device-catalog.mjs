#!/usr/bin/env node
// Build lib/device-catalog.json + assets/devices from an Assistant5 docs/permission
// checkout. The generated catalog intentionally keeps only fields the DSH UI
// and its Host image endpoint need: name, category/template, main image, DPI
// options, polling-rate options and the template-2 RGB light options.
//
// Usage: node scripts/build-device-catalog.mjs /path/to/Assistant5/docs/permission

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const input = process.argv[2];
if (!input) {
  console.error('usage: node scripts/build-device-catalog.mjs /path/to/Assistant5/docs/permission');
  process.exit(1);
}
const permissionRoot = path.resolve(input);
if (!fs.statSync(permissionRoot).isDirectory()) throw new Error(`not a directory: ${permissionRoot}`);

const catalogOut = path.join(root, 'lib', 'device-catalog.json');
const imagesOut = path.join(root, 'assets', 'devices');
const imageExts = new Set(['.png', '.jpg', '.jpeg', '.webp']);

function labelText(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    return value['zh-CN'] ?? value.zh ?? value['zh-TW'] ?? value.en ?? Object.values(value).find((v) => typeof v === 'string') ?? '';
  }
  return '';
}

function labelPair(...values) {
  for (const value of values) {
    const zh = labelText(value);
    if (!zh) continue;
    const en = typeof value === 'object' && value && typeof value.en === 'string' ? value.en : zh;
    return { zh, en };
  }
  return { zh: '', en: '' };
}

function numeric(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function optionLabel(option) {
  return labelPair(option?.display_name, option?.name, option?.label);
}

function normalizeOptions(options, { labeled = true } = {}) {
  const list = Array.isArray(options) ? options : [];
  return list.map((option) => {
    const value = numeric(option?.api_value ?? option?.value);
    if (value === null) throw new Error(`option without numeric api_value: ${JSON.stringify(option)}`);
    if (!labeled) return value;
    return { value, label: optionLabel(option) };
  }).filter((option) => labeled || option !== null);
}

function imageNameFromUrl(url) {
  try {
    return decodeURIComponent(path.posix.basename(new URL(url).pathname));
  } catch {
    return null;
  }
}

function pickImage(folder, files, configured) {
  const imageFiles = files.filter((file) => imageExts.has(path.extname(file).toLowerCase()));
  const byName = new Map(imageFiles.map((file) => [file, path.join(folder, file)]));
  for (const url of Array.isArray(configured) ? configured : []) {
    const name = imageNameFromUrl(url);
    if (name && byName.has(name)) return name;
  }
  if (imageFiles.length > 0) return [...imageFiles].sort()[0];
  return null;
}

function buildLight(deviceLight, template) {
  // Only the AM50-style template-2 RGB light maps directly to set_light's
  // ledType/colors/brightness arguments. Other templates (T8 backlight,
  // M520 indexed colour) stay on the raw mspeech_device tool.
  if (template !== 2 || !deviceLight || typeof deviceLight !== 'object') return null;
  if (!Array.isArray(deviceLight.effect?.options) || deviceLight.effect.options.length === 0) return null;
  const effects = deviceLight.effect.options.map((option) => ({
    value: numeric(option.api_value),
    label: labelPair(option.name, option.display_name, option.label),
  })).filter((option) => option.value !== null);
  const colors = Array.isArray(deviceLight.colors?.options)
    ? deviceLight.colors.options.map((option) => ({
        value: Array.isArray(option.api_value) ? option.api_value.map(Number) : null,
        label: optionLabel(option),
      })).filter((option) => Array.isArray(option.value) && option.value.length === 3)
    : [];
  const brightness = Array.isArray(deviceLight.brightness?.options)
    ? deviceLight.brightness.options.map((option) => ({
        value: numeric(option.api_value),
        label: labelPair(option.name, option.display_name, option.label),
      })).filter((option) => option.value !== null)
    : [];
  if (effects.length === 0) return null;
  return { effects, colors, brightness };
}

const dirs = fs.readdirSync(permissionRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

const models = {};
const missingImages = [];
fs.rmSync(imagesOut, { recursive: true, force: true });
fs.mkdirSync(imagesOut, { recursive: true });

for (const dirName of dirs) {
  const folder = path.join(permissionRoot, dirName);
  const files = fs.readdirSync(folder);
  const jsonFiles = files.filter((file) => file.endsWith('.json'));
  if (jsonFiles.length !== 1) throw new Error(`${dirName}: expected exactly one .json, got ${jsonFiles.length}`);
  const source = JSON.parse(fs.readFileSync(path.join(folder, jsonFiles[0]), 'utf8'));
  const model = String(source.device_pno ?? dirName);
  if (!/^[A-Za-z0-9_.+-]+$/.test(model)) throw new Error(`unsafe model id: ${model}`);
  if (Object.hasOwn(models, model)) throw new Error(`duplicate device model ${model}`);
  if (source.device_pno !== undefined && String(source.device_pno) !== dirName) {
    throw new Error(`folder/model mismatch: ${dirName} vs ${source.device_pno}`);
  }

  const imageFile = pickImage(folder, files, source.device_images);
  let image = null;
  if (imageFile) {
    const destinationDir = path.join(imagesOut, model);
    fs.mkdirSync(destinationDir, { recursive: true });
    fs.copyFileSync(path.join(folder, imageFile), path.join(destinationDir, imageFile));
    image = `assets/devices/${model}/${imageFile}`;
  } else {
    missingImages.push(model);
  }

  const category = source.device_type?.category ?? null;
  const template = Number.isInteger(source.template) ? source.template : null;
  const name = labelPair(source.display_name, source.ble_scan_name ?? model);
  if (!name.zh) name.zh = model;
  if (!name.en) name.en = name.zh;

  const entry = { name, category, template, image };
  if (source.ble_scan_name) entry.scanName = String(source.ble_scan_name);

  const dpi = source.device_dpi;
  if (dpi && Array.isArray(dpi.options) && dpi.options.length > 0) {
    entry.dpi = {
      multiLevel: dpi.multi_level === true,
      options: dpi.options.map((option) => ({
        value: numeric(option.api_value),
        label: optionLabel(option),
      })).filter((option) => option.value !== null),
      default: numeric(dpi.default_api_value),
    };
  }

  const polling = source.device_polling_rate;
  if (polling && typeof polling === 'object') {
    const links = {};
    for (const link of ['usb', 'ble', 'cable']) {
      if (Array.isArray(polling[link]?.options) && polling[link].options.length > 0) {
        links[link] = polling[link].options.map((option) => ({
          value: numeric(option.api_value),
          label: optionLabel(option),
        })).filter((option) => option.value !== null);
      }
    }
    if (Object.keys(links).length > 0) entry.polling = links;
  }

  const light = buildLight(source.device_light, template);
  if (light) entry.light = light;

  models[model] = entry;
}

const catalog = {
  schema: 1,
  source: 'Assistant5/docs/permission',
  models,
};
fs.writeFileSync(catalogOut, `${JSON.stringify(catalog, null, 2)}\n`);
const bytes = fs.statSync(catalogOut).size;
console.log(`wrote ${Object.keys(models).length} models to ${path.relative(root, catalogOut)} (${bytes} bytes)`);
console.log(`copied ${Object.values(models).filter((entry) => entry.image).length} primary images to ${path.relative(root, imagesOut)}`);
if (missingImages.length) console.log(`models without a local image: ${missingImages.join(', ')}`);
