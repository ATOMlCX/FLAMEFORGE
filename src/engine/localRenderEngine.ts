import {
  getDimensionsForAspectRatio,
  type ExportSettings,
  type MediaAsset,
  type ProjectData,
} from '../types/project';
import type { DeviceTier, OrchestratedJob } from '../types/hybrid';
import { renderFrameToCanvas } from './compositor';
import { sharedResourceManager } from './resourceManager';
import { computeSpeedRampMultiplier } from './timebase';
import {
  computeExportEtaSeconds,
  getAudibleProjectClips,
  probeWebCodecsExportCapability,
  renderProjectWithWebCodecs,
  resolveExportDurationSec,
  WebCodecsAudioUnavailableError,
  type ExportBenchmarkComparison,
  type ExportBenchmarkMetrics,
} from './webCodecsExport';

export type LocalExportPipelinePreference = 'auto' | 'webcodecs' | 'mediarecorder';

export interface LocalRenderOptions {
  project: ProjectData;
  settings: ExportSettings;
  mediaAssets: MediaAsset[];
  mediaBlobs: Record<string, Blob>;
  deviceTier?: DeviceTier;
  localPipelineOverride?: LocalExportPipelinePreference;
  /** Explicit cap used ONLY by short synthetic benchmark runs — never for user exports. */
  maxBenchmarkDurationSec?: number;
  /** Optional notice forwarded from automatic pipeline fallback. */
  fallbackNotice?: string;
  signal: AbortSignal;
  onProgress: (patch: Partial<OrchestratedJob>) => void;
}

export interface LocalRenderOutput {
  blob: Blob;
  downloadUrl: string;
  fileName: string;
  mimeType: string;
  width: number;
  height: number;
  fps: number;
  duration: number;
  videoCodecLabel: string;
  audioCodecLabel?: string;
  pipeline: 'webcodecs-mp4' | 'mediarecorder';
  metrics: ExportBenchmarkMetrics;
  notice?: string;
}

function readLocalHeapUsedMB(): number | null {
  const perf = performance as unknown as { memory?: { usedJSHeapSize?: number } };
  if (perf.memory && typeof perf.memory.usedJSHeapSize === 'number') {
    return Number((perf.memory.usedJSHeapSize / (1024 * 1024)).toFixed(1));
  }
  return null;
}

function selectLocalMimeType(settings: ExportSettings): {
  mimeType: string;
  ext: 'mp4' | 'webm';
  codecLabel: string;
  notice?: string;
} {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('This browser does not support local MediaRecorder encoding. Switch to Cloud Mode to export.');
  }

  const wantsMp4 = settings.format === 'mp4' || settings.format === 'mov';
  const mp4Candidates = [
    { mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', label: 'H.264 / AAC (Browser MediaRecorder)' },
    { mime: 'video/mp4;codecs=avc1.42E01E', label: 'H.264 (Browser MediaRecorder)' },
    { mime: 'video/mp4', label: 'MP4 (Browser MediaRecorder)' },
  ];
  const webmCandidates = [
    { mime: 'video/webm;codecs=vp9,opus', label: 'VP9 / Opus (Browser MediaRecorder)' },
    { mime: 'video/webm;codecs=h264,opus', label: 'H.264 / Opus WebM (Browser MediaRecorder)' },
    { mime: 'video/webm;codecs=vp8,opus', label: 'VP8 / Opus (Browser MediaRecorder)' },
    { mime: 'video/webm', label: 'WebM (Browser MediaRecorder)' },
  ];

  const ordered = wantsMp4 ? [...mp4Candidates, ...webmCandidates] : [...webmCandidates, ...mp4Candidates];

  for (const cand of ordered) {
    try {
      if (MediaRecorder.isTypeSupported(cand.mime)) {
        const ext: 'mp4' | 'webm' = cand.mime.startsWith('video/mp4') ? 'mp4' : 'webm';
        let notice: string | undefined;
        if (settings.videoCodec === 'h265' || settings.format === 'mov') {
          notice = `Browser local encoder outputs ${ext.toUpperCase()} (${cand.label}). Use Cloud FFmpeg for native H.265/MOV.`;
        } else if (wantsMp4 && ext === 'webm') {
          notice = `Browser local encoder used WebM (${cand.label}) because local MP4 muxing is unsupported in this browser. Switch to Cloud FFmpeg for MP4.`;
        }
        return { mimeType: cand.mime, ext, codecLabel: cand.label, notice };
      }
    } catch {
      // try next candidate
    }
  }

  throw new Error('No supported local video encoding codec found in this browser. Switch to Cloud FFmpeg to export.');
}

async function seekVideoSafe(video: HTMLVideoElement, targetSec: number): Promise<void> {
  const maxDur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : targetSec + 1;
  const clamped = Math.max(0, Math.min(maxDur - 0.02, targetSec));
  if (Math.abs(video.currentTime - clamped) < 0.015 && video.readyState >= 2) {
    return;
  }
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      video.removeEventListener('seeked', finish);
      video.removeEventListener('error', finish);
      resolve();
    };
    video.addEventListener('seeked', finish, { once: true });
    video.addEventListener('error', finish, { once: true });
    try {
      video.currentTime = clamped;
    } catch {
      finish();
    }
    setTimeout(finish, 350);
  });
}

async function verifyLocalVideoBlob(blob: Blob): Promise<{
  width: number;
  height: number;
  duration: number;
}> {
  if (blob.size < 1024) {
    throw new Error('Local export verification failed: encoded video file is unexpectedly empty.');
  }

  // Verify genuine WebM (EBML) or MP4 (ftyp) container magic bytes before decoding metadata
  const headerBytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  const isWebm =
    headerBytes.length >= 4 &&
    headerBytes[0] === 0x1a &&
    headerBytes[1] === 0x45 &&
    headerBytes[2] === 0xdf &&
    headerBytes[3] === 0xa3;
  const isMp4 =
    headerBytes.length >= 8 &&
    headerBytes[4] === 0x66 && // f
    headerBytes[5] === 0x74 && // t
    headerBytes[6] === 0x79 && // y
    headerBytes[7] === 0x70;   // p
  if (!isWebm && !isMp4) {
    throw new Error('Local export verification failed: output container signature is invalid or corrupted.');
  }

  const url = URL.createObjectURL(blob);
  try {
    return await new Promise<{ width: number; height: number; duration: number }>((resolve, reject) => {
      const vid = document.createElement('video');
      vid.preload = 'metadata';
      vid.muted = true;
      let done = false;
      const cleanup = () => {
        vid.removeAttribute('src');
        vid.load();
      };
      vid.onloadedmetadata = () => {
        if (done) return;
        done = true;
        const w = vid.videoWidth;
        const h = vid.videoHeight;
        const d = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : 0;
        cleanup();
        if (w <= 0 || h <= 0) {
          reject(new Error('Local export verification failed: decoded video has zero dimensions.'));
          return;
        }
        resolve({ width: w, height: h, duration: d });
      };
      vid.onerror = () => {
        if (done) return;
        done = true;
        cleanup();
        reject(new Error('Local export verification failed: browser could not decode exported video stream.'));
      };
      setTimeout(() => {
        if (done) return;
        done = true;
        cleanup();
        // Container magic bytes already verified above; live WebM chunks may omit duration metadata
        resolve({ width: 0, height: 0, duration: 0 });
      }, 2500);
      vid.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Genuine on-device browser video renderer for LOCAL MODE:
 * 1) Prefers Offline WebCodecs H.264 + MIT mp4-muxer (faster than real-time, frame-accurate).
 * 2) Automatically falls back to MediaRecorder when WebCodecs H.264 is unsupported or WebM/VP9 is requested.
 */
export async function renderProjectLocally(options: LocalRenderOptions): Promise<LocalRenderOutput> {
  const pref = options.localPipelineOverride ?? 'auto';
  const baseHeightMap: Record<ExportSettings['resolution'], number> = {
    '480p': 480,
    '720p': 720,
    '1080p': 1080,
    '1440p': 1440,
    '4K': 2160,
  };
  const dims = getDimensionsForAspectRatio(
    options.settings.aspectRatio,
    baseHeightMap[options.settings.resolution] || 720,
    options.settings.customWidth,
    options.settings.customHeight
  );
  const outW = Math.max(128, Math.round(dims.width / 2) * 2);
  const outH = Math.max(128, Math.round(dims.height / 2) * 2);

  let fallbackNotice = options.fallbackNotice;

  if (pref !== 'mediarecorder') {
    const cap = await probeWebCodecsExportCapability(options.settings, outW, outH);
    if (cap.supported) {
      try {
        const wcOut = await renderProjectWithWebCodecs({
          project: options.project,
          settings: options.settings,
          mediaAssets: options.mediaAssets,
          mediaBlobs: options.mediaBlobs,
          deviceTier: options.deviceTier,
          maxBenchmarkDurationSec: options.maxBenchmarkDurationSec,
          signal: options.signal,
          onProgress: options.onProgress,
        });
        return {
          blob: wcOut.blob,
          downloadUrl: wcOut.downloadUrl,
          fileName: wcOut.fileName,
          mimeType: wcOut.mimeType,
          width: wcOut.width,
          height: wcOut.height,
          fps: wcOut.fps,
          duration: wcOut.duration,
          videoCodecLabel: wcOut.videoCodecLabel,
          audioCodecLabel: wcOut.audioCodecLabel,
          pipeline: 'webcodecs-mp4',
          metrics: wcOut.metrics,
          notice: wcOut.notice,
        };
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw err;
        }
        if (pref === 'webcodecs') {
          throw err;
        }
        const reason =
          err instanceof WebCodecsAudioUnavailableError
            ? 'Browser lacks WebCodecs AAC audio encoding — switched to MediaRecorder to preserve project audio.'
            : err instanceof Error
              ? err.message
              : 'WebCodecs encoder failed';
        fallbackNotice = `Automatic fallback to MediaRecorder: ${reason}`;
        options.onProgress({
          status: 'processing',
          progress: 5,
          exportPipeline: 'mediarecorder',
          stage:
            err instanceof WebCodecsAudioUnavailableError
              ? 'Switching to MediaRecorder to preserve audio'
              : 'WebCodecs unavailable — falling back to MediaRecorder',
          notice: fallbackNotice,
        });
      }
    } else if (pref === 'webcodecs') {
      throw new Error(cap.reason);
    }
  }

  return renderProjectLocallyMediaRecorder({ ...options, fallbackNotice });
}

/**
 * Legacy real-time MediaRecorder fallback renderer (also used for WebM/VP9 and browsers without WebCodecs H.264).
 */
export async function renderProjectLocallyMediaRecorder(
  options: LocalRenderOptions
): Promise<LocalRenderOutput> {
  const { project, settings, mediaAssets, mediaBlobs, signal, onProgress } = options;

  if (signal.aborted) {
    throw new DOMException('Render cancelled', 'AbortError');
  }

  const codecChoice = selectLocalMimeType(settings);

  const baseHeightMap: Record<ExportSettings['resolution'], number> = {
    '480p': 480,
    '720p': 720,
    '1080p': 1080,
    '1440p': 1440,
    '4K': 2160,
  };
  const dims = getDimensionsForAspectRatio(
    settings.aspectRatio,
    baseHeightMap[settings.resolution] || 720,
    settings.customWidth,
    settings.customHeight
  );
  const outW = dims.width;
  const outH = dims.height;
  const outFps = Math.max(15, Math.min(60, settings.fps || project.fps || 30));

  const fullDuration = resolveExportDurationSec(project);
  const totalDuration =
    typeof options.maxBenchmarkDurationSec === 'number' && options.maxBenchmarkDurationSec > 0
      ? Math.min(fullDuration, options.maxBenchmarkDurationSec)
      : fullDuration;

  // Release idle preview caches before local encoding to keep RAM headroom bounded
  sharedResourceManager.releaseAllCaches();

  const mergedInitialNotice = [options.fallbackNotice, codecChoice.notice].filter(Boolean).join(' ') || undefined;

  onProgress({
    status: 'processing',
    progress: 4,
    stage: 'Loading local media buffers on device',
    notice: mergedInitialNotice,
  });

  // Prepare isolated video/image elements in parallel so multi-clip local exports start faster
  const mediaElements = new Map<string, HTMLVideoElement | HTMLImageElement>();
  const createdUrls: string[] = [];
  const neededMediaIds = Array.from(
    new Set(project.clips.map((c) => c.mediaId).filter((id): id is string => Boolean(id)))
  );

  // Pre-flight missing-media verification so exports fail cleanly with actionable guidance
  const missingClipNames: string[] = [];
  for (const mediaId of neededMediaIds) {
    const asset = mediaAssets.find((m) => m.id === mediaId);
    const hasSrc = Boolean(mediaBlobs[mediaId] || asset?.objectUrl || asset?.serverUrl);
    if (!asset || !hasSrc) {
      const clip = project.clips.find((c) => c.mediaId === mediaId);
      missingClipNames.push(asset?.name || clip?.name || mediaId);
    }
  }
  if (missingClipNames.length > 0) {
    throw new Error(
      `Cannot export: missing source media for ${missingClipNames.slice(0, 3).join(', ')}. Relink missing files in the Media bin first.`
    );
  }

  await Promise.all(
    neededMediaIds.map(async (mediaId) => {
      if (signal.aborted) return;
      const asset = mediaAssets.find((m) => m.id === mediaId);
      if (!asset) return;
      const blob = mediaBlobs[mediaId];
      const src = blob ? URL.createObjectURL(blob) : asset.objectUrl || asset.serverUrl;
      if (blob && src) createdUrls.push(src);
      if (!src) return;

      if (asset.type === 'video') {
        const vid = document.createElement('video');
        vid.preload = 'auto';
        vid.muted = true;
        vid.playsInline = true;
        vid.crossOrigin = 'anonymous';
        await new Promise<void>((resolve) => {
          const done = () => resolve();
          vid.onloadeddata = done;
          vid.onerror = done;
          setTimeout(done, 4000);
          vid.src = src;
        });
        mediaElements.set(mediaId, vid);
      } else if (asset.type === 'image') {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        await new Promise<void>((resolve) => {
          img.onload = () => resolve();
          img.onerror = () => resolve();
          setTimeout(() => resolve(), 3000);
          img.src = src;
        });
        mediaElements.set(mediaId, img);
      }
    })
  );

  if (signal.aborted) throw new DOMException('Render cancelled', 'AbortError');

  // Build offscreen compositing canvas with opaque backing store.
  // Attach invisibly to the DOM during capture so Chromium's compositor flushes
  // CSS-filtered frames into CanvasCaptureMediaStreamTrack reliably.
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText =
    'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1;';
  if (typeof document !== 'undefined' && document.body) {
    document.body.appendChild(canvas);
  }
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    canvas.remove();
    throw new Error('Could not initialize local 2D compositing context.');
  }

  // Decode audio buffers up front so audio playback starts in exact lockstep with recorder.start()
  let audioCtx: AudioContext | null = null;
  let audioDest: MediaStreamAudioDestinationNode | null = null;
  const scheduledAudioSources: AudioBufferSourceNode[] = [];
  const pendingAudioClips: Array<{
    clip: ProjectData['clips'][number];
    decoded: AudioBuffer;
  }> = [];

  const audibleClips = getAudibleProjectClips(project, mediaBlobs);
  const hasExplicitAudioClips = audibleClips.some((c) => c.kind === 'audio');
  if (audibleClips.length > 0) {
    try {
      const AudioCtxCtor =
        window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtxCtor) {
        if (hasExplicitAudioClips) {
          throw new Error(
            'Local audio export failed: this browser does not provide Web Audio API to mix audio tracks.'
          );
        }
      } else {
        audioCtx = new AudioCtxCtor();
        audioDest = audioCtx.createMediaStreamDestination();

        const decodedCache = new Map<string, AudioBuffer>();
        for (const clip of audibleClips) {
          if (!clip.mediaId) continue;
          let decoded = decodedCache.get(clip.mediaId);
          if (!decoded) {
            const blob = mediaBlobs[clip.mediaId];
            if (blob) {
              try {
                const ab = await blob.arrayBuffer();
                decoded = await audioCtx.decodeAudioData(ab.slice(0));
                decodedCache.set(clip.mediaId, decoded);
              } catch (decodeErr) {
                if (clip.kind === 'audio') {
                  throw new Error(
                    `Local audio export failed: could not decode audio clip "${clip.name}" (${decodeErr instanceof Error ? decodeErr.message : 'unsupported codec'}).`
                  );
                }
                // Video clip may genuinely have no audio stream; skip gracefully
              }
            }
          }
          if (decoded) {
            pendingAudioClips.push({ clip, decoded });
          }
        }
        decodedCache.clear();
      }
    } catch (audioErr) {
      if (audioCtx && audioCtx.state !== 'closed') {
        void audioCtx.close().catch(() => {});
      }
      canvas.remove();
      throw audioErr instanceof Error
        ? audioErr
        : new Error('Local audio export failed while preparing audio tracks.');
    }
  }

  const startScheduledAudio = () => {
    if (!audioCtx || !audioDest || pendingAudioClips.length === 0) return;
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume().catch(() => {});
    }
    const baseNow = audioCtx.currentTime;
    for (const { clip, decoded } of pendingAudioClips) {
      const srcNode = audioCtx.createBufferSource();
      srcNode.buffer = decoded;
      srcNode.playbackRate.value = Math.max(0.25, Math.min(4.0, clip.speed.rate || 1));

      const gainNode = audioCtx.createGain();
      const baseVol = Math.max(0, Math.min(2, clip.audio.volume));
      const startAt = baseNow + clip.startTime;
      const endAt = startAt + clip.duration;

      if (clip.audio.fadeIn > 0.05) {
        gainNode.gain.setValueAtTime(0.001, startAt);
        gainNode.gain.linearRampToValueAtTime(baseVol, startAt + Math.min(clip.duration / 2, clip.audio.fadeIn));
      } else {
        gainNode.gain.setValueAtTime(baseVol, startAt);
      }
      if (clip.audio.fadeOut > 0.05) {
        const fadeOutDur = Math.min(clip.duration / 2, clip.audio.fadeOut);
        gainNode.gain.setValueAtTime(baseVol, Math.max(startAt, endAt - fadeOutDur));
        gainNode.gain.linearRampToValueAtTime(0.001, endAt);
      }

      let tailNode: AudioNode = srcNode;
      if (Math.abs(clip.audio.eqLow) > 0.5) {
        const low = audioCtx.createBiquadFilter();
        low.type = 'lowshelf';
        low.frequency.value = 180;
        low.gain.value = clip.audio.eqLow;
        tailNode.connect(low);
        tailNode = low;
      }
      if (Math.abs(clip.audio.eqHigh) > 0.5) {
        const high = audioCtx.createBiquadFilter();
        high.type = 'highshelf';
        high.frequency.value = 5000;
        high.gain.value = clip.audio.eqHigh;
        tailNode.connect(high);
        tailNode = high;
      }
      tailNode.connect(gainNode);
      gainNode.connect(audioDest);

      const offset = Math.max(0, Math.min(decoded.duration - 0.05, clip.sourceIn));
      const playDur = Math.max(0.05, Math.min(decoded.duration - offset, clip.sourceOut - clip.sourceIn));
      srcNode.start(startAt, offset, playDur);
      scheduledAudioSources.push(srcNode);
    }
  };

  const canvasStream = canvas.captureStream(outFps);
  const combinedTracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
  if (audioDest && pendingAudioClips.length > 0) {
    combinedTracks.push(...audioDest.stream.getAudioTracks());
  }
  const combinedStream = new MediaStream(combinedTracks);

  // Yield until the browser completes a real compositor frame commit (with hidden-tab fallback)
  // so CanvasCaptureMediaStreamTrack always captures rendered frames even under heavy filter load.
  const yieldToCompositor = (targetWaitMs: number): Promise<void> =>
    new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      if (typeof requestAnimationFrame === 'function' && document.visibilityState !== 'hidden') {
        const safetyTimer = setTimeout(done, Math.max(250, targetWaitMs + 150));
        requestAnimationFrame(() => {
          const remaining = Math.min(targetWaitMs, 40);
          if (remaining <= 6) {
            clearTimeout(safetyTimer);
            done();
          } else {
            setTimeout(() => {
              clearTimeout(safetyTimer);
              done();
            }, remaining);
          }
        });
      } else {
        setTimeout(done, Math.max(16, Math.min(60, targetWaitMs)));
      }
    });

  const chunks: Blob[] = [];
  const targetBps = Math.max(1_000_000, Math.round((settings.bitrateMbps || 8) * 1_000_000));
  const recorder = new MediaRecorder(combinedStream, {
    mimeType: codecChoice.mimeType,
    videoBitsPerSecond: targetBps,
    audioBitsPerSecond: (settings.audioBitrateKbps || 192) * 1000,
  });

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const recorderStopped = new Promise<void>((resolve, reject) => {
    recorder.onstop = () => resolve();
    recorder.onerror = () => reject(new Error('Local MediaRecorder encountered an encoding error.'));
  });

  const cleanupResources = () => {
    for (const s of scheduledAudioSources) {
      try {
        s.stop();
      } catch {
        // already stopped
      }
    }
    for (const track of combinedStream.getTracks()) {
      track.stop();
    }
    for (const el of mediaElements.values()) {
      if (el instanceof HTMLVideoElement) {
        el.pause();
        el.removeAttribute('src');
      }
    }
    for (const u of createdUrls) {
      URL.revokeObjectURL(u);
    }
    if (audioCtx && audioCtx.state !== 'closed') {
      void audioCtx.close().catch(() => {});
    }
    canvas.remove();
  };

  const onAbort = () => {
    if (recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }
  };
  signal.addEventListener('abort', onAbort, { once: true });

  try {
    const trackMap = new Map(project.tracks.map((t) => [t.id, t]));
    const mediaAssetsMap = new Map(mediaAssets.map((a) => [a.id, a]));
    const totalFrames = Math.max(1, Math.ceil(totalDuration * outFps));
    const frameIntervalMs = 1000 / outFps;

    // Pre-seek video elements to t=0 before starting MediaRecorder
    await seekLocalVideoElementsAtTime(project, trackMap, mediaElements, 0);

    // Start MediaRecorder, then immediately paint & commit frame 0 BEFORE starting audio
    // so Chromium's MP4 muxer always initializes the video track prior to receiving audio packets.
    recorder.start(250);
    renderFrameToCanvas(canvas, project, 0, {
      mediaElements,
      mediaAssets: mediaAssetsMap,
      selectedClipId: null,
      compareBeforeAfter: false,
      compareSplitX: 0.5,
      showTransformHandles: false,
    });
    await yieldToCompositor(32);

    // Start Web Audio and the wall-clock timeline render loop in lockstep
    startScheduledAudio();
    const startWallMs = performance.now();
    let lastProgressReportMs = startWallMs;
    let nextFrameDeadlineMs = startWallMs;
    let renderedLoopFrames = 0;
    let peakHeapMB = readLocalHeapUsedMB();

    while (true) {
      if (signal.aborted) {
        throw new DOMException('Render cancelled by user', 'AbortError');
      }
      const nowMs = performance.now();
      const elapsedSec = (nowMs - startWallMs) / 1000;
      const tSec = Math.min(totalDuration, elapsedSec);

      const frameRenderStart = performance.now();
      syncLocalVideoPlaybackAtTime(project, trackMap, mediaElements, tSec);
      renderFrameToCanvas(canvas, project, tSec, {
        mediaElements,
        mediaAssets: mediaAssetsMap,
        selectedClipId: null,
        compareBeforeAfter: false,
        compareSplitX: 0.5,
        showTransformHandles: false,
      });
      renderedLoopFrames += 1;
      const frameRenderMs = performance.now() - frameRenderStart;

      const currentFrame = Math.min(totalFrames, Math.max(1, Math.round(tSec * outFps) + 1));
      if (nowMs - lastProgressReportMs >= 200 || elapsedSec >= totalDuration) {
        lastProgressReportMs = nowMs;
        const elapsedMs = Math.max(1, nowMs - startWallMs);
        const measuredFps = Number(((renderedLoopFrames * 1000) / elapsedMs).toFixed(1));
        const etaSeconds = computeExportEtaSeconds(currentFrame, totalFrames, elapsedMs);
        const heap = readLocalHeapUsedMB();
        if (heap !== null && (peakHeapMB === null || heap > peakHeapMB)) {
          peakHeapMB = heap;
        }
        const pct = Math.min(92, Math.max(8, Math.round(8 + (tSec / totalDuration) * 84)));
        onProgress({
          status: 'processing',
          progress: pct,
          exportPipeline: 'mediarecorder',
          measuredFps,
          etaSeconds: etaSeconds ?? undefined,
          stage: `MediaRecorder: frame ${currentFrame}/${totalFrames} (${measuredFps} fps${etaSeconds !== null ? ` · ETA ${etaSeconds}s` : ''})`,
        });
      }

      if (elapsedSec >= totalDuration) {
        break;
      }

      nextFrameDeadlineMs += frameIntervalMs;
      const remainingToEndMs = (totalDuration - elapsedSec) * 1000;
      // When software filter/effect compositing saturates the frame budget, grant proportional
      // breathing room so MediaRecorder's video encoder thread is never starved.
      const minEncoderHeadroomMs =
        frameRenderMs > frameIntervalMs * 0.75
          ? Math.min(48, Math.max(16, Math.round(frameRenderMs * 0.35)))
          : 4;
      const waitMs = Math.max(
        minEncoderHeadroomMs,
        Math.min(remainingToEndMs, nextFrameDeadlineMs - performance.now())
      );
      if (nextFrameDeadlineMs < performance.now() - frameIntervalMs * 2) {
        nextFrameDeadlineMs = performance.now();
      }
      await yieldToCompositor(waitMs);
    }

    // Pause video decoders and give the H.264 encoder a clean beat to flush its final frames
    for (const el of mediaElements.values()) {
      if (el instanceof HTMLVideoElement && !el.paused) {
        el.pause();
      }
    }
    await yieldToCompositor(40);
    await new Promise<void>((resolve) => setTimeout(resolve, 300));

    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    await recorderStopped;

    if (signal.aborted) {
      throw new DOMException('Render cancelled by user', 'AbortError');
    }

    onProgress({
      status: 'verifying',
      progress: 96,
      exportPipeline: 'mediarecorder',
      stage: 'Verifying locally encoded video file',
    });

    const outputBlob = new Blob(chunks, { type: codecChoice.mimeType });
    const verified = await verifyLocalVideoBlob(outputBlob);
    const totalTimeMs = Math.max(1, Math.round(performance.now() - startWallMs));
    const avgRenderFps = Number(((renderedLoopFrames * 1000) / totalTimeMs).toFixed(1));
    const encodeSpeedMultiplier = Number((totalDuration / (totalTimeMs / 1000)).toFixed(2));
    const finalHeap = readLocalHeapUsedMB();
    if (finalHeap !== null && (peakHeapMB === null || finalHeap > peakHeapMB)) {
      peakHeapMB = finalHeap;
    }

    const safeSlug = (project.name || 'frameforge_local').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
    const fileName = `${safeSlug}_${settings.resolution}_${outFps}fps_local.${codecChoice.ext}`;
    const downloadUrl = URL.createObjectURL(outputBlob);

    const metrics: ExportBenchmarkMetrics = {
      pipeline: 'mediarecorder',
      label: 'MediaRecorder (Real-Time Fallback)',
      supported: true,
      totalTimeMs,
      renderedFrames: renderedLoopFrames,
      avgRenderFps,
      encodeSpeedMultiplier,
      outputBytes: outputBlob.size,
      peakHeapMB,
      width: verified.width || outW,
      height: verified.height || outH,
      targetFps: outFps,
      durationSec: Number((verified.duration || totalDuration).toFixed(2)),
      codecLabel: codecChoice.codecLabel,
    };

    return {
      blob: outputBlob,
      downloadUrl,
      fileName,
      mimeType: codecChoice.mimeType,
      width: verified.width || outW,
      height: verified.height || outH,
      fps: outFps,
      duration: Number((verified.duration || totalDuration).toFixed(2)),
      videoCodecLabel: codecChoice.codecLabel,
      pipeline: 'mediarecorder',
      metrics,
      notice: mergedInitialNotice,
    };
  } finally {
    signal.removeEventListener('abort', onAbort);
    cleanupResources();
  }
}

/**
 * Genuine side-by-side local export benchmark comparing WebCodecs offline MP4
 * against the existing MediaRecorder path on the exact same project & settings.
 * Returns only real measured hardware timings — never synthetic estimates.
 */
export async function runExportBenchmark(params: {
  project: ProjectData;
  settings: ExportSettings;
  mediaAssets: MediaAsset[];
  mediaBlobs: Record<string, Blob>;
  deviceTier: DeviceTier;
  deviceSummary: string;
  signal: AbortSignal;
  onStatus?: (message: string) => void;
}): Promise<ExportBenchmarkComparison> {
  const { project, settings, mediaAssets, mediaBlobs, deviceTier, deviceSummary, signal, onStatus } = params;
  const fullDurationSec = resolveExportDurationSec(project);
  // Benchmarks cap strictly at 4s so side-by-side testing stays responsive on long projects
  const durationSec = Number(Math.min(4, fullDurationSec).toFixed(2));

  let webCodecsMetrics: ExportBenchmarkMetrics;
  onStatus?.('Running WebCodecs offline MP4 benchmark...');
  try {
    const wcRes = await renderProjectWithWebCodecs({
      project,
      settings,
      mediaAssets,
      mediaBlobs,
      deviceTier,
      maxBenchmarkDurationSec: durationSec,
      signal,
      onProgress: (p) => {
        if (p.stage) onStatus?.(`WebCodecs: ${p.stage}`);
      },
    });
    URL.revokeObjectURL(wcRes.downloadUrl);
    webCodecsMetrics = wcRes.metrics;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    webCodecsMetrics = {
      pipeline: 'webcodecs-mp4',
      label: 'WebCodecs + mp4-muxer (Offline)',
      supported: false,
      totalTimeMs: 0,
      renderedFrames: 0,
      avgRenderFps: 0,
      encodeSpeedMultiplier: 0,
      outputBytes: 0,
      peakHeapMB: readLocalHeapUsedMB(),
      width: 0,
      height: 0,
      targetFps: settings.fps,
      durationSec,
      codecLabel: 'Unavailable',
      error: err instanceof Error ? err.message : String(err),
    };
  }

  let mediaRecorderMetrics: ExportBenchmarkMetrics;
  onStatus?.('Running MediaRecorder baseline benchmark...');
  try {
    const mrRes = await renderProjectLocallyMediaRecorder({
      project,
      settings,
      mediaAssets,
      mediaBlobs,
      deviceTier,
      maxBenchmarkDurationSec: durationSec,
      signal,
      onProgress: (p) => {
        if (p.stage) onStatus?.(`MediaRecorder: ${p.stage}`);
      },
    });
    URL.revokeObjectURL(mrRes.downloadUrl);
    mediaRecorderMetrics = mrRes.metrics;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    mediaRecorderMetrics = {
      pipeline: 'mediarecorder',
      label: 'MediaRecorder (Real-Time Fallback)',
      supported: false,
      totalTimeMs: 0,
      renderedFrames: 0,
      avgRenderFps: 0,
      encodeSpeedMultiplier: 0,
      outputBytes: 0,
      peakHeapMB: readLocalHeapUsedMB(),
      width: 0,
      height: 0,
      targetFps: settings.fps,
      durationSec,
      codecLabel: 'Unavailable',
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const speedupRatio =
    webCodecsMetrics.supported &&
    mediaRecorderMetrics.supported &&
    webCodecsMetrics.totalTimeMs > 0
      ? Number((mediaRecorderMetrics.totalTimeMs / webCodecsMetrics.totalTimeMs).toFixed(2))
      : null;

  return {
    ranAt: Date.now(),
    deviceSummary,
    deviceTier,
    resolution: settings.resolution,
    fps: settings.fps,
    durationSec,
    webCodecs: webCodecsMetrics,
    mediaRecorder: mediaRecorderMetrics,
    speedupRatio,
  };
}

async function seekLocalVideoElementsAtTime(
  project: ProjectData,
  trackMap: Map<string, ProjectData['tracks'][number]>,
  mediaElements: Map<string, HTMLVideoElement | HTMLImageElement>,
  playheadTime: number
): Promise<void> {
  const seeks: Promise<void>[] = [];
  for (const clip of project.clips) {
    if (clip.kind !== 'video' || !clip.mediaId) continue;
    const track = trackMap.get(clip.trackId);
    if (!track || !track.visible) continue;
    if (playheadTime < clip.startTime || playheadTime >= clip.startTime + clip.duration) continue;

    const el = mediaElements.get(clip.mediaId);
    if (!(el instanceof HTMLVideoElement)) continue;

    const localTime = playheadTime - clip.startTime;
    const normProg = localTime / Math.max(0.05, clip.duration);
    const rampMul = computeSpeedRampMultiplier(clip.speed.rampPreset, normProg);
    const effectiveRate = Math.max(0.25, Math.min(4.0, (clip.speed.rate || 1) * rampMul));

    const mediaTime =
      clip.speed.freezeFrameAt !== null
        ? clip.sourceIn + clip.speed.freezeFrameAt * (clip.speed.rate || 1)
        : clip.speed.reverse
          ? Math.max(clip.sourceIn, clip.sourceOut - localTime * effectiveRate)
          : clip.sourceIn + localTime * effectiveRate;

    seeks.push(seekVideoSafe(el, mediaTime));
  }
  if (seeks.length > 0) {
    await Promise.all(seeks);
  }
}

/**
 * Keeps active video elements streaming smoothly via hardware decode during real-time
 * local capture, avoiding redundant per-frame H.264 GOP re-seeks while maintaining sync.
 */
function syncLocalVideoPlaybackAtTime(
  project: ProjectData,
  trackMap: Map<string, ProjectData['tracks'][number]>,
  mediaElements: Map<string, HTMLVideoElement | HTMLImageElement>,
  playheadTime: number
): void {
  const activeVideoIds = new Set<string>();

  for (const clip of project.clips) {
    if (clip.kind !== 'video' || !clip.mediaId) continue;
    const track = trackMap.get(clip.trackId);
    if (!track || !track.visible) continue;
    if (playheadTime < clip.startTime || playheadTime >= clip.startTime + clip.duration) continue;

    const el = mediaElements.get(clip.mediaId);
    if (!(el instanceof HTMLVideoElement)) continue;

    activeVideoIds.add(clip.mediaId);

    const localTime = playheadTime - clip.startTime;
    const normProg = localTime / Math.max(0.05, clip.duration);
    const rampMul = computeSpeedRampMultiplier(clip.speed.rampPreset, normProg);
    const effectiveRate = Math.max(0.25, Math.min(4.0, (clip.speed.rate || 1) * rampMul));

    const maxDur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : clip.sourceOut;
    const targetTime = Math.max(
      0,
      Math.min(
        maxDur - 0.02,
        clip.speed.freezeFrameAt !== null
          ? clip.sourceIn + clip.speed.freezeFrameAt * (clip.speed.rate || 1)
          : clip.speed.reverse
            ? Math.max(clip.sourceIn, clip.sourceOut - localTime * effectiveRate)
            : clip.sourceIn + localTime * effectiveRate
      )
    );

    if (clip.speed.freezeFrameAt !== null || clip.speed.reverse) {
      if (!el.paused) el.pause();
      if (!el.seeking && Math.abs(el.currentTime - targetTime) > 0.04) {
        try {
          el.currentTime = targetTime;
        } catch {
          // ignore
        }
      }
      continue;
    }

    if (Math.abs(el.playbackRate - effectiveRate) > 0.01) {
      el.playbackRate = effectiveRate;
    }
    if (!el.seeking && Math.abs(el.currentTime - targetTime) > 0.16) {
      try {
        el.currentTime = targetTime;
      } catch {
        // ignore
      }
    }
    if (el.paused && el.readyState >= 2) {
      void el.play().catch(() => {});
    }
  }

  for (const [id, el] of mediaElements.entries()) {
    if (el instanceof HTMLVideoElement && !activeVideoIds.has(id) && !el.paused) {
      el.pause();
    }
  }
}
