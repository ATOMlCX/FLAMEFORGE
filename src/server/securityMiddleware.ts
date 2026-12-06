import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSec: number;
}

/**
 * Memory-bounded sliding-window rate limiter for Express API protection.
 * Protects AI, upload, media, and FFmpeg render endpoints from abuse and automated floods.
 */
export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxKeys: number;

  constructor(
    private readonly windowMs: number,
    private readonly maxRequests: number,
    maxKeys = 4000
  ) {
    this.maxKeys = maxKeys;
  }

  check(key: string, nowMs = Date.now()): RateLimitResult {
    const cutoff = nowMs - this.windowMs;
    const existing = this.buckets.get(key);
    const active = existing ? existing.filter((ts) => ts > cutoff) : [];

    if (active.length >= this.maxRequests) {
      const oldest = active[0] ?? nowMs;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      this.buckets.set(key, active);
      return {
        allowed: false,
        limit: this.maxRequests,
        remaining: 0,
        retryAfterSec,
      };
    }

    active.push(nowMs);
    this.buckets.set(key, active);

    // Prevent unbounded memory growth under distributed IP churn
    if (this.buckets.size > this.maxKeys) {
      for (const [k, timestamps] of this.buckets.entries()) {
        if (timestamps.length === 0 || timestamps[timestamps.length - 1] <= cutoff) {
          this.buckets.delete(k);
        }
        if (this.buckets.size <= Math.floor(this.maxKeys * 0.75)) break;
      }
      if (this.buckets.size > this.maxKeys) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey) this.buckets.delete(oldestKey);
      }
    }

    return {
      allowed: true,
      limit: this.maxRequests,
      remaining: Math.max(0, this.maxRequests - active.length),
      retryAfterSec: 0,
    };
  }
}

export interface AIQuotaResult {
  allowed: boolean;
  userRemaining: number;
  globalRemaining: number;
  reason?: string;
}

/**
 * Enforces strict daily per-client and global AI API quotas so private Gemini keys
 * cannot be drained by runaway loops or abusive traffic. Resets daily at UTC midnight.
 */
export class DailyAIQuotaGuard {
  private dayKey: string;
  private globalCount = 0;
  private readonly perClientCounts = new Map<string, number>();

  constructor(
    private readonly perClientLimit: number,
    private readonly globalLimit: number
  ) {
    this.dayKey = this.currentDayKey();
  }

  private currentDayKey(now = new Date()): string {
    return now.toISOString().slice(0, 10);
  }

  private rolloverIfNeeded(now = new Date()): void {
    const key = this.currentDayKey(now);
    if (key !== this.dayKey) {
      this.dayKey = key;
      this.globalCount = 0;
      this.perClientCounts.clear();
    }
  }

  consume(clientKey: string, now = new Date()): AIQuotaResult {
    this.rolloverIfNeeded(now);
    const clientCount = this.perClientCounts.get(clientKey) ?? 0;

    if (this.globalCount >= this.globalLimit) {
      return {
        allowed: false,
        userRemaining: Math.max(0, this.perClientLimit - clientCount),
        globalRemaining: 0,
        reason: 'Daily server AI quota has been reached. Core local video editing continues to work without limits.',
      };
    }

    if (clientCount >= this.perClientLimit) {
      return {
        allowed: false,
        userRemaining: 0,
        globalRemaining: Math.max(0, this.globalLimit - this.globalCount),
        reason: `Daily per-user AI request limit (${this.perClientLimit}/day) reached. Resets at UTC midnight. Core editing remains unrestricted.`,
      };
    }

    this.globalCount += 1;
    this.perClientCounts.set(clientKey, clientCount + 1);

    return {
      allowed: true,
      userRemaining: Math.max(0, this.perClientLimit - (clientCount + 1)),
      globalRemaining: Math.max(0, this.globalLimit - this.globalCount),
    };
  }

  getSnapshot(clientKey: string, now = new Date()): {
    dayKey: string;
    userUsed: number;
    userLimit: number;
    globalUsed: number;
    globalLimit: number;
  } {
    this.rolloverIfNeeded(now);
    return {
      dayKey: this.dayKey,
      userUsed: this.perClientCounts.get(clientKey) ?? 0,
      userLimit: this.perClientLimit,
      globalUsed: this.globalCount,
      globalLimit: this.globalLimit,
    };
  }
}

export const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/wav',
  'audio/x-wav',
  'audio/mp3',
  'audio/mpeg',
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/aac',
  'audio/m4a',
]);

const SECRET_PATTERNS = [
  /AIza[0-9A-Za-z_-]{20,}/g,
  /sk-[0-9A-Za-z_-]{16,}/g,
  /gh[pousr]_[0-9A-Za-z_]{20,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /(api[_-]?key|token|secret|password)\s*[:=]\s*["']?[^\s"',;}{]{6,}["']?/gi,
];

/**
 * Strips any accidental credentials, tokens, or internal filesystem paths before returning
 * error text in HTTP responses.
 */
export function sanitizePublicError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (!raw.trim()) return fallback;

  let cleaned = raw;
  for (const pattern of SECRET_PATTERNS) {
    cleaned = cleaned.replace(pattern, '[REDACTED]');
  }
  // Remove internal UNIX/Windows absolute paths from upstream errors
  cleaned = cleaned.replace(/(\/[a-zA-Z0-9._-]+){3,}/g, '[path]');
  cleaned = cleaned.trim().slice(0, 240);

  return cleaned || fallback;
}

/**
 * Parses Express trust proxy configuration safely from TRUST_PROXY env var.
 * Defaults to 1 hop (typical Cloud Run / Nginx reverse proxy) without trusting arbitrary proxy chains.
 */
export function parseTrustProxyConfig(raw: string | undefined): number | boolean {
  const trimmed = raw?.trim().toLowerCase();
  if (!trimmed) return 1;
  if (trimmed === 'false' || trimmed === '0') return false;
  if (trimmed === 'true') return 1;
  const hops = Number(trimmed);
  if (Number.isInteger(hops) && hops >= 0 && hops <= 5) {
    return hops;
  }
  return 1;
}

/**
 * Extracts a stable client key from Express request state.
 * Prefers verified Firebase UID when authenticated, otherwise uses Express's `req.ip`
 * (which safely respects `trust proxy` and prevents raw X-Forwarded-For spoofing).
 */
export function getClientIdentifier(req: Request): string {
  const principal = (req as Request & { principal?: { uid?: string; ownerId?: string } }).principal;
  if (principal?.uid) {
    return `uid:${principal.uid}`.slice(0, 80);
  }
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return ip.slice(0, 64);
}

/**
 * Parses configured allowed CORS origins from ALLOWED_ORIGINS + APP_URL + desktop Tauri schemes.
 */
export function buildAllowedOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const origins = new Set<string>([
    'tauri://localhost',
    'http://tauri.localhost',
    'https://tauri.localhost',
  ]);

  const rawList = [env.ALLOWED_ORIGINS || '', env.APP_URL || ''].join(',');
  for (const part of rawList.split(',')) {
    const trimmed = part.trim();
    if (!trimmed || trimmed === 'MY_APP_URL') continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        origins.add(parsed.origin);
      }
    } catch {
      // Ignore malformed env entries safely
    }
  }
  return origins;
}

/**
 * Strict Origin check: permits same-origin requests, configured explicit origins,
 * Tauri desktop origins, and localhost dev origins. Never falls back to wildcard "*".
 */
export function isOriginAllowed(
  origin: string | undefined,
  allowedOrigins: Set<string>,
  requestHost?: string
): boolean {
  if (!origin) return true;
  if (allowedOrigins.has(origin)) return true;

  try {
    const parsed = new URL(origin);
    if (requestHost && parsed.host === requestHost) {
      return true;
    }
    // Allow local development loopback origins
    if (
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
      (parsed.protocol === 'http:' || parsed.protocol === 'https:')
    ) {
      return true;
    }
  } catch {
    return false;
  }

  return false;
}

/**
 * Timing-safe token comparison for optional private AI backend authorization
 * (`AI_BACKEND_ACCESS_TOKEN`). When unset, requests proceed under rate-limit + quota guards.
 */
export function verifyOptionalBackendToken(
  providedHeader: string | undefined,
  configuredToken: string | undefined
): boolean {
  const expected = configuredToken?.trim();
  if (!expected) return true;
  if (!providedHeader) return false;

  const provided = providedHeader.startsWith('Bearer ')
    ? providedHeader.slice(7).trim()
    : providedHeader.trim();

  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Validates AI edit request inputs strictly before contacting Gemini.
 */
export function validateAIEditPayload(body: unknown): { ok: true } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Invalid JSON request body.' };
  }
  const payload = body as Record<string, unknown>;
  if (typeof payload.instruction !== 'string' || !payload.instruction.trim()) {
    return { ok: false, error: 'Please provide an editing instruction.' };
  }
  if (payload.instruction.length > 2000) {
    return { ok: false, error: 'Instruction is too long (maximum 2,000 characters).' };
  }
  const project = payload.project as Record<string, unknown> | undefined;
  if (!project || !Array.isArray(project.clips) || !Array.isArray(project.tracks)) {
    return { ok: false, error: 'Valid project context is required.' };
  }
  if (project.clips.length > 500 || project.tracks.length > 64) {
    return { ok: false, error: 'Project exceeds maximum supported track/clip bounds for AI analysis.' };
  }
  if (payload.history !== undefined) {
    if (!Array.isArray(payload.history) || payload.history.length > 24) {
      return { ok: false, error: 'Conversation history is invalid or exceeds 24 entries.' };
    }
  }
  if (
    payload.previewFrameBase64 !== undefined &&
    (typeof payload.previewFrameBase64 !== 'string' || payload.previewFrameBase64.length > 3_000_000)
  ) {
    return { ok: false, error: 'Preview frame payload exceeds 3 MB limit.' };
  }
  return { ok: true };
}

/**
 * Validates speech transcription payloads strictly before contacting Gemini.
 */
export function validateTranscribePayload(body: unknown): { ok: true } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Invalid JSON request body.' };
  }
  const payload = body as Record<string, unknown>;
  if (payload.mimeType !== undefined) {
    if (typeof payload.mimeType !== 'string' || !ALLOWED_AUDIO_MIME_TYPES.has(payload.mimeType.toLowerCase())) {
      return { ok: false, error: 'Unsupported audio MIME type for transcription.' };
    }
  }
  if (payload.audioBase64 !== undefined) {
    if (typeof payload.audioBase64 !== 'string' || payload.audioBase64.length > 12_000_000) {
      return { ok: false, error: 'Audio payload exceeds 12 MB transcription limit.' };
    }
  }
  return { ok: true };
}

/**
 * Express middleware attaching standard security headers (iframe-compatible) and strict Origin CORS.
 */
export function createSecurityHeadersAndCorsMiddleware(allowedOrigins: Set<string>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(), payment=(), usb=()');

    const origin = req.headers.origin;
    const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;

    if (origin) {
      if (isOriginAllowed(origin, allowedOrigins, host)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, X-FrameForge-Session');
      } else if (req.path.startsWith('/api/')) {
        res.status(403).json({ error: 'Origin not allowed by FrameForge CORS policy.' });
        return;
      }
    }

    if (req.method === 'OPTIONS' && req.path.startsWith('/api/')) {
      res.status(204).end();
      return;
    }

    next();
  };
}

/**
 * Creates an Express middleware wrapping a SlidingWindowRateLimiter.
 */
export function createRateLimitMiddleware(limiter: SlidingWindowRateLimiter, scopeLabel: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = `${scopeLabel}:${getClientIdentifier(req)}`;
    const result = limiter.check(key);
    res.setHeader('X-RateLimit-Limit', String(result.limit));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));

    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSec));
      res.status(429).json({
        error: `Too many ${scopeLabel} requests. Please wait ${result.retryAfterSec}s before trying again.`,
        retryAfterSec: result.retryAfterSec,
      });
      return;
    }

    next();
  };
}
