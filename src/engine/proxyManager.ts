import type { MediaAsset } from '../types/project';
import type {
  DeviceClass,
  DeviceTier,
  ProxyAssetStatus,
  ResolvedPreviewResolution,
} from '../types/hybrid';
import {
  createProxyWriteToken,
  deleteLocalProxyBlob,
  deleteLocalProxyBlobIfMatches,
  loadLocalProxyBlob,
  saveLocalProxyBlob,
} from '../storage/localDb';
import { requestCloudPreviewProxy } from './processingOrchestrator';
import { sharedResourceManager } from './resourceManager';

function createAbortError(message = 'Proxy cancelled'): DOMException {
  return new DOMException(message, 'AbortError');
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

/**
 * Races an async operation against an AbortSignal while preventing unhandled
 * rejections on the underlying promise if abort wins the race.
 */
function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  promise.catch(() => {});
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) {
          reject(createAbortError());
          return;
        }
        reject(err);
      }
    );
  });
}

export interface ProxyRecommendation {
  needed: boolean;
  targetResolution: ResolvedPreviewResolution;
  reason: string;
}

/**
 * Computes a deterministic source media fingerprint so cached editing proxies
 * are automatically invalidated whenever the underlying source media changes.
 */
export function computeMediaFingerprint(
  meta: Pick<MediaAsset, 'name' | 'size' | 'width' | 'height' | 'duration' | 'mimeType'>
): string {
  const safeDuration = Number.isFinite(meta.duration) ? meta.duration.toFixed(2) : '0.00';
  return `${meta.size}|${meta.width}x${meta.height}|${safeDuration}|${meta.mimeType || 'unknown'}|${meta.name}`;
}

/**
 * Pure heuristic deciding when an editing proxy is genuinely beneficial
 * based on device capability tier, form factor, and video dimensions/size.
 */
export function shouldGenerateProxyForAsset(
  asset: Pick<MediaAsset, 'type' | 'width' | 'height' | 'size' | 'duration'>,
  deviceTier: DeviceTier,
  deviceClass: DeviceClass
): ProxyRecommendation {
  if (asset.type !== 'video') {
    return {
      needed: false,
      targetResolution: '480p',
      reason: 'Proxies apply only to video clips.',
    };
  }

  const shortEdge = Math.min(asset.width || 0, asset.height || 0);
  const sizeMB = asset.size / (1024 * 1024);

  if (deviceTier === 'LOW') {
    if (shortEdge > 360 || sizeMB >= 4) {
      return {
        needed: true,
        targetResolution: '360p',
        reason: 'LOW-tier device detected — 360p cached proxy keeps timeline playback responsive.',
      };
    }
    return {
      needed: false,
      targetResolution: '360p',
      reason: 'Source video is already 360p or smaller.',
    };
  }

  if (deviceClass === 'mobile' || deviceClass === 'tablet') {
    if (shortEdge > 480 || sizeMB >= 6) {
      return {
        needed: true,
        targetResolution: '480p',
        reason: 'Mobile/tablet hardware — 480p cached proxy saves RAM and battery during editing.',
      };
    }
    return {
      needed: false,
      targetResolution: '480p',
      reason: 'Source video is already lightweight for mobile playback.',
    };
  }

  if (deviceTier === 'MEDIUM') {
    if (shortEdge > 720 || sizeMB >= 12) {
      return {
        needed: true,
        targetResolution: '480p',
        reason: 'MEDIUM-tier device with high-res/large video — 480p proxy accelerates scrubbing.',
      };
    }
    return {
      needed: false,
      targetResolution: '480p',
      reason: 'Device handles this video resolution smoothly without a proxy.',
    };
  }

  // HIGH tier desktop: only auto-proxy 1440p/4K or very large files (> 40 MB)
  if (shortEdge >= 1440 || sizeMB >= 40) {
    return {
      needed: true,
      targetResolution: '480p',
      reason: 'High-resolution/large source media — 480p editing proxy speeds up multi-track scrubbing.',
    };
  }

  return {
    needed: false,
    targetResolution: '480p',
    reason: 'HIGH-tier device decodes this video natively at full speed.',
  };
}

/**
 * Checks whether a cached proxy record is still valid for the current source fingerprint.
 */
export function isProxyCacheValid(
  cachedFingerprint: string | null | undefined,
  currentFingerprint: string
): boolean {
  return Boolean(cachedFingerprint && currentFingerprint && cachedFingerprint === currentFingerprint);
}

function pickLocalProxyMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return null;
  }
  const candidates = [
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp8',
    'video/webm;codecs=vp9,opus',
    'video/webm',
    'video/mp4',
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // Try next
    }
  }
  return null;
}

/**
 * Generates a lightweight lower-resolution editing copy in the browser asynchronously
 * without modifying original media or freezing the UI thread.
 * Always yields on animation frames / timers and supports clean abort cancellation.
 */
export async function transcodeLocalEditingProxy(
  sourceBlob: Blob,
  asset: MediaAsset,
  targetResolution: ResolvedPreviewResolution,
  signal: AbortSignal,
  onProgress: (pct: number) => void
): Promise<{ blob: Blob; mimeType: string }> {
  if (signal.aborted) {
    throw createAbortError();
  }

  const mimeType = pickLocalProxyMimeType();
  if (!mimeType) {
    throw new Error('Browser MediaRecorder is unavailable for local proxy generation.');
  }

  const shortEdgeTarget = targetResolution === '360p' ? 360 : 480;
  const srcW = Math.max(160, asset.width || 1280);
  const srcH = Math.max(160, asset.height || 720);
  const scale = Math.min(1, shortEdgeTarget / Math.min(srcW, srcH));
  const outW = Math.max(160, Math.round((srcW * scale) / 2) * 2);
  const outH = Math.max(160, Math.round((srcH * scale) / 2) * 2);

  // Cap real-time browser local proxy transcoding to clips <= 25s so mobile/desktop
  // never spends minutes encoding a long movie on-device; longer clips gracefully skip
  // or use adaptive resolution scaling directly.
  const durationSec = Math.max(0.5, asset.duration || 0);
  if (durationSec > 25) {
    throw new Error('Clip exceeds 25s local browser proxy limit — adaptive preview scaling will handle playback.');
  }

  let srcUrl: string | null = null;
  let video: HTMLVideoElement | null = null;
  let stream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;
  let abortHandler: (() => void) | null = null;
  const cleanupHooks: {
    settleDrawLoop: (() => void) | null;
    cleanupRecorderListeners: (() => void) | null;
  } = {
    settleDrawLoop: null,
    cleanupRecorderListeners: null,
  };
  const stoppedTracks = new WeakSet<MediaStreamTrack>();

  const stopStreamTracksOnce = () => {
    if (!stream) return;
    try {
      for (const track of stream.getTracks()) {
        if (!stoppedTracks.has(track)) {
          stoppedTracks.add(track);
          try {
            track.stop();
          } catch {
            // Best-effort track cleanup
          }
        }
      }
    } catch {
      // Best-effort stream cleanup
    }
  };

  const stopRecorderSafely = () => {
    if (!recorder) return;
    try {
      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
    } catch {
      // Ignore already-stopped or invalid recorder state
    }
  };

  try {
    srcUrl = URL.createObjectURL(sourceBlob);
    const activeVideo = document.createElement('video');
    video = activeVideo;
    activeVideo.src = srcUrl;
    activeVideo.muted = true;
    activeVideo.playsInline = true;
    activeVideo.preload = 'auto';

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize 2D canvas for local proxy transcode.');
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;

      const cleanup = () => {
        activeVideo.removeEventListener('loadeddata', onLoadedData);
        activeVideo.removeEventListener('error', onLoadError);
        signal.removeEventListener('abort', onLoadAbort);
      };

      const settleResolve = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };

      const settleReject = (err: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const onLoadedData = () => {
        if (signal.aborted) {
          settleReject(createAbortError());
          return;
        }
        settleResolve();
      };

      const onLoadError = () => {
        if (signal.aborted) {
          settleReject(createAbortError());
          return;
        }
        settleReject(new Error('Could not decode video for local proxy generation.'));
      };

      const onLoadAbort = () => {
        settleReject(createAbortError());
      };

      // Register abort & media listeners before checking readyState or calling load()
      signal.addEventListener('abort', onLoadAbort, { once: true });
      activeVideo.addEventListener('loadeddata', onLoadedData, { once: true });
      activeVideo.addEventListener('error', onLoadError, { once: true });

      if (signal.aborted) {
        settleReject(createAbortError());
        return;
      }

      const haveCurrentData =
        typeof HTMLMediaElement !== 'undefined' ? HTMLMediaElement.HAVE_CURRENT_DATA : 2;
      if (activeVideo.readyState >= haveCurrentData) {
        settleResolve();
        return;
      }

      try {
        activeVideo.load();
      } catch (loadErr) {
        settleReject(loadErr);
      }
    });

    if (signal.aborted) {
      throw createAbortError();
    }

    stream = canvas.captureStream(24);
    const chunks: Blob[] = [];
    const bitrate = targetResolution === '360p' ? 650_000 : 1_100_000;
    recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: bitrate,
    });

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    const activeRecorder = recorder;
    const stopPromise = new Promise<Blob>((resolve, reject) => {
      let settled = false;

      const cleanup = () => {
        activeRecorder.removeEventListener('stop', onStop);
        activeRecorder.removeEventListener('error', onError);
      };
      cleanupHooks.cleanupRecorderListeners = cleanup;

      const onStop = () => {
        if (settled) return;
        settled = true;
        cleanup();
        const out = new Blob(chunks, { type: activeRecorder.mimeType || mimeType });
        if (out.size === 0) {
          reject(new Error('Local proxy transcode produced an empty blob.'));
        } else {
          resolve(out);
        }
      };

      const onError = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('Local proxy recorder encountered an error.'));
      };

      activeRecorder.addEventListener('stop', onStop);
      activeRecorder.addEventListener('error', onError);
    });
    // Prevent unhandled rejections if abort or video.play() exits before stopPromise is awaited
    stopPromise.catch(() => {});

    abortHandler = () => {
      cleanupHooks.settleDrawLoop?.();
      try {
        activeVideo.pause();
      } catch {
        // ignore
      }
      stopRecorderSafely();
    };
    signal.addEventListener('abort', abortHandler, { once: true });

    if (signal.aborted) {
      abortHandler();
      throw createAbortError();
    }

    activeVideo.currentTime = 0;
    // Play at 1.5x if browser supports it smoothly to finish faster while staying non-blocking
    activeVideo.playbackRate = 1.5;
    recorder.start(250);
    await raceWithAbort(activeVideo.play(), signal);

    if (signal.aborted) {
      throw createAbortError();
    }

    let drawLoopError: unknown = null;
    await new Promise<void>((resolve) => {
      let settled = false;
      let rafId: number | null = null;

      const onVideoEnded = () => {
        finishLoop();
      };

      const onVideoError = () => {
        if (!signal.aborted && !drawLoopError) {
          drawLoopError = new Error('Video playback failed during local proxy generation.');
        }
        finishLoop();
      };

      const onRecorderShutdown = () => {
        finishLoop();
      };

      const finishLoop = () => {
        if (settled) return;
        settled = true;
        cleanupHooks.settleDrawLoop = null;
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        activeVideo.removeEventListener('ended', onVideoEnded);
        activeVideo.removeEventListener('error', onVideoError);
        activeRecorder.removeEventListener('error', onRecorderShutdown);
        activeRecorder.removeEventListener('stop', onRecorderShutdown);
        resolve();
      };

      cleanupHooks.settleDrawLoop = finishLoop;
      activeVideo.addEventListener('ended', onVideoEnded);
      activeVideo.addEventListener('error', onVideoError);
      activeRecorder.addEventListener('error', onRecorderShutdown);
      activeRecorder.addEventListener('stop', onRecorderShutdown);

      if (signal.aborted || activeVideo.ended || activeVideo.currentTime >= durationSec - 0.04) {
        finishLoop();
        return;
      }

      const drawLoop = () => {
        rafId = null;
        if (
          settled ||
          signal.aborted ||
          activeVideo.ended ||
          activeVideo.currentTime >= durationSec - 0.04
        ) {
          finishLoop();
          return;
        }
        try {
          ctx.drawImage(activeVideo, 0, 0, outW, outH);
          const pct = Math.min(
            96,
            Math.max(5, Math.round((activeVideo.currentTime / durationSec) * 95))
          );
          onProgress(pct);
        } catch (err) {
          drawLoopError = err;
          finishLoop();
          return;
        }
        if (
          settled ||
          signal.aborted ||
          activeVideo.ended ||
          activeVideo.currentTime >= durationSec - 0.04
        ) {
          finishLoop();
          return;
        }
        rafId = requestAnimationFrame(drawLoop);
      };

      rafId = requestAnimationFrame(drawLoop);
    });

    if (signal.aborted) {
      throw createAbortError();
    }
    if (drawLoopError) {
      throw drawLoopError;
    }

    activeVideo.pause();
    stopRecorderSafely();
    const proxyBlob = await raceWithAbort(stopPromise, signal);

    if (signal.aborted) {
      throw createAbortError();
    }
    onProgress(100);
    return { blob: proxyBlob, mimeType: proxyBlob.type || mimeType };
  } finally {
    cleanupHooks.settleDrawLoop?.();
    if (abortHandler) {
      signal.removeEventListener('abort', abortHandler);
      abortHandler = null;
    }
    stopRecorderSafely();
    cleanupHooks.cleanupRecorderListeners?.();
    cleanupHooks.cleanupRecorderListeners = null;
    if (recorder) {
      recorder.ondataavailable = null;
    }
    stopStreamTracksOnce();
    if (video) {
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {
        // Best-effort element teardown
      }
    }
    if (srcUrl) {
      URL.revokeObjectURL(srcUrl);
    }
  }
}

export interface ProxyQueueJob {
  projectId: string;
  asset: MediaAsset;
  sourceBlob: Blob;
  targetResolution: ResolvedPreviewResolution;
  preferCloudProxy: boolean;
  onStatus: (status: ProxyAssetStatus) => void;
  onReady: (proxyObjectUrl: string, resolution: ResolvedPreviewResolution, sourceFingerprint: string) => void;
}

export interface LoadCachedProxyOptions {
  projectId: string;
  signal?: AbortSignal;
}

export interface ProxyMediaManagerDeps {
  loadLocalProxyBlob: typeof loadLocalProxyBlob;
  saveLocalProxyBlob: typeof saveLocalProxyBlob;
  deleteLocalProxyBlob: typeof deleteLocalProxyBlob;
  deleteLocalProxyBlobIfMatches: typeof deleteLocalProxyBlobIfMatches;
  createWriteToken: () => string;
  requestCloudPreviewProxy: typeof requestCloudPreviewProxy;
  fetchFn: typeof fetch;
  transcodeLocalProxy: typeof transcodeLocalEditingProxy;
  canRunBackgroundTasks: () => { allowed: boolean; pressureLevel: string };
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
}

const DEFAULT_PROXY_MANAGER_DEPS: ProxyMediaManagerDeps = {
  loadLocalProxyBlob,
  saveLocalProxyBlob,
  deleteLocalProxyBlob,
  deleteLocalProxyBlobIfMatches,
  createWriteToken: createProxyWriteToken,
  requestCloudPreviewProxy,
  fetchFn: (...args) => fetch(...args),
  transcodeLocalProxy: transcodeLocalEditingProxy,
  canRunBackgroundTasks: () => {
    const snap = sharedResourceManager.getSnapshot();
    return {
      allowed: snap.budget.allowBackgroundTasks,
      pressureLevel: snap.assessment.level,
    };
  },
  createObjectURL: (blob) => URL.createObjectURL(blob),
  revokeObjectURL: (url) => URL.revokeObjectURL(url),
};

/**
 * Manages asynchronous background editing proxy generation, IndexedDB caching,
 * source-fingerprint invalidation, cancellation, and ObjectURL lifecycle cleanup.
 */
export class ProxyMediaManager {
  private readonly deps: ProxyMediaManagerDeps;
  private queue: ProxyQueueJob[] = [];
  private activeMediaId: string | null = null;
  private activeProjectId: string | null = null;
  private activeFingerprint: string | null = null;
  private activeTargetResolution: ResolvedPreviewResolution | null = null;
  private activePreferCloudProxy: boolean | null = null;
  private activeAbort: AbortController | null = null;
  private activeObjectUrls = new Map<string, string>();
  private isDraining = false;

  constructor(deps?: Partial<ProxyMediaManagerDeps>) {
    this.deps = { ...DEFAULT_PROXY_MANAGER_DEPS, ...deps };
  }

  getActiveProxyUrl(mediaId: string): string | undefined {
    return this.activeObjectUrls.get(mediaId);
  }

  registerProxyUrl(mediaId: string, objectUrl: string): void {
    const prev = this.activeObjectUrls.get(mediaId);
    if (prev && prev !== objectUrl) {
      this.deps.revokeObjectURL(prev);
    }
    this.activeObjectUrls.set(mediaId, objectUrl);
  }

  revokeProxyUrl(mediaId: string): string | undefined {
    const prev = this.activeObjectUrls.get(mediaId);
    if (prev) {
      this.activeObjectUrls.delete(mediaId);
      this.deps.revokeObjectURL(prev);
      return prev;
    }
    return undefined;
  }

  revokeAllProxyUrls(alreadyRevokedUrls?: Iterable<string>): void {
    const excluded = new Set(alreadyRevokedUrls ?? []);
    for (const url of this.activeObjectUrls.values()) {
      if (!excluded.has(url)) {
        this.deps.revokeObjectURL(url);
      }
    }
    this.activeObjectUrls.clear();
  }

  cancelMedia(mediaId: string): string | undefined {
    this.queue = this.queue.filter((item) => item.asset.id !== mediaId);
    if (this.activeMediaId === mediaId && this.activeAbort) {
      this.activeAbort.abort();
    }
    return this.revokeProxyUrl(mediaId);
  }

  cancelAll(): void {
    this.queue = [];
    if (this.activeAbort) {
      this.activeAbort.abort();
    }
  }

  /**
   * Loads a valid cached proxy blob from IndexedDB without allocating a Blob URL
   * or mutating `activeObjectUrls`, allowing callers (such as project switching)
   * to stage URLs safely and only register them once commit succeeds.
   *
   * Strict project ownership is enforced: if `options.projectId` is missing/empty
   * or does not match the cached record's `projectId`, this method fails safely
   * by returning `null` without consuming or deleting the cached record.
   */
  async loadValidCachedProxyBlob(
    asset: MediaAsset,
    options: LoadCachedProxyOptions
  ): Promise<{ blob: Blob; status: ProxyAssetStatus } | null> {
    const signal = options?.signal;
    const expectedProjectId =
      typeof options?.projectId === 'string' ? options.projectId.trim() : '';

    // Fail safely when project ownership cannot be established or operation is aborted.
    if (!expectedProjectId || signal?.aborted) {
      return null;
    }

    const fingerprint = asset.sourceFingerprint || computeMediaFingerprint(asset);
    const cached = await this.deps.loadLocalProxyBlob(asset.id);
    if (signal?.aborted || !cached) {
      return null;
    }

    const cachedProjectId =
      typeof cached.projectId === 'string' ? cached.projectId.trim() : '';

    // Never consume or delete a cached proxy belonging to another or unknown project.
    if (!cachedProjectId || cachedProjectId !== expectedProjectId) {
      return null;
    }

    if (!isProxyCacheValid(cached.sourceFingerprint, fingerprint)) {
      if (signal?.aborted) {
        return null;
      }
      await this.deps.deleteLocalProxyBlobIfMatches(
        asset.id,
        expectedProjectId,
        cached.sourceFingerprint,
        cached.writeToken
      );
      return null;
    }

    return {
      blob: cached.blob,
      status: {
        mediaId: asset.id,
        state: 'ready',
        progress: 100,
        resolution: cached.resolution,
        source: 'local-indexeddb-cache',
        sizeBytes: cached.sizeBytes,
        sourceFingerprint: fingerprint,
        reason: `Loaded cached ${cached.resolution} proxy from IndexedDB (original untouched).`,
        updatedAt: Date.now(),
      },
    };
  }

  /**
   * Restores a valid cached proxy from IndexedDB if its projectId and
   * sourceFingerprint match. Automatically deletes & invalidates stale proxies
   * belonging to the same project when source media has changed.
   * Fails safely without side effects if project ownership is missing/unknown.
   */
  async restoreCachedProxy(
    asset: MediaAsset,
    options: LoadCachedProxyOptions
  ): Promise<{ proxyObjectUrl: string; status: ProxyAssetStatus } | null> {
    const expectedProjectId =
      typeof options?.projectId === 'string' ? options.projectId.trim() : '';
    if (!expectedProjectId || options?.signal?.aborted) {
      return null;
    }

    const valid = await this.loadValidCachedProxyBlob(asset, {
      projectId: expectedProjectId,
      signal: options?.signal,
    });
    if (options?.signal?.aborted) {
      return null;
    }
    if (!valid) {
      this.revokeProxyUrl(asset.id);
      return null;
    }

    const proxyObjectUrl = this.deps.createObjectURL(valid.blob);
    this.registerProxyUrl(asset.id, proxyObjectUrl);
    return {
      proxyObjectUrl,
      status: valid.status,
    };
  }

  enqueue(job: ProxyQueueJob): void {
    const fingerprint = job.asset.sourceFingerprint || computeMediaFingerprint(job.asset);

    // Deduplicate queued jobs for the same media asset so the newest job wins.
    this.queue = this.queue.filter((q) => q.asset.id !== job.asset.id);

    if (this.activeMediaId === job.asset.id) {
      const activeIsCancelling = Boolean(this.activeAbort?.signal.aborted);
      const isSameWork =
        !activeIsCancelling &&
        this.activeProjectId === job.projectId &&
        this.activeFingerprint === fingerprint &&
        this.activeTargetResolution === job.targetResolution &&
        this.activePreferCloudProxy === job.preferCloudProxy;

      if (isSameWork) {
        // Exact same active job is already running — deduplicate.
        return;
      }

      // If an older non-cancelled job for the same mediaId has a stale
      // sourceFingerprint, projectId, resolution, or source mode, abort it so
      // the newest replacement wins once the active job unwinds (never running
      // two active jobs concurrently).
      if (!activeIsCancelling && this.activeAbort) {
        this.activeAbort.abort();
      }
    }

    this.queue.push(job);
    try {
      job.onStatus({
        mediaId: job.asset.id,
        state: 'queued',
        progress: 0,
        resolution: job.targetResolution,
        sourceFingerprint: fingerprint,
        reason: `Queued background ${job.targetResolution} proxy generation.`,
        updatedAt: Date.now(),
      });
    } catch {
      // Protect against throwing status callbacks so drainQueue() always starts
    }

    void this.drainQueue();
  }

  private async cleanupSavedProxyByToken(
    mediaId: string,
    projectId: string,
    sourceFingerprint: string,
    writeToken: string
  ): Promise<void> {
    if (!writeToken) return;
    try {
      await this.deps.deleteLocalProxyBlobIfMatches(
        mediaId,
        projectId,
        sourceFingerprint,
        writeToken
      );
    } catch {
      // Best-effort token-scoped cleanup must never mask the original error or stall queue resumption
    }
  }

  private async drainQueue(): Promise<void> {
    if (this.isDraining) return;
    this.isDraining = true;

    try {
      while (this.queue.length > 0) {
        const job = this.queue.shift()!;
        const fingerprint = job.asset.sourceFingerprint || computeMediaFingerprint(job.asset);

        const abort = new AbortController();
        this.activeMediaId = job.asset.id;
        this.activeProjectId = job.projectId;
        this.activeFingerprint = fingerprint;
        this.activeTargetResolution = job.targetResolution;
        this.activePreferCloudProxy = job.preferCloudProxy;
        this.activeAbort = abort;

        // Tracks ownership of a saveLocalProxyBlob write initiated by THIS job.
        // Remains null if the job never started saving so cancellation never
        // touches records written by another tab or another job.
        let pendingSaveWriteToken: string | null = null;

        try {
          // 1. Check IndexedDB cache first (with projectId, signal, and fingerprint validation)
          // while activeAbort is already armed so cancelMedia() can interrupt it cleanly.
          const validCached = await this.loadValidCachedProxyBlob(job.asset, {
            projectId: job.projectId,
            signal: abort.signal,
          });
          if (abort.signal.aborted) {
            continue;
          }
          if (validCached) {
            const proxyObjectUrl = this.deps.createObjectURL(validCached.blob);
            this.registerProxyUrl(job.asset.id, proxyObjectUrl);
            try {
              job.onStatus(validCached.status);
              if (abort.signal.aborted) {
                this.revokeProxyUrl(job.asset.id);
                continue;
              }
              job.onReady(
                proxyObjectUrl,
                validCached.status.resolution || job.targetResolution,
                fingerprint
              );
            } catch (cbErr) {
              this.revokeProxyUrl(job.asset.id);
              throw cbErr;
            }
            continue;
          }

          // 2. Try free cloud FFmpeg proxy ONLY if explicitly preferred AND server media exists
          if (job.preferCloudProxy && job.asset.serverMediaId) {
            job.onStatus({
              mediaId: job.asset.id,
              state: 'generating',
              progress: 15,
              resolution: '480p',
              source: 'free-cloud-ffmpeg',
              sourceFingerprint: fingerprint,
              reason: 'Requesting capped ₹0 free-cloud 480p proxy...',
              updatedAt: Date.now(),
            });
            if (abort.signal.aborted) {
              continue;
            }

            let cloudHandled = false;
            let cloudReadyCallbackError: unknown = null;
            try {
              const cloudProxy = await this.deps.requestCloudPreviewProxy(
                job.asset.serverMediaId,
                abort.signal
              );
              const transientCloudBlobUrl = cloudProxy.proxyUrl.startsWith('blob:')
                ? cloudProxy.proxyUrl
                : null;
              try {
                if (abort.signal.aborted) {
                  cloudHandled = true;
                } else {
                  const fetched = await this.deps.fetchFn(cloudProxy.proxyUrl, {
                    signal: abort.signal,
                  });
                  if (abort.signal.aborted) {
                    cloudHandled = true;
                  } else if (fetched.ok) {
                    const proxyBlob = await fetched.blob();
                    if (abort.signal.aborted) {
                      cloudHandled = true;
                    } else {
                      const writeToken = this.deps.createWriteToken();
                      pendingSaveWriteToken = writeToken;
                      try {
                        await this.deps.saveLocalProxyBlob({
                          mediaId: job.asset.id,
                          projectId: job.projectId,
                          sourceFingerprint: fingerprint,
                          resolution: '480p',
                          source: 'free-cloud-ffmpeg',
                          mimeType: proxyBlob.type || 'video/mp4',
                          blob: proxyBlob,
                          sizeBytes: proxyBlob.size,
                          writeToken,
                        });
                      } catch (saveErr) {
                        // The save promise has settled with rejection. Retain
                        // pendingSaveWriteToken until token-scoped recovery
                        // completes so a post-commit rejection removes only
                        // this exact cloud record and never a newer tab's row.
                        try {
                          await this.cleanupSavedProxyByToken(
                            job.asset.id,
                            job.projectId,
                            fingerprint,
                            writeToken
                          );
                        } finally {
                          if (pendingSaveWriteToken === writeToken) {
                            pendingSaveWriteToken = null;
                          }
                        }
                        throw saveErr;
                      }
                      if (abort.signal.aborted) {
                        try {
                          await this.cleanupSavedProxyByToken(
                            job.asset.id,
                            job.projectId,
                            fingerprint,
                            writeToken
                          );
                        } finally {
                          if (pendingSaveWriteToken === writeToken) {
                            pendingSaveWriteToken = null;
                          }
                        }
                        cloudHandled = true;
                      } else {
                        const proxyUrl = this.deps.createObjectURL(proxyBlob);
                        this.registerProxyUrl(job.asset.id, proxyUrl);
                        // Mark cloud proxy handled immediately once persisted & registered so
                        // callback failures never trigger a duplicate local transcode.
                        cloudHandled = true;
                        try {
                          job.onStatus({
                            mediaId: job.asset.id,
                            state: 'ready',
                            progress: 100,
                            resolution: '480p',
                            source: 'free-cloud-ffmpeg',
                            sizeBytes: proxyBlob.size,
                            sourceFingerprint: fingerprint,
                            reason: '480p editing proxy cached in IndexedDB (original used for export).',
                            updatedAt: Date.now(),
                          });
                          if (abort.signal.aborted) {
                            this.revokeProxyUrl(job.asset.id);
                            try {
                              await this.cleanupSavedProxyByToken(
                                job.asset.id,
                                job.projectId,
                                fingerprint,
                                writeToken
                              );
                            } finally {
                              if (pendingSaveWriteToken === writeToken) {
                                pendingSaveWriteToken = null;
                              }
                            }
                          } else {
                            pendingSaveWriteToken = null;
                            job.onReady(proxyUrl, '480p', fingerprint);
                          }
                        } catch (cbErr) {
                          this.revokeProxyUrl(job.asset.id);
                          if (abort.signal.aborted) {
                            if (pendingSaveWriteToken) {
                              const tokenToClean = pendingSaveWriteToken;
                              try {
                                await this.cleanupSavedProxyByToken(
                                  job.asset.id,
                                  job.projectId,
                                  fingerprint,
                                  tokenToClean
                                );
                              } finally {
                                if (pendingSaveWriteToken === tokenToClean) {
                                  pendingSaveWriteToken = null;
                                }
                              }
                            }
                          } else {
                            pendingSaveWriteToken = null;
                            cloudReadyCallbackError = cbErr;
                          }
                        }
                      }
                    }
                  }
                }
              } finally {
                if (transientCloudBlobUrl) {
                  this.deps.revokeObjectURL(transientCloudBlobUrl);
                }
              }
            } catch (cloudErr) {
              if (abort.signal.aborted || isAbortError(cloudErr)) {
                if (pendingSaveWriteToken) {
                  const tokenToClean = pendingSaveWriteToken;
                  try {
                    await this.cleanupSavedProxyByToken(
                      job.asset.id,
                      job.projectId,
                      fingerprint,
                      tokenToClean
                    );
                  } finally {
                    if (pendingSaveWriteToken === tokenToClean) {
                      pendingSaveWriteToken = null;
                    }
                  }
                }
                cloudHandled = true;
              } else if (pendingSaveWriteToken) {
                // Defensive token-scoped recovery if a cloud error occurred while a
                // cloud write token was still pending; clear only after cleanup completes.
                const tokenToClean = pendingSaveWriteToken;
                try {
                  await this.cleanupSavedProxyByToken(
                    job.asset.id,
                    job.projectId,
                    fingerprint,
                    tokenToClean
                  );
                } finally {
                  if (pendingSaveWriteToken === tokenToClean) {
                    pendingSaveWriteToken = null;
                  }
                }
              }
              // Otherwise gracefully fall back to local browser proxy generation below
            }

            if (cloudReadyCallbackError) {
              throw cloudReadyCallbackError;
            }
            if (cloudHandled || abort.signal.aborted) {
              continue;
            }
          }

          // 3. Local non-blocking browser proxy transcode (defer cleanly under memory pressure)
          const bgBudget = this.deps.canRunBackgroundTasks();
          if (!bgBudget.allowed) {
            job.onStatus({
              mediaId: job.asset.id,
              state: 'skipped',
              progress: 0,
              resolution: job.targetResolution,
              sourceFingerprint: fingerprint,
              reason: `Deferred local proxy transcode (${bgBudget.pressureLevel} memory pressure) — adaptive preview scaling active.`,
              updatedAt: Date.now(),
            });
            continue;
          }

          job.onStatus({
            mediaId: job.asset.id,
            state: 'generating',
            progress: 5,
            resolution: job.targetResolution,
            source: 'local-transcode',
            sourceFingerprint: fingerprint,
            reason: `Generating cached ${job.targetResolution} local editing proxy...`,
            updatedAt: Date.now(),
          });
          if (abort.signal.aborted) {
            continue;
          }

          const localProxy = await this.deps.transcodeLocalProxy(
            job.sourceBlob,
            job.asset,
            job.targetResolution,
            abort.signal,
            (pct) => {
              if (abort.signal.aborted) return;
              job.onStatus({
                mediaId: job.asset.id,
                state: 'generating',
                progress: pct,
                resolution: job.targetResolution,
                source: 'local-transcode',
                sourceFingerprint: fingerprint,
                reason: `Encoding ${job.targetResolution} proxy locally (${pct}%)...`,
                updatedAt: Date.now(),
              });
            }
          );

          if (abort.signal.aborted) {
            continue;
          }
          const writeToken = this.deps.createWriteToken();
          pendingSaveWriteToken = writeToken;
          try {
            await this.deps.saveLocalProxyBlob({
              mediaId: job.asset.id,
              projectId: job.projectId,
              sourceFingerprint: fingerprint,
              resolution: job.targetResolution,
              source: 'local-transcode',
              mimeType: localProxy.mimeType,
              blob: localProxy.blob,
              sizeBytes: localProxy.blob.size,
              writeToken,
            });
          } catch (saveErr) {
            try {
              await this.cleanupSavedProxyByToken(
                job.asset.id,
                job.projectId,
                fingerprint,
                writeToken
              );
            } finally {
              if (pendingSaveWriteToken === writeToken) {
                pendingSaveWriteToken = null;
              }
            }
            throw saveErr;
          }
          if (abort.signal.aborted) {
            try {
              await this.cleanupSavedProxyByToken(
                job.asset.id,
                job.projectId,
                fingerprint,
                writeToken
              );
            } finally {
              if (pendingSaveWriteToken === writeToken) {
                pendingSaveWriteToken = null;
              }
            }
            continue;
          }

          const proxyObjectUrl = this.deps.createObjectURL(localProxy.blob);
          this.registerProxyUrl(job.asset.id, proxyObjectUrl);
          try {
            job.onStatus({
              mediaId: job.asset.id,
              state: 'ready',
              progress: 100,
              resolution: job.targetResolution,
              source: 'local-transcode',
              sizeBytes: localProxy.blob.size,
              sourceFingerprint: fingerprint,
              reason: `${job.targetResolution} proxy cached locally (original preserved for export).`,
              updatedAt: Date.now(),
            });
            if (abort.signal.aborted) {
              this.revokeProxyUrl(job.asset.id);
              try {
                await this.cleanupSavedProxyByToken(
                  job.asset.id,
                  job.projectId,
                  fingerprint,
                  writeToken
                );
              } finally {
                if (pendingSaveWriteToken === writeToken) {
                  pendingSaveWriteToken = null;
                }
              }
              continue;
            }
            pendingSaveWriteToken = null;
            job.onReady(proxyObjectUrl, job.targetResolution, fingerprint);
          } catch (cbErr) {
            this.revokeProxyUrl(job.asset.id);
            if (!abort.signal.aborted) {
              pendingSaveWriteToken = null;
            }
            throw cbErr;
          }
        } catch (err) {
          if (abort.signal.aborted || isAbortError(err)) {
            if (pendingSaveWriteToken) {
              const tokenToClean = pendingSaveWriteToken;
              try {
                await this.cleanupSavedProxyByToken(
                  job.asset.id,
                  job.projectId,
                  fingerprint,
                  tokenToClean
                );
              } finally {
                if (pendingSaveWriteToken === tokenToClean) {
                  pendingSaveWriteToken = null;
                }
              }
            }
            continue;
          }
          const msg = err instanceof Error ? err.message : 'Proxy generation skipped.';
          const isSkip = msg.includes('25s local browser proxy limit') || msg.includes('unavailable');
          try {
            job.onStatus({
              mediaId: job.asset.id,
              state: isSkip ? 'skipped' : 'error',
              progress: 0,
              resolution: job.targetResolution,
              sourceFingerprint: fingerprint,
              reason: msg,
              updatedAt: Date.now(),
            });
          } catch {
            // Never allow a throwing status callback to stall remaining queued jobs
          }
        } finally {
          this.activeMediaId = null;
          this.activeProjectId = null;
          this.activeFingerprint = null;
          this.activeTargetResolution = null;
          this.activePreferCloudProxy = null;
          this.activeAbort = null;
        }
      }
    } finally {
      this.isDraining = false;
    }
  }
}

export const proxyMediaManager = new ProxyMediaManager();
