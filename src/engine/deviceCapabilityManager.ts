import type {
  DeviceCapabilitiesReport,
  DeviceClass,
  DeviceTier,
  GpuInfo,
  LightweightBenchmarkResult,
  PlaybackPerformanceSample,
  PlaybackTelemetrySummary,
  StorageEstimateInfo,
  WebCodecsSupport,
} from '../types/hybrid';
import { classifyDeviceTier, computeLocalSuitabilityScore } from './hybridDecision';

function detectDeviceClass(): { deviceClass: DeviceClass; isTouchDevice: boolean; userAgentSummary: string } {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return { deviceClass: 'desktop', isTouchDevice: false, userAgentSummary: 'Non-browser' };
  }

  const ua = navigator.userAgent || '';
  const navAny = navigator as Navigator & {
    userAgentData?: { mobile?: boolean; platform?: string };
  };

  const hasCoarsePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const maxTouchPoints = navigator.maxTouchPoints || 0;
  const isTouchDevice = hasCoarsePointer || maxTouchPoints > 0;
  const minScreenDim = Math.min(window.screen?.width || window.innerWidth, window.screen?.height || window.innerHeight);

  const isMobileUA = /Android.*Mobile|iPhone|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  const isTabletUA = /iPad|Android(?!.*Mobile)|Tablet/i.test(ua);

  let deviceClass: DeviceClass = 'desktop';
  if (navAny.userAgentData?.mobile === true || isMobileUA || (hasCoarsePointer && minScreenDim < 600)) {
    deviceClass = 'mobile';
  } else if (isTabletUA || (hasCoarsePointer && minScreenDim >= 600 && minScreenDim < 1024)) {
    deviceClass = 'tablet';
  }

  const platform = navAny.userAgentData?.platform || navigator.platform || 'Unknown';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua)
      ? 'Chrome'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';

  return {
    deviceClass,
    isTouchDevice,
    userAgentSummary: `${browser} on ${platform}`,
  };
}

function inspectGpuCapabilities(): GpuInfo {
  if (typeof document === 'undefined') {
    return { webgl2: false, renderer: null, vendor: null, isSoftwareRenderer: false };
  }
  try {
    const canvas = document.createElement('canvas');
    const gl2 = canvas.getContext('webgl2');
    const gl = gl2 || canvas.getContext('webgl');
    if (!gl) {
      return { webgl2: false, renderer: null, vendor: null, isSoftwareRenderer: false };
    }
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = debugInfo
      ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || '')
      : String(gl.getParameter(gl.RENDERER) || '');
    const vendor = debugInfo
      ? String(gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) || '')
      : String(gl.getParameter(gl.VENDOR) || '');

    const isSoftwareRenderer = /swiftshader|llvmpipe|software|mesa offscreen|basic render/i.test(renderer);

    // Release WebGL context immediately to avoid leaking GPU contexts
    gl.getExtension('WEBGL_lose_context')?.loseContext();

    return {
      webgl2: Boolean(gl2),
      renderer: renderer || null,
      vendor: vendor || null,
      isSoftwareRenderer,
    };
  } catch {
    return { webgl2: false, renderer: null, vendor: null, isSoftwareRenderer: false };
  }
}

async function probeWebCodecs(): Promise<WebCodecsSupport> {
  const win = typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : {};
  const VideoEncoderCtor = win.VideoEncoder as
    | { isConfigSupported?: (cfg: Record<string, unknown>) => Promise<{ supported?: boolean }> }
    | undefined;
  const VideoDecoderCtor = win.VideoDecoder as
    | { isConfigSupported?: (cfg: Record<string, unknown>) => Promise<{ supported?: boolean }> }
    | undefined;
  const AudioEncoderCtor = win.AudioEncoder as
    | { isConfigSupported?: (cfg: Record<string, unknown>) => Promise<{ supported?: boolean }> }
    | undefined;

  if (!VideoEncoderCtor?.isConfigSupported && !VideoDecoderCtor?.isConfigSupported) {
    return {
      supported: false,
      h264Encode: false,
      h264HardwareEncode: false,
      vp9Encode: false,
      h264Decode: false,
      vp9Decode: false,
      hardwareDecode: false,
      aacEncode: false,
    };
  }

  const safeCheck = async (
    ctor: { isConfigSupported?: (cfg: Record<string, unknown>) => Promise<{ supported?: boolean }> } | undefined,
    cfg: Record<string, unknown>
  ): Promise<boolean> => {
    if (!ctor?.isConfigSupported) return false;
    try {
      const res = await ctor.isConfigSupported(cfg);
      return Boolean(res?.supported);
    } catch {
      return false;
    }
  };

  const [
    h264Encode,
    h264HardwareEncode,
    vp9Encode,
    h264Decode,
    vp9Decode,
    hardwareDecode,
    aacEncode,
  ] = await Promise.all([
    safeCheck(VideoEncoderCtor, {
      codec: 'avc1.42001E',
      width: 1280,
      height: 720,
      bitrate: 3_000_000,
      framerate: 30,
    }),
    safeCheck(VideoEncoderCtor, {
      codec: 'avc1.42001E',
      width: 1280,
      height: 720,
      bitrate: 3_000_000,
      framerate: 30,
      hardwareAcceleration: 'prefer-hardware',
    }),
    safeCheck(VideoEncoderCtor, {
      codec: 'vp09.00.10.08',
      width: 1280,
      height: 720,
      bitrate: 3_000_000,
      framerate: 30,
    }),
    safeCheck(VideoDecoderCtor, {
      codec: 'avc1.42001E',
      codedWidth: 1280,
      codedHeight: 720,
    }),
    safeCheck(VideoDecoderCtor, {
      codec: 'vp09.00.10.08',
      codedWidth: 1280,
      codedHeight: 720,
    }),
    safeCheck(VideoDecoderCtor, {
      codec: 'avc1.42001E',
      codedWidth: 1280,
      codedHeight: 720,
      hardwareAcceleration: 'prefer-hardware',
    }),
    safeCheck(AudioEncoderCtor, {
      codec: 'mp4a.40.2',
      sampleRate: 48000,
      numberOfChannels: 2,
      bitrate: 128000,
    }),
  ]);

  return {
    supported: true,
    h264Encode,
    h264HardwareEncode,
    vp9Encode,
    h264Decode,
    vp9Decode,
    hardwareDecode,
    aacEncode,
  };
}

function probeMediaRecorderCodecs(): { supported: boolean; codecs: string[] } {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return { supported: false, codecs: [] };
  }
  const candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=h264,opus',
    'video/webm',
  ];
  const codecs = candidates.filter((mime) => {
    try {
      return MediaRecorder.isTypeSupported(mime);
    } catch {
      return false;
    }
  });
  return { supported: codecs.length > 0, codecs };
}

async function inspectStorageEstimate(): Promise<StorageEstimateInfo> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) {
    return { quotaMB: null, usageMB: null, availableMB: null };
  }
  try {
    const est = await navigator.storage.estimate();
    const quotaMB = typeof est.quota === 'number' ? Math.round(est.quota / (1024 * 1024)) : null;
    const usageMB = typeof est.usage === 'number' ? Math.round(est.usage / (1024 * 1024)) : null;
    const availableMB =
      quotaMB !== null && usageMB !== null ? Math.max(0, quotaMB - usageMB) : null;
    return { quotaMB, usageMB, availableMB };
  } catch {
    return { quotaMB: null, usageMB: null, availableMB: null };
  }
}

/**
 * Measures real frame decode/upload latency (createImageBitmap / drawImage)
 * as a lightweight, non-blocking proxy for video frame decode + texture upload throughput.
 */
async function probeVideoDecodeThroughput(sourceCanvas: HTMLCanvasElement): Promise<number> {
  if (typeof performance === 'undefined') return 6;
  const start = performance.now();
  try {
    if (typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(sourceCanvas);
      const dst = document.createElement('canvas');
      dst.width = 640;
      dst.height = 360;
      const dCtx = dst.getContext('2d');
      dCtx?.drawImage(bmp, 0, 0, 640, 360);
      bmp.close();
    } else {
      const dst = document.createElement('canvas');
      dst.width = 640;
      dst.height = 360;
      const dCtx = dst.getContext('2d');
      dCtx?.drawImage(sourceCanvas, 0, 0, 640, 360);
    }
  } catch {
    // Graceful fallback if bitmap decode is restricted
  }
  return Math.max(0.5, Number((performance.now() - start).toFixed(2)));
}

/**
 * Lightweight, non-blocking (< 40ms) compositing + pixel + decode probe.
 * Measures real local frame draw speed without freezing the UI.
 */
async function runLightweightBenchmark(): Promise<LightweightBenchmarkResult> {
  if (typeof document === 'undefined' || typeof performance === 'undefined') {
    return { canvasFrameMs: 8, cpuComputeMs: 6, videoDecodeMs: 5, estimatedPreviewFps: 60, ranAt: Date.now() };
  }

  await new Promise<void>((resolve) => setTimeout(resolve, 0));

  const w = 320;
  const h = 180;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const frameIterations = 6;
  const t0 = performance.now();
  if (ctx) {
    for (let i = 0; i < frameIterations; i++) {
      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, `hsl(${(i * 45) % 360}, 70%, 35%)`);
      grad.addColorStop(1, '#0B0D10');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
      ctx.filter = 'contrast(1.12) saturate(1.15)';
      ctx.fillStyle = 'rgba(245, 158, 11, 0.35)';
      ctx.fillRect(i * 18, 24, 140, 90);
      ctx.filter = 'none';
      ctx.font = 'bold 20px sans-serif';
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText('FrameForge', 24, 96);
    }
  }
  const t1 = performance.now();
  const canvasFrameMs = Math.max(0.4, (t1 - t0) / frameIterations);

  const c0 = performance.now();
  let checksum = 0;
  if (ctx) {
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    for (let i = 0; i < d.length; i += 16) {
      const lum = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
      checksum += lum;
    }
  }
  const c1 = performance.now();
  const cpuComputeMs = Math.max(0.2, c1 - c0 + (checksum < 0 ? 0.01 : 0));

  const videoDecodeMs = await probeVideoDecodeThroughput(canvas);

  const scaled720pFrameMs = canvasFrameMs * 2.1 + cpuComputeMs * 0.3 + videoDecodeMs * 0.45;
  const estimatedPreviewFps = Math.max(5, Math.min(60, Math.round(1000 / Math.max(1, scaled720pFrameMs))));

  return {
    canvasFrameMs: Number(canvasFrameMs.toFixed(2)),
    cpuComputeMs: Number(cpuComputeMs.toFixed(2)),
    videoDecodeMs,
    estimatedPreviewFps,
    ranAt: Date.now(),
  };
}

export function summarizePlaybackTelemetry(samples: PlaybackPerformanceSample[]): PlaybackTelemetrySummary {
  if (samples.length === 0) {
    return {
      sampleCount: 0,
      avgFps: 0,
      avgFrameLatencyMs: 0,
      droppedFrameRatio: 0,
      sustainedDropDetected: false,
      lastUpdatedAt: null,
    };
  }

  let fpsSum = 0;
  let latSum = 0;
  let droppedTotal = 0;
  let framesTotal = 0;
  let badRecentCount = 0;

  const recentWindow = samples.slice(-5);
  for (const s of samples) {
    fpsSum += s.actualFps;
    latSum += s.frameLatencyMs;
    droppedTotal += Math.max(0, s.droppedFramesDelta);
    framesTotal += Math.max(0, s.totalFramesDelta);
  }

  for (const s of recentWindow) {
    const sampleDropRatio =
      s.totalFramesDelta > 0
        ? Math.min(1, s.droppedFramesDelta / s.totalFramesDelta)
        : s.decoderDroppedRatio;
    if (sampleDropRatio >= 0.14 || s.actualFps < s.targetFps * 0.72 || s.frameLatencyMs >= 30) {
      badRecentCount++;
    }
  }

  const ratioFromCounters = framesTotal > 0 ? Math.min(1, droppedTotal / framesTotal) : 0;
  const avgDecoderDrop =
    samples.reduce((acc, s) => acc + Math.max(0, Math.min(1, s.decoderDroppedRatio)), 0) / samples.length;

  return {
    sampleCount: samples.length,
    avgFps: Number((fpsSum / samples.length).toFixed(1)),
    avgFrameLatencyMs: Number((latSum / samples.length).toFixed(1)),
    droppedFrameRatio: Number(Math.max(ratioFromCounters, avgDecoderDrop).toFixed(3)),
    sustainedDropDetected: recentWindow.length >= 3 && badRecentCount >= 3,
    lastUpdatedAt: samples[samples.length - 1].sampledAt,
  };
}

export class DeviceCapabilityManager {
  private cachedReport: DeviceCapabilitiesReport | null = null;
  private inflightPromise: Promise<DeviceCapabilitiesReport> | null = null;
  private telemetrySamples: PlaybackPerformanceSample[] = [];
  private listeners = new Set<(report: DeviceCapabilitiesReport) => void>();
  private readonly maxTelemetrySamples = 12;

  getCachedReport(): DeviceCapabilitiesReport | null {
    return this.cachedReport;
  }

  getDeviceTier(): DeviceTier {
    if (!this.cachedReport) return 'MEDIUM';
    return this.cachedReport.deviceTier ?? classifyDeviceTier(this.cachedReport);
  }

  subscribe(listener: (report: DeviceCapabilitiesReport) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(report: DeviceCapabilitiesReport): void {
    for (const listener of this.listeners) {
      try {
        listener(report);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  /**
   * Feeds real playback FPS, frame latency, and VideoPlaybackQuality dropped-frame
   * telemetry back into capability scoring. Automatically re-evaluates device tier
   * when sustained drops or stabilization occur.
   */
  recordPlaybackSample(sample: PlaybackPerformanceSample): DeviceCapabilitiesReport | null {
    this.telemetrySamples.push(sample);
    if (this.telemetrySamples.length > this.maxTelemetrySamples) {
      this.telemetrySamples.shift();
    }

    if (!this.cachedReport) return null;

    const prevTier = this.cachedReport.deviceTier ?? classifyDeviceTier(this.cachedReport);
    const prevScore = this.cachedReport.suitabilityScore;
    const summary = summarizePlaybackTelemetry(this.telemetrySamples);

    const baseWithoutDerived: Omit<
      DeviceCapabilitiesReport,
      'suitabilityScore' | 'baselineRecommendation' | 'recommendationReasons'
    > = {
      deviceClass: this.cachedReport.deviceClass,
      isTouchDevice: this.cachedReport.isTouchDevice,
      userAgentSummary: this.cachedReport.userAgentSummary,
      hardwareConcurrency: this.cachedReport.hardwareConcurrency,
      deviceMemoryGB: this.cachedReport.deviceMemoryGB,
      jsHeapLimitMB: this.cachedReport.jsHeapLimitMB,
      storage: this.cachedReport.storage,
      gpu: this.cachedReport.gpu,
      webCodecs: this.cachedReport.webCodecs,
      mediaRecorderSupported: this.cachedReport.mediaRecorderSupported,
      mediaRecorderCodecs: this.cachedReport.mediaRecorderCodecs,
      offscreenCanvas: this.cachedReport.offscreenCanvas,
      webAudio: this.cachedReport.webAudio,
      benchmark: this.cachedReport.benchmark,
      playbackTelemetry: summary,
      detectedAt: this.cachedReport.detectedAt,
    };

    const rescored = computeLocalSuitabilityScore(baseWithoutDerived);
    const updatedReport: DeviceCapabilitiesReport = {
      ...baseWithoutDerived,
      deviceTier: rescored.deviceTier,
      suitabilityScore: rescored.score,
      baselineRecommendation: rescored.baselineRecommendation,
      recommendationReasons: rescored.reasons,
    };

    this.cachedReport = updatedReport;
    if (rescored.deviceTier !== prevTier || Math.abs(rescored.score - prevScore) >= 4) {
      this.emit(updatedReport);
    }
    return updatedReport;
  }

  resetTelemetry(): void {
    this.telemetrySamples = [];
  }

  async inspect(forceRefresh = false): Promise<DeviceCapabilitiesReport> {
    if (this.cachedReport && !forceRefresh) {
      return this.cachedReport;
    }
    if (this.inflightPromise && !forceRefresh) {
      return this.inflightPromise;
    }

    this.inflightPromise = this.runInspection();
    try {
      const report = await this.inflightPromise;
      this.cachedReport = report;
      this.emit(report);
      return report;
    } finally {
      this.inflightPromise = null;
    }
  }

  private async runInspection(): Promise<DeviceCapabilitiesReport> {
    const { deviceClass, isTouchDevice, userAgentSummary } = detectDeviceClass();
    const gpu = inspectGpuCapabilities();
    const mediaRec = probeMediaRecorderCodecs();

    const [webCodecs, storage, benchmark] = await Promise.all([
      probeWebCodecs(),
      inspectStorageEstimate(),
      runLightweightBenchmark(),
    ]);

    const navAny = typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number })
      : null;
    const perfAny = typeof performance !== 'undefined'
      ? (performance as Performance & { memory?: { jsHeapSizeLimit?: number } })
      : null;

    const hardwareConcurrency =
      typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
        ? navigator.hardwareConcurrency
        : null;
    const deviceMemoryGB =
      navAny && typeof navAny.deviceMemory === 'number' ? navAny.deviceMemory : null;
    const jsHeapLimitMB =
      perfAny?.memory?.jsHeapSizeLimit
        ? Math.round(perfAny.memory.jsHeapSizeLimit / (1024 * 1024))
        : null;

    const playbackTelemetry = summarizePlaybackTelemetry(this.telemetrySamples);

    const baseCaps = {
      deviceClass,
      isTouchDevice,
      userAgentSummary,
      hardwareConcurrency,
      deviceMemoryGB,
      jsHeapLimitMB,
      storage,
      gpu,
      webCodecs,
      mediaRecorderSupported: mediaRec.supported,
      mediaRecorderCodecs: mediaRec.codecs,
      offscreenCanvas: typeof OffscreenCanvas !== 'undefined',
      webAudio:
        typeof window !== 'undefined' &&
        (typeof AudioContext !== 'undefined' ||
          typeof (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext !== 'undefined'),
      benchmark,
      playbackTelemetry,
      detectedAt: Date.now(),
    };

    const { score, deviceTier, baselineRecommendation, reasons } = computeLocalSuitabilityScore(baseCaps);

    return {
      ...baseCaps,
      deviceTier,
      suitabilityScore: score,
      baselineRecommendation,
      recommendationReasons: reasons,
    };
  }
}

export const deviceCapabilityManager = new DeviceCapabilityManager();
