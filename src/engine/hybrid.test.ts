import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeLocalSuitabilityScore,
  decideTaskRoute,
  evaluateProjectWorkload,
  resolveHybridProcessingMode,
} from './hybridDecision';
import {
  createDefaultAudio,
  createDefaultColorGrade,
  createDefaultSpeed,
  createDefaultTransform,
  createInitialProject,
} from '../types/project';
import type { DeviceCapabilitiesReport } from '../types/hybrid';

function makeCapReport(overrides: Partial<DeviceCapabilitiesReport>): DeviceCapabilitiesReport {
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
      aacEncode: true,
    },
    mediaRecorderSupported: true,
    mediaRecorderCodecs: ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/webm;codecs=vp9,opus'],
    offscreenCanvas: true,
    webAudio: true,
    benchmark: { canvasFrameMs: 3.1, cpuComputeMs: 4.5, estimatedPreviewFps: 60, ranAt: Date.now() },
    detectedAt: Date.now(),
    ...overrides,
  };
  const scored = computeLocalSuitabilityScore(base);
  return {
    ...base,
    suitabilityScore: scored.score,
    baselineRecommendation: scored.baselineRecommendation,
    recommendationReasons: scored.reasons,
  };
}

test('hybridDecision: capable desktop defaults to LOCAL mode with zero cloud upload for export', () => {
  const desktopCaps = makeCapReport({});
  const proj = createInitialProject('Desktop Test');
  const workload = evaluateProjectWorkload(proj, { resolution: '1080p', fps: 30, format: 'mp4', videoCodec: 'h264' });
  const resolution = resolveHybridProcessingMode(desktopCaps, workload, 'auto', true);

  assert.equal(desktopCaps.baselineRecommendation, 'local');
  assert.ok(desktopCaps.suitabilityScore >= 80, `Expected high score, got ${desktopCaps.suitabilityScore}`);
  assert.equal(resolution.activeMode, 'local');
  assert.equal(resolution.isCloudFallbackTriggered, false);

  const exportRoute = decideTaskRoute('final_export', resolution, desktopCaps, {
    resolution: '1080p',
    fps: 30,
    format: 'mp4',
    videoCodec: 'h264',
  });
  assert.equal(exportRoute.target, 'local');
  assert.equal(exportRoute.engine, 'browser-local-encoder');
  assert.equal(exportRoute.requiresMediaUpload, false);

  const aiRoute = decideTaskRoute('ai_analysis', resolution, desktopCaps);
  assert.equal(aiRoute.target, 'cloud');
  assert.equal(aiRoute.engine, 'cloud-gemini-api');
});

test('hybridDecision: mobile device defaults to CLOUD for heavy tasks while keeping timeline & preview local', () => {
  const mobileCaps = makeCapReport({
    deviceClass: 'mobile',
    isTouchDevice: true,
    hardwareConcurrency: 6,
    deviceMemoryGB: 4,
    gpu: { webgl2: true, renderer: 'Adreno 650', vendor: 'Qualcomm', isSoftwareRenderer: false },
    benchmark: { canvasFrameMs: 11.5, cpuComputeMs: 14, estimatedPreviewFps: 38, ranAt: Date.now() },
  });
  const proj = createInitialProject('Mobile Reel');
  const workload = evaluateProjectWorkload(proj, { resolution: '1080p', fps: 30 });
  const resolution = resolveHybridProcessingMode(mobileCaps, workload, 'auto', true);

  assert.equal(resolution.activeMode, 'cloud');
  assert.equal(resolution.requiresUploadForCloudExport, true);

  const timelineRoute = decideTaskRoute('timeline_interaction', resolution, mobileCaps);
  assert.equal(timelineRoute.target, 'local');
  assert.equal(timelineRoute.requiresMediaUpload, false);

  const previewRoute = decideTaskRoute('basic_preview', resolution, mobileCaps);
  assert.equal(previewRoute.target, 'local');

  const exportRoute = decideTaskRoute('final_export', resolution, mobileCaps);
  assert.equal(exportRoute.target, 'cloud');
  assert.equal(exportRoute.engine, 'cloud-ffmpeg-worker');
  assert.equal(exportRoute.requiresMediaUpload, true);
});

test('hybridDecision: weak or borderline desktop triggers Cloud Fallback on heavy 4K 60fps multi-track project', () => {
  const weakDesktop = makeCapReport({
    hardwareConcurrency: 4,
    deviceMemoryGB: 4,
    gpu: { webgl2: true, renderer: 'Google SwiftShader Software', vendor: 'Google', isSoftwareRenderer: true },
    webCodecs: {
      supported: true,
      h264Encode: false,
      h264HardwareEncode: false,
      vp9Encode: true,
      h264Decode: true,
      aacEncode: false,
    },
    benchmark: { canvasFrameMs: 16.5, cpuComputeMs: 24, estimatedPreviewFps: 26, ranAt: Date.now() },
  });

  const proj = createInitialProject('Heavy 4K Cut');
  // Add 3 simultaneous video/overlay tracks + 6 active effects
  for (let i = 0; i < 3; i++) {
    proj.clips.push({
      id: `clip_${i}`,
      mediaId: `med_${i}`,
      kind: 'video',
      name: `Clip ${i}`,
      trackId: i === 0 ? 'trk_vid_1' : 'trk_vid_2',
      startTime: 0,
      duration: 15,
      sourceIn: 0,
      sourceOut: 15,
      transform: createDefaultTransform(),
      speed: createDefaultSpeed(),
      color: createDefaultColorGrade(),
      effects: [
        { id: `fx_a_${i}`, type: 'film_grain', label: 'Grain', intensity: 60, enabled: true },
        { id: `fx_b_${i}`, type: 'lens_blur', label: 'Blur', intensity: 40, enabled: true },
      ],
      keyframes: [],
      audio: createDefaultAudio(),
    });
  }

  const workload = evaluateProjectWorkload(proj, { resolution: '4K', fps: 60, format: 'mp4', videoCodec: 'h264' });
  assert.ok(workload.complexityScore >= 60, `Expected high complexity, got ${workload.complexityScore}`);

  const resolution = resolveHybridProcessingMode(weakDesktop, workload, 'auto', true);
  assert.equal(resolution.activeMode, 'cloud');
  assert.equal(resolution.isCloudFallbackTriggered, true);
});

test('hybridDecision: honors manual user overrides and offline local safeguard', () => {
  const desktopCaps = makeCapReport({});
  const proj = createInitialProject('Override Test');
  const workload = evaluateProjectWorkload(proj);

  // Manual CLOUD override on capable desktop
  const cloudForced = resolveHybridProcessingMode(desktopCaps, workload, 'cloud', true);
  assert.equal(cloudForced.activeMode, 'cloud');
  assert.equal(decideTaskRoute('final_export', cloudForced, desktopCaps).target, 'cloud');

  // Offline automatically forces LOCAL safeguard even if preference was CLOUD
  const offlineRes = resolveHybridProcessingMode(desktopCaps, workload, 'cloud', false);
  assert.equal(offlineRes.activeMode, 'local');
  assert.equal(offlineRes.isOfflineForcedLocal, true);
});
