import {
  getDimensionsForAspectRatio,
  type ExportSettings,
  type MediaAsset,
  type ProjectData,
} from '../types/project';
import type { DeviceTier, OrchestratedJob } from '../types/hybrid';
import { renderFrameToCanvas, type CompositorMediaSource } from './compositor';
import { computeProjectDuration, computeSpeedRampMultiplier } from './timebase';

export interface WebCodecsExportCapability {
  supported: boolean;
  videoCodecString: string | null;
  hardwareAcceleration: 'prefer-hardware' | 'prefer-software' | 'no-preference';
  audioSupported: boolean;
  reason: string;
}

export interface ExportBenchmarkMetrics {
  pipeline: 'webcodecs-mp4' | 'mediarecorder';
  label: string;
  supported: boolean;
  totalTimeMs: number;
  renderedFrames: number;
  avgRenderFps: number;
  encodeSpeedMultiplier: number; // >1.0 means faster than real-time
  outputBytes: number;
  peakHeapMB: number | null;
  width: number;
  height: number;
  targetFps: number;
  durationSec: number;
  codecLabel: string;
  error?: string;
}

export interface ExportBenchmarkComparison {
  ranAt: number;
  deviceSummary: string;
  deviceTier: DeviceTier;
  resolution: string;
  fps: number;
  durationSec: number;
  webCodecs: ExportBenchmarkMetrics;
  mediaRecorder: ExportBenchmarkMetrics;
  speedupRatio: number | null;
}

export interface WebCodecsRenderOptions {
  project: ProjectData;
  settings: ExportSettings;
  mediaAssets: MediaAsset[];
  mediaBlobs: Record<string, Blob>;
  deviceTier?: DeviceTier;
  signal: AbortSignal;
  onProgress: (patch: Partial<OrchestratedJob>) => void;
}

export interface WebCodecsRenderOutput {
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
  notice?: string;
  metrics: ExportBenchmarkMetrics;
}

/**
 * Pure ETA calculator based strictly on measured completed frames and elapsed time.
 */
export function computeExportEtaSeconds(
  completedFrames: number,
  totalFrames: number,
  elapsedMs: number
): number | null {
  if (completedFrames <= 0 || totalFrames <= 0 || elapsedMs <= 0) return null;
  const remainingFrames = Math.max(0, totalFrames - completedFrames);
  if (remainingFrames === 0) return 0;
  const msPerFrame = elapsedMs / completedFrames;
  return Number(((remainingFrames * msPerFrame) / 1000).toFixed(1));
}

/**
 * Pure static-frame span detector: returns true when two consecutive frame timestamps
 * render identical pixels (e.g., still images/static text with no video clips, keyframes,
 * transitions, or time-animated effects active), allowing safe canvas reuse without redrawing.
 */
export function isStaticFrameSpan(project: ProjectData, timeA: number, timeB: number): boolean {
  if (timeA < 0 || timeB < 0) return false;

  const animatedEffects = new Set([
    'film_grain',
    'camera_shake',
    'smooth_zoom',
    'glitch',
    'vhs',
    'retro',
    'flash',
    'exposure_pulse',
    'light_leaks',
    'light_rays',
  ]);

  for (const clip of project.clips) {
    const activeA = timeA >= clip.startTime && timeA < clip.startTime + clip.duration;
    const activeB = timeB >= clip.startTime && timeB < clip.startTime + clip.duration;
    if (activeA !== activeB) return false;
    if (!activeA) continue;

    if (clip.kind === 'video') {
      if (clip.speed.freezeFrameAt === null) return false;
    }
    if (clip.keyframes.length > 0) return false;
    if (clip.transitionIn && timeB - clip.startTime <= clip.transitionIn.duration + 0.05) return false;
    if (clip.transitionOut && clip.startTime + clip.duration - timeA <= clip.transitionOut.duration + 0.05) return false;
    if (clip.kind === 'text' && clip.text && clip.text.animation !== 'none') return false;
    if (clip.kind === 'sticker' && clip.sticker?.animated) return false;
    if (clip.effects.some((fx) => fx.enabled && animatedEffects.has(fx.type))) return false;
  }

  for (const cap of project.captions) {
    const activeA = timeA >= cap.startTime && timeA <= cap.endTime;
    const activeB = timeB >= cap.startTime && timeB <= cap.endTime;
    if (activeA !== activeB) return false;
    if (activeA && project.captionStyle.animation !== 'none') return false;
  }

  return true;
}

/**
 * Fast, non-blocking feature detection for WebCodecs MP4 (H.264 + optional AAC).
 * Never runs an expensive encode benchmark just to select the export path.
 */
export async function probeWebCodecsExportCapability(
  settings: ExportSettings,
  width: number,
  height: number
): Promise<WebCodecsExportCapability> {
  if (settings.format === 'webm' || settings.videoCodec === 'vp9') {
    return {
      supported: false,
      videoCodecString: null,
      hardwareAcceleration: 'no-preference',
      audioSupported: false,
      reason: 'WebM/VP9 requested — routing to MediaRecorder WebM encoder.',
    };
  }

  const VideoEncoderCtor = (globalThis as unknown as { VideoEncoder?: typeof VideoEncoder }).VideoEncoder;
  const VideoFrameCtor = (globalThis as unknown as { VideoFrame?: typeof VideoFrame }).VideoFrame;
  if (typeof VideoEncoderCtor !== 'function' || typeof VideoFrameCtor !== 'function') {
    return {
      supported: false,
      videoCodecString: null,
      hardwareAcceleration: 'no-preference',
      audioSupported: false,
      reason: 'WebCodecs VideoEncoder is unavailable in this browser — using MediaRecorder fallback.',
    };
  }

  // Pick AVC profile level matching pixel area so isConfigSupported succeeds across 480p -> 4K
  const pixels = width * height;
  const h264Candidates =
    pixels > 1920 * 1080
      ? ['avc1.640033', 'avc1.4d0033', 'avc1.420033']
      : pixels > 1280 * 720
        ? ['avc1.640028', 'avc1.4d0028', 'avc1.420028']
        : ['avc1.42001f', 'avc1.4d001f', 'avc1.64001f'];

  const bitrate = Math.max(1_000_000, Math.round((settings.bitrateMbps || 8) * 1_000_000));
  const fps = Math.max(15, Math.min(60, settings.fps || 30));

  let selectedCodec: string | null = null;
  let selectedHw: 'prefer-hardware' | 'prefer-software' | 'no-preference' = 'no-preference';

  for (const hwPref of ['prefer-hardware', 'prefer-software'] as const) {
    for (const codec of h264Candidates) {
      try {
        const res = await VideoEncoderCtor.isConfigSupported({
          codec,
          width,
          height,
          bitrate,
          framerate: fps,
          hardwareAcceleration: hwPref,
        });
        if (res.supported) {
          selectedCodec = codec;
          selectedHw = hwPref;
          break;
        }
      } catch {
        // try next codec profile
      }
    }
    if (selectedCodec) break;
  }

  if (!selectedCodec) {
    return {
      supported: false,
      videoCodecString: null,
      hardwareAcceleration: 'no-preference',
      audioSupported: false,
      reason: 'Browser WebCodecs lacks an H.264 encoder for this resolution — using MediaRecorder fallback.',
    };
  }

  let audioSupported = false;
  const AudioEncoderCtor = (globalThis as unknown as { AudioEncoder?: typeof AudioEncoder }).AudioEncoder;
  const AudioDataCtor = (globalThis as unknown as { AudioData?: typeof AudioData }).AudioData;
  if (typeof AudioEncoderCtor === 'function' && typeof AudioDataCtor === 'function') {
    try {
      const audioCheck = await AudioEncoderCtor.isConfigSupported({
        codec: 'mp4a.40.2',
        sampleRate: 48000,
        numberOfChannels: 2,
        bitrate: (settings.audioBitrateKbps || 192) * 1000,
      });
      audioSupported = Boolean(audioCheck.supported);
    } catch {
      audioSupported = false;
    }
  }

  return {
    supported: true,
    videoCodecString: selectedCodec,
    hardwareAcceleration: selectedHw,
    audioSupported,
    reason:
      selectedHw === 'prefer-hardware'
        ? `WebCodecs hardware-preferred H.264 (${selectedCodec}) + MP4 muxer ready.`
        : `WebCodecs software H.264 (${selectedCodec}) + MP4 muxer ready.`,
  };
}

function readHeapUsedMB(): number | null {
  const perf = performance as unknown as { memory?: { usedJSHeapSize?: number } };
  if (perf.memory && typeof perf.memory.usedJSHeapSize === 'number') {
    return Number((perf.memory.usedJSHeapSize / (1024 * 1024)).toFixed(1));
  }
  return null;
}

async function seekVideoExact(video: HTMLVideoElement, targetSec: number): Promise<void> {
  const maxDur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : targetSec + 1;
  const clamped = Math.max(0, Math.min(maxDur - 0.02, targetSec));
  if (Math.abs(video.currentTime - clamped) < 0.012 && video.readyState >= 2) {
    return;
  }
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      video.removeEventListener('seeked', done);
      video.removeEventListener('error', done);
      resolve();
    };
    video.addEventListener('seeked', done, { once: true });
    video.addEventListener('error', done, { once: true });
    try {
      video.currentTime = clamped;
    } catch {
      done();
    }
    setTimeout(done, 400);
  });
}

/**
 * Offline Audio Mixdown via OfflineAudioContext: mixes all active audio/video clips
 * faster than real time with volume, fades, speed rate, and 3-band EQ, preserving A/V sync.
 */
async function renderOfflineAudioMix(
  project: ProjectData,
  mediaBlobs: Record<string, Blob>,
  totalDurationSec: number,
  sampleRate = 48000
): Promise<AudioBuffer | null> {
  const OfflineCtx =
    typeof window !== 'undefined'
      ? window.OfflineAudioContext ||
        (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext
      : undefined;
  if (!OfflineCtx) return null;

  const trackMap = new Map(project.tracks.map((t) => [t.id, t]));
  const anySolo = project.tracks.some((t) => t.solo);
  const audibleClips = project.clips.filter((clip) => {
    if ((clip.kind !== 'audio' && clip.kind !== 'video') || !clip.mediaId) return false;
    const track = trackMap.get(clip.trackId);
    if (!track || track.muted || (anySolo && !track.solo)) return false;
    if (clip.audio.muted || clip.audio.volume <= 0.001) return false;
    return Boolean(mediaBlobs[clip.mediaId]);
  });

  if (audibleClips.length === 0) return null;

  const totalSamples = Math.max(sampleRate, Math.ceil(totalDurationSec * sampleRate));
  const offline = new OfflineCtx(2, totalSamples, sampleRate);
  const decodedCache = new Map<string, AudioBuffer>();
  let scheduledCount = 0;

  for (const clip of audibleClips) {
    if (!clip.mediaId) continue;
    let decoded = decodedCache.get(clip.mediaId);
    if (!decoded) {
      const blob = mediaBlobs[clip.mediaId];
      if (blob) {
        try {
          const ab = await blob.arrayBuffer();
          decoded = await offline.decodeAudioData(ab.slice(0));
          decodedCache.set(clip.mediaId, decoded);
        } catch {
          // Video without audio stream
        }
      }
    }
    if (!decoded) continue;

    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.playbackRate.value = Math.max(0.25, Math.min(4.0, clip.speed.rate || 1));

    const gain = offline.createGain();
    const baseVol = Math.max(0, Math.min(2, clip.audio.volume));
    const startAt = Math.max(0, clip.startTime);
    const endAt = startAt + clip.duration;

    if (clip.audio.fadeIn > 0.05) {
      gain.gain.setValueAtTime(0.001, startAt);
      gain.gain.linearRampToValueAtTime(baseVol, startAt + Math.min(clip.duration / 2, clip.audio.fadeIn));
    } else {
      gain.gain.setValueAtTime(baseVol, startAt);
    }
    if (clip.audio.fadeOut > 0.05) {
      const fo = Math.min(clip.duration / 2, clip.audio.fadeOut);
      gain.gain.setValueAtTime(baseVol, Math.max(startAt, endAt - fo));
      gain.gain.linearRampToValueAtTime(0.001, endAt);
    }

    let tail: AudioNode = src;
    if (Math.abs(clip.audio.eqLow) > 0.5) {
      const low = offline.createBiquadFilter();
      low.type = 'lowshelf';
      low.frequency.value = 180;
      low.gain.value = clip.audio.eqLow;
      tail.connect(low);
      tail = low;
    }
    if (Math.abs(clip.audio.eqMid) > 0.5) {
      const mid = offline.createBiquadFilter();
      mid.type = 'peaking';
      mid.frequency.value = 1400;
      mid.gain.value = clip.audio.eqMid;
      tail.connect(mid);
      tail = mid;
    }
    if (Math.abs(clip.audio.eqHigh) > 0.5) {
      const high = offline.createBiquadFilter();
      high.type = 'highshelf';
      high.frequency.value = 5000;
      high.gain.value = clip.audio.eqHigh;
      tail.connect(high);
      tail = high;
    }

    tail.connect(gain);
    gain.connect(offline.destination);

    const offset = Math.max(0, Math.min(decoded.duration - 0.05, clip.sourceIn));
    const playDur = Math.max(0.05, Math.min(decoded.duration - offset, clip.sourceOut - clip.sourceIn));
    src.start(startAt, offset, playDur);
    scheduledCount += 1;
  }

  if (scheduledCount === 0) return null;
  return await offline.startRendering();
}

export async function verifyMp4BlobContainer(blob: Blob): Promise<{
  width: number;
  height: number;
  duration: number;
}> {
  if (blob.size < 512) {
    throw new Error('Export verification failed: generated MP4 file is unexpectedly small.');
  }
  const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  const isMp4 =
    head.length >= 8 &&
    head[4] === 0x66 &&
    head[5] === 0x74 &&
    head[6] === 0x79 &&
    head[7] === 0x70;
  if (!isMp4) {
    throw new Error('Export verification failed: MP4 ftyp header box missing.');
  }
  return { width: 0, height: 0, duration: 0 };
}

/**
 * Optimized Offline WebCodecs + mp4-muxer Export Pipeline:
 * - Frame-accurate offline compositing (not bound to 1x wall-clock playback)
 * - Lazy-loaded MIT `mp4-muxer` (zero initial bundle overhead)
 * - Hardware-preferred H.264 VideoEncoder + OfflineAudioContext AAC AudioEncoder
 * - Static-frame reuse, ImageBitmap pre-decoding, bounded encoder queue backpressure
 * - Non-blocking periodic yields for responsive UI & immediate cancellation
 */
export async function renderProjectWithWebCodecs(
  options: WebCodecsRenderOptions
): Promise<WebCodecsRenderOutput> {
  const { project, settings, mediaAssets, mediaBlobs, signal, onProgress } = options;
  const deviceTier = options.deviceTier ?? 'MEDIUM';

  if (signal.aborted) {
    throw new DOMException('Render cancelled', 'AbortError');
  }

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
  // H.264 requires even dimensions
  const outW = Math.max(128, Math.round(dims.width / 2) * 2);
  const outH = Math.max(128, Math.round(dims.height / 2) * 2);
  const outFps = Math.max(15, Math.min(60, settings.fps || project.fps || 30));

  const capability = await probeWebCodecsExportCapability(settings, outW, outH);
  if (!capability.supported || !capability.videoCodecString) {
    throw new Error(capability.reason);
  }

  const totalDuration = Math.max(
    1,
    Math.min(
      600,
      computeProjectDuration(
        project.clips,
        project.captions.map((c) => c.endTime)
      )
    )
  );
  const totalFrames = Math.max(1, Math.round(totalDuration * outFps));
  const frameDurationUs = Math.round(1_000_000 / outFps);

  // Pre-flight missing media verification
  const neededMediaIds = Array.from(
    new Set(project.clips.map((c) => c.mediaId).filter((id): id is string => Boolean(id)))
  );
  const missingNames: string[] = [];
  for (const mediaId of neededMediaIds) {
    const asset = mediaAssets.find((m) => m.id === mediaId);
    const hasSrc = Boolean(mediaBlobs[mediaId] || asset?.objectUrl || asset?.serverUrl);
    if (!asset || !hasSrc) {
      const clip = project.clips.find((c) => c.mediaId === mediaId);
      missingNames.push(asset?.name || clip?.name || mediaId);
    }
  }
  if (missingNames.length > 0) {
    throw new Error(
      `Cannot export: missing source media for ${missingNames.slice(0, 3).join(', ')}. Relink missing files first.`
    );
  }

  onProgress({
    status: 'processing',
    progress: 3,
    stage: 'Preparing WebCodecs offline MP4 pipeline',
    exportPipeline: 'webcodecs-mp4',
  });

  // Lazy-load mp4-muxer (MIT) only when exporting so initial page load stays lean
  const { Muxer, ArrayBufferTarget } = await import('mp4-muxer');

  const mediaElements = new Map<string, CompositorMediaSource>();
  const createdUrls: string[] = [];
  const createdBitmaps: ImageBitmap[] = [];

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
        // Pre-decode images to ImageBitmap to avoid repeated per-frame decoding overhead
        if (blob && typeof createImageBitmap === 'function') {
          try {
            const bmp = await createImageBitmap(blob);
            createdBitmaps.push(bmp);
            mediaElements.set(mediaId, bmp);
            return;
          } catch {
            // fallback to HTMLImageElement
          }
        }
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

  // Offline audio mixdown (faster than real time) when AAC encoding is supported
  const mixedAudio = capability.audioSupported
    ? await renderOfflineAudioMix(project, mediaBlobs, totalDuration, 48000).catch(() => null)
    : null;

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width: outW,
      height: outH,
    },
    audio: mixedAudio
      ? {
          codec: 'aac',
          sampleRate: mixedAudio.sampleRate,
          numberOfChannels: mixedAudio.numberOfChannels,
        }
      : undefined,
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });

  let encoderError: Error | null = null;

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => {
      muxer.addVideoChunk(chunk, meta);
    },
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });

  const qualityMultiplier =
    settings.quality === 'draft' ? 0.65 : settings.quality === 'high' ? 1.3 : settings.quality === 'master' ? 1.7 : 1;
  const targetBps = Math.max(
    1_200_000,
    Math.min(50_000_000, Math.round((settings.bitrateMbps || 8) * qualityMultiplier * 1_000_000))
  );

  videoEncoder.configure({
    codec: capability.videoCodecString,
    width: outW,
    height: outH,
    bitrate: targetBps,
    framerate: outFps,
    hardwareAcceleration: capability.hardwareAcceleration,
    avc: { format: 'avc' },
  });

  let audioEncoder: AudioEncoder | null = null;
  if (mixedAudio && typeof AudioEncoder === 'function') {
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => {
        muxer.addAudioChunk(chunk, meta);
      },
      error: (err) => {
        encoderError = err instanceof Error ? err : new Error(String(err));
      },
    });
    audioEncoder.configure({
      codec: 'mp4a.40.2',
      sampleRate: mixedAudio.sampleRate,
      numberOfChannels: mixedAudio.numberOfChannels,
      bitrate: (settings.audioBitrateKbps || 192) * 1000,
    });
  }

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;

  const trackMap = new Map(project.tracks.map((t) => [t.id, t]));
  const mediaAssetsMap = new Map(mediaAssets.map((a) => [a.id, a]));
  const maxQueueDepth = deviceTier === 'LOW' ? 3 : deviceTier === 'MEDIUM' ? 5 : 8;
  const yieldStride = deviceTier === 'LOW' ? 2 : 4;
  const keyFrameInterval = Math.max(15, outFps * 2);

  let peakHeapMB = readHeapUsedMB();
  const exportStartMs = performance.now();
  let lastProgressMs = exportStartMs;
  let reusedStaticFrames = 0;

  const cleanup = () => {
    try {
      if (videoEncoder.state !== 'closed') videoEncoder.close();
    } catch {
      // ignore
    }
    try {
      if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close();
    } catch {
      // ignore
    }
    for (const el of mediaElements.values()) {
      if (typeof HTMLVideoElement !== 'undefined' && el instanceof HTMLVideoElement) {
        el.pause();
        el.removeAttribute('src');
        el.load();
      }
    }
    for (const bmp of createdBitmaps) {
      try {
        bmp.close();
      } catch {
        // ignore
      }
    }
    for (const u of createdUrls) {
      URL.revokeObjectURL(u);
    }
  };

  try {
    let prevTimeSec = -1;

    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      if (signal.aborted) {
        throw new DOMException('Render cancelled by user', 'AbortError');
      }
      if (encoderError) {
        throw encoderError;
      }

      const tSec = frameIdx / outFps;
      const canReusePreviousCanvas = frameIdx > 0 && isStaticFrameSpan(project, prevTimeSec, tSec);

      if (!canReusePreviousCanvas) {
        // Seek active video clips precisely for offline frame accuracy
        const seeks: Promise<void>[] = [];
        for (const clip of project.clips) {
          if (clip.kind !== 'video' || !clip.mediaId) continue;
          const track = trackMap.get(clip.trackId);
          if (!track || !track.visible) continue;
          if (tSec < clip.startTime || tSec >= clip.startTime + clip.duration) continue;
          const el = mediaElements.get(clip.mediaId);
          if (!(typeof HTMLVideoElement !== 'undefined' && el instanceof HTMLVideoElement)) continue;

          const localTime = tSec - clip.startTime;
          const normProg = localTime / Math.max(0.05, clip.duration);
          const rampMul = computeSpeedRampMultiplier(clip.speed.rampPreset, normProg);
          const effectiveRate = Math.max(0.25, Math.min(4.0, (clip.speed.rate || 1) * rampMul));
          const mediaTime =
            clip.speed.freezeFrameAt !== null
              ? clip.sourceIn + clip.speed.freezeFrameAt * (clip.speed.rate || 1)
              : clip.speed.reverse
                ? Math.max(clip.sourceIn, clip.sourceOut - localTime * effectiveRate)
                : clip.sourceIn + localTime * effectiveRate;
          seeks.push(seekVideoExact(el, mediaTime));
        }
        if (seeks.length > 0) {
          await Promise.all(seeks);
        }

        renderFrameToCanvas(canvas, project, tSec, {
          mediaElements,
          mediaAssets: mediaAssetsMap,
          selectedClipId: null,
          compareBeforeAfter: false,
          compareSplitX: 0.5,
          showTransformHandles: false,
        });
      } else {
        reusedStaticFrames += 1;
      }
      prevTimeSec = tSec;

      const timestampUs = Math.round(frameIdx * frameDurationUs);
      const frame = new VideoFrame(canvas, {
        timestamp: timestampUs,
        duration: frameDurationUs,
      });

      // Memory-aware backpressure so low-RAM/Android devices never overflow encoder queues
      while (videoEncoder.encodeQueueSize >= maxQueueDepth) {
        if (signal.aborted) {
          frame.close();
          throw new DOMException('Render cancelled by user', 'AbortError');
        }
        if (encoderError) {
          frame.close();
          throw encoderError;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 4));
      }

      videoEncoder.encode(frame, { keyFrame: frameIdx % keyFrameInterval === 0 });
      frame.close();

      // Periodic non-blocking yield so the editing UI and Cancel button never freeze
      if (frameIdx % yieldStride === 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }

      const nowMs = performance.now();
      if (nowMs - lastProgressMs >= 160 || frameIdx === totalFrames - 1) {
        lastProgressMs = nowMs;
        const elapsedMs = Math.max(1, nowMs - exportStartMs);
        const measuredFps = Number((((frameIdx + 1) * 1000) / elapsedMs).toFixed(1));
        const etaSeconds = computeExportEtaSeconds(frameIdx + 1, totalFrames, elapsedMs);
        const heap = readHeapUsedMB();
        if (heap !== null && (peakHeapMB === null || heap > peakHeapMB)) {
          peakHeapMB = heap;
        }
        const pct = Math.min(88, Math.max(6, Math.round(6 + ((frameIdx + 1) / totalFrames) * 82)));
        onProgress({
          status: 'processing',
          progress: pct,
          measuredFps,
          etaSeconds: etaSeconds ?? undefined,
          exportPipeline: 'webcodecs-mp4',
          stage: `WebCodecs MP4: frame ${frameIdx + 1}/${totalFrames} (${measuredFps} fps${etaSeconds !== null ? ` · ETA ${etaSeconds}s` : ''})`,
        });
      }
    }

    // Encode mixed audio track via WebCodecs AudioEncoder (planar f32) with microsecond sync
    if (mixedAudio && audioEncoder && typeof AudioData === 'function') {
      onProgress({
        status: 'processing',
        progress: 90,
        stage: 'Encoding synchronized AAC audio track',
        exportPipeline: 'webcodecs-mp4',
      });
      const sampleRate = mixedAudio.sampleRate;
      const channels = mixedAudio.numberOfChannels;
      const chunkFrames = 4096;
      const totalSamples = mixedAudio.length;

      for (let offset = 0; offset < totalSamples; offset += chunkFrames) {
        if (signal.aborted) {
          throw new DOMException('Render cancelled by user', 'AbortError');
        }
        const framesInChunk = Math.min(chunkFrames, totalSamples - offset);
        const planar = new Float32Array(framesInChunk * channels);
        for (let ch = 0; ch < channels; ch++) {
          const chData = mixedAudio.getChannelData(ch);
          planar.set(chData.subarray(offset, offset + framesInChunk), ch * framesInChunk);
        }
        const audioData = new AudioData({
          format: 'f32-planar',
          sampleRate,
          numberOfFrames: framesInChunk,
          numberOfChannels: channels,
          timestamp: Math.round((offset / sampleRate) * 1_000_000),
          data: planar,
        });
        audioEncoder.encode(audioData);
        audioData.close();

        if (audioEncoder.encodeQueueSize > 8) {
          await new Promise<void>((resolve) => setTimeout(resolve, 4));
        }
      }
      await audioEncoder.flush();
    }

    onProgress({
      status: 'verifying',
      progress: 95,
      stage: 'Flushing H.264 stream & muxing MP4 container',
      exportPipeline: 'webcodecs-mp4',
    });

    await videoEncoder.flush();
    if (encoderError) throw encoderError;

    muxer.finalize();
    const buffer = target.buffer;
    const outputBlob = new Blob([buffer], { type: 'video/mp4' });
    await verifyMp4BlobContainer(outputBlob);

    const totalTimeMs = Math.max(1, Math.round(performance.now() - exportStartMs));
    const avgRenderFps = Number(((totalFrames * 1000) / totalTimeMs).toFixed(1));
    const encodeSpeedMultiplier = Number((totalDuration / (totalTimeMs / 1000)).toFixed(2));
    const finalHeap = readHeapUsedMB();
    if (finalHeap !== null && (peakHeapMB === null || finalHeap > peakHeapMB)) {
      peakHeapMB = finalHeap;
    }

    const codecLabel =
      capability.hardwareAcceleration === 'prefer-hardware'
        ? `H.264 WebCodecs HW (${capability.videoCodecString})${mixedAudio ? ' + AAC' : ''}`
        : `H.264 WebCodecs (${capability.videoCodecString})${mixedAudio ? ' + AAC' : ''}`;

    const safeSlug = (project.name || 'frameforge_export').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
    const fileName = `${safeSlug}_${settings.resolution}_${outFps}fps.mp4`;
    const downloadUrl = URL.createObjectURL(outputBlob);

    const noticeParts: string[] = [];
    if (settings.videoCodec === 'h265' || settings.format === 'mov') {
      noticeParts.push('Local WebCodecs output uses H.264 MP4; use Cloud FFmpeg for native H.265/MOV.');
    }
    if (reusedStaticFrames > 0) {
      noticeParts.push(`Reused ${reusedStaticFrames} unchanged static frames to accelerate compositing.`);
    }

    const metrics: ExportBenchmarkMetrics = {
      pipeline: 'webcodecs-mp4',
      label: 'WebCodecs + mp4-muxer (Offline)',
      supported: true,
      totalTimeMs,
      renderedFrames: totalFrames,
      avgRenderFps,
      encodeSpeedMultiplier,
      outputBytes: outputBlob.size,
      peakHeapMB,
      width: outW,
      height: outH,
      targetFps: outFps,
      durationSec: Number(totalDuration.toFixed(2)),
      codecLabel,
    };

    return {
      blob: outputBlob,
      downloadUrl,
      fileName,
      mimeType: 'video/mp4',
      width: outW,
      height: outH,
      fps: outFps,
      duration: Number(totalDuration.toFixed(2)),
      videoCodecLabel: codecLabel,
      audioCodecLabel: mixedAudio ? 'AAC (mp4a.40.2)' : undefined,
      notice: noticeParts.length > 0 ? noticeParts.join(' ') : undefined,
      metrics,
    };
  } finally {
    cleanup();
  }
}
