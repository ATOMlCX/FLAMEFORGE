import type { ExportSettings, MediaAsset, ProjectData, RenderJobStatus } from '../types/project';
import type {
  DeviceCapabilitiesReport,
  FreeCloudQuotaSnapshot,
  HybridModeResolution,
  OrchestratedJob,
  ProcessingRouteDecision,
  ResolvedProcessingMode,
} from '../types/hybrid';
import { decideTaskRoute } from './hybridDecision';
import { renderProjectLocally, type LocalExportPipelinePreference } from './localRenderEngine';
import { buildApiAuthHeaders, resolveApiUrl } from '../platform/platformAdapter';
import { getFirebaseIdToken } from '../storage/firebase';

const CHUNK_SIZE_BYTES = 1024 * 1024; // 1 MB resilient resumable chunks

export class CloudQuotaExceededError extends Error {
  readonly code?: string;
  readonly quota?: FreeCloudQuotaSnapshot;

  constructor(message: string, code?: string, quota?: FreeCloudQuotaSnapshot) {
    super(message);
    this.name = 'CloudQuotaExceededError';
    this.code = code;
    this.quota = quota;
  }
}

export interface ResumableUploadResult {
  serverMediaId: string;
  serverUrl: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  hasVideo: boolean;
  quota?: FreeCloudQuotaSnapshot;
}

interface ResumableSessionState {
  uploadId: string;
  totalChunks: number;
}

/**
 * Resumable chunked media uploader for Cloud Mode (mobile & weak-PC cloud rendering).
 * Persists session keys per local asset so retries resume cleanly from the last
 * acknowledged chunk without re-uploading completed chunks.
 */
const activeUploadSessions = new Map<string, ResumableSessionState>();

export interface CloudBoostRemoteTarget {
  baseUrl: string;
  bearerToken?: string;
}

function buildTargetUrl(path: string, target?: CloudBoostRemoteTarget): string {
  if (target?.baseUrl) {
    return `${target.baseUrl.replace(/\/+$/, '')}${path}`;
  }
  return resolveApiUrl(path);
}

async function buildTargetHeaders(
  extra?: Record<string, string>,
  target?: CloudBoostRemoteTarget
): Promise<Record<string, string>> {
  const merged: Record<string, string> = { ...(extra || {}) };
  if (target?.bearerToken?.trim()) {
    merged.Authorization = `Bearer ${target.bearerToken.trim()}`;
    return buildApiAuthHeaders(merged, async () => null);
  }
  return buildApiAuthHeaders(merged, getFirebaseIdToken);
}

export async function resumableUploadMediaBlob(
  localAssetKey: string,
  blob: Blob,
  fileName: string,
  mimeType: string,
  options?: {
    signal?: AbortSignal;
    onProgress?: (bytesSent: number, bytesTotal: number) => void;
    remoteTarget?: CloudBoostRemoteTarget;
  }
): Promise<ResumableUploadResult> {
  const signal = options?.signal;
  const remoteTarget = options?.remoteTarget;
  const totalChunks = Math.max(1, Math.ceil(blob.size / CHUNK_SIZE_BYTES));

  const sessionMapKey = remoteTarget?.baseUrl ? `${remoteTarget.baseUrl}::${localAssetKey}` : localAssetKey;
  let session = activeUploadSessions.get(sessionMapKey);
  let receivedSet = new Set<number>();

  // Check if a previous upload session can be resumed
  if (session) {
    try {
      const statusHeaders = await buildTargetHeaders(undefined, remoteTarget);
      const statusResp = await fetch(buildTargetUrl(`/api/uploads/${session.uploadId}/status`, remoteTarget), {
        headers: statusHeaders,
        signal,
      });
      if (statusResp.ok) {
        const statusData = (await statusResp.json()) as {
          uploadId: string;
          receivedChunks: number[];
          totalChunks: number;
        };
        if (statusData.totalChunks === totalChunks) {
          receivedSet = new Set(statusData.receivedChunks);
        } else {
          session = undefined;
        }
      } else {
        session = undefined;
      }
    } catch {
      session = undefined;
    }
  }

  // Initialize new resumable session if none exists
  if (!session) {
    const initHeaders = await buildTargetHeaders({ 'Content-Type': 'application/json' }, remoteTarget);
    const initResp = await fetch(buildTargetUrl('/api/uploads/init', remoteTarget), {
      method: 'POST',
      headers: initHeaders,
      signal,
      body: JSON.stringify({
        fileName,
        fileSize: blob.size,
        mimeType: mimeType || 'application/octet-stream',
        totalChunks,
      }),
    });
    const initData = (await initResp.json()) as {
      uploadId?: string;
      error?: string;
      code?: string;
      quotaExhausted?: boolean;
      quota?: FreeCloudQuotaSnapshot;
    };
    if (initResp.status === 429 || initData.quotaExhausted) {
      throw new CloudQuotaExceededError(
        initData.error || 'Free cloud storage/quota limit reached — switching to Local Mode.',
        initData.code,
        initData.quota
      );
    }
    if (!initResp.ok || !initData.uploadId) {
      throw new Error(initData.error || 'Could not initialize resumable cloud upload.');
    }
    session = { uploadId: initData.uploadId, totalChunks };
    activeUploadSessions.set(sessionMapKey, session);
  }

  let bytesSent = 0;
  for (let i = 0; i < totalChunks; i++) {
    const start = i * CHUNK_SIZE_BYTES;
    const end = Math.min(blob.size, start + CHUNK_SIZE_BYTES);
    const chunkLen = end - start;

    if (receivedSet.has(i)) {
      bytesSent += chunkLen;
      options?.onProgress?.(bytesSent, blob.size);
      continue;
    }

    if (signal?.aborted) {
      throw new DOMException('Upload cancelled', 'AbortError');
    }

    const chunkBlob = blob.slice(start, end);
    const chunkHeaders = await buildTargetHeaders(
      { 'Content-Type': 'application/octet-stream' },
      remoteTarget
    );
    const putResp = await fetch(buildTargetUrl(`/api/uploads/${session.uploadId}/chunk/${i}`, remoteTarget), {
      method: 'PUT',
      headers: chunkHeaders,
      body: chunkBlob,
      signal,
    });
    if (!putResp.ok) {
      const errBody = (await putResp.json().catch(() => ({}))) as { error?: string };
      throw new Error(errBody.error || `Chunk ${i + 1}/${totalChunks} upload failed.`);
    }

    bytesSent += chunkLen;
    options?.onProgress?.(bytesSent, blob.size);
  }

  // Finalize & probe assembled file on server
  const completeHeaders = await buildTargetHeaders(undefined, remoteTarget);
  const completeResp = await fetch(buildTargetUrl(`/api/uploads/${session.uploadId}/complete`, remoteTarget), {
    method: 'POST',
    headers: completeHeaders,
    signal,
  });
  const completeData = (await completeResp.json()) as ResumableUploadResult & { error?: string };
  if (!completeResp.ok) {
    throw new Error(completeData.error || 'Could not finalize uploaded media file.');
  }

  activeUploadSessions.delete(sessionMapKey);
  return completeData;
}

export async function requestCloudPreviewProxy(
  serverMediaId: string,
  signal?: AbortSignal
): Promise<{
  proxyUrl: string;
  width: number;
  height: number;
  size: number;
  quota?: FreeCloudQuotaSnapshot;
}> {
  if (signal?.aborted) {
    throw new DOMException('Cloud proxy request cancelled', 'AbortError');
  }
  const headers = await buildApiAuthHeaders(undefined, getFirebaseIdToken);
  if (signal?.aborted) {
    throw new DOMException('Cloud proxy request cancelled', 'AbortError');
  }
  const resp = await fetch(resolveApiUrl(`/api/media/${encodeURIComponent(serverMediaId)}/proxy`), {
    method: 'POST',
    headers,
    signal,
  });
  if (signal?.aborted) {
    throw new DOMException('Cloud proxy request cancelled', 'AbortError');
  }
  const data = (await resp.json()) as {
    proxyUrl?: string;
    width?: number;
    height?: number;
    size?: number;
    error?: string;
    code?: string;
    quotaExhausted?: boolean;
    quota?: FreeCloudQuotaSnapshot;
  };
  if (signal?.aborted) {
    throw new DOMException('Cloud proxy request cancelled', 'AbortError');
  }
  if (resp.status === 429 || data.quotaExhausted) {
    throw new CloudQuotaExceededError(
      data.error || 'Free cloud proxy quota reached — continuing with local preview.',
      data.code,
      data.quota
    );
  }
  if (!resp.ok || !data.proxyUrl) {
    throw new Error(data.error || 'Could not generate cloud preview proxy.');
  }
  // Fetch proxy blob with auth headers into a local object URL so <video> plays under strict ownership checks
  let resolvedProxyUrl = resolveApiUrl(data.proxyUrl);
  try {
    const proxyFetch = await fetch(resolvedProxyUrl, { headers, signal });
    if (signal?.aborted) {
      throw new DOMException('Cloud proxy request cancelled', 'AbortError');
    }
    if (proxyFetch.ok) {
      const proxyBlob = await proxyFetch.blob();
      if (signal?.aborted) {
        throw new DOMException('Cloud proxy request cancelled', 'AbortError');
      }
      resolvedProxyUrl = URL.createObjectURL(proxyBlob);
    }
  } catch (err) {
    if (
      signal?.aborted ||
      (err instanceof DOMException && err.name === 'AbortError') ||
      (err instanceof Error && err.name === 'AbortError')
    ) {
      throw new DOMException('Cloud proxy request cancelled', 'AbortError');
    }
    // Keep server path if local blob conversion fails (non-abort)
  }
  return {
    proxyUrl: resolvedProxyUrl,
    width: data.width || 854,
    height: data.height || 480,
    size: data.size || 0,
    quota: data.quota,
  };
}

export interface ExportExecutionParams {
  project: ProjectData;
  settings: ExportSettings;
  mediaAssets: MediaAsset[];
  mediaBlobs: Record<string, Blob>;
  resolution: HybridModeResolution;
  capabilities: DeviceCapabilitiesReport;
  quota?: FreeCloudQuotaSnapshot | null;
  explicitTargetOverride?: ResolvedProcessingMode;
  localPipelineOverride?: LocalExportPipelinePreference;
  cloudBoostTarget?: CloudBoostRemoteTarget;
  retryCount?: number;
  onJobUpdate: (job: OrchestratedJob) => void;
  onAssetServerSynced?: (localMediaId: string, serverMediaId: string, serverUrl: string) => void;
  onAssetUploadedAudit?: (assetName: string, sizeBytes: number) => void;
  onQuotaUpdate?: (quota: FreeCloudQuotaSnapshot) => void;
}

export interface RunningJobHandle {
  jobId: string;
  route: ProcessingRouteDecision;
  cancel: () => Promise<void>;
  promise: Promise<OrchestratedJob>;
}

/**
 * Central Hybrid ProcessingOrchestrator:
 * - Decides LOCAL vs CLOUD routing per task.
 * - Executes local browser rendering OR resumable cloud upload + FFmpeg worker rendering.
 * - Tracks live progress, cancellation, retry count, and clean failure recovery.
 */
export class ProcessingOrchestrator {
  private activeControllers = new Map<string, { abort: AbortController; cloudJobId?: string }>();

  resolveExportRoute(
    resolution: HybridModeResolution,
    capabilities: DeviceCapabilitiesReport,
    settings: ExportSettings,
    explicitTargetOverride?: ResolvedProcessingMode,
    quota?: FreeCloudQuotaSnapshot | null,
    timelineDurationSec = 0
  ): ProcessingRouteDecision {
    const effectiveResolution: HybridModeResolution = explicitTargetOverride
      ? {
          ...resolution,
          activeMode: explicitTargetOverride,
          preference: explicitTargetOverride,
          requiresUploadForCloudExport: explicitTargetOverride === 'cloud',
        }
      : resolution;
    return decideTaskRoute(
      'final_export',
      effectiveResolution,
      capabilities,
      settings,
      quota,
      timelineDurationSec
    );
  }

  startExport(params: ExportExecutionParams): RunningJobHandle {
    let timelineDurationSec = 0;
    for (const c of params.project.clips) {
      timelineDurationSec = Math.max(timelineDurationSec, c.startTime + c.duration);
    }
    const route = this.resolveExportRoute(
      params.resolution,
      params.capabilities,
      params.settings,
      params.explicitTargetOverride,
      params.quota,
      timelineDurationSec
    );

    const jobId = `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const abortController = new AbortController();
    const controlEntry: { abort: AbortController; cloudJobId?: string } = { abort: abortController };
    this.activeControllers.set(jobId, controlEntry);

    let currentJob: OrchestratedJob = {
      id: jobId,
      task: 'final_export',
      target: route.target,
      engine: route.engine,
      status: 'queued',
      progress: 1,
      stage:
        route.target === 'local'
          ? 'Initializing local on-device render pipeline'
          : 'Preparing cloud FFmpeg worker job',
      startedAt: Date.now(),
      updatedAt: Date.now(),
      retryCount: params.retryCount ?? 0,
      canRetry: false,
    };

    const emit = (patch: Partial<OrchestratedJob>) => {
      currentJob = {
        ...currentJob,
        ...patch,
        updatedAt: Date.now(),
      };
      params.onJobUpdate(currentJob);
    };

    emit({});

    const executeLocalPipeline = async (fallbackNotice?: string): Promise<OrchestratedJob> => {
      if (fallbackNotice) {
        emit({
          target: 'local',
          engine: 'browser-local-encoder',
          status: 'processing',
          progress: 5,
          stage: 'Free cloud quota reached — falling back to Local Device Render',
          notice: fallbackNotice,
          quotaFallbackTriggered: true,
        });
      }
      const localOut = await renderProjectLocally({
        project: params.project,
        settings: params.settings,
        mediaAssets: params.mediaAssets,
        mediaBlobs: params.mediaBlobs,
        deviceTier: params.capabilities.deviceTier ?? 'MEDIUM',
        localPipelineOverride: params.localPipelineOverride,
        signal: abortController.signal,
        onProgress: (patch) => emit(patch),
      });

      const combinedNotice = [fallbackNotice, localOut.notice].filter(Boolean).join(' ') || undefined;
      emit({
        target: 'local',
        engine: 'browser-local-encoder',
        exportPipeline: localOut.pipeline,
        measuredFps: localOut.metrics.avgRenderFps,
        etaSeconds: 0,
        exportMetrics: {
          pipeline: localOut.metrics.pipeline,
          label: localOut.metrics.label,
          totalTimeMs: localOut.metrics.totalTimeMs,
          renderedFrames: localOut.metrics.renderedFrames,
          avgRenderFps: localOut.metrics.avgRenderFps,
          encodeSpeedMultiplier: localOut.metrics.encodeSpeedMultiplier,
          outputBytes: localOut.metrics.outputBytes,
          peakHeapMB: localOut.metrics.peakHeapMB,
          codecLabel: localOut.metrics.codecLabel,
        },
        status: 'completed',
        progress: 100,
        stage: fallbackNotice
          ? 'Completed via Local Fallback (free cloud cap reached · ₹0 cost)'
          : localOut.pipeline === 'webcodecs-mp4'
            ? `WebCodecs MP4 render verified (${localOut.metrics.encodeSpeedMultiplier}x realtime · ${(localOut.metrics.totalTimeMs / 1000).toFixed(1)}s)`
            : `Local MediaRecorder render verified (${(localOut.metrics.totalTimeMs / 1000).toFixed(1)}s)`,
        downloadUrl: localOut.downloadUrl,
        fileName: localOut.fileName,
        fileSizeBytes: localOut.blob.size,
        notice: combinedNotice,
        quotaFallbackTriggered: Boolean(fallbackNotice || route.quotaFallbackTriggered),
        canRetry: false,
        verifiedMeta: {
          width: localOut.width,
          height: localOut.height,
          fps: localOut.fps,
          duration: localOut.duration,
          videoCodec: localOut.videoCodecLabel,
          audioCodec: localOut.audioCodecLabel,
          verificationMethod: 'browser-media-verify',
        },
      });
      return currentJob;
    };

    const run = async (): Promise<OrchestratedJob> => {
      try {
        if (route.target === 'local') {
          return await executeLocalPipeline(route.quotaFallbackTriggered ? route.reason : undefined);
        }

        // CLOUD MODE (₹0 Limited-Free-Cloud): 1) Resumable upload of any local-only source media
        const neededIds = Array.from(
          new Set(params.project.clips.map((c) => c.mediaId).filter((id): id is string => Boolean(id)))
        );
        const mediaIdMap: Record<string, string> = {};
        const assetsToUpload: Array<{ asset: MediaAsset; blob: Blob }> = [];

        for (const localId of neededIds) {
          const asset = params.mediaAssets.find((m) => m.id === localId);
          if (!asset) continue;
          if (asset.serverMediaId) {
            const headHeaders = await buildTargetHeaders(undefined, params.cloudBoostTarget);
            const head = await fetch(
              buildTargetUrl(`/api/media/${encodeURIComponent(asset.serverMediaId)}`, params.cloudBoostTarget),
              {
                method: 'HEAD',
                headers: headHeaders,
                signal: abortController.signal,
              }
            );
            if (head.ok) {
              mediaIdMap[localId] = asset.serverMediaId;
              continue;
            }
          }
          const blob = params.mediaBlobs[localId];
          if (blob) {
            assetsToUpload.push({ asset, blob });
          }
        }

        if (assetsToUpload.length > 0) {
          const totalBytes = assetsToUpload.reduce((acc, item) => acc + item.blob.size, 0);
          let completedBytes = 0;

          for (let idx = 0; idx < assetsToUpload.length; idx++) {
            const { asset, blob } = assetsToUpload[idx];
            emit({
              status: 'uploading',
              progress: Math.min(25, Math.max(3, Math.round((completedBytes / Math.max(1, totalBytes)) * 25))),
              stage: `Resumable upload (${idx + 1}/${assetsToUpload.length}): ${asset.name}`,
              uploadBytesSent: completedBytes,
              uploadBytesTotal: totalBytes,
            });

            const uploaded = await resumableUploadMediaBlob(
              asset.id,
              blob,
              asset.name,
              asset.mimeType,
              {
                signal: abortController.signal,
                remoteTarget: params.cloudBoostTarget,
                onProgress: (sent) => {
                  const totalSent = completedBytes + sent;
                  const pct = Math.min(28, Math.max(3, Math.round((totalSent / Math.max(1, totalBytes)) * 28)));
                  emit({
                    status: 'uploading',
                    progress: pct,
                    stage: `Resumable upload (${idx + 1}/${assetsToUpload.length}): ${Math.round((totalSent / Math.max(1, totalBytes)) * 100)}%`,
                    uploadBytesSent: totalSent,
                    uploadBytesTotal: totalBytes,
                  });
                },
              }
            );
            completedBytes += blob.size;
            mediaIdMap[asset.id] = uploaded.serverMediaId;
            params.onAssetServerSynced?.(asset.id, uploaded.serverMediaId, uploaded.serverUrl);
            params.onAssetUploadedAudit?.(asset.name, blob.size);
            if (uploaded.quota) params.onQuotaUpdate?.(uploaded.quota);
          }
        }

        if (abortController.signal.aborted) {
          throw new DOMException('Render cancelled by user', 'AbortError');
        }

        // 2) Queue quota-capped Cloud / CloudBoost BYOC FFmpeg render job
        emit({
          status: 'processing',
          progress: 30,
          stage: params.cloudBoostTarget
            ? 'Dispatching timeline to your CloudBoost compute server'
            : 'Dispatching timeline to Limited-Free-Cloud FFmpeg worker',
        });

        const renderHeaders = await buildTargetHeaders(
          { 'Content-Type': 'application/json' },
          params.cloudBoostTarget
        );
        const startResp = await fetch(buildTargetUrl('/api/render', params.cloudBoostTarget), {
          method: 'POST',
          headers: renderHeaders,
          signal: abortController.signal,
          body: JSON.stringify({
            project: params.project,
            settings: params.settings,
            mediaIdMap,
          }),
        });
        const startData = (await startResp.json()) as RenderJobStatus & {
          error?: string;
          code?: string;
          quotaExhausted?: boolean;
          quota?: FreeCloudQuotaSnapshot;
        };
        if (startData.quota) {
          params.onQuotaUpdate?.(startData.quota);
        }
        if (startResp.status === 429 || startData.quotaExhausted) {
          throw new CloudQuotaExceededError(
            startData.error || 'Free cloud rendering limit reached — falling back to Local Device Render.',
            startData.code,
            startData.quota
          );
        }
        if (!startResp.ok || !startData.jobId) {
          throw new Error(startData.error || 'Cloud FFmpeg worker rejected render job.');
        }

        controlEntry.cloudJobId = startData.jobId;

        // 3) Poll Cloud FFmpeg Worker until terminal state
        while (true) {
          if (abortController.signal.aborted) {
            throw new DOMException('Render cancelled by user', 'AbortError');
          }
          await new Promise<void>((resolve) => setTimeout(resolve, 600));
          if (abortController.signal.aborted) {
            throw new DOMException('Render cancelled by user', 'AbortError');
          }

          const pollHeaders = await buildTargetHeaders(undefined, params.cloudBoostTarget);
          const pollResp = await fetch(
            buildTargetUrl(`/api/render/${encodeURIComponent(startData.jobId)}`, params.cloudBoostTarget),
            {
              headers: pollHeaders,
              signal: abortController.signal,
            }
          );
          if (!pollResp.ok) {
            throw new Error('Lost connection to Cloud FFmpeg Worker while polling progress.');
          }
          const cloudStatus = (await pollResp.json()) as RenderJobStatus;
          const mappedPct = Math.min(99, Math.max(30, Math.round(30 + (cloudStatus.progress / 100) * 70)));

          if (cloudStatus.status === 'completed') {
            let finalDownloadUrl = cloudStatus.downloadUrl
              ? buildTargetUrl(cloudStatus.downloadUrl, params.cloudBoostTarget)
              : undefined;
            if (finalDownloadUrl) {
              const dlHeaders = await buildTargetHeaders(undefined, params.cloudBoostTarget);
              const dlResp = await fetch(finalDownloadUrl, {
                headers: dlHeaders,
                signal: abortController.signal,
              });
              if (dlResp.ok) {
                const exportedBlob = await dlResp.blob();
                finalDownloadUrl = URL.createObjectURL(exportedBlob);
              }
            }
            emit({
              status: 'completed',
              progress: 100,
              stage: 'Cloud FFmpeg render verified with ffprobe',
              downloadUrl: finalDownloadUrl,
              fileName: cloudStatus.fileName,
              fileSizeBytes: cloudStatus.fileSizeBytes,
              canRetry: false,
              verifiedMeta: cloudStatus.verifiedMeta
                ? {
                    ...cloudStatus.verifiedMeta,
                    verificationMethod: 'ffprobe',
                  }
                : undefined,
            });
            return currentJob;
          }

          if (cloudStatus.status === 'failed') {
            throw new Error(cloudStatus.error || 'Cloud FFmpeg rendering failed.');
          }

          if (cloudStatus.status === 'cancelled') {
            emit({
              status: 'cancelled',
              stage: 'Cancelled by user',
              canRetry: true,
            });
            return currentJob;
          }

          emit({
            status: cloudStatus.status === 'verifying' ? 'verifying' : 'processing',
            progress: mappedPct,
            stage: cloudStatus.stage,
          });
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          emit({
            status: 'cancelled',
            stage: 'Cancelled by user',
            canRetry: true,
          });
          return currentJob;
        }
        // Graceful automatic fallback to LOCAL rendering whenever ₹0 free cloud quota is hit!
        if (err instanceof CloudQuotaExceededError) {
          if (err.quota) {
            params.onQuotaUpdate?.(err.quota);
          }
          if (params.capabilities.mediaRecorderSupported && params.capabilities.mediaRecorderCodecs.length > 0) {
            try {
              return await executeLocalPipeline(
                `${err.message} Completed automatically on your device with ₹0 cloud cost (no paid fallback).`
              );
            } catch (localErr) {
              const localMsg = localErr instanceof Error ? localErr.message : 'Local fallback render failed.';
              emit({
                target: 'local',
                status: 'failed',
                stage: 'Free cloud exhausted & local fallback failed',
                error: `${err.message} Local fallback error: ${localMsg}`,
                quotaFallbackTriggered: true,
                canRetry: true,
              });
              return currentJob;
            }
          }
          emit({
            status: 'failed',
            stage: 'Free cloud capacity exhausted (no paid fallback)',
            error: `${err.message} Paid cloud fallback is disabled (₹0 budget).`,
            quotaFallbackTriggered: true,
            canRetry: false,
          });
          return currentJob;
        }
        const message = err instanceof Error ? err.message : 'Export job failed unexpectedly.';
        emit({
          status: 'failed',
          stage: route.target === 'local' ? 'Local render failed' : 'Cloud render failed',
          error: message,
          canRetry: true,
        });
        return currentJob;
      } finally {
        this.activeControllers.delete(jobId);
      }
    };

    const cancel = async () => {
      abortController.abort();
      if (controlEntry.cloudJobId) {
        const cancelHeaders = await buildTargetHeaders(undefined, params.cloudBoostTarget);
        await fetch(
          buildTargetUrl(`/api/render/${encodeURIComponent(controlEntry.cloudJobId)}`, params.cloudBoostTarget),
          {
            method: 'DELETE',
            headers: cancelHeaders,
          }
        ).catch(() => {});
      }
    };

    return {
      jobId,
      route,
      cancel,
      promise: run(),
    };
  }
}

export const processingOrchestrator = new ProcessingOrchestrator();
