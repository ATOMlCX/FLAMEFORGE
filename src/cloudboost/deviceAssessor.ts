/**
 * FrameForge CloudBoost — Smart Device Performance Assessment & Low-Performance Detector
 *
 * Evaluates hardware concurrency, memory, WebGL/GPU, WebCodecs, video decode speed,
 * live preview FPS, timeline responsiveness, memory pressure, project complexity
 * (simultaneous video/audio tracks, active effects & transitions), and network conditions.
 */

import type { ProjectData } from '../types/project';
import type { DeviceCapabilitiesReport, ProjectWorkloadProfile } from '../types/hybrid';
import type {
  CloudBoostDevicePerformanceLabel,
  DeviceAssessmentSummary,
  MemoryPressureSummary,
  NetworkConditionSummary,
} from './types';

interface NavigatorWithConnection extends Navigator {
  connection?: {
    effectiveType?: string;
    downlink?: number;
    rtt?: number;
    saveData?: boolean;
  };
}

interface PerformanceWithMemory extends Performance {
  memory?: {
    usedJSHeapSize?: number;
    jsHeapSizeLimit?: number;
  };
}

export function readNetworkConditionSummary(isOnlineOverride?: boolean): NetworkConditionSummary {
  const online =
    typeof isOnlineOverride === 'boolean'
      ? isOnlineOverride
      : typeof navigator !== 'undefined'
        ? navigator.onLine
        : true;

  const navConn =
    typeof navigator !== 'undefined' ? (navigator as NavigatorWithConnection).connection : undefined;

  const rawType = navConn?.effectiveType;
  const effectiveType: NetworkConditionSummary['effectiveType'] =
    rawType === '4g' || rawType === '3g' || rawType === '2g' || rawType === 'slow-2g'
      ? rawType
      : 'unknown';

  const downlinkMbps = typeof navConn?.downlink === 'number' ? Number(navConn.downlink.toFixed(2)) : null;
  const rttMs = typeof navConn?.rtt === 'number' ? Math.round(navConn.rtt) : null;
  const saveData = Boolean(navConn?.saveData);

  const isSlowOrUnstable =
    !online ||
    saveData ||
    effectiveType === '2g' ||
    effectiveType === 'slow-2g' ||
    effectiveType === '3g' ||
    (downlinkMbps !== null && downlinkMbps < 2.0) ||
    (rttMs !== null && rttMs > 300);

  return {
    online,
    effectiveType,
    downlinkMbps,
    rttMs,
    saveData,
    isSlowOrUnstable,
  };
}

export function readMemoryPressureSummary(): MemoryPressureSummary {
  const perfMem =
    typeof performance !== 'undefined' ? (performance as PerformanceWithMemory).memory : undefined;

  if (!perfMem || typeof perfMem.usedJSHeapSize !== 'number' || typeof perfMem.jsHeapSizeLimit !== 'number' || perfMem.jsHeapSizeLimit <= 0) {
    return {
      usedHeapMB: null,
      heapLimitMB: null,
      usageRatio: null,
      underPressure: false,
    };
  }

  const usedHeapMB = Math.round(perfMem.usedJSHeapSize / (1024 * 1024));
  const heapLimitMB = Math.round(perfMem.jsHeapSizeLimit / (1024 * 1024));
  const usageRatio = Number((perfMem.usedJSHeapSize / perfMem.jsHeapSizeLimit).toFixed(3));

  return {
    usedHeapMB,
    heapLimitMB,
    usageRatio,
    underPressure: usageRatio >= 0.78,
  };
}

export function countSimultaneousAudioTracks(project: ProjectData): number {
  const audioTrackIds = new Set(
    project.tracks.filter((t) => t.type === 'audio' && !t.muted).map((t) => t.id)
  );
  return new Set(
    project.clips
      .filter((c) => audioTrackIds.has(c.trackId) || (c.kind === 'video' && !c.audio.muted))
      .map((c) => c.trackId)
  ).size;
}

/**
 * Classifies overall device capability into the 4 user-facing CloudBoost tiers:
 * - High performance
 * - Medium performance
 * - Low performance
 * - Unknown capability
 */
export function assessDeviceForCloudBoost(input: {
  capabilities: DeviceCapabilitiesReport | null;
  workload: ProjectWorkloadProfile;
  project: ProjectData;
  network?: NetworkConditionSummary;
  memoryPressure?: MemoryPressureSummary;
  timelineResponsivenessMs?: number | null;
}): DeviceAssessmentSummary {
  const network = input.network ?? readNetworkConditionSummary();
  const memoryPressure = input.memoryPressure ?? readMemoryPressureSummary();
  const simultaneousAudioTracks = countSimultaneousAudioTracks(input.project);
  const timelineResponsivenessMs = input.timelineResponsivenessMs ?? null;

  if (!input.capabilities) {
    return {
      label: 'Unknown capability',
      suitabilityScore: null,
      shouldRecommendCloudBoost: false,
      reasons: ['Hardware capability probe has not completed yet — running safely in Local Mode.'],
      network,
      memoryPressure,
      timelineResponsivenessMs,
      projectComplexityScore: input.workload.complexityScore,
      simultaneousVideoTracks: input.workload.videoTrackCount,
      simultaneousAudioTracks,
      activeEffectsAndTransitions: input.workload.activeEffectCount,
      evaluatedAt: Date.now(),
    };
  }

  const caps = input.capabilities;
  const reasons: string[] = [...caps.recommendationReasons];

  const lacksCoreSignals =
    caps.hardwareConcurrency === null &&
    caps.deviceMemoryGB === null &&
    !caps.gpu.renderer &&
    !caps.gpu.webgpuAvailable &&
    (caps.gpu.accelerationState === 'hardware_acceleration_unknown' || caps.benchmark.canvasFrameMs === 0);

  let label: CloudBoostDevicePerformanceLabel;
  if (lacksCoreSignals) {
    label = 'Unknown capability';
  } else if (caps.deviceTier === 'HIGH' && !memoryPressure.underPressure) {
    label = 'High performance';
  } else if (
    caps.deviceTier === 'LOW' ||
    memoryPressure.underPressure ||
    (timelineResponsivenessMs !== null && timelineResponsivenessMs > 55)
  ) {
    label = 'Low performance';
  } else {
    label = 'Medium performance';
  }

  if (memoryPressure.underPressure && memoryPressure.usageRatio !== null) {
    reasons.push(
      `Browser memory usage is high (${Math.round(memoryPressure.usageRatio * 100)}% of heap limit).`
    );
  }
  if (timelineResponsivenessMs !== null && timelineResponsivenessMs > 45) {
    reasons.push(`Timeline interaction latency measured at ${Math.round(timelineResponsivenessMs)} ms.`);
  }
  if (network.isSlowOrUnstable) {
    reasons.push(
      network.online
        ? `Slow or metered network detected (${network.effectiveType}) — local and cached proxy modes prioritized.`
        : 'Device is offline — local editing and cached proxies remain fully available.'
    );
  }

  const playbackStruggling = Boolean(
    caps.playbackTelemetry &&
      caps.playbackTelemetry.sampleCount >= 3 &&
      (caps.playbackTelemetry.sustainedDropDetected ||
        caps.playbackTelemetry.droppedFrameRatio >= 0.16 ||
        caps.playbackTelemetry.avgFrameLatencyMs >= 32)
  );

  const complexTimelineForDevice =
    (label === 'Low performance' && (input.workload.clipCount > 0 || input.workload.complexityScore >= 25)) ||
    (label === 'Medium performance' && input.workload.complexityScore >= 52) ||
    input.workload.videoTrackCount >= 3 ||
    input.workload.activeEffectCount >= 5;

  const shouldRecommendCloudBoost =
    label === 'Low performance' || playbackStruggling || complexTimelineForDevice;

  return {
    label,
    suitabilityScore: caps.suitabilityScore,
    shouldRecommendCloudBoost,
    reasons: reasons.slice(0, 8),
    network,
    memoryPressure,
    timelineResponsivenessMs,
    projectComplexityScore: input.workload.complexityScore,
    simultaneousVideoTracks: input.workload.videoTrackCount,
    simultaneousAudioTracks,
    activeEffectsAndTransitions: input.workload.activeEffectCount,
    evaluatedAt: Date.now(),
  };
}

/**
 * Determines whether the non-intrusive Low-Performance CloudBoost notification
 * should be surfaced (never repeatedly interrupting users).
 */
export function shouldTriggerLowPerformanceWarning(input: {
  assessment: DeviceAssessmentSummary;
  hasConnectedCloudBoost: boolean;
  dismissedForever: boolean;
  snoozedUntil: number;
  nowMs?: number;
  sustainedPlaybackDrops?: boolean;
}): { trigger: boolean; reason: string } {
  const now = input.nowMs ?? Date.now();
  if (input.dismissedForever || input.hasConnectedCloudBoost || now < input.snoozedUntil) {
    return { trigger: false, reason: '' };
  }

  if (input.sustainedPlaybackDrops) {
    return {
      trigger: true,
      reason: 'Sustained preview frame drops detected during playback.',
    };
  }

  if (input.assessment.memoryPressure.underPressure) {
    return {
      trigger: true,
      reason: 'High browser memory pressure detected on this project.',
    };
  }

  if (
    input.assessment.label === 'Low performance' &&
    (input.assessment.projectComplexityScore >= 38 ||
      input.assessment.simultaneousVideoTracks >= 2 ||
      input.assessment.activeEffectsAndTransitions >= 3)
  ) {
    return {
      trigger: true,
      reason: `Device capability (${input.assessment.label}) is strained by current timeline complexity (${input.assessment.projectComplexityScore}/100).`,
    };
  }

  if (
    input.assessment.label === 'Medium performance' &&
    input.assessment.projectComplexityScore >= 68
  ) {
    return {
      trigger: true,
      reason: `Demanding multi-layer/high-res project (${input.assessment.projectComplexityScore}/100 complexity).`,
    };
  }

  return { trigger: false, reason: '' };
}
