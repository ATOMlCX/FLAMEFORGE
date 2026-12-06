import type { ExportSettings } from '../types/project';
import type {
  DeviceCapabilitiesReport,
  DeviceTier,
  FreeCloudQuotaSnapshot,
  HybridModeResolution,
  ProcessingPreference,
  ProcessingTaskType,
  ProjectWorkloadProfile,
  ScheduledTaskDecision,
  TaskWeightClass,
} from '../types/hybrid';
import { classifyDeviceTier, decideTaskRoute, resolveHybridProcessingMode } from './hybridDecision';

/**
 * Classifies every video editing operation into LIGHT, MEDIUM, or HEAVY weight tiers.
 */
export function classifyTaskWeight(task: ProcessingTaskType): TaskWeightClass {
  switch (task) {
    case 'timeline_interaction':
    case 'basic_preview':
      return 'LIGHT';

    case 'thumbnail_generation':
    case 'waveform_generation':
    case 'preview_effects':
      return 'MEDIUM';

    case 'video_transcoding':
    case 'proxy_generation':
    case 'complex_effects':
    case 'ai_analysis':
    case 'heavy_render':
    case 'final_export':
      return 'HEAVY';
  }
}

export interface ScheduleTaskInput {
  task: ProcessingTaskType;
  capabilities: DeviceCapabilitiesReport;
  workload: ProjectWorkloadProfile;
  preference: ProcessingPreference;
  isOnline: boolean;
  quota?: FreeCloudQuotaSnapshot | null;
  exportSettings?: Partial<ExportSettings>;
  timelineDurationSec?: number;
  workerSupported?: boolean;
}

/**
 * Evaluates whether a genuine free compute provider (NOT the Cloudflare Workers coordinator)
 * is configured and currently available to accept a heavy media task.
 */
export function isFreeCloudComputeAvailableForTask(
  task: ProcessingTaskType,
  isOnline: boolean,
  quota?: FreeCloudQuotaSnapshot | null
): { available: boolean; note: string } {
  if (task === 'ai_analysis') {
    return isOnline
      ? { available: true, note: 'Gemini AI backend route available.' }
      : { available: false, note: 'Device is offline — AI analysis requires network access.' };
  }

  if (!isOnline) {
    return {
      available: false,
      note: 'Offline — cloud compute unavailable; using safe local processing.',
    };
  }

  if (!quota) {
    return {
      available: false,
      note: 'Cloud compute availability not confirmed yet — defaulting safely to local processing.',
    };
  }

  // Strictly distinguish Cloudflare Workers job coordinator (KV metadata only) from actual FFmpeg compute
  const coordinatorNote = quota.adapters.coordinator.configured
    ? 'Cloudflare Worker coordinates job metadata only (never runs FFmpeg). '
    : '';

  const hasRenderWorker = quota.adapters.renderWorker.available;

  if (task === 'proxy_generation' || task === 'video_transcoding') {
    if (quota.canAcceptCloudProxy && hasRenderWorker) {
      return {
        available: true,
        note: `${coordinatorNote}Capped ₹0 server FFmpeg worker available (${quota.jobs.remainingToday}/${quota.jobs.dailyLimit} free jobs left today).`,
      };
    }
    return {
      available: false,
      note: `${coordinatorNote}${quota.exhaustedReasons[0] || 'No free cloud transcode capacity available — using local IndexedDB proxy pipeline.'}`,
    };
  }

  if (quota.canAcceptCloudRender && hasRenderWorker) {
    return {
      available: true,
      note: `${coordinatorNote}Capped ₹0 server FFmpeg worker available (${quota.jobs.remainingToday}/${quota.jobs.dailyLimit} free jobs left today).`,
    };
  }

  return {
    available: false,
    note: `${coordinatorNote}${quota.exhaustedReasons[0] || 'No free cloud FFmpeg compute available — safely using Local Device Render (₹0 budget, no paid fallback).'}`,
  };
}

/**
 * Pure task scheduling engine that coordinates AUTO / LOCAL / CLOUD overrides,
 * keeps LIGHT tasks instant & local, runs MEDIUM tasks off-main-thread where supported,
 * and routes HEAVY tasks locally unless a genuine free cloud provider is available and beneficial.
 */
export function scheduleProcessingTask(input: ScheduleTaskInput): ScheduledTaskDecision {
  const {
    task,
    capabilities,
    workload,
    preference,
    isOnline,
    quota = null,
    exportSettings,
    timelineDurationSec = 0,
    workerSupported = typeof Worker !== 'undefined',
  } = input;

  const weightClass = classifyTaskWeight(task);
  const deviceTier: DeviceTier = capabilities.deviceTier ?? classifyDeviceTier(capabilities);
  const cloudCheck = isFreeCloudComputeAvailableForTask(task, isOnline, quota);

  // LIGHT tasks NEVER go to cloud and NEVER wait on uploads
  if (weightClass === 'LIGHT') {
    return {
      task,
      weightClass,
      deviceTier,
      target: 'local',
      engine: 'browser-canvas',
      executionLocation: 'local-main',
      requiresMediaUpload: false,
      cloudAvailableForTask: false,
      cloudStatusNote: 'Interactive editing tasks always execute locally for zero-latency responsiveness.',
      reason:
        task === 'timeline_interaction'
          ? 'Timeline scrubbing, trimming, and snapping always run locally on the device.'
          : 'Adaptive preview playback renders locally using cached editing proxies when beneficial.',
    };
  }

  // MEDIUM tasks run locally on Web Workers where supported so the main UI thread stays fluid
  if (weightClass === 'MEDIUM') {
    const useWorker =
      workerSupported &&
      (task === 'waveform_generation' || (task === 'thumbnail_generation' && capabilities.offscreenCanvas));
    return {
      task,
      weightClass,
      deviceTier,
      target: 'local',
      engine: useWorker ? 'browser-worker' : 'browser-canvas',
      executionLocation: useWorker ? 'local-worker' : 'local-main',
      requiresMediaUpload: false,
      cloudAvailableForTask: false,
      cloudStatusNote: 'Processed locally off-main-thread to keep UI responsive and preserve ₹0 cloud quotas.',
      reason:
        task === 'waveform_generation'
          ? useWorker
            ? 'Audio waveform & beat extraction runs asynchronously in a dedicated Web Worker.'
            : 'Audio waveform & beat extraction runs locally in browser.'
          : task === 'thumbnail_generation'
            ? useWorker
              ? 'Video/image thumbnail generation runs asynchronously via OffscreenCanvas Web Worker.'
              : 'Video/image thumbnail extraction runs locally without cloud upload.'
            : 'Preview effects composite locally with adaptive resolution protection.',
    };
  }

  // AI analysis runs on backend Gemini API when online
  if (task === 'ai_analysis') {
    return {
      task,
      weightClass,
      deviceTier,
      target: 'cloud',
      engine: 'cloud-gemini-api',
      executionLocation: 'cloud-ai',
      requiresMediaUpload: false,
      cloudAvailableForTask: cloudCheck.available,
      cloudStatusNote: cloudCheck.note,
      reason: cloudCheck.available
        ? 'AI assistant & analysis run through secure backend Gemini API routes.'
        : 'AI assistant requires an internet connection; local timeline editing remains fully available.',
    };
  }

  // HEAVY tasks (video transcoding, proxy generation, complex effects, heavy render, final export)
  const resolution: HybridModeResolution = resolveHybridProcessingMode(
    capabilities,
    workload,
    preference,
    isOnline,
    quota
  );

  // If user selected CLOUD override or AUTO wants cloud, verify genuine free compute exists
  const baseRoute = decideTaskRoute(
    task,
    resolution,
    capabilities,
    exportSettings,
    quota,
    timelineDurationSec
  );

  // Guard: never route heavy tasks to cloud if no genuine free compute provider is configured/available
  if (baseRoute.target === 'cloud' && !cloudCheck.available) {
    const canFallbackLocally = capabilities.mediaRecorderSupported || task !== 'final_export';
    return {
      ...baseRoute,
      weightClass,
      deviceTier,
      target: 'local',
      engine: task === 'complex_effects' ? 'browser-canvas' : 'browser-local-encoder',
      executionLocation: 'local-main',
      requiresMediaUpload: false,
      quotaFallbackTriggered: true,
      cloudAvailableForTask: false,
      cloudStatusNote: cloudCheck.note,
      reason: canFallbackLocally
        ? `Cloud processing unavailable (${cloudCheck.note}) — safely executing on local device (₹0 budget).`
        : `Cloud processing unavailable (${cloudCheck.note}) and browser lacks local encoder APIs.`,
    };
  }

  return {
    ...baseRoute,
    weightClass,
    deviceTier,
    executionLocation: baseRoute.target === 'cloud' ? 'free-cloud' : 'local-main',
    cloudAvailableForTask: cloudCheck.available,
    cloudStatusNote: cloudCheck.note,
  };
}

export class IntelligentProcessingScheduler {
  classifyWeight(task: ProcessingTaskType): TaskWeightClass {
    return classifyTaskWeight(task);
  }

  schedule(input: ScheduleTaskInput): ScheduledTaskDecision {
    return scheduleProcessingTask(input);
  }
}

export const intelligentScheduler = new IntelligentProcessingScheduler();
