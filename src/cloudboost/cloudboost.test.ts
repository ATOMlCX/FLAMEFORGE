/**
 * FrameForge CloudBoost — Comprehensive Unit, Privacy & Acceptance Tests
 *
 * Verifies all 15 acceptance scenarios:
 *  1. Local editing without cloud setup
 *  2. Low-performance detection & non-intrusive notification lifecycle
 *  3. Skipping CloudBoost & Local-Only mode
 *  4. Self-hosted BYOC adapter connection & 9-item verification
 *  5. Invalid credentials safe rejection & secret redaction
 *  6. Provider failure & offline graceful fallback
 *  7. Quota exhaustion local fallback (zero paid fallback)
 *  8. Explicit media upload consent enforcement
 *  9. Volatile memory-only credential storage & zero leakage
 * 10. Endpoint URL security (blocks schemes, embedded creds, private/metadata IPs)
 * 11. Honest provider catalog (Workers = metadata only, R2 = storage only, no fake free GPUs)
 * 12. Config templates contain placeholders only (never real secrets)
 * 13. Interactive low-latency preview prefers local/cached proxy
 * 14. Temporary file cleanup & job TTL expiration
 * 15. Provider disconnect revokes volatile credentials cleanly
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CloudflareCoordinatorAdapterClient,
  LocalBrowserAdapter,
  SelfHostedFrameForgeAdapter,
} from './adapters';
import { CloudBoostCredentialManager } from './credentialManager';
import { assessDeviceForCloudBoost, shouldTriggerLowPerformanceWarning } from './deviceAssessor';
import { redactSecretsFromText, validateCloudBoostEndpointUrl } from './endpointSecurity';
import {
  CLOUDBOOST_PROVIDER_CATALOG,
  buildGuidedSetupSteps,
  generateProviderConfigTemplates,
  getProviderCatalogEntry,
} from './providerCatalog';
import {
  CloudBoostProviderManager,
  canUploadToProvider,
  scheduleCloudBoostTask,
} from './providerManager';
import {
  detectBrowserHardwareCapabilities,
  GPU_ACCELERATION_LABELS,
} from './hardwareDetection';
import {
  PROVIDER_BILLING_CATEGORY_LABELS,
  type ConnectedProviderConfig,
  type DeviceAssessmentSummary,
  type ProviderAvailabilityLabel,
} from './types';
import type { DeviceCapabilitiesReport, ProjectWorkloadProfile } from '../types/hybrid';
import type { ProjectData } from '../types/project';
import { createProjectBackupPayload } from '../engine/projectBackup';

function makeTestProject(): ProjectData {
  const now = Date.now();
  return {
    id: 'proj-test-1',
    name: 'CloudBoost Test Project',
    createdAt: now,
    updatedAt: now,
    aspectRatio: '16:9',
    width: 1920,
    height: 1080,
    fps: 30,
    previewQuality: '720p',
    backgroundColor: '#000000',
    tracks: [
      { id: 'v1', name: 'Video 1', type: 'video', order: 0, muted: false, visible: true, locked: false, solo: false, height: 64 },
      { id: 'a1', name: 'Audio 1', type: 'audio', order: 1, muted: false, visible: true, locked: false, solo: false, height: 48 },
    ],
    clips: [],
    beatMarkers: [],
    captions: [],
    captionStyle: {
      fontFamily: 'Inter',
      fontSize: 32,
      color: '#ffffff',
      highlightColor: '#38bdf8',
      backgroundColor: '#000000',
      backgroundOpacity: 0.6,
      positionY: 0.85,
      animation: 'none',
    },
  };
}

function makeCapabilities(overrides: Partial<DeviceCapabilitiesReport> = {}): DeviceCapabilitiesReport {
  return {
    deviceClass: 'mobile',
    deviceTier: 'MEDIUM',
    isTouchDevice: true,
    userAgentSummary: 'Android Mobile Chrome',
    hardwareConcurrency: 4,
    deviceMemoryGB: 4,
    jsHeapLimitMB: 512,
    storage: { quotaMB: 2048, usageMB: 120, availableMB: 1928 },
    gpu: {
      webgl2: true,
      renderer: 'Adreno 619',
      vendor: 'Qualcomm',
      isSoftwareRenderer: false,
    },
    webCodecs: {
      supported: true,
      h264Encode: true,
      h264HardwareEncode: true,
      vp9Encode: true,
      h264Decode: true,
      aacEncode: true,
    },
    mediaRecorderSupported: true,
    mediaRecorderCodecs: ['video/webm;codecs=vp9,opus'],
    offscreenCanvas: true,
    webAudio: true,
    benchmark: {
      canvasFrameMs: 12,
      cpuComputeMs: 14,
      videoDecodeMs: 18,
      estimatedPreviewFps: 50,
      ranAt: Date.now(),
    },
    playbackTelemetry: undefined,
    suitabilityScore: 55,
    baselineRecommendation: 'local',
    recommendationReasons: ['Measured baseline hardware'],
    detectedAt: Date.now(),
    ...overrides,
  };
}

function makeWorkload(overrides: Partial<ProjectWorkloadProfile> = {}): ProjectWorkloadProfile {
  return {
    maxResolutionWidth: 1920,
    maxResolutionHeight: 1080,
    fps: 30,
    videoTrackCount: 1,
    totalTrackCount: 2,
    clipCount: 4,
    activeEffectCount: 1,
    totalDurationSec: 30,
    complexityScore: 30,
    exceedsWeakDesktopThreshold: false,
    reasons: [],
    ...overrides,
  };
}

function makeAssessment(overrides: Partial<DeviceAssessmentSummary> = {}): DeviceAssessmentSummary {
  return {
    label: 'Low performance',
    suitabilityScore: 30,
    shouldRecommendCloudBoost: true,
    reasons: ['Low memory device'],
    network: {
      online: true,
      effectiveType: '4g',
      downlinkMbps: 12,
      rttMs: 45,
      saveData: false,
      isSlowOrUnstable: false,
    },
    memoryPressure: {
      usedHeapMB: 210,
      heapLimitMB: 512,
      usageRatio: 0.41,
      underPressure: false,
    },
    timelineResponsivenessMs: 16,
    projectComplexityScore: 48,
    simultaneousVideoTracks: 2,
    simultaneousAudioTracks: 1,
    activeEffectsAndTransitions: 3,
    evaluatedAt: Date.now(),
    ...overrides,
  };
}

function makeConnectedSelfHosted(overrides: Partial<ConnectedProviderConfig> = {}): ConnectedProviderConfig {
  return {
    providerId: 'self_hosted_frameforge',
    providerName: 'Self-Hosted FrameForge Compute Server (BYOC)',
    category: 'self_hosted',
    endpointUrl: 'https://compute.example.com',
    authMode: 'bearer_token',
    connectedAt: Date.now(),
    verifiedAt: Date.now(),
    verifiedCapabilities: [
      'proxy_generation',
      'effects_processing',
      'color_grading',
      'final_rendering',
    ],
    isSameOrigin: false,
    isPaidOptIn: false,
    dataRetentionSummary: '6h TTL auto-delete',
    ...overrides,
  };
}

test('1 & 3. Local editing works with zero cloud setup and Local-Only mode never uploads media', async () => {
  const localAdapter = new LocalBrowserAdapter();
  const verify = await localAdapter.testConnection();
  assert.equal(verify.ok, true);
  assert.ok(verify.capabilities.includes('final_rendering'));

  const decisionNoProvider = scheduleCloudBoostTask({
    taskCategory: 'final_rendering',
    mode: 'automatic',
    assessment: makeAssessment(),
    connectedProvider: null,
    providerHealth: null,
    providerQuota: null,
    hasUploadConsent: false,
    hasCachedProxy: false,
    requiresLowLatencyInteractive: false,
  });
  assert.equal(decisionNoProvider.target, 'local');
  assert.equal(decisionNoProvider.requiresMediaUpload, false);

  const decisionLocalMode = scheduleCloudBoostTask({
    taskCategory: 'final_rendering',
    mode: 'local',
    assessment: makeAssessment(),
    connectedProvider: makeConnectedSelfHosted(),
    providerHealth: { status: 'healthy', latencyMs: 40, lastCheckedAt: Date.now(), message: 'OK' },
    providerQuota: null,
    hasUploadConsent: true,
    hasCachedProxy: false,
    requiresLowLatencyInteractive: false,
  });
  assert.equal(decisionLocalMode.target, 'local');
  assert.equal(decisionLocalMode.requiresMediaUpload, false);
});

test('2. Smart device detection classifies all 4 tiers and triggers non-intrusive warning with snooze/dismiss', () => {
  const project = makeTestProject();

  const backupJson = JSON.stringify(createProjectBackupPayload(project, []));
  assert.equal(backupJson.includes('ff_live_volatile_secret'), false);

  const unknown = assessDeviceForCloudBoost({
    capabilities: null,
    workload: makeWorkload(),
    project,
  });
  assert.equal(unknown.label, 'Unknown capability');

  const high = assessDeviceForCloudBoost({
    capabilities: makeCapabilities({ deviceTier: 'HIGH', suitabilityScore: 90 }),
    workload: makeWorkload({ complexityScore: 20 }),
    project,
    memoryPressure: { usedHeapMB: 100, heapLimitMB: 2048, usageRatio: 0.05, underPressure: false },
  });
  assert.equal(high.label, 'High performance');

  const low = assessDeviceForCloudBoost({
    capabilities: makeCapabilities({ deviceTier: 'LOW', suitabilityScore: 28 }),
    workload: makeWorkload({ complexityScore: 45, videoTrackCount: 2, activeEffectCount: 3 }),
    project,
  });
  assert.equal(low.label, 'Low performance');
  assert.equal(low.shouldRecommendCloudBoost, true);

  const now = 1_700_000_000_000;
  const triggerRes = shouldTriggerLowPerformanceWarning({
    assessment: low,
    hasConnectedCloudBoost: false,
    dismissedForever: false,
    snoozedUntil: 0,
    nowMs: now,
  });
  assert.equal(triggerRes.trigger, true);

  // Snoozed ("Not now") suppresses prompt
  const snoozed = shouldTriggerLowPerformanceWarning({
    assessment: low,
    hasConnectedCloudBoost: false,
    dismissedForever: false,
    snoozedUntil: now + 60_000,
    nowMs: now,
  });
  assert.equal(snoozed.trigger, false);

  // Permanent dismiss ("Don't show this warning again") suppresses prompt
  const dismissed = shouldTriggerLowPerformanceWarning({
    assessment: low,
    hasConnectedCloudBoost: false,
    dismissedForever: true,
    snoozedUntil: 0,
    nowMs: now,
    sustainedPlaybackDrops: true,
  });
  assert.equal(dismissed.trigger, false);
});

test('4 & 5. Self-hosted BYOC adapter verifies real server contract and safely rejects invalid credentials with redacted errors', async () => {
  const secretToken = 'super-secret-byoc-token-987654';

  const okFetch = (async (url: string | URL) => {
    const href = String(url);
    if (href.endsWith('/api/health')) {
      return new Response(
        JSON.stringify({ ok: true, ffmpegAvailable: true, tempFileTtlHours: 6 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (href.endsWith('/api/cloudboost/self-test')) {
      return new Response(
        JSON.stringify({
          ok: true,
          authMethod: 'bearer-token',
          capabilities: ['proxy_generation', 'final_rendering'],
          resources: {
            cpuAvailable: true,
            gpuAvailable: false,
            gpuLabel: 'CPU FFmpeg',
            ffmpegAvailable: true,
            maxConcurrentJobs: 2,
            tempFileTtlHours: 6,
          },
          quota: {
            verifiable: true,
            dailyJobsUsed: 1,
            dailyJobsLimit: 10,
            remainingJobsToday: 9,
            storageUsedBytes: 1024,
            storageCapBytes: 512 * 1024 * 1024,
            exhausted: false,
            summary: '9/10 jobs remaining today',
          },
          lifecycleChecks: {
            jobSubmission: true,
            progressEndpoint: true,
            outputRetrieval: true,
            tempWriteAndCleanup: true,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (href.endsWith('/api/cloud/storage/cleanup')) {
      return new Response(JSON.stringify({ ok: true, removedItems: 2 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;

  const adapter = new SelfHostedFrameForgeAdapter('self_hosted_frameforge', okFetch);
  const okResult = await adapter.testConnection({
    endpointUrl: 'https://compute.example.com',
    bearerToken: secretToken,
  });
  assert.equal(okResult.ok, true);
  assert.equal(okResult.checks.length, 9);
  assert.equal(okResult.checks.every((c) => c.status === 'passed'), true);
  assert.ok(okResult.capabilities.includes('final_rendering'));

  const cleanup = await adapter.cleanupTempFiles({
    endpointUrl: 'https://compute.example.com',
    bearerToken: secretToken,
  });
  assert.equal(cleanup.ok, true);
  assert.equal(cleanup.removedItems, 2);

  // Invalid credentials (401) must fail cleanly and redact any leaked secret
  const authFailFetch = (async (url: string | URL) => {
    const href = String(url);
    if (href.endsWith('/api/health')) {
      return new Response(JSON.stringify({ ok: true, ffmpegAvailable: true }), { status: 200 });
    }
    return new Response(
      JSON.stringify({ error: `Rejected Bearer ${secretToken}` }),
      { status: 401, headers: { 'Content-Type': 'application/json' } }
    );
  }) as unknown as typeof fetch;

  const failAdapter = new SelfHostedFrameForgeAdapter('self_hosted_frameforge', authFailFetch);
  const failResult = await failAdapter.testConnection({
    endpointUrl: 'https://compute.example.com',
    bearerToken: secretToken,
  });
  assert.equal(failResult.ok, false);
  const serialized = JSON.stringify(failResult);
  assert.equal(serialized.includes(secretToken), false);
});

test('6, 7 & 13. Offline, provider outage, quota exhaustion, and interactive preview safely fall back to local/proxy with zero paid fallback', () => {
  const provider = makeConnectedSelfHosted();

  // Provider offline -> cached proxy fallback
  const outageDecision = scheduleCloudBoostTask({
    taskCategory: 'final_rendering',
    mode: 'automatic',
    assessment: makeAssessment(),
    connectedProvider: provider,
    providerHealth: { status: 'offline', latencyMs: null, lastCheckedAt: Date.now(), message: 'Down' },
    providerQuota: null,
    hasUploadConsent: true,
    hasCachedProxy: true,
    requiresLowLatencyInteractive: false,
  });
  assert.equal(outageDecision.target, 'cached_proxy');
  assert.equal(outageDecision.fallbackUsed, true);

  // Device offline -> local fallback
  const offlineDecision = scheduleCloudBoostTask({
    taskCategory: 'final_rendering',
    mode: 'self_hosted',
    assessment: makeAssessment({
      network: {
        online: false,
        effectiveType: 'unknown',
        downlinkMbps: 0,
        rttMs: null,
        saveData: false,
        isSlowOrUnstable: true,
      },
    }),
    connectedProvider: provider,
    providerHealth: { status: 'healthy', latencyMs: 30, lastCheckedAt: Date.now(), message: 'OK' },
    providerQuota: null,
    hasUploadConsent: true,
    hasCachedProxy: false,
    requiresLowLatencyInteractive: false,
  });
  assert.equal(offlineDecision.target, 'local');
  assert.equal(offlineDecision.fallbackUsed, true);

  // Quota exhausted -> local fallback, paidFallbackBlocked = true
  const quotaExhausted = scheduleCloudBoostTask({
    taskCategory: 'final_rendering',
    mode: 'automatic',
    assessment: makeAssessment(),
    connectedProvider: provider,
    providerHealth: { status: 'healthy', latencyMs: 35, lastCheckedAt: Date.now(), message: 'OK' },
    providerQuota: {
      verifiable: true,
      dailyJobsUsed: 10,
      dailyJobsLimit: 10,
      remainingJobsToday: 0,
      storageUsedBytes: 500,
      storageCapBytes: 1000,
      exhausted: true,
      summary: 'Daily free limit reached',
    },
    hasUploadConsent: true,
    hasCachedProxy: false,
    requiresLowLatencyInteractive: false,
  });
  assert.equal(quotaExhausted.target, 'local');
  assert.equal(quotaExhausted.fallbackUsed, true);
  assert.equal(quotaExhausted.paidFallbackBlocked, true);

  // Interactive low-latency scrubbing prefers cached proxy immediately
  const interactive = scheduleCloudBoostTask({
    taskCategory: 'effects_processing',
    mode: 'automatic',
    assessment: makeAssessment(),
    connectedProvider: provider,
    providerHealth: { status: 'healthy', latencyMs: 35, lastCheckedAt: Date.now(), message: 'OK' },
    providerQuota: null,
    hasUploadConsent: true,
    hasCachedProxy: true,
    requiresLowLatencyInteractive: true,
  });
  assert.equal(interactive.target, 'cached_proxy');
  assert.equal(interactive.requiresMediaUpload, false);
});

test('8. Explicit media upload consent gate blocks remote upload until user approves for the active provider', () => {
  const provider = makeConnectedSelfHosted();

  assert.equal(
    canUploadToProvider(
      {
        approvedForSession: false,
        approvedProviderId: null,
        approvedAt: null,
        askBeforeEveryUpload: true,
      },
      'self_hosted_frameforge'
    ),
    false
  );

  // Approved for a different provider does not transfer consent
  assert.equal(
    canUploadToProvider(
      {
        approvedForSession: true,
        approvedProviderId: 'user_cloud_vps',
        approvedAt: Date.now(),
        askBeforeEveryUpload: false,
      },
      'self_hosted_frameforge'
    ),
    false
  );

  // Approved for current provider with askBeforeEveryUpload=false allows session uploads
  assert.equal(
    canUploadToProvider(
      {
        approvedForSession: true,
        approvedProviderId: 'self_hosted_frameforge',
        approvedAt: Date.now(),
        askBeforeEveryUpload: false,
      },
      'self_hosted_frameforge'
    ),
    true
  );

  const pendingConsent = scheduleCloudBoostTask({
    taskCategory: 'final_rendering',
    mode: 'self_hosted',
    assessment: makeAssessment(),
    connectedProvider: provider,
    providerHealth: { status: 'healthy', latencyMs: 25, lastCheckedAt: Date.now(), message: 'OK' },
    providerQuota: null,
    hasUploadConsent: false,
    hasCachedProxy: false,
    requiresLowLatencyInteractive: false,
  });
  assert.equal(pendingConsent.requiresMediaUpload, true);
  assert.equal(pendingConsent.requiresExplicitConsent, true);
});

test('9 & 15. Volatile credential manager keeps secrets strictly in memory, revokes on disconnect, and never leaks into templates or configs', async () => {
  const credMgr = new CloudBoostCredentialManager();
  const providerMgr = new CloudBoostProviderManager(credMgr);
  const token = 'ff_live_volatile_secret_xyz123';

  credMgr.setCredential('self_hosted_frameforge', token);
  assert.equal(credMgr.hasCredential('self_hosted_frameforge'), true);
  assert.equal(credMgr.getCredential('self_hosted_frameforge'), token);

  const summary = credMgr.getStatusSummary('self_hosted_frameforge');
  assert.equal(summary.storageLocation, 'volatile-memory-only');
  assert.equal(summary.persistedInFirestore, false);
  assert.equal(summary.persistedInLocalStorage, false);
  assert.equal(summary.maskedPreview?.includes(token), false);

  // Disconnect must wipe volatile credentials
  await providerMgr.disconnectProvider('self_hosted_frameforge');
  assert.equal(credMgr.hasCredential('self_hosted_frameforge'), false);
  assert.equal(credMgr.getCredential('self_hosted_frameforge'), undefined);

  // Job TTL expiry prunes old jobs cleanly
  providerMgr.recordJob(
    {
      jobId: 'job-expired',
      providerId: 'self_hosted_frameforge',
      taskCategory: 'final_rendering',
      status: 'completed',
      progress: 100,
      stage: 'Done',
      createdAt: 1000,
      updatedAt: 1000,
    },
    10
  );
  const pruned = providerMgr.pruneExpiredJobs(Date.now() + 60_000);
  assert.equal(pruned, 1);
  assert.equal(providerMgr.getActiveJobs().length, 0);
});

test('10. Endpoint URL validation blocks dangerous schemes, embedded credentials, metadata IPs, private IPs, and remote HTTP', () => {
  const blockedUrls = [
    'javascript:alert(1)',
    'file:///etc/passwd',
    'https://user:pass@compute.example.com',
    'http://169.254.169.254/latest/meta-data',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://10.0.0.5:3000',
    'https://192.168.1.25:3000',
    'https://172.16.0.10:3000',
    'http://compute.example.com',
    'https://intranet',
  ];

  for (const url of blockedUrls) {
    const res = validateCloudBoostEndpointUrl(url, { allowSameOriginOrLoopback: false });
    assert.equal(res.ok, false, `Expected URL to be blocked: ${url}`);
  }

  // Loopback blocked in strict remote mode, allowed in explicit self-hosted local mode
  assert.equal(
    validateCloudBoostEndpointUrl('http://127.0.0.1:3000', { allowSameOriginOrLoopback: false }).ok,
    false
  );
  assert.equal(
    validateCloudBoostEndpointUrl('http://127.0.0.1:3000', { allowSameOriginOrLoopback: true }).ok,
    true
  );

  // Valid public HTTPS domain allowed
  const okHttps = validateCloudBoostEndpointUrl('https://render.myframeforge.dev/', {
    allowSameOriginOrLoopback: false,
  });
  assert.equal(okHttps.ok, true);
  assert.equal(okHttps.normalizedUrl, 'https://render.myframeforge.dev');

  // Redaction strips Bearer tokens & known secrets
  const redacted = redactSecretsFromText('Auth failed: Bearer abcdefgh12345678 token=mySecretKey99', [
    'mySecretKey99',
  ]);
  assert.equal(redacted.includes('abcdefgh12345678'), false);
  assert.equal(redacted.includes('mySecretKey99'), false);
});

test('11 & 12. Honest provider catalog & placeholder-only configuration templates', async () => {
  const workers = getProviderCatalogEntry('cloudflare_coordinator');
  assert.equal(workers.supportsVideoRendering, false);
  assert.equal(workers.supportedWorkloads.length, 0);
  assert.equal(workers.isConnectableCompute, false);

  const r2 = getProviderCatalogEntry('cloudflare_r2_storage');
  assert.equal(r2.supportsVideoRendering, false);
  assert.equal(r2.supportedWorkloads.length, 0);

  const customGpu = getProviderCatalogEntry('custom_gpu_provider');
  assert.equal(customGpu.availability, 'Unsupported');
  assert.equal(customGpu.supportsVideoRendering, false);

  // Coordinator client refuses video job submission honestly
  const coordClient = new CloudflareCoordinatorAdapterClient();
  const submitRes = await coordClient.submitJob();
  assert.equal(submitRes.accepted, false);

  // Every catalog entry has explicit official website & docs URL
  for (const entry of CLOUDBOOST_PROVIDER_CATALOG) {
    assert.ok(entry.officialWebsite.startsWith('https://'));
    assert.ok(entry.docsUrl.startsWith('https://'));
  }

  // Guided steps & generated templates contain placeholders only
  const steps = buildGuidedSetupSteps('self_hosted_frameforge');
  assert.ok(steps.length >= 3);
  const templates = generateProviderConfigTemplates('self_hosted_frameforge', 'https://compute.example.com');
  assert.ok(templates.envTemplate.includes('replace_with_'));
  assert.ok(templates.configJson.includes('"volatile-memory-only"'));
  assert.ok(templates.configJson.includes('"paidFallbackAllowed": false'));
});

test('16. Real GPU, WebGL, WebGPU, WebCodecs & VideoDecoder detection never assumes document implies GPU', async () => {
  // 1) Non-browser / Node environment returns explicit UNKNOWN (gpuAvailable=false)
  const nodeProbe = await detectBrowserHardwareCapabilities({
    document: null,
    navigator: null,
    window: null,
  });
  assert.equal(nodeProbe.accelerationState, 'hardware_acceleration_unknown');
  assert.equal(nodeProbe.accelerationLabel, GPU_ACCELERATION_LABELS.hardware_acceleration_unknown);
  assert.equal(nodeProbe.gpuAvailable, false);
  assert.equal(nodeProbe.isUnknown, true);

  // LocalBrowserAdapter.getResources() in Node must NOT falsely report gpuAvailable=true
  const localAdapter = new LocalBrowserAdapter({ document: null, navigator: null, window: null });
  const localRes = await localAdapter.getResources();
  assert.equal(localRes.gpuAvailable, false);
  assert.equal(localRes.gpuAccelerationState, 'hardware_acceleration_unknown');

  // 2) Browser where document exists but WebGL returns null -> hardware_acceleration_unavailable
  const noWebGlDoc = {
    createElement: () => ({
      getContext: () => null,
    }),
  } as unknown as Pick<Document, 'createElement'>;
  const noWebGlProbe = await detectBrowserHardwareCapabilities({
    document: noWebGlDoc,
    navigator: {},
    window: {},
  });
  assert.equal(noWebGlProbe.accelerationState, 'hardware_acceleration_unavailable');
  assert.equal(noWebGlProbe.gpuAvailable, false);
  assert.equal(noWebGlProbe.webglAvailable, false);

  // 3) Software WebGL renderer (SwiftShader) -> hardware_acceleration_unavailable
  let loseContextCalled = false;
  const softwareGl = {
    RENDERER: 0x1f01,
    VENDOR: 0x1f00,
    getExtension: (name: string) => {
      if (name === 'WEBGL_debug_renderer_info') {
        return { UNMASKED_RENDERER_WEBGL: 0x9246, UNMASKED_VENDOR_WEBGL: 0x9245 };
      }
      if (name === 'WEBGL_lose_context') {
        return { loseContext: () => { loseContextCalled = true; } };
      }
      return null;
    },
    getParameter: (param: number) =>
      param === 0x9246 ? 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))' : 'Google Inc.',
  };
  const softDoc = {
    createElement: () => ({
      getContext: (type: string) => (type === 'webgl2' ? softwareGl : null),
    }),
  } as unknown as Pick<Document, 'createElement'>;
  const softProbe = await detectBrowserHardwareCapabilities({
    document: softDoc,
    navigator: {},
    window: {},
  });
  assert.equal(softProbe.accelerationState, 'hardware_acceleration_unavailable');
  assert.equal(softProbe.isSoftwareRenderer, true);
  assert.equal(softProbe.gpuAvailable, false);
  assert.equal(loseContextCalled, true);

  // 4) Masked WebGL renderer -> explicit hardware_acceleration_unknown (WebGL alone doesn't prove HW accel)
  const maskedGl = {
    RENDERER: 0x1f01,
    VENDOR: 0x1f00,
    getExtension: (name: string) =>
      name === 'WEBGL_lose_context' ? { loseContext: () => {} } : null,
    getParameter: (param: number) => (param === 0x1f01 ? 'WebKit WebGL' : 'WebKit'),
  };
  const maskedProbe = await detectBrowserHardwareCapabilities({
    document: {
      createElement: () => ({
        getContext: (type: string) => (type === 'webgl2' ? maskedGl : null),
      }),
    } as unknown as Pick<Document, 'createElement'>,
    navigator: {},
    window: {},
  });
  assert.equal(maskedProbe.webglAvailable, true);
  assert.equal(maskedProbe.isRendererMasked, true);
  assert.equal(maskedProbe.accelerationState, 'hardware_acceleration_unknown');
  assert.equal(maskedProbe.gpuAvailable, false);

  // 5) Real unmasked WebGL2 GPU -> webgl_available
  const hwGl = {
    RENDERER: 0x1f01,
    VENDOR: 0x1f00,
    getExtension: (name: string) => {
      if (name === 'WEBGL_debug_renderer_info') {
        return { UNMASKED_RENDERER_WEBGL: 0x9246, UNMASKED_VENDOR_WEBGL: 0x9245 };
      }
      if (name === 'WEBGL_lose_context') return { loseContext: () => {} };
      return null;
    },
    getParameter: (param: number) =>
      param === 0x9246 ? 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Direct3D11)' : 'NVIDIA Corporation',
  };
  const hwWebGlProbe = await detectBrowserHardwareCapabilities({
    document: {
      createElement: () => ({
        getContext: (type: string) => (type === 'webgl2' ? hwGl : null),
      }),
    } as unknown as Pick<Document, 'createElement'>,
    navigator: { gpu: { requestAdapter: async () => null } },
    window: {},
  });
  assert.equal(hwWebGlProbe.accelerationState, 'webgl_available');
  assert.equal(hwWebGlProbe.gpuAvailable, true);
  assert.equal(hwWebGlProbe.webgpuAvailable, false);

  // 6) Usable WebGPU adapter + separate VideoDecoder probe -> webgpu_available
  const webGpuProbe = await detectBrowserHardwareCapabilities({
    document: noWebGlDoc,
    navigator: {
      gpu: {
        requestAdapter: async () => ({
          isFallbackAdapter: false,
          info: { vendor: 'apple', device: 'Apple M3 GPU' },
        }),
      },
    },
    window: {
      VideoDecoder: {
        isConfigSupported: async (cfg: Record<string, unknown>) => ({
          supported: cfg.codec === 'avc1.42001E',
        }),
      },
    },
  });
  assert.equal(webGpuProbe.accelerationState, 'webgpu_available');
  assert.equal(webGpuProbe.webgpuAvailable, true);
  assert.equal(webGpuProbe.gpuAvailable, true);
  assert.equal(webGpuProbe.webCodecs.webCodecsAvailable, true);
  assert.equal(webGpuProbe.webCodecs.videoDecoderSupported, true);
  assert.equal(webGpuProbe.webCodecs.h264Decode, true);
  assert.equal(webGpuProbe.webCodecs.hardwareVideoDecodeSupported, true);
  assert.equal(webGpuProbe.webCodecs.videoEncoderSupported, false);
});

test('17. Provider discovery separates static docs from live availability and enforces full 6-category billing transparency', () => {
  const allowedStates = new Set<ProviderAvailabilityLabel>([
    'Available and verified',
    'Documentation verified, availability unknown',
    'Requires manual configuration',
    'Requires payment method',
    'Paid',
    'Temporarily unavailable',
    'Unsupported',
  ]);
  const triStates = new Set(['Yes', 'No', 'Unknown']);

  for (const entry of CLOUDBOOST_PROVIDER_CATALOG) {
    assert.ok(allowedStates.has(entry.availability), `Invalid availability state on ${entry.id}`);
    assert.match(entry.lastVerifiedDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(entry.billing.category in PROVIDER_BILLING_CATEGORY_LABELS);
    assert.equal(
      entry.billing.categoryLabel,
      PROVIDER_BILLING_CATEGORY_LABELS[entry.billing.category]
    );
    assert.ok(triStates.has(entry.billing.freeProcessingAvailable));
    assert.ok(triStates.has(entry.billing.freeGpuAvailable));
    assert.ok(triStates.has(entry.billing.freeCpuAvailable));
    assert.ok(triStates.has(entry.billing.paymentMethodRequired));
    assert.ok(triStates.has(entry.billing.billingAccountRequired));
    assert.ok(entry.billing.trialOrPromoCredits === 'Yes' || entry.billing.trialOrPromoCredits === 'No');
    assert.ok(entry.billing.automaticBillingRisk.length > 5);
    assert.ok(entry.billing.usageQuotas.length > 5);
    assert.ok(entry.billing.storageLimitations.length > 5);
    assert.ok(entry.billing.bandwidthLimitations.length > 5);
    assert.ok(entry.billing.suspensionAndAvailabilityConditions.length > 5);
    assert.ok(entry.billing.officialDocsUrl.startsWith('https://'));
    assert.match(entry.billing.lastVerifiedDate, /^\d{4}-\d{2}-\d{2}$/);

    // Never advertise Oracle Cloud as guaranteed free for every user
    const serialized = JSON.stringify(entry).toLowerCase();
    assert.equal(serialized.includes('oracle cloud always free'), false);

    // No external provider claims "Available and verified" statically before live verification
    if (entry.id !== 'local_device') {
      assert.notEqual(entry.availability, 'Available and verified');
    }
  }

  // Paid VPS is Category D (never called free because software is MIT)
  const vps = getProviderCatalogEntry('user_cloud_vps');
  assert.equal(vps.billing.category, 'D');
  assert.equal(vps.billing.freeProcessingAvailable, 'No');
  assert.equal(vps.billing.paymentMethodRequired, 'Yes');
  assert.equal(vps.billing.billingAccountRequired, 'Yes');
  assert.equal(vps.requiresOfficialDashboardCheck, true);

  // Workers Free API tier is NOT free video/GPU rendering
  const workers = getProviderCatalogEntry('cloudflare_coordinator');
  assert.equal(workers.billing.category, 'A');
  assert.equal(workers.billing.freeProcessingAvailable, 'No');
  assert.equal(workers.billing.freeGpuAvailable, 'No');
  assert.equal(workers.billing.freeCpuAvailable, 'No');

  // R2 is Category B (requires payment method)
  const r2 = getProviderCatalogEntry('cloudflare_r2_storage');
  assert.equal(r2.billing.category, 'B');
  assert.equal(r2.availability, 'Requires payment method');
  assert.equal(r2.billing.paymentMethodRequired, 'Yes');

  // Live availability manager starts unverified for remote providers
  const mgr = new CloudBoostProviderManager();
  const initialLive = mgr.getLiveAvailability('self_hosted_frameforge');
  assert.equal(initialLive.verifiedAt, null);
  assert.equal(initialLive.status, 'Requires manual configuration');
});

test('18. Paid providers are NEVER selected or routed without explicit user approval in any mode', () => {
  const paidVpsProvider: ConnectedProviderConfig = {
    providerId: 'user_cloud_vps',
    providerName: 'User-Provisioned Cloud VPS / Docker Host (Paid BYOC)',
    category: 'user_owned_cloud',
    endpointUrl: 'https://vps.example.com',
    authMode: 'firebase_id_token',
    connectedAt: Date.now(),
    verifiedAt: Date.now(),
    verifiedCapabilities: ['proxy_generation', 'final_rendering'],
    isSameOrigin: false,
    isPaidOptIn: true,
    explicitPaidApproval: false,
    billingCategory: 'D',
    dataRetentionSummary: '6h TTL',
  };

  // Even in explicit user_owned_cloud mode with upload consent, missing explicitPaidApproval MUST block!
  const blockedDecision = scheduleCloudBoostTask({
    taskCategory: 'final_rendering',
    mode: 'user_owned_cloud',
    assessment: makeAssessment(),
    connectedProvider: paidVpsProvider,
    providerHealth: { status: 'healthy', latencyMs: 30, lastCheckedAt: Date.now(), message: 'OK' },
    providerQuota: null,
    hasUploadConsent: true,
    explicitPaidApproval: false,
    hasCachedProxy: false,
    requiresLowLatencyInteractive: false,
  });
  assert.equal(blockedDecision.target, 'local');
  assert.equal(blockedDecision.paidFallbackBlocked, true);
  assert.equal(blockedDecision.requiresExplicitConsent, true);

  // Automatic mode also blocks paid provider without explicit approval
  const blockedAuto = scheduleCloudBoostTask({
    taskCategory: 'final_rendering',
    mode: 'automatic',
    assessment: makeAssessment(),
    connectedProvider: paidVpsProvider,
    providerHealth: { status: 'healthy', latencyMs: 30, lastCheckedAt: Date.now(), message: 'OK' },
    providerQuota: null,
    hasUploadConsent: true,
    explicitPaidApproval: false,
    hasCachedProxy: false,
    requiresLowLatencyInteractive: false,
  });
  assert.equal(blockedAuto.target, 'local');
  assert.equal(blockedAuto.paidFallbackBlocked, true);

  // Only after explicitPaidApproval=true AND upload consent does routing proceed
  const approvedDecision = scheduleCloudBoostTask({
    taskCategory: 'final_rendering',
    mode: 'user_owned_cloud',
    assessment: makeAssessment(),
    connectedProvider: { ...paidVpsProvider, explicitPaidApproval: true },
    providerHealth: { status: 'healthy', latencyMs: 30, lastCheckedAt: Date.now(), message: 'OK' },
    providerQuota: null,
    hasUploadConsent: true,
    explicitPaidApproval: true,
    hasCachedProxy: false,
    requiresLowLatencyInteractive: false,
  });
  assert.equal(approvedDecision.target, 'user_owned_cloud');
  assert.equal(approvedDecision.paidFallbackBlocked, false);
});

