/**
 * FrameForge CloudBoost — Concrete Provider Adapters
 *
 * Implements the provider-independent CloudBoostProviderAdapter contract for:
 * 1. LocalBrowserAdapter (built-in ₹0 always-available fallback)
 * 2. SelfHostedFrameForgeAdapter (real BYOC adapter for self-hosted & user-owned Cloud VPS FrameForge nodes)
 * 3. CloudflareCoordinatorAdapterClient (read-only status adapter for existing KV job coordinator — never advertises rendering)
 */

import { buildApiAuthHeaders, resolveApiUrl } from '../platform/platformAdapter';
import { getFirebaseIdToken } from '../storage/firebase';
import { redactSecretsFromText, validateCloudBoostEndpointUrl } from './endpointSecurity';
import {
  detectBrowserHardwareCapabilities,
  type HardwareProbeEnvironment,
} from './hardwareDetection';
import { getProviderCatalogEntry } from './providerCatalog';
import type {
  CloudBoostAdapterAuthInput,
  CloudBoostJobRecord,
  CloudBoostJobSubmission,
  CloudBoostProviderAdapter,
  CloudBoostProviderId,
  CloudBoostTaskCategory,
  ProviderQuotaInfo,
  ProviderResourceInfo,
  ProviderVerificationResult,
  VerificationCheckItem,
} from './types';

async function getBrowserFirebaseIdToken(): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  try {
    return await getFirebaseIdToken();
  } catch {
    return null;
  }
}

function makeAuthHeaders(
  auth: CloudBoostAdapterAuthInput,
  extra?: Record<string, string>
): Promise<Record<string, string>> {
  const merged: Record<string, string> = { ...(extra || {}) };
  if (auth.bearerToken?.trim()) {
    merged.Authorization = `Bearer ${auth.bearerToken.trim()}`;
    return buildApiAuthHeaders(merged, async () => null);
  }
  if (auth.firebaseIdToken) {
    merged.Authorization = `Bearer ${auth.firebaseIdToken}`;
    return buildApiAuthHeaders(merged, async () => null);
  }
  return buildApiAuthHeaders(merged, getBrowserFirebaseIdToken);
}

function defaultQuotaInfo(summary: string): ProviderQuotaInfo {
  return {
    verifiable: false,
    dailyJobsUsed: null,
    dailyJobsLimit: null,
    remainingJobsToday: null,
    storageUsedBytes: null,
    storageCapBytes: null,
    exhausted: false,
    summary,
  };
}

function defaultResources(): ProviderResourceInfo {
  return {
    cpuAvailable: false,
    gpuAvailable: false,
    gpuLabel: 'Not detected',
    ffmpegAvailable: false,
    maxConcurrentJobs: 1,
    tempFileTtlHours: null,
  };
}

export class LocalBrowserAdapter implements CloudBoostProviderAdapter {
  readonly id: CloudBoostProviderId = 'local_device';
  readonly name = 'Local Device Processing (Built-In)';
  readonly category = 'local_only' as const;
  readonly availability = 'Available and verified' as const;
  private readonly probeEnv?: HardwareProbeEnvironment;

  constructor(probeEnv?: HardwareProbeEnvironment) {
    this.probeEnv = probeEnv;
  }

  async testConnection(): Promise<ProviderVerificationResult> {
    const start = Date.now();
    const hasMediaRecorder = typeof MediaRecorder !== 'undefined';
    const hasIndexedDb = typeof indexedDB !== 'undefined';
    const caps = await this.discoverCapabilities();
    const resources = await this.getResources();
    const quota = await this.getQuota();
    const hasWebCodecs = Boolean(resources.webCodecsAvailable);

    const checks: VerificationCheckItem[] = [
      {
        id: 'endpoint_reachable',
        label: 'Local Browser Engine',
        status: 'passed',
        detail: 'Running directly on your device — no external server needed.',
      },
      {
        id: 'authentication',
        label: 'Privacy & Credentials',
        status: 'passed',
        detail: 'No external credentials required for local editing.',
      },
      {
        id: 'capabilities',
        label: 'Supported Operations',
        status: 'passed',
        detail: `${caps.length} local editing & rendering operations available.`,
      },
      {
        id: 'resources',
        label: 'Device Compute & GPU Probe',
        status: 'passed',
        detail: `${resources.gpuLabel} · WebCodecs: ${hasWebCodecs ? 'Yes' : 'No'} · VideoDecoder: ${resources.videoDecoderSupported ? 'Yes' : 'No'} · MediaRecorder: ${hasMediaRecorder ? 'Yes' : 'No'}`,
      },
      {
        id: 'quota',
        label: 'Quota & Cost',
        status: 'passed',
        detail: 'User-owned device hardware (₹0 provider compute charges, bounded by local RAM/storage).',
      },
      {
        id: 'job_submission',
        label: 'Local Export Pipeline',
        status: hasMediaRecorder || hasWebCodecs ? 'passed' : 'skipped',
        detail: hasMediaRecorder || hasWebCodecs ? 'Local encoder ready.' : 'Preview-only browser environment.',
      },
      {
        id: 'job_progress',
        label: 'Progress & Cancellation',
        status: 'passed',
        detail: 'Real-time local progress reporting active.',
      },
      {
        id: 'output_retrieval',
        label: 'Local Download',
        status: 'passed',
        detail: 'Exports download directly from device memory.',
      },
      {
        id: 'cleanup',
        label: 'Local Proxy Cache',
        status: hasIndexedDb ? 'passed' : 'skipped',
        detail: hasIndexedDb ? 'IndexedDB cache can be cleared anytime.' : 'IndexedDB unavailable.',
      },
    ];

    return {
      ok: true,
      providerId: this.id,
      endpointUrl: 'local://device',
      latencyMs: Math.max(1, Date.now() - start),
      liveAvailability: 'Available and verified',
      checks,
      capabilities: caps,
      resources,
      quota,
      verifiedAt: Date.now(),
    };
  }

  async discoverCapabilities(): Promise<CloudBoostTaskCategory[]> {
    return [...getProviderCatalogEntry('local_device').supportedWorkloads];
  }

  async getResources(): Promise<ProviderResourceInfo> {
    const hardware = await detectBrowserHardwareCapabilities(this.probeEnv);
    return {
      cpuAvailable: true,
      gpuAvailable: hardware.gpuAvailable,
      gpuAccelerationState: hardware.accelerationState,
      gpuLabel: hardware.gpuLabel,
      webCodecsAvailable: hardware.webCodecs.webCodecsAvailable,
      videoDecoderSupported: hardware.webCodecs.videoDecoderSupported,
      ffmpegAvailable: false,
      maxConcurrentJobs: 1,
      tempFileTtlHours: null,
    };
  }

  async getQuota(): Promise<ProviderQuotaInfo> {
    return {
      verifiable: true,
      dailyJobsUsed: 0,
      dailyJobsLimit: null,
      remainingJobsToday: null,
      storageUsedBytes: null,
      storageCapBytes: null,
      exhausted: false,
      summary: 'Unlimited local processing (₹0 cost, bounded by device RAM/storage).',
    };
  }

  async submitJob(
    _auth: CloudBoostAdapterAuthInput,
    submission: CloudBoostJobSubmission
  ): Promise<{ accepted: boolean; remoteJobId?: string; error?: string }> {
    return { accepted: true, remoteJobId: submission.jobId };
  }

  async getJobStatus(): Promise<{
    status: CloudBoostJobRecord['status'];
    progress: number;
    stage: string;
  }> {
    return { status: 'completed', progress: 100, stage: 'Handled locally on device' };
  }

  async cancelJob(): Promise<boolean> {
    return true;
  }

  async retrieveOutput(): Promise<Blob | null> {
    return null;
  }

  async cleanupTempFiles(): Promise<{ ok: boolean; removedItems: number; detail: string }> {
    return { ok: true, removedItems: 0, detail: 'Local device mode stores no remote server files.' };
  }

  async disconnect(): Promise<void> {
    // Local device engine is always available
  }
}

/**
 * Real BYOC Compute Adapter for Self-Hosted & User-Owned Cloud VPS FrameForge servers.
 * Uses the real FrameForge HTTP API contract (/api/health, /api/cloud/quota,
 * /api/cloudboost/self-test, /api/render, /api/cloud/storage/cleanup).
 */
export class SelfHostedFrameForgeAdapter implements CloudBoostProviderAdapter {
  readonly id: CloudBoostProviderId;
  readonly name: string;
  readonly category: 'self_hosted' | 'user_owned_cloud';
  readonly availability: 'Requires manual configuration' | 'Paid';
  private readonly fetchImpl: typeof fetch;

  constructor(
    variant: 'self_hosted_frameforge' | 'user_cloud_vps' = 'self_hosted_frameforge',
    fetchImpl?: typeof fetch
  ) {
    this.id = variant;
    const entry = getProviderCatalogEntry(variant);
    this.name = entry.name;
    this.category = variant === 'self_hosted_frameforge' ? 'self_hosted' : 'user_owned_cloud';
    this.availability =
      variant === 'self_hosted_frameforge' ? 'Requires manual configuration' : 'Paid';
    this.fetchImpl = fetchImpl
      ? (input, init) => fetchImpl(input, init)
      : (input, init) => globalThis.fetch(input, init);
  }

  private resolveTargetBase(rawEndpoint: string): {
    ok: boolean;
    baseUrl?: string;
    isSameOrigin?: boolean;
    error?: string;
  } {
    const currentOrigin = typeof window !== 'undefined' ? window.location.origin : undefined;
    const validation = validateCloudBoostEndpointUrl(rawEndpoint, {
      allowSameOriginOrLoopback: true,
      currentOrigin,
    });
    if (!validation.ok || !validation.normalizedUrl) {
      return { ok: false, error: validation.error || 'Invalid endpoint URL.' };
    }
    return {
      ok: true,
      baseUrl: validation.normalizedUrl,
      isSameOrigin: validation.isSameOrigin,
    };
  }

  async testConnection(auth: CloudBoostAdapterAuthInput): Promise<ProviderVerificationResult> {
    const started = Date.now();
    const knownSecrets = auth.bearerToken ? [auth.bearerToken] : [];
    const checks: VerificationCheckItem[] = [
      { id: 'endpoint_reachable', label: 'Endpoint accessibility', status: 'pending', detail: 'Not run' },
      { id: 'authentication', label: 'Authentication check', status: 'pending', detail: 'Not run' },
      { id: 'capabilities', label: 'Supported operations', status: 'pending', detail: 'Not run' },
      { id: 'resources', label: 'Available resources', status: 'pending', detail: 'Not run' },
      { id: 'quota', label: 'Quota & limits', status: 'pending', detail: 'Not run' },
      { id: 'job_submission', label: 'Job lifecycle & write test', status: 'pending', detail: 'Not run' },
      { id: 'job_progress', label: 'Progress monitoring', status: 'pending', detail: 'Not run' },
      { id: 'output_retrieval', label: 'Output retrieval path', status: 'pending', detail: 'Not run' },
      { id: 'cleanup', label: 'Temporary-file cleanup', status: 'pending', detail: 'Not run' },
    ];

    const setCheck = (
      id: VerificationCheckItem['id'],
      status: VerificationCheckItem['status'],
      detail: string
    ) => {
      const idx = checks.findIndex((c) => c.id === id);
      if (idx >= 0) checks[idx] = { ...checks[idx], status, detail };
    };

    const resolved = this.resolveTargetBase(auth.endpointUrl);
    if (!resolved.ok || !resolved.baseUrl) {
      setCheck('endpoint_reachable', 'failed', resolved.error || 'Endpoint URL rejected.');
      return {
        ok: false,
        providerId: this.id,
        endpointUrl: auth.endpointUrl,
        latencyMs: Date.now() - started,
        checks,
        capabilities: [],
        resources: defaultResources(),
        quota: defaultQuotaInfo('Not checked'),
        errorMessage: resolved.error || 'Invalid endpoint URL.',
        troubleshootingHint:
          'Enter a valid HTTPS URL (or your current self-hosted server URL) without embedded passwords.',
        verifiedAt: Date.now(),
      };
    }

    const baseUrl = resolved.baseUrl;
    const headers = await makeAuthHeaders(auth, { 'Content-Type': 'application/json' });

    try {
      // 1) Health & reachability probe
      const healthResp = await this.fetchImpl(`${baseUrl}/api/health`, {
        method: 'GET',
        headers,
      });

      if (healthResp.status === 401 || healthResp.status === 403) {
        const errBody = (await healthResp.json().catch(() => ({}))) as { error?: string };
        setCheck('endpoint_reachable', 'passed', `Reached ${baseUrl} (HTTP ${healthResp.status}).`);
        setCheck(
          'authentication',
          'failed',
          redactSecretsFromText(
            errBody.error || 'Server rejected credentials (401/403).',
            knownSecrets
          )
        );
        return {
          ok: false,
          providerId: this.id,
          endpointUrl: baseUrl,
          latencyMs: Date.now() - started,
          checks,
          capabilities: [],
          resources: defaultResources(),
          quota: defaultQuotaInfo('Authentication failed'),
          errorMessage: 'Authentication failed: the server rejected the provided token or sign-in.',
          troubleshootingHint:
            'Verify your Bearer token matches the server configuration (or sign in with Firebase if REQUIRE_FIREBASE_AUTH=true), then click Retry.',
          verifiedAt: Date.now(),
        };
      }

      if (!healthResp.ok) {
        setCheck('endpoint_reachable', 'failed', `Server returned HTTP ${healthResp.status}.`);
        return {
          ok: false,
          providerId: this.id,
          endpointUrl: baseUrl,
          latencyMs: Date.now() - started,
          checks,
          capabilities: [],
          resources: defaultResources(),
          quota: defaultQuotaInfo('Server error'),
          errorMessage: `Server returned HTTP ${healthResp.status} on /api/health.`,
          troubleshootingHint:
            'Confirm your FrameForge compute server is running (npm run start) and reachable over HTTPS with CORS configured.',
          verifiedAt: Date.now(),
        };
      }

      const healthJson = (await healthResp.json()) as {
        ok?: boolean;
        ffmpegAvailable?: boolean;
        cloudWorkerReady?: boolean;
        proxySupported?: boolean;
        aiAvailable?: boolean;
        tempFileTtlHours?: number;
        adapters?: {
          coordinator?: { provider?: string; configured?: boolean };
        };
      };

      if (!healthJson.ok) {
        setCheck('endpoint_reachable', 'failed', 'Endpoint responded, but is not a healthy FrameForge compute node.');
        return {
          ok: false,
          providerId: this.id,
          endpointUrl: baseUrl,
          latencyMs: Date.now() - started,
          checks,
          capabilities: [],
          resources: defaultResources(),
          quota: defaultQuotaInfo('Unhealthy node'),
          errorMessage: 'Target endpoint did not confirm FrameForge compute readiness.',
          troubleshootingHint: 'Ensure you pointed CloudBoost at a FrameForge backend server, not a static webpage.',
          verifiedAt: Date.now(),
        };
      }

      setCheck('endpoint_reachable', 'passed', `Connected to ${baseUrl} (${Date.now() - started} ms).`);

      // 2) Authenticated self-test probe (verifies auth, FFmpeg, quota, temp file write + cleanup)
      const selfTestResp = await this.fetchImpl(`${baseUrl}/api/cloudboost/self-test`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ providerId: this.id }),
      });

      if (selfTestResp.status === 401 || selfTestResp.status === 403) {
        const errBody = (await selfTestResp.json().catch(() => ({}))) as { error?: string };
        setCheck(
          'authentication',
          'failed',
          redactSecretsFromText(errBody.error || 'Authentication rejected by compute server.', knownSecrets)
        );
        return {
          ok: false,
          providerId: this.id,
          endpointUrl: baseUrl,
          latencyMs: Date.now() - started,
          checks,
          capabilities: [],
          resources: defaultResources(),
          quota: defaultQuotaInfo('Authentication rejected'),
          errorMessage: 'Credentials were rejected by the compute server.',
          troubleshootingHint:
            'Check that your token is valid and not expired, or sign in with Google if the server requires Firebase authentication.',
          verifiedAt: Date.now(),
        };
      }

      if (!selfTestResp.ok) {
        const errBody = (await selfTestResp.json().catch(() => ({}))) as { error?: string };
        const msg = redactSecretsFromText(
          errBody.error || `Self-test failed with HTTP ${selfTestResp.status}.`,
          knownSecrets
        );
        setCheck('authentication', 'failed', msg);
        return {
          ok: false,
          providerId: this.id,
          endpointUrl: baseUrl,
          latencyMs: Date.now() - started,
          checks,
          capabilities: [],
          resources: defaultResources(),
          quota: defaultQuotaInfo('Self-test failed'),
          errorMessage: msg,
          troubleshootingHint:
            'Make sure your compute server is updated to the latest FrameForge build with /api/cloudboost/self-test enabled.',
          verifiedAt: Date.now(),
        };
      }

      const selfTest = (await selfTestResp.json()) as {
        ok: boolean;
        authMethod: string;
        capabilities: CloudBoostTaskCategory[];
        resources: ProviderResourceInfo;
        quota: ProviderQuotaInfo;
        lifecycleChecks: {
          jobSubmission: boolean;
          progressEndpoint: boolean;
          outputRetrieval: boolean;
          tempWriteAndCleanup: boolean;
        };
      };

      setCheck('authentication', 'passed', `Verified via ${selfTest.authMethod} (credentials kept in memory only).`);

      const capabilities = Array.isArray(selfTest.capabilities) ? selfTest.capabilities : [];
      setCheck(
        'capabilities',
        capabilities.length > 0 ? 'passed' : 'failed',
        capabilities.length > 0
          ? `${capabilities.length} verified operations reported by server.`
          : 'Server reported zero runnable video operations (FFmpeg may be missing).'
      );

      const resources = selfTest.resources || {
        cpuAvailable: true,
        gpuAvailable: false,
        gpuLabel: 'CPU FFmpeg',
        ffmpegAvailable: Boolean(healthJson.ffmpegAvailable),
        maxConcurrentJobs: 1,
        tempFileTtlHours: healthJson.tempFileTtlHours ?? 6,
      };
      setCheck(
        'resources',
        resources.ffmpegAvailable ? 'passed' : 'failed',
        resources.ffmpegAvailable
          ? `FFmpeg active · CPU compute (${resources.gpuLabel}) · TTL ${resources.tempFileTtlHours ?? 6}h`
          : 'FFmpeg binary not found on server host.'
      );

      const quota = selfTest.quota || defaultQuotaInfo('Quota verified');
      setCheck('quota', quota.verifiable ? 'passed' : 'skipped', quota.summary);

      const lc = selfTest.lifecycleChecks;
      setCheck(
        'job_submission',
        lc?.jobSubmission ? 'passed' : 'failed',
        lc?.jobSubmission ? 'Render queue endpoint ready.' : 'Render queue unavailable.'
      );
      setCheck(
        'job_progress',
        lc?.progressEndpoint ? 'passed' : 'failed',
        lc?.progressEndpoint ? 'Job status & cancellation routes verified.' : 'Progress route unavailable.'
      );
      setCheck(
        'output_retrieval',
        lc?.outputRetrieval ? 'passed' : 'failed',
        lc?.outputRetrieval ? 'Authenticated output download route ready.' : 'Download route unavailable.'
      );
      setCheck(
        'cleanup',
        lc?.tempWriteAndCleanup ? 'passed' : 'failed',
        lc?.tempWriteAndCleanup
          ? 'Verified temporary workspace write & immediate cleanup cycle.'
          : 'Temporary workspace write/cleanup check failed.'
      );

      const allCorePassed =
        Boolean(selfTest.ok) &&
        resources.ffmpegAvailable &&
        Boolean(lc?.jobSubmission) &&
        Boolean(lc?.tempWriteAndCleanup);

      return {
        ok: allCorePassed,
        providerId: this.id,
        endpointUrl: baseUrl,
        latencyMs: Date.now() - started,
        liveAvailability: allCorePassed ? 'Available and verified' : 'Temporarily unavailable',
        checks,
        capabilities,
        resources,
        quota,
        errorMessage: allCorePassed
          ? undefined
          : 'Connected to server, but one or more compute readiness checks failed (see checklist).',
        troubleshootingHint: allCorePassed
          ? undefined
          : 'Verify FFmpeg is installed on the host and workspace disk permissions allow temporary files.',
        verifiedAt: Date.now(),
      };
    } catch (err) {
      const safeErr = redactSecretsFromText(
        err instanceof Error ? err.message : 'Network error reaching compute server.',
        knownSecrets
      );
      setCheck('endpoint_reachable', 'failed', safeErr);
      return {
        ok: false,
        providerId: this.id,
        endpointUrl: baseUrl,
        latencyMs: Date.now() - started,
        liveAvailability: 'Temporarily unavailable',
        checks,
        capabilities: [],
        resources: defaultResources(),
        quota: defaultQuotaInfo('Unreachable'),
        errorMessage: `Could not reach ${baseUrl}: ${safeErr}`,
        troubleshootingHint:
          'Check that the server is running, reachable from your network, uses valid HTTPS, and lists this app origin in ALLOWED_ORIGINS.',
        verifiedAt: Date.now(),
      };
    }
  }

  async discoverCapabilities(auth: CloudBoostAdapterAuthInput): Promise<CloudBoostTaskCategory[]> {
    const res = await this.testConnection(auth);
    return res.capabilities;
  }

  async getResources(auth: CloudBoostAdapterAuthInput): Promise<ProviderResourceInfo> {
    const res = await this.testConnection(auth);
    return res.resources;
  }

  async getQuota(auth: CloudBoostAdapterAuthInput): Promise<ProviderQuotaInfo> {
    const resolved = this.resolveTargetBase(auth.endpointUrl);
    if (!resolved.ok || !resolved.baseUrl) {
      return defaultQuotaInfo(resolved.error || 'Invalid endpoint');
    }
    try {
      const headers = await makeAuthHeaders(auth);
      const resp = await this.fetchImpl(`${resolved.baseUrl}/api/cloud/quota`, { headers });
      if (!resp.ok) return defaultQuotaInfo(`Quota endpoint returned HTTP ${resp.status}.`);
      const data = (await resp.json()) as {
        quota?: {
          jobs?: { dailyUsed: number; dailyLimit: number; remainingToday: number; exhausted: boolean };
          storage?: { usedBytes: number; capBytes: number; exhausted: boolean };
          canAcceptCloudRender?: boolean;
          exhaustedReasons?: string[];
        };
      };
      const q = data.quota;
      if (!q?.jobs || !q?.storage) return defaultQuotaInfo('Quota schema not returned by server.');
      const exhausted = !q.canAcceptCloudRender || q.jobs.exhausted || q.storage.exhausted;
      return {
        verifiable: true,
        dailyJobsUsed: q.jobs.dailyUsed,
        dailyJobsLimit: q.jobs.dailyLimit,
        remainingJobsToday: q.jobs.remainingToday,
        storageUsedBytes: q.storage.usedBytes,
        storageCapBytes: q.storage.capBytes,
        exhausted,
        summary: exhausted
          ? q.exhaustedReasons?.[0] || 'Server free quota exhausted — local fallback active.'
          : `${q.jobs.remainingToday}/${q.jobs.dailyLimit} jobs remaining today · ${(q.storage.usedBytes / (1024 * 1024)).toFixed(1)}/${Math.round(q.storage.capBytes / (1024 * 1024))} MB used`,
      };
    } catch {
      return defaultQuotaInfo('Could not reach server quota endpoint.');
    }
  }

  async submitJob(
    auth: CloudBoostAdapterAuthInput,
    submission: CloudBoostJobSubmission
  ): Promise<{ accepted: boolean; remoteJobId?: string; error?: string }> {
    const resolved = this.resolveTargetBase(auth.endpointUrl);
    if (!resolved.ok || !resolved.baseUrl) {
      return { accepted: false, error: resolved.error };
    }
    const check = await this.testConnection(auth);
    if (!check.ok) {
      return { accepted: false, error: check.errorMessage || 'Provider not ready.' };
    }
    return { accepted: true, remoteJobId: submission.jobId };
  }

  async getJobStatus(
    auth: CloudBoostAdapterAuthInput,
    remoteJobId: string
  ): Promise<{
    status: CloudBoostJobRecord['status'];
    progress: number;
    stage: string;
    outputUrl?: string;
    error?: string;
  }> {
    const resolved = this.resolveTargetBase(auth.endpointUrl);
    if (!resolved.ok || !resolved.baseUrl) {
      return { status: 'failed', progress: 0, stage: 'Invalid endpoint', error: resolved.error };
    }
    const headers = await makeAuthHeaders(auth);
    const resp = await this.fetchImpl(
      `${resolved.baseUrl}/api/render/${encodeURIComponent(remoteJobId)}`,
      { headers }
    );
    if (!resp.ok) {
      return { status: 'failed', progress: 0, stage: 'Status check failed', error: `HTTP ${resp.status}` };
    }
    const data = (await resp.json()) as {
      status?: CloudBoostJobRecord['status'];
      progress?: number;
      stage?: string;
      downloadUrl?: string;
      error?: string;
    };
    return {
      status: data.status || 'processing',
      progress: Number(data.progress || 0),
      stage: data.stage || 'Processing',
      outputUrl: data.downloadUrl ? `${resolved.baseUrl}${data.downloadUrl}` : undefined,
      error: data.error,
    };
  }

  async cancelJob(auth: CloudBoostAdapterAuthInput, remoteJobId: string): Promise<boolean> {
    const resolved = this.resolveTargetBase(auth.endpointUrl);
    if (!resolved.ok || !resolved.baseUrl) return false;
    try {
      const headers = await makeAuthHeaders(auth);
      const resp = await this.fetchImpl(
        `${resolved.baseUrl}/api/render/${encodeURIComponent(remoteJobId)}`,
        { method: 'DELETE', headers }
      );
      return resp.ok;
    } catch {
      return false;
    }
  }

  async retrieveOutput(auth: CloudBoostAdapterAuthInput, outputUrl: string): Promise<Blob | null> {
    const resolved = this.resolveTargetBase(outputUrl);
    if (!resolved.ok || !resolved.baseUrl) return null;
    try {
      const headers = await makeAuthHeaders(auth);
      const resp = await this.fetchImpl(resolved.baseUrl, { headers });
      if (!resp.ok) return null;
      return await resp.blob();
    } catch {
      return null;
    }
  }

  async cleanupTempFiles(
    auth: CloudBoostAdapterAuthInput
  ): Promise<{ ok: boolean; removedItems: number; detail: string }> {
    const resolved = this.resolveTargetBase(auth.endpointUrl);
    if (!resolved.ok || !resolved.baseUrl) {
      return { ok: false, removedItems: 0, detail: resolved.error || 'Invalid endpoint.' };
    }
    try {
      const headers = await makeAuthHeaders(auth);
      const resp = await this.fetchImpl(`${resolved.baseUrl}/api/cloud/storage/cleanup`, {
        method: 'POST',
        headers,
      });
      const data = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        removedItems?: number;
        error?: string;
      };
      if (!resp.ok) {
        return {
          ok: false,
          removedItems: 0,
          detail: data.error || `Cleanup returned HTTP ${resp.status}.`,
        };
      }
      return {
        ok: true,
        removedItems: Number(data.removedItems || 0),
        detail: `Removed ${Number(data.removedItems || 0)} temporary server file(s) for your session.`,
      };
    } catch (err) {
      return {
        ok: false,
        removedItems: 0,
        detail: err instanceof Error ? err.message : 'Cleanup request failed.',
      };
    }
  }

  async disconnect(): Promise<void> {
    // Stateless HTTP adapter; volatile credentials are revoked by ProviderManager
  }
}

/**
 * Read-only adapter for the existing Cloudflare Workers Job Coordinator.
 * Strictly honest: reports coordination status only and NEVER claims FFmpeg/GPU rendering.
 */
export class CloudflareCoordinatorAdapterClient implements CloudBoostProviderAdapter {
  readonly id: CloudBoostProviderId = 'cloudflare_coordinator';
  readonly name = 'Cloudflare Workers Job Coordinator (Metadata Only)';
  readonly category = 'shared_service' as const;
  readonly availability = 'Documentation verified, availability unknown' as const;
  private readonly fetchImpl: typeof fetch;

  constructor(fetchImpl?: typeof fetch) {
    this.fetchImpl = fetchImpl
      ? (input, init) => fetchImpl(input, init)
      : (input, init) => globalThis.fetch(input, init);
  }

  async testConnection(): Promise<ProviderVerificationResult> {
    const started = Date.now();
    try {
      const headers = await buildApiAuthHeaders(undefined, getBrowserFirebaseIdToken);
      const resp = await this.fetchImpl(resolveApiUrl('/api/health'), { headers });
      const data = (await resp.json()) as {
        adapters?: { coordinator?: { configured?: boolean; limitsSummary?: string } };
      };
      const configured = Boolean(data.adapters?.coordinator?.configured);
      return {
        ok: true,
        providerId: this.id,
        endpointUrl: 'https://frameforge-coordinator.jkmukesh1806.workers.dev',
        latencyMs: Date.now() - started,
        liveAvailability: configured
          ? 'Available and verified'
          : 'Requires manual configuration',
        checks: [
          {
            id: 'endpoint_reachable',
            label: 'Coordinator Status',
            status: 'passed',
            detail: configured
              ? 'Cloudflare Workers Free coordinator is configured on backend (JOB_STATUS KV). Check your Cloudflare Dashboard for live daily quota.'
              : 'Built-in local coordinator active; optional Cloudflare Workers Free URL is not set on server.',
          },
          {
            id: 'capabilities',
            label: 'Rendering Support',
            status: 'skipped',
            detail: 'Metadata coordination only — does NOT run FFmpeg or GPU video rendering.',
          },
        ],
        capabilities: [],
        resources: {
          cpuAvailable: false,
          gpuAvailable: false,
          gpuLabel: 'None (10ms JS Worker — metadata coordination only)',
          ffmpegAvailable: false,
          maxConcurrentJobs: 0,
          tempFileTtlHours: null,
        },
        quota: {
          verifiable: false,
          dailyJobsUsed: null,
          dailyJobsLimit: 100_000,
          remainingJobsToday: null,
          storageUsedBytes: null,
          storageCapBytes: null,
          exhausted: false,
          summary:
            'Documented Workers Free limit: 100k coordination req/day (metadata only, zero rendering). Check your Cloudflare Dashboard for live usage.',
        },
        verifiedAt: Date.now(),
      };
    } catch {
      return {
        ok: false,
        providerId: this.id,
        endpointUrl: 'https://frameforge-coordinator.jkmukesh1806.workers.dev',
        latencyMs: Date.now() - started,
        liveAvailability: 'Temporarily unavailable',
        checks: [
          {
            id: 'endpoint_reachable',
            label: 'Coordinator Status',
            status: 'failed',
            detail: 'Could not reach backend health endpoint.',
          },
        ],
        capabilities: [],
        resources: defaultResources(),
        quota: defaultQuotaInfo('Unreachable'),
        errorMessage: 'Could not verify Cloudflare coordinator status.',
        verifiedAt: Date.now(),
      };
    }
  }

  async discoverCapabilities(): Promise<CloudBoostTaskCategory[]> {
    return [];
  }

  async getResources(): Promise<ProviderResourceInfo> {
    return {
      cpuAvailable: false,
      gpuAvailable: false,
      gpuLabel: 'None (metadata coordination only)',
      ffmpegAvailable: false,
      maxConcurrentJobs: 0,
      tempFileTtlHours: null,
    };
  }

  async getQuota(): Promise<ProviderQuotaInfo> {
    return defaultQuotaInfo('Cloudflare Workers Free: 100k req/day metadata coordination only.');
  }

  async submitJob(): Promise<{ accepted: boolean; error: string }> {
    return {
      accepted: false,
      error: 'Cloudflare Workers coordinates job status metadata only and cannot render video.',
    };
  }

  async getJobStatus(): Promise<{ status: 'failed'; progress: number; stage: string; error: string }> {
    return { status: 'failed', progress: 0, stage: 'Not a compute provider', error: 'Coordinator only' };
  }

  async cancelJob(): Promise<boolean> {
    return false;
  }

  async retrieveOutput(): Promise<Blob | null> {
    return null;
  }

  async cleanupTempFiles(): Promise<{ ok: boolean; removedItems: number; detail: string }> {
    return { ok: true, removedItems: 0, detail: 'Coordinator stores no media files.' };
  }

  async disconnect(): Promise<void> {}
}
