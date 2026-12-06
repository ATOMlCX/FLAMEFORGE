import type { DeviceTier } from '../types/hybrid';

export interface BrowserCodecSupportReport {
  h264: boolean;
  vp9: boolean;
  av1: boolean;
  hevc: boolean;
  aac: boolean;
  opus: boolean;
  mp3: boolean;
  mediaRecorderSupported: boolean;
  mediaRecorderVideoMimes: string[];
  webCodecsVideoDecoder: boolean;
  webAudioSupported: boolean;
}

export interface MediaImportCompatibilityResult {
  supported: boolean;
  warning?: string;
  error?: string;
}

const KNOWN_UNSUPPORTED_CONTAINERS = new Set([
  'avi',
  'wmv',
  'flv',
  'mts',
  'm2ts',
  'vob',
  'prores',
  'braw',
  'r3d',
]);

const KNOWN_SUPPORTED_MEDIA_EXTS = new Set([
  'mp4',
  'mov',
  'webm',
  'mkv',
  'mp3',
  'wav',
  'aac',
  'm4a',
  'ogg',
  'png',
  'jpg',
  'jpeg',
  'webp',
]);

/**
 * Computes the optimal preview canvas redraw interval (ms) so mobile & LOW-tier
 * devices never waste battery/CPU redrawing a 24/30fps timeline at 60–120Hz.
 */
export function computePreviewFrameIntervalMs(
  projectFps: number,
  deviceTier: DeviceTier,
  isMobile: boolean
): number {
  const safeProjectFps = Number.isFinite(projectFps) && projectFps > 0 ? Math.min(60, Math.max(15, projectFps)) : 30;
  let targetFps = safeProjectFps;

  if (deviceTier === 'LOW') {
    targetFps = Math.min(targetFps, isMobile ? 24 : 30);
  } else if (isMobile && deviceTier === 'MEDIUM') {
    targetFps = Math.min(targetFps, 30);
  }

  return Math.max(16, Math.floor(1000 / targetFps) - 1);
}

/**
 * Probes actual browser decoding & local export encoding support without network calls.
 */
export function probeBrowserCodecSupport(): BrowserCodecSupportReport {
  if (typeof document === 'undefined') {
    return {
      h264: false,
      vp9: false,
      av1: false,
      hevc: false,
      aac: false,
      opus: false,
      mp3: false,
      mediaRecorderSupported: false,
      mediaRecorderVideoMimes: [],
      webCodecsVideoDecoder: false,
      webAudioSupported: false,
    };
  }

  const video = document.createElement('video');
  const audio = document.createElement('audio');
  const canVideo = (mime: string) => Boolean(video.canPlayType && video.canPlayType(mime) !== '');
  const canAudio = (mime: string) => Boolean(audio.canPlayType && audio.canPlayType(mime) !== '');

  const recorderCandidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/webm',
  ];

  const mediaRecorderSupported = typeof MediaRecorder !== 'undefined';
  const mediaRecorderVideoMimes = mediaRecorderSupported
    ? recorderCandidates.filter((m) => {
        try {
          return typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(m);
        } catch {
          return false;
        }
      })
    : [];

  return {
    h264: canVideo('video/mp4; codecs="avc1.42E01E"'),
    vp9: canVideo('video/webm; codecs="vp9"'),
    av1: canVideo('video/mp4; codecs="av01.0.04M.08"'),
    hevc: canVideo('video/mp4; codecs="hvc1.1.6.L93.B0"'),
    aac: canAudio('audio/mp4; codecs="mp4a.40.2"'),
    opus: canAudio('audio/webm; codecs="opus"'),
    mp3: canAudio('audio/mpeg'),
    mediaRecorderSupported,
    mediaRecorderVideoMimes,
    webCodecsVideoDecoder: typeof (globalThis as unknown as { VideoDecoder?: unknown }).VideoDecoder === 'function',
    webAudioSupported:
      typeof (globalThis as unknown as { AudioContext?: unknown; webkitAudioContext?: unknown }).AudioContext === 'function' ||
      typeof (globalThis as unknown as { webkitAudioContext?: unknown }).webkitAudioContext === 'function',
  };
}

/**
 * Checks whether an imported file's extension & MIME type are compatible with
 * local browser decoding and gives actionable guidance for unsupported containers.
 */
export function checkImportedMediaCompatibility(
  fileName: string,
  mimeType: string,
  codecs?: Partial<BrowserCodecSupportReport>
): MediaImportCompatibilityResult {
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  const normalizedMime = (mimeType || '').toLowerCase();

  if (KNOWN_UNSUPPORTED_CONTAINERS.has(ext)) {
    return {
      supported: false,
      error: `".${ext.toUpperCase()}" is not natively supported by browsers. Convert to MP4 (H.264/AAC) or WebM first.`,
    };
  }

  if (
    !KNOWN_SUPPORTED_MEDIA_EXTS.has(ext) &&
    !normalizedMime.startsWith('video/') &&
    !normalizedMime.startsWith('audio/') &&
    !normalizedMime.startsWith('image/')
  ) {
    return {
      supported: false,
      error: `Unsupported file "${fileName}". Supported: MP4, MOV, WEBM, MKV, MP3, WAV, AAC, OGG, PNG, JPG, WEBP.`,
    };
  }

  if (ext === 'mkv') {
    return {
      supported: true,
      warning: `"${fileName}" uses MKV container — some mobile browsers cannot decode MKV locally; MP4 (H.264) is recommended.`,
    };
  }

  if (ext === 'mov' && codecs && codecs.hevc === false) {
    return {
      supported: true,
      warning: `"${fileName}" (.mov) imported. If recorded in HEVC/H.265 on iPhone, convert to H.264 MP4 if preview stays blank.`,
    };
  }

  return { supported: true };
}
