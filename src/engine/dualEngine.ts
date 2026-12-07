/**
 * FrameForge Dual-Engine Hybrid Coordinator & Local Performance Measurement Engine
 *
 * Coordinates:
 * - FrameForge Pro Engine (TypeScript — production default, advanced capabilities)
 * - FrameForge Lite Engine (Rust — native Tauri / optional WebAssembly, efficiency & responsiveness)
 *
 * Enforces:
 * - Never routes a workload to an unsupported or unverified engine.
 * - Switching between Automatic, Pro, and Lite NEVER mutates or strips project data.
 * - Uses local-only measured telemetry (never uploads user media or project data).
 */

import type { DeviceCapabilitiesReport } from '../types/hybrid';
import type { ProjectData, TimelineClip } from '../types/project';
import {
  createDefaultAudio,
  createDefaultColorGrade,
  createDefaultSpeed,
  createDefaultTransform,
} from '../types/project';
import {
  computeProjectDuration,
  findSnapTime,
  rippleDeleteClips,
  snapToFrame,
  splitClipAtTime,
  trimClipBounds,
} from './timebase';
import { evaluateClipAtLocalTime } from './keyframes';
import { analyzeFrameForScopes } from './videoScopes';
import { PreviewFrameCache } from './frameCache';
import {
  type MemoryPressureLevel,
  sharedResourceManager,
} from './resourceManager';
import {
  type RustBridgeStatus,
  rustEngineBridge,
} from './rustBridge';

export type EngineModePreference = 'automatic' | 'pro' | 'lite';
export type EngineImplementationId = 'ts-pro' | 'rust-wasm' | 'rust-native';

export type HybridWorkloadKind =
  | 'ui_interaction'
  | 'timeline_math'
  | 'keyframe_eval'
  | 'preview_compositing'
  | 'effect_processing'
  | 'video_scopes'
  | 'browser_media_api'
  | 'audio_processing'
  | 'export_pipeline';

export interface WorkloadRouteDecision {
  workload: HybridWorkloadKind;
  selectedEngine: EngineImplementationId;
  fallbackEngine: 'ts-pro';
  rustEligible: boolean;
  usedFallbackBecauseUnavailable: boolean;
  reason: string;
}

export interface EngineLatencyRecord {
  workload: HybridWorkloadKind;
  engine: EngineImplementationId;
  sampleCount: number;
  ewmaMs: number;
  lastMs: number;
  updatedAt: number;
}

export interface DualEngineBenchmarkSuiteResult {
  ranAt: number;
  hardwareSummary: string;
  rustAvailable: boolean;
  rustTarget: 'rust-native' | 'rust-wasm' | null;
  projectClipCount: number;
  measurements: {
    timelineOpsTsMs: number;
    timelineOpsRustMs: number | null;
    timelineOpsCount: number;
    keyframeEvalTsMs: number;
    keyframeEvalRustMs: number | null;
    keyframeSamples: number;
    scopeRec709TsMs: number;
    cacheEvictionMs: number;
    evictedEntries: number;
    peakHeapMB: number | null;
  };
  notes: string[];
}

export interface RouteWorkloadInput {
  workload: HybridWorkloadKind;
  preference: EngineModePreference;
  rustStatus: RustBridgeStatus;
  capabilities?: DeviceCapabilitiesReport | null;
  memoryPressure?: MemoryPressureLevel;
  clipCount?: number;
  measuredMetrics?: Partial<Record<`${HybridWorkloadKind}:${EngineImplementationId}`, EngineLatencyRecord>>;
}

const LOCAL_PERF_STORAGE_KEY = 'frameforge_dual_engine_perf_v1';

/**
 * Checks whether a verified Rust bridge actually has a wired execution path
 * for the requested workload.
 *
 * Strictly returns `false` for workloads that only execute in TypeScript Pro
 * (DOM UI, Canvas2D compositing, effects, WebCodecs export, full 2D video scopes,
 * and browser Web Audio DSP).
 */
export function isWorkloadSupportedByRust(
  workload: HybridWorkloadKind,
  rustStatus: RustBridgeStatus
): boolean {
  if (
    !rustStatus.available ||
    !rustStatus.verifiedSelfTest ||
    !rustStatus.target ||
    !rustStatus.capabilities
  ) {
    return false;
  }
  const caps = rustStatus.capabilities;
  switch (workload) {
    case 'timeline_math':
      return caps.supportsTimelineMath;
    case 'keyframe_eval':
      return caps.supportsKeyframeEval;
    case 'preview_compositing':
    case 'effect_processing':
    case 'video_scopes':
    case 'audio_processing':
    case 'export_pipeline':
    case 'ui_interaction':
    case 'browser_media_api':
      return false;
  }
}

/**
 * Deterministic hybrid workload router.
 * Guarantees that an unavailable or unsupported Rust target is NEVER returned.
 */
export function resolveWorkloadEngine(input: RouteWorkloadInput): WorkloadRouteDecision {
  const {
    workload,
    preference,
    rustStatus,
    capabilities = null,
    memoryPressure = 'normal',
    clipCount = 0,
    measuredMetrics = {},
  } = input;

  // Browser-native DOM, Canvas2D, WebCodecs, and Media APIs always stay in TypeScript Pro
  if (workload === 'ui_interaction' || workload === 'browser_media_api') {
    return {
      workload,
      selectedEngine: 'ts-pro',
      fallbackEngine: 'ts-pro',
      rustEligible: false,
      usedFallbackBecauseUnavailable: false,
      reason: 'Browser UI and media APIs execute directly in FrameForge Pro (TypeScript).',
    };
  }

  const rustSupported = isWorkloadSupportedByRust(workload, rustStatus);
  const rustTarget = rustSupported ? rustStatus.target : null;

  if (!rustTarget) {
    const wantedLite = preference === 'lite';
    const bridgeCapableWorkload = workload === 'timeline_math' || workload === 'keyframe_eval';
    return {
      workload,
      selectedEngine: 'ts-pro',
      fallbackEngine: 'ts-pro',
      rustEligible: false,
      usedFallbackBecauseUnavailable: wantedLite && bridgeCapableWorkload,
      reason:
        wantedLite && bridgeCapableWorkload
          ? 'Rust runtime unavailable — using TypeScript Pro fallback (Lite low-memory budgets active).'
          : 'Executes in FrameForge Pro (TypeScript).',
    };
  }

  const tsMetric = measuredMetrics[`${workload}:ts-pro`];
  const rustMetric = measuredMetrics[`${workload}:${rustTarget}`];
  const hasComparativePerf =
    Boolean(tsMetric && rustMetric && tsMetric.sampleCount >= 2 && rustMetric.sampleCount >= 2);
  const rustMeasuredFaster =
    hasComparativePerf && rustMetric!.ewmaMs < tsMetric!.ewmaMs * 0.92;
  const tsMeasuredFaster =
    hasComparativePerf && tsMetric!.ewmaMs < rustMetric!.ewmaMs * 0.92;

  // LITE mode: prefer verified Rust implementation unless measured data shows TS is much faster
  if (preference === 'lite') {
    if (tsMeasuredFaster && memoryPressure === 'normal') {
      return {
        workload,
        selectedEngine: 'ts-pro',
        fallbackEngine: 'ts-pro',
        rustEligible: true,
        usedFallbackBecauseUnavailable: false,
        reason: `Measured TS latency (${tsMetric!.ewmaMs.toFixed(2)}ms) beat ${rustTarget} (${rustMetric!.ewmaMs.toFixed(2)}ms) on this device.`,
      };
    }
    return {
      workload,
      selectedEngine: rustTarget,
      fallbackEngine: 'ts-pro',
      rustEligible: true,
      usedFallbackBecauseUnavailable: false,
      reason: `Lite mode routing ${workload} to verified ${rustTarget} for predictable memory usage.`,
    };
  }

  // PRO mode: prefer TypeScript Pro unless verified Rust offers a clear measured advantage
  if (preference === 'pro') {
    if (rustMeasuredFaster && clipCount >= 40) {
      return {
        workload,
        selectedEngine: rustTarget,
        fallbackEngine: 'ts-pro',
        rustEligible: true,
        usedFallbackBecauseUnavailable: false,
        reason: `Pro mode using verified ${rustTarget} for large timeline (${clipCount} clips) based on measured speedup.`,
      };
    }
    return {
      workload,
      selectedEngine: 'ts-pro',
      fallbackEngine: 'ts-pro',
      rustEligible: true,
      usedFallbackBecauseUnavailable: false,
      reason: 'Pro mode prioritizes FrameForge Pro (TypeScript) capabilities.',
    };
  }

  // AUTOMATIC mode: combine real measurements, memory pressure, workload size, and runtime target
  if (rustMeasuredFaster) {
    return {
      workload,
      selectedEngine: rustTarget,
      fallbackEngine: 'ts-pro',
      rustEligible: true,
      usedFallbackBecauseUnavailable: false,
      reason: `Automatic mode selected ${rustTarget} (${rustMetric!.ewmaMs.toFixed(2)}ms vs TS ${tsMetric!.ewmaMs.toFixed(2)}ms).`,
    };
  }

  if (tsMeasuredFaster) {
    return {
      workload,
      selectedEngine: 'ts-pro',
      fallbackEngine: 'ts-pro',
      rustEligible: true,
      usedFallbackBecauseUnavailable: false,
      reason: `Automatic mode kept TypeScript Pro (${tsMetric!.ewmaMs.toFixed(2)}ms vs ${rustTarget} ${rustMetric!.ewmaMs.toFixed(2)}ms).`,
    };
  }

  const constrainedSystem =
    memoryPressure !== 'normal' ||
    capabilities?.deviceTier === 'LOW' ||
    Boolean(capabilities?.gpu.isSoftwareRenderer) ||
    clipCount >= 50;

  if (rustTarget === 'rust-native' && constrainedSystem) {
    return {
      workload,
      selectedEngine: 'rust-native',
      fallbackEngine: 'ts-pro',
      rustEligible: true,
      usedFallbackBecauseUnavailable: false,
      reason: 'Automatic mode routed batch workload to native Tauri Rust under constrained system load.',
    };
  }

  return {
    workload,
    selectedEngine: 'ts-pro',
    fallbackEngine: 'ts-pro',
    rustEligible: true,
    usedFallbackBecauseUnavailable: false,
    reason: 'Automatic mode defaults to TypeScript Pro until local benchmarks prove a Rust speedup for this workload.',
  };
}

export function buildRoutingMatrix(
  input: Omit<RouteWorkloadInput, 'workload'>
): WorkloadRouteDecision[] {
  const workloads: HybridWorkloadKind[] = [
    'ui_interaction',
    'timeline_math',
    'keyframe_eval',
    'preview_compositing',
    'effect_processing',
    'video_scopes',
    'browser_media_api',
    'audio_processing',
    'export_pipeline',
  ];
  return workloads.map((workload) => resolveWorkloadEngine({ ...input, workload }));
}

/**
 * Local-only EWMA performance monitor. Never uploads user media or project content.
 */
export class EnginePerformanceMonitor {
  private records: Partial<Record<`${HybridWorkloadKind}:${EngineImplementationId}`, EngineLatencyRecord>> = {};

  constructor() {
    this.loadFromLocalStorage();
  }

  private loadFromLocalStorage(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(LOCAL_PERF_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, EngineLatencyRecord>;
      if (parsed && typeof parsed === 'object') {
        this.records = parsed;
      }
    } catch {
      // Ignore corrupt or blocked localStorage
    }
  }

  private persist(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(LOCAL_PERF_STORAGE_KEY, JSON.stringify(this.records));
    } catch {
      // Ignore storage quota issues
    }
  }

  recordLatency(
    workload: HybridWorkloadKind,
    engine: EngineImplementationId,
    durationMs: number
  ): EngineLatencyRecord {
    const safeMs = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
    const key: `${HybridWorkloadKind}:${EngineImplementationId}` = `${workload}:${engine}`;
    const prev = this.records[key];
    const alpha = 0.35;
    const next: EngineLatencyRecord = prev
      ? {
          workload,
          engine,
          sampleCount: prev.sampleCount + 1,
          ewmaMs: Number((prev.ewmaMs * (1 - alpha) + safeMs * alpha).toFixed(3)),
          lastMs: Number(safeMs.toFixed(3)),
          updatedAt: Date.now(),
        }
      : {
          workload,
          engine,
          sampleCount: 1,
          ewmaMs: Number(safeMs.toFixed(3)),
          lastMs: Number(safeMs.toFixed(3)),
          updatedAt: Date.now(),
        };
    this.records[key] = next;
    this.persist();
    return next;
  }

  getRecords(): Partial<Record<`${HybridWorkloadKind}:${EngineImplementationId}`, EngineLatencyRecord>> {
    return { ...this.records };
  }

  clear(): void {
    this.records = {};
    this.persist();
  }
}

export const enginePerformanceMonitor = new EnginePerformanceMonitor();

function createSyntheticBenchmarkClips(count: number): TimelineClip[] {
  const clips: TimelineClip[] = [];
  for (let i = 0; i < count; i++) {
    clips.push({
      id: `bench_clip_${i}`,
      mediaId: `bench_media_${i % 4}`,
      kind: 'video',
      name: `Bench Clip ${i}`,
      trackId: i % 2 === 0 ? 'trk_vid_1' : 'trk_ovl_1',
      startTime: i * 1.5,
      duration: 1.5,
      sourceIn: 0,
      sourceOut: 1.5,
      transform: createDefaultTransform(),
      speed: createDefaultSpeed(),
      color: createDefaultColorGrade(),
      effects: [],
      transitionIn: null,
      transitionOut: null,
      keyframes: [
        { id: `kf_a_${i}`, time: 0, property: 'x', value: -80, easing: 'bezier', bezier: [0.25, 0.1, 0.25, 1] },
        { id: `kf_b_${i}`, time: 1.5, property: 'x', value: 80, easing: 'easeInOut' },
        { id: `kf_c_${i}`, time: 0, property: 'opacity', value: 0.2, easing: 'easeOut' },
        { id: `kf_d_${i}`, time: 1.5, property: 'opacity', value: 1.0, easing: 'linear' },
      ],
      audio: createDefaultAudio(),
    });
  }
  return clips;
}

/**
 * Runs a lightweight, non-destructive local benchmark measuring real execution latency
 * on the current hardware. Never mutates the active user project or uploads data.
 */
export async function runDualEngineBenchmark(
  project?: ProjectData | null
): Promise<DualEngineBenchmarkSuiteResult> {
  const rustStatus = await rustEngineBridge.probe();
  const benchClips =
    project && project.clips.length >= 6
      ? project.clips.map((c) => ({ ...c, keyframes: [...c.keyframes] }))
      : createSyntheticBenchmarkClips(24);
  const fps = project?.fps || 30;
  const notes: string[] = [];

  // 1. Timeline Operations Benchmark (TS Pro baseline: 200 multi-op cycles)
  const timelineIterations = 200;
  const tTimelineStart = performance.now();
  for (let i = 0; i < timelineIterations; i++) {
    const target = benchClips[i % benchClips.length];
    snapToFrame(target.startTime + 0.37, fps);
    computeProjectDuration(benchClips);
    findSnapTime(target.startTime + 0.04, benchClips, 1.5, [0.5, 1.0, 2.0], [target.id], 0.08);
    const split = splitClipAtTime(target, target.startTime + target.duration * 0.5, fps, `sp_${i}`);
    if (split) {
      trimClipBounds(split[0], 'right', split[0].startTime + split[0].duration * 0.8, fps);
      rippleDeleteClips([split[0], split[1]], [split[0].id], fps);
    }
  }
  const timelineOpsTsMs = Number((performance.now() - tTimelineStart).toFixed(2));

  // Optional apples-to-apples Rust Lite comparison (identical 40x split_clip workload)
  const pairedOpCount = 40;
  let timelineOpsRustMs: number | null = null;
  if (
    rustStatus.available &&
    rustStatus.verifiedSelfTest &&
    rustStatus.target &&
    rustStatus.capabilities?.supportsTimelineMath
  ) {
    const tsPairedStart = performance.now();
    for (let i = 0; i < pairedOpCount; i++) {
      const target = benchClips[i % benchClips.length];
      splitClipAtTime(target, target.startTime + target.duration * 0.5, fps, `tsp_${i}`);
    }
    const tsPairedMs = Number((performance.now() - tsPairedStart).toFixed(2));
    enginePerformanceMonitor.recordLatency('timeline_math', 'ts-pro', tsPairedMs);

    const rustStart = performance.now();
    let rustOk = true;
    for (let i = 0; i < pairedOpCount; i++) {
      const target = benchClips[i % benchClips.length];
      const exec = await rustEngineBridge.executeWithFallback(
        {
          op: 'split_clip',
          clip: target,
          split_time: target.startTime + target.duration * 0.5,
          fps,
          new_id: `rsp_${i}`,
        },
        () => splitClipAtTime(target, target.startTime + target.duration * 0.5, fps, `rsp_${i}`),
        true
      );
      if (exec.fallbackTriggered || exec.engineUsed === 'ts-pro') {
        rustOk = false;
        break;
      }
    }
    if (rustOk) {
      timelineOpsRustMs = Number((performance.now() - rustStart).toFixed(2));
      enginePerformanceMonitor.recordLatency('timeline_math', rustStatus.target, timelineOpsRustMs);
      notes.push(
        `Apples-to-apples split_clip (${pairedOpCount} ops): TS ${tsPairedMs}ms vs ${rustStatus.target} ${timelineOpsRustMs}ms.`
      );
    } else {
      notes.push('Rust bridge returned an error during timeline benchmark and safely fell back to TypeScript Pro.');
    }
  } else {
    enginePerformanceMonitor.recordLatency('timeline_math', 'ts-pro', timelineOpsTsMs);
    notes.push('Rust Lite runtime not active in this session — using TypeScript Pro fallback (baseline measured).');
  }

  // 2. Keyframe Bezier Interpolation Benchmark (1,200 TS evaluations)
  const keyframeSamples = 1200;
  const sampleClip = benchClips.find((c) => c.keyframes.length > 0) ?? createSyntheticBenchmarkClips(1)[0];
  const tKfStart = performance.now();
  for (let i = 0; i < keyframeSamples; i++) {
    const t = ((i % 100) / 100) * Math.max(0.5, sampleClip.duration);
    evaluateClipAtLocalTime(sampleClip, t);
  }
  const keyframeEvalTsMs = Number((performance.now() - tKfStart).toFixed(2));

  let keyframeEvalRustMs: number | null = null;
  if (
    rustStatus.available &&
    rustStatus.verifiedSelfTest &&
    rustStatus.target &&
    rustStatus.capabilities?.supportsKeyframeEval
  ) {
    const tsKfPairedStart = performance.now();
    for (let i = 0; i < pairedOpCount; i++) {
      const t = ((i % 20) / 20) * Math.max(0.5, sampleClip.duration);
      evaluateClipAtLocalTime(sampleClip, t);
    }
    const tsKfPairedMs = Number((performance.now() - tsKfPairedStart).toFixed(2));
    enginePerformanceMonitor.recordLatency('keyframe_eval', 'ts-pro', tsKfPairedMs);

    const rKfStart = performance.now();
    let kfRustOk = true;
    for (let i = 0; i < pairedOpCount; i++) {
      const t = ((i % 20) / 20) * Math.max(0.5, sampleClip.duration);
      const res = await rustEngineBridge.executeWithFallback(
        { op: 'evaluate_clip', clip: sampleClip, local_time: t },
        () => evaluateClipAtLocalTime(sampleClip, t),
        true
      );
      if (res.fallbackTriggered || res.engineUsed === 'ts-pro') {
        kfRustOk = false;
        break;
      }
    }
    if (kfRustOk) {
      keyframeEvalRustMs = Number((performance.now() - rKfStart).toFixed(2));
      enginePerformanceMonitor.recordLatency('keyframe_eval', rustStatus.target, keyframeEvalRustMs);
    }
  } else {
    enginePerformanceMonitor.recordLatency('keyframe_eval', 'ts-pro', keyframeEvalTsMs);
  }

  // 3. Real-Pixel Rec.709 Video Scope Analysis (240x135 frame)
  const w = 240;
  const h = 135;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    const px = i >> 2;
    rgba[i] = (px * 7) & 255;
    rgba[i + 1] = (px * 13) & 255;
    rgba[i + 2] = (px * 19) & 255;
    rgba[i + 3] = 255;
  }
  const tScopeStart = performance.now();
  analyzeFrameForScopes(rgba, w, h);
  const scopeRec709TsMs = Number((performance.now() - tScopeStart).toFixed(2));
  enginePerformanceMonitor.recordLatency('video_scopes', 'ts-pro', scopeRec709TsMs);

  // 4. Frame Cache Bounded Eviction & Disposal Check
  let closedCount = 0;
  const cache = new PreviewFrameCache<{ close: () => void }>(8);
  const tCacheStart = performance.now();
  for (let i = 0; i < 40; i++) {
    cache.set(`frame_${i}`, {
      close: () => {
        closedCount += 1;
      },
    });
  }
  cache.dispose();
  const cacheEvictionMs = Number((performance.now() - tCacheStart).toFixed(2));

  const snapshot = sharedResourceManager.getSnapshot();
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || '?' : 'Node';
  const mem =
    typeof navigator !== 'undefined' && typeof (navigator as { deviceMemory?: number }).deviceMemory === 'number'
      ? `${(navigator as { deviceMemory?: number }).deviceMemory} GB hint`
      : 'RAM hidden';

  return {
    ranAt: Date.now(),
    hardwareSummary: `${cores} logical cores · ${mem} · Pressure ${snapshot.assessment.level.toUpperCase()}`,
    rustAvailable: rustStatus.available,
    rustTarget: rustStatus.target,
    projectClipCount: benchClips.length,
    measurements: {
      timelineOpsTsMs,
      timelineOpsRustMs,
      timelineOpsCount: timelineIterations,
      keyframeEvalTsMs,
      keyframeEvalRustMs,
      keyframeSamples,
      scopeRec709TsMs,
      cacheEvictionMs,
      evictedEntries: closedCount,
      peakHeapMB: snapshot.assessment.jsHeapUsedMB,
    },
    notes,
  };
}
