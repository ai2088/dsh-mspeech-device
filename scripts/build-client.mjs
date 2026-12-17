#!/usr/bin/env node
// Bundle the browser half of the plugin into the single file that the DSH
// Client module loader evaluates inside window.__ModuleLoader__.load().
// React stays external because the loader provides the Host's React module.

import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { name, version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
await build({
  absWorkingDir: root,
  entryPoints: ['src/client/index.jsx'],
  outfile: 'dist/client.js',
  bundle: true,
  platform: 'browser',
  format: 'cjs',
  target: 'chrome120',
  jsx: 'transform',
  minify: true,
  loader: { '.css': 'text' },
  external: ['react'],
  legalComments: 'none',
  banner: {
    js: `window.__ModuleLoader__.load({id:${JSON.stringify(name)},factory(require){ const module={exports:{}}; const exports=module.exports;`,
  },
  footer: { js: 'return module.exports; }});' },
});
fs.writeFileSync(path.join(root, 'dist', 'build.json'), JSON.stringify({ plugin: name, version }, null, 2) + '\n');
console.log(`built dist/client.js for ${name}@${version}`);
