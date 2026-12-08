#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const targetDir = process.argv[2] || 'dist/wasm';
const absDir = path.resolve(process.cwd(), targetDir);
const requiredFiles = ['ff_wasm.js', 'ff_wasm_bg.wasm'];

let failed = false;
for (const file of requiredFiles) {
  const fullPath = path.join(absDir, file);
  if (!fs.existsSync(fullPath)) {
    console.error(`[verify-wasm] Missing required WASM artifact: ${path.relative(process.cwd(), fullPath)}`);
    failed = true;
    continue;
  }
  const stat = fs.statSync(fullPath);
  if (stat.size < 256) {
    console.error(`[verify-wasm] WASM artifact unexpectedly small (${stat.size} bytes): ${file}`);
    failed = true;
    continue;
  }
  console.log(`[verify-wasm] Verified ${path.relative(process.cwd(), fullPath)} (${stat.size} bytes)`);
}

if (failed) {
  process.exit(1);
}
