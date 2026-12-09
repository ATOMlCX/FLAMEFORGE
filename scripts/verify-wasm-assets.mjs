#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const REQUIRED_FILES = ['ff_wasm.js', 'ff_wasm_bg.wasm', 'ff_wasm.manifest.json'];
const REQUIRED_EXPORTS = [
  'default',
  'ff_engine_info',
  'ff_snap_to_frame',
  'ff_analyze_rgba_rec709',
  'ff_dispatch_timeline_json',
];

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function assertCondition(condition, message) {
  if (!condition) {
    throw new Error(`[verify-wasm] ${message}`);
  }
}

export async function verifyWasmArtifacts(targetDir = 'dist/wasm', { quiet = false } = {}) {
  const absDir = path.resolve(process.cwd(), targetDir);
  const relDir = path.relative(process.cwd(), absDir) || '.';

  assertCondition(
    fs.existsSync(absDir) && fs.statSync(absDir).isDirectory(),
    `WASM artifact directory does not exist: ${relDir}`
  );

  for (const file of REQUIRED_FILES) {
    const fullPath = path.join(absDir, file);
    assertCondition(
      fs.existsSync(fullPath),
      `Missing required WASM artifact: ${path.relative(process.cwd(), fullPath)}`
    );
    const stat = fs.statSync(fullPath);
    const minBytes = file.endsWith('.json') ? 32 : 256;
    assertCondition(
      stat.size >= minBytes,
      `WASM artifact unexpectedly small (${stat.size} bytes): ${file}`
    );
  }

  const jsPath = path.join(absDir, 'ff_wasm.js');
  const wasmPath = path.join(absDir, 'ff_wasm_bg.wasm');
  const manifestPath = path.join(absDir, 'ff_wasm.manifest.json');

  const jsBytes = fs.readFileSync(jsPath);
  const wasmBytes = fs.readFileSync(wasmPath);

  // 1. Validate WASM binary header (\0asm version 1)
  assertCondition(
    wasmBytes.length >= 8 && wasmBytes.subarray(0, 8).equals(WASM_MAGIC),
    `Invalid WASM binary header in ${path.relative(process.cwd(), wasmPath)}`
  );

  // 2. Validate build manifest pairing between JS glue and WASM binary
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    throw new Error(`[verify-wasm] Corrupt ff_wasm.manifest.json: ${err instanceof Error ? err.message : String(err)}`);
  }

  assertCondition(
    manifest && manifest.schemaVersion === 1 && typeof manifest.buildId === 'string' && manifest.buildId.length > 0,
    'Invalid ff_wasm.manifest.json metadata (expected schemaVersion === 1 and non-empty buildId)'
  );

  const expectedJs = manifest.files?.['ff_wasm.js'];
  const expectedWasm = manifest.files?.['ff_wasm_bg.wasm'];
  assertCondition(
    expectedJs && expectedWasm,
    'ff_wasm.manifest.json is missing file integrity entries for ff_wasm.js or ff_wasm_bg.wasm'
  );

  const actualJsHash = sha256Buffer(jsBytes);
  const actualWasmHash = sha256Buffer(wasmBytes);

  assertCondition(
    expectedJs.bytes === jsBytes.length && expectedJs.sha256 === actualJsHash,
    `ff_wasm.js integrity mismatch against build manifest (buildId=${manifest.buildId}); possible stale or mismatched artifact`
  );
  assertCondition(
    expectedWasm.bytes === wasmBytes.length && expectedWasm.sha256 === actualWasmHash,
    `ff_wasm_bg.wasm integrity mismatch against build manifest (buildId=${manifest.buildId}); possible stale or mismatched artifact`
  );

  // 3. Validate WebAssembly compilation and instantiate the wasm-bindgen JS/WASM pair
  const compiledModule = await WebAssembly.compile(wasmBytes);
  const importUrl = `${pathToFileURL(jsPath).href}?verify=${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const wasmMod = await import(importUrl);

  for (const exportName of REQUIRED_EXPORTS) {
    assertCondition(
      typeof wasmMod[exportName] === 'function',
      `Required WASM JS export missing or not a function: ${exportName}`
    );
  }

  await wasmMod.default({ module_or_path: compiledModule });

  // 4. Smoke-test capability contract via ff_engine_info()
  const caps = JSON.parse(wasmMod.ff_engine_info());
  assertCondition(caps.engineId === 'rust-wasm', `Unexpected engineId: ${caps.engineId}`);
  assertCondition(caps.schemaVersion === 1, `Unexpected schemaVersion: ${caps.schemaVersion}`);
  assertCondition(caps.supportsTimelineMath === true, 'Expected supportsTimelineMath === true');
  assertCondition(caps.supportsKeyframeEval === true, 'Expected supportsKeyframeEval === true');
  assertCondition(caps.supportsRenderPlan === true, 'Expected supportsRenderPlan === true');
  assertCondition(
    caps.supportsEffectValidation === false,
    'Expected supportsEffectValidation === false (ff-wasm does not implement supported_effects)'
  );
  assertCondition(caps.supportsAudioEnvelope === false, 'Expected supportsAudioEnvelope === false');
  assertCondition(
    caps.supportsExportPlan === false,
    'Expected supportsExportPlan === false (ff-wasm does not implement build_export_plan)'
  );
  assertCondition(caps.supportsWasmThreads === false, 'Expected supportsWasmThreads === false');

  // 5. Execute real timeline operations through the instantiated WASM module
  const snapped = wasmMod.ff_snap_to_frame(1.01, 30);
  assertCondition(
    Math.abs(snapped - 1.0) < 1e-6,
    `ff_snap_to_frame(1.01, 30) returned ${snapped}, expected 1.0`
  );

  const sampleClip = {
    id: 'clip_smoke',
    mediaId: 'm1',
    kind: 'video',
    name: 'Smoke.mp4',
    trackId: 'trk_1',
    startTime: 1.0,
    duration: 4.0,
    sourceIn: 2.0,
    sourceOut: 10.0,
    speed: { rate: 2.0, reverse: false, rampPreset: 'none' },
    effects: [],
    keyframes: [
      { id: 'kf1', time: 0.5, property: 'opacity', value: 0.5, easing: 'linear' },
      { id: 'kf2', time: 3.0, property: 'opacity', value: 1.0, easing: 'linear' },
    ],
    customClipMeta: 42,
  };

  const splitResp = JSON.parse(
    wasmMod.ff_dispatch_timeline_json(
      JSON.stringify({
        op: 'split_clip',
        clip: sampleClip,
        split_time: 2.5,
        fps: 30,
        new_id: 'clip_smoke_right',
      })
    )
  );
  assertCondition(splitResp.ok === true && splitResp.engine === 'rust-wasm', 'split_clip response invalid');
  assertCondition(
    Array.isArray(splitResp.result) && splitResp.result.length === 2,
    'split_clip did not return [left, right] tuple'
  );
  const [leftClip, rightClip] = splitResp.result;
  assertCondition(Math.abs(leftClip.duration - 1.5) < 1e-6, `Unexpected leftClip.duration: ${leftClip.duration}`);
  assertCondition(Math.abs(leftClip.sourceOut - 5.0) < 1e-6, `Unexpected leftClip.sourceOut: ${leftClip.sourceOut}`);
  assertCondition(rightClip.id === 'clip_smoke_right', `Unexpected rightClip.id: ${rightClip.id}`);
  assertCondition(Math.abs(rightClip.sourceIn - 5.0) < 1e-6, `Unexpected rightClip.sourceIn: ${rightClip.sourceIn}`);
  assertCondition(
    rightClip.customClipMeta === 42,
    'split_clip dropped unknown extension field customClipMeta'
  );

  const trimResp = JSON.parse(
    wasmMod.ff_dispatch_timeline_json(
      JSON.stringify({
        op: 'trim_clip',
        clip: sampleClip,
        edge: 'right',
        new_time: 4.0,
        fps: 30,
        max_media_duration: 12.0,
      })
    )
  );
  assertCondition(
    trimResp.ok === true && Math.abs(trimResp.result.duration - 3.0) < 1e-6,
    `trim_clip returned unexpected duration: ${JSON.stringify(trimResp)}`
  );

  const framePlanResp = JSON.parse(
    wasmMod.ff_dispatch_timeline_json(
      JSON.stringify({
        op: 'build_frame_plan',
        project: {
          id: 'proj_smoke',
          name: 'Smoke Project',
          fps: 30,
          width: 1920,
          height: 1080,
          aspectRatio: '16:9',
          previewQuality: 'adaptive',
          backgroundColor: '#000000',
          tracks: [
            {
              id: 'trk_1',
              name: 'V1',
              type: 'video',
              locked: false,
              visible: true,
              muted: false,
              solo: false,
              height: 54,
              order: 1,
            },
          ],
          clips: [sampleClip],
          beatMarkers: [],
          captions: [],
          createdAt: 0,
          updatedAt: 0,
        },
        playhead_time: 2.0,
      })
    )
  );
  assertCondition(
    framePlanResp.ok === true && framePlanResp.result?.layers?.length === 1,
    `build_frame_plan failed smoke test: ${JSON.stringify(framePlanResp)}`
  );

  // 6. Verify Rec.709 pixel analysis export runs cleanly
  const scopeSummary = JSON.parse(
    wasmMod.ff_analyze_rgba_rec709(new Uint8Array([255, 255, 255, 255, 255, 255, 255, 255]))
  );
  assertCondition(
    typeof scopeSummary.avgIre === 'number' && scopeSummary.avgIre > 99.0,
    `ff_analyze_rgba_rec709 returned unexpected avgIre: ${JSON.stringify(scopeSummary)}`
  );

  // 7. Verify unsupported capabilities are rejected cleanly
  for (const unsupportedOp of ['build_export_plan', 'supported_effects']) {
    let threw = false;
    try {
      wasmMod.ff_dispatch_timeline_json(JSON.stringify({ op: unsupportedOp }));
    } catch {
      threw = true;
    }
    assertCondition(
      threw,
      `Expected unsupported op "${unsupportedOp}" to be rejected by ff-wasm`
    );
  }

  if (!quiet) {
    console.log(
      `[verify-wasm] Verified ${relDir} (buildId=${manifest.buildId}, ff_wasm.js=${jsBytes.length}B, ff_wasm_bg.wasm=${wasmBytes.length}B) — instantiation & runtime smoke tests PASSED`
    );
  }

  return {
    dir: absDir,
    buildId: manifest.buildId,
    jsBytes: jsBytes.length,
    wasmBytes: wasmBytes.length,
    capabilities: caps,
  };
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isDirectExecution) {
  const targetDir = process.argv[2] || 'dist/wasm';
  verifyWasmArtifacts(targetDir).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
