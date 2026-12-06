import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FREE_CLOUD_LIMITS,
  FREE_TIER_PROVIDER_SPECS,
  checkFreeCloudAction,
  evaluateFreeCloudQuota,
  isSafeExternalHttpsEndpoint,
  sanitizeFreeCloudLimits,
  type CloudAdapterStatuses,
  type FreeCloudUsageCounters,
} from './freeCloudPolicy';
import {
  computeLocalSuitabilityScore,
  decideTaskRoute,
  evaluateProjectWorkload,
  resolveHybridProcessingMode,
} from './hybridDecision';
import { createInitialProject } from '../types/project';
import type { DeviceCapabilitiesReport } from '../types/hybrid';

const DEFAULT_ADAPTERS: CloudAdapterStatuses = {
  coordinator: {
    provider: 'local-coordinator',
    configured: false,
    active: true,
    role: 'Local coordinator',
    limitsSummary: '100k req/day',
  },
  storage: {
    provider: 'local-workspace-storage',
    configured: false,
    active: true,
    role: 'Local workspace storage',
    supportsRendering: false,
    requiresCardWarning: true,
  },
  renderWorker: {
    provider: 'local-ffmpeg-capped',
    configured: false,
    available: true,
    role: 'Capped workspace FFmpeg',
  },
};

function makeUsage(overrides?: Partial<FreeCloudUsageCounters>): FreeCloudUsageCounters {
  return {
    periodDayKey: '2026-12-05',
    periodMonthKey: '2026-12',
    dailyJobsUsed: 0,
    activeConcurrentJobs: 0,
    storageUsedBytes: 0,
    storageFileCount: 0,
    coordRequestsToday: 0,
    classAOpsMonth: 0,
    classBOpsMonth: 0,
    ...overrides,
  };
}

function makeMobileCaps(): DeviceCapabilitiesReport {
  const base: Omit<
    DeviceCapabilitiesReport,
    'suitabilityScore' | 'baselineRecommendation' | 'recommendationReasons'
  > = {
    deviceClass: 'mobile',
    isTouchDevice: true,
    userAgentSummary: 'Chrome on Android',
    hardwareConcurrency: 6,
    deviceMemoryGB: 4,
    jsHeapLimitMB: 1024,
    storage: { quotaMB: 4000, usageMB: 100, availableMB: 3900 },
    gpu: { webgl2: true, renderer: 'Adreno 650', vendor: 'Qualcomm', isSoftwareRenderer: false },
    webCodecs: {
      supported: true,
      h264Encode: true,
      h264HardwareEncode: false,
      vp9Encode: true,
      h264Decode: true,
      aacEncode: true,
    },
    mediaRecorderSupported: true,
    mediaRecorderCodecs: ['video/mp4;codecs=avc1.42E01E'],
    offscreenCanvas: true,
    webAudio: true,
    benchmark: { canvasFrameMs: 11, cpuComputeMs: 14, estimatedPreviewFps: 36, ranAt: Date.now() },
    detectedAt: Date.now(),
  };
  const scored = computeLocalSuitabilityScore(base);
  return {
    ...base,
    suitabilityScore: scored.score,
    baselineRecommendation: scored.baselineRecommendation,
    recommendationReasons: scored.reasons,
  };
}

test('freeCloudPolicy: enforces ₹0 provider specifications and hard safety ceilings', () => {
  assert.equal(FREE_TIER_PROVIDER_SPECS.cloudflareWorkersFree.supportsFFmpegRendering, false);
  assert.equal(FREE_TIER_PROVIDER_SPECS.cloudflareWorkersFree.cpuTimeMsPerInvocation, 10);
  assert.equal(FREE_TIER_PROVIDER_SPECS.cloudflareWorkersFree.dailyRequestLimit, 100_000);
  assert.equal(FREE_TIER_PROVIDER_SPECS.cloudflareR2Free.supportsFFmpegRendering, false);
  assert.equal(FREE_TIER_PROVIDER_SPECS.cloudflareR2Free.creditCardRequired, true);

  // Misconfigured huge limits must be clamped below free-tier ceilings
  const clamped = sanitizeFreeCloudLimits({
    dailyJobLimit: 9999,
    storageCapBytes: 50 * 1024 * 1024 * 1024,
    coordRequestsDailyCap: 500_000,
  });
  assert.ok(clamped.dailyJobLimit <= 25);
  assert.ok(clamped.storageCapBytes <= 8 * 1024 * 1024 * 1024);
  assert.ok(clamped.coordRequestsDailyCap <= 80_000);
});

test('freeCloudPolicy: blocks over-quota jobs, storage, concurrency, and duration with zero paid fallback', () => {
  const limits = DEFAULT_FREE_CLOUD_LIMITS;

  // Daily job cap hit
  const jobsExhausted = evaluateFreeCloudQuota(makeUsage({ dailyJobsUsed: 5 }), limits, DEFAULT_ADAPTERS);
  assert.equal(jobsExhausted.budgetInr, 0);
  assert.equal(jobsExhausted.paidFallbackAllowed, false);
  assert.equal(jobsExhausted.status, 'exhausted');
  assert.equal(jobsExhausted.canAcceptCloudRender, false);
  const renderDenied = checkFreeCloudAction(jobsExhausted, { type: 'render', durationSec: 10 });
  assert.equal(renderDenied.allowed, false);
  assert.equal(renderDenied.code, 'QUOTA_JOBS_EXHAUSTED');
  assert.equal(renderDenied.shouldFallbackLocal, true);
  assert.equal(renderDenied.paidFallbackAllowed, false);

  // Storage cap hit
  const storageFull = evaluateFreeCloudQuota(
    makeUsage({ storageUsedBytes: 510 * 1024 * 1024 }),
    limits,
    DEFAULT_ADAPTERS
  );
  const uploadDenied = checkFreeCloudAction(storageFull, { type: 'upload', fileSizeBytes: 10 * 1024 * 1024 });
  assert.equal(uploadDenied.allowed, false);
  assert.equal(uploadDenied.code, 'QUOTA_STORAGE_EXHAUSTED');
  assert.equal(uploadDenied.shouldFallbackLocal, true);

  // Duration cap hit
  const healthy = evaluateFreeCloudQuota(makeUsage(), limits, DEFAULT_ADAPTERS);
  const tooLong = checkFreeCloudAction(healthy, { type: 'render', durationSec: 240 });
  assert.equal(tooLong.allowed, false);
  assert.equal(tooLong.code, 'QUOTA_DURATION_EXCEEDED');
  assert.equal(tooLong.shouldFallbackLocal, true);

  // Concurrency cap hit
  const busy = evaluateFreeCloudQuota(makeUsage({ activeConcurrentJobs: 1 }), limits, DEFAULT_ADAPTERS);
  const concDenied = checkFreeCloudAction(busy, { type: 'render', durationSec: 15 });
  assert.equal(concDenied.allowed, false);
  assert.equal(concDenied.code, 'QUOTA_CONCURRENCY_LIMIT');
});

test('freeCloudPolicy: mobile and manual CLOUD preference gracefully fall back to LOCAL when free quota is exhausted', () => {
  const mobileCaps = makeMobileCaps();
  const project = createInitialProject('Mobile Quota Test');
  const workload = evaluateProjectWorkload(project);

  const exhaustedQuota = evaluateFreeCloudQuota(
    makeUsage({ dailyJobsUsed: 5 }),
    DEFAULT_FREE_CLOUD_LIMITS,
    DEFAULT_ADAPTERS
  );

  // Even on mobile with preference='cloud', exhausted free quota MUST fall back gracefully to local
  const resolved = resolveHybridProcessingMode(mobileCaps, workload, 'cloud', true, exhaustedQuota);
  assert.equal(resolved.activeMode, 'local');
  assert.equal(resolved.isQuotaFallbackLocal, true);
  assert.ok(resolved.quotaNotice && resolved.quotaNotice.includes('5/5'));

  const exportRoute = decideTaskRoute('final_export', resolved, mobileCaps, { format: 'mp4' }, exhaustedQuota, 20);
  assert.equal(exportRoute.target, 'local');
  assert.equal(exportRoute.engine, 'browser-local-encoder');
  assert.equal(exportRoute.quotaFallbackTriggered, true);

  const proxyRoute = decideTaskRoute('proxy_generation', resolved, mobileCaps, undefined, exhaustedQuota);
  assert.equal(proxyRoute.target, 'local');
  assert.equal(proxyRoute.quotaFallbackTriggered, true);
});

test('freeCloudPolicy: external adapter HTTPS endpoint validator blocks SSRF / private / non-HTTPS URLs', () => {
  assert.equal(isSafeExternalHttpsEndpoint('https://frameforge-coord.example.workers.dev'), true);
  assert.equal(isSafeExternalHttpsEndpoint('https://abc123.r2.cloudflarestorage.com'), true);

  assert.equal(isSafeExternalHttpsEndpoint(''), false);
  assert.equal(isSafeExternalHttpsEndpoint('http://frameforge.workers.dev'), false);
  assert.equal(isSafeExternalHttpsEndpoint('https://localhost:3000'), false);
  assert.equal(isSafeExternalHttpsEndpoint('https://127.0.0.1/api'), false);
  assert.equal(isSafeExternalHttpsEndpoint('https://169.254.169.254/latest/meta-data'), false);
  assert.equal(isSafeExternalHttpsEndpoint('https://10.0.0.5/worker'), false);
  assert.equal(isSafeExternalHttpsEndpoint('https://192.168.1.10/worker'), false);
  assert.equal(isSafeExternalHttpsEndpoint('https://172.16.0.1/worker'), false);
});
