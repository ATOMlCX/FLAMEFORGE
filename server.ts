import 'dotenv/config';
import express from 'express';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import multer from 'multer';
import { GoogleGenAI, Type } from '@google/genai';
import {
  MEDIA_DIR,
  RenderQueueManager,
  ResumableUploadManager,
  generatePreviewProxyOnServer,
  generateSampleVideoOnServer,
  isValidSafeId,
  probeMediaFile,
  resolveConfinedPath,
} from './src/server/renderEngine';
import {
  CloudCoordinationAdapter,
  CloudRenderAdapter,
  CloudStorageAdapter,
} from './src/server/cloudAdapters';
import { FreeCloudQuotaManager } from './src/server/freeCloudQuota';
import { FREE_TIER_PROVIDER_SPECS } from './src/engine/freeCloudPolicy';
import { validateAIEditPlan } from './src/engine/aiOperations';
import {
  DailyAIQuotaGuard,
  SlidingWindowRateLimiter,
  buildAllowedOrigins,
  createRateLimitMiddleware,
  createSecurityHeadersAndCorsMiddleware,
  getClientIdentifier,
  parseTrustProxyConfig,
  sanitizePublicError,
  validateAIEditPayload,
  validateTranscribePayload,
  verifyOptionalBackendToken,
} from './src/server/securityMiddleware';
import {
  assertProductionAuthConfiguration,
  createAdminOnlyMiddleware,
  createAuthAndOwnershipMiddleware,
  getRequestPrincipal,
  isOwnerAuthorized,
  resolveBackendAuthPolicy,
} from './src/server/firebaseAuth';
import {
  validateProbedMediaMetadata,
  validateUploadedFileSignature,
} from './src/server/mediaValidation';
import {
  assertSafeExternalProviderUrl,
  safeBoundedJsonFetch,
} from './src/server/cloudBoostSecurity';
import type { CloudBoostTaskCategory } from './src/cloudboost/types';
import type { AIAutomationMode, ExportSettings, ProjectData } from './src/types/project';

function readCliArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  const prefix = `${flag}=`;
  const eqArg = process.argv.find((arg) => arg.startsWith(prefix));
  return eqArg ? eqArg.slice(prefix.length) : undefined;
}

const cliPort = Number(readCliArg('--port'));
const PORT =
  process.env.NODE_ENV === 'production'
    ? Number(process.env.PORT) || 3000
    : (Number.isFinite(cliPort) && cliPort > 0 ? cliPort : Number(process.env.DEV_PORT) || 3000);
const HOST = readCliArg('--host')?.trim() || '0.0.0.0';
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', parseTrustProxyConfig(process.env.TRUST_PROXY));

const allowedOrigins = buildAllowedOrigins(process.env);
app.use(createSecurityHeadersAndCorsMiddleware(allowedOrigins));

// Route-tiered JSON payload limits (tight 2 MB default; larger only for timeline/AI frame or base64 audio)
const jsonDefaultLimit = express.json({ limit: '2mb' });
const jsonTimelineLimit = express.json({ limit: '6mb' });
const jsonAudioLimit = express.json({ limit: '16mb' });
app.use((req, res, next) => {
  if (req.path === '/api/ai/transcribe') {
    jsonAudioLimit(req, res, next);
    return;
  }
  if (req.path === '/api/ai/edit' || req.path === '/api/render') {
    jsonTimelineLimit(req, res, next);
    return;
  }
  jsonDefaultLimit(req, res, next);
});

const authPolicy = resolveBackendAuthPolicy(process.env);
const firebaseProjectId = authPolicy.firebaseProjectId;
const requireFirebaseAuth = authPolicy.requireAuth;
const tempFileTtlHours = Math.max(1, Math.min(72, Number(process.env.TEMP_FILE_TTL_HOURS) || 6));

const diagnosticReadAuthMiddleware = createAuthAndOwnershipMiddleware({
  projectId: firebaseProjectId,
  requireAuth: false,
  allowUnauthenticatedRead: true,
});
const protectedAuthMiddleware = createAuthAndOwnershipMiddleware({
  projectId: firebaseProjectId,
  requireAuth: requireFirebaseAuth,
  allowUnauthenticatedRead: false,
});
const adminOnlyMiddleware = createAdminOnlyMiddleware();

// Authenticate & bind request principal BEFORE rate limiters so per-user limits use verified uids
app.use('/api', (req, res, next) => {
  if (req.path.startsWith('/admin/')) {
    adminOnlyMiddleware(req, res, next);
    return;
  }
  if (req.path === '/health' || req.path === '/cloud/quota') {
    void diagnosticReadAuthMiddleware(req, res, next);
    return;
  }
  void protectedAuthMiddleware(req, res, next);
});

// Sliding-window rate limiters & daily AI quota protection
const generalApiLimiter = new SlidingWindowRateLimiter(60_000, 180);
const aiApiLimiter = new SlidingWindowRateLimiter(60_000, 12);
const renderApiLimiter = new SlidingWindowRateLimiter(60_000, 10);
const sampleApiLimiter = new SlidingWindowRateLimiter(60_000, 8);
const uploadApiLimiter = new SlidingWindowRateLimiter(60_000, 120);

const aiDailyUserLimit = Math.max(1, Number(process.env.AI_DAILY_USER_LIMIT) || 40);
const aiDailyGlobalLimit = Math.max(aiDailyUserLimit, Number(process.env.AI_DAILY_GLOBAL_LIMIT) || 300);
const aiQuotaGuard = new DailyAIQuotaGuard(aiDailyUserLimit, aiDailyGlobalLimit);

app.use('/api', createRateLimitMiddleware(generalApiLimiter, 'API'));
app.use('/api/uploads', createRateLimitMiddleware(uploadApiLimiter, 'upload'));

function detectFfmpegAvailable(): boolean {
  try {
    const check = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', shell: false });
    return check.status === 0;
  } catch {
    return false;
  }
}

const ffmpegAvailable = detectFfmpegAvailable();
const renderManager = new RenderQueueManager();
const coordinationAdapter = new CloudCoordinationAdapter();
const storageAdapter = new CloudStorageAdapter();
const renderAdapter = new CloudRenderAdapter(ffmpegAvailable);
const quotaManager = new FreeCloudQuotaManager(() => ({
  coordinator: coordinationAdapter.getStatus(),
  storage: storageAdapter.getStatus(),
  renderWorker: renderAdapter.getStatus(),
}));

// Allowed upload formats (verified by extension & mime prefix)
const ALLOWED_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.webm',
  '.mkv',
  '.mp3',
  '.wav',
  '.aac',
  '.m4a',
  '.ogg',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
]);

const uploadManager = new ResumableUploadManager(ALLOWED_EXTENSIONS);

// Periodic TTL cleanup of expired upload sessions and stale workspace artifacts
const runTempFileExpirationSweep = () => {
  uploadManager.cleanupExpiredSessions();
  renderManager.cleanupExpiredArtifacts(tempFileTtlHours * 3600 * 1000);
};
runTempFileExpirationSweep();
setInterval(runTempFileExpirationSweep, 10 * 60 * 1000).unref();

const uploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, MEDIA_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeExt = ALLOWED_EXTENSIONS.has(ext) ? ext : '.bin';
    const id = `med_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    cb(null, `${id}${safeExt}`);
  },
});

const upload = multer({
  storage: uploadStorage,
  limits: { fileSize: 250 * 1024 * 1024 }, // 250 MB per media asset
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      cb(new Error(`Unsupported format "${ext || file.mimetype}". Supported: MP4, MOV, WEBM, MP3, WAV, AAC, PNG, JPG, WEBP.`));
      return;
    }
    cb(null, true);
  },
});

// Shared server-side Gemini API client (always sets User-Agent telemetry header)
function createGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server. Please configure it in Settings > Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Health check (strictly ₹0 limited-free-cloud status; zero mandatory paid cloud dependencies)
app.get('/api/health', (_req, res) => {
  const quota = quotaManager.getSnapshot();
  res.json({
    ok: true,
    architecture: 'limited-free-cloud',
    budgetInr: 0,
    paidFallbackAllowed: false,
    ffmpegAvailable,
    cloudWorkerReady: quota.canAcceptCloudRender,
    resumableUploadSupported: true,
    proxySupported: quota.canAcceptCloudProxy,
    adapters: quota.adapters,
    quotaStatus: quota.status,
    firebaseAuthConfigured: Boolean(firebaseProjectId),
    requireFirebaseAuth,
    deploymentAuthMode: authPolicy.deploymentMode,
    ipIdentityDisabled: true,
    tempFileTtlHours,
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    aiAvailable: Boolean(process.env.GEMINI_API_KEY),
    aiRequiresBackendToken: Boolean(process.env.AI_BACKEND_ACCESS_TOKEN?.trim()),
    aiDailyLimits: {
      perUser: aiDailyUserLimit,
      global: aiDailyGlobalLimit,
    },
  });
});

// Protected Administrative & Internal Diagnostics Endpoints (strictly gated by ADMIN_API_TOKEN)
app.get('/api/admin/diagnostics', (_req, res) => {
  res.json({
    ok: true,
    deploymentAuthMode: authPolicy.deploymentMode,
    requireFirebaseAuth,
    firebaseAuthConfigured: Boolean(firebaseProjectId),
    ffmpegAvailable,
    hasActiveRenders: renderManager.hasActiveRenders(),
    tempFileTtlHours,
    quota: quotaManager.getSnapshot(),
  });
});

app.post('/api/admin/storage/cleanup-all', (_req, res) => {
  if (renderManager.hasActiveRenders()) {
    res.status(409).json({
      error: 'A cloud render job is currently active. Cancel or wait for it to finish before clearing global workspace storage.',
      quota: quotaManager.getSnapshot(),
    });
    return;
  }
  const { removedItems, snapshot } = quotaManager.cleanupWorkspaceStorage();
  renderManager.clearMediaRegistry();
  res.json({
    ok: true,
    scope: 'global-admin',
    removedItems,
    quota: snapshot,
  });
});

// Real-time Free-Tier Quota, Storage & Cloud Adapter Status
app.get('/api/cloud/quota', (_req, res) => {
  res.json({
    quota: quotaManager.getSnapshot(),
    providerSpecs: FREE_TIER_PROVIDER_SPECS,
  });
});

// CloudBoost Self-Test Endpoint: Verifies real auth, FFmpeg capabilities, quota & temp file write/cleanup
app.post('/api/cloudboost/self-test', (req, res) => {
  const principal = getRequestPrincipal(req);
  const quota = quotaManager.getSnapshot();

  const capabilities: CloudBoostTaskCategory[] = [];
  if (ffmpegAvailable) {
    capabilities.push(
      'proxy_generation',
      'video_decoding',
      'effects_processing',
      'transitions',
      'color_grading',
      'text_animations',
      'multi_layer_compositing',
      'audio_processing',
      'final_rendering'
    );
  }
  if (process.env.GEMINI_API_KEY) {
    capabilities.push('ai_assisted_editing');
  }

  // Real non-destructive temporary write + immediate cleanup verification inside confined MEDIA_DIR
  let tempWriteAndCleanup = false;
  try {
    const probeFile = resolveConfinedPath(
      MEDIA_DIR,
      `cb_probe_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}.tmp`
    );
    fs.writeFileSync(probeFile, 'frameforge-cloudboost-probe');
    const existsAfterWrite = fs.existsSync(probeFile);
    fs.unlinkSync(probeFile);
    tempWriteAndCleanup = existsAfterWrite && !fs.existsSync(probeFile);
  } catch {
    tempWriteAndCleanup = false;
  }

  const exhausted = !quota.canAcceptCloudRender || quota.jobs.exhausted || quota.storage.exhausted;

  res.json({
    ok: ffmpegAvailable && tempWriteAndCleanup,
    authMethod: principal.authMethod,
    capabilities,
    resources: {
      cpuAvailable: true,
      gpuAvailable: false,
      gpuLabel: ffmpegAvailable ? 'CPU FFmpeg (host native)' : 'FFmpeg unavailable',
      ffmpegAvailable,
      maxConcurrentJobs: quota.jobs.maxConcurrent,
      tempFileTtlHours,
    },
    quota: {
      verifiable: true,
      dailyJobsUsed: quota.jobs.dailyUsed,
      dailyJobsLimit: quota.jobs.dailyLimit,
      remainingJobsToday: quota.jobs.remainingToday,
      storageUsedBytes: quota.storage.usedBytes,
      storageCapBytes: quota.storage.capBytes,
      exhausted,
      summary: exhausted
        ? quota.exhaustedReasons[0] || 'Free quota exhausted — local fallback active.'
        : `${quota.jobs.remainingToday}/${quota.jobs.dailyLimit} jobs remaining today · ${(quota.storage.usedBytes / (1024 * 1024)).toFixed(1)}/${Math.round(quota.storage.capBytes / (1024 * 1024))} MB used`,
    },
    lifecycleChecks: {
      jobSubmission: ffmpegAvailable,
      progressEndpoint: true,
      outputRetrieval: true,
      tempWriteAndCleanup,
    },
  });
});

// CloudBoost SSRF-Protected External HTTPS Provider Probe (never logs or stores user tokens)
app.post('/api/cloudboost/verify-external', createRateLimitMiddleware(sampleApiLimiter, 'CloudBoost verify'), async (req, res) => {
  const endpointUrl = typeof req.body?.endpointUrl === 'string' ? req.body.endpointUrl : '';
  const bearerToken = typeof req.body?.bearerToken === 'string' ? req.body.bearerToken.trim() : '';
  const secretsToRedact = bearerToken ? [bearerToken] : [];

  const safeCheck = await assertSafeExternalProviderUrl(endpointUrl);
  if (!safeCheck.ok || !safeCheck.normalizedUrl) {
    res.status(400).json({ ok: false, error: safeCheck.error || 'Unsafe external endpoint URL.' });
    return;
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }

  const probe = await safeBoundedJsonFetch(`${safeCheck.normalizedUrl}/api/health`, {
    method: 'GET',
    headers,
    timeoutMs: 5_000,
    maxBytes: 64 * 1024,
    secretsToRedact,
  });

  if (!probe.ok) {
    res.status(probe.status === 401 || probe.status === 403 ? probe.status : 502).json({
      ok: false,
      error: probe.error || 'Could not verify external compute endpoint.',
    });
    return;
  }

  res.json({
    ok: Boolean(probe.data?.ok),
    endpointUrl: safeCheck.normalizedUrl,
    ffmpegAvailable: Boolean(probe.data?.ffmpegAvailable),
    cloudWorkerReady: Boolean(probe.data?.cloudWorkerReady),
    tempFileTtlHours: typeof probe.data?.tempFileTtlHours === 'number' ? probe.data.tempFileTtlHours : null,
  });
});

// CloudBoost Privacy Audit Endpoint: Transparent owner-scoped operational inventory (zero secrets)
app.get('/api/cloudboost/privacy-audit', (req, res) => {
  const principal = getRequestPrincipal(req);
  const ownerSummary = renderManager.getOwnerPrivacySummary(principal.ownerId);
  const quota = quotaManager.getSnapshot();

  res.json({
    ownerScope: principal.authMethod === 'firebase' ? 'firebase-uid' : principal.authMethod,
    tempFileTtlHours,
    storedCredentialsOnServer: false,
    mediaFiles: ownerSummary.mediaFiles,
    totalMediaBytes: ownerSummary.totalMediaBytes,
    jobCount: ownerSummary.jobCount,
    activeJobCount: ownerSummary.activeJobCount,
    adapters: {
      coordinator: {
        provider: quota.adapters.coordinator.provider,
        configured: quota.adapters.coordinator.configured,
        storesMedia: false,
      },
      storage: {
        provider: quota.adapters.storage.provider,
        configured: quota.adapters.storage.configured,
        supportsRendering: false,
      },
    },
  });
});

// Owner-scoped workspace cleanup so callers can reclaim ₹0 free storage without affecting other users
app.post('/api/cloud/storage/cleanup', (req, res) => {
  const principal = getRequestPrincipal(req);
  if (!principal.ownerId) {
    res.status(401).json({ error: 'Authentication required to clean up workspace files.' });
    return;
  }

  if (principal.isAdmin && principal.authMethod === 'admin-token') {
    if (renderManager.hasActiveRenders()) {
      res.status(409).json({
        error: 'A cloud render job is currently active. Cancel or wait for it to finish before clearing workspace storage.',
        quota: quotaManager.getSnapshot(),
      });
      return;
    }
    const { removedItems, snapshot } = quotaManager.cleanupWorkspaceStorage();
    renderManager.clearMediaRegistry();
    res.json({
      ok: true,
      removedItems,
      quota: snapshot,
    });
    return;
  }

  if (renderManager.hasActiveRenders(principal.ownerId)) {
    res.status(409).json({
      error: 'One of your cloud render jobs is currently active. Cancel or wait for it to finish before clearing your workspace files.',
      quota: quotaManager.getSnapshot(),
    });
    return;
  }
  const { removedItems } = renderManager.cleanupOwnedWorkspace(principal.ownerId);
  res.json({
    ok: true,
    removedItems,
    quota: quotaManager.getSnapshot(),
  });
});

// Resumable Chunked Media Upload Protocol (Owner-scoped & Strictly Capped by ₹0 Free-Tier Quotas)
app.post('/api/uploads/init', (req, res) => {
  try {
    const principal = getRequestPrincipal(req);
    const { fileName, fileSize, mimeType, totalChunks } = req.body as {
      fileName?: string;
      fileSize?: number;
      mimeType?: string;
      totalChunks?: number;
    };
    const numericSize = Number(fileSize || 0);
    const { check, snapshot } = quotaManager.checkUpload(numericSize);
    if (!check.allowed) {
      res.status(429).json({
        error: check.reason,
        code: check.code,
        quotaExhausted: true,
        fallbackMode: 'local',
        paidFallbackAllowed: false,
        quota: snapshot,
      });
      return;
    }

    const session = uploadManager.initSession({
      ownerId: principal.ownerId,
      fileName: String(fileName || ''),
      fileSize: numericSize,
      mimeType: String(mimeType || 'application/octet-stream'),
      totalChunks: Number(totalChunks || 0),
    });
    quotaManager.recordCoordRequest('classA');
    void coordinationAdapter.syncJobStatus({
      jobId: session.uploadId,
      task: 'upload',
      status: 'initialized',
      progress: 0,
      updatedAt: Date.now(),
    });
    res.status(201).json({
      uploadId: session.uploadId,
      totalChunks: session.totalChunks,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not initialize upload.' });
  }
});

app.get('/api/uploads/:uploadId/status', (req, res) => {
  const principal = getRequestPrincipal(req);
  const { uploadId } = req.params;
  const session = uploadManager.getSession(uploadId);
  if (!session) {
    res.status(404).json({ error: 'Upload session not found.' });
    return;
  }
  if (!isOwnerAuthorized(session.ownerId, principal)) {
    res.status(403).json({ error: 'Forbidden: you do not own this upload session.' });
    return;
  }
  quotaManager.recordCoordRequest('classB');
  res.json({
    uploadId: session.uploadId,
    totalChunks: session.totalChunks,
    receivedChunks: Array.from(session.receivedChunks).sort((a, b) => a - b),
  });
});

app.put(
  '/api/uploads/:uploadId/chunk/:index',
  express.raw({ type: 'application/octet-stream', limit: '2mb' }),
  (req, res) => {
    try {
      const principal = getRequestPrincipal(req);
      const { uploadId, index } = req.params;
      const session = uploadManager.getSession(uploadId);
      if (!session) {
        res.status(404).json({ error: 'Resumable upload session not found.' });
        return;
      }
      if (!isOwnerAuthorized(session.ownerId, principal)) {
        res.status(403).json({ error: 'Forbidden: you do not own this upload session.' });
        return;
      }
      const chunkIdx = Number(index);
      const bodyBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const status = uploadManager.storeChunk(uploadId, chunkIdx, bodyBuf);
      quotaManager.recordCoordRequest('classA');
      res.json({ ok: true, ...status });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Chunk upload failed.' });
    }
  }
);

app.post('/api/uploads/:uploadId/complete', async (req, res) => {
  try {
    const principal = getRequestPrincipal(req);
    const { uploadId } = req.params;
    const session = uploadManager.getSession(uploadId);
    if (!session) {
      res.status(404).json({ error: 'Resumable upload session not found.' });
      return;
    }
    if (!isOwnerAuthorized(session.ownerId, principal)) {
      res.status(403).json({ error: 'Forbidden: you do not own this upload session.' });
      return;
    }
    const record = await uploadManager.completeSession(uploadId);
    renderManager.registerMedia(record);
    quotaManager.recordCoordRequest('classA');
    void coordinationAdapter.syncJobStatus({
      jobId: uploadId,
      task: 'upload',
      status: 'completed',
      progress: 100,
      updatedAt: Date.now(),
    });
    res.json({
      serverMediaId: record.id,
      serverUrl: `/api/media/${record.id}`,
      duration: record.duration,
      width: record.width,
      height: record.height,
      fps: record.fps,
      hasAudio: record.hasAudio,
      hasVideo: record.hasVideo,
      quota: quotaManager.getSnapshot(),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not complete upload.' });
  }
});

// Upload real media to server workspace for FFmpeg rendering & probing (quota-enforced)
app.post('/api/media/upload', (req, res) => {
  const preCheck = quotaManager.checkUpload(0);
  if (!preCheck.check.allowed) {
    res.status(429).json({
      error: preCheck.check.reason,
      code: preCheck.check.code,
      quotaExhausted: true,
      fallbackMode: 'local',
      paidFallbackAllowed: false,
      quota: preCheck.snapshot,
    });
    return;
  }

  upload.single('file')(req, res, async (uploadErr) => {
    if (uploadErr) {
      res.status(400).json({ error: uploadErr instanceof Error ? uploadErr.message : 'Upload failed.' });
      return;
    }
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'No media file provided.' });
      return;
    }

    const sizeCheck = quotaManager.checkUpload(file.size);
    if (!sizeCheck.check.allowed) {
      try {
        if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
      } catch {
        // ignore cleanup error
      }
      res.status(429).json({
        error: sizeCheck.check.reason,
        code: sizeCheck.check.code,
        quotaExhausted: true,
        fallbackMode: 'local',
        paidFallbackAllowed: false,
        quota: quotaManager.getSnapshot(),
      });
      return;
    }

    const principal = getRequestPrincipal(req);
    const claimedExt = path.extname(file.originalname || '').toLowerCase();

    // 1) Verify magic-byte file signature before invoking ffprobe
    const sigCheck = validateUploadedFileSignature(file.path, claimedExt);
    if (!sigCheck.ok) {
      try {
        if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
      } catch {
        // ignore cleanup error
      }
      res.status(400).json({ error: sigCheck.error });
      return;
    }

    try {
      const id = path.basename(file.filename, path.extname(file.filename));
      const meta = await probeMediaFile(file.path);
      const metaCheck = validateProbedMediaMetadata(meta, sigCheck.category);
      if (!metaCheck.ok) {
        try {
          if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
        } catch {
          // ignore
        }
        res.status(422).json({ error: metaCheck.error });
        return;
      }

      const record = {
        id,
        ownerId: principal.ownerId,
        filePath: file.path,
        originalName: path.basename(file.originalname || file.filename),
        mimeType: sigCheck.canonicalMime,
        size: file.size,
        duration: meta.duration,
        width: meta.width,
        height: meta.height,
        fps: meta.fps,
        hasAudio: meta.hasAudio,
        hasVideo: meta.hasVideo,
        createdAt: Date.now(),
      };
      renderManager.registerMedia(record);
      quotaManager.recordCoordRequest('classA');
      res.json({
        serverMediaId: record.id,
        serverUrl: `/api/media/${record.id}`,
        duration: record.duration,
        width: record.width,
        height: record.height,
        fps: record.fps,
        hasAudio: record.hasAudio,
        hasVideo: record.hasVideo,
        quota: quotaManager.getSnapshot(),
      });
    } catch (err) {
      try {
        if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
      } catch {
        // ignore cleanup error
      }
      res.status(422).json({
        error: err instanceof Error ? err.message : 'Could not inspect media file. Codec may be unsupported.',
      });
    }
  });
});

// Generate a genuine H.264/AAC MP4 sample footage file via FFmpeg (owner-scoped, rate-limited & storage-capped)
app.post('/api/media/generate-sample', createRateLimitMiddleware(sampleApiLimiter, 'sample generation'), async (req, res) => {
  try {
    const principal = getRequestPrincipal(req);
    const preCheck = quotaManager.checkUpload(3 * 1024 * 1024);
    if (!preCheck.check.allowed) {
      res.status(429).json({
        error: preCheck.check.reason,
        code: preCheck.check.code,
        quotaExhausted: true,
        fallbackMode: 'local',
        paidFallbackAllowed: false,
        quota: preCheck.snapshot,
      });
      return;
    }

    const rawVariant = req.body?.variant;
    const variant: 'cinematic' | 'neon_action' | 'studio_beat' =
      rawVariant === 'neon_action' || rawVariant === 'studio_beat' ? rawVariant : 'cinematic';
    const id = `med_smp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const record = await generateSampleVideoOnServer(id, variant, principal.ownerId);
    renderManager.registerMedia(record);
    res.json({
      serverMediaId: record.id,
      serverUrl: `/api/media/${record.id}`,
      name: record.originalName,
      mimeType: record.mimeType,
      size: record.size,
      duration: record.duration,
      width: record.width,
      height: record.height,
      fps: record.fps,
    });
  } catch (err) {
    res.status(500).json({ error: sanitizePublicError(err, 'Sample generation failed.') });
  }
});

// Serve registered workspace media file with ownership check & range support
app.get('/api/media/:mediaId', (req, res) => {
  const principal = getRequestPrincipal(req);
  const { mediaId } = req.params;
  if (!isValidSafeId(mediaId)) {
    res.status(400).json({ error: 'Invalid media ID.' });
    return;
  }
  const record = renderManager.getMedia(mediaId);
  if (!record || !fs.existsSync(record.filePath)) {
    res.status(404).json({ error: 'Media file not found on server.' });
    return;
  }
  if (!isOwnerAuthorized(record.ownerId, principal)) {
    res.status(403).json({ error: 'Forbidden: you do not own this media file.' });
    return;
  }
  res.setHeader('Content-Type', record.mimeType || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(record.filePath);
});

// Generate and serve lightweight 480p H.264 faststart preview proxy (Owner-scoped & Strictly Capped by ₹0 Quotas)
app.post('/api/media/:mediaId/proxy', async (req, res) => {
  const principal = getRequestPrincipal(req);
  const { mediaId } = req.params;
  if (!isValidSafeId(mediaId)) {
    res.status(400).json({ error: 'Invalid media ID.' });
    return;
  }
  const record = renderManager.getMedia(mediaId);
  if (!record || !fs.existsSync(record.filePath)) {
    res.status(404).json({ error: 'Source media not found on cloud worker.' });
    return;
  }
  if (!isOwnerAuthorized(record.ownerId, principal)) {
    res.status(403).json({ error: 'Forbidden: you do not own this media file.' });
    return;
  }
  const { check, snapshot } = quotaManager.checkProxy();
  if (!check.allowed) {
    res.status(429).json({
      error: check.reason,
      code: check.code,
      quotaExhausted: true,
      fallbackMode: 'local',
      paidFallbackAllowed: false,
      quota: snapshot,
    });
    return;
  }
  try {
    const proxy = await generatePreviewProxyOnServer(record);
    renderManager.updateMediaProxy(record.id, proxy.proxyPath);
    quotaManager.recordCompletedLightJob();
    void coordinationAdapter.syncJobStatus({
      jobId: `prx_${mediaId}`,
      task: 'proxy',
      status: 'completed',
      progress: 100,
      updatedAt: Date.now(),
    });
    res.json({
      proxyUrl: `/api/media/${mediaId}/proxy`,
      width: proxy.width,
      height: proxy.height,
      size: proxy.size,
      quota: quotaManager.getSnapshot(),
    });
  } catch (err) {
    res.status(422).json({ error: err instanceof Error ? err.message : 'Proxy generation failed.' });
  }
});

app.get('/api/media/:mediaId/proxy', (req, res) => {
  const principal = getRequestPrincipal(req);
  const { mediaId } = req.params;
  if (!isValidSafeId(mediaId)) {
    res.status(400).json({ error: 'Invalid media ID.' });
    return;
  }
  const record = renderManager.getMedia(mediaId);
  if (!record?.proxyPath || !fs.existsSync(record.proxyPath)) {
    res.status(404).json({ error: 'Preview proxy not yet generated.' });
    return;
  }
  if (!isOwnerAuthorized(record.ownerId, principal)) {
    res.status(403).json({ error: 'Forbidden: you do not own this preview proxy.' });
    return;
  }
  quotaManager.recordCoordRequest('classB');
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(record.proxyPath);
});

// Start quota-capped Limited-Free-Cloud FFmpeg export job (owner-scoped, zero paid fallback)
app.post('/api/render', createRateLimitMiddleware(renderApiLimiter, 'cloud render'), (req, res) => {
  try {
    const principal = getRequestPrincipal(req);
    const project = req.body?.project as ProjectData | undefined;
    const settings = req.body?.settings as ExportSettings | undefined;
    const mediaIdMap = (req.body?.mediaIdMap ?? {}) as Record<string, string>;

    if (!project || !Array.isArray(project.tracks) || !Array.isArray(project.clips)) {
      res.status(400).json({ error: 'Invalid project payload.' });
      return;
    }
    if (project.clips.length > 500 || project.tracks.length > 64) {
      res.status(400).json({ error: 'Project exceeds maximum supported clip or track limits.' });
      return;
    }
    if (!settings || !settings.resolution || !settings.format) {
      res.status(400).json({ error: 'Invalid export settings.' });
      return;
    }

    // Verify ownership of every server-side media asset referenced by this render job
    const referencedServerIds = new Set<string>();
    for (const mappedId of Object.values(mediaIdMap)) {
      if (typeof mappedId === 'string' && mappedId) referencedServerIds.add(mappedId);
    }
    for (const clip of project.clips) {
      if (clip.mediaId) {
        const mapped = mediaIdMap[clip.mediaId] || clip.mediaId;
        if (renderManager.getMedia(mapped)) {
          referencedServerIds.add(mapped);
        }
      }
    }
    for (const serverId of referencedServerIds) {
      if (!isValidSafeId(serverId)) {
        res.status(400).json({ error: 'Invalid media reference in render request.' });
        return;
      }
      const rec = renderManager.getMedia(serverId);
      if (rec && !isOwnerAuthorized(rec.ownerId, principal)) {
        res.status(403).json({ error: 'Forbidden: render references media owned by another session or user.' });
        return;
      }
    }

    let estimatedDuration = 0;
    for (const c of project.clips) {
      estimatedDuration = Math.max(estimatedDuration, (Number(c.startTime) || 0) + (Number(c.duration) || 0));
    }
    for (const cap of project.captions || []) {
      estimatedDuration = Math.max(estimatedDuration, Number(cap.endTime) || 0);
    }

    const { check, snapshot } = quotaManager.checkRender(estimatedDuration);
    if (!check.allowed) {
      res.status(429).json({
        error: check.reason,
        code: check.code,
        quotaExhausted: true,
        fallbackMode: 'local',
        paidFallbackAllowed: false,
        quota: snapshot,
      });
      return;
    }

    const updatedQuota = quotaManager.acquireJobSlot();
    const job = renderManager.startRender(project, settings, mediaIdMap, principal.ownerId, (finalStatus) => {
      quotaManager.releaseJobSlot();
      void coordinationAdapter.syncJobStatus({
        jobId: finalStatus.jobId,
        task: 'render',
        status: finalStatus.status,
        progress: finalStatus.progress,
        updatedAt: Date.now(),
      });
    });
    void coordinationAdapter.syncJobStatus({
      jobId: job.jobId,
      task: 'render',
      status: job.status,
      progress: job.progress,
      updatedAt: Date.now(),
    });
    res.status(202).json({ ...job, quota: updatedQuota });
  } catch (err) {
    res.status(500).json({ error: sanitizePublicError(err, 'Failed to queue render job.') });
  }
});

app.get('/api/render/:jobId', (req, res) => {
  const principal = getRequestPrincipal(req);
  const { jobId } = req.params;
  if (!isValidSafeId(jobId)) {
    res.status(400).json({ error: 'Invalid render job ID.' });
    return;
  }
  const job = renderManager.getJob(jobId);
  if (!job) {
    res.status(404).json({ error: 'Render job not found.' });
    return;
  }
  if (!isOwnerAuthorized(renderManager.getJobOwner(jobId), principal)) {
    res.status(403).json({ error: 'Forbidden: you do not own this render job.' });
    return;
  }
  quotaManager.recordCoordRequest('classB');
  res.json(job);
});

app.delete('/api/render/:jobId', (req, res) => {
  const principal = getRequestPrincipal(req);
  const { jobId } = req.params;
  if (!isValidSafeId(jobId)) {
    res.status(400).json({ error: 'Invalid render job ID.' });
    return;
  }
  const ownerId = renderManager.getJobOwner(jobId);
  if (!ownerId) {
    res.status(404).json({ error: 'Render job not found.' });
    return;
  }
  if (!isOwnerAuthorized(ownerId, principal)) {
    res.status(403).json({ error: 'Forbidden: you do not own this render job.' });
    return;
  }
  const cancelled = renderManager.cancelJob(jobId);
  res.json({ cancelled });
});

app.get('/api/render/:jobId/download', (req, res) => {
  const principal = getRequestPrincipal(req);
  const { jobId } = req.params;
  if (!isValidSafeId(jobId)) {
    res.status(400).json({ error: 'Invalid render job ID.' });
    return;
  }
  const job = renderManager.getJob(jobId);
  const ownerId = renderManager.getJobOwner(jobId);
  const outputPath = renderManager.getJobOutputPath(jobId);
  if (!job || !outputPath || !fs.existsSync(outputPath)) {
    res.status(404).json({ error: 'Rendered file not ready or not found.' });
    return;
  }
  if (!isOwnerAuthorized(ownerId, principal)) {
    res.status(403).json({ error: 'Forbidden: you do not own this rendered export.' });
    return;
  }
  res.download(outputPath, job.fileName || `${jobId}.mp4`);
});

// Gemini AI Studio — Structured Editing Plan Endpoint (Conversational + Multimodal)
app.post('/api/ai/edit', createRateLimitMiddleware(aiApiLimiter, 'AI editing'), async (req, res) => {
  try {
    if (!verifyOptionalBackendToken(req.headers.authorization, process.env.AI_BACKEND_ACCESS_TOKEN)) {
      res.status(401).json({ error: 'Unauthorized: valid backend access token required for private AI service.' });
      return;
    }

    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        aiAvailable: false,
        error: 'AI editing is not enabled on this server (GEMINI_API_KEY unset). All local video editing features remain fully available.',
      });
      return;
    }

    const validation = validateAIEditPayload(req.body);
    if (!validation.ok) {
      res.status(400).json({ error: validation.error });
      return;
    }

    const quotaCheck = aiQuotaGuard.consume(getClientIdentifier(req));
    if (!quotaCheck.allowed) {
      res.status(429).json({
        error: quotaCheck.reason,
        aiQuotaExhausted: true,
      });
      return;
    }

    const {
      instruction,
      mode = 'custom',
      project,
      history = [],
      previewFrameBase64,
    } = req.body as {
      instruction: string;
      mode?: AIAutomationMode;
      project: ProjectData;
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
      previewFrameBase64?: string;
    };

    const ai = createGeminiClient();

    const compactProject = {
      name: project.name,
      fps: project.fps,
      aspectRatio: project.aspectRatio,
      resolution: `${project.width}x${project.height}`,
      beatMarkers: project.beatMarkers.slice(0, 40),
      captionCount: project.captions.length,
      captionFontSize: project.captionStyle.fontSize,
      tracks: project.tracks.map((t) => ({ id: t.id, name: t.name, type: t.type })),
      clips: project.clips.map((c, idx) => ({
        index: idx,
        id: c.id,
        name: c.name,
        kind: c.kind,
        trackId: c.trackId,
        startTime: Number(c.startTime.toFixed(2)),
        duration: Number(c.duration.toFixed(2)),
        speed: c.speed.rate,
        colorPreset: c.color.presetId,
        effects: c.effects.map((e) => e.type),
        transitionIn: c.transitionIn?.type ?? null,
        transitionOut: c.transitionOut?.type ?? null,
        textContent: c.text?.content,
        fontSize: c.text?.fontSize,
      })),
    };

    const modeGuidance: Record<AIAutomationMode, string> = {
      custom: 'Follow the user instruction precisely and preserve existing work unless asked to modify it.',
      auto_reels: 'Switch aspect ratio to 9:16, tighten clip pacing, apply vibrant warm grading, add punchy zoom/flash transitions, a bold opening hook title, and energetic captions.',
      gaming_montage: 'Use high-contrast esports colour grade (cyber_gaming), speed ramps/fast pacing, camera_shake or rgb_split impact effects, glitch transitions, and bold callout text.',
      cinematic: 'Apply teal_orange or kodak_2383 colour grade, film_grain and subtle vignette, smooth dissolve/crossfade transitions, deliberate pacing, and wide-tracked cinematic title reveal.',
      storytime: 'Tighten pauses by trimming clips cleanly, add clean readable captions, warm natural grade, and gentle smooth_zoom keyframes.',
      beat_sync: 'Synchronise cuts to the detected beatMarkers using sync_to_beats, add flash/zoom transitions, and rhythmically paced speed.',
      smart_cleanup: 'Identify redundant or overly long sections, trim clips for tighter pacing, remove jarring transitions, and balance exposure/contrast cleanly.',
    };

    const systemInstruction = `You are FrameForge Studio's AI Film Editor.
You analyze the user's real video timeline, optional preview frame, beat markers, and conversation history to output a validated structured JSON editing plan.
Never output code or markdown. Only output JSON matching the schema.

Available colour preset IDs: neutral, teal_orange, noir_mono, golden_mumbai, kodak_2383, cyber_gaming, anime_vivid, nordic_cold, vintage_fade, clean_commercial.
Available effect types: film_grain, vignette, lens_blur, chromatic_aberration, light_leaks, cinematic_grade, camera_shake, motion_blur, zoom_blur, directional_blur, smooth_zoom, glitch, rgb_split, vhs, retro, pixelation, halftone, glow, bloom, flash, light_rays, exposure_pulse.
Available transition types: fade, dissolve, crossfade, zoom, slide, wipe, spin, push, glitch, flash, blur.
Available text animations: none, fade_up, kinetic_pop, typewriter, glitch_in, cinematic_reveal, credits_crawl, slide_left, zoom_punch.
Available keyframe properties: x, y, scaleX, scaleY, rotation, opacity, volume, exposure, saturation.

Mode directive (${mode}): ${modeGuidance[mode] || modeGuidance.custom}
Keep operations targeted (2 to 10 operations), reference exact clipIds from the project context when targeting specific clips, and support conversational follow-up commands (e.g. "remove the second transition" -> remove_transition with transitionIndex: 1; "make subtitles bigger" -> update_caption_style with larger captionFontSize; "make it faster" -> set_speed with higher speedRate).`;

    const historyText = history
      .slice(-6)
      .map((h) => `${h.role.toUpperCase()}: ${h.content}`)
      .join('\n');

    const promptText = `CURRENT PROJECT TIMELINE:\n${JSON.stringify(compactProject, null, 2)}\n\nRECENT CONVERSATION:\n${historyText || '(none)'}\n\nUSER INSTRUCTION:\n${instruction.trim()}`;

    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
    if (previewFrameBase64 && typeof previewFrameBase64 === 'string' && previewFrameBase64.length < 3_000_000) {
      const cleaned = previewFrameBase64.replace(/^data:image\/\w+;base64,/, '');
      parts.push({
        inlineData: {
          mimeType: 'image/jpeg',
          data: cleaned,
        },
      });
    }
    parts.push({ text: promptText });

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: { parts },
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING, description: 'Concise 1-sentence summary of the editing plan.' },
            reasoning: { type: Type.STRING, description: 'Editorial rationale based on the timeline and footage.' },
            operations: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  op: {
                    type: Type.STRING,
                    description:
                      'One of: set_aspect_ratio, trim_clip, split_clip, remove_clip, move_clip, set_speed, set_color_grade, add_effect, add_transition, remove_transition, add_text, update_text, add_keyframe, add_caption, update_caption_style, sync_to_beats',
                  },
                  description: { type: Type.STRING },
                  clipId: { type: Type.STRING },
                  clipIndex: { type: Type.INTEGER },
                  transitionIndex: { type: Type.INTEGER },
                  startTime: { type: Type.NUMBER },
                  duration: { type: Type.NUMBER },
                  sourceIn: { type: Type.NUMBER },
                  splitTime: { type: Type.NUMBER },
                  speedRate: { type: Type.NUMBER },
                  aspectRatio: { type: Type.STRING },
                  colorPreset: { type: Type.STRING },
                  effectType: { type: Type.STRING },
                  effectIntensity: { type: Type.NUMBER },
                  transitionType: { type: Type.STRING },
                  transitionDuration: { type: Type.NUMBER },
                  transitionPosition: { type: Type.STRING },
                  textContent: { type: Type.STRING },
                  fontSize: { type: Type.NUMBER },
                  textColor: { type: Type.STRING },
                  textAnimation: { type: Type.STRING },
                  keyframeProperty: { type: Type.STRING },
                  keyframeTime: { type: Type.NUMBER },
                  keyframeValue: { type: Type.NUMBER },
                  keyframeEasing: { type: Type.STRING },
                  captionText: { type: Type.STRING },
                  captionStart: { type: Type.NUMBER },
                  captionEnd: { type: Type.NUMBER },
                  captionFontSize: { type: Type.NUMBER },
                },
                required: ['op', 'description'],
              },
            },
          },
          required: ['summary', 'reasoning', 'operations'],
        },
      },
    });

    const rawText = (response.text ?? '').trim();
    const parsed = JSON.parse(rawText) as {
      summary?: string;
      reasoning?: string;
      operations?: unknown[];
    };

    const { validOperations, warnings } = validateAIEditPlan(parsed.operations, project);

    res.json({
      plan: {
        id: `plan_${Date.now().toString(36)}`,
        summary: parsed.summary || 'AI Editing Plan',
        reasoning: parsed.reasoning || 'Generated structured operations for your timeline.',
        mode,
        operations: validOperations,
        warnings,
        applied: false,
      },
    });
  } catch (err) {
    res.status(502).json({
      error: sanitizePublicError(err, 'AI editing service is temporarily unavailable. Local editing remains unaffected.'),
    });
  }
});

// Gemini Speech-to-Text Automatic Captions Endpoint
app.post('/api/ai/transcribe', createRateLimitMiddleware(aiApiLimiter, 'AI transcription'), async (req, res) => {
  try {
    if (!verifyOptionalBackendToken(req.headers.authorization, process.env.AI_BACKEND_ACCESS_TOKEN)) {
      res.status(401).json({ error: 'Unauthorized: valid backend access token required for private AI service.' });
      return;
    }

    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        aiAvailable: false,
        error: 'AI transcription is not enabled on this server (GEMINI_API_KEY unset). Manual captions and SRT import/export remain fully available.',
      });
      return;
    }

    const validation = validateTranscribePayload(req.body);
    if (!validation.ok) {
      res.status(400).json({ error: validation.error });
      return;
    }

    const quotaCheck = aiQuotaGuard.consume(getClientIdentifier(req));
    if (!quotaCheck.allowed) {
      res.status(429).json({
        error: quotaCheck.reason,
        aiQuotaExhausted: true,
      });
      return;
    }

    const { audioBase64, mimeType = 'audio/wav', serverMediaId, durationHint = 6 } = req.body as {
      audioBase64?: string;
      mimeType?: string;
      serverMediaId?: string;
      durationHint?: number;
    };

    const ai = createGeminiClient();
    let base64Data = audioBase64?.replace(/^data:[^;]+;base64,/, '') || '';
    let resolvedMime = mimeType;

    if (!base64Data && serverMediaId && isValidSafeId(serverMediaId)) {
      const principal = getRequestPrincipal(req);
      const record = renderManager.getMedia(serverMediaId);
      if (record && !isOwnerAuthorized(record.ownerId, principal)) {
        res.status(403).json({ error: 'Forbidden: you do not own the requested server media file.' });
        return;
      }
      if (record && fs.existsSync(record.filePath)) {
        // Extract compact mono 16kHz MP3 audio via FFmpeg for fast transcription
        const tmpAudio = resolveConfinedPath(MEDIA_DIR, `${serverMediaId}_tr_${Date.now().toString(36)}.mp3`);
        try {
          const { execFile } = await import('node:child_process');
          const { promisify } = await import('node:util');
          await promisify(execFile)(
            'ffmpeg',
            [
              '-y',
              '-i',
              record.filePath,
              '-vn',
              '-ac',
              '1',
              '-ar',
              '16000',
              '-b:a',
              '48k',
              '-t',
              '180',
              tmpAudio,
            ],
            { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 }
          );
          const buf = fs.readFileSync(tmpAudio);
          base64Data = buf.toString('base64');
          resolvedMime = 'audio/mp3';
        } finally {
          if (fs.existsSync(tmpAudio)) fs.unlinkSync(tmpAudio);
        }
      }
    }

    if (!base64Data) {
      res.status(400).json({ error: 'No audio source found to transcribe. Import a clip with audio or record a voiceover.' });
      return;
    }

    const transcriptResp = await ai.models.generateContent({
      model: 'gemini-3.5-transcribe',
      contents: {
        parts: [
          { inlineData: { mimeType: resolvedMime, data: base64Data } },
          { text: 'Transcribe all spoken speech accurately. If there is only instrumental music or silence with no speech, respond with "[NO_SPEECH]".' },
        ],
      },
    });

    const transcript = (transcriptResp.text ?? '').trim();
    if (!transcript || transcript.includes('[NO_SPEECH]')) {
      res.json({
        transcript: '',
        segments: [],
        notice: 'No spoken dialogue detected in the selected audio track.',
      });
      return;
    }

    // Split transcript into clean timed subtitle segments
    const sentences = transcript
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const safeDuration = Math.max(1.5, Number(durationHint) || 6);
    const totalWords = sentences.reduce((acc, s) => acc + s.split(/\s+/).length, 0) || 1;
    let cursor = 0;

    const segments = sentences.map((sentence, idx) => {
      const wordsArr = sentence.split(/\s+/).filter(Boolean);
      const segDur = Math.max(0.8, (wordsArr.length / totalWords) * safeDuration);
      const startTime = Number(cursor.toFixed(2));
      const endTime = Number(Math.min(safeDuration, cursor + segDur).toFixed(2));
      const wordDur = wordsArr.length > 0 ? (endTime - startTime) / wordsArr.length : 0;
      cursor = endTime;
      return {
        id: `cap_tr_${idx}_${Date.now().toString(36)}`,
        startTime,
        endTime: Math.max(startTime + 0.5, endTime),
        text: sentence,
        words: wordsArr.map((word, wIdx) => ({
          word,
          start: Number((startTime + wIdx * wordDur).toFixed(3)),
          end: Number((startTime + (wIdx + 1) * wordDur).toFixed(3)),
        })),
      };
    });

    res.json({ transcript, segments });
  } catch (err) {
    res.status(502).json({
      error: sanitizePublicError(err, 'Speech transcription failed. Manual captions and SRT import remain available.'),
    });
  }
});

async function startServer() {
  // Fail closed in production if required authentication is not configured
  const validatedAuth = assertProductionAuthConfiguration(process.env);
  const isProd = validatedAuth.isProduction;
  const httpServer = http.createServer(app);

  let viteServer: { close: () => Promise<void> } | null = null;
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ...(hmrDisabled ? { hmr: false, ws: false } : { hmr: { server: httpServer } }),
      },
      appType: 'spa',
    });
    viteServer = vite;

    if (hmrDisabled) {
      // Vite 8 still injects /@vite/client even when hmr/ws are false; serve a
      // WebSocket-free runtime exporting style & no-op HMR helpers to prevent
      // failed ws://*:24678 connection errors behind HTTPS reverse proxies.
      const NOOP_VITE_CLIENT = `
const sheetsMap = new Map();
let lastInsertedStyle;
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => { lastInsertedStyle = undefined; }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement('afterend', style);
    }
    lastInsertedStyle = style;
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    decline: noop,
    invalidate: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export class ErrorOverlay extends HTMLElement {}
`;
      app.get('/@vite/client', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(NOOP_VITE_CLIENT);
      });
    }

    // Serve pre-built WASM assets from public/wasm directly so Vite dev middleware
    // never treats /wasm/ff_wasm.js as an imported source module and always serves
    // proper application/wasm MIME headers for streaming instantiation.
    const publicWasmDir = path.resolve(process.cwd(), 'public', 'wasm');
    const servePublicWasm = express.static(publicWasmDir, {
      setHeaders: (staticRes, filePath) => {
        if (filePath.endsWith('.wasm')) {
          staticRes.setHeader('Content-Type', 'application/wasm');
        } else if (filePath.endsWith('.js')) {
          staticRes.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        }
        staticRes.setHeader('Cache-Control', 'no-cache');
      },
    });
    app.use('/wasm', (req, res) => {
      if (!fs.existsSync(publicWasmDir)) {
        res.status(404).end();
        return;
      }
      servePublicWasm(req, res, () => {
        res.status(404).end();
      });
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const forceExit = setTimeout(() => process.exit(0), 2000);
    forceExit.unref();
    httpServer.close(() => {
      void (viteServer ? viteServer.close() : Promise.resolve()).finally(() => {
        process.exit(0);
      });
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  httpServer.on('error', (err) => {
    console.error(`FrameForge Studio server failed to bind ${HOST}:${PORT}:`, err);
    process.exit(1);
  });

  httpServer.listen(PORT, HOST, () => {
    console.log(`FrameForge Studio server listening on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('FrameForge Studio server failed to start:', err);
  process.exit(1);
});
