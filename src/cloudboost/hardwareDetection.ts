/**
 * FrameForge CloudBoost — Real Browser GPU, WebGL, WebGPU, WebCodecs & Video Decoder Detection
 *
 * Design rules:
 * - Never assume `typeof document !== 'undefined'` implies GPU availability.
 * - Validate WebGL via actual context creation (`failIfMajorPerformanceCaveat` + renderer inspection)
 *   and release the context immediately via `WEBGL_lose_context`.
 * - Detect WebGPU ONLY when `navigator.gpu` exists AND `requestAdapter()` resolves a usable adapter.
 * - Distinguish explicitly between:
 *     1. `WebGPU available`
 *     2. `WebGL available`
 *     3. `Hardware acceleration unknown`
 *     4. `Hardware acceleration unavailable`
 * - Never assume WebGL guarantees hardware acceleration when renderer info is masked or caveat-limited.
 * - Detect WebCodecs and VideoDecoder hardware decode support separately.
 * - Handle missing browser APIs gracefully across Android, desktop browsers, Tauri, and Node tests.
 */

export type GpuAccelerationState =
  | 'webgpu_available'
  | 'webgl_available'
  | 'hardware_acceleration_unknown'
  | 'hardware_acceleration_unavailable';

export const GPU_ACCELERATION_LABELS: Record<GpuAccelerationState, string> = {
  webgpu_available: 'WebGPU available',
  webgl_available: 'WebGL available',
  hardware_acceleration_unknown: 'Hardware acceleration unknown',
  hardware_acceleration_unavailable: 'Hardware acceleration unavailable',
};

export interface WebGlProbeResult {
  webglAvailable: boolean;
  webgl2Available: boolean;
  passedPerformanceCaveat: boolean;
  renderer: string | null;
  vendor: string | null;
  isSoftwareRenderer: boolean;
  isRendererMasked: boolean;
  apiUnavailable: boolean;
}

export interface WebGpuProbeResult {
  apiPresent: boolean;
  webgpuAvailable: boolean;
  isFallbackAdapter: boolean;
  adapterDescription: string | null;
}

export interface VideoDecoderProbeResult {
  webCodecsAvailable: boolean;
  videoDecoderSupported: boolean;
  videoEncoderSupported: boolean;
  h264Decode: boolean;
  vp9Decode: boolean;
  hardwareVideoDecodeSupported: boolean;
  h264Encode: boolean;
  h264HardwareEncode: boolean;
  vp9Encode: boolean;
  aacEncode: boolean;
}

export interface BrowserHardwareDetectionReport {
  accelerationState: GpuAccelerationState;
  accelerationLabel: string;
  gpuAvailable: boolean;
  hardwareAccelerationConfirmed: boolean;
  isUnknown: boolean;
  webglAvailable: boolean;
  webgl2Available: boolean;
  webgpuAvailable: boolean;
  webgpuAdapterDescription: string | null;
  renderer: string | null;
  vendor: string | null;
  isSoftwareRenderer: boolean;
  isRendererMasked: boolean;
  webCodecs: VideoDecoderProbeResult;
  gpuLabel: string;
  caveatNote: string;
  probedAt: number;
}

interface WebGpuAdapterLike {
  isFallbackAdapter?: boolean;
  info?: {
    vendor?: string;
    architecture?: string;
    device?: string;
    description?: string;
  };
  requestAdapterInfo?: () => Promise<{
    vendor?: string;
    architecture?: string;
    device?: string;
    description?: string;
  }>;
}

interface NavigatorWithGpu {
  gpu?: {
    requestAdapter?: (options?: { powerPreference?: 'high-performance' | 'low-power' }) => Promise<WebGpuAdapterLike | null>;
  };
}

export interface HardwareProbeEnvironment {
  document?: Pick<Document, 'createElement'> | null;
  navigator?: NavigatorWithGpu | null;
  window?: Record<string, unknown> | null;
}

const SOFTWARE_RENDERER_PATTERN =
  /swiftshader|llvmpipe|softpipe|lavapipe|software|mesa offscreen|basic render|microsoft basic|subzero|google swiftshader/i;

const MASKED_RENDERER_PATTERN =
  /^(webkit webgl|mozilla|webgl|webgl 2\.0|angle|unknown|masked|generic)$/i;

function safeLoseContext(gl: WebGLRenderingContext | WebGL2RenderingContext): void {
  try {
    const ext = gl.getExtension('WEBGL_lose_context') as { loseContext?: () => void } | null;
    ext?.loseContext?.();
  } catch {
    // Ignore context cleanup errors in sandboxed/headless environments
  }
}

/**
 * Inspects real WebGL2/WebGL context creation with `failIfMajorPerformanceCaveat`
 * to distinguish software fallbacks and masked renderers from confirmed GPU renderers.
 */
export function detectWebGlContext(env?: HardwareProbeEnvironment): WebGlProbeResult {
  const doc = env && 'document' in env ? env.document : typeof document !== 'undefined' ? document : null;
  if (!doc || typeof doc.createElement !== 'function') {
    return {
      webglAvailable: false,
      webgl2Available: false,
      passedPerformanceCaveat: false,
      renderer: null,
      vendor: null,
      isSoftwareRenderer: false,
      isRendererMasked: false,
      apiUnavailable: true,
    };
  }

  try {
    const canvas = doc.createElement('canvas') as HTMLCanvasElement | null;
    if (!canvas || typeof canvas.getContext !== 'function') {
      return {
        webglAvailable: false,
        webgl2Available: false,
        passedPerformanceCaveat: false,
        renderer: null,
        vendor: null,
        isSoftwareRenderer: false,
        isRendererMasked: false,
        apiUnavailable: true,
      };
    }

    const strictOpts: WebGLContextAttributes = {
      failIfMajorPerformanceCaveat: true,
      powerPreference: 'high-performance',
    };

    let gl2 = canvas.getContext('webgl2', strictOpts) as WebGL2RenderingContext | null;
    let gl: WebGLRenderingContext | WebGL2RenderingContext | null =
      gl2 || (canvas.getContext('webgl', strictOpts) as WebGLRenderingContext | null);
    let passedPerformanceCaveat = Boolean(gl);

    if (!gl) {
      // Fallback probe without failIfMajorPerformanceCaveat to detect software-only WebGL
      gl2 = canvas.getContext('webgl2') as WebGL2RenderingContext | null;
      gl = gl2 || (canvas.getContext('webgl') as WebGLRenderingContext | null);
      passedPerformanceCaveat = false;
    }

    if (!gl) {
      return {
        webglAvailable: false,
        webgl2Available: false,
        passedPerformanceCaveat: false,
        renderer: null,
        vendor: null,
        isSoftwareRenderer: false,
        isRendererMasked: false,
        apiUnavailable: false,
      };
    }

    let renderer = '';
    let vendor = '';
    let hasUnmaskedInfo = false;
    try {
      const debugInfo = gl.getExtension('WEBGL_debug_renderer_info') as {
        UNMASKED_RENDERER_WEBGL: number;
        UNMASKED_VENDOR_WEBGL: number;
      } | null;
      if (debugInfo) {
        renderer = String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || '').trim();
        vendor = String(gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) || '').trim();
        hasUnmaskedInfo = renderer.length > 0;
      } else {
        renderer = String(gl.getParameter(gl.RENDERER) || '').trim();
        vendor = String(gl.getParameter(gl.VENDOR) || '').trim();
      }
    } catch {
      renderer = '';
      vendor = '';
    } finally {
      safeLoseContext(gl);
    }

    const isSoftwareRenderer =
      !passedPerformanceCaveat || SOFTWARE_RENDERER_PATTERN.test(renderer);
    const isRendererMasked =
      !isSoftwareRenderer &&
      (!hasUnmaskedInfo || renderer.length === 0 || MASKED_RENDERER_PATTERN.test(renderer));

    return {
      webglAvailable: true,
      webgl2Available: Boolean(gl2),
      passedPerformanceCaveat,
      renderer: renderer || null,
      vendor: vendor || null,
      isSoftwareRenderer,
      isRendererMasked,
      apiUnavailable: false,
    };
  } catch {
    return {
      webglAvailable: false,
      webgl2Available: false,
      passedPerformanceCaveat: false,
      renderer: null,
      vendor: null,
      isSoftwareRenderer: false,
      isRendererMasked: false,
      apiUnavailable: true,
    };
  }
}

/**
 * Detects WebGPU ONLY when `navigator.gpu` exists AND `requestAdapter()` resolves a usable adapter.
 * Explicitly checks `isFallbackAdapter` so software fallback adapters are not misreported as hardware GPUs.
 */
export async function detectWebGpuAdapter(env?: HardwareProbeEnvironment): Promise<WebGpuProbeResult> {
  const nav =
    env && 'navigator' in env
      ? env.navigator
      : typeof navigator !== 'undefined'
        ? (navigator as unknown as NavigatorWithGpu)
        : null;

  if (!nav?.gpu || typeof nav.gpu.requestAdapter !== 'function') {
    return {
      apiPresent: false,
      webgpuAvailable: false,
      isFallbackAdapter: false,
      adapterDescription: null,
    };
  }

  try {
    const adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      return {
        apiPresent: true,
        webgpuAvailable: false,
        isFallbackAdapter: false,
        adapterDescription: null,
      };
    }

    let descParts: string[] = [];
    const info =
      adapter.info ??
      (typeof adapter.requestAdapterInfo === 'function'
        ? await adapter.requestAdapterInfo().catch(() => undefined)
        : undefined);
    if (info) {
      if (info.vendor) descParts.push(info.vendor);
      if (info.device) descParts.push(info.device);
      else if (info.description) descParts.push(info.description);
      else if (info.architecture) descParts.push(info.architecture);
    }
    const adapterDescription = descParts.filter(Boolean).join(' ').trim() || null;
    const isFallbackAdapter =
      Boolean(adapter.isFallbackAdapter) ||
      Boolean(adapterDescription && SOFTWARE_RENDERER_PATTERN.test(adapterDescription));

    return {
      apiPresent: true,
      webgpuAvailable: !isFallbackAdapter,
      isFallbackAdapter,
      adapterDescription,
    };
  } catch {
    return {
      apiPresent: true,
      webgpuAvailable: false,
      isFallbackAdapter: false,
      adapterDescription: null,
    };
  }
}

/**
 * Separately probes WebCodecs VideoDecoder / VideoEncoder / AudioEncoder support
 * and hardware decode/encode hints.
 */
export async function detectVideoDecoderSupport(
  env?: HardwareProbeEnvironment
): Promise<VideoDecoderProbeResult> {
  const win =
    env && 'window' in env
      ? env.window || {}
      : typeof window !== 'undefined'
        ? (window as unknown as Record<string, unknown>)
        : {};

  type CodecCtor = {
    isConfigSupported?: (cfg: Record<string, unknown>) => Promise<{ supported?: boolean }>;
  };

  const VideoEncoderCtor = win.VideoEncoder as CodecCtor | undefined;
  const VideoDecoderCtor = win.VideoDecoder as CodecCtor | undefined;
  const AudioEncoderCtor = win.AudioEncoder as CodecCtor | undefined;

  const hasEncoder = Boolean(VideoEncoderCtor?.isConfigSupported);
  const hasDecoder = Boolean(VideoDecoderCtor?.isConfigSupported);

  if (!hasEncoder && !hasDecoder) {
    return {
      webCodecsAvailable: false,
      videoDecoderSupported: false,
      videoEncoderSupported: false,
      h264Decode: false,
      vp9Decode: false,
      hardwareVideoDecodeSupported: false,
      h264Encode: false,
      h264HardwareEncode: false,
      vp9Encode: false,
      aacEncode: false,
    };
  }

  const safeCheck = async (
    ctor: CodecCtor | undefined,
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
    hardwareVideoDecodeSupported,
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
    webCodecsAvailable: true,
    videoDecoderSupported: h264Decode || vp9Decode,
    videoEncoderSupported: h264Encode || vp9Encode,
    h264Decode,
    vp9Decode,
    hardwareVideoDecodeSupported,
    h264Encode,
    h264HardwareEncode,
    vp9Encode,
    aacEncode,
  };
}

/**
 * Full honest browser GPU + WebCodecs hardware probe.
 * Returns an explicit UNKNOWN state whenever hardware capability cannot be verified.
 */
export async function detectBrowserHardwareCapabilities(
  env?: HardwareProbeEnvironment
): Promise<BrowserHardwareDetectionReport> {
  const webgl = detectWebGlContext(env);
  const [webgpu, webCodecs] = await Promise.all([
    detectWebGpuAdapter(env),
    detectVideoDecoderSupport(env),
  ]);

  let accelerationState: GpuAccelerationState;
  let gpuAvailable = false;
  let hardwareAccelerationConfirmed = false;
  let gpuLabel: string;
  let caveatNote: string;

  if (webgpu.webgpuAvailable) {
    accelerationState = 'webgpu_available';
    gpuAvailable = true;
    hardwareAccelerationConfirmed = true;
    const gpuDesc = webgpu.adapterDescription || webgl.renderer || 'Verified WebGPU adapter';
    gpuLabel = `WebGPU available (${gpuDesc})`;
    caveatNote =
      'Usable WebGPU adapter resolved via navigator.gpu.requestAdapter(). Real editing throughput is continuously refined by live preview FPS and dropped-frame telemetry.';
  } else if (webgl.apiUnavailable && !webgpu.apiPresent) {
    accelerationState = 'hardware_acceleration_unknown';
    gpuAvailable = false;
    hardwareAccelerationConfirmed = false;
    gpuLabel = 'UNKNOWN — Hardware acceleration could not be verified in this runtime';
    caveatNote =
      'Browser GPU probing APIs (Canvas WebGL / WebGPU) are unavailable in this environment; hardware acceleration status is explicitly UNKNOWN.';
  } else if (webgl.webglAvailable && !webgl.isSoftwareRenderer && !webgl.isRendererMasked) {
    accelerationState = 'webgl_available';
    gpuAvailable = true;
    hardwareAccelerationConfirmed = true;
    gpuLabel = `${webgl.webgl2Available ? 'WebGL2' : 'WebGL'} available (${webgl.renderer})`;
    caveatNote =
      'WebGL context passed failIfMajorPerformanceCaveat with a non-software renderer, though WebGL alone does not guarantee dedicated hardware video encoding. Refined using real playback FPS telemetry.';
  } else if (webgl.webglAvailable && !webgl.isSoftwareRenderer && webgl.isRendererMasked) {
    accelerationState = 'hardware_acceleration_unknown';
    gpuAvailable = false;
    hardwareAccelerationConfirmed = false;
    gpuLabel = `UNKNOWN — ${webgl.webgl2Available ? 'WebGL2' : 'WebGL'} present, but browser masked GPU renderer info`;
    caveatNote =
      'A WebGL context exists, but this browser hides GPU renderer details. Because WebGL alone does not prove hardware acceleration, status is reported as UNKNOWN until verified by live playback FPS.';
  } else {
    accelerationState = 'hardware_acceleration_unavailable';
    gpuAvailable = false;
    hardwareAccelerationConfirmed = false;
    gpuLabel = webgl.isSoftwareRenderer
      ? `Hardware acceleration unavailable (software renderer: ${webgl.renderer || 'fallback'})`
      : webgpu.isFallbackAdapter
        ? 'Hardware acceleration unavailable (WebGPU fallback adapter only)'
        : 'Hardware acceleration unavailable (no WebGL or WebGPU adapter detected)';
    caveatNote =
      'No hardware-accelerated WebGL or WebGPU adapter was detected. FrameForge will use adaptive preview resolution and cached proxies to keep the timeline responsive.';
  }

  return {
    accelerationState,
    accelerationLabel: GPU_ACCELERATION_LABELS[accelerationState],
    gpuAvailable,
    hardwareAccelerationConfirmed,
    isUnknown: accelerationState === 'hardware_acceleration_unknown',
    webglAvailable: webgl.webglAvailable,
    webgl2Available: webgl.webgl2Available,
    webgpuAvailable: webgpu.webgpuAvailable,
    webgpuAdapterDescription: webgpu.adapterDescription,
    renderer: webgl.renderer,
    vendor: webgl.vendor,
    isSoftwareRenderer: webgl.isSoftwareRenderer,
    isRendererMasked: webgl.isRendererMasked,
    webCodecs,
    gpuLabel,
    caveatNote,
    probedAt: Date.now(),
  };
}
