import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRoutingMatrix,
  EnginePerformanceMonitor,
  resolveWorkloadEngine,
  runDualEngineBenchmark,
} from './dualEngine';
import {
  RustEngineBridge,
  type RustBridgeAdapter,
  type RustBridgeStatus,
  type RustEngineCapabilities,
} from './rustBridge';
import {
  checkProjectEffectCompatibility,
  EFFECT_REGISTRY,
} from './effectRegistry';
import {
  createDefaultAudio,
  createDefaultColorGrade,
  createDefaultSpeed,
  createDefaultTransform,
  createInitialProject,
  type TimelineClip,
} from '../types/project';
import { splitClipAtTime, snapToFrame } from './timebase';

function makeUnavailableRustStatus(): RustBridgeStatus {
  return {
    available: false,
    target: null,
    wasmSupportedInBrowser: true,
    tauriNativeDetected: false,
    capabilities: null,
    verifiedSelfTest: false,
    executedRustOps: 0,
    lastExecutedOp: null,
    lastExecutedEngine: 'ts-pro',
    reason: 'Rust runtime unavailable — using TypeScript Pro fallback.',
    lastError: null,
    probedAt: Date.now(),
  };
}

function makeVerifiedRustStatus(target: 'rust-native' | 'rust-wasm'): RustBridgeStatus {
  const isNative = target === 'rust-native';
  const caps: RustEngineCapabilities = {
    engineId: target,
    protocolVersion: '1.0.0',
    schemaVersion: 1,
    crates: ['ff-core', 'ff-timeline', 'ff-render', 'ff-effects', 'ff-export'],
    supportsTimelineMath: true,
    supportsKeyframeEval: true,
    supportsRenderPlan: true,
    supportsEffectValidation: isNative,
    supportsAudioEnvelope: false,
    supportsExportPlan: isNative,
    supportsWasmThreads: false,
  };
  return {
    available: true,
    target,
    wasmSupportedInBrowser: true,
    tauriNativeDetected: target === 'rust-native',
    capabilities: caps,
    verifiedSelfTest: true,
    executedRustOps: 0,
    lastExecutedOp: null,
    lastExecutedEngine: null,
    reason: `Verified ${target}`,
    lastError: null,
    probedAt: Date.now(),
  };
}

function makeSampleClip(id = 'clip_1'): TimelineClip {
  return {
    id,
    mediaId: 'm_1',
    kind: 'video',
    name: 'Hero.mp4',
    trackId: 'trk_vid_1',
    startTime: 0,
    duration: 6,
    sourceIn: 0,
    sourceOut: 6,
    transform: createDefaultTransform(),
    speed: createDefaultSpeed(),
    color: createDefaultColorGrade(),
    effects: [
      { id: 'fx1', type: 'film_grain', label: 'Film Grain', intensity: 40, enabled: true },
      { id: 'fx2', type: 'halftone', label: 'Halftone', intensity: 50, enabled: true },
    ],
    transitionIn: { type: 'fade', duration: 0.5, intensity: 100 },
    transitionOut: { type: 'glitch', duration: 0.4, intensity: 80 },
    keyframes: [],
    audio: { ...createDefaultAudio(), audioEffect: 'studio_voice' },
  };
}

test('Dual-Engine router NEVER selects an unavailable or unsupported Rust engine across all modes', () => {
  const unavailable = makeUnavailableRustStatus();
  for (const preference of ['automatic', 'pro', 'lite'] as const) {
    const matrix = buildRoutingMatrix({
      preference,
      rustStatus: unavailable,
      memoryPressure: 'critical',
      clipCount: 80,
    });
    assert.equal(matrix.length, 9);
    for (const row of matrix) {
      assert.equal(row.selectedEngine, 'ts-pro');
      assert.equal(row.fallbackEngine, 'ts-pro');
    }
  }

  // Even when rust-wasm IS verified, unwired workloads remain strictly on TS Pro
  const verifiedWasm = makeVerifiedRustStatus('rust-wasm');
  for (const workload of [
    'ui_interaction',
    'browser_media_api',
    'preview_compositing',
    'effect_processing',
    'video_scopes',
    'audio_processing',
    'export_pipeline',
  ] as const) {
    const route = resolveWorkloadEngine({
      workload,
      preference: 'lite',
      rustStatus: verifiedWasm,
    });
    assert.equal(route.selectedEngine, 'ts-pro', `${workload} must stay on TS Pro`);
  }
});

test('Dual-Engine router uses verified Rust in Lite mode and switches dynamically from measured latency in Automatic mode', () => {
  const verifiedNative = makeVerifiedRustStatus('rust-native');

  // Lite mode prefers verified Rust native for timeline math
  const liteRoute = resolveWorkloadEngine({
    workload: 'timeline_math',
    preference: 'lite',
    rustStatus: verifiedNative,
  });
  assert.equal(liteRoute.selectedEngine, 'rust-native');

  // Automatic mode uses local measured performance when Rust proves faster
  const perf = new EnginePerformanceMonitor();
  perf.clear();
  perf.recordLatency('timeline_math', 'ts-pro', 12.0);
  perf.recordLatency('timeline_math', 'ts-pro', 11.5);
  perf.recordLatency('timeline_math', 'rust-native', 4.2);
  perf.recordLatency('timeline_math', 'rust-native', 4.0);

  const autoFasterRust = resolveWorkloadEngine({
    workload: 'timeline_math',
    preference: 'automatic',
    rustStatus: verifiedNative,
    measuredMetrics: perf.getRecords(),
  });
  assert.equal(autoFasterRust.selectedEngine, 'rust-native');

  // When TS Pro is measured faster, Automatic mode selects TS Pro instead of assuming Rust wins
  perf.clear();
  perf.recordLatency('timeline_math', 'ts-pro', 1.2);
  perf.recordLatency('timeline_math', 'ts-pro', 1.1);
  perf.recordLatency('timeline_math', 'rust-native', 5.8);
  perf.recordLatency('timeline_math', 'rust-native', 5.6);

  const autoFasterTs = resolveWorkloadEngine({
    workload: 'timeline_math',
    preference: 'automatic',
    rustStatus: verifiedNative,
    measuredMetrics: perf.getRecords(),
  });
  assert.equal(autoFasterTs.selectedEngine, 'ts-pro');
});

test('RustEngineBridge verifies round-trip self-test, tracks executed ops, rejects bad adapters, and recovers via TS Pro', async () => {
  const bridge = new RustEngineBridge();
  const clip = makeSampleClip('c_split');

  // 1. Working mock adapter simulating exact ff-native / ff-wasm JSON protocol
  let shouldFailAfterSelfTest = false;
  const workingAdapter: RustBridgeAdapter = {
    target: 'rust-native',
    getInfo: async () => makeVerifiedRustStatus('rust-native').capabilities!,
    dispatchTimelineJson: async (payloadJson) => {
      const cmd = JSON.parse(payloadJson) as {
        op: string;
        seconds?: number;
        fps?: number;
        clip?: TimelineClip;
        split_time?: number;
        new_id?: string;
      };
      if (cmd.op === 'snap_to_frame') {
        return JSON.stringify({
          ok: true,
          engine: 'rust-native',
          result: snapToFrame(cmd.seconds ?? 0, cmd.fps ?? 30),
        });
      }
      if (shouldFailAfterSelfTest) {
        throw new Error('WASM memory trapped');
      }
      if (cmd.op === 'split_clip' && cmd.clip) {
        const res = splitClipAtTime(cmd.clip, cmd.split_time ?? 1, cmd.fps ?? 30, cmd.new_id ?? 'r');
        return JSON.stringify({ ok: true, engine: 'rust-native', result: res });
      }
      return JSON.stringify({ ok: true, engine: 'rust-native', result: null });
    },
  };

  const status = await bridge.setCustomAdapter(workingAdapter);
  assert.equal(status.available, true);
  assert.equal(status.verifiedSelfTest, true);
  assert.equal(status.target, 'rust-native');
  assert.equal(status.executedRustOps, 0);

  const okExec = await bridge.executeWithFallback(
    { op: 'split_clip', clip, split_time: 2.5, fps: 30, new_id: 'c_right' },
    () => splitClipAtTime(clip, 2.5, 30, 'c_right'),
    true
  );
  assert.equal(okExec.engineUsed, 'rust-native');
  assert.equal(okExec.fallbackTriggered, false);
  assert.ok(Array.isArray(okExec.result));
  assert.equal(okExec.result?.[1].id, 'c_right');
  assert.equal(bridge.getStatus().executedRustOps, 1);
  assert.equal(bridge.getStatus().lastExecutedEngine, 'rust-native');

  // 2. Runtime failure after self-test MUST recover safely via TypeScript fallback without throwing
  shouldFailAfterSelfTest = true;
  const recovered = await bridge.executeWithFallback(
    { op: 'split_clip', clip, split_time: 2.5, fps: 30, new_id: 'c_right_fb' },
    () => splitClipAtTime(clip, 2.5, 30, 'c_right_fb'),
    true
  );
  assert.equal(recovered.engineUsed, 'ts-pro');
  assert.equal(recovered.fallbackTriggered, true);
  assert.match(recovered.errorMessage ?? '', /WASM memory trapped/);
  assert.equal(recovered.result?.[1].id, 'c_right_fb');
  assert.equal(bridge.getStatus().lastExecutedEngine, 'ts-pro');

  // 3. Adapter returning wrong self-test result MUST NOT be marked available
  const dishonestAdapter: RustBridgeAdapter = {
    target: 'rust-wasm',
    getInfo: async () => makeVerifiedRustStatus('rust-wasm').capabilities!,
    dispatchTimelineJson: async () => JSON.stringify({ ok: true, engine: 'rust-wasm', result: 999 }),
  };
  const rejected = await bridge.setCustomAdapter(dishonestAdapter);
  assert.equal(rejected.available, false);
  assert.equal(rejected.verifiedSelfTest, false);
});

test('Shared Effect Compatibility Registry separates Rust schema recognition from rendering support and preserves all effects', () => {
  assert.ok(EFFECT_REGISTRY.length >= 60);
  for (const entry of EFFECT_REGISTRY) {
    assert.ok(entry.compatibility, `Missing compatibility metadata on ${entry.id}`);
    assert.equal(entry.compatibility!.version, 1);
    assert.deepEqual(entry.compatibility!.supportedEngines, ['ts-pro']);
    assert.equal(entry.compatibility!.previewSupport.tsPro, true);
    assert.equal(entry.compatibility!.previewSupport.rustLite, false);
    assert.equal(entry.compatibility!.exportSupport.rustLite, false);
  }

  const project = createInitialProject('Cross-Engine Project');
  project.clips = [makeSampleClip('c_fx')];
  const snapshotBefore = JSON.stringify(project);

  // On Rust targets: film_grain + fade are schema-recognized, but ZERO effects render in Rust yet -> all 5 render via TS Pro
  const rustReport = checkProjectEffectCompatibility(project, 'rust-wasm');
  assert.equal(rustReport.totalEffects, 5); // 2 effects + 2 transitions + 1 audio effect
  assert.equal(rustReport.schemaRecognizedCount, 2); // film_grain + fade descriptors recognized
  assert.equal(rustReport.nativelySupportedCount, 0); // No Rust pixel/DSP renderer yet
  assert.equal(rustReport.fallbackToTsProCount, 5); // All 5 fall back to TS Pro rendering
  assert.equal(rustReport.preservedWithoutModification, true);
  assert.equal(JSON.stringify(project), snapshotBefore);

  // On TS Pro: all 5 effects render natively
  const tsReport = checkProjectEffectCompatibility(project, 'ts-pro');
  assert.equal(tsReport.totalEffects, 5);
  assert.equal(tsReport.nativelySupportedCount, 5);
  assert.equal(tsReport.fallbackToTsProCount, 0);
  assert.equal(tsReport.preservedWithoutModification, true);
});

test('runDualEngineBenchmark returns real local measurements without mutating project state', async () => {
  const project = createInitialProject('Benchmark Subject');
  project.clips = [makeSampleClip('c_bench')];
  const before = JSON.stringify(project);

  const bench = await runDualEngineBenchmark(project);
  assert.ok(bench.measurements.timelineOpsTsMs >= 0);
  assert.ok(bench.measurements.keyframeEvalTsMs >= 0);
  assert.ok(bench.measurements.scopeRec709TsMs >= 0);
  assert.equal(bench.measurements.evictedEntries, 40);
  assert.equal(JSON.stringify(project), before);
});

test('Capability contract: WASM truthfully reports unsupported ops, falls back cleanly to TS Pro, and keeps ordinary editing ops working', async () => {
  const wasmCaps = makeVerifiedRustStatus('rust-wasm').capabilities!;
  const nativeCaps = makeVerifiedRustStatus('rust-native').capabilities!;

  // Native supports export planning & effect validation; WASM truthfully declares them unsupported.
  assert.equal(nativeCaps.supportsExportPlan, true);
  assert.equal(nativeCaps.supportsEffectValidation, true);
  assert.equal(wasmCaps.supportsExportPlan, false);
  assert.equal(wasmCaps.supportsEffectValidation, false);
  assert.equal(wasmCaps.supportsTimelineMath, true);
  assert.equal(wasmCaps.supportsKeyframeEval, true);
  assert.equal(wasmCaps.supportsRenderPlan, true);

  const dispatchedOps: string[] = [];
  const wasmAdapter: RustBridgeAdapter = {
    target: 'rust-wasm',
    getInfo: async () => wasmCaps,
    dispatchTimelineJson: async (payloadJson) => {
      const cmd = JSON.parse(payloadJson) as {
        op: string;
        seconds?: number;
        fps?: number;
        clip?: TimelineClip;
        split_time?: number;
        new_id?: string;
      };
      dispatchedOps.push(cmd.op);
      if (cmd.op === 'snap_to_frame') {
        return JSON.stringify({
          ok: true,
          engine: 'rust-wasm',
          result: snapToFrame(cmd.seconds ?? 0, cmd.fps ?? 30),
        });
      }
      if (cmd.op === 'split_clip' && cmd.clip) {
        return JSON.stringify({
          ok: true,
          engine: 'rust-wasm',
          result: splitClipAtTime(cmd.clip, cmd.split_time ?? 1, cmd.fps ?? 30, cmd.new_id ?? 'r'),
        });
      }
      throw new Error(`Unsupported WASM op: ${cmd.op}`);
    },
  };

  const bridge = new RustEngineBridge();
  const status = await bridge.setCustomAdapter(wasmAdapter);
  assert.equal(status.available, true);
  assert.equal(status.verifiedSelfTest, true);
  assert.equal(status.capabilities?.supportsExportPlan, false);
  assert.equal(status.capabilities?.supportsEffectValidation, false);

  const project = createInitialProject('Capability Test');
  const clip = makeSampleClip('c_cap');
  project.clips = [clip];

  // 1. Unsupported export plan on WASM falls back cleanly to TS Pro without hitting the WASM dispatcher.
  dispatchedOps.length = 0;
  const exportPlanFb = await bridge.executeWithFallback(
    { op: 'build_export_plan', project, fps: 30, bitrate_mbps: 8 },
    () => ({ totalFrames: 180, engine: 'ts-pro-fallback' }),
    true
  );
  assert.equal(exportPlanFb.engineUsed, 'ts-pro');
  assert.equal(exportPlanFb.fallbackTriggered, true);
  assert.equal(exportPlanFb.result.totalFrames, 180);
  assert.match(exportPlanFb.errorMessage ?? '', /not supported by rust-wasm/);
  assert.deepEqual(dispatchedOps, []);

  // 2. Unsupported effect validation on WASM also falls back cleanly to TS Pro.
  const fxFb = await bridge.executeWithFallback(
    { op: 'supported_effects' },
    () => EFFECT_REGISTRY.map((e) => e.id),
    true
  );
  assert.equal(fxFb.engineUsed, 'ts-pro');
  assert.equal(fxFb.fallbackTriggered, true);
  assert.ok(fxFb.result.length >= 60);
  assert.deepEqual(dispatchedOps, []);

  // 3. Ordinary editing operations continue working seamlessly on WASM right after fallback.
  const splitOk = await bridge.executeWithFallback(
    { op: 'split_clip', clip, split_time: 2.0, fps: 30, new_id: 'c_cap_right' },
    () => splitClipAtTime(clip, 2.0, 30, 'c_cap_right'),
    true
  );
  assert.equal(splitOk.engineUsed, 'rust-wasm');
  assert.equal(splitOk.fallbackTriggered, false);
  assert.equal(splitOk.result?.[1].id, 'c_cap_right');
  assert.deepEqual(dispatchedOps, ['split_clip']);
  assert.equal(bridge.getStatus().available, true);
  assert.equal(bridge.getStatus().lastError, null);
});

