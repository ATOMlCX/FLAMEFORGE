import type { ExportSettings, ProjectData } from '../types/project';
import type {
  DeviceCapabilitiesReport,
  DeviceTier,
  FreeCloudQuotaSnapshot,
  HybridModeResolution,
  ProcessingPreference,
  ProcessingRouteDecision,
  ProcessingTaskType,
  ProjectWorkloadProfile,
  ResolvedProcessingMode,
} from '../types/hybrid';

/**
 * Classifies a device into LOW, MEDIUM, or HIGH capability tiers using real
 * hardware probes, GPU/codec support, lightweight benchmarks, and live playback
 * frame-drop measurements (never relying exclusively on deviceMemory or cores).
 */
export function classifyDeviceTier(
  caps: Pick<
    DeviceCapabilitiesReport,
    | 'deviceClass'
    | 'gpu'
    | 'webCodecs'
    | 'benchmark'
    | 'playbackTelemetry'
    | 'suitabilityScore'
    | 'deviceMemoryGB'
    | 'hardwareConcurrency'
    | 'mediaRecorderSupported'
  >
): DeviceTier {
  let tier: DeviceTier;

  const fastBenchmark =
    caps.benchmark.canvasFrameMs <= 8 &&
    caps.benchmark.cpuComputeMs <= 12 &&
    (caps.benchmark.videoDecodeMs === undefined || caps.benchmark.videoDecodeMs <= 16);
  const slowBenchmark =
    caps.benchmark.canvasFrameMs > 20 ||
    caps.benchmark.cpuComputeMs > 32 ||
    (caps.benchmark.videoDecodeMs !== undefined && caps.benchmark.videoDecodeMs > 35);

  const hasHardwareGpu =
    Boolean(caps.gpu.webgpuAvailable) ||
    caps.gpu.accelerationState === 'webgpu_available' ||
    (caps.gpu.webgl2 &&
      !caps.gpu.isSoftwareRenderer &&
      !caps.gpu.isRendererMasked &&
      caps.gpu.accelerationState !== 'hardware_acceleration_unknown' &&
      caps.gpu.accelerationState !== 'hardware_acceleration_unavailable');
  const hasHardwareVideo =
    caps.webCodecs.h264HardwareEncode ||
    Boolean(caps.webCodecs.hardwareDecode) ||
    (caps.webCodecs.supported && caps.webCodecs.h264Decode);

  if (caps.suitabilityScore >= 72 && hasHardwareGpu && fastBenchmark && caps.deviceClass !== 'mobile') {
    tier = 'HIGH';
  } else if (
    caps.suitabilityScore < 45 ||
    slowBenchmark ||
    !caps.mediaRecorderSupported ||
    (caps.deviceClass === 'mobile' && (!hasHardwareGpu || (caps.deviceMemoryGB !== null && caps.deviceMemoryGB <= 3)))
  ) {
    tier = 'LOW';
  } else if (caps.suitabilityScore >= 78 && hasHardwareVideo && !slowBenchmark) {
    tier = 'HIGH';
  } else {
    tier = 'MEDIUM';
  }

  // Dynamic downgrade when actual playback measurements show sustained frame drops or decoder overload
  const telemetry = caps.playbackTelemetry;
  if (telemetry && telemetry.sampleCount >= 3) {
    if (telemetry.sustainedDropDetected || telemetry.droppedFrameRatio >= 0.16 || telemetry.avgFrameLatencyMs >= 32) {
      if (tier === 'HIGH') tier = 'MEDIUM';
      else if (tier === 'MEDIUM') tier = 'LOW';
    }
  }

  return tier;
}

/**
 * Computes an honest 0-100 local video-processing suitability score from real
 * browser signals without relying exclusively on deviceMemory or core counts.
 */
export function computeLocalSuitabilityScore(
  caps: Omit<DeviceCapabilitiesReport, 'suitabilityScore' | 'baselineRecommendation' | 'recommendationReasons'>
): {
  score: number;
  deviceTier: DeviceTier;
  baselineRecommendation: ResolvedProcessingMode;
  reasons: string[];
} {
  const reasons: string[] = [];
  let score = 50;

  // 1. Device form factor (mobile devices default to Cloud for heavy tasks)
  if (caps.deviceClass === 'mobile') {
    score -= 32;
    reasons.push('Mobile device detected — adaptive preview and lightweight local editing prioritized.');
  } else if (caps.deviceClass === 'tablet') {
    score -= 16;
    reasons.push('Tablet form factor detected — lightweight tasks stay local while heavy renders prefer Cloud when available.');
  } else {
    score += 12;
    reasons.push('Desktop workstation class detected.');
  }

  // 2. Real lightweight canvas + CPU + video-decode micro-benchmark (primary runtime indicator)
  const frameMs = caps.benchmark.canvasFrameMs;
  const cpuMs = caps.benchmark.cpuComputeMs;
  if (frameMs <= 6 && cpuMs <= 10) {
    score += 18;
    reasons.push(`Fast local compositing benchmark (${frameMs.toFixed(1)} ms/frame).`);
  } else if (frameMs <= 14 && cpuMs <= 22) {
    score += 8;
    reasons.push(`Moderate local compositing benchmark (${frameMs.toFixed(1)} ms/frame).`);
  } else if (frameMs > 24 || cpuMs > 40) {
    score -= 22;
    reasons.push(`Slow local frame benchmark (${frameMs.toFixed(1)} ms/frame) — proxy & adaptive preview recommended.`);
  } else {
    score -= 8;
    reasons.push(`Below-average local frame speed (${frameMs.toFixed(1)} ms/frame).`);
  }

  if (typeof caps.benchmark.videoDecodeMs === 'number') {
    if (caps.benchmark.videoDecodeMs <= 10) {
      score += 5;
      reasons.push(`Responsive video frame decode probe (${caps.benchmark.videoDecodeMs.toFixed(1)} ms).`);
    } else if (caps.benchmark.videoDecodeMs > 30) {
      score -= 10;
      reasons.push(`Slow video decode probe (${caps.benchmark.videoDecodeMs.toFixed(1)} ms) — editing proxies recommended.`);
    }
  }

  // 3. Hardware video encoding / decoding / WebCodecs & MediaRecorder support
  if (caps.webCodecs.h264HardwareEncode) {
    score += 14;
    reasons.push('Hardware-accelerated H.264 WebCodecs encoding available.');
  } else if (caps.webCodecs.supported && (caps.webCodecs.h264Encode || caps.webCodecs.vp9Encode)) {
    score += 7;
    reasons.push('WebCodecs video encoding supported by browser.');
  } else if (caps.mediaRecorderSupported && caps.mediaRecorderCodecs.length > 0) {
    score += 2;
    reasons.push('Browser MediaRecorder local export available (no WebCodecs HW encoder).');
  } else {
    score -= 25;
    reasons.push('Browser lacks local video encoding APIs (WebCodecs / MediaRecorder).');
  }

  if (caps.webCodecs.hardwareDecode) {
    score += 4;
    reasons.push('Hardware video decoding supported.');
  }

  // 4. Honest GPU acceleration check (WebGPU / WebGL / Unknown / Unavailable)
  if (caps.gpu.webgpuAvailable || caps.gpu.accelerationState === 'webgpu_available') {
    score += 10;
    const desc = caps.gpu.webgpuAdapterDescription || caps.gpu.renderer;
    reasons.push(
      desc
        ? `WebGPU adapter available (${desc.slice(0, 48)}).`
        : 'WebGPU adapter available (verified via navigator.gpu.requestAdapter).'
    );
  } else if (caps.gpu.accelerationState === 'hardware_acceleration_unknown' || caps.gpu.isRendererMasked) {
    // Do not inflate or over-penalize when browser masks GPU renderer info; let live FPS refine tier
    reasons.push(
      'Hardware acceleration status is UNKNOWN (browser masked GPU details; refined dynamically via live playback FPS).'
    );
  } else if (caps.gpu.webgl2 && !caps.gpu.isSoftwareRenderer && caps.gpu.accelerationState !== 'hardware_acceleration_unavailable') {
    score += 8;
    if (caps.gpu.renderer) {
      reasons.push(`WebGL2 context available (${caps.gpu.renderer.slice(0, 48)}).`);
    } else {
      reasons.push('WebGL2 context available (hardware video acceleration depends on browser/OS).');
    }
  } else if (caps.gpu.isSoftwareRenderer || caps.gpu.accelerationState === 'hardware_acceleration_unavailable') {
    score -= 14;
    reasons.push(
      caps.gpu.isSoftwareRenderer
        ? 'Hardware acceleration unavailable (software renderer detected) — lower preview resolution and proxies recommended.'
        : 'Hardware acceleration unavailable (no WebGL/WebGPU acceleration detected).'
    );
  } else {
    score -= 8;
    reasons.push('WebGL2 GPU acceleration unavailable.');
  }

  // 5. Available memory & storage pressure (only factored when browser reports real values)
  if (caps.deviceMemoryGB !== null) {
    if (caps.deviceMemoryGB >= 8) {
      score += 6;
    } else if (caps.deviceMemoryGB <= 2) {
      score -= 18;
      reasons.push(`Low reported device memory (${caps.deviceMemoryGB} GB).`);
    } else if (caps.deviceMemoryGB <= 4) {
      score -= 8;
      reasons.push(`Limited device memory (${caps.deviceMemoryGB} GB).`);
    }
  }

  if (caps.hardwareConcurrency !== null) {
    if (caps.hardwareConcurrency >= 8) {
      score += 5;
    } else if (caps.hardwareConcurrency <= 2) {
      score -= 12;
      reasons.push(`Low CPU thread count (${caps.hardwareConcurrency} threads).`);
    }
  }

  if (caps.storage.availableMB !== null && caps.storage.availableMB < 512) {
    score -= 14;
    reasons.push(`Low browser storage headroom (${Math.round(caps.storage.availableMB)} MB free).`);
  }

  // 6. Live playback telemetry adjustment (real observed frame drops during editing)
  if (caps.playbackTelemetry && caps.playbackTelemetry.sampleCount >= 3) {
    if (caps.playbackTelemetry.sustainedDropDetected || caps.playbackTelemetry.droppedFrameRatio >= 0.16) {
      score -= 14;
      reasons.push(
        `Sustained playback frame drops observed (${Math.round(caps.playbackTelemetry.droppedFrameRatio * 100)}% dropped) — capability tier adjusted.`
      );
    } else if (caps.playbackTelemetry.droppedFrameRatio >= 0.08) {
      score -= 6;
      reasons.push(
        `Moderate playback frame drops observed (${Math.round(caps.playbackTelemetry.droppedFrameRatio * 100)}% dropped).`
      );
    }
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));

  const deviceTier = classifyDeviceTier({
    ...caps,
    suitabilityScore: clamped,
  });

  // Mobile always defaults to cloud for heavy work; capable desktops (>= 55 with local encoder) default to local.
  const canEncodeLocally =
    caps.mediaRecorderSupported && caps.mediaRecorderCodecs.length > 0;
  const baselineRecommendation: ResolvedProcessingMode =
    caps.deviceClass === 'mobile' || !canEncodeLocally || clamped < 55
      ? 'cloud'
      : 'local';

  return {
    score: clamped,
    deviceTier,
    baselineRecommendation,
    reasons,
  };
}

/**
 * Evaluates current project timeline & export complexity so weak desktops
 * automatically recommend Cloud Fallback on demanding timelines (e.g. 4K, 60fps,
 * many simultaneous video tracks, or heavy effects).
 */
export function evaluateProjectWorkload(
  project: ProjectData,
  exportSettings?: Partial<ExportSettings>
): ProjectWorkloadProfile {
  const resHeightMap: Record<string, number> = {
    '480p': 480,
    '720p': 720,
    '1080p': 1080,
    '1440p': 1440,
    '4K': 2160,
  };

  const targetHeight = exportSettings?.resolution
    ? resHeightMap[exportSettings.resolution] || project.height
    : project.height;
  const targetWidth =
    exportSettings?.resolution === '4K'
      ? Math.max(project.width, 3840)
      : exportSettings?.resolution === '1440p'
        ? Math.max(project.width, 2560)
        : project.width;
  const fps = exportSettings?.fps || project.fps || 30;

  const videoTrackIds = new Set(
    project.tracks
      .filter((t) => (t.type === 'video' || t.type === 'overlay') && t.visible)
      .map((t) => t.id)
  );
  const activeVideoTracksWithClips = new Set(
    project.clips
      .filter((c) => videoTrackIds.has(c.trackId) && (c.kind === 'video' || c.kind === 'image'))
      .map((c) => c.trackId)
  ).size;

  let activeEffectCount = 0;
  let totalDurationSec = 0;
  for (const clip of project.clips) {
    totalDurationSec = Math.max(totalDurationSec, clip.startTime + clip.duration);
    activeEffectCount += clip.effects.filter((e) => e.enabled && e.intensity > 0).length;
    if (clip.transitionIn) activeEffectCount += 0.5;
    if (clip.transitionOut) activeEffectCount += 0.5;
  }

  let complexity = 10;
  const reasons: string[] = [];

  if (targetHeight >= 2160) {
    complexity += 42;
    reasons.push('4K UHD resolution demands high encode memory & bandwidth.');
  } else if (targetHeight >= 1440) {
    complexity += 26;
    reasons.push('1440p QHD resolution increases encoding workload.');
  } else if (targetHeight >= 1080) {
    complexity += 12;
  }

  if (fps >= 60) {
    complexity += 18;
    reasons.push(`${fps} fps high-motion frame rate doubles frame processing load.`);
  } else if (fps >= 50) {
    complexity += 12;
  }

  if (activeVideoTracksWithClips >= 3) {
    complexity += 20;
    reasons.push(`${activeVideoTracksWithClips} simultaneous video/overlay tracks.`);
  } else if (activeVideoTracksWithClips === 2) {
    complexity += 8;
  }

  if (activeEffectCount >= 6) {
    complexity += 22;
    reasons.push(`${Math.round(activeEffectCount)} active effects & transitions.`);
  } else if (activeEffectCount >= 3) {
    complexity += 10;
  }

  if (totalDurationSec > 180) {
    complexity += 15;
    reasons.push(`Long timeline duration (${Math.round(totalDurationSec)}s).`);
  }

  if (exportSettings?.videoCodec === 'h265' || exportSettings?.format === 'mov') {
    complexity += 15;
    reasons.push(`${exportSettings.videoCodec === 'h265' ? 'H.265 (HEVC)' : 'MOV container'} encoding requires FFmpeg cloud worker.`);
  }

  const complexityScore = Math.max(0, Math.min(100, Math.round(complexity)));
  const exceedsWeakDesktopThreshold = complexityScore >= 52;

  return {
    maxResolutionWidth: targetWidth,
    maxResolutionHeight: targetHeight,
    fps,
    videoTrackCount: activeVideoTracksWithClips,
    totalTrackCount: project.tracks.length,
    clipCount: project.clips.length,
    activeEffectCount: Math.round(activeEffectCount),
    totalDurationSec: Number(totalDurationSec.toFixed(2)),
    complexityScore,
    exceedsWeakDesktopThreshold,
    reasons,
  };
}

/**
 * Resolves the active processing mode (LOCAL vs CLOUD) given hardware
 * capabilities, current project complexity, user preference, network state,
 * and ₹0 limited-free-cloud quota availability.
 */
export function resolveHybridProcessingMode(
  capabilities: DeviceCapabilitiesReport,
  workload: ProjectWorkloadProfile,
  preference: ProcessingPreference,
  isOnline: boolean,
  quota?: FreeCloudQuotaSnapshot | null
): HybridModeResolution {
  const reasons: string[] = [...capabilities.recommendationReasons];

  let recommendedMode: ResolvedProcessingMode = capabilities.baselineRecommendation;
  let isCloudFallbackTriggered = false;

  if (capabilities.deviceClass === 'mobile') {
    recommendedMode = 'cloud';
  } else if (recommendedMode === 'local') {
    const headroom = capabilities.suitabilityScore - workload.complexityScore;
    if (headroom < 10 || (capabilities.suitabilityScore < 72 && workload.exceedsWeakDesktopThreshold)) {
      recommendedMode = 'cloud';
      isCloudFallbackTriggered = true;
      reasons.push(
        `Project complexity (${workload.complexityScore}/100) exceeds comfortable headroom for this device (${capabilities.suitabilityScore}/100) — Limited Free Cloud recommended.`
      );
      reasons.push(...workload.reasons);
    }
  } else if (capabilities.deviceClass === 'desktop') {
    isCloudFallbackTriggered = true;
  }

  let activeMode: ResolvedProcessingMode =
    preference === 'auto' ? recommendedMode : preference;

  let isOfflineForcedLocal = false;
  if (!isOnline && activeMode === 'cloud') {
    activeMode = 'local';
    isOfflineForcedLocal = true;
    reasons.push('Device is currently offline — temporarily using Local Mode until network reconnects.');
  }

  // ₹0 Limited-Free-Cloud safeguard: when free capacity is exhausted or no free worker is active,
  // ALWAYS fall back gracefully to Local Processing. Zero paid fallback under any circumstances.
  let isQuotaFallbackLocal = false;
  let quotaNotice: string | undefined;
  if (activeMode === 'cloud' && quota && !quota.canAcceptCloudRender) {
    activeMode = 'local';
    isQuotaFallbackLocal = true;
    quotaNotice =
      quota.exhaustedReasons[0] ||
      'Free cloud render capacity is unavailable or exhausted — gracefully switched to Local Device Processing (₹0 budget, no paid fallback).';
    reasons.push(quotaNotice);
  }

  let summary: string;
  if (isOfflineForcedLocal) {
    summary = 'Local Mode (Offline Fallback)';
  } else if (isQuotaFallbackLocal) {
    summary = 'Local Mode (Free Cloud Unavailable/Exhausted — Zero Paid Fallback)';
  } else if (preference === 'local') {
    summary = 'Local Mode (Manual Override — Device Hardware)';
  } else if (preference === 'cloud') {
    summary = 'Limited Free Cloud (Manual Override · ₹0 Capped)';
  } else if (activeMode === 'local') {
    summary = 'Local Mode (Auto — Capable Device Hardware · ₹0)';
  } else if (capabilities.deviceClass === 'mobile') {
    summary = 'Limited Free Cloud (Auto — Mobile Protection · ₹0 Capped)';
  } else {
    summary = 'Limited Free Cloud Fallback (Auto — Workload Protection · ₹0 Capped)';
  }

  return {
    preference,
    activeMode,
    recommendedMode,
    isCloudFallbackTriggered,
    isOfflineForcedLocal,
    isQuotaFallbackLocal,
    quotaNotice,
    summary,
    reasons,
    requiresUploadForCloudExport: activeMode === 'cloud',
  };
}

/**
 * Per-task intelligent task router used by ProcessingOrchestrator and IntelligentProcessingScheduler.
 */
export function decideTaskRoute(
  task: ProcessingTaskType,
  resolution: HybridModeResolution,
  capabilities: DeviceCapabilitiesReport,
  exportSettings?: Partial<ExportSettings>,
  quota?: FreeCloudQuotaSnapshot | null,
  timelineDurationSec = 0
): ProcessingRouteDecision {
  switch (task) {
    case 'timeline_interaction':
      return {
        task,
        target: 'local',
        engine: 'browser-canvas',
        requiresMediaUpload: false,
        reason: 'Timeline scrubbing, trimming, and snapping always execute locally at zero latency.',
      };

    case 'basic_preview':
      return {
        task,
        target: 'local',
        engine: 'browser-canvas',
        requiresMediaUpload: false,
        reason:
          resolution.activeMode === 'cloud'
            ? 'Local adaptive preview canvas using cached editing proxies where available.'
            : 'Real-time local hardware-accelerated Canvas 2D compositing with adaptive quality.',
      };

    case 'thumbnail_generation':
      return {
        task,
        target: 'local',
        engine: typeof Worker !== 'undefined' && capabilities.offscreenCanvas ? 'browser-worker' : 'browser-canvas',
        requiresMediaUpload: false,
        reason:
          typeof Worker !== 'undefined' && capabilities.offscreenCanvas
            ? 'Generating video/image thumbnails asynchronously off the main thread in a Web Worker.'
            : 'Extracting lightweight video/image thumbnails directly in browser (zero cloud usage).',
        fallbackTarget: 'local',
      };

    case 'waveform_generation':
      return {
        task,
        target: 'local',
        engine: typeof Worker !== 'undefined' ? 'browser-worker' : 'browser-canvas',
        requiresMediaUpload: false,
        reason:
          typeof Worker !== 'undefined'
            ? 'Computing audio waveform peaks and beat markers off the main thread in a Web Worker.'
            : 'Computing audio waveform peaks locally in browser (zero cloud usage).',
      };

    case 'preview_effects':
      if (capabilities.gpu.webgl2 && capabilities.benchmark.canvasFrameMs <= 22) {
        return {
          task,
          target: 'local',
          engine: 'browser-canvas',
          requiresMediaUpload: false,
          reason: 'Device GPU/canvas speed supports real-time local preview effects.',
        };
      }
      return {
        task,
        target: 'local',
        engine: 'browser-canvas',
        requiresMediaUpload: false,
        reason: 'Using adaptive preview resolution locally to keep playback responsive.',
      };

    case 'proxy_generation':
    case 'video_transcoding': {
      const freeCloudProxyAvailable = Boolean(
        resolution.activeMode === 'cloud' && (!quota || quota.canAcceptCloudProxy)
      );
      if (quota && !quota.canAcceptCloudProxy) {
        return {
          task,
          target: 'local',
          engine: 'browser-local-encoder',
          requiresMediaUpload: false,
          quotaFallbackTriggered: true,
          reason:
            quota.exhaustedReasons[0] ||
            'Free cloud proxy quota unavailable — generating cached editing proxy locally (₹0, no paid fallback).',
        };
      }
      if (freeCloudProxyAvailable) {
        return {
          task,
          target: 'cloud',
          engine: 'cloud-ffmpeg-worker',
          requiresMediaUpload: true,
          fallbackTarget: 'local',
          reason: 'Generates a lightweight editing proxy within your ₹0 free cloud allowance (cached locally in IndexedDB).',
        };
      }
      return {
        task,
        target: 'local',
        engine: 'browser-local-encoder',
        requiresMediaUpload: false,
        reason: 'Generating cached low-resolution editing proxy locally in IndexedDB (zero cloud cost).',
      };
    }

    case 'complex_effects':
      if (resolution.activeMode === 'cloud' && (!quota || quota.canAcceptCloudRender)) {
        return {
          task,
          target: 'cloud',
          engine: 'cloud-ffmpeg-worker',
          requiresMediaUpload: true,
          fallbackTarget: 'local',
          reason: 'Routing demanding effects render to available free FFmpeg compute worker.',
        };
      }
      return {
        task,
        target: 'local',
        engine: 'browser-canvas',
        requiresMediaUpload: false,
        quotaFallbackTriggered: Boolean(resolution.preference === 'cloud' && quota && !quota.canAcceptCloudRender),
        reason: 'Processing effects locally with adaptive preview resolution to maintain UI responsiveness.',
      };

    case 'ai_analysis':
      return {
        task,
        target: 'cloud',
        engine: 'cloud-gemini-api',
        requiresMediaUpload: false,
        reason: 'AI editing and transcription run exclusively through secure backend Gemini API routes.',
      };

    case 'heavy_render':
    case 'final_export': {
      const needsCloudCodec =
        exportSettings?.videoCodec === 'h265' || exportSettings?.format === 'mov';

      const durationExceedsFreeCap = Boolean(
        quota && timelineDurationSec > 0 && timelineDurationSec > quota.jobs.maxJobDurationSec
      );
      const cloudBlockedByQuota = Boolean(
        quota && (!quota.canAcceptCloudRender || durationExceedsFreeCap)
      );

      if (cloudBlockedByQuota) {
        const quotaReason = durationExceedsFreeCap
          ? `Timeline (${Math.round(timelineDurationSec)}s) exceeds the ${quota!.jobs.maxJobDurationSec}s free-cloud render cap — automatically falling back to Local Device Render (₹0, unlimited duration).`
          : quota!.exhaustedReasons[0] ||
            'Free cloud rendering capacity is unavailable or exhausted — gracefully falling back to Local Device Render (no paid fallback).';
        return {
          task,
          target: 'local',
          engine: 'browser-local-encoder',
          requiresMediaUpload: false,
          quotaFallbackTriggered: true,
          reason: quotaReason,
        };
      }

      if (resolution.activeMode === 'cloud') {
        return {
          task,
          target: 'cloud',
          engine: 'cloud-ffmpeg-worker',
          requiresMediaUpload: true,
          reason:
            resolution.preference === 'cloud'
              ? 'Limited Free Cloud FFmpeg selected (uses 1 daily free cloud job; original media uploaded within free storage cap).'
              : 'Limited Free Cloud FFmpeg automatically selected for mobile/workload protection within ₹0 caps.',
          fallbackTarget: capabilities.mediaRecorderSupported ? 'local' : undefined,
        };
      }

      if (needsCloudCodec && resolution.preference === 'auto' && !resolution.isOfflineForcedLocal) {
        return {
          task,
          target: 'cloud',
          engine: 'cloud-ffmpeg-worker',
          requiresMediaUpload: true,
          reason: `Requested ${exportSettings?.videoCodec === 'h265' ? 'H.265' : 'MOV'} output requires native FFmpeg worker (uses 1 free daily cloud job).`,
          fallbackTarget: 'local',
        };
      }

      if (!capabilities.mediaRecorderSupported || capabilities.mediaRecorderCodecs.length === 0) {
        return {
          task,
          target: 'cloud',
          engine: 'cloud-ffmpeg-worker',
          requiresMediaUpload: true,
          reason: 'Browser does not expose local video encoder APIs — routing export to capped Free Cloud FFmpeg.',
        };
      }

      return {
        task,
        target: 'local',
        engine: 'browser-local-encoder',
        requiresMediaUpload: false,
        reason: 'Exporting locally on your device hardware using original full-resolution media (₹0 cloud cost).',
        fallbackTarget: quota?.canAcceptCloudRender === false ? undefined : 'cloud',
      };
    }
  }
}
