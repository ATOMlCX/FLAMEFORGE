import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { verifyOptionalBackendToken } from './securityMiddleware';

const GOOGLE_SECURETOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

export interface VerifiedFirebaseToken {
  uid: string;
  email?: string;
  emailVerified: boolean;
  issuer: string;
  audience: string;
  expiresAt: number;
  issuedAt: number;
}

export interface RequestPrincipal {
  ownerId: string;
  uid?: string;
  email?: string;
  authenticated: boolean;
  authMethod: 'firebase' | 'backend-token' | 'session' | 'ip-fallback';
}

export type CertMap = Record<string, string>;
export type CertFetcher = () => Promise<{ certs: CertMap; maxAgeSec: number }>;

let cachedCerts: CertMap | null = null;
let cachedCertsExpiresAt = 0;

function parseMaxAgeFromCacheControl(header: string | null): number {
  if (!header) return 3600;
  const match = header.match(/max-age=(\d+)/i);
  if (!match) return 3600;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 60 ? Math.min(parsed, 86_400) : 3600;
}

export async function fetchGoogleFirebaseCerts(): Promise<{ certs: CertMap; maxAgeSec: number }> {
  const now = Date.now();
  if (cachedCerts && now < cachedCertsExpiresAt) {
    return {
      certs: cachedCerts,
      maxAgeSec: Math.max(60, Math.floor((cachedCertsExpiresAt - now) / 1000)),
    };
  }

  const resp = await fetch(GOOGLE_SECURETOKEN_CERTS_URL, {
    headers: { Accept: 'application/json' },
  });
  if (!resp.ok) {
    throw new Error(`Failed to fetch Firebase public signing certificates (HTTP ${resp.status}).`);
  }
  const certs = (await resp.json()) as CertMap;
  if (!certs || typeof certs !== 'object' || Object.keys(certs).length === 0) {
    throw new Error('Firebase signing certificate response was empty.');
  }
  const maxAgeSec = parseMaxAgeFromCacheControl(resp.headers.get('cache-control'));
  cachedCerts = certs;
  cachedCertsExpiresAt = now + maxAgeSec * 1000;
  return { certs, maxAgeSec };
}

export function resolveFirebaseProjectId(env: NodeJS.ProcessEnv = process.env): string {
  const envId = env.FIREBASE_PROJECT_ID?.trim();
  if (envId) return envId;

  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  try {
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { projectId?: string };
      if (parsed.projectId && parsed.projectId !== 'remixed-project-id') {
        return parsed.projectId.trim();
      }
    }
  } catch {
    // ignore malformed config; verifier will fail closed if projectId is missing
  }
  return '';
}

function decodeBase64UrlJson<T>(segment: string): T {
  const decoded = Buffer.from(segment, 'base64url').toString('utf8');
  return JSON.parse(decoded) as T;
}

/**
 * Cryptographically verifies a Firebase Auth ID token (RS256 JWT) using Google's
 * official X.509 public certificates without requiring IAM or service account keys.
 */
export async function verifyFirebaseIdToken(
  token: string,
  options: {
    projectId: string;
    nowSec?: number;
    certFetcher?: CertFetcher;
  }
): Promise<VerifiedFirebaseToken> {
  const projectId = options.projectId.trim();
  if (!projectId) {
    throw new Error('Firebase projectId is not configured on the server.');
  }

  const trimmed = token.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3 || parts.some((p) => !p)) {
    throw new Error('Malformed Firebase ID token.');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  let header: { alg?: string; kid?: string; typ?: string };
  let payload: {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    auth_time?: number;
    email?: string;
    email_verified?: boolean;
  };

  try {
    header = decodeBase64UrlJson(headerB64);
    payload = decodeBase64UrlJson(payloadB64);
  } catch {
    throw new Error('Invalid Firebase ID token encoding.');
  }

  if (header.alg !== 'RS256' || !header.kid || typeof header.kid !== 'string') {
    throw new Error('Unsupported Firebase ID token signing algorithm or missing key ID.');
  }

  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const clockSkewSec = 60;
  const expectedIssuer = `https://securetoken.google.com/${projectId}`;

  if (payload.aud !== projectId) {
    throw new Error('Firebase ID token audience mismatch.');
  }
  if (payload.iss !== expectedIssuer) {
    throw new Error('Firebase ID token issuer mismatch.');
  }
  if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
    throw new Error('Firebase ID token subject (uid) is missing or invalid.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec - clockSkewSec) {
    throw new Error('Firebase ID token has expired.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + clockSkewSec) {
    throw new Error('Firebase ID token issued-at timestamp is invalid.');
  }
  if (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + clockSkewSec) {
    throw new Error('Firebase ID token auth_time is in the future.');
  }

  const fetcher = options.certFetcher ?? fetchGoogleFirebaseCerts;
  const { certs } = await fetcher();
  const certOrPem = certs[header.kid];
  if (!certOrPem) {
    throw new Error('Firebase ID token signing key ID is unrecognized.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();

  const signatureBuf = Buffer.from(signatureB64, 'base64url');
  const validSig = verifier.verify(certOrPem, signatureBuf);
  if (!validSig) {
    throw new Error('Firebase ID token signature verification failed.');
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    emailVerified: payload.email_verified === true,
    issuer: payload.iss,
    audience: payload.aud,
    expiresAt: payload.exp,
    issuedAt: payload.iat,
  };
}

const SESSION_HEADER_RE = /^[a-zA-Z0-9_-]{16,128}$/;

function hashOwnerSecret(prefix: string, raw: string): string {
  const digest = crypto.createHash('sha256').update(`${prefix}:${raw}`).digest('hex').slice(0, 32);
  return `${prefix}:${digest}`;
}

export interface RequestWithPrincipal extends Request {
  principal?: RequestPrincipal;
}

export function getRequestPrincipal(req: Request): RequestPrincipal {
  const existing = (req as RequestWithPrincipal).principal;
  if (existing) return existing;
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return {
    ownerId: hashOwnerSecret('ip', ip),
    authenticated: false,
    authMethod: 'ip-fallback',
  };
}

export function isOwnerAuthorized(resourceOwnerId: string | undefined, principal: RequestPrincipal): boolean {
  if (!resourceOwnerId) return false;
  if (principal.authMethod === 'backend-token') return true;
  return resourceOwnerId === principal.ownerId;
}

/**
 * Express middleware that verifies Firebase ID tokens whenever Authorization: Bearer is supplied,
 * enforces mandatory Firebase auth when REQUIRE_FIREBASE_AUTH=true, and binds every request to a
 * deterministic ownerId so uploads, media, proxies, and render jobs cannot be accessed across owners.
 */
export function createAuthAndOwnershipMiddleware(options?: {
  projectId?: string;
  requireAuth?: boolean;
  backendAccessToken?: string;
  certFetcher?: CertFetcher;
}) {
  const projectId = options?.projectId ?? resolveFirebaseProjectId();
  const requireAuth = options?.requireAuth ?? process.env.REQUIRE_FIREBASE_AUTH === 'true';

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const authHeader = req.headers.authorization;
    const configuredBackendToken = options?.backendAccessToken ?? process.env.AI_BACKEND_ACCESS_TOKEN;

    if (authHeader && authHeader.trim()) {
      // Allow configured static backend access token for private self-hosted automation
      if (configuredBackendToken?.trim() && verifyOptionalBackendToken(authHeader, configuredBackendToken)) {
        (req as RequestWithPrincipal).principal = {
          ownerId: 'service:backend-token',
          authenticated: true,
          authMethod: 'backend-token',
        };
        next();
        return;
      }

      const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      if (!bearerToken) {
        res.status(401).json({ error: 'Invalid Authorization header format. Expected Bearer token.' });
        return;
      }

      try {
        const verified = await verifyFirebaseIdToken(bearerToken, {
          projectId,
          certFetcher: options?.certFetcher,
        });
        (req as RequestWithPrincipal).principal = {
          ownerId: `uid:${verified.uid}`,
          uid: verified.uid,
          email: verified.email,
          authenticated: true,
          authMethod: 'firebase',
        };
        next();
        return;
      } catch (err) {
        res.status(401).json({
          error: err instanceof Error ? err.message : 'Firebase ID token verification failed.',
        });
        return;
      }
    }

    if (requireAuth) {
      res.status(401).json({
        error: 'Authentication required. Please sign in with Google to use cloud backend endpoints.',
      });
      return;
    }

    // Anonymous local/preview session isolation via unguessable per-session header
    const rawSession = req.headers['x-frameforge-session'];
    const sessionHeader = typeof rawSession === 'string' ? rawSession.trim() : '';
    if (SESSION_HEADER_RE.test(sessionHeader)) {
      (req as RequestWithPrincipal).principal = {
        ownerId: hashOwnerSecret('anon', sessionHeader),
        authenticated: false,
        authMethod: 'session',
      };
      next();
      return;
    }

    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    (req as RequestWithPrincipal).principal = {
      ownerId: hashOwnerSecret('ip', ip),
      authenticated: false,
      authMethod: 'ip-fallback',
    };
    next();
  };
}
