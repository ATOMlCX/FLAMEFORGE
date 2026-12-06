/**
 * Pure Limited-Free-Cloud Policy & Quota Engine (Budget: ₹0)
 *
 * Shared between backend enforcement and frontend UI/routing.
 * Enforces strict free-tier caps with zero paid fallback under any circumstances.
 */

export const FREE_TIER_PROVIDER_SPECS = {
  cloudflareWorkersFree: {
    name: 'Cloudflare Workers (Free)',
    dailyRequestLimit: 100_000,
    cpuTimeMsPerInvocation: 10,
    memoryLimitMB: 128,
    subrequestsPerInvocation: 50,
    creditCardRequired: false,
    supportsFFmpegRendering: false as const,
    role: 'Lightweight coordination, auth checks, job status & quota metadata only.',
  },
  cloudflareR2Free: {
    name: 'Cloudflare R2 (Free Allowance)',
    monthlyStorageBytes: 10 * 1024 * 1024 * 1024, // 10 GB-months
    monthlyClassAOps: 1_000_000,
    monthlyClassBOps: 10_000_000,
    egressFees: 0,
    creditCardRequired: true, // Verified: Cloudflare requires payment method on file to activate R2
    supportsFFmpegRendering: false as const,
    role: 'Optional object storage only (no video rendering). Disabled unless owner explicitly configures credentials.',
  },
  freeComputeAssessment: {
    heavyRenderingDefault: 'local' as const,
    summary:
      'No always-on, card-free commercial cloud tier supports unrestricted multi-tenant FFmpeg rendering (Render Free: 512 MB RAM & 15m spin-down; HF Spaces Free: throttled/ephemeral containers; GitHub Actions Free: async CI batch only). Heavy rendering stays local by default with a strictly capped optional free-cloud adapter.',
  },
} as const;

export type FreeCloudQuotaDenialCode =
  | 'QUOTA_JOBS_EXHAUSTED'
  | 'QUOTA_STORAGE_EXHAUSTED'
  | 'QUOTA_OPS_EXHAUSTED'
  | 'QUOTA_DURATION_EXCEEDED'
  | 'QUOTA_CONCURRENCY_LIMIT'
  | 'QUOTA_FILE_TOO_LARGE'
  | 'CLOUD_RENDER_DISABLED';

export interface FreeCloudLimitsConfig {
  dailyJobLimit: number;
  maxConcurrentJobs: number;
  maxJobDurationSec: number;
  storageCapBytes: number;
  maxUploadFileBytes: number;
  coordRequestsDailyCap: number;
  classAOpsMonthlyCap: number;
  classBOpsMonthlyCap: number;
}

export interface FreeCloudUsageCounters {
  periodDayKey: string;
  periodMonthKey: string;
  dailyJobsUsed: number;
  activeConcurrentJobs: number;
  storageUsedBytes: number;
  storageFileCount: number;
  coordRequestsToday: number;
  classAOpsMonth: number;
  classBOpsMonth: number;
}

export interface CloudAdapterStatuses {
  coordinator: {
    provider: 'cloudflare-workers-free' | 'local-coordinator';
    configured: boolean;
    active: boolean;
    role: string;
    limitsSummary: string;
  };
  storage: {
    provider: 'cloudflare-r2-free' | 'local-workspace-storage';
    configured: boolean;
    active: boolean;
    role: string;
    supportsRendering: false;
    requiresCardWarning: boolean;
  };
  renderWorker: {
    provider: 'external-free-adapter' | 'local-ffmpeg-capped' | 'local-browser-only';
    configured: boolean;
    available: boolean;
    role: string;
  };
}

export interface FreeCloudQuotaSnapshot {
  architecture: 'limited-free-cloud';
  budgetInr: 0;
  paidFallbackAllowed: false;
  periodDayKey: string;
  periodMonthKey: string;
  status: 'available' | 'warning' | 'exhausted';
  storage: {
    usedBytes: number;
    capBytes: number;
    fileCount: number;
    percentUsed: number;
    r2FreeAllowanceBytes: number;
    maxUploadFileBytes: number;
    exhausted: boolean;
  };
  jobs: {
    dailyUsed: number;
    dailyLimit: number;
    remainingToday: number;
    activeConcurrent: number;
    maxConcurrent: number;
    maxJobDurationSec: number;
    percentUsed: number;
    exhausted: boolean;
  };
  operations: {
    coordRequestsToday: number;
    coordRequestsDailyCap: number;
    coordPercentUsed: number;
    classAOpsMonth: number;
    classAOpsMonthlyCap: number;
    classBOpsMonth: number;
    classBOpsMonthlyCap: number;
    exhausted: boolean;
  };
  adapters: CloudAdapterStatuses;
  canAcceptCloudUpload: boolean;
  canAcceptCloudProxy: boolean;
  canAcceptCloudRender: boolean;
  warningReasons: string[];
  exhaustedReasons: string[];
  updatedAt: number;
}

export interface QuotaCheckResult {
  allowed: boolean;
  code?: FreeCloudQuotaDenialCode;
  reason?: string;
  shouldFallbackLocal: boolean;
  paidFallbackAllowed: false;
}

// Conservative hard safety ceilings well below Cloudflare Workers/R2 free allowances
export const DEFAULT_FREE_CLOUD_LIMITS: FreeCloudLimitsConfig = {
  dailyJobLimit: 5,
  maxConcurrentJobs: 1,
  maxJobDurationSec: 120,
  storageCapBytes: 512 * 1024 * 1024, // 512 MB workspace cap (<< 10 GB R2 free tier)
  maxUploadFileBytes: 100 * 1024 * 1024, // 100 MB per file in limited-free-cloud
  coordRequestsDailyCap: 2_500, // << 100,000 Workers Free req/day
  classAOpsMonthlyCap: 50_000, // << 1,000,000 R2 Class A free ops/month
  classBOpsMonthlyCap: 500_000, // << 10,000,000 R2 Class B free ops/month
};

// Absolute ceiling so misconfigured env vars can NEVER exceed free tiers
export const HARD_FREE_TIER_MAX_STORAGE_BYTES = 8 * 1024 * 1024 * 1024; // 8 GB safety ceiling (< 10 GB R2 free)
export const HARD_FREE_TIER_MAX_DAILY_COORD_REQUESTS = 80_000; // < 100k Workers Free/day
export const HARD_FREE_TIER_MAX_DAILY_JOBS = 25;

export function sanitizeFreeCloudLimits(
  overrides?: Partial<FreeCloudLimitsConfig>
): FreeCloudLimitsConfig {
  const dailyJobLimit = Math.max(
    1,
    Math.min(
      HARD_FREE_TIER_MAX_DAILY_JOBS,
      Math.floor(overrides?.dailyJobLimit ?? DEFAULT_FREE_CLOUD_LIMITS.dailyJobLimit)
    )
  );
  const storageCapBytes = Math.max(
    16 * 1024 * 1024,
    Math.min(
      HARD_FREE_TIER_MAX_STORAGE_BYTES,
      Math.floor(overrides?.storageCapBytes ?? DEFAULT_FREE_CLOUD_LIMITS.storageCapBytes)
    )
  );
  const coordRequestsDailyCap = Math.max(
    100,
    Math.min(
      HARD_FREE_TIER_MAX_DAILY_COORD_REQUESTS,
      Math.floor(overrides?.coordRequestsDailyCap ?? DEFAULT_FREE_CLOUD_LIMITS.coordRequestsDailyCap)
    )
  );
  const maxJobDurationSec = Math.max(
    15,
    Math.min(300, Math.floor(overrides?.maxJobDurationSec ?? DEFAULT_FREE_CLOUD_LIMITS.maxJobDurationSec))
  );
  const maxUploadFileBytes = Math.min(
    storageCapBytes,
    Math.max(5 * 1024 * 1024, Math.floor(overrides?.maxUploadFileBytes ?? DEFAULT_FREE_CLOUD_LIMITS.maxUploadFileBytes))
  );
  return {
    dailyJobLimit,
    maxConcurrentJobs: Math.max(1, Math.min(2, Math.floor(overrides?.maxConcurrentJobs ?? 1))),
    maxJobDurationSec,
    storageCapBytes,
    maxUploadFileBytes,
    coordRequestsDailyCap,
    classAOpsMonthlyCap: Math.min(800_000, overrides?.classAOpsMonthlyCap ?? DEFAULT_FREE_CLOUD_LIMITS.classAOpsMonthlyCap),
    classBOpsMonthlyCap: Math.min(8_000_000, overrides?.classBOpsMonthlyCap ?? DEFAULT_FREE_CLOUD_LIMITS.classBOpsMonthlyCap),
  };
}

export function getPeriodKeys(now = new Date()): { dayKey: string; monthKey: string } {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = String(now.getUTCDate()).padStart(2, '0');
  return {
    dayKey: `${year}-${month}-${day}`,
    monthKey: `${year}-${month}`,
  };
}

export function evaluateFreeCloudQuota(
  usage: FreeCloudUsageCounters,
  limits: FreeCloudLimitsConfig,
  adapters: CloudAdapterStatuses,
  nowMs = Date.now()
): FreeCloudQuotaSnapshot {
  const storagePct = Math.min(100, Math.round((usage.storageUsedBytes / Math.max(1, limits.storageCapBytes)) * 100));
  const jobsPct = Math.min(100, Math.round((usage.dailyJobsUsed / Math.max(1, limits.dailyJobLimit)) * 100));
  const coordPct = Math.min(
    100,
    Math.round((usage.coordRequestsToday / Math.max(1, limits.coordRequestsDailyCap)) * 100)
  );

  const storageExhausted = usage.storageUsedBytes >= limits.storageCapBytes;
  const jobsExhausted = usage.dailyJobsUsed >= limits.dailyJobLimit;
  const opsExhausted =
    usage.coordRequestsToday >= limits.coordRequestsDailyCap ||
    usage.classAOpsMonth >= limits.classAOpsMonthlyCap ||
    usage.classBOpsMonth >= limits.classBOpsMonthlyCap;

  const exhaustedReasons: string[] = [];
  const warningReasons: string[] = [];

  if (jobsExhausted) {
    exhaustedReasons.push(
      `Daily free cloud job limit reached (${usage.dailyJobsUsed}/${limits.dailyJobLimit}). Resets at 00:00 UTC — falling back to Local Device Processing.`
    );
  } else if (jobsPct >= 80) {
    warningReasons.push(
      `Daily free cloud jobs nearly full (${usage.dailyJobsUsed}/${limits.dailyJobLimit}).`
    );
  }

  if (storageExhausted) {
    const capMb = Math.round(limits.storageCapBytes / (1024 * 1024));
    exhaustedReasons.push(
      `Free cloud storage cap reached (${capMb} MB). Free up cloud workspace space or continue in Local Mode.`
    );
  } else if (storagePct >= 80) {
    warningReasons.push(`Free cloud storage at ${storagePct}% capacity.`);
  }

  if (opsExhausted) {
    exhaustedReasons.push(
      'Free coordination/storage operation allowance reached — cloud endpoints paused to prevent paid overages.'
    );
  } else if (coordPct >= 80) {
    warningReasons.push(`Daily coordination requests at ${coordPct}% of free safety cap.`);
  }

  if (!adapters.renderWorker.available) {
    exhaustedReasons.push(
      'No free cloud FFmpeg worker is active — heavy rendering runs locally on your device.'
    );
  }

  const canAcceptCloudUpload = !storageExhausted && !opsExhausted;
  const canAcceptCloudProxy =
    adapters.renderWorker.available && !storageExhausted && !jobsExhausted && !opsExhausted;
  const canAcceptCloudRender =
    adapters.renderWorker.available && !storageExhausted && !jobsExhausted && !opsExhausted;

  const status: FreeCloudQuotaSnapshot['status'] =
    exhaustedReasons.length > 0 ? 'exhausted' : warningReasons.length > 0 ? 'warning' : 'available';

  return {
    architecture: 'limited-free-cloud',
    budgetInr: 0,
    paidFallbackAllowed: false,
    periodDayKey: usage.periodDayKey,
    periodMonthKey: usage.periodMonthKey,
    status,
    storage: {
      usedBytes: usage.storageUsedBytes,
      capBytes: limits.storageCapBytes,
      fileCount: usage.storageFileCount,
      percentUsed: storagePct,
      r2FreeAllowanceBytes: FREE_TIER_PROVIDER_SPECS.cloudflareR2Free.monthlyStorageBytes,
      maxUploadFileBytes: limits.maxUploadFileBytes,
      exhausted: storageExhausted,
    },
    jobs: {
      dailyUsed: usage.dailyJobsUsed,
      dailyLimit: limits.dailyJobLimit,
      remainingToday: Math.max(0, limits.dailyJobLimit - usage.dailyJobsUsed),
      activeConcurrent: usage.activeConcurrentJobs,
      maxConcurrent: limits.maxConcurrentJobs,
      maxJobDurationSec: limits.maxJobDurationSec,
      percentUsed: jobsPct,
      exhausted: jobsExhausted,
    },
    operations: {
      coordRequestsToday: usage.coordRequestsToday,
      coordRequestsDailyCap: limits.coordRequestsDailyCap,
      coordPercentUsed: coordPct,
      classAOpsMonth: usage.classAOpsMonth,
      classAOpsMonthlyCap: limits.classAOpsMonthlyCap,
      classBOpsMonth: usage.classBOpsMonth,
      classBOpsMonthlyCap: limits.classBOpsMonthlyCap,
      exhausted: opsExhausted,
    },
    adapters,
    canAcceptCloudUpload,
    canAcceptCloudProxy,
    canAcceptCloudRender,
    warningReasons,
    exhaustedReasons,
    updatedAt: nowMs,
  };
}

export function checkFreeCloudAction(
  snapshot: FreeCloudQuotaSnapshot,
  action:
    | { type: 'upload'; fileSizeBytes: number }
    | { type: 'proxy' }
    | { type: 'render'; durationSec: number }
): QuotaCheckResult {
  if (snapshot.operations.exhausted) {
    return {
      allowed: false,
      code: 'QUOTA_OPS_EXHAUSTED',
      reason:
        'Free cloud API operation quota reached (₹0 limit). Switching to Local Processing — paid fallback is disabled.',
      shouldFallbackLocal: true,
      paidFallbackAllowed: false,
    };
  }

  if (action.type === 'upload') {
    if (action.fileSizeBytes > snapshot.storage.maxUploadFileBytes) {
      const maxMb = Math.round(snapshot.storage.maxUploadFileBytes / (1024 * 1024));
      return {
        allowed: false,
        code: 'QUOTA_FILE_TOO_LARGE',
        reason: `File exceeds the ${maxMb} MB free-cloud per-file limit. Keeping media in Local Mode (IndexedDB).`,
        shouldFallbackLocal: true,
        paidFallbackAllowed: false,
      };
    }
    if (snapshot.storage.usedBytes + action.fileSizeBytes > snapshot.storage.capBytes) {
      const capMb = Math.round(snapshot.storage.capBytes / (1024 * 1024));
      return {
        allowed: false,
        code: 'QUOTA_STORAGE_EXHAUSTED',
        reason: `Free cloud storage limit (${capMb} MB) would be exceeded. Clear cloud workspace storage or continue locally at zero cost.`,
        shouldFallbackLocal: true,
        paidFallbackAllowed: false,
      };
    }
    return { allowed: true, shouldFallbackLocal: false, paidFallbackAllowed: false };
  }

  if (!snapshot.adapters.renderWorker.available) {
    return {
      allowed: false,
      code: 'CLOUD_RENDER_DISABLED',
      reason: 'No free cloud rendering worker is configured. Processing locally on your device.',
      shouldFallbackLocal: true,
      paidFallbackAllowed: false,
    };
  }

  if (snapshot.storage.exhausted) {
    return {
      allowed: false,
      code: 'QUOTA_STORAGE_EXHAUSTED',
      reason: 'Free cloud storage cap reached. Clear workspace storage or render locally on your device.',
      shouldFallbackLocal: true,
      paidFallbackAllowed: false,
    };
  }

  if (snapshot.jobs.exhausted) {
    return {
      allowed: false,
      code: 'QUOTA_JOBS_EXHAUSTED',
      reason: `Daily free cloud job limit reached (${snapshot.jobs.dailyUsed}/${snapshot.jobs.dailyLimit}). Automatically falling back to Local Device Processing.`,
      shouldFallbackLocal: true,
      paidFallbackAllowed: false,
    };
  }

  if (action.type === 'render') {
    if (snapshot.jobs.activeConcurrent >= snapshot.jobs.maxConcurrent) {
      return {
        allowed: false,
        code: 'QUOTA_CONCURRENCY_LIMIT',
        reason: `Free tier allows ${snapshot.jobs.maxConcurrent} cloud render job at a time. Wait for it to finish or export locally.`,
        shouldFallbackLocal: true,
        paidFallbackAllowed: false,
      };
    }
    if (action.durationSec > snapshot.jobs.maxJobDurationSec) {
      return {
        allowed: false,
        code: 'QUOTA_DURATION_EXCEEDED',
        reason: `Timeline (${Math.round(action.durationSec)}s) exceeds the ${snapshot.jobs.maxJobDurationSec}s free-cloud render cap. Export locally with unlimited duration.`,
        shouldFallbackLocal: true,
        paidFallbackAllowed: false,
      };
    }
  }

  return { allowed: true, shouldFallbackLocal: false, paidFallbackAllowed: false };
}

/**
 * Validates optional external HTTPS adapter endpoints (Cloudflare Workers / R2 / external worker)
 * to block unsafe schemes and loopback/private/link-local addresses.
 */
export function isSafeExternalHttpsEndpoint(rawUrl: string | undefined): boolean {
  if (!rawUrl || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || host === '::1' || host === '[::1]') return false;
    if (/^127\./.test(host)) return false;
    if (/^10\./.test(host)) return false;
    if (/^192\.168\./.test(host)) return false;
    if (/^169\.254\./.test(host)) return false;
    if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(host)) return false;
    if (/^0\./.test(host) || host.endsWith('.local') || host.endsWith('.internal')) return false;
    return true;
  } catch {
    return false;
  }
}
