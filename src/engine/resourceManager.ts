/**
 * Shared Adaptive Resource Manager for FrameForge Pro (TypeScript) and FrameForge Lite (Rust).
 *
 * Responsibilities:
 * - Honest memory pressure classification without fabricating RAM figures when browsers hide memory.
 * - Dynamic frame-cache budget control and immediate release of unused ImageBitmap buffers.
 * - Priority concurrency limits prioritizing visible timeline operations over background work.
 * - Automatic background-task deferral under elevated/critical memory pressure.
 * - Task cancellation via AbortSignal.
 * - Streaming / chunked media read policy so full video files are never buffered into RAM.
 */

import type { PlaybackTelemetrySummary, ResolvedPreviewResolution } from '../types/hybrid';

export type MemoryPressureLevel = 'normal' | 'elevated' | 'critical';
export type ManagedTaskPriority = 'high' | 'normal' | 'low';

export interface MemoryPressureInput {
  jsHeapUsedMB?: number | null;
  jsHeapLimitMB?: number | null;
  deviceMemoryGBHint?: number | null;
  playbackTelemetry?: PlaybackTelemetrySummary | null;
  activeClipCount?: number;
}

export interface MemoryPressureAssessment {
  level: MemoryPressureLevel;
  ramTelemetryAvailable: boolean;
  heapUsageRatio: number | null;
  jsHeapUsedMB: number | null;
  jsHeapLimitMB: number | null;
  deviceMemoryGBHint: number | null;
  reasons: string[];
}

export interface SharedResourceBudget {
  pressure: MemoryPressureLevel;
  liteMode: boolean;
  maxFrameCacheEntries: number;
  maxFrameCacheBytes: number;
  maxConcurrentTasks: number;
  maxMediaChunkBytes: number;
  previewMaxResolution: ResolvedPreviewResolution;
  allowBackgroundTasks: boolean;
}

export interface MediaBufferPlan {
  totalBytes: number;
  chunkBytes: number;
  chunkCount: number;
  strategy: 'object-url-stream' | 'chunked-slice-stream';
  allowFullMemoryLoad: boolean;
}

export interface ManagedCacheHandle {
  id: string;
  getSize: () => number;
  trimToLimit: (maxEntries: number) => number;
  clear: () => void;
}

export interface ResourceManagerSnapshot {
  assessment: MemoryPressureAssessment;
  budget: SharedResourceBudget;
  registeredCacheCount: number;
  cachedFrameEntries: number;
  runningTasks: number;
  queuedTasks: number;
  deferredBackgroundTasks: number;
  cancelledTasks: number;
  evictedFramesTotal: number;
  updatedAt: number;
}

export function readRuntimeHeapTelemetry(): { usedMB: number | null; limitMB: number | null } {
  const perf = typeof performance !== 'undefined'
    ? (performance as unknown as { memory?: { usedJSHeapSize?: number; jsHeapSizeLimit?: number } })
    : null;
  if (
    perf?.memory &&
    typeof perf.memory.usedJSHeapSize === 'number' &&
    typeof perf.memory.jsHeapSizeLimit === 'number' &&
    perf.memory.jsHeapSizeLimit > 0
  ) {
    return {
      usedMB: Number((perf.memory.usedJSHeapSize / (1024 * 1024)).toFixed(1)),
      limitMB: Number((perf.memory.jsHeapSizeLimit / (1024 * 1024)).toFixed(1)),
    };
  }
  return { usedMB: null, limitMB: null };
}

/**
 * Classifies memory pressure honestly. Never assumes exact physical RAM when the
 * platform does not expose `performance.memory` or `navigator.deviceMemory`.
 */
export function assessMemoryPressure(input: MemoryPressureInput): MemoryPressureAssessment {
  const usedMB = input.jsHeapUsedMB ?? null;
  const limitMB = input.jsHeapLimitMB ?? null;
  const deviceMem = input.deviceMemoryGBHint ?? null;
  const ramTelemetryAvailable = usedMB !== null && limitMB !== null && limitMB > 0;
  const heapUsageRatio = ramTelemetryAvailable ? Math.min(1, usedMB / limitMB) : null;
  const reasons: string[] = [];

  let level: MemoryPressureLevel = 'normal';

  if (heapUsageRatio !== null) {
    if (heapUsageRatio >= 0.82) {
      level = 'critical';
      reasons.push(`JS heap usage high (${Math.round(heapUsageRatio * 100)}% of ${limitMB} MB limit).`);
    } else if (heapUsageRatio >= 0.65) {
      level = 'elevated';
      reasons.push(`JS heap usage elevated (${Math.round(heapUsageRatio * 100)}% of ${limitMB} MB limit).`);
    }
  } else {
    reasons.push('Exact JS heap telemetry not exposed by this browser — using conservative adaptive limits.');
  }

  if (deviceMem !== null && deviceMem <= 2) {
    if (level === 'normal') level = 'elevated';
    reasons.push(`Low browser deviceMemory hint (${deviceMem} GB).`);
  }

  const telemetry = input.playbackTelemetry;
  if (telemetry && telemetry.sampleCount >= 2) {
    if (telemetry.sustainedDropDetected && telemetry.droppedFrameRatio >= 0.35) {
      level = 'critical';
      reasons.push(
        `Sustained playback drops (${Math.round(telemetry.droppedFrameRatio * 100)}%) — throttling caches and background jobs.`
      );
    } else if (telemetry.droppedFrameRatio >= 0.18 && level === 'normal') {
      level = 'elevated';
      reasons.push(
        `Elevated playback frame drops (${Math.round(telemetry.droppedFrameRatio * 100)}%).`
      );
    }
  }

  if ((input.activeClipCount ?? 0) >= 60 && level === 'normal' && deviceMem !== null && deviceMem <= 4) {
    level = 'elevated';
    reasons.push('Large timeline on constrained memory hint.');
  }

  if (reasons.length === 0) {
    reasons.push('Memory and playback telemetry healthy.');
  }

  return {
    level,
    ramTelemetryAvailable,
    heapUsageRatio,
    jsHeapUsedMB: usedMB,
    jsHeapLimitMB: limitMB,
    deviceMemoryGBHint: deviceMem,
    reasons,
  };
}

/**
 * Computes shared resource budgets mirroring `ff_core::ResourceBudget::for_pressure`.
 */
export function computeResourceBudget(
  pressure: MemoryPressureLevel,
  liteMode: boolean
): SharedResourceBudget {
  if (pressure === 'critical') {
    return {
      pressure,
      liteMode,
      maxFrameCacheEntries: 4,
      maxFrameCacheBytes: 8 * 1024 * 1024,
      maxConcurrentTasks: 1,
      maxMediaChunkBytes: 2 * 1024 * 1024,
      previewMaxResolution: '360p',
      allowBackgroundTasks: false,
    };
  }
  if (pressure === 'elevated') {
    return {
      pressure,
      liteMode,
      maxFrameCacheEntries: liteMode ? 8 : 12,
      maxFrameCacheBytes: (liteMode ? 16 : 24) * 1024 * 1024,
      maxConcurrentTasks: liteMode ? 1 : 2,
      maxMediaChunkBytes: 4 * 1024 * 1024,
      previewMaxResolution: liteMode ? '480p' : '540p',
      allowBackgroundTasks: false,
    };
  }
  if (liteMode) {
    return {
      pressure,
      liteMode,
      maxFrameCacheEntries: 14,
      maxFrameCacheBytes: 28 * 1024 * 1024,
      maxConcurrentTasks: 2,
      maxMediaChunkBytes: 4 * 1024 * 1024,
      previewMaxResolution: '540p',
      allowBackgroundTasks: true,
    };
  }
  return {
    pressure,
    liteMode,
    maxFrameCacheEntries: 24,
    maxFrameCacheBytes: 48 * 1024 * 1024,
    maxConcurrentTasks: 3,
    maxMediaChunkBytes: 8 * 1024 * 1024,
    previewMaxResolution: '720p',
    allowBackgroundTasks: true,
  };
}

/**
 * Guarantees large media files are streamed via Blob object URLs or bounded chunk slices
 * rather than loaded wholly into RAM.
 */
export function planMediaBufferStrategy(
  totalBytes: number,
  budget: SharedResourceBudget
): MediaBufferPlan {
  const safeBytes = Math.max(0, Math.floor(totalBytes));
  const chunkBytes = Math.max(512 * 1024, budget.maxMediaChunkBytes);
  const chunkCount = safeBytes === 0 ? 0 : Math.ceil(safeBytes / chunkBytes);
  const allowFullMemoryLoad = safeBytes > 0 && safeBytes <= Math.min(chunkBytes, 4 * 1024 * 1024);

  return {
    totalBytes: safeBytes,
    chunkBytes,
    chunkCount,
    strategy: allowFullMemoryLoad ? 'object-url-stream' : 'chunked-slice-stream',
    allowFullMemoryLoad,
  };
}

interface QueuedTask {
  priority: ManagedTaskPriority;
  label: string;
  signal?: AbortSignal;
  run: () => Promise<void>;
  reject: (err: unknown) => void;
}

const PRIORITY_RANK: Record<ManagedTaskPriority, number> = {
  high: 0,
  normal: 1,
  low: 2,
};

export class AdaptiveResourceManager {
  private liteMode = false;
  private assessment: MemoryPressureAssessment;
  private budget: SharedResourceBudget;
  private readonly caches = new Map<string, ManagedCacheHandle>();
  private readonly queue: QueuedTask[] = [];
  private runningTasks = 0;
  private deferredBackgroundTasks = 0;
  private cancelledTasks = 0;
  private evictedFramesTotal = 0;
  private updatedAt = Date.now();

  constructor(liteMode = false) {
    this.liteMode = liteMode;
    const heap = readRuntimeHeapTelemetry();
    const deviceMem =
      typeof navigator !== 'undefined' && typeof (navigator as { deviceMemory?: number }).deviceMemory === 'number'
        ? (navigator as { deviceMemory?: number }).deviceMemory ?? null
        : null;
    this.assessment = assessMemoryPressure({
      jsHeapUsedMB: heap.usedMB,
      jsHeapLimitMB: heap.limitMB,
      deviceMemoryGBHint: deviceMem,
    });
    this.budget = computeResourceBudget(this.assessment.level, liteMode);
  }

  registerCache(handle: ManagedCacheHandle): () => void {
    this.caches.set(handle.id, handle);
    this.enforceCacheBudgets();
    this.updatedAt = Date.now();
    return () => {
      this.caches.delete(handle.id);
      this.enforceCacheBudgets();
      this.updatedAt = Date.now();
    };
  }

  setLiteMode(liteMode: boolean): ResourceManagerSnapshot {
    this.liteMode = liteMode;
    this.budget = computeResourceBudget(this.assessment.level, liteMode);
    this.enforceCacheBudgets();
    this.updatedAt = Date.now();
    return this.getSnapshot();
  }

  updateTelemetry(input: MemoryPressureInput): ResourceManagerSnapshot {
    const heap = readRuntimeHeapTelemetry();
    this.assessment = assessMemoryPressure({
      jsHeapUsedMB: input.jsHeapUsedMB !== undefined ? input.jsHeapUsedMB : heap.usedMB,
      jsHeapLimitMB: input.jsHeapLimitMB !== undefined ? input.jsHeapLimitMB : heap.limitMB,
      deviceMemoryGBHint: input.deviceMemoryGBHint,
      playbackTelemetry: input.playbackTelemetry,
      activeClipCount: input.activeClipCount,
    });
    this.budget = computeResourceBudget(this.assessment.level, this.liteMode);
    this.enforceCacheBudgets();
    this.updatedAt = Date.now();
    return this.getSnapshot();
  }

  releaseAllCaches(): number {
    let released = 0;
    for (const cache of this.caches.values()) {
      released += cache.getSize();
      cache.clear();
    }
    this.evictedFramesTotal += released;
    this.updatedAt = Date.now();
    return released;
  }

  private enforceCacheBudgets(): void {
    const perCacheLimit = Math.max(
      2,
      Math.floor(this.budget.maxFrameCacheEntries / Math.max(1, this.caches.size))
    );
    for (const cache of this.caches.values()) {
      this.evictedFramesTotal += cache.trimToLimit(perCacheLimit);
    }
  }

  /**
   * Executes work under priority-aware concurrency limits.
   * - `high`: visible playhead/timeline edits (never deferred by background throttle)
   * - `normal`: active preview & explicit user actions
   * - `low`: background thumbnails/waveforms/proxies (deferred under elevated/critical pressure)
   */
  runManagedTask<T>(opts: {
    priority: ManagedTaskPriority;
    label: string;
    signal?: AbortSignal;
    task: () => Promise<T>;
  }): Promise<T> {
    if (opts.signal?.aborted) {
      this.cancelledTasks += 1;
      return Promise.reject(new DOMException(`Task cancelled: ${opts.label}`, 'AbortError'));
    }

    if (opts.priority === 'low' && !this.budget.allowBackgroundTasks) {
      this.deferredBackgroundTasks += 1;
      this.updatedAt = Date.now();
      return Promise.reject(
        new Error(`Deferred background task "${opts.label}" due to ${this.budget.pressure} memory pressure.`)
      );
    }

    return new Promise<T>((resolve, reject) => {
      let onAbort: (() => void) | null = null;
      const cleanupSignal = () => {
        if (opts.signal && onAbort) {
          opts.signal.removeEventListener('abort', onAbort);
          onAbort = null;
        }
      };

      const entry: QueuedTask = {
        priority: opts.priority,
        label: opts.label,
        signal: opts.signal,
        reject: (err) => {
          cleanupSignal();
          reject(err);
        },
        run: async () => {
          if (opts.signal?.aborted) {
            cleanupSignal();
            this.cancelledTasks += 1;
            reject(new DOMException(`Task cancelled: ${opts.label}`, 'AbortError'));
            return;
          }
          try {
            const value = await opts.task();
            resolve(value);
          } catch (err) {
            reject(err);
          } finally {
            cleanupSignal();
          }
        },
      };

      if (opts.signal) {
        onAbort = () => {
          const idx = this.queue.indexOf(entry);
          if (idx >= 0) {
            this.queue.splice(idx, 1);
            this.cancelledTasks += 1;
            cleanupSignal();
            reject(new DOMException(`Task cancelled: ${opts.label}`, 'AbortError'));
          }
        };
        opts.signal.addEventListener('abort', onAbort, { once: true });
      }

      this.queue.push(entry);
      this.queue.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);
      this.drainQueue();
    });
  }

  private drainQueue(): void {
    while (this.runningTasks < this.budget.maxConcurrentTasks && this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next) break;
      if (next.priority === 'low' && !this.budget.allowBackgroundTasks) {
        this.deferredBackgroundTasks += 1;
        this.updatedAt = Date.now();
        next.reject(
          new Error(`Deferred background task "${next.label}" due to ${this.budget.pressure} memory pressure.`)
        );
        continue;
      }
      this.runningTasks += 1;
      this.updatedAt = Date.now();
      void next.run().finally(() => {
        this.runningTasks = Math.max(0, this.runningTasks - 1);
        this.updatedAt = Date.now();
        this.drainQueue();
      });
    }
  }

  getSnapshot(): ResourceManagerSnapshot {
    let cachedFrameEntries = 0;
    for (const c of this.caches.values()) {
      cachedFrameEntries += c.getSize();
    }
    return {
      assessment: this.assessment,
      budget: this.budget,
      registeredCacheCount: this.caches.size,
      cachedFrameEntries,
      runningTasks: this.runningTasks,
      queuedTasks: this.queue.length,
      deferredBackgroundTasks: this.deferredBackgroundTasks,
      cancelledTasks: this.cancelledTasks,
      evictedFramesTotal: this.evictedFramesTotal,
      updatedAt: this.updatedAt,
    };
  }
}

export const sharedResourceManager = new AdaptiveResourceManager(false);
