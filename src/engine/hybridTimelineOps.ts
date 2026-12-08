/**
 * Hybrid Dual-Engine Timeline Operation Coordinator
 *
 * Routes real timeline editing operations (split, trim, ripple delete, insert ripple,
 * overwrite) to the verified FrameForge Lite Rust bridge when selected by
 * `resolveWorkloadEngine`, with guaranteed synchronous or fallback execution in
 * FrameForge Pro (TypeScript).
 *
 * Guarantees:
 * - Zero project/clip/effect/keyframe mutation when switching modes.
 * - Zero silent failures: any Rust bridge error transparently falls back to TypeScript Pro.
 * - Real measured latency recorded locally in `enginePerformanceMonitor`.
 */

import type { DeviceCapabilitiesReport } from '../types/hybrid';
import type { TimelineClip } from '../types/project';
import {
  insertClipWithRipple,
  overwriteClipOnTrack,
  rippleDeleteClips,
  splitClipAtTime,
  trimClipBounds,
} from './timebase';
import {
  type EngineImplementationId,
  type EngineModePreference,
  type WorkloadRouteDecision,
  enginePerformanceMonitor,
  resolveWorkloadEngine,
} from './dualEngine';
import { sharedResourceManager } from './resourceManager';
import { rustEngineBridge } from './rustBridge';

export interface HybridTimelineOpContext {
  preference: EngineModePreference;
  capabilities?: DeviceCapabilitiesReport | null;
  clipCount: number;
}

export interface HybridOpExecutionResult<T> {
  result: T;
  engineUsed: EngineImplementationId;
  fallbackTriggered: boolean;
  decision: WorkloadRouteDecision;
  errorMessage?: string;
}

export function resolveTimelineOpRoute(ctx: HybridTimelineOpContext): WorkloadRouteDecision {
  const rustStatus = rustEngineBridge.getStatus();
  const resourceSnapshot = sharedResourceManager.getSnapshot();
  return resolveWorkloadEngine({
    workload: 'timeline_math',
    preference: ctx.preference,
    rustStatus,
    capabilities: ctx.capabilities ?? null,
    memoryPressure: resourceSnapshot.assessment.level,
    clipCount: ctx.clipCount,
    measuredMetrics: enginePerformanceMonitor.getRecords(),
  });
}

export function shouldUseRustForTimelineOp(ctx: HybridTimelineOpContext): boolean {
  return resolveTimelineOpRoute(ctx).selectedEngine !== 'ts-pro';
}

export async function splitClipHybrid(
  clip: TimelineClip,
  splitTime: number,
  fps: number,
  newId: string,
  ctx: HybridTimelineOpContext
): Promise<HybridOpExecutionResult<[TimelineClip, TimelineClip] | null>> {
  const decision = resolveTimelineOpRoute(ctx);
  const preferRust = decision.selectedEngine !== 'ts-pro';
  const exec = await rustEngineBridge.executeWithFallback<[TimelineClip, TimelineClip] | null>(
    {
      op: 'split_clip',
      clip,
      split_time: splitTime,
      fps,
      new_id: newId,
    },
    () => splitClipAtTime(clip, splitTime, fps, newId),
    preferRust
  );
  enginePerformanceMonitor.recordLatency('timeline_math', exec.engineUsed, exec.elapsedMs);
  return {
    result: exec.result,
    engineUsed: exec.engineUsed,
    fallbackTriggered: exec.fallbackTriggered,
    decision,
    errorMessage: exec.errorMessage,
  };
}

export async function trimClipHybrid(
  clip: TimelineClip,
  edge: 'left' | 'right',
  newTime: number,
  fps: number,
  maxMediaDuration: number | undefined,
  ctx: HybridTimelineOpContext
): Promise<HybridOpExecutionResult<TimelineClip>> {
  const decision = resolveTimelineOpRoute(ctx);
  const preferRust = decision.selectedEngine !== 'ts-pro';
  const exec = await rustEngineBridge.executeWithFallback<TimelineClip>(
    {
      op: 'trim_clip',
      clip,
      edge,
      new_time: newTime,
      fps,
      max_media_duration: maxMediaDuration,
    },
    () => trimClipBounds(clip, edge, newTime, fps, maxMediaDuration),
    preferRust
  );
  enginePerformanceMonitor.recordLatency('timeline_math', exec.engineUsed, exec.elapsedMs);
  return {
    result: exec.result,
    engineUsed: exec.engineUsed,
    fallbackTriggered: exec.fallbackTriggered,
    decision,
    errorMessage: exec.errorMessage,
  };
}

export async function rippleDeleteHybrid(
  clips: TimelineClip[],
  clipIds: string[],
  fps: number,
  ctx: HybridTimelineOpContext
): Promise<HybridOpExecutionResult<TimelineClip[]>> {
  const decision = resolveTimelineOpRoute(ctx);
  const preferRust = decision.selectedEngine !== 'ts-pro';
  const exec = await rustEngineBridge.executeWithFallback<TimelineClip[]>(
    {
      op: 'ripple_delete',
      clips,
      clip_ids: clipIds,
      fps,
    },
    () => rippleDeleteClips(clips, clipIds, fps),
    preferRust
  );
  enginePerformanceMonitor.recordLatency('timeline_math', exec.engineUsed, exec.elapsedMs);
  return {
    result: exec.result,
    engineUsed: exec.engineUsed,
    fallbackTriggered: exec.fallbackTriggered,
    decision,
    errorMessage: exec.errorMessage,
  };
}

export async function insertRippleHybrid(
  clips: TimelineClip[],
  newClip: TimelineClip,
  fps: number,
  ctx: HybridTimelineOpContext
): Promise<HybridOpExecutionResult<TimelineClip[]>> {
  const decision = resolveTimelineOpRoute(ctx);
  const preferRust = decision.selectedEngine !== 'ts-pro';
  const exec = await rustEngineBridge.executeWithFallback<TimelineClip[]>(
    {
      op: 'insert_ripple',
      clips,
      new_clip: newClip,
      fps,
    },
    () => insertClipWithRipple(clips, newClip, fps),
    preferRust
  );
  enginePerformanceMonitor.recordLatency('timeline_math', exec.engineUsed, exec.elapsedMs);
  return {
    result: exec.result,
    engineUsed: exec.engineUsed,
    fallbackTriggered: exec.fallbackTriggered,
    decision,
    errorMessage: exec.errorMessage,
  };
}

export async function overwriteClipHybrid(
  clips: TimelineClip[],
  newClip: TimelineClip,
  fps: number,
  ctx: HybridTimelineOpContext
): Promise<HybridOpExecutionResult<TimelineClip[]>> {
  const decision = resolveTimelineOpRoute(ctx);
  const preferRust = decision.selectedEngine !== 'ts-pro';
  const exec = await rustEngineBridge.executeWithFallback<TimelineClip[]>(
    {
      op: 'overwrite_clip',
      clips,
      new_clip: newClip,
      fps,
    },
    () => overwriteClipOnTrack(clips, newClip, fps),
    preferRust
  );
  enginePerformanceMonitor.recordLatency('timeline_math', exec.engineUsed, exec.elapsedMs);
  return {
    result: exec.result,
    engineUsed: exec.engineUsed,
    fallbackTriggered: exec.fallbackTriggered,
    decision,
    errorMessage: exec.errorMessage,
  };
}
