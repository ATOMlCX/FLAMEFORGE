import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyDeviceTier,
  computeLocalSuitabilityScore,
  evaluateProjectWorkload,
} from './hybridDecision';
import { summarizePlaybackTelemetry } from './deviceCapabilityManager';
import {
  classifyTaskWeight,
  scheduleProcessingTask,
} from './intelligentScheduler';
import {
  AdaptivePreviewController,
  DEFAULT_MOBILE_PREVIEW_TARGET,
} from './adaptivePreview';
import {
  computeMediaFingerprint,
  isProxyCacheValid,
  shouldGenerateProxyForAsset,
} from './proxyManager';
import { PreviewFrameCache } from './frameCache';
import {
  createInitialProject,
  getPreviewDimensionsForResolution,
  normalizePreviewQuality,
} from '../types/project';
import {
  DEFAULT_FREE_CLOUD_LIMITS,
  evaluateFreeCloudQuota,
  type CloudAdapterStatuses,
} from './freeCloudPolicy';
import type { DeviceCapabilitiesReport, PlaybackPerformanceSample } from '../types/hybrid';

function buildCaps(overrides: Partial<DeviceCapabilitiesReport> = {}): DeviceCapabilitiesReport {
  const base: Omit<
    DeviceCapabilitiesReport,
    'suitabilityScore' | 'baselineRecommendation' | 'recommendationReasons'
  > = {
    deviceClass: 'desktop',
    isTouchDevice: false,
    userAgentSummary: 'Chrome on Linux',
    hardwareConcurrency: 12,
    deviceMemoryGB: 16,
    jsHeapLimitMB: 4096,
    storage: { quotaMB: 20000, usageMB: 200, availableMB: 19800 },
    gpu: { webgl2: true, renderer: 'ANGLE (NVIDIA RTX 4070)', vendor: 'NVIDIA', isSoftwareRenderer: false },
    webCodecs: {
      supported: true,
      h264Encode: true,
      h264HardwareEncode: true,
      vp9Encode: true,
      h264Decode: true,
      vp9Decode: true,
      hardwareDecode: true,
      aacEncode: true,
    },
    mediaRecorderSupported: true,
    mediaRecorderCodecs: ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/webm;codecs=vp9,opus'],
    offscreenCanvas: true,
    webAudio: true,
    benchmark: { canvasFrameMs: 3.2, cpuComputeMs: 4.1, videoDecodeMs: 4.5, estimatedPreviewFps: 60, ranAt: Date.now() },
    detectedAt: Date.now(),
    ...overrides,
  };
  const scored = computeLocalSuitabilityScore(base);
  return {
    ...base,
    deviceTier: scored.deviceTier,
    suitabilityScore: scored.score,
    baselineRecommendation: scored.baselineRecommendation,
    recommendationReasons: scored.reasons,
  };
}

function makeQuota(overrides?: Partial<CloudAdapterStatuses>) {
  const adapters: CloudAdapterStatuses = {
    coordinator: {
      provider: 'cloudflare-workers-free',
      configured: true,
      active: true,
      role: 'Metadata/KV job coordination only (never FFmpeg)',
      limitsSummary: '10ms CPU / 100k req/day',
    },
    storage: {
      provider: 'local-workspace-storage',
      configured: false,
      active: true,
      role: 'Local workspace storage',
      supportsRendering: false,
      requiresCardWarning: false,
    },
    renderWorker: {
      provider: 'local-browser-only',
      configured: false,
      available: false,
      role: 'Local browser hardware only',
    },
    ...overrides,
  };
  return evaluateFreeCloudQuota(
    {
      periodDayKey: '2026-12-05',
      periodMonthKey: '2026-12',
      dailyJobsUsed: 0,
      activeConcurrentJobs: 0,
      storageUsedBytes: 0,
      storageFileCount: 0,
      coordRequestsToday: 12,
      classAOpsMonth: 0,
      classBOpsMonth: 0,
    },
    DEFAULT_FREE_CLOUD_LIMITS,
    adapters
  );
}

test('DeviceCapabilityManager: classifies LOW, MEDIUM, HIGH tiers and downgrades on sustained frame drops', () => {
  const highDesktop = buildCaps();
  assert.equal(highDesktop.deviceTier, 'HIGH');

  const lowMobile = buildCaps({
    deviceClass: 'mobile',
    isTouchDevice: true,
    hardwareConcurrency: 4,
    deviceMemoryGB: 2,
    gpu: { webgl2: false, renderer: 'Software SwiftShader', vendor: 'Google', isSoftwareRenderer: true },
    webCodecs: {
      supported: false,
      h264Encode: false,
      h264HardwareEncode: false,
      vp9Encode: false,
      h264Decode: false,
      aacEncode: false,
    },
    benchmark: { canvasFrameMs: 28, cpuComputeMs: 42, videoDecodeMs: 40, estimatedPreviewFps: 14, ranAt: Date.now() },
  });
  assert.equal(lowMobile.deviceTier, 'LOW');

  const midTablet = buildCaps({
    deviceClass: 'tablet',
    isTouchDevice: true,
    hardwareConcurrency: 6,
    deviceMemoryGB: 4,
    benchmark: { canvasFrameMs: 11, cpuComputeMs: 15, videoDecodeMs: 14, estimatedPreviewFps: 36, ranAt: Date.now() },
  });
  assert.equal(midTablet.deviceTier, 'MEDIUM');

  // Sustained playback frame drops dynamically downgrade HIGH -> MEDIUM
  const badSamples: PlaybackPerformanceSample[] = [1, 2, 3, 4].map((i) => ({
    actualFps: 16,
    targetFps: 30,
    frameLatencyMs: 36,
    droppedFramesDelta: 8,
    totalFramesDelta: 30,
    decoderDroppedRatio: 0.27,
    sampledAt: 1000 * i,
  }));
  const telemetry = summarizePlaybackTelemetry(badSamples);
  assert.equal(telemetry.sustainedDropDetected, true);

  const downgradedTier = classifyDeviceTier({
    ...highDesktop,
    playbackTelemetry: telemetry,
  });
  assert.equal(downgradedTier, 'MEDIUM');
});

test('IntelligentProcessingScheduler: classifies LIGHT/MEDIUM/HEAVY and never treats Cloudflare Coordinator as render engine', () => {
  assert.equal(classifyTaskWeight('timeline_interaction'), 'LIGHT');
  assert.equal(classifyTaskWeight('basic_preview'), 'LIGHT');
  assert.equal(classifyTaskWeight('thumbnail_generation'), 'MEDIUM');
  assert.equal(classifyTaskWeight('waveform_generation'), 'MEDIUM');
  assert.equal(classifyTaskWeight('preview_effects'), 'MEDIUM');
  assert.equal(classifyTaskWeight('proxy_generation'), 'HEAVY');
  assert.equal(classifyTaskWeight('video_transcoding'), 'HEAVY');
  assert.equal(classifyTaskWeight('complex_effects'), 'HEAVY');
  assert.equal(classifyTaskWeight('final_export'), 'HEAVY');
  assert.equal(classifyTaskWeight('ai_analysis'), 'HEAVY');

  const proj = createInitialProject('Scheduler Test');
  const workload = evaluateProjectWorkload(proj);
  const mobileCaps = buildCaps({
    deviceClass: 'mobile',
    deviceMemoryGB: 3,
    benchmark: { canvasFrameMs: 15, cpuComputeMs: 20, videoDecodeMs: 18, estimatedPreviewFps: 28, ranAt: Date.now() },
  });

  // Coordinator is active (Cloudflare Workers Free), but NO external free render compute is available
  const coordinatorOnlyQuota = makeQuota({
    renderWorker: {
      provider: 'local-browser-only',
      configured: false,
      available: false,
      role: 'No external free FFmpeg worker',
    },
  });

  // LIGHT task stays strictly local even with CLOUD preference
  const lightDecision = scheduleProcessingTask({
    task: 'timeline_interaction',
    capabilities: mobileCaps,
    workload,
    preference: 'cloud',
    isOnline: true,
    quota: coordinatorOnlyQuota,
  });
  assert.equal(lightDecision.target, 'local');
  assert.equal(lightDecision.executionLocation, 'local-main');

  // MEDIUM task uses Web Worker off-main-thread when supported
  const mediumDecision = scheduleProcessingTask({
    task: 'waveform_generation',
    capabilities: mobileCaps,
    workload,
    preference: 'auto',
    isOnline: true,
    quota: coordinatorOnlyQuota,
    workerSupported: true,
  });
  assert.equal(mediumDecision.target, 'local');
  assert.equal(mediumDecision.executionLocation, 'local-worker');

  // HEAVY export with Cloudflare Coordinator ONLY (no render worker) safely falls back to local
  const heavyDecision = scheduleProcessingTask({
    task: 'final_export',
    capabilities: mobileCaps,
    workload,
    preference: 'cloud',
    isOnline: true,
    quota: coordinatorOnlyQuota,
  });
  assert.equal(heavyDecision.target, 'local');
  assert.equal(heavyDecision.cloudAvailableForTask, false);
  assert.match(heavyDecision.cloudStatusNote, /never runs FFmpeg/i);

  // When a genuine free compute worker IS configured & available, CLOUD override uses it
  const freeComputeQuota = makeQuota({
    renderWorker: {
      provider: 'local-ffmpeg-capped',
      configured: true,
      available: true,
      role: 'Capped free FFmpeg compute',
    },
  });
  const cloudEnabledDecision = scheduleProcessingTask({
    task: 'final_export',
    capabilities: mobileCaps,
    workload,
    preference: 'cloud',
    isOnline: true,
    quota: freeComputeQuota,
  });
  assert.equal(cloudEnabledDecision.target, 'cloud');
  assert.equal(cloudEnabledDecision.executionLocation, 'free-cloud');
});

test('AdaptivePreviewController: hysteresis prevents oscillation, steps down on drops, recovers on stability', () => {
  const controller = new AdaptivePreviewController('adaptive');
  assert.equal(controller.getState().activeResolution, DEFAULT_MOBILE_PREVIEW_TARGET);
  assert.equal(controller.getState().activeResolution, '720p');

  // Single degraded spike should NOT immediately switch (hysteresis = 2 consecutive windows)
  controller.recordSample({
    actualFps: 18,
    targetFps: 30,
    frameLatencyMs: 34,
    droppedFramesDelta: 6,
    totalFramesDelta: 30,
    decoderDroppedRatio: 0.2,
    sampledAt: 1000,
  });
  assert.equal(controller.getState().activeResolution, '720p');

  // Second consecutive degraded window triggers step down 720p -> 540p
  controller.recordSample({
    actualFps: 17,
    targetFps: 30,
    frameLatencyMs: 36,
    droppedFramesDelta: 7,
    totalFramesDelta: 30,
    decoderDroppedRatio: 0.23,
    sampledAt: 2000,
  });
  assert.equal(controller.getState().activeResolution, '540p');

  // Immediate degraded samples within 3000ms cooldown must NOT double-drop immediately
  controller.recordSample({
    actualFps: 16,
    targetFps: 30,
    frameLatencyMs: 38,
    droppedFramesDelta: 8,
    totalFramesDelta: 30,
    decoderDroppedRatio: 0.25,
    sampledAt: 3000,
  });
  controller.recordSample({
    actualFps: 16,
    targetFps: 30,
    frameLatencyMs: 38,
    droppedFramesDelta: 8,
    totalFramesDelta: 30,
    decoderDroppedRatio: 0.25,
    sampledAt: 4000,
  });
  assert.equal(controller.getState().activeResolution, '540p');

  // After cooldown passes (>= 5000ms), continued degradation steps down 540p -> 480p
  controller.recordSample({
    actualFps: 15,
    targetFps: 30,
    frameLatencyMs: 40,
    droppedFramesDelta: 9,
    totalFramesDelta: 30,
    decoderDroppedRatio: 0.3,
    sampledAt: 5500,
  });
  assert.equal(controller.getState().activeResolution, '480p');

  // Sustained stability (5 consecutive clean windows + >= 6500ms cooldown) steps up 480p -> 540p
  const stableTimes = [8000, 9000, 10000, 11000, 12500];
  for (const t of stableTimes) {
    controller.recordSample({
      actualFps: 30,
      targetFps: 30,
      frameLatencyMs: 8,
      droppedFramesDelta: 0,
      totalFramesDelta: 30,
      decoderDroppedRatio: 0,
      sampledAt: t,
    });
  }
  assert.equal(controller.getState().activeResolution, '540p');

  // Manual quality lock disables adaptive changes
  controller.setSetting('360p');
  assert.equal(controller.getState().activeResolution, '360p');
  assert.equal(controller.getState().isAdaptive, false);
  controller.recordSample({
    actualFps: 30,
    targetFps: 30,
    frameLatencyMs: 5,
    droppedFramesDelta: 0,
    totalFramesDelta: 30,
    decoderDroppedRatio: 0,
    sampledAt: 30000,
  });
  assert.equal(controller.getState().activeResolution, '360p');

  // Legacy previewQuality migration + dimension calculation
  assert.equal(normalizePreviewQuality('quarter'), '360p');
  assert.equal(normalizePreviewQuality('half'), '540p');
  assert.equal(normalizePreviewQuality('full'), '720p');
  assert.deepEqual(getPreviewDimensionsForResolution(1920, 1080, '720p'), { width: 1280, height: 720 });
  assert.deepEqual(getPreviewDimensionsForResolution(1080, 1920, '480p'), { width: 480, height: 854 });
});

test('ProxyMediaManager: computes deterministic fingerprints, invalidates stale caches, and decides proxy benefit', () => {
  const fp1 = computeMediaFingerprint({
    name: 'clip.mp4',
    size: 18_000_000,
    width: 1920,
    height: 1080,
    duration: 12.4,
    mimeType: 'video/mp4',
  });
  const fp2 = computeMediaFingerprint({
    name: 'clip.mp4',
    size: 18_000_001,
    width: 1920,
    height: 1080,
    duration: 12.4,
    mimeType: 'video/mp4',
  });
  assert.equal(isProxyCacheValid(fp1, fp1), true);
  assert.equal(isProxyCacheValid(fp1, fp2), false);

  const lowRec = shouldGenerateProxyForAsset(
    { type: 'video', width: 1280, height: 720, size: 5_000_000, duration: 8 },
    'LOW',
    'mobile'
  );
  assert.equal(lowRec.needed, true);
  assert.equal(lowRec.targetResolution, '360p');

  const highDesktop1080 = shouldGenerateProxyForAsset(
    { type: 'video', width: 1920, height: 1080, size: 10_000_000, duration: 8 },
    'HIGH',
    'desktop'
  );
  assert.equal(highDesktop1080.needed, false);

  const highDesktop4k = shouldGenerateProxyForAsset(
    { type: 'video', width: 3840, height: 2160, size: 65_000_000, duration: 10 },
    'HIGH',
    'desktop'
  );
  assert.equal(highDesktop4k.needed, true);
  assert.equal(highDesktop4k.targetResolution, '480p');

  const audioSkip = shouldGenerateProxyForAsset(
    { type: 'audio', width: 0, height: 0, size: 8_000_000, duration: 60 },
    'LOW',
    'mobile'
  );
  assert.equal(audioSkip.needed, false);
});

test('PreviewFrameCache: enforces bounded LRU eviction and closes evicted/disposed resources cleanly', () => {
  const closed: string[] = [];
  const makeFrame = (id: string) => ({
    id,
    close: () => closed.push(id),
  });

  const cache = new PreviewFrameCache<{ id: string; close: () => void }>(4);
  cache.set('f1', makeFrame('f1'));
  cache.set('f2', makeFrame('f2'));
  cache.set('f3', makeFrame('f3'));
  cache.set('f4', makeFrame('f4'));

  // Touch f1 so f2 becomes least recently used
  assert.equal(cache.get('f1')?.id, 'f1');

  // Inserting f5 should evict & close f2
  cache.set('f5', makeFrame('f5'));
  assert.deepEqual(closed, ['f2']);
  assert.equal(cache.size, 4);

  // Dispose closes all remaining frames cleanly
  cache.dispose();
  assert.equal(cache.size, 0);
  assert.equal(closed.length, 5);
});
