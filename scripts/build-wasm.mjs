#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { verifyWasmArtifacts } from './verify-wasm-assets.mjs';

const rootDir = process.cwd();
const publicWasmDir = path.join(rootDir, 'public', 'wasm');
const targetRoot = path.join(rootDir, 'rust-engine', 'target');
const stagingDir = path.join(targetRoot, `wasm-staging-${process.pid}-${Date.now()}`);
const lockfilePath = path.join(rootDir, 'rust-engine', 'Cargo.lock');

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return {
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    bytes: buf.length,
  };
}

function promoteDirectoryAtomically(srcDir, destDir) {
  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  fs.rmSync(destDir, { recursive: true, force: true });
  try {
    fs.renameSync(srcDir, destDir);
  } catch (err) {
    if (err && err.code === 'EXDEV') {
      fs.cpSync(srcDir, destDir, { recursive: true });
      fs.rmSync(srcDir, { recursive: true, force: true });
    } else {
      throw err;
    }
  }
}

async function main() {
  // Always clear previous public/wasm first so a failed build can never leave stale artifacts behind.
  fs.rmSync(publicWasmDir, { recursive: true, force: true });
  fs.mkdirSync(stagingDir, { recursive: true });

  try {
    const args = [
      'build',
      'rust-engine/bindings/wasm',
      '--target',
      'web',
      '--release',
      '--out-dir',
      stagingDir,
    ];

    if (fs.existsSync(lockfilePath)) {
      args.push('--', '--locked');
    }

    console.log(`[build-wasm] Running: wasm-pack ${args.join(' ')}`);
    execFileSync('wasm-pack', args, {
      cwd: rootDir,
      stdio: 'inherit',
      env: process.env,
    });

    for (const extraFile of ['.gitignore', 'package.json', 'README.md']) {
      fs.rmSync(path.join(stagingDir, extraFile), { force: true });
    }

    const jsPath = path.join(stagingDir, 'ff_wasm.js');
    const wasmPath = path.join(stagingDir, 'ff_wasm_bg.wasm');

    if (!fs.existsSync(jsPath) || !fs.existsSync(wasmPath)) {
      throw new Error('[build-wasm] wasm-pack did not emit both ff_wasm.js and ff_wasm_bg.wasm');
    }

    const manifest = {
      schemaVersion: 1,
      buildId: crypto.randomUUID(),
      builtAt: new Date().toISOString(),
      files: {
        'ff_wasm.js': sha256File(jsPath),
        'ff_wasm_bg.wasm': sha256File(wasmPath),
      },
    };
    fs.writeFileSync(
      path.join(stagingDir, 'ff_wasm.manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
      'utf8'
    );

    // Run full executable verification on staging BEFORE publishing to public/wasm.
    await verifyWasmArtifacts(stagingDir);

    promoteDirectoryAtomically(stagingDir, publicWasmDir);
    console.log(
      `[build-wasm] Published verified WASM artifacts atomically to ${path.relative(rootDir, publicWasmDir)} (buildId=${manifest.buildId})`
    );
  } catch (err) {
    fs.rmSync(publicWasmDir, { recursive: true, force: true });
    console.error(`[build-wasm] Build failed; public/wasm cleared:`, err instanceof Error ? err.message : String(err));
    process.exit(1);
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

main();
