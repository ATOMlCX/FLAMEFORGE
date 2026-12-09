/**
 * TypeScript <-> Rust Lite Engine Bridge
 *
 * Supports:
 * 1. Native Rust via Tauri v2 desktop IPC (`ff_rust_engine_info`, `ff_rust_dispatch_timeline`)
 * 2. Optional lazy-loaded WebAssembly module (`/wasm/ff_wasm.js`) when compiled & present
 * 3. Injectable adapter for deterministic cross-engine unit tests
 *
 * Guarantees safe fallback to FrameForge Pro (TypeScript) whenever Rust is unavailable,
 * incompatible with the current browser/platform, or encounters a runtime error.
 */

import type { ProjectData, TimelineClip } from '../types/project';

export type RustEngineTarget = 'rust-native' | 'rust-wasm';

export interface RustEngineCapabilities {
  engineId: RustEngineTarget;
  protocolVersion: string;
  schemaVersion: number;
  crates: string[];
  supportsTimelineMath: boolean;
  supportsKeyframeEval: boolean;
  supportsRenderPlan: boolean;
  supportsEffectValidation: boolean;
  supportsAudioEnvelope: boolean;
  supportsExportPlan: boolean;
  supportsWasmThreads: boolean;
}

export interface RustBridgeStatus {
  available: boolean;
  target: RustEngineTarget | null;
  wasmSupportedInBrowser: boolean;
  tauriNativeDetected: boolean;
  capabilities: RustEngineCapabilities | null;
  verifiedSelfTest: boolean;
  executedRustOps: number;
  lastExecutedOp: string | null;
  lastExecutedEngine: 'ts-pro' | RustEngineTarget | null;
  reason: string;
  lastError: string | null;
  probedAt: number;
}

export type RustTimelineCommand =
  | { op: 'snap_to_frame'; seconds: number; fps: number }
  | { op: 'compute_project_duration'; clips: TimelineClip[]; caption_end_times?: number[] }
  | {
      op: 'find_snap_time';
      target_time: number;
      clips: TimelineClip[];
      playhead_time: number;
      beat_markers: number[];
      exclude_clip_ids: string[];
      threshold_seconds: number;
    }
  | { op: 'split_clip'; clip: TimelineClip; split_time: number; fps: number; new_id: string }
  | {
      op: 'trim_clip';
      clip: TimelineClip;
      edge: 'left' | 'right';
      new_time: number;
      fps: number;
      max_media_duration?: number;
    }
  | { op: 'ripple_delete'; clips: TimelineClip[]; clip_ids: string[]; fps: number }
  | { op: 'insert_ripple'; clips: TimelineClip[]; new_clip: TimelineClip; fps: number }
  | { op: 'overwrite_clip'; clips: TimelineClip[]; new_clip: TimelineClip; fps: number }
  | { op: 'evaluate_clip'; clip: TimelineClip; local_time: number }
  | { op: 'build_frame_plan'; project: ProjectData; playhead_time: number }
  | { op: 'detect_static_span'; project: ProjectData; prev_time_sec: number; next_time_sec: number }
  | { op: 'build_export_plan'; project: ProjectData; fps: number; bitrate_mbps: number }
  | { op: 'supported_effects' };

export function isCommandSupportedByCapabilities(
  op: RustTimelineCommand['op'],
  capabilities: RustEngineCapabilities | null
): boolean {
  if (!capabilities) return false;
  switch (op) {
    case 'snap_to_frame':
    case 'compute_project_duration':
    case 'find_snap_time':
    case 'split_clip':
    case 'trim_clip':
    case 'ripple_delete':
    case 'insert_ripple':
    case 'overwrite_clip':
      return capabilities.supportsTimelineMath;
    case 'evaluate_clip':
      return capabilities.supportsKeyframeEval;
    case 'build_frame_plan':
    case 'detect_static_span':
      return capabilities.supportsRenderPlan;
    case 'build_export_plan':
      return capabilities.supportsExportPlan;
    case 'supported_effects':
      return capabilities.supportsEffectValidation;
    default:
      return false;
  }
}

export interface RustBridgeAdapter {
  target: RustEngineTarget;
  getInfo: () => Promise<RustEngineCapabilities>;
  dispatchTimelineJson: (payloadJson: string) => Promise<string>;
}

interface TauriInternalsLike {
  invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

interface WasmModuleLike {
  default?: (moduleOrPath?: {
    module_or_path: string | URL | Response | BufferSource | WebAssembly.Module;
  }) => Promise<unknown>;
  ff_engine_info?: () => string;
  ff_dispatch_timeline_json?: (payload: string) => string;
}

const SUPPORTED_SCHEMA_VERSION = 1;

function getTauriInvoke(): TauriInternalsLike['invoke'] | null {
  if (typeof window === 'undefined') return null;
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternalsLike }).__TAURI_INTERNALS__;
  return typeof internals?.invoke === 'function' ? internals.invoke.bind(internals) : null;
}

export function isWebAssemblySupported(): boolean {
  try {
    return (
      typeof WebAssembly === 'object' &&
      typeof WebAssembly.instantiate === 'function' &&
      typeof WebAssembly.Module === 'function'
    );
  } catch {
    return false;
  }
}

function isValidCapabilities(
  caps: unknown,
  expectedTarget: RustEngineTarget
): caps is RustEngineCapabilities {
  if (!caps || typeof caps !== 'object') return false;
  const c = caps as Partial<RustEngineCapabilities>;
  return (
    c.engineId === expectedTarget &&
    c.schemaVersion === SUPPORTED_SCHEMA_VERSION &&
    typeof c.protocolVersion === 'string' &&
    Array.isArray(c.crates)
  );
}

async function verifyAdapterRoundTrip(adapter: RustBridgeAdapter): Promise<boolean> {
  const probePayload = JSON.stringify({ op: 'snap_to_frame', seconds: 1.01, fps: 30 });
  const raw = await adapter.dispatchTimelineJson(probePayload);
  const parsed = JSON.parse(raw) as { ok?: unknown; engine?: unknown; result?: unknown };
  return (
    parsed?.ok === true &&
    parsed?.engine === adapter.target &&
    typeof parsed?.result === 'number' &&
    Math.abs(parsed.result - 1.0) < 1e-6
  );
}

export class RustEngineBridge {
  private adapter: RustBridgeAdapter | null = null;
  private status: RustBridgeStatus = {
    available: false,
    target: null,
    wasmSupportedInBrowser: isWebAssemblySupported(),
    tauriNativeDetected: false,
    capabilities: null,
    verifiedSelfTest: false,
    executedRustOps: 0,
    lastExecutedOp: null,
    lastExecutedEngine: null,
    reason: 'Not probed yet — FrameForge Pro (TypeScript) active as production default.',
    lastError: null,
    probedAt: 0,
  };
  private probePromise: Promise<RustBridgeStatus> | null = null;

  getStatus(): RustBridgeStatus {
    return { ...this.status };
  }

  /**
   * Injects a custom adapter (used for deterministic cross-engine unit testing or custom host bindings).
   */
  async setCustomAdapter(adapter: RustBridgeAdapter | null): Promise<RustBridgeStatus> {
    this.adapter = adapter;
    if (!adapter) {
      this.status = {
        available: false,
        target: null,
        wasmSupportedInBrowser: isWebAssemblySupported(),
        tauriNativeDetected: Boolean(getTauriInvoke()),
        capabilities: null,
        verifiedSelfTest: false,
        executedRustOps: 0,
        lastExecutedOp: null,
        lastExecutedEngine: null,
        reason: 'Rust adapter cleared — using FrameForge Pro (TypeScript).',
        lastError: null,
        probedAt: Date.now(),
      };
      return this.getStatus();
    }

    try {
      const capabilities = await adapter.getInfo();
      if (!isValidCapabilities(capabilities, adapter.target)) {
        throw new Error(`Invalid Rust capabilities payload for ${adapter.target}`);
      }
      const roundTripOk = await verifyAdapterRoundTrip(adapter);
      if (!roundTripOk) {
        throw new Error(`Rust bridge self-test failed for ${adapter.target}`);
      }
      this.status = {
        available: true,
        target: adapter.target,
        wasmSupportedInBrowser: isWebAssemblySupported(),
        tauriNativeDetected: adapter.target === 'rust-native',
        capabilities,
        verifiedSelfTest: true,
        executedRustOps: 0,
        lastExecutedOp: null,
        lastExecutedEngine: null,
        reason:
          adapter.target === 'rust-native'
            ? `FrameForge Lite Native Rust (${capabilities.protocolVersion}) verified.`
            : `FrameForge Lite WebAssembly (${capabilities.protocolVersion}) verified.`,
        lastError: null,
        probedAt: Date.now(),
      };
    } catch (err) {
      this.adapter = null;
      const msg = err instanceof Error ? err.message : String(err);
      this.status = {
        available: false,
        target: null,
        wasmSupportedInBrowser: isWebAssemblySupported(),
        tauriNativeDetected: Boolean(getTauriInvoke()),
        capabilities: null,
        verifiedSelfTest: false,
        executedRustOps: 0,
        lastExecutedOp: null,
        lastExecutedEngine: null,
        reason: 'Rust adapter verification failed — falling back to FrameForge Pro (TypeScript).',
        lastError: msg,
        probedAt: Date.now(),
      };
    }
    return this.getStatus();
  }

  /**
   * Probes available Rust runtimes safely:
   * 1. Tauri desktop native IPC (`ff_rust_engine_info` + round-trip self-test)
   * 2. Optional compiled WebAssembly bundle (`/wasm/ff_wasm.js` + round-trip self-test)
   * Never throws; always resolves to an honest capability snapshot.
   */
  async probe(force = false): Promise<RustBridgeStatus> {
    if (!force && this.status.probedAt > 0) {
      return this.getStatus();
    }
    if (this.probePromise && !force) {
      return this.probePromise;
    }

    this.probePromise = (async () => {
      const wasmSupported = isWebAssemblySupported();
      const tauriInvoke = getTauriInvoke();
      let lastProbeError: string | null = null;

      // 1. Try Tauri native Rust commands first on Desktop
      if (tauriInvoke) {
        try {
          const infoJson = await tauriInvoke<string>('ff_rust_engine_info');
          const parsed = JSON.parse(infoJson) as unknown;
          if (isValidCapabilities(parsed, 'rust-native')) {
            const candidate: RustBridgeAdapter = {
              target: 'rust-native',
              getInfo: async () => parsed,
              dispatchTimelineJson: async (payloadJson) =>
                tauriInvoke<string>('ff_rust_dispatch_timeline', { payloadJson }),
            };
            const selfTestPassed = await verifyAdapterRoundTrip(candidate);
            if (selfTestPassed) {
              this.adapter = candidate;
              this.status = {
                available: true,
                target: 'rust-native',
                wasmSupportedInBrowser: wasmSupported,
                tauriNativeDetected: true,
                capabilities: parsed,
                verifiedSelfTest: true,
                executedRustOps: this.status.executedRustOps,
                lastExecutedOp: this.status.lastExecutedOp,
                lastExecutedEngine: this.status.lastExecutedEngine,
                reason: `Native Tauri Rust Lite bridge v${parsed.protocolVersion} verified (live UI & compositing remain TypeScript Pro).`,
                lastError: null,
                probedAt: Date.now(),
              };
              return this.getStatus();
            }
            lastProbeError = 'Native Tauri Rust self-test returned unexpected output.';
          } else {
            lastProbeError = 'Native Tauri Rust capabilities payload failed schema validation.';
          }
        } catch (err) {
          lastProbeError = err instanceof Error ? err.message : String(err);
        }
      }

      // 2. Try optional pre-built WebAssembly package in browser/PWA without breaking when absent.
      // Fetch JS glue and import via Blob URL with an explicit binary URL so Vite dev never
      // attempts to transform /public/wasm/ff_wasm.js as a source module.
      if (wasmSupported && typeof window !== 'undefined' && typeof fetch === 'function') {
        try {
          const jsUrl = new URL('/wasm/ff_wasm.js', window.location.origin).href;
          const wasmBinaryUrl = new URL('/wasm/ff_wasm_bg.wasm', window.location.origin).href;
          const jsRes = await fetch(jsUrl);
          const contentType = jsRes.headers.get('content-type') || '';
          const isJs =
            jsRes.ok &&
            (contentType.includes('javascript') || contentType.includes('ecmascript'));
          if (isJs) {
            const jsSource = await jsRes.text();
            if (!jsSource.trimStart().startsWith('<')) {
              const blobUrl = URL.createObjectURL(
                new Blob([jsSource], { type: 'text/javascript' })
              );
              let mod: WasmModuleLike;
              try {
                mod = (await import(/* @vite-ignore */ blobUrl)) as WasmModuleLike;
              } finally {
                URL.revokeObjectURL(blobUrl);
              }
              if (typeof mod.default === 'function') {
                await mod.default({ module_or_path: wasmBinaryUrl });
              }
              if (typeof mod.ff_engine_info === 'function' && typeof mod.ff_dispatch_timeline_json === 'function') {
                const info = JSON.parse(mod.ff_engine_info()) as unknown;
                if (isValidCapabilities(info, 'rust-wasm')) {
                  const dispatchFn = mod.ff_dispatch_timeline_json;
                  const candidate: RustBridgeAdapter = {
                    target: 'rust-wasm',
                    getInfo: async () => info,
                    dispatchTimelineJson: async (payloadJson) => dispatchFn(payloadJson),
                  };
                  const selfTestPassed = await verifyAdapterRoundTrip(candidate);
                  if (selfTestPassed) {
                    this.adapter = candidate;
                    this.status = {
                      available: true,
                      target: 'rust-wasm',
                      wasmSupportedInBrowser: true,
                      tauriNativeDetected: Boolean(tauriInvoke),
                      capabilities: info,
                      verifiedSelfTest: true,
                      executedRustOps: this.status.executedRustOps,
                      lastExecutedOp: this.status.lastExecutedOp,
                      lastExecutedEngine: this.status.lastExecutedEngine,
                      reason: `WebAssembly Rust Lite bridge v${info.protocolVersion} verified (live UI & compositing remain TypeScript Pro).`,
                      lastError: null,
                      probedAt: Date.now(),
                    };
                    return this.getStatus();
                  }
                  lastProbeError = 'WebAssembly Rust self-test returned unexpected output.';
                } else {
                  lastProbeError = 'WebAssembly Rust capabilities payload failed schema validation.';
                }
              }
            }
          }
        } catch (err) {
          lastProbeError = err instanceof Error ? err.message : String(err);
        }
      }

      this.adapter = null;
      this.status = {
        available: false,
        target: null,
        wasmSupportedInBrowser: wasmSupported,
        tauriNativeDetected: Boolean(tauriInvoke),
        capabilities: null,
        verifiedSelfTest: false,
        executedRustOps: 0,
        lastExecutedOp: null,
        lastExecutedEngine: 'ts-pro',
        reason: wasmSupported
          ? 'Rust runtime unavailable in this build — using FrameForge Pro (TypeScript) fallback.'
          : 'WebAssembly unavailable in this browser — using FrameForge Pro (TypeScript) fallback.',
        lastError: lastProbeError,
        probedAt: Date.now(),
      };
      return this.getStatus();
    })();

    try {
      return await this.probePromise;
    } finally {
      this.probePromise = null;
    }
  }

  /**
   * Executes a timeline command on the verified Rust adapter with guaranteed
   * fallback to the TypeScript Pro implementation on any error or unavailability.
   */
  async executeWithFallback<T>(
    command: RustTimelineCommand,
    tsFallback: () => T,
    preferRust: boolean
  ): Promise<{
    result: T;
    engineUsed: 'ts-pro' | RustEngineTarget;
    elapsedMs: number;
    fallbackTriggered: boolean;
    errorMessage?: string;
  }> {
    const start = performance.now();

    if (preferRust && this.adapter && this.status.available && this.status.verifiedSelfTest) {
      if (!isCommandSupportedByCapabilities(command.op, this.status.capabilities)) {
        const fbStart = performance.now();
        const result = tsFallback();
        const reason = `Operation "${command.op}" is not supported by ${this.adapter.target} capabilities`;
        this.status = {
          ...this.status,
          lastExecutedOp: command.op,
          lastExecutedEngine: 'ts-pro',
        };
        return {
          result,
          engineUsed: 'ts-pro',
          elapsedMs: performance.now() - fbStart,
          fallbackTriggered: true,
          errorMessage: reason,
        };
      }

      try {
        const raw = await this.adapter.dispatchTimelineJson(JSON.stringify(command));
        const parsed = JSON.parse(raw) as { ok?: unknown; engine?: unknown; result?: T };
        if (
          parsed &&
          parsed.ok === true &&
          Object.prototype.hasOwnProperty.call(parsed, 'result') &&
          parsed.engine === this.adapter.target
        ) {
          const engineUsed: RustEngineTarget = this.adapter.target;
          this.status = {
            ...this.status,
            executedRustOps: this.status.executedRustOps + 1,
            lastExecutedOp: command.op,
            lastExecutedEngine: engineUsed,
          };
          return {
            result: parsed.result as T,
            engineUsed,
            elapsedMs: performance.now() - start,
            fallbackTriggered: false,
          };
        }
        throw new Error('Malformed Rust bridge response');
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        const fbStart = performance.now();
        const result = tsFallback();
        this.status = {
          ...this.status,
          lastError: errorMessage,
          lastExecutedOp: command.op,
          lastExecutedEngine: 'ts-pro',
        };
        return {
          result,
          engineUsed: 'ts-pro',
          elapsedMs: performance.now() - fbStart,
          fallbackTriggered: true,
          errorMessage,
        };
      }
    }

    const result = tsFallback();
    this.status = {
      ...this.status,
      lastExecutedOp: command.op,
      lastExecutedEngine: 'ts-pro',
    };
    return {
      result,
      engineUsed: 'ts-pro',
      elapsedMs: performance.now() - start,
      fallbackTriggered: false,
    };
  }
}

export const rustEngineBridge = new RustEngineBridge();
