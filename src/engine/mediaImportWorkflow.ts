/**
 * Failure-safe media import, relink, voiceover recording, and sample-generation
 * workflows with strict Blob URL ownership tracking.
 *
 * Guarantees:
 * - `isImporting` is reset on every exit path via `try ... finally`.
 * - Per-file failure isolation: an error in one file never hides or discards
 *   successfully imported files in the same batch.
 * - No invisible IndexedDB records: persistence succeeds before state commit,
 *   and a state commit failure rolls back the IndexedDB record best-effort.
 * - Explicit structured import results (`importedIds`, `importedAssets`, `failed`)
 *   so callers like voiceover recording never rely on array order or timestamps.
 * - Temporary `blob:` URLs (primary media URL and separate `blob:` thumbnail URLs)
 *   are always revoked on failure and never revoked once transferred to a committed asset.
 */

import type { MediaAsset } from '../types/project';
import type { FreeCloudQuotaSnapshot, ResolvedProcessingMode } from '../types/hybrid';
import type {
  BrowserCodecSupportReport,
  MediaImportCompatibilityResult,
} from './mediaCodecSupport';
import { computeMediaFingerprint } from './proxyManager';
import { CloudQuotaExceededError } from './processingOrchestrator';

export type MediaKind = 'video' | 'audio' | 'image';

export interface MediaThumbnailMetadata {
  thumbnailUrl?: string;
  width: number;
  height: number;
  duration: number;
}

export interface MediaAudioAnalysis {
  waveform: number[];
  beatMarkers: number[];
  duration?: number;
}

export interface MediaCloudUploadResult {
  serverMediaId: string;
  serverUrl: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  quota?: FreeCloudQuotaSnapshot;
}

export interface MediaCloudProxyResult {
  proxyUrl: string;
  quota?: FreeCloudQuotaSnapshot;
}

export interface MediaImportFailure {
  fileName: string;
  error: string;
}

export interface MediaImportResult {
  importedIds: string[];
  importedAssets: MediaAsset[];
  failed: MediaImportFailure[];
}

export function isBlobObjectUrl(url: string | undefined | null): url is string {
  return typeof url === 'string' && url.startsWith('blob:');
}

function normalizeMediaDuration(raw: number | undefined): number {
  const safe = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0.5;
  return Math.max(0.5, Number(safe.toFixed(3)));
}

/**
 * Tracks ownership of temporary `blob:` object URLs created during a media
 * import, relink, or sample-generation transaction.
 *
 * Calling `transferOwnership()` hands all tracked URLs to a committed asset so
 * cleanup will never revoke live asset URLs. Calling `revokeUnowned()` revokes
 * each unowned URL at most once.
 */
export class BlobUrlOwnershipTracker {
  private readonly ownedUrls = new Set<string>();
  private readonly revokedUrls = new Set<string>();
  private transferred = false;

  constructor(private readonly revokeFn: (url: string) => void = (url) => URL.revokeObjectURL(url)) {}

  track(url: string | undefined | null): void {
    if (!isBlobObjectUrl(url)) return;
    if (this.transferred || this.revokedUrls.has(url)) return;
    this.ownedUrls.add(url);
  }

  transferOwnership(): void {
    this.transferred = true;
    this.ownedUrls.clear();
  }

  revokeUnowned(): string[] {
    if (this.transferred || this.ownedUrls.size === 0) return [];
    const revokedNow: string[] = [];
    for (const url of this.ownedUrls) {
      if (this.revokedUrls.has(url)) continue;
      this.revokedUrls.add(url);
      try {
        this.revokeFn(url);
      } catch {
        // Continue revoking any remaining temporary URLs
      }
      revokedNow.push(url);
    }
    this.ownedUrls.clear();
    return revokedNow;
  }
}

/**
 * Safely revokes all unique `blob:` URLs owned by an existing MediaAsset
 * (`objectUrl`, `proxyObjectUrl`, and `blob:` `thumbnailUrl`), skipping any URLs
 * explicitly listed in `excludeUrls` and avoiding double revocation.
 */
export function safeRevokeAssetBlobUrls(
  asset: Pick<MediaAsset, 'objectUrl' | 'proxyObjectUrl' | 'proxyUrl' | 'thumbnailUrl'> | undefined | null,
  revokeFn: (url: string) => void = (url) => URL.revokeObjectURL(url),
  excludeUrls?: Iterable<string | undefined | null>
): string[] {
  if (!asset) return [];
  const excluded = new Set<string>();
  if (excludeUrls) {
    for (const url of excludeUrls) {
      if (typeof url === 'string') excluded.add(url);
    }
  }
  const seen = new Set<string>();
  const revoked: string[] = [];
  for (const url of [asset.objectUrl, asset.proxyObjectUrl, asset.proxyUrl, asset.thumbnailUrl]) {
    if (!isBlobObjectUrl(url) || excluded.has(url) || seen.has(url)) continue;
    seen.add(url);
    try {
      revokeFn(url);
      revoked.push(url);
    } catch {
      // Ignore individual revocation failures
    }
  }
  return revoked;
}

export interface ImportMediaFilesWorkflowDeps {
  files: File[];
  setImporting: (importing: boolean) => void;
  getProjectId: () => string;
  getActiveMode: () => ResolvedProcessingMode;
  getCloudQuota: () => FreeCloudQuotaSnapshot | null;
  setCloudQuota: (quota: FreeCloudQuotaSnapshot) => void;
  isOnline: () => boolean;
  probeCodecSupport: () => BrowserCodecSupportReport;
  checkCompatibility: (
    fileName: string,
    mimeType: string,
    codecSupport: BrowserCodecSupportReport
  ) => MediaImportCompatibilityResult;
  classifyMedia: (fileName: string, mimeType: string) => MediaKind | null;
  generateMediaId: () => string;
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
  generateThumbnail: (
    file: Blob,
    kind: MediaKind,
    objectUrl: string
  ) => Promise<MediaThumbnailMetadata>;
  analyzeAudio: (file: Blob, peakCount: number) => Promise<MediaAudioAnalysis>;
  uploadToCloud: (
    mediaId: string,
    file: Blob,
    fileName: string,
    mimeType: string
  ) => Promise<MediaCloudUploadResult>;
  requestCloudProxy: (serverMediaId: string) => Promise<MediaCloudProxyResult>;
  saveLocalMedia: (projectId: string, asset: MediaAsset, blob: Blob) => Promise<void>;
  deleteLocalMedia?: (mediaId: string) => Promise<void>;
  commitAsset: (asset: MediaAsset, blob: Blob) => void;
  enqueueProxy?: (asset: MediaAsset, blob: Blob) => void;
  showToast: (type: 'info' | 'success' | 'error', message: string) => void;
}

export async function runImportMediaFilesWorkflow(
  deps: ImportMediaFilesWorkflowDeps
): Promise<MediaImportResult> {
  const importedIds: string[] = [];
  const importedAssets: MediaAsset[] = [];
  const committedPairs: Array<{ asset: MediaAsset; file: File }> = [];
  const failed: MediaImportFailure[] = [];

  if (deps.files.length === 0) {
    return { importedIds, importedAssets, failed };
  }

  const targetProjectId = deps.getProjectId();
  deps.setImporting(true);
  try {
    let codecSupport: BrowserCodecSupportReport;
    try {
      codecSupport = deps.probeCodecSupport();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to inspect browser codec support.';
      for (const file of deps.files) {
        failed.push({ fileName: file.name, error: msg });
      }
      deps.showToast('error', msg);
      return { importedIds, importedAssets, failed };
    }

    for (const file of deps.files) {
      const tracker = new BlobUrlOwnershipTracker(deps.revokeObjectURL);
      try {
        const compat = deps.checkCompatibility(file.name, file.type, codecSupport);
        if (!compat.supported) {
          failed.push({
            fileName: file.name,
            error: compat.error || `"${file.name}" is not a supported format.`,
          });
          continue;
        }
        if (compat.warning) {
          deps.showToast('info', compat.warning);
        }

        const kind = deps.classifyMedia(file.name, file.type);
        if (!kind) {
          failed.push({
            fileName: file.name,
            error: `"${file.name}" is not a supported format (use MP4, MOV, WEBM, MP3, WAV, AAC, PNG, JPG, WEBP).`,
          });
          continue;
        }

        const mediaId = deps.generateMediaId();
        const objectUrl = deps.createObjectURL(file);
        tracker.track(objectUrl);

        const localMeta = await deps.generateThumbnail(file, kind, objectUrl);
        tracker.track(localMeta.thumbnailUrl);

        let waveform: number[] | undefined;
        let beatMarkers: number[] | undefined;

        if (kind === 'audio' || kind === 'video') {
          const analysis = await deps.analyzeAudio(file, 140);
          if (analysis.waveform.length > 0) waveform = analysis.waveform;
          if (analysis.beatMarkers.length > 0) beatMarkers = analysis.beatMarkers;
        }

        // Hybrid Media Upload Policy:
        // - LOCAL MODE: Keep footage 100% local in IndexedDB with zero silent cloud uploads.
        // - CLOUD MODE: Use resumable chunked upload + optional 480p proxy with local fallback.
        let serverMediaId: string | undefined;
        let serverUrl: string | undefined;
        let proxyUrl: string | undefined;
        let fps = 30;
        let duration = localMeta.duration;
        let width = localMeta.width;
        let height = localMeta.height;

        const activeMode = deps.getActiveMode();
        const quota = deps.getCloudQuota();
        const canUploadToFreeCloud = !quota || quota.canAcceptCloudUpload;
        const shouldUploadNow = activeMode === 'cloud' && canUploadToFreeCloud && deps.isOnline();

        if (shouldUploadNow) {
          try {
            const uploaded = await deps.uploadToCloud(mediaId, file, file.name, file.type);
            serverMediaId = uploaded.serverMediaId;
            serverUrl = uploaded.serverUrl;
            if (uploaded.quota) deps.setCloudQuota(uploaded.quota);
            if (uploaded.duration > 0) duration = uploaded.duration;
            if (uploaded.width > 0) width = uploaded.width;
            if (uploaded.height > 0) height = uploaded.height;
            if (uploaded.fps > 0) fps = uploaded.fps;

            if (
              kind === 'video' &&
              serverMediaId &&
              (!uploaded.quota || uploaded.quota.canAcceptCloudProxy)
            ) {
              try {
                const proxy = await deps.requestCloudProxy(serverMediaId);
                proxyUrl = proxy.proxyUrl;
                tracker.track(proxyUrl);
                if (proxy.quota) deps.setCloudQuota(proxy.quota);
              } catch (proxyErr) {
                if (proxyErr instanceof CloudQuotaExceededError && proxyErr.quota) {
                  deps.setCloudQuota(proxyErr.quota);
                }
              }
            }
          } catch (uploadErr) {
            if (uploadErr instanceof CloudQuotaExceededError) {
              if (uploadErr.quota) deps.setCloudQuota(uploadErr.quota);
              deps.showToast('info', `${uploadErr.message} Saved locally in IndexedDB.`);
            }
            // Keep working locally in IndexedDB if network upload or free quota cap hit
          }
        } else if (activeMode === 'cloud' && !canUploadToFreeCloud) {
          deps.showToast(
            'info',
            'Free cloud storage cap reached — media kept locally in IndexedDB (no paid fallback).'
          );
        }

        const assetBase: MediaAsset = {
          id: mediaId,
          name: file.name,
          type: kind,
          mimeType:
            file.type ||
            (kind === 'video' ? 'video/mp4' : kind === 'audio' ? 'audio/mpeg' : 'image/png'),
          size: file.size,
          duration: normalizeMediaDuration(duration),
          width,
          height,
          fps,
          serverMediaId,
          serverUrl,
          proxyUrl,
          objectUrl,
          thumbnailUrl: localMeta.thumbnailUrl,
          waveform,
          beatMarkers,
          createdAt: Date.now(),
        };
        const asset: MediaAsset = {
          ...assetBase,
          sourceFingerprint: computeMediaFingerprint(assetBase),
        };

        if (deps.getProjectId() !== targetProjectId) {
          throw new Error('Project changed before media import completed.');
        }

        // Persist first, then commit to store state, then transfer URL ownership.
        await deps.saveLocalMedia(targetProjectId, asset, file);
        try {
          if (deps.getProjectId() !== targetProjectId) {
            throw new Error('Project changed before media import committed.');
          }
          deps.commitAsset(asset, file);
        } catch (commitErr) {
          if (deps.deleteLocalMedia) {
            await deps.deleteLocalMedia(asset.id).catch(() => {});
          }
          throw commitErr;
        }

        tracker.transferOwnership();
        importedAssets.push(asset);
        importedIds.push(asset.id);
        committedPairs.push({ asset, file });
      } catch (fileErr) {
        const reason =
          fileErr instanceof Error && fileErr.message
            ? fileErr.message
            : 'Unexpected error while importing media file.';
        failed.push({
          fileName: file.name,
          error: `Failed to import "${file.name}": ${reason}`,
        });
      } finally {
        tracker.revokeUnowned();
      }
    }

    // Schedule non-blocking background editing proxies only if still on the same project.
    if (deps.enqueueProxy && deps.getProjectId() === targetProjectId) {
      for (const { asset, file } of committedPairs) {
        if (asset.type === 'video') {
          try {
            deps.enqueueProxy(asset, file);
          } catch {
            // Proxy scheduling failures must never fail already committed imports
          }
        }
      }
    }

    if (failed.length > 0 && importedAssets.length > 0) {
      deps.showToast(
        'error',
        `Imported ${importedAssets.length} file${importedAssets.length > 1 ? 's' : ''}, ${failed.length} failed: ${failed[0].error}`
      );
    } else if (failed.length > 0) {
      deps.showToast('error', failed[0].error);
    } else if (importedAssets.length > 0) {
      deps.showToast(
        'success',
        `Imported ${importedAssets.length} media file${importedAssets.length > 1 ? 's' : ''}`
      );
    }

    return { importedIds, importedAssets, failed };
  } finally {
    deps.setImporting(false);
  }
}

export interface ImportRecordedAudioWorkflowDeps {
  blob: Blob;
  name?: string;
  importFiles: (files: File[]) => Promise<MediaImportResult>;
  addMediaToTimeline: (mediaId: string, startTime?: number) => void;
  getPlayheadTime: () => number;
}

export async function runImportRecordedAudioWorkflow(
  deps: ImportRecordedAudioWorkflowDeps
): Promise<MediaAsset | null> {
  if (!deps.blob || deps.blob.size === 0) {
    return null;
  }
  const file = new File(
    [deps.blob],
    deps.name || `Voiceover_${new Date().toLocaleTimeString().replace(/[:\s]/g, '_')}.webm`,
    {
      type: deps.blob.type || 'audio/webm',
    }
  );
  const result = await deps.importFiles([file]);
  const createdId = result.importedIds[0];
  const createdAsset = result.importedAssets[0] ?? null;
  if (!createdId) {
    return null;
  }
  deps.addMediaToTimeline(createdId, deps.getPlayheadTime());
  return createdAsset;
}

export interface RelinkMediaAssetWorkflowDeps {
  missingMediaId: string;
  file: File;
  setImporting: (importing: boolean) => void;
  getProjectId: () => string;
  classifyMedia: (fileName: string, mimeType: string) => MediaKind | null;
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
  generateThumbnail: (
    file: Blob,
    kind: MediaKind,
    objectUrl: string
  ) => Promise<MediaThumbnailMetadata>;
  analyzeAudio: (file: Blob, peakCount: number) => Promise<MediaAudioAnalysis>;
  /**
   * Atomically replaces the IndexedDB media record (and clears any stale proxy)
   * inside a single Dexie readwrite transaction. Evaluates `shouldCommit` inside
   * the open transaction so a mid-flight project switch aborts the DB write
   * without mutating any UI state.
   */
  replaceLocalMediaTransactional: (
    projectId: string,
    asset: MediaAsset,
    blob: Blob,
    shouldCommit?: () => boolean
  ) => Promise<void>;
  /**
   * Commits the relinked asset to Zustand state strictly AFTER the IndexedDB
   * transaction has completed, and returns the replaced previous asset (if any).
   */
  commitRelink: (
    missingMediaId: string,
    asset: MediaAsset,
    file: File
  ) => MediaAsset | undefined;
  cancelPendingProxy?: (mediaId: string) => string | undefined | void;
  enqueueProxy?: (asset: MediaAsset, blob: Blob) => void;
  showToast: (type: 'info' | 'success' | 'error', message: string) => void;
}

export async function runRelinkMediaAssetWorkflow(
  deps: RelinkMediaAssetWorkflowDeps
): Promise<MediaAsset | null> {
  const mediaType = deps.classifyMedia(deps.file.name, deps.file.type);
  if (!mediaType) {
    deps.showToast('error', `Unsupported media format for "${deps.file.name}".`);
    return null;
  }

  const targetProjectId = deps.getProjectId();
  deps.setImporting(true);
  const tracker = new BlobUrlOwnershipTracker(deps.revokeObjectURL);

  try {
    // 1. Prepare replacement media and temporary URLs.
    const objectUrl = deps.createObjectURL(deps.file);
    tracker.track(objectUrl);

    const localMeta = await deps.generateThumbnail(deps.file, mediaType, objectUrl);
    tracker.track(localMeta.thumbnailUrl);

    let waveform: number[] | undefined;
    let beatMarkers: number[] | undefined;
    if (mediaType === 'audio' || mediaType === 'video') {
      const analysis = await deps.analyzeAudio(deps.file, 140);
      waveform = analysis.waveform;
      beatMarkers = analysis.beatMarkers;
    }

    if (deps.getProjectId() !== targetProjectId) {
      throw new Error('Project changed before media relink completed.');
    }

    const assetBase: MediaAsset = {
      id: deps.missingMediaId,
      name: deps.file.name,
      type: mediaType,
      mimeType:
        deps.file.type ||
        (mediaType === 'video' ? 'video/mp4' : mediaType === 'audio' ? 'audio/mpeg' : 'image/png'),
      size: deps.file.size,
      duration: normalizeMediaDuration(localMeta.duration),
      width: localMeta.width,
      height: localMeta.height,
      fps: 30,
      objectUrl,
      thumbnailUrl: localMeta.thumbnailUrl,
      waveform,
      beatMarkers,
      createdAt: Date.now(),
    };
    const asset: MediaAsset = {
      ...assetBase,
      sourceFingerprint: computeMediaFingerprint(assetBase),
    };

    // 2. Complete the atomic IndexedDB transaction before touching UI/Zustand state.
    await deps.replaceLocalMediaTransactional(
      targetProjectId,
      asset,
      deps.file,
      () => deps.getProjectId() === targetProjectId
    );

    // If the user switched projects right after IndexedDB durably committed the replacement
    // for `targetProjectId`, do NOT touch the newly active project's Zustand state and do NOT
    // falsely report a database failure. Temporary URLs are cleaned up in `finally`, and
    // reopening `targetProjectId` will load the committed replacement cleanly from IndexedDB.
    if (deps.getProjectId() !== targetProjectId) {
      deps.showToast(
        'info',
        `Saved relinked "${deps.file.name}" to the previous project — reopen it to use the updated clip.`
      );
      return null;
    }

    // 3. Only after IndexedDB confirms persistence, update Zustand state once.
    const previousAsset = deps.commitRelink(deps.missingMediaId, asset, deps.file);

    // 4. Only after successful state update, transfer URL ownership and clean up replaced resources.
    tracker.transferOwnership();

    let alreadyRevokedProxyUrl: string | undefined;
    if (deps.cancelPendingProxy) {
      try {
        const revoked = deps.cancelPendingProxy(deps.missingMediaId);
        if (typeof revoked === 'string') {
          alreadyRevokedProxyUrl = revoked;
        }
      } catch {
        // Non-fatal
      }
    }

    safeRevokeAssetBlobUrls(previousAsset, deps.revokeObjectURL, [
      asset.objectUrl,
      asset.thumbnailUrl,
      alreadyRevokedProxyUrl,
    ]);

    if (mediaType === 'video' && deps.enqueueProxy) {
      try {
        deps.enqueueProxy(asset, deps.file);
      } catch {
        // Non-fatal background proxy error
      }
    }
    deps.showToast(
      'success',
      `Relinked "${deps.file.name}" — all timeline cuts and effects preserved.`
    );
    return asset;
  } catch (err) {
    deps.showToast('error', err instanceof Error ? err.message : 'Failed to relink media file.');
    return null;
  } finally {
    // 5. On any failure path (before transferOwnership), revoke all temporary URLs once.
    tracker.revokeUnowned();
    deps.setImporting(false);
  }
}

export interface SampleMediaMetadataResponse {
  serverMediaId: string;
  serverUrl: string;
  name: string;
  mimeType: string;
  size: number;
  duration: number;
  width: number;
  height: number;
  fps: number;
}

export interface GenerateSampleMediaWorkflowDeps {
  variant: 'cinematic' | 'neon_action' | 'studio_beat';
  setImporting: (importing: boolean) => void;
  getProjectId: () => string;
  requestSample: (
    variant: 'cinematic' | 'neon_action' | 'studio_beat'
  ) => Promise<SampleMediaMetadataResponse>;
  downloadSampleBlob: (serverUrl: string) => Promise<Blob>;
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
  generateThumbnail: (
    blob: Blob,
    kind: MediaKind,
    objectUrl: string
  ) => Promise<MediaThumbnailMetadata>;
  analyzeAudio: (blob: Blob, peakCount: number) => Promise<MediaAudioAnalysis>;
  saveLocalMedia: (projectId: string, asset: MediaAsset, blob: Blob) => Promise<void>;
  deleteLocalMedia?: (mediaId: string) => Promise<void>;
  commitAsset: (asset: MediaAsset, blob: Blob) => void;
  enqueueProxy?: (asset: MediaAsset, blob: Blob) => void;
  showToast: (type: 'info' | 'success' | 'error', message: string) => void;
}

export async function runGenerateSampleMediaWorkflow(
  deps: GenerateSampleMediaWorkflowDeps
): Promise<MediaAsset | null> {
  const targetProjectId = deps.getProjectId();
  deps.setImporting(true);
  const tracker = new BlobUrlOwnershipTracker(deps.revokeObjectURL);
  try {
    const meta = await deps.requestSample(deps.variant);
    const blob = await deps.downloadSampleBlob(meta.serverUrl);

    const objectUrl = deps.createObjectURL(blob);
    tracker.track(objectUrl);

    const localMeta = await deps.generateThumbnail(blob, 'video', objectUrl);
    tracker.track(localMeta.thumbnailUrl);

    const analysis = await deps.analyzeAudio(blob, 140);

    if (deps.getProjectId() !== targetProjectId) {
      throw new Error('Project changed before sample media import completed.');
    }

    const assetBase: MediaAsset = {
      id: meta.serverMediaId,
      name: meta.name,
      type: 'video',
      mimeType: meta.mimeType,
      size: meta.size,
      duration: normalizeMediaDuration(meta.duration || localMeta.duration),
      width: meta.width || localMeta.width,
      height: meta.height || localMeta.height,
      fps: meta.fps || 30,
      serverMediaId: meta.serverMediaId,
      serverUrl: meta.serverUrl,
      objectUrl,
      thumbnailUrl: localMeta.thumbnailUrl,
      waveform: analysis.waveform,
      beatMarkers: analysis.beatMarkers,
      createdAt: Date.now(),
    };
    const asset: MediaAsset = {
      ...assetBase,
      sourceFingerprint: computeMediaFingerprint(assetBase),
    };

    await deps.saveLocalMedia(targetProjectId, asset, blob);
    try {
      if (deps.getProjectId() !== targetProjectId) {
        throw new Error('Project changed before sample media import committed.');
      }
      deps.commitAsset(asset, blob);
    } catch (commitErr) {
      if (deps.deleteLocalMedia) {
        await deps.deleteLocalMedia(asset.id).catch(() => {});
      }
      throw commitErr;
    }

    tracker.transferOwnership();
    if (deps.enqueueProxy) {
      try {
        deps.enqueueProxy(asset, blob);
      } catch {
        // Non-fatal background proxy scheduling error
      }
    }
    deps.showToast('success', `Generated real MP4 sample "${asset.name}"`);
    return asset;
  } catch (err) {
    deps.showToast(
      'error',
      err instanceof Error ? err.message : 'Failed to generate sample clip.'
    );
    return null;
  } finally {
    tracker.revokeUnowned();
    deps.setImporting(false);
  }
}
