import fs from 'node:fs';
import path from 'node:path';
import {
  checkFreeCloudAction,
  evaluateFreeCloudQuota,
  getPeriodKeys,
  sanitizeFreeCloudLimits,
  type CloudAdapterStatuses,
  type FreeCloudLimitsConfig,
  type FreeCloudQuotaSnapshot,
  type FreeCloudUsageCounters,
  type QuotaCheckResult,
} from '../engine/freeCloudPolicy';
import {
  MEDIA_DIR,
  PROXIES_DIR,
  RENDER_DIR,
  UPLOADS_DIR,
  WORKSPACE_ROOT,
  resolveConfinedPath,
} from './renderEngine';

interface PersistedLedger {
  periodDayKey: string;
  periodMonthKey: string;
  dailyJobsUsed: number;
  coordRequestsToday: number;
  classAOpsMonth: number;
  classBOpsMonth: number;
}

const LEDGER_PATH = resolveConfinedPath(WORKSPACE_ROOT, 'free_cloud_quota.json');

function measureDirectoryRecursive(dirPath: string): { bytes: number; files: number } {
  if (!fs.existsSync(dirPath)) return { bytes: 0, files: 0 };
  let bytes = 0;
  let files = 0;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = resolveConfinedPath(dirPath, entry.name);
      if (entry.isDirectory()) {
        const sub = measureDirectoryRecursive(fullPath);
        bytes += sub.bytes;
        files += sub.files;
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(fullPath);
          bytes += stat.size;
          files += 1;
        } catch {
          // ignore transient file vanished during cleanup
        }
      }
    }
  } catch {
    // ignore read error
  }
  return { bytes, files };
}

function clearDirectoryContents(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let removedFiles = 0;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = resolveConfinedPath(dirPath, entry.name);
      try {
        fs.rmSync(fullPath, { recursive: true, force: true });
        removedFiles += 1;
      } catch {
        // ignore busy file
      }
    }
  } catch {
    // ignore
  }
  return removedFiles;
}

function loadLimitsFromEnv(): FreeCloudLimitsConfig {
  const dailyJobLimit = Number(process.env.FREE_CLOUD_DAILY_JOB_LIMIT);
  const storageCapMb = Number(process.env.FREE_CLOUD_STORAGE_CAP_MB);
  const coordDailyCap = Number(process.env.FREE_CLOUD_DAILY_COORD_REQUESTS_CAP);
  const maxDurationSec = Number(process.env.FREE_CLOUD_MAX_JOB_DURATION_SEC);

  return sanitizeFreeCloudLimits({
    dailyJobLimit: Number.isFinite(dailyJobLimit) && dailyJobLimit > 0 ? dailyJobLimit : undefined,
    storageCapBytes:
      Number.isFinite(storageCapMb) && storageCapMb > 0 ? storageCapMb * 1024 * 1024 : undefined,
    coordRequestsDailyCap:
      Number.isFinite(coordDailyCap) && coordDailyCap > 0 ? coordDailyCap : undefined,
    maxJobDurationSec:
      Number.isFinite(maxDurationSec) && maxDurationSec > 0 ? maxDurationSec : undefined,
  });
}

export class FreeCloudQuotaManager {
  private readonly limits: FreeCloudLimitsConfig;
  private readonly getAdapters: () => CloudAdapterStatuses;
  private ledger: PersistedLedger;
  private activeConcurrentJobs = 0;

  constructor(getAdapters: () => CloudAdapterStatuses) {
    this.limits = loadLimitsFromEnv();
    this.getAdapters = getAdapters;
    this.ledger = this.loadLedger();
  }

  private loadLedger(): PersistedLedger {
    const { dayKey, monthKey } = getPeriodKeys();
    const fallback: PersistedLedger = {
      periodDayKey: dayKey,
      periodMonthKey: monthKey,
      dailyJobsUsed: 0,
      coordRequestsToday: 0,
      classAOpsMonth: 0,
      classBOpsMonth: 0,
    };
    try {
      if (!fs.existsSync(LEDGER_PATH)) return fallback;
      const raw = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8')) as Partial<PersistedLedger>;
      const sameDay = raw.periodDayKey === dayKey;
      const sameMonth = raw.periodMonthKey === monthKey;
      return {
        periodDayKey: dayKey,
        periodMonthKey: monthKey,
        dailyJobsUsed: sameDay && Number.isFinite(raw.dailyJobsUsed) ? Math.max(0, Number(raw.dailyJobsUsed)) : 0,
        coordRequestsToday:
          sameDay && Number.isFinite(raw.coordRequestsToday) ? Math.max(0, Number(raw.coordRequestsToday)) : 0,
        classAOpsMonth:
          sameMonth && Number.isFinite(raw.classAOpsMonth) ? Math.max(0, Number(raw.classAOpsMonth)) : 0,
        classBOpsMonth:
          sameMonth && Number.isFinite(raw.classBOpsMonth) ? Math.max(0, Number(raw.classBOpsMonth)) : 0,
      };
    } catch {
      return fallback;
    }
  }

  private rolloverIfNeeded() {
    const { dayKey, monthKey } = getPeriodKeys();
    let changed = false;
    if (this.ledger.periodDayKey !== dayKey) {
      this.ledger.periodDayKey = dayKey;
      this.ledger.dailyJobsUsed = 0;
      this.ledger.coordRequestsToday = 0;
      changed = true;
    }
    if (this.ledger.periodMonthKey !== monthKey) {
      this.ledger.periodMonthKey = monthKey;
      this.ledger.classAOpsMonth = 0;
      this.ledger.classBOpsMonth = 0;
      changed = true;
    }
    if (changed) this.persistLedger();
  }

  private persistLedger() {
    try {
      fs.writeFileSync(LEDGER_PATH, JSON.stringify(this.ledger, null, 2), 'utf8');
    } catch {
      // ignore non-fatal persistence failure
    }
  }

  measureWorkspaceStorage(): { bytes: number; files: number } {
    const m = measureDirectoryRecursive(MEDIA_DIR);
    const p = measureDirectoryRecursive(PROXIES_DIR);
    const r = measureDirectoryRecursive(RENDER_DIR);
    const u = measureDirectoryRecursive(UPLOADS_DIR);
    return {
      bytes: m.bytes + p.bytes + r.bytes + u.bytes,
      files: m.files + p.files + r.files + u.files,
    };
  }

  getSnapshot(): FreeCloudQuotaSnapshot {
    this.rolloverIfNeeded();
    const disk = this.measureWorkspaceStorage();
    const usage: FreeCloudUsageCounters = {
      periodDayKey: this.ledger.periodDayKey,
      periodMonthKey: this.ledger.periodMonthKey,
      dailyJobsUsed: this.ledger.dailyJobsUsed,
      activeConcurrentJobs: this.activeConcurrentJobs,
      storageUsedBytes: disk.bytes,
      storageFileCount: disk.files,
      coordRequestsToday: this.ledger.coordRequestsToday,
      classAOpsMonth: this.ledger.classAOpsMonth,
      classBOpsMonth: this.ledger.classBOpsMonth,
    };
    return evaluateFreeCloudQuota(usage, this.limits, this.getAdapters());
  }

  checkUpload(fileSizeBytes: number): { check: QuotaCheckResult; snapshot: FreeCloudQuotaSnapshot } {
    const snapshot = this.getSnapshot();
    return {
      check: checkFreeCloudAction(snapshot, { type: 'upload', fileSizeBytes }),
      snapshot,
    };
  }

  checkProxy(): { check: QuotaCheckResult; snapshot: FreeCloudQuotaSnapshot } {
    const snapshot = this.getSnapshot();
    return {
      check: checkFreeCloudAction(snapshot, { type: 'proxy' }),
      snapshot,
    };
  }

  checkRender(durationSec: number): { check: QuotaCheckResult; snapshot: FreeCloudQuotaSnapshot } {
    const snapshot = this.getSnapshot();
    return {
      check: checkFreeCloudAction(snapshot, { type: 'render', durationSec }),
      snapshot,
    };
  }

  recordCoordRequest(opKind: 'classA' | 'classB' | 'none' = 'none') {
    this.rolloverIfNeeded();
    this.ledger.coordRequestsToday += 1;
    if (opKind === 'classA') this.ledger.classAOpsMonth += 1;
    if (opKind === 'classB') this.ledger.classBOpsMonth += 1;
    this.persistLedger();
  }

  acquireJobSlot(): FreeCloudQuotaSnapshot {
    this.rolloverIfNeeded();
    this.ledger.dailyJobsUsed += 1;
    this.ledger.coordRequestsToday += 1;
    this.ledger.classAOpsMonth += 1;
    this.activeConcurrentJobs += 1;
    this.persistLedger();
    return this.getSnapshot();
  }

  releaseJobSlot() {
    this.activeConcurrentJobs = Math.max(0, this.activeConcurrentJobs - 1);
  }

  recordCompletedLightJob() {
    this.rolloverIfNeeded();
    this.ledger.dailyJobsUsed += 1;
    this.ledger.coordRequestsToday += 1;
    this.ledger.classAOpsMonth += 1;
    this.persistLedger();
  }

  cleanupWorkspaceStorage(): { removedItems: number; snapshot: FreeCloudQuotaSnapshot } {
    const removedItems =
      clearDirectoryContents(MEDIA_DIR) +
      clearDirectoryContents(PROXIES_DIR) +
      clearDirectoryContents(RENDER_DIR) +
      clearDirectoryContents(UPLOADS_DIR);
    return {
      removedItems,
      snapshot: this.getSnapshot(),
    };
  }
}
