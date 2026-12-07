/**
 * FrameForge CloudBoost — Provider Manager, Automatic Processing Scheduler,
 * Job Manager & Privacy Permission Guard
 *
 * Zero-Budget & Privacy-First Guarantees:
 * - Local editing always works without any cloud provider.
 * - Never silently routes to a paid provider.
 * - Never uploads local media without explicit user consent.
 * - Keeps interactive timeline preview low-latency (local or cached proxy first).
 */

import {
  CloudflareCoordinatorAdapterClient,
  LocalBrowserAdapter,
  SelfHostedFrameForgeAdapter,
} from './adapters';
import { cloudBoostCredentialManager, type CloudBoostCredentialManager } from './credentialManager';
import { CLOUDBOOST_PROVIDER_CATALOG, getProviderCatalogEntry } from './providerCatalog';
import type {
  CloudBoostAdapterAuthInput,
  CloudBoostJobRecord,
  CloudBoostProviderAdapter,
  CloudBoostProviderId,
  CloudBoostScheduleDecision,
  CloudBoostScheduleInput,
  CloudBoostTaskCategory,
  ConnectedProviderConfig,
  MediaUploadConsentState,
  ProviderCatalogEntry,
  ProviderLiveAvailabilitySnapshot,
  ProviderVerificationResult,
} from './types';

const INTERACTIVE_LOCAL_FIRST_TASKS = new Set<CloudBoostTaskCategory>([
  'waveform_generation',
  'thumbnail_generation',
  'video_decoding',
]);

const HEAVY_OFFLOAD_TASKS = new Set<CloudBoostTaskCategory>([
  'proxy_generation',
  'effects_processing',
  'transitions',
  'color_grading',
  'motion_blur',
  'glow_vfx',
  'text_animations',
  'multi_layer_compositing',
  'audio_processing',
  'final_rendering',
]);

/**
 * Pure CloudBoost Processing Scheduler (Spec Section 7).
 *
 * Evaluates all 5 modes (`automatic`, `local`, `user_owned_cloud`, `self_hosted`, `cached_proxy`)
 * considering device performance, project complexity, network speed/stability, cloud availability,
 * privacy upload permission, provider verified capabilities, quotas, and task latency requirements.
 */
export function scheduleCloudBoostTask(input: CloudBoostScheduleInput): CloudBoostScheduleDecision {
  const {
    taskCategory,
    mode,
    assessment,
    connectedProvider,
    providerHealth,
    providerQuota,
    hasUploadConsent,
    explicitPaidApproval,
    hasCachedProxy,
    requiresLowLatencyInteractive,
  } = input;

  // 1) Explicit Local mode always stays on-device
  if (mode === 'local') {
    return {
      target: 'local',
      providerId: 'local_device',
      requiresMediaUpload: false,
      requiresExplicitConsent: false,
      fallbackUsed: false,
      paidFallbackBlocked: false,
      reason: 'Local processing mode selected — all work stays on your device at ₹0 cost.',
    };
  }

  // 2) Cached Proxy mode prefers cached proxies immediately, else local
  if (mode === 'cached_proxy') {
    if (hasCachedProxy) {
      return {
        target: 'cached_proxy',
        providerId: 'local_device',
        requiresMediaUpload: false,
        requiresExplicitConsent: false,
        fallbackUsed: false,
        paidFallbackBlocked: false,
        reason: 'Using cached local editing proxy for instant, non-blocking playback.',
      };
    }
    return {
      target: 'local',
      providerId: 'local_device',
      requiresMediaUpload: false,
      requiresExplicitConsent: false,
      fallbackUsed: false,
      paidFallbackBlocked: false,
      reason: 'No cached proxy yet — using adaptive local preview while proxies remain optional.',
    };
  }

  // 3) Interactive low-latency timeline preview: NEVER wait on long-latency remote streaming
  if (requiresLowLatencyInteractive) {
    if (hasCachedProxy) {
      return {
        target: 'cached_proxy',
        providerId: 'local_device',
        requiresMediaUpload: false,
        requiresExplicitConsent: false,
        fallbackUsed: false,
        paidFallbackBlocked: false,
        reason: 'Interactive timeline preview uses cached local proxy frames immediately for smooth scrubbing.',
      };
    }
    if (INTERACTIVE_LOCAL_FIRST_TASKS.has(taskCategory)) {
      return {
        target: 'local',
        providerId: 'local_device',
        requiresMediaUpload: false,
        requiresExplicitConsent: false,
        fallbackUsed: false,
        paidFallbackBlocked: false,
        reason: 'Low-latency interactive editing tasks always run locally on-device.',
      };
    }
  }

  // 4) Check if a remote compute provider is actually connected, healthy, capable, and within quota
  const hasRemoteProvider = Boolean(
    connectedProvider &&
      connectedProvider.providerId !== 'local_device' &&
      connectedProvider.category !== 'local_only'
  );

  if (!hasRemoteProvider || !connectedProvider) {
    return {
      target: hasCachedProxy && requiresLowLatencyInteractive ? 'cached_proxy' : 'local',
      providerId: 'local_device',
      requiresMediaUpload: false,
      requiresExplicitConsent: false,
      fallbackUsed: mode === 'self_hosted' || mode === 'user_owned_cloud',
      paidFallbackBlocked: false,
      reason:
        mode === 'self_hosted' || mode === 'user_owned_cloud'
          ? 'No CloudBoost server is connected — safely falling back to local device processing.'
          : 'Running locally on your device (CloudBoost is optional and not connected).',
    };
  }

  // 5) Mode-to-category alignment check
  if (mode === 'self_hosted' && connectedProvider.category !== 'self_hosted') {
    return {
      target: 'local',
      providerId: 'local_device',
      requiresMediaUpload: false,
      requiresExplicitConsent: false,
      fallbackUsed: true,
      paidFallbackBlocked: false,
      reason: 'Self-hosted mode requested, but connected provider is not self-hosted — using local fallback.',
    };
  }
  if (mode === 'user_owned_cloud' && connectedProvider.category !== 'user_owned_cloud') {
    return {
      target: 'local',
      providerId: 'local_device',
      requiresMediaUpload: false,
      requiresExplicitConsent: false,
      fallbackUsed: true,
      paidFallbackBlocked: false,
      reason: 'User-owned cloud mode requested, but connected provider is not a user cloud VPS — using local fallback.',
    };
  }

  // 6) Strictly block paid / payment-method-required providers unless user explicitly approved paid usage
  const hasExplicitPaidApproval = Boolean(
    explicitPaidApproval === true || connectedProvider.explicitPaidApproval === true
  );
  if (connectedProvider.isPaidOptIn && !hasExplicitPaidApproval) {
    return {
      target: hasCachedProxy ? 'cached_proxy' : 'local',
      providerId: 'local_device',
      requiresMediaUpload: false,
      requiresExplicitConsent: true,
      fallbackUsed: true,
      paidFallbackBlocked: true,
      reason:
        'Paid or payment-method-required provider blocked: explicit user approval is required before offloading any job to paid infrastructure.',
    };
  }

  // Never silently transfer a task to a paid opt-in provider in automatic mode without upload consent
  if (mode === 'automatic' && connectedProvider.isPaidOptIn && !hasUploadConsent) {
    return {
      target: hasCachedProxy ? 'cached_proxy' : 'local',
      providerId: 'local_device',
      requiresMediaUpload: false,
      requiresExplicitConsent: true,
      fallbackUsed: true,
      paidFallbackBlocked: true,
      reason: 'Automatic mode will not silently offload to an opt-in paid cloud resource without explicit consent.',
    };
  }

  // 7) Offline or slow/unstable internet: prefer local or cached proxy
  if (!assessment.network.online) {
    return {
      target: hasCachedProxy ? 'cached_proxy' : 'local',
      providerId: 'local_device',
      requiresMediaUpload: false,
      requiresExplicitConsent: false,
      fallbackUsed: true,
      paidFallbackBlocked: false,
      reason: 'Device is offline — continuing seamlessly with local processing and cached proxies.',
    };
  }

  if (mode === 'automatic' && assessment.network.isSlowOrUnstable && taskCategory !== 'final_rendering') {
    return {
      target: hasCachedProxy ? 'cached_proxy' : 'local',
      providerId: 'local_device',
      requiresMediaUpload: false,
      requiresExplicitConsent: false,
      fallbackUsed: true,
      paidFallbackBlocked: false,
      reason: `Slow/metered connection (${assessment.network.effectiveType}) — preferring local/proxy processing over uploads.`,
    };
  }

  // 8) Provider health & quota checks
  if (providerHealth && providerHealth.status === 'offline') {
    return {
      target: hasCachedProxy ? 'cached_proxy' : 'local',
      providerId: 'local_device',
      requiresMediaUpload: false,
      requiresExplicitConsent: false,
      fallbackUsed: true,
      paidFallbackBlocked: false,
      reason: `${connectedProvider.providerName} is currently unreachable — safely using local/proxy fallback.`,
    };
  }

  if (providerQuota?.exhausted) {
    return {
      target: hasCachedProxy ? 'cached_proxy' : 'local',
      providerId: 'local_device',
      requiresMediaUpload: false,
      requiresExplicitConsent: false,
      fallbackUsed: true,
      paidFallbackBlocked: true,
      reason: `Provider quota exhausted (${providerQuota.summary}) — safely falling back to local processing (no paid fallback).`,
    };
  }

  // 9) Verify connected provider genuinely advertises this capability
  if (!connectedProvider.verifiedCapabilities.includes(taskCategory)) {
    return {
      target: 'local',
      providerId: 'local_device',
      requiresMediaUpload: false,
      requiresExplicitConsent: false,
      fallbackUsed: true,
      paidFallbackBlocked: false,
      reason: `${connectedProvider.providerName} does not support "${taskCategory}" — running locally instead.`,
    };
  }

  // 10) Automatic mode heuristic: keep simple tasks local on high-performance machines
  if (
    mode === 'automatic' &&
    assessment.label === 'High performance' &&
    assessment.projectComplexityScore < 55 &&
    !HEAVY_OFFLOAD_TASKS.has(taskCategory)
  ) {
    return {
      target: 'local',
      providerId: 'local_device',
      requiresMediaUpload: false,
      requiresExplicitConsent: false,
      fallbackUsed: false,
      paidFallbackBlocked: false,
      reason: 'Your high-performance device handles this task faster locally with zero upload delay.',
    };
  }

  const remoteTarget: 'self_hosted' | 'user_owned_cloud' =
    connectedProvider.category === 'user_owned_cloud' ? 'user_owned_cloud' : 'self_hosted';

  // 11) Explicit media upload permission gate
  if (!hasUploadConsent) {
    return {
      target: remoteTarget,
      providerId: connectedProvider.providerId,
      requiresMediaUpload: true,
      requiresExplicitConsent: true,
      fallbackUsed: false,
      paidFallbackBlocked: false,
      reason: `Ready to offload to ${connectedProvider.providerName} once you approve temporary media upload.`,
    };
  }

  return {
    target: remoteTarget,
    providerId: connectedProvider.providerId,
    requiresMediaUpload: true,
    requiresExplicitConsent: false,
    fallbackUsed: false,
    paidFallbackBlocked: false,
    reason: `Routing "${taskCategory}" to verified ${connectedProvider.providerName}.`,
  };
}

/**
 * Checks whether an upload to a provider is permitted under current Privacy & Permission rules.
 */
export function canUploadToProvider(
  consent: MediaUploadConsentState,
  providerId: CloudBoostProviderId
): boolean {
  if (providerId === 'local_device') return false;
  if (consent.askBeforeEveryUpload) return false;
  return Boolean(consent.approvedForSession && consent.approvedProviderId === providerId);
}

/**
 * Central Provider Registry & Job Lifecycle Manager.
 */
export class CloudBoostProviderManager {
  private readonly adapters = new Map<CloudBoostProviderId, CloudBoostProviderAdapter>();
  private readonly jobs = new Map<string, CloudBoostJobRecord>();
  private readonly liveAvailability = new Map<CloudBoostProviderId, ProviderLiveAvailabilitySnapshot>();
  private readonly credentialManager: CloudBoostCredentialManager;

  constructor(credentialManager: CloudBoostCredentialManager = cloudBoostCredentialManager) {
    this.credentialManager = credentialManager;
    this.registerAdapter(new LocalBrowserAdapter());
    this.registerAdapter(new SelfHostedFrameForgeAdapter('self_hosted_frameforge'));
    this.registerAdapter(new SelfHostedFrameForgeAdapter('user_cloud_vps'));
    this.registerAdapter(new CloudflareCoordinatorAdapterClient());
  }

  registerAdapter(adapter: CloudBoostProviderAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  getAdapter(id: CloudBoostProviderId): CloudBoostProviderAdapter | undefined {
    return this.adapters.get(id);
  }

  discoverProviders(): readonly ProviderCatalogEntry[] {
    return CLOUDBOOST_PROVIDER_CATALOG;
  }

  /**
   * Returns live availability separately from static documentation.
   * Unverified external providers explicitly report their documented baseline
   * (never falsely claiming "Available and verified").
   */
  getLiveAvailability(providerId: CloudBoostProviderId): ProviderLiveAvailabilitySnapshot {
    const existing = this.liveAvailability.get(providerId);
    if (existing) return existing;
    const entry = getProviderCatalogEntry(providerId);
    return {
      providerId,
      status: entry.id === 'local_device' ? 'Available and verified' : entry.availability,
      verifiedAt: null,
      verifiedCapabilities: entry.id === 'local_device' ? [...entry.supportedWorkloads] : [],
      detail: entry.requiresOfficialDashboardCheck
        ? entry.dashboardCheckNotice
        : 'Not verified live yet — run connection verification to confirm live availability.',
      requiresOfficialDashboardCheck: entry.requiresOfficialDashboardCheck,
    };
  }

  getAllLiveAvailability(): Record<CloudBoostProviderId, ProviderLiveAvailabilitySnapshot> {
    const map = {} as Record<CloudBoostProviderId, ProviderLiveAvailabilitySnapshot>;
    for (const entry of CLOUDBOOST_PROVIDER_CATALOG) {
      map[entry.id] = this.getLiveAvailability(entry.id);
    }
    return map;
  }

  recordLiveVerification(result: ProviderVerificationResult): ProviderLiveAvailabilitySnapshot {
    const entry = getProviderCatalogEntry(result.providerId);
    const snapshot: ProviderLiveAvailabilitySnapshot = {
      providerId: result.providerId,
      status:
        result.liveAvailability ||
        (result.ok ? 'Available and verified' : 'Temporarily unavailable'),
      verifiedAt: result.verifiedAt,
      verifiedCapabilities: [...result.capabilities],
      detail: result.ok
        ? `Verified live (${result.latencyMs} ms) — ${result.capabilities.length} runnable capability(ies) confirmed.`
        : result.errorMessage || 'Live verification failed.',
      requiresOfficialDashboardCheck: entry.requiresOfficialDashboardCheck,
    };
    this.liveAvailability.set(result.providerId, snapshot);
    return snapshot;
  }

  async verifyProviderConnection(
    providerId: CloudBoostProviderId,
    endpointUrl: string,
    rawToken?: string
  ): Promise<ProviderVerificationResult> {
    const adapter = this.adapters.get(providerId);
    if (!adapter) {
      return {
        ok: false,
        providerId,
        endpointUrl,
        latencyMs: 0,
        checks: [
          {
            id: 'endpoint_reachable',
            label: 'Adapter Support',
            status: 'failed',
            detail: 'This provider is not currently implemented as a runnable compute adapter.',
          },
        ],
        capabilities: [],
        resources: {
          cpuAvailable: false,
          gpuAvailable: false,
          gpuLabel: 'Unsupported',
          ffmpegAvailable: false,
          maxConcurrentJobs: 0,
          tempFileTtlHours: null,
        },
        quota: {
          verifiable: false,
          dailyJobsUsed: null,
          dailyJobsLimit: null,
          remainingJobsToday: null,
          storageUsedBytes: null,
          storageCapBytes: null,
          exhausted: false,
          summary: 'Provider adapter unavailable.',
        },
        errorMessage: 'Selected provider does not have an active compute adapter.',
        troubleshootingHint: 'Choose Self-Hosted FrameForge Compute Server or Local Device Processing.',
        verifiedAt: Date.now(),
      };
    }

    const token = rawToken?.trim() || this.credentialManager.getCredential(providerId);
    const auth: CloudBoostAdapterAuthInput = {
      endpointUrl,
      bearerToken: token,
    };

    const result = await adapter.testConnection(auth);
    this.recordLiveVerification(result);
    if (result.ok && rawToken?.trim()) {
      this.credentialManager.setCredential(providerId, rawToken.trim());
    }
    return result;
  }

  async cleanupProviderTempFiles(
    config: ConnectedProviderConfig
  ): Promise<{ ok: boolean; removedItems: number; detail: string }> {
    const adapter = this.adapters.get(config.providerId);
    if (!adapter) {
      return { ok: false, removedItems: 0, detail: 'Adapter not registered.' };
    }
    const token = this.credentialManager.getCredential(config.providerId);
    return adapter.cleanupTempFiles({
      endpointUrl: config.endpointUrl,
      bearerToken: token,
    });
  }

  async disconnectProvider(providerId: CloudBoostProviderId): Promise<void> {
    const adapter = this.adapters.get(providerId);
    this.credentialManager.revokeCredential(providerId);
    if (adapter) {
      await adapter.disconnect();
    }
  }

  recordJob(job: Omit<CloudBoostJobRecord, 'expiresAt'>, ttlMs = 6 * 3600 * 1000): CloudBoostJobRecord {
    const record: CloudBoostJobRecord = {
      ...job,
      expiresAt: Date.now() + ttlMs,
    };
    this.jobs.set(record.jobId, record);
    this.pruneExpiredJobs();
    return record;
  }

  getActiveJobs(): CloudBoostJobRecord[] {
    this.pruneExpiredJobs();
    return Array.from(this.jobs.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  pruneExpiredJobs(nowMs = Date.now()): number {
    let pruned = 0;
    for (const [id, job] of this.jobs.entries()) {
      if (job.expiresAt <= nowMs) {
        this.jobs.delete(id);
        pruned++;
      }
    }
    return pruned;
  }
}

export const cloudBoostProviderManager = new CloudBoostProviderManager();
