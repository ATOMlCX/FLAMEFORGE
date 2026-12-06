import type {
  AdaptivePreviewSetting,
  AdaptivePreviewState,
  PlaybackPerformanceSample,
  ResolvedPreviewResolution,
} from '../types/hybrid';

export const PREVIEW_RESOLUTION_LADDER: readonly ResolvedPreviewResolution[] = [
  '360p',
  '480p',
  '540p',
  '720p',
] as const;

export const DEFAULT_MOBILE_PREVIEW_TARGET: ResolvedPreviewResolution = '720p';

export interface AdaptivePreviewConfig {
  targetResolution: ResolvedPreviewResolution;
  downgradeConsecutiveWindows: number;
  upgradeConsecutiveWindows: number;
  downgradeCooldownMs: number;
  upgradeCooldownMs: number;
  maxAcceptableDropRatio: number;
  maxAcceptableFrameLatencyMs: number;
  minAcceptableFpsRatio: number;
  upgradeMaxDropRatio: number;
  upgradeMaxFrameLatencyMs: number;
  upgradeMinFpsRatio: number;
}

export const DEFAULT_ADAPTIVE_PREVIEW_CONFIG: AdaptivePreviewConfig = {
  targetResolution: DEFAULT_MOBILE_PREVIEW_TARGET,
  downgradeConsecutiveWindows: 2,
  upgradeConsecutiveWindows: 5,
  downgradeCooldownMs: 3000,
  upgradeCooldownMs: 6500,
  maxAcceptableDropRatio: 0.10,
  maxAcceptableFrameLatencyMs: 28,
  minAcceptableFpsRatio: 0.75,
  upgradeMaxDropRatio: 0.02,
  upgradeMaxFrameLatencyMs: 14,
  upgradeMinFpsRatio: 0.90,
};

export function isFixedResolutionSetting(
  setting: AdaptivePreviewSetting
): setting is ResolvedPreviewResolution {
  return setting === '360p' || setting === '480p' || setting === '540p' || setting === '720p';
}

export function createInitialAdaptivePreviewState(
  setting: AdaptivePreviewSetting = 'adaptive',
  targetResolution: ResolvedPreviewResolution = DEFAULT_MOBILE_PREVIEW_TARGET
): AdaptivePreviewState {
  const fixed = isFixedResolutionSetting(setting);
  return {
    setting,
    activeResolution: fixed ? setting : targetResolution,
    targetResolution,
    isAdaptive: !fixed,
    lastSwitchAt: 0,
    consecutiveDegradedWindows: 0,
    consecutiveStableWindows: 0,
    lastReason: fixed
      ? `Manual preview quality locked to ${setting}.`
      : `Adaptive preview active (target ${targetResolution}).`,
    lastSample: null,
  };
}

/**
 * Pure hysteresis state transition for adaptive preview quality.
 * Monitors dropped frames, actual playback FPS, decoder drop ratio, and frame render latency.
 * Steps down when performance degrades and recovers gradually once sustained stability returns.
 */
export function evaluateAdaptivePreviewSample(
  state: AdaptivePreviewState,
  sample: PlaybackPerformanceSample,
  config: AdaptivePreviewConfig = DEFAULT_ADAPTIVE_PREVIEW_CONFIG
): AdaptivePreviewState {
  if (!state.isAdaptive || isFixedResolutionSetting(state.setting)) {
    return {
      ...state,
      lastSample: sample,
    };
  }

  const now = sample.sampledAt;
  const counterDropRatio =
    sample.totalFramesDelta > 0
      ? Math.min(1, Math.max(0, sample.droppedFramesDelta / sample.totalFramesDelta))
      : 0;
  const effectiveDropRatio = Math.max(counterDropRatio, Math.max(0, Math.min(1, sample.decoderDroppedRatio)));
  const safeTargetFps = Math.max(12, sample.targetFps || 30);
  const fpsRatio = sample.actualFps / safeTargetFps;

  const isDegraded =
    effectiveDropRatio > config.maxAcceptableDropRatio ||
    fpsRatio < config.minAcceptableFpsRatio ||
    sample.frameLatencyMs > config.maxAcceptableFrameLatencyMs;

  const isStable =
    !isDegraded &&
    effectiveDropRatio <= config.upgradeMaxDropRatio &&
    fpsRatio >= config.upgradeMinFpsRatio &&
    sample.frameLatencyMs <= config.upgradeMaxFrameLatencyMs;

  let consecutiveDegraded = isDegraded ? state.consecutiveDegradedWindows + 1 : 0;
  let consecutiveStable = isStable ? state.consecutiveStableWindows + 1 : 0;
  let activeResolution = state.activeResolution;
  let lastSwitchAt = state.lastSwitchAt;
  let lastReason = state.lastReason;

  const currentIdx = PREVIEW_RESOLUTION_LADDER.indexOf(state.activeResolution);
  const targetIdx = PREVIEW_RESOLUTION_LADDER.indexOf(state.targetResolution);

  // Downgrade path (fast protection with hysteresis so brief spikes never thrash)
  if (
    consecutiveDegraded >= config.downgradeConsecutiveWindows &&
    currentIdx > 0 &&
    (lastSwitchAt === 0 || now - lastSwitchAt >= config.downgradeCooldownMs)
  ) {
    activeResolution = PREVIEW_RESOLUTION_LADDER[currentIdx - 1];
    lastSwitchAt = now;
    consecutiveDegraded = 0;
    consecutiveStable = 0;

    const causes: string[] = [];
    if (effectiveDropRatio > config.maxAcceptableDropRatio) {
      causes.push(`${Math.round(effectiveDropRatio * 100)}% dropped frames`);
    }
    if (fpsRatio < config.minAcceptableFpsRatio) {
      causes.push(`${sample.actualFps.toFixed(0)}/${safeTargetFps} fps`);
    }
    if (sample.frameLatencyMs > config.maxAcceptableFrameLatencyMs) {
      causes.push(`${sample.frameLatencyMs.toFixed(1)}ms frame latency`);
    }
    lastReason = `Stepped down to ${activeResolution} (${causes.join(', ')}) to keep playback responsive.`;
  }
  // Upgrade path (slower recovery with longer cooldown + stability count to prevent oscillation)
  else if (
    consecutiveStable >= config.upgradeConsecutiveWindows &&
    currentIdx < targetIdx &&
    (lastSwitchAt === 0 || now - lastSwitchAt >= config.upgradeCooldownMs)
  ) {
    activeResolution = PREVIEW_RESOLUTION_LADDER[currentIdx + 1];
    lastSwitchAt = now;
    consecutiveDegraded = 0;
    consecutiveStable = 0;
    lastReason = `Performance stabilized (${sample.actualFps.toFixed(0)} fps, ${sample.frameLatencyMs.toFixed(1)}ms) — stepped up to ${activeResolution}.`;
  }

  return {
    ...state,
    activeResolution,
    lastSwitchAt,
    consecutiveDegradedWindows: consecutiveDegraded,
    consecutiveStableWindows: consecutiveStable,
    lastReason,
    lastSample: sample,
  };
}

export class AdaptivePreviewController {
  private state: AdaptivePreviewState;
  private config: AdaptivePreviewConfig;

  constructor(
    initialSetting: AdaptivePreviewSetting = 'adaptive',
    config?: Partial<AdaptivePreviewConfig>
  ) {
    this.config = { ...DEFAULT_ADAPTIVE_PREVIEW_CONFIG, ...config };
    this.state = createInitialAdaptivePreviewState(initialSetting, this.config.targetResolution);
  }

  getState(): AdaptivePreviewState {
    return this.state;
  }

  setSetting(setting: AdaptivePreviewSetting): AdaptivePreviewState {
    if (isFixedResolutionSetting(setting)) {
      this.state = {
        ...this.state,
        setting,
        activeResolution: setting,
        isAdaptive: false,
        consecutiveDegradedWindows: 0,
        consecutiveStableWindows: 0,
        lastReason: `Manual preview quality set to ${setting}.`,
      };
    } else {
      this.state = {
        ...this.state,
        setting: 'adaptive',
        activeResolution: this.config.targetResolution,
        targetResolution: this.config.targetResolution,
        isAdaptive: true,
        lastSwitchAt: 0,
        consecutiveDegradedWindows: 0,
        consecutiveStableWindows: 0,
        lastReason: `Adaptive preview enabled (target ${this.config.targetResolution}).`,
      };
    }
    return this.state;
  }

  recordSample(sample: PlaybackPerformanceSample): AdaptivePreviewState {
    this.state = evaluateAdaptivePreviewSample(this.state, sample, this.config);
    return this.state;
  }
}
