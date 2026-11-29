#!/usr/bin/env node
// Minifies src/*.js into dist/*.min.js for production (npm run build).
// The source files work as-is too; this only makes them smaller.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { transform } from 'esbuild';
import { ROOT } from './lib/admin.mjs';

const FILES = ['fs-web-experiments.js', 'fs-editor.js'];
const version = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8')).version;

await mkdir(path.join(ROOT, 'dist'), { recursive: true });
for (const file of FILES) {
  const source = await readFile(path.join(ROOT, 'src', file), 'utf8');
  const { code } = await transform(source, { minify: true, target: 'es2018', legalComments: 'none' });
  const banner = `/*! Flagsmith Web Experiments v${version} (${file}) | MIT License */\n`;
  const out = file.replace(/\.js$/, '.min.js');
  await writeFile(path.join(ROOT, 'dist', out), banner + code);
  const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
  console.log(
    `dist/${out.padEnd(26)} ${kb(Buffer.byteLength(banner + code))} (gzip ${kb(gzipSync(banner + code).length)}), source ${kb(Buffer.byteLength(source))} (gzip ${kb(gzipSync(source).length)})`
  );
}
