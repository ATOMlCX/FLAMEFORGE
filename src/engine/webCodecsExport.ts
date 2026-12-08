import {
  getDimensionsForAspectRatio,
  type ExportSettings,
  type MediaAsset,
  type ProjectData,
  type TimelineClip,
} from '../types/project';
import type { DeviceTier, OrchestratedJob } from '../types/hybrid';
import { renderFrameToCanvas, type CompositorMediaSource } from './compositor';
import { evaluateKeyframes } from './keyframes';
import { sharedResourceManager } from './resourceManager';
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
  /** Optional explicit cap used ONLY by short synthetic benchmark runs (never for user exports). */
  maxBenchmarkDurationSec?: number;
  /** Must be explicitly true to allow video-only MP4 when project has audio but AAC AudioEncoder is unsupported. */
  allowSilentAudioFallback?: boolean;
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

export interface AudioMixChunkWindow {
  index: number;
  startSec: number;
  durationSec: number;
  startSample: number;
  sampleCount: number;
}

export interface Mp4StructuralVerificationResult {
  hasFtyp: boolean;
  hasMoov: boolean;
  hasMvhd: boolean;
  hasMdat: boolean;
  mdatBytes: number;
  hasVideoTrack: boolean;
  hasAudioTrack: boolean;
  hasSampleTable: boolean;
  verificationScope: 'container-structure';
  width: number;
  height: number;
  duration: number;
}

export interface LongExportAdvisory {
  shouldWarn: boolean;
  estimatedOutputMB: number;
  durationSec: number;
  message: string | null;
}

export class WebCodecsAudioUnavailableError extends Error {
  readonly code = 'WEBCODECS_AAC_UNAVAILABLE' as const;
  constructor(message: string) {
    super(message);
    this.name = 'WebCodecsAudioUnavailableError';
  }
}

/**
 * Computes full, unclamped export duration from timeline clips and captions.
 * Never truncates user projects at an arbitrary 10-minute ceiling.
 */
export function resolveExportDurationSec(project: ProjectData): number {
  const computed = computeProjectDuration(
    project.clips,
    project.captions.map((c) => c.endTime)
  );
  return Math.max(1, Number.isFinite(computed) ? computed : 1);
}

/**
 * Evaluates whether a local in-browser export should show a pre-export memory/time advisory
 * without truncating the user's timeline.
 */
export function evaluateLongExportAdvisory(
  durationSec: number,
  settings: ExportSettings,
  deviceTier: DeviceTier
): LongExportAdvisory {
  const safeDur = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  const videoMbps = Math.max(1, settings.bitrateMbps || 8);
  const audioMbps = (settings.audioBitrateKbps || 192) / 1000;
  const estimatedOutputMB = Number((((videoMbps + audioMbps) * safeDur) / 8).toFixed(1));

  const ramWarningMB = deviceTier === 'LOW' ? 180 : deviceTier === 'MEDIUM' ? 400 : 750;
  const isLong = safeDur > 600;
  const isLargeMemory = estimatedOutputMB >= ramWarningMB;

  if (!isLong && !isLargeMemory) {
    return { shouldWarn: false, estimatedOutputMB, durationSec: safeDur, message: null };
  }

  const mins = (safeDur / 60).toFixed(1);
  return {
    shouldWarn: true,
    estimatedOutputMB,
    durationSec: safeDur,
    message:
      `Full ${mins}-minute timeline (~${estimatedOutputMB} MB estimated MP4) will export without truncation. ` +
      `Browser MP4 muxing buffers output in RAM; on low-memory/mobile devices consider 720p, lower bitrate, or self-hosted Cloud FFmpeg if your browser runs out of memory.`,
  };
}

/**
 * Returns audible clips that are active on non-muted (and solo-eligible) tracks with source media.
 */
export function getAudibleProjectClips(
  project: ProjectData,
  mediaBlobs: Record<string, Blob>
): TimelineClip[] {
  const trackMap = new Map(project.tracks.map((t) => [t.id, t]));
  const anySolo = project.tracks.some((t) => t.solo);
  return project.clips.filter((clip) => {
    if ((clip.kind !== 'audio' && clip.kind !== 'video') || !clip.mediaId) return false;
    const track = trackMap.get(clip.trackId);
    if (!track || track.muted || (anySolo && !track.solo)) return false;
    if (clip.audio.muted || clip.audio.volume <= 0.001) return false;
    return Boolean(mediaBlobs[clip.mediaId]);
  });
}

/**
 * Pure chunk planner for streaming OfflineAudioContext mixdown.
 * Keeps each offline audio render buffer bounded (~4.6 MB per 12s stereo chunk at 48 kHz)
 * with exact integer sample boundaries and zero cumulative timestamp drift.
 */
export function planAudioMixChunks(
  totalDurationSec: number,
  sampleRate = 48000,
  chunkDurationSec = 12
): AudioMixChunkWindow[] {
  const safeRate = Math.max(8000, Math.round(sampleRate));
  const safeDur = Math.max(0.1, Number.isFinite(totalDurationSec) ? totalDurationSec : 1);
  const totalSamples = Math.max(1, Math.ceil(safeDur * safeRate));
  const samplesPerChunk = Math.max(safeRate, Math.round(Math.max(1, chunkDurationSec) * safeRate));

  const chunks: AudioMixChunkWindow[] = [];
  let startSample = 0;
  let index = 0;
  while (startSample < totalSamples) {
    const sampleCount = Math.min(samplesPerChunk, totalSamples - startSample);
    chunks.push({
      index,
      startSec: startSample / safeRate,
      durationSec: sampleCount / safeRate,
      startSample,
      sampleCount,
    });
    startSample += sampleCount;
    index += 1;
  }
  return chunks;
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
 * Never runs an expensive encode benchmark just to select the export path,
 * and never claims guaranteed hardware acceleration from a `"prefer-hardware"` hint alone.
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
        ? `WebCodecs H.264 (${selectedCodec}, prefer-hardware requested — actual GPU/CPU chosen by browser) + MP4 muxer ready.`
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

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3]
  );
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) >>> 0) +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  );
}

interface IsoBoxInfo {
  type: string;
  start: number;
  headerSize: number;
  end: number;
}

function iterateIsoBoxes(bytes: Uint8Array, start: number, end: number): IsoBoxInfo[] {
  const boxes: IsoBoxInfo[] = [];
  let offset = start;
  while (offset + 8 <= end) {
    const size32 = readUint32BE(bytes, offset);
    const type = readFourCC(bytes, offset + 4);
    let headerSize = 8;
    let boxSize = size32;

    if (size32 === 1) {
      if (offset + 16 > end) {
        throw new Error(`Export verification failed: truncated 64-bit MP4 box "${type}".`);
      }
      const hi = readUint32BE(bytes, offset + 8);
      const lo = readUint32BE(bytes, offset + 12);
      boxSize = hi * 0x1_0000_0000 + lo;
      headerSize = 16;
    } else if (size32 === 0) {
      boxSize = end - offset;
    }

    if (boxSize < headerSize || offset + boxSize > end) {
      throw new Error(
        `Export verification failed: malformed MP4 box "${type}" length (${boxSize} bytes).`
      );
    }

    boxes.push({
      type,
      start: offset,
      headerSize,
      end: offset + boxSize,
    });
    offset += boxSize;
  }
  return boxes;
}

/**
 * Pure ISO BMFF structural validator for MP4 byte buffers.
 * Validates top-level box integrity (`ftyp`, `moov`, `mdat` with payload) and nested
 * movie/track tables (`mvhd`, `trak` -> `mdia` -> `hdlr` vide/soun & `minf` -> `stbl`).
 * Note: This verifies container structure — it does NOT perform full frame-by-frame decoder playback.
 */
export function parseAndValidateMp4Structure(
  bytes: Uint8Array,
  options?: { expectAudio?: boolean }
): Mp4StructuralVerificationResult {
  if (bytes.length < 64) {
    throw new Error('Export verification failed: generated MP4 file is unexpectedly small.');
  }

  const topBoxes = iterateIsoBoxes(bytes, 0, bytes.length);
  if (topBoxes.length === 0 || topBoxes[0].type !== 'ftyp') {
    throw new Error('Export verification failed: MP4 ftyp header box missing.');
  }

  let hasMoov = false;
  let hasMvhd = false;
  let hasMdat = false;
  let mdatBytes = 0;
  let hasVideoTrack = false;
  let hasAudioTrack = false;
  let hasSampleTable = false;

  for (const box of topBoxes) {
    if (box.type === 'mdat') {
      hasMdat = true;
      mdatBytes += Math.max(0, box.end - (box.start + box.headerSize));
    } else if (box.type === 'moov') {
      hasMoov = true;
      const moovChildren = iterateIsoBoxes(bytes, box.start + box.headerSize, box.end);
      for (const child of moovChildren) {
        if (child.type === 'mvhd') {
          hasMvhd = true;
        } else if (child.type === 'trak') {
          const trakChildren = iterateIsoBoxes(bytes, child.start + child.headerSize, child.end);
          for (const trakChild of trakChildren) {
            if (trakChild.type === 'mdia') {
              const mdiaChildren = iterateIsoBoxes(
                bytes,
                trakChild.start + trakChild.headerSize,
                trakChild.end
              );
              for (const mdiaChild of mdiaChildren) {
                if (mdiaChild.type === 'hdlr') {
                  // FullBox: 4 bytes version/flags + 4 bytes pre_defined + 4 bytes handler_type
                  const handlerOffset = mdiaChild.start + mdiaChild.headerSize + 8;
                  if (handlerOffset + 4 <= mdiaChild.end) {
                    const handler = readFourCC(bytes, handlerOffset);
                    if (handler === 'vide') hasVideoTrack = true;
                    if (handler === 'soun') hasAudioTrack = true;
                  }
                } else if (mdiaChild.type === 'minf') {
                  const minfChildren = iterateIsoBoxes(
                    bytes,
                    mdiaChild.start + mdiaChild.headerSize,
                    mdiaChild.end
                  );
                  if (minfChildren.some((b) => b.type === 'stbl')) {
                    hasSampleTable = true;
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  if (!hasMoov || !hasMvhd) {
    throw new Error('Export verification failed: MP4 moov/mvhd movie header box is missing.');
  }
  if (!hasVideoTrack || !hasSampleTable) {
    throw new Error('Export verification failed: MP4 video track (trak/mdia/hdlr=vide/stbl) is missing.');
  }
  if (!hasMdat || mdatBytes <= 0) {
    throw new Error('Export verification failed: MP4 mdat media payload box is missing or empty.');
  }
  if (options?.expectAudio && !hasAudioTrack) {
    throw new Error('Export verification failed: expected AAC audio track (hdlr=soun) is missing from MP4.');
  }

  return {
    hasFtyp: true,
    hasMoov,
    hasMvhd,
    hasMdat,
    mdatBytes,
    hasVideoTrack,
    hasAudioTrack,
    hasSampleTable,
    verificationScope: 'container-structure',
    width: 0,
    height: 0,
    duration: 0,
  };
}

export async function verifyMp4BlobContainer(
  blob: Blob,
  options?: { expectAudio?: boolean }
): Promise<Mp4StructuralVerificationResult> {
  if (blob.size < 64) {
    throw new Error('Export verification failed: generated MP4 file is unexpectedly small.');
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return parseAndValidateMp4Structure(bytes, options);
}

function getOfflineAudioContextCtor(): typeof OfflineAudioContext | undefined {
  if (typeof window === 'undefined') return undefined;
  return (
    window.OfflineAudioContext ||
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
      .webkitOfflineAudioContext
  );
}

/**
 * Evaluates clip gain at a clip-local timestamp including volume keyframes, fade-in, and fade-out.
 */
function sampleClipAudioGainAtLocalTime(clip: TimelineClip, localTime: number): number {
  let gain = evaluateKeyframes(clip.keyframes, 'volume', localTime, clip.audio.volume);
  gain = Math.max(0, Math.min(2, gain));
  if (clip.audio.fadeIn > 0.05 && localTime < clip.audio.fadeIn) {
    const fadeDur = Math.min(clip.duration / 2, clip.audio.fadeIn);
    if (fadeDur > 0) {
      gain *= Math.max(0.001, Math.min(1, localTime / fadeDur));
    }
  }
  const remaining = clip.duration - localTime;
  if (clip.audio.fadeOut > 0.05 && remaining < clip.audio.fadeOut) {
    const fadeDur = Math.min(clip.duration / 2, clip.audio.fadeOut);
    if (fadeDur > 0) {
      gain *= Math.max(0.001, Math.min(1, remaining / fadeDur));
    }
  }
  return gain;
}

/**
 * Chunked OfflineAudioContext -> WebCodecs AAC encoder.
 * Renders audio in bounded 12-second stereo chunks (releasing each chunk & retired source AudioBuffer
 * immediately) so long timelines never allocate a single giant PCM buffer in RAM.
 * Preserves clip timing, A/V sync, speed rate, volume keyframes, fades, 3-band EQ, and audio effects.
 */
async function encodeChunkedOfflineAudioTrack(params: {
  audibleClips: TimelineClip[];
  mediaBlobs: Record<string, Blob>;
  totalDurationSec: number;
  sampleRate: number;
  audioEncoder: AudioEncoder;
  signal: AbortSignal;
  onChunkProgress: (chunkIndex: number, totalChunks: number) => void;
}): Promise<boolean> {
  const {
    audibleClips,
    mediaBlobs,
    totalDurationSec,
    sampleRate,
    audioEncoder,
    signal,
    onChunkProgress,
  } = params;

  const OfflineCtx = getOfflineAudioContextCtor();
  if (!OfflineCtx || typeof AudioData !== 'function') {
    throw new WebCodecsAudioUnavailableError(
      'OfflineAudioContext or WebCodecs AudioData is unavailable for audio encoding.'
    );
  }

  // Track last timeline end per mediaId so decoded AudioBuffers can be freed as chunks advance
  const mediaLastEndSec = new Map<string, number>();
  for (const clip of audibleClips) {
    if (!clip.mediaId) continue;
    const end = clip.startTime + clip.duration;
    mediaLastEndSec.set(clip.mediaId, Math.max(mediaLastEndSec.get(clip.mediaId) ?? 0, end));
  }

  const decodedCache = new Map<string, AudioBuffer | null>();
  const decoderCtx = new OfflineCtx(2, 128, sampleRate);
  const chunks = planAudioMixChunks(totalDurationSec, sampleRate, 12);
  let encodedAnyAudio = false;

  for (const chunk of chunks) {
    if (signal.aborted) {
      throw new DOMException('Render cancelled by user', 'AbortError');
    }

    const chunkStart = chunk.startSec;
    const chunkEnd = chunk.startSec + chunk.durationSec;

    // Release decoded buffers for media assets that are completely finished before this chunk
    for (const [mediaId, lastEnd] of mediaLastEndSec.entries()) {
      if (lastEnd <= chunkStart - 0.05 && decodedCache.has(mediaId)) {
        decodedCache.delete(mediaId);
      }
    }

    const overlapping = audibleClips.filter(
      (c) => c.startTime < chunkEnd && c.startTime + c.duration > chunkStart
    );

    const offline = new OfflineCtx(2, chunk.sampleCount, sampleRate);
    let scheduledInChunk = 0;

    for (const clip of overlapping) {
      if (!clip.mediaId) continue;
      let decoded = decodedCache.get(clip.mediaId);
      if (decoded === undefined) {
        const blob = mediaBlobs[clip.mediaId];
        if (blob) {
          try {
            const ab = await blob.arrayBuffer();
            decoded = await decoderCtx.decodeAudioData(ab.slice(0));
          } catch {
            decoded = null; // Video without an audio stream
          }
        } else {
          decoded = null;
        }
        decodedCache.set(clip.mediaId, decoded);
      }
      if (!decoded) continue;

      const overlapStart = Math.max(chunkStart, clip.startTime);
      const overlapEnd = Math.min(chunkEnd, clip.startTime + clip.duration);
      const overlapTimelineDur = overlapEnd - overlapStart;
      if (overlapTimelineDur <= 0.002) continue;

      const rate = Math.max(0.25, Math.min(4.0, clip.speed.rate || 1));
      const clipLocalOffset = overlapStart - clip.startTime;
      const sourceOffset = clip.sourceIn + clipLocalOffset * rate;
      if (sourceOffset >= decoded.duration - 0.01) continue;

      const maxSourceDur = Math.max(0, Math.min(decoded.duration, clip.sourceOut) - sourceOffset);
      const sourcePlayDur = Math.min(maxSourceDur, overlapTimelineDur * rate);
      if (sourcePlayDur <= 0.002) continue;

      const src = offline.createBufferSource();
      src.buffer = decoded;
      src.playbackRate.value = rate;

      const gain = offline.createGain();
      const chunkWhen = Math.max(0, overlapStart - chunkStart);
      const hasVolumeKeyframes = clip.keyframes.some((k) => k.property === 'volume');
      const hasFades = clip.audio.fadeIn > 0.05 || clip.audio.fadeOut > 0.05;

      if (hasVolumeKeyframes || hasFades) {
        // Sample envelope finely across the active slice (every 50ms) to preserve keyframes + fades
        const stepSec = 0.05;
        const steps = Math.max(1, Math.ceil(overlapTimelineDur / stepSec));
        for (let s = 0; s <= steps; s++) {
          const dt = Math.min(overlapTimelineDur, s * stepSec);
          const g = sampleClipAudioGainAtLocalTime(clip, clipLocalOffset + dt);
          if (s === 0) {
            gain.gain.setValueAtTime(g, chunkWhen);
          } else {
            gain.gain.linearRampToValueAtTime(g, chunkWhen + dt);
          }
        }
      } else {
        gain.gain.setValueAtTime(Math.max(0, Math.min(2, clip.audio.volume)), chunkWhen);
      }

      let tail: AudioNode = src;
      const eqLow =
        clip.audio.eqLow +
        (clip.audio.audioEffect === 'bass_boost' ? 6 : clip.audio.audioEffect === 'radio' ? -8 : 0);
      const eqMid =
        clip.audio.eqMid +
        (clip.audio.audioEffect === 'studio_voice' || clip.audio.audioEffect === 'radio' ? 4 : 0);
      const eqHigh =
        clip.audio.eqHigh +
        (clip.audio.audioEffect === 'radio' ? -7 : clip.audio.audioEffect === 'cinema_reverb' ? -2 : 0);

      if (Math.abs(eqLow) > 0.5) {
        const low = offline.createBiquadFilter();
        low.type = 'lowshelf';
        low.frequency.value = 180;
        low.gain.value = Math.max(-18, Math.min(18, eqLow));
        tail.connect(low);
        tail = low;
      }
      if (Math.abs(eqMid) > 0.5) {
        const mid = offline.createBiquadFilter();
        mid.type = 'peaking';
        mid.frequency.value = 1400;
        mid.gain.value = Math.max(-18, Math.min(18, eqMid));
        tail.connect(mid);
        tail = mid;
      }
      if (Math.abs(eqHigh) > 0.5) {
        const high = offline.createBiquadFilter();
        high.type = 'highshelf';
        high.frequency.value = 5000;
        high.gain.value = Math.max(-18, Math.min(18, eqHigh));
        tail.connect(high);
        tail = high;
      }

      tail.connect(gain);
      gain.connect(offline.destination);
      src.start(chunkWhen, sourceOffset, sourcePlayDur);
      scheduledInChunk += 1;
    }

    const renderedChunk = await offline.startRendering();
    if (scheduledInChunk > 0) {
      encodedAnyAudio = true;
    }

    // Feed rendered stereo PCM chunk into WebCodecs AudioEncoder with exact cumulative timestamps
    const channels = renderedChunk.numberOfChannels;
    const frameBlock = 4096;
    const chunkLen = renderedChunk.length;

    for (let offset = 0; offset < chunkLen; offset += frameBlock) {
      if (signal.aborted) {
        throw new DOMException('Render cancelled by user', 'AbortError');
      }
      const framesInBlock = Math.min(frameBlock, chunkLen - offset);
      const planar = new Float32Array(framesInBlock * channels);
      for (let ch = 0; ch < channels; ch++) {
        const chData = renderedChunk.getChannelData(ch);
        planar.set(chData.subarray(offset, offset + framesInBlock), ch * framesInBlock);
      }
      const absoluteSample = chunk.startSample + offset;
      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate,
        numberOfFrames: framesInBlock,
        numberOfChannels: channels,
        timestamp: Math.round((absoluteSample / sampleRate) * 1_000_000),
        data: planar,
      });
      try {
        audioEncoder.encode(audioData);
      } finally {
        audioData.close();
      }

      while (audioEncoder.encodeQueueSize > 8) {
        if (signal.aborted) {
          throw new DOMException('Render cancelled by user', 'AbortError');
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 4));
      }
    }

    onChunkProgress(chunk.index + 1, chunks.length);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }

  decodedCache.clear();
  return encodedAnyAudio;
}

/**
 * Checks whether at least one audible clip actually contains a decodable audio stream.
 * Prevents mistakenly failing a silent video-only project when AAC AudioEncoder is missing.
 */
async function probeHasDecodableAudioStream(
  audibleClips: TimelineClip[],
  mediaBlobs: Record<string, Blob>
): Promise<boolean> {
  if (audibleClips.length === 0) return false;
  if (audibleClips.some((c) => c.kind === 'audio')) return true;

  const OfflineCtx = getOfflineAudioContextCtor();
  if (!OfflineCtx) return true; // Conservative: assume video clip has audio when probe unavailable

  const probeCtx = new OfflineCtx(2, 128, 48000);
  const checkedIds = new Set<string>();
  for (const clip of audibleClips) {
    if (!clip.mediaId || checkedIds.has(clip.mediaId)) continue;
    checkedIds.add(clip.mediaId);
    const blob = mediaBlobs[clip.mediaId];
    if (!blob) continue;
    try {
      const ab = await blob.arrayBuffer();
      const decoded = await probeCtx.decodeAudioData(ab.slice(0));
      if (decoded.length > 0 && decoded.numberOfChannels > 0) {
        return true;
      }
    } catch {
      // Video clip has no audio stream
    }
  }
  return false;
}

/**
 * Optimized Offline WebCodecs + mp4-muxer Export Pipeline:
 * - Frame-accurate offline compositing (not bound to 1x wall-clock playback)
 * - Full project duration export (no arbitrary 600s truncation)
 * - Lazy-loaded MIT `mp4-muxer` (zero initial bundle overhead)
 * - H.264 VideoEncoder + chunked/streaming OfflineAudioContext AAC AudioEncoder
 * - Never silently discards audio when AAC encoding is unavailable
 * - Real ISO BMFF structural MP4 verification (ftyp + moov/mvhd/trak/stbl + mdat)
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

  const fullDuration = resolveExportDurationSec(project);
  const totalDuration =
    typeof options.maxBenchmarkDurationSec === 'number' && options.maxBenchmarkDurationSec > 0
      ? Math.min(fullDuration, options.maxBenchmarkDurationSec)
      : fullDuration;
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

  // Never silently discard audio when WebCodecs AAC encoding is unavailable
  const audibleClips = getAudibleProjectClips(project, mediaBlobs);
  const projectHasAudio = await probeHasDecodableAudioStream(audibleClips, mediaBlobs);
  if (projectHasAudio && !capability.audioSupported && !options.allowSilentAudioFallback) {
    throw new WebCodecsAudioUnavailableError(
      'This browser lacks WebCodecs AAC audio encoding for MP4. Switch to Auto/MediaRecorder (or Cloud FFmpeg) to preserve your audio track instead of exporting silent video.'
    );
  }
  const willEncodeAudio = projectHasAudio && capability.audioSupported;

  // Free idle preview caches before starting export to maximize RAM headroom on mobile/low-memory devices
  sharedResourceManager.releaseAllCaches();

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

  const audioSampleRate = 48000;
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width: outW,
      height: outH,
    },
    audio: willEncodeAudio
      ? {
          codec: 'aac',
          sampleRate: audioSampleRate,
          numberOfChannels: 2,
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
  if (willEncodeAudio && typeof AudioEncoder === 'function') {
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
      sampleRate: audioSampleRate,
      numberOfChannels: 2,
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
    mediaElements.clear();
    for (const bmp of createdBitmaps) {
      try {
        bmp.close();
      } catch {
        // ignore
      }
    }
    createdBitmaps.length = 0;
    for (const u of createdUrls) {
      URL.revokeObjectURL(u);
    }
    createdUrls.length = 0;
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

      try {
        // Memory-aware backpressure so low-RAM/Android devices never overflow encoder queues
        while (videoEncoder.encodeQueueSize >= maxQueueDepth) {
          if (signal.aborted) {
            throw new DOMException('Render cancelled by user', 'AbortError');
          }
          if (encoderError) {
            throw encoderError;
          }
          await new Promise<void>((resolve) => setTimeout(resolve, 4));
        }

        videoEncoder.encode(frame, { keyFrame: frameIdx % keyFrameInterval === 0 });
      } finally {
        frame.close();
      }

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
        const pct = Math.min(82, Math.max(6, Math.round(6 + ((frameIdx + 1) / totalFrames) * 76)));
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

    // Flush video encoder before chunked audio pass to release video encoder memory early
    await videoEncoder.flush();
    if (encoderError) throw encoderError;

    // Stream chunked OfflineAudioContext segments into WebCodecs AAC encoder
    let encodedAudioTrack = false;
    if (willEncodeAudio && audioEncoder) {
      onProgress({
        status: 'processing',
        progress: 84,
        stage: 'Encoding synchronized AAC audio chunks (bounded RAM)',
        exportPipeline: 'webcodecs-mp4',
      });
      encodedAudioTrack = await encodeChunkedOfflineAudioTrack({
        audibleClips,
        mediaBlobs,
        totalDurationSec: totalDuration,
        sampleRate: audioSampleRate,
        audioEncoder,
        signal,
        onChunkProgress: (doneChunks, totalChunks) => {
          const pct = Math.min(93, 84 + Math.round((doneChunks / Math.max(1, totalChunks)) * 9));
          onProgress({
            status: 'processing',
            progress: pct,
            stage: `Encoding AAC audio chunk ${doneChunks}/${totalChunks}`,
            exportPipeline: 'webcodecs-mp4',
          });
        },
      });
      await audioEncoder.flush();
      if (encoderError) throw encoderError;
    }

    onProgress({
      status: 'verifying',
      progress: 96,
      stage: 'Finalizing & validating MP4 container structure',
      exportPipeline: 'webcodecs-mp4',
    });

    muxer.finalize();
    const buffer = target.buffer;
    const outputBlob = new Blob([buffer], { type: 'video/mp4' });
    await verifyMp4BlobContainer(outputBlob, { expectAudio: encodedAudioTrack });

    const totalTimeMs = Math.max(1, Math.round(performance.now() - exportStartMs));
    const avgRenderFps = Number(((totalFrames * 1000) / totalTimeMs).toFixed(1));
    const encodeSpeedMultiplier = Number((totalDuration / (totalTimeMs / 1000)).toFixed(2));
    const finalHeap = readHeapUsedMB();
    if (finalHeap !== null && (peakHeapMB === null || finalHeap > peakHeapMB)) {
      peakHeapMB = finalHeap;
    }

    // Honest acceleration label: never claim guaranteed hardware encoding from "prefer-hardware"
    const accelHint =
      capability.hardwareAcceleration === 'prefer-hardware'
        ? 'hw-preferred'
        : capability.hardwareAcceleration === 'prefer-software'
          ? 'software'
          : 'auto';
    const codecLabel = `H.264 WebCodecs (${capability.videoCodecString} · ${accelHint})${encodedAudioTrack ? ' + AAC' : ''}`;

    const safeSlug = (project.name || 'frameforge_export').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
    const fileName = `${safeSlug}_${settings.resolution}_${outFps}fps.mp4`;
    const downloadUrl = URL.createObjectURL(outputBlob);

    const noticeParts: string[] = [];
    if (settings.videoCodec === 'h265' || settings.format === 'mov') {
      noticeParts.push('Local WebCodecs output uses H.264 MP4; use Cloud FFmpeg for native H.265/MOV.');
    }
    if (projectHasAudio && !encodedAudioTrack && options.allowSilentAudioFallback) {
      noticeParts.push('Exported without audio as explicitly requested (browser lacks WebCodecs AAC).');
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
      audioCodecLabel: encodedAudioTrack ? 'AAC (mp4a.40.2)' : undefined,
      notice: noticeParts.length > 0 ? noticeParts.join(' ') : undefined,
      metrics,
    };
  } finally {
    cleanup();
  }
}
