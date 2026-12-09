import type { MediaAsset } from '../types/project';
import type {
  DeviceClass,
  DeviceTier,
  ProxyAssetStatus,
  ResolvedPreviewResolution,
} from '../types/hybrid';
import {
  deleteLocalProxyBlob,
  loadLocalProxyBlob,
  saveLocalProxyBlob,
} from '../storage/localDb';
import { requestCloudPreviewProxy } from './processingOrchestrator';
import { sharedResourceManager } from './resourceManager';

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
async function transcodeLocalEditingProxy(
  sourceBlob: Blob,
  asset: MediaAsset,
  targetResolution: ResolvedPreviewResolution,
  signal: AbortSignal,
  onProgress: (pct: number) => void
): Promise<{ blob: Blob; mimeType: string }> {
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

  const srcUrl = URL.createObjectURL(sourceBlob);
  const video = document.createElement('video');
  video.src = srcUrl;
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    URL.revokeObjectURL(srcUrl);
    throw new Error('Could not initialize 2D canvas for local proxy transcode.');
  }

  let abortHandler: (() => void) | null = null;
  try {
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        video.onloadeddata = null;
        video.onerror = null;
      };
      if (signal.aborted) {
        reject(new DOMException('Proxy cancelled', 'AbortError'));
        return;
      }
      video.onloadeddata = () => {
        cleanup();
        resolve();
      };
      video.onerror = () => {
        cleanup();
        reject(new Error('Could not decode video for local proxy generation.'));
      };
      video.load();
    });

    const stream = canvas.captureStream(24);
    const chunks: Blob[] = [];
    const bitrate = targetResolution === '360p' ? 650_000 : 1_100_000;
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: bitrate,
    });

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    const stopPromise = new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => {
        const out = new Blob(chunks, { type: recorder.mimeType || mimeType });
        if (out.size === 0) {
          reject(new Error('Local proxy transcode produced an empty blob.'));
        } else {
          resolve(out);
        }
      };
      recorder.onerror = () => reject(new Error('Local proxy recorder encountered an error.'));
    });

    abortHandler = () => {
      try {
        video.pause();
        if (recorder.state !== 'inactive') recorder.stop();
      } catch {
        // ignore
      }
    };
    signal.addEventListener('abort', abortHandler, { once: true });

    video.currentTime = 0;
    // Play at 1.5x if browser supports it smoothly to finish faster while staying non-blocking
    video.playbackRate = 1.5;
    recorder.start(250);
    await video.play();

    await new Promise<void>((resolve) => {
      let rafId = 0;
      const drawLoop = () => {
        if (signal.aborted || video.ended || video.currentTime >= durationSec - 0.04) {
          cancelAnimationFrame(rafId);
          resolve();
          return;
        }
        ctx.drawImage(video, 0, 0, outW, outH);
        const pct = Math.min(96, Math.max(5, Math.round((video.currentTime / durationSec) * 95)));
        onProgress(pct);
        rafId = requestAnimationFrame(drawLoop);
      };
      video.onended = () => {
        cancelAnimationFrame(rafId);
        resolve();
      };
      rafId = requestAnimationFrame(drawLoop);
    });

    video.pause();
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    const proxyBlob = await stopPromise;
    stream.getTracks().forEach((t) => t.stop());

    if (signal.aborted) {
      throw new DOMException('Proxy cancelled', 'AbortError');
    }
    onProgress(100);
    return { blob: proxyBlob, mimeType: proxyBlob.type || mimeType };
  } finally {
    if (abortHandler) {
      signal.removeEventListener('abort', abortHandler);
    }
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(srcUrl);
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

/**
 * Manages asynchronous background editing proxy generation, IndexedDB caching,
 * source-fingerprint invalidation, cancellation, and ObjectURL lifecycle cleanup.
 */
export class ProxyMediaManager {
  private queue: ProxyQueueJob[] = [];
  private activeMediaId: string | null = null;
  private activeAbort: AbortController | null = null;
  private activeObjectUrls = new Map<string, string>();
  private isDraining = false;

  getActiveProxyUrl(mediaId: string): string | undefined {
    return this.activeObjectUrls.get(mediaId);
  }

  registerProxyUrl(mediaId: string, objectUrl: string): void {
    const prev = this.activeObjectUrls.get(mediaId);
    if (prev && prev !== objectUrl) {
      URL.revokeObjectURL(prev);
    }
    this.activeObjectUrls.set(mediaId, objectUrl);
  }

  revokeProxyUrl(mediaId: string): string | undefined {
    const prev = this.activeObjectUrls.get(mediaId);
    if (prev) {
      this.activeObjectUrls.delete(mediaId);
      URL.revokeObjectURL(prev);
      return prev;
    }
    return undefined;
  }

  revokeAllProxyUrls(alreadyRevokedUrls?: Iterable<string>): void {
    const excluded = new Set(alreadyRevokedUrls ?? []);
    for (const url of this.activeObjectUrls.values()) {
      if (!excluded.has(url)) {
        URL.revokeObjectURL(url);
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
   */
  async loadValidCachedProxyBlob(
    asset: MediaAsset
  ): Promise<{ blob: Blob; status: ProxyAssetStatus } | null> {
    const fingerprint = asset.sourceFingerprint || computeMediaFingerprint(asset);
    const cached = await loadLocalProxyBlob(asset.id);
    if (!cached) return null;

    if (!isProxyCacheValid(cached.sourceFingerprint, fingerprint)) {
      await deleteLocalProxyBlob(asset.id);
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
   * Restores a valid cached proxy from IndexedDB if its sourceFingerprint matches.
   * Automatically deletes & invalidates stale proxies when source media has changed.
   */
  async restoreCachedProxy(
    asset: MediaAsset
  ): Promise<{ proxyObjectUrl: string; status: ProxyAssetStatus } | null> {
    const valid = await this.loadValidCachedProxyBlob(asset);
    if (!valid) {
      this.revokeProxyUrl(asset.id);
      return null;
    }

    const proxyObjectUrl = URL.createObjectURL(valid.blob);
    this.registerProxyUrl(asset.id, proxyObjectUrl);
    return {
      proxyObjectUrl,
      status: valid.status,
    };
  }

  enqueue(job: ProxyQueueJob): void {
    // Deduplicate queued jobs for the same media asset
    this.queue = this.queue.filter((q) => q.asset.id !== job.asset.id);
    if (this.activeMediaId === job.asset.id) {
      return;
    }

    const fingerprint = job.asset.sourceFingerprint || computeMediaFingerprint(job.asset);
    job.onStatus({
      mediaId: job.asset.id,
      state: 'queued',
      progress: 0,
      resolution: job.targetResolution,
      sourceFingerprint: fingerprint,
      reason: `Queued background ${job.targetResolution} proxy generation.`,
      updatedAt: Date.now(),
    });

    this.queue.push(job);
    void this.drainQueue();
  }

  private async drainQueue(): Promise<void> {
    if (this.isDraining) return;
    this.isDraining = true;

    try {
      while (this.queue.length > 0) {
        const job = this.queue.shift()!;
        const fingerprint = job.asset.sourceFingerprint || computeMediaFingerprint(job.asset);

        // 1. Check IndexedDB cache first (with fingerprint validation)
        const cached = await this.restoreCachedProxy(job.asset);
        if (cached) {
          job.onStatus(cached.status);
          job.onReady(cached.proxyObjectUrl, cached.status.resolution || job.targetResolution, fingerprint);
          continue;
        }

        const abort = new AbortController();
        this.activeMediaId = job.asset.id;
        this.activeAbort = abort;

        try {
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
            try {
              const cloudProxy = await requestCloudPreviewProxy(job.asset.serverMediaId);
              const transientCloudBlobUrl = cloudProxy.proxyUrl.startsWith('blob:')
                ? cloudProxy.proxyUrl
                : null;
              try {
                if (abort.signal.aborted) continue;
                const fetched = await fetch(cloudProxy.proxyUrl, { signal: abort.signal });
                if (fetched.ok) {
                  const proxyBlob = await fetched.blob();
                  if (abort.signal.aborted) continue;
                  await saveLocalProxyBlob({
                    mediaId: job.asset.id,
                    projectId: job.projectId,
                    sourceFingerprint: fingerprint,
                    resolution: '480p',
                    source: 'free-cloud-ffmpeg',
                    mimeType: proxyBlob.type || 'video/mp4',
                    blob: proxyBlob,
                    sizeBytes: proxyBlob.size,
                  });
                  if (abort.signal.aborted) continue;
                  const proxyUrl = URL.createObjectURL(proxyBlob);
                  this.registerProxyUrl(job.asset.id, proxyUrl);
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
                  job.onReady(proxyUrl, '480p', fingerprint);
                  continue;
                }
              } finally {
                if (transientCloudBlobUrl) {
                  URL.revokeObjectURL(transientCloudBlobUrl);
                }
              }
            } catch {
              // Gracefully fall back to local browser proxy generation below
            }
          }

          // 3. Local non-blocking browser proxy transcode (defer cleanly under memory pressure)
          const resourceSnap = sharedResourceManager.getSnapshot();
          if (!resourceSnap.budget.allowBackgroundTasks) {
            job.onStatus({
              mediaId: job.asset.id,
              state: 'skipped',
              progress: 0,
              resolution: job.targetResolution,
              sourceFingerprint: fingerprint,
              reason: `Deferred local proxy transcode (${resourceSnap.assessment.level} memory pressure) — adaptive preview scaling active.`,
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

          const localProxy = await transcodeLocalEditingProxy(
            job.sourceBlob,
            job.asset,
            job.targetResolution,
            abort.signal,
            (pct) => {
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
          await saveLocalProxyBlob({
            mediaId: job.asset.id,
            projectId: job.projectId,
            sourceFingerprint: fingerprint,
            resolution: job.targetResolution,
            source: 'local-transcode',
            mimeType: localProxy.mimeType,
            blob: localProxy.blob,
            sizeBytes: localProxy.blob.size,
          });
          if (abort.signal.aborted) {
            continue;
          }

          const proxyObjectUrl = URL.createObjectURL(localProxy.blob);
          this.registerProxyUrl(job.asset.id, proxyObjectUrl);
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
          job.onReady(proxyObjectUrl, job.targetResolution, fingerprint);
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            continue;
          }
          const msg = err instanceof Error ? err.message : 'Proxy generation skipped.';
          const isSkip = msg.includes('25s local browser proxy limit') || msg.includes('unavailable');
          job.onStatus({
            mediaId: job.asset.id,
            state: isSkip ? 'skipped' : 'error',
            progress: 0,
            resolution: job.targetResolution,
            sourceFingerprint: fingerprint,
            reason: msg,
            updatedAt: Date.now(),
          });
        } finally {
          this.activeMediaId = null;
          this.activeAbort = null;
        }
      }
    } finally {
      this.isDraining = false;
    }
  }
}

export const proxyMediaManager = new ProxyMediaManager();
