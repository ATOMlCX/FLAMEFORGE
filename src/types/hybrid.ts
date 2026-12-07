export type ProcessingPreference = 'auto' | 'local' | 'cloud';
export type ResolvedProcessingMode = 'local' | 'cloud';
export type DeviceClass = 'desktop' | 'tablet' | 'mobile';
export type DeviceTier = 'LOW' | 'MEDIUM' | 'HIGH';
export type TaskWeightClass = 'LIGHT' | 'MEDIUM' | 'HEAVY';

export type AdaptivePreviewSetting = 'adaptive' | '360p' | '480p' | '540p' | '720p';
export type ResolvedPreviewResolution = '360p' | '480p' | '540p' | '720p';

export type ProcessingTaskType =
  | 'timeline_interaction'
  | 'basic_preview'
  | 'thumbnail_generation'
  | 'waveform_generation'
  | 'preview_effects'
  | 'video_transcoding'
  | 'proxy_generation'
  | 'complex_effects'
  | 'heavy_render'
  | 'final_export'
  | 'ai_analysis';

export type ProcessingEngineId =
  | 'browser-canvas'
  | 'browser-worker'
  | 'browser-local-encoder'
  | 'cloud-ffmpeg-worker'
  | 'cloud-gemini-api';

export interface WebCodecsSupport {
  supported: boolean;
  h264Encode: boolean;
  h264HardwareEncode: boolean;
  vp9Encode: boolean;
  h264Decode: boolean;
  aacEncode: boolean;
  vp9Decode?: boolean;
  hardwareDecode?: boolean;
}

export interface GpuInfo {
  webgl2: boolean;
  webglAvailable?: boolean;
  webgpuAvailable?: boolean;
  webgpuAdapterDescription?: string | null;
  renderer: string | null;
  vendor: string | null;
  isSoftwareRenderer: boolean;
  isRendererMasked?: boolean;
  accelerationState?:
    | 'webgpu_available'
    | 'webgl_available'
    | 'hardware_acceleration_unknown'
    | 'hardware_acceleration_unavailable';
  accelerationLabel?: string;
  caveatNote?: string;
}

export interface LightweightBenchmarkResult {
  canvasFrameMs: number;
  cpuComputeMs: number;
  videoDecodeMs?: number;
  estimatedPreviewFps: number;
  ranAt: number;
}

export interface PlaybackPerformanceSample {
  actualFps: number;
  targetFps: number;
  frameLatencyMs: number;
  droppedFramesDelta: number;
  totalFramesDelta: number;
  decoderDroppedRatio: number; // 0..1
  sampledAt: number;
}

export interface PlaybackTelemetrySummary {
  sampleCount: number;
  avgFps: number;
  avgFrameLatencyMs: number;
  droppedFrameRatio: number; // 0..1
  sustainedDropDetected: boolean;
  lastUpdatedAt: number | null;
}

export interface StorageEstimateInfo {
  quotaMB: number | null;
  usageMB: number | null;
  availableMB: number | null;
}

export interface DeviceCapabilitiesReport {
  deviceClass: DeviceClass;
  deviceTier?: DeviceTier;
  isTouchDevice: boolean;
  userAgentSummary: string;
  hardwareConcurrency: number | null;
  deviceMemoryGB: number | null;
  jsHeapLimitMB: number | null;
  storage: StorageEstimateInfo;
  gpu: GpuInfo;
  webCodecs: WebCodecsSupport;
  mediaRecorderSupported: boolean;
  mediaRecorderCodecs: string[];
  offscreenCanvas: boolean;
  webAudio: boolean;
  benchmark: LightweightBenchmarkResult;
  playbackTelemetry?: PlaybackTelemetrySummary;
  suitabilityScore: number; // 0..100 honest composite hardware score
  baselineRecommendation: ResolvedProcessingMode;
  recommendationReasons: string[];
  detectedAt: number;
}

export interface ProjectWorkloadProfile {
  maxResolutionWidth: number;
  maxResolutionHeight: number;
  fps: number;
  videoTrackCount: number;
  totalTrackCount: number;
  clipCount: number;
  activeEffectCount: number;
  totalDurationSec: number;
  complexityScore: number; // 0..100
  exceedsWeakDesktopThreshold: boolean;
  reasons: string[];
}

export interface HybridModeResolution {
  preference: ProcessingPreference;
  activeMode: ResolvedProcessingMode;
  recommendedMode: ResolvedProcessingMode;
  isCloudFallbackTriggered: boolean;
  isOfflineForcedLocal: boolean;
  isQuotaFallbackLocal: boolean;
  quotaNotice?: string;
  summary: string;
  reasons: string[];
  requiresUploadForCloudExport: boolean;
}

export interface ProcessingRouteDecision {
  task: ProcessingTaskType;
  target: ResolvedProcessingMode;
  engine: ProcessingEngineId;
  requiresMediaUpload: boolean;
  reason: string;
  fallbackTarget?: ResolvedProcessingMode;
  quotaFallbackTriggered?: boolean;
}

export interface ScheduledTaskDecision extends ProcessingRouteDecision {
  weightClass: TaskWeightClass;
  deviceTier: DeviceTier;
  executionLocation: 'local-main' | 'local-worker' | 'free-cloud' | 'cloud-ai';
  cloudAvailableForTask: boolean;
  cloudStatusNote: string;
}

export interface AdaptivePreviewState {
  setting: AdaptivePreviewSetting;
  activeResolution: ResolvedPreviewResolution;
  targetResolution: ResolvedPreviewResolution;
  isAdaptive: boolean;
  lastSwitchAt: number;
  consecutiveDegradedWindows: number;
  consecutiveStableWindows: number;
  lastReason: string;
  lastSample: PlaybackPerformanceSample | null;
}

export type ProxyGenerationState = 'idle' | 'queued' | 'generating' | 'ready' | 'skipped' | 'error';

export interface ProxyAssetStatus {
  mediaId: string;
  state: ProxyGenerationState;
  progress: number; // 0..100
  resolution?: ResolvedPreviewResolution;
  source?: 'local-indexeddb-cache' | 'local-transcode' | 'free-cloud-ffmpeg';
  sizeBytes?: number;
  sourceFingerprint?: string;
  reason?: string;
  updatedAt: number;
}

export interface BackgroundTaskProgress {
  id: string;
  label: string;
  taskType: ProcessingTaskType;
  location: 'local-worker' | 'local-main' | 'free-cloud';
  progress: number; // 0..100
  status: 'running' | 'completed' | 'failed';
  updatedAt: number;
}

export type OrchestratedJobStatus =
  | 'queued'
  | 'uploading'
  | 'processing'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface OrchestratedJob {
  id: string;
  task: ProcessingTaskType;
  target: ResolvedProcessingMode;
  engine: ProcessingEngineId;
  status: OrchestratedJobStatus;
  progress: number;
  stage: string;
  startedAt: number;
  updatedAt: number;
  retryCount: number;
  canRetry: boolean;
  error?: string;
  downloadUrl?: string;
  fileName?: string;
  fileSizeBytes?: number;
  uploadBytesSent?: number;
  uploadBytesTotal?: number;
  verifiedMeta?: {
    width: number;
    height: number;
    fps: number;
    duration: number;
    videoCodec: string;
    audioCodec?: string;
    verificationMethod: 'ffprobe' | 'browser-media-verify';
  };
  exportPipeline?: 'webcodecs-mp4' | 'mediarecorder' | 'cloud-ffmpeg';
  measuredFps?: number;
  etaSeconds?: number;
  exportMetrics?: {
    pipeline: 'webcodecs-mp4' | 'mediarecorder';
    label: string;
    totalTimeMs: number;
    renderedFrames: number;
    avgRenderFps: number;
    encodeSpeedMultiplier: number;
    outputBytes: number;
    peakHeapMB: number | null;
    codecLabel: string;
  };
  notice?: string;
  quotaFallbackTriggered?: boolean;
}

export type { FreeCloudQuotaSnapshot } from '../engine/freeCloudPolicy';
