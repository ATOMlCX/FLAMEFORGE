import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { getApps, initializeApp, cert, type App as FirebaseAdminApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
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
  verifier: 'firebase-admin' | 'x509-fallback';
}

export type PrincipalAuthMethod =
  | 'firebase'
  | 'backend-token'
  | 'admin-token'
  | 'session'
  | 'unauthenticated';

export interface RequestPrincipal {
  ownerId: string;
  uid?: string;
  email?: string;
  authenticated: boolean;
  isAdmin: boolean;
  authMethod: PrincipalAuthMethod;
}

export type DeploymentAuthMode =
  | 'production-multi-user'
  | 'private-single-user'
  | 'local-development';

export interface BackendAuthPolicy {
  isProduction: boolean;
  deploymentMode: DeploymentAuthMode;
  requireAuth: boolean;
  allowAnonymousSession: boolean;
  firebaseProjectId: string;
  hasSingleUserToken: boolean;
  hasAdminToken: boolean;
}

export type CertMap = Record<string, string>;
export type CertFetcher = () => Promise<{ certs: CertMap; maxAgeSec: number }>;
export type AdminTokenVerifier = (
  token: string,
  projectId: string
) => Promise<VerifiedFirebaseToken>;

let cachedCerts: CertMap | null = null;
let cachedCertsExpiresAt = 0;
const adminAppsByProject = new Map<string, FirebaseAdminApp>();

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

export function resolveFirebaseProjectId(
  env: NodeJS.ProcessEnv = process.env,
  configFilePath = path.resolve(process.cwd(), 'firebase-applet-config.json')
): string {
  const envId = env.FIREBASE_PROJECT_ID?.trim();
  if (envId && envId !== 'remixed-project-id' && !envId.startsWith('replace_with_')) {
    return envId;
  }

  if (!configFilePath) return '';
  try {
    if (fs.existsSync(configFilePath)) {
      const parsed = JSON.parse(fs.readFileSync(configFilePath, 'utf8')) as { projectId?: string };
      if (parsed.projectId && parsed.projectId !== 'remixed-project-id') {
        return parsed.projectId.trim();
      }
    }
  } catch {
    // ignore malformed config; startup validation and verifier will fail closed
  }
  return '';
}

/**
 * Resolves the active backend authentication policy from environment variables.
 *
 * Security defaults:
 * - Production (`NODE_ENV=production`) ALWAYS requires authentication by default.
 * - Anonymous sessions are ONLY permitted in local development (`NODE_ENV !== 'production'`),
 *   or if a production operator explicitly sets BOTH `REQUIRE_FIREBASE_AUTH=false` AND
 *   `ALLOW_INSECURE_ANONYMOUS_PRODUCTION=true` (deliberate dual opt-in).
 * - IP addresses are NEVER used as proof of user identity in any mode.
 */
export function resolveBackendAuthPolicy(
  env: NodeJS.ProcessEnv = process.env,
  options?: { configFilePath?: string }
): BackendAuthPolicy {
  const isProduction = env.NODE_ENV === 'production';
  const firebaseProjectId = resolveFirebaseProjectId(env, options?.configFilePath);
  const singleUserToken = env.AI_BACKEND_ACCESS_TOKEN?.trim() || '';
  const hasSingleUserToken = singleUserToken.length >= 16;
  const adminToken = env.ADMIN_API_TOKEN?.trim() || '';
  const hasAdminToken = adminToken.length >= 16;
  const singleUserMode = env.SELF_HOSTED_SINGLE_USER === 'true' && hasSingleUserToken;

  const explicitDisableInProd =
    env.REQUIRE_FIREBASE_AUTH === 'false' &&
    env.ALLOW_INSECURE_ANONYMOUS_PRODUCTION === 'true';

  let requireAuth: boolean;
  if (isProduction) {
    requireAuth = !explicitDisableInProd;
  } else {
    requireAuth = env.REQUIRE_FIREBASE_AUTH === 'true';
  }

  const deploymentMode: DeploymentAuthMode = singleUserMode
    ? 'private-single-user'
    : isProduction
      ? 'production-multi-user'
      : 'local-development';

  return {
    isProduction,
    deploymentMode,
    requireAuth,
    allowAnonymousSession: !requireAuth,
    firebaseProjectId,
    hasSingleUserToken,
    hasAdminToken,
  };
}

/**
 * Fail-closed startup validation for production deployments.
 * Prevents launching a publicly deployed production server when required
 * authentication is missing or misconfigured.
 */
export function assertProductionAuthConfiguration(
  env: NodeJS.ProcessEnv = process.env,
  options?: { configFilePath?: string }
): BackendAuthPolicy {
  const policy = resolveBackendAuthPolicy(env, options);

  if (policy.isProduction && policy.requireAuth) {
    if (env.SELF_HOSTED_SINGLE_USER === 'true') {
      const tokenLen = env.AI_BACKEND_ACCESS_TOKEN?.trim().length ?? 0;
      if (tokenLen < 24) {
        throw new Error(
          'FATAL AUTH CONFIGURATION: SELF_HOSTED_SINGLE_USER=true requires AI_BACKEND_ACCESS_TOKEN to be at least 24 characters long.'
        );
      }
      return policy;
    }

    const hasFirebaseProject = Boolean(policy.firebaseProjectId);
    if (!hasFirebaseProject) {
      throw new Error(
        'FATAL AUTH CONFIGURATION: Production server refuses to start without valid authentication. ' +
          'Configure FIREBASE_PROJECT_ID (or firebase-applet-config.json) for multi-user Firebase Auth, ' +
          'or set SELF_HOSTED_SINGLE_USER=true with a 24+ character AI_BACKEND_ACCESS_TOKEN for private single-user hosting.'
      );
    }
  }

  return policy;
}

function getOrCreateFirebaseAdminApp(projectId: string): FirebaseAdminApp {
  const cached = adminAppsByProject.get(projectId);
  if (cached) return cached;

  const appName = `frameforge-auth-${projectId}`;
  const existing = getApps().find((a) => a.name === appName);
  if (existing) {
    adminAppsByProject.set(projectId, existing);
    return existing;
  }

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  let app: FirebaseAdminApp;
  if (serviceAccountJson) {
    try {
      const parsed = JSON.parse(serviceAccountJson) as Record<string, string>;
      app = initializeApp(
        {
          credential: cert(parsed),
          projectId,
        },
        appName
      );
    } catch {
      throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is malformed and could not initialize Firebase Admin SDK.');
    }
  } else {
    // Official Firebase Admin SDK verifies ID token signatures, iss, aud, exp, and projectId
    // using Google's official securetoken public keys even when initialized with projectId alone.
    app = initializeApp({ projectId }, appName);
  }

  adminAppsByProject.set(projectId, app);
  return app;
}

/**
 * Verifies a Firebase Auth ID token using the official Firebase Admin SDK.
 * Explicitly checks token signature, issuer, audience, expiration, subject, and project identity.
 */
export async function verifyFirebaseIdTokenWithAdminSdk(
  token: string,
  projectId: string,
  checkRevoked = process.env.FIREBASE_CHECK_REVOKED === 'true'
): Promise<VerifiedFirebaseToken> {
  const cleanProjectId = projectId.trim();
  if (!cleanProjectId) {
    throw new Error('Firebase projectId is not configured on the server.');
  }

  const app = getOrCreateFirebaseAdminApp(cleanProjectId);
  const auth = getAuth(app);
  const decoded = await auth.verifyIdToken(token.trim(), checkRevoked);

  const expectedIssuer = `https://securetoken.google.com/${cleanProjectId}`;
  if (decoded.aud !== cleanProjectId) {
    throw new Error('Firebase ID token audience mismatch.');
  }
  if (decoded.iss !== expectedIssuer) {
    throw new Error('Firebase ID token issuer mismatch.');
  }
  if (!decoded.uid || typeof decoded.uid !== 'string' || decoded.uid.length > 128) {
    throw new Error('Firebase ID token subject (uid) is missing or invalid.');
  }

  return {
    uid: decoded.uid,
    email: typeof decoded.email === 'string' ? decoded.email : undefined,
    emailVerified: decoded.email_verified === true,
    issuer: decoded.iss,
    audience: decoded.aud,
    expiresAt: decoded.exp,
    issuedAt: decoded.iat,
    verifier: 'firebase-admin',
  };
}

function decodeBase64UrlJson<T>(segment: string): T {
  const decoded = Buffer.from(segment, 'base64url').toString('utf8');
  return JSON.parse(decoded) as T;
}

/**
 * Cryptographic Firebase ID token verifier.
 * - Uses official Firebase Admin SDK (`getAuth().verifyIdToken`) in runtime production/dev.
 * - Supports injectable `adminVerifier` or `certFetcher` for deterministic offline unit tests.
 */
export async function verifyFirebaseIdToken(
  token: string,
  options: {
    projectId: string;
    nowSec?: number;
    certFetcher?: CertFetcher;
    adminVerifier?: AdminTokenVerifier;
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

  // If no custom certFetcher is supplied, verify with the official Firebase Admin SDK
  if (options.adminVerifier) {
    const verified = await options.adminVerifier(trimmed, projectId);
    const expectedIssuer = `https://securetoken.google.com/${projectId}`;
    if (verified.audience !== projectId) {
      throw new Error('Firebase ID token audience mismatch.');
    }
    if (verified.issuer !== expectedIssuer) {
      throw new Error('Firebase ID token issuer mismatch.');
    }
    return verified;
  }
  if (!options.certFetcher) {
    return verifyFirebaseIdTokenWithAdminSdk(trimmed, projectId);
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

  const { certs } = await options.certFetcher();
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
    verifier: 'x509-fallback',
  };
}

const SESSION_HEADER_RE = /^[a-zA-Z0-9_-]{16,128}$/;

function hashOwnerSecret(prefix: string, raw: string): string {
  const digest = crypto.createHash('sha256').update(`${prefix}:${raw}`).digest('hex').slice(0, 32);
  return `${prefix}:${digest}`;
}

function verifyExactToken(providedHeader: string | undefined, expectedToken: string | undefined): boolean {
  const expected = expectedToken?.trim();
  if (!expected || !providedHeader) return false;
  return verifyOptionalBackendToken(providedHeader, expected);
}

export interface RequestWithPrincipal extends Request {
  principal?: RequestPrincipal;
}

/**
 * Returns the verified request principal.
 * NEVER synthesizes an IP-based identity if authentication did not occur.
 */
export function getRequestPrincipal(req: Request): RequestPrincipal {
  const existing = (req as RequestWithPrincipal).principal;
  if (existing) return existing;
  return {
    ownerId: '',
    authenticated: false,
    isAdmin: false,
    authMethod: 'unauthenticated',
  };
}

/**
 * Checks whether the active principal is authorized to access a resource owned by `resourceOwnerId`.
 * - Fails closed when resourceOwnerId or principal.ownerId is missing.
 * - Only exact owner match or explicitly verified admin-token is authorized.
 * - Never treats an IP address as proof of identity.
 */
export function isOwnerAuthorized(resourceOwnerId: string | undefined, principal: RequestPrincipal): boolean {
  if (!resourceOwnerId || !principal.ownerId) return false;
  if (principal.authMethod === 'unauthenticated') return false;
  if (principal.isAdmin && principal.authMethod === 'admin-token') return true;
  return resourceOwnerId === principal.ownerId;
}

/**
 * Express middleware that verifies Firebase ID tokens via Firebase Admin SDK,
 * enforces production authentication defaults, isolates per-user ownership,
 * and NEVER falls back to IP-based identity.
 */
export function createAuthAndOwnershipMiddleware(options?: {
  projectId?: string;
  requireAuth?: boolean;
  allowUnauthenticatedRead?: boolean;
  backendAccessToken?: string;
  adminAccessToken?: string;
  certFetcher?: CertFetcher;
  adminVerifier?: AdminTokenVerifier;
  env?: NodeJS.ProcessEnv;
}) {
  const env = options?.env ?? process.env;
  const policy = resolveBackendAuthPolicy(env);
  const projectId = options?.projectId ?? policy.firebaseProjectId;
  const requireAuth = options?.requireAuth ?? policy.requireAuth;
  const allowUnauthenticatedRead = Boolean(options?.allowUnauthenticatedRead);

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const authHeader = req.headers.authorization;
    const configuredAdminToken = options?.adminAccessToken ?? env.ADMIN_API_TOKEN;
    const configuredBackendToken = options?.backendAccessToken ?? env.AI_BACKEND_ACCESS_TOKEN;

    if (authHeader && authHeader.trim()) {
      // 1) Separate administrative token (strictly for admin/internal operations)
      if (verifyExactToken(authHeader, configuredAdminToken)) {
        (req as RequestWithPrincipal).principal = {
          ownerId: 'admin:operator',
          authenticated: true,
          isAdmin: true,
          authMethod: 'admin-token',
        };
        next();
        return;
      }

      // 2) Private single-user self-hosted access token (isolated to service:single-user, NOT global admin)
      if (verifyExactToken(authHeader, configuredBackendToken)) {
        (req as RequestWithPrincipal).principal = {
          ownerId: 'service:single-user',
          authenticated: true,
          isAdmin: false,
          authMethod: 'backend-token',
        };
        next();
        return;
      }

      // 3) Multi-user Firebase Auth ID token verified via official Firebase Admin SDK
      const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      if (!bearerToken) {
        res.status(401).json({ error: 'Invalid Authorization header format. Expected Bearer token.' });
        return;
      }

      try {
        const verified = await verifyFirebaseIdToken(bearerToken, {
          projectId,
          certFetcher: options?.certFetcher,
          adminVerifier: options?.adminVerifier,
        });
        (req as RequestWithPrincipal).principal = {
          ownerId: `uid:${verified.uid}`,
          uid: verified.uid,
          email: verified.email,
          authenticated: true,
          isAdmin: false,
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

    // Read-only health/quota diagnostics do not need an owner identity
    if (allowUnauthenticatedRead) {
      (req as RequestWithPrincipal).principal = {
        ownerId: '',
        authenticated: false,
        isAdmin: false,
        authMethod: 'unauthenticated',
      };
      next();
      return;
    }

    // Production default (and explicit REQUIRE_FIREBASE_AUTH=true): fail closed with 401
    if (requireAuth) {
      res.status(401).json({
        error: 'Authentication required. Provide a verified Firebase ID token (Sign in with Google) to use cloud processing endpoints.',
      });
      return;
    }

    // Explicit local development only: require an unguessable per-browser session token.
    // NEVER fall back to req.ip as proof of user identity.
    const rawSession = req.headers['x-frameforge-session'];
    const sessionHeader = typeof rawSession === 'string' ? rawSession.trim() : '';
    if (SESSION_HEADER_RE.test(sessionHeader)) {
      (req as RequestWithPrincipal).principal = {
        ownerId: hashOwnerSecret('anon', sessionHeader),
        authenticated: false,
        isAdmin: false,
        authMethod: 'session',
      };
      next();
      return;
    }

    res.status(401).json({
      error:
        'Missing authentication or session header. Sign in with Firebase Auth (or include a valid X-FrameForge-Session token in local development mode). IP-based identity is disabled.',
    });
  };
}

/**
 * Separate middleware strictly protecting administrative & internal operational routes.
 * Requires a configured ADMIN_API_TOKEN (fails closed if unset or mismatched).
 */
export function createAdminOnlyMiddleware(options?: {
  adminAccessToken?: string;
  env?: NodeJS.ProcessEnv;
}) {
  const env = options?.env ?? process.env;
  return (req: Request, res: Response, next: NextFunction): void => {
    const configuredAdminToken = (options?.adminAccessToken ?? env.ADMIN_API_TOKEN)?.trim();
    if (!configuredAdminToken || configuredAdminToken.length < 16) {
      res.status(503).json({
        error: 'Administrative endpoints are disabled until ADMIN_API_TOKEN (16+ characters) is configured on the server.',
      });
      return;
    }

    const authHeader = req.headers.authorization;
    if (!verifyExactToken(authHeader, configuredAdminToken)) {
      res.status(403).json({
        error: 'Forbidden: valid administrative token required for internal admin endpoints.',
      });
      return;
    }

    (req as RequestWithPrincipal).principal = {
      ownerId: 'admin:operator',
      authenticated: true,
      isAdmin: true,
      authMethod: 'admin-token',
    };
    next();
  };
}
