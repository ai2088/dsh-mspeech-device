#!/usr/bin/env node
// Rebuild the two Node-API bridges shipped in addon/.
//
// macOS:  clang++ universal (arm64 + x86_64), no node.lib dependency.
// Windows: MinGW-w64 x86_64; on macOS use x86_64-w64-mingw32-g++.
// Node-API functions are resolved from the host process at runtime, so
// neither build needs Node headers beyond node_api.h at compile time.

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'native', 'src', 'addon.cpp');
const outDir = path.join(root, 'addon');
const args = new Set(process.argv.slice(2));
const manifestPath = path.join(outDir, 'manifest.json');
let manifest = {};
try {
  manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
} catch {
  manifest = {};
}

function exists(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function findNodeInclude() {
  const candidates = [
    process.env.NODE_INCLUDE_DIR,
    '/opt/homebrew/include/node',
    '/usr/local/include/node',
    path.resolve(path.dirname(process.execPath), '..', 'include', 'node'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (exists(path.join(candidate, 'node_api.h'))) return candidate;
  }
  throw new Error(`node_api.h not found; set NODE_INCLUDE_DIR (tried: ${candidates.join(', ')})`);
}

function run(command, argv) {
  console.log(`+ ${command} ${argv.join(' ')}`);
  const result = spawnSync(command, argv, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status}`);
}

function which(command) {
  const result = spawnSync(command, ['--version'], { stdio: 'ignore' });
  return result.error === undefined && result.status === 0;
}

/** Content-address the binary so a plugin HMR reload cannot reuse a cached old .node path. */
function storeAddon(platformKey, builtPath) {
  const bytes = fs.readFileSync(builtPath);
  const digest = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 12);
  const finalName = path.basename(builtPath).replace(/\.node$/, `-${digest}.node`);
  const finalPath = path.join(outDir, finalName);
  if (builtPath !== finalPath) {
    fs.rmSync(finalPath, { force: true });
    fs.renameSync(builtPath, finalPath);
  }
  manifest[platformKey] = finalName;
  console.log(`  stored ${finalName}`);
}

const includeDir = findNodeInclude();
fs.mkdirSync(outDir, { recursive: true });

if (process.platform === 'darwin') {
  const out = path.join(outDir, 'mspeech_device-darwin.node');
  run('clang++', [
    '-std=c++17', '-O2', '-fPIC', '-mmacosx-version-min=11.0',
    `-I${includeDir}`, '-arch', 'arm64', '-arch', 'x86_64',
    '-dynamiclib', '-undefined', 'dynamic_lookup',
    '-o', out, source,
  ]);
  const check = spawnSync('lipo', ['-archs', out], { encoding: 'utf8' });
  console.log(`  ${out}: ${check.stdout.trim()}`);
  storeAddon('darwin', out);
}

if (!args.has('--no-windows')) {
  const cross = process.platform === 'darwin' ? 'x86_64-w64-mingw32-g++' : (process.platform === 'win32' ? 'g++' : null);
  if (cross !== null && which(cross)) {
    const out = path.join(outDir, 'mspeech_device-win32-x64.node');
    run(cross, [
      '-std=c++17', '-Os', '-s', '-shared', '-static', '-static-libgcc', '-static-libstdc++',
      `-I${includeDir}`, '-o', out, source,
    ]);
    const check = spawnSync(cross === 'g++' ? 'objdump' : `${cross.slice(0, cross.length - 3)}objdump`, ['-p', out], { encoding: 'utf8' });
    const exported = check.stdout.includes('napi_register_module_v1');
    console.log(`  ${out}: napi_register_module_v1=${exported}`);
    if (!exported) throw new Error('Windows addon is missing napi_register_module_v1');
    storeAddon('win32-x64', out);
  } else {
    console.log('Windows addon not rebuilt (no MinGW-w64 compiler on PATH). The checked-in win32-x64 binary remains in use.');
  }
}

fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(`  ${manifestPath}`);
