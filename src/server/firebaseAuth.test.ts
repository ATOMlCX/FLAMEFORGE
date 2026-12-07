import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import {
  assertProductionAuthConfiguration,
  createAdminOnlyMiddleware,
  createAuthAndOwnershipMiddleware,
  getRequestPrincipal,
  isOwnerAuthorized,
  resolveBackendAuthPolicy,
  verifyFirebaseIdToken,
} from './firebaseAuth';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

function signTestJwt(
  payload: Record<string, unknown>,
  header: Record<string, unknown> = { alg: 'RS256', typ: 'JWT', kid: 'test-kid-1' }
): string {
  const headerB64 = Buffer.from(JSON.stringify(header)).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${headerB64}.${payloadB64}`);
  signer.end();
  const sig = signer.sign(privateKey).toString('base64url');
  return `${headerB64}.${payloadB64}.${sig}`;
}

const mockCertFetcher = async () => ({
  certs: { 'test-kid-1': publicPem },
  maxAgeSec: 3600,
});

function createMockRes() {
  let statusCode = 200;
  let body: unknown = null;
  const res = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      body = payload;
      return this;
    },
  } as unknown as Response;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

test('resolveBackendAuthPolicy defaults production to requireAuth=true and fails closed if unconfigured', () => {
  // 1) NODE_ENV=production without overrides MUST require auth
  const prodDefault = resolveBackendAuthPolicy({ NODE_ENV: 'production' }, { configFilePath: '' });
  assert.equal(prodDefault.isProduction, true);
  assert.equal(prodDefault.requireAuth, true);
  assert.equal(prodDefault.deploymentMode, 'production-multi-user');

  // 2) Setting REQUIRE_FIREBASE_AUTH=false alone in production MUST NOT disable auth
  const singleFlagAttempt = resolveBackendAuthPolicy(
    {
      NODE_ENV: 'production',
      REQUIRE_FIREBASE_AUTH: 'false',
    },
    { configFilePath: '' }
  );
  assert.equal(singleFlagAttempt.requireAuth, true);
  assert.equal(singleFlagAttempt.deploymentMode, 'production-multi-user');

  // 3) Production fails closed at startup when neither Firebase nor private single-user token is configured
  assert.throws(
    () =>
      assertProductionAuthConfiguration(
        {
          NODE_ENV: 'production',
          FIREBASE_PROJECT_ID: '',
          SELF_HOSTED_SINGLE_USER: 'false',
        },
        { configFilePath: '' }
      ),
    /Production server refuses to start without valid authentication/i
  );

  // 4) Private single-user self-hosting requires strong 24+ char token
  assert.throws(
    () =>
      assertProductionAuthConfiguration(
        {
          NODE_ENV: 'production',
          SELF_HOSTED_SINGLE_USER: 'true',
          AI_BACKEND_ACCESS_TOKEN: 'too-short',
        },
        { configFilePath: '' }
      ),
    /at least 24 characters/i
  );

  const validSingleUser = assertProductionAuthConfiguration(
    {
      NODE_ENV: 'production',
      SELF_HOSTED_SINGLE_USER: 'true',
      AI_BACKEND_ACCESS_TOKEN: 'replace_with_real_24_plus_char_token_value',
    },
    { configFilePath: '' }
  );
  assert.equal(validSingleUser.deploymentMode, 'private-single-user');
  assert.equal(validSingleUser.requireAuth, true);

  // 5) Production multi-user succeeds when FIREBASE_PROJECT_ID is configured
  const validMultiUser = assertProductionAuthConfiguration(
    {
      NODE_ENV: 'production',
      FIREBASE_PROJECT_ID: 'frameforge-prod-proj',
    },
    { configFilePath: '' }
  );
  assert.equal(validMultiUser.deploymentMode, 'production-multi-user');
  assert.equal(validMultiUser.requireAuth, true);

  // 6) Local non-production defaults to local-development without breaking local editing
  const localDev = resolveBackendAuthPolicy({ NODE_ENV: 'development' }, { configFilePath: '' });
  assert.equal(localDev.isProduction, false);
  assert.equal(localDev.requireAuth, false);
  assert.equal(localDev.deploymentMode, 'local-development');
});

test('verifyFirebaseIdToken validates via Admin SDK verifier (signature, issuer, audience, expiration, project)', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const validToken = signTestJwt({
    aud: 'frameforge-test-proj',
    iss: 'https://securetoken.google.com/frameforge-test-proj',
    sub: 'user_admin_sdk_1',
    email: 'creator@example.com',
    email_verified: true,
    iat: nowSec - 20,
    exp: nowSec + 3600,
    auth_time: nowSec - 20,
  });

  // Official Firebase Admin SDK verifier path
  let adminCalled = false;
  const verifiedViaAdmin = await verifyFirebaseIdToken(validToken, {
    projectId: 'frameforge-test-proj',
    nowSec,
    adminVerifier: async (raw, projectId) => {
      adminCalled = true;
      assert.equal(raw, validToken);
      assert.equal(projectId, 'frameforge-test-proj');
      return {
        uid: 'user_admin_sdk_1',
        email: 'creator@example.com',
        emailVerified: true,
        issuer: 'https://securetoken.google.com/frameforge-test-proj',
        audience: 'frameforge-test-proj',
        expiresAt: nowSec + 3600,
        issuedAt: nowSec - 20,
        verifier: 'firebase-admin',
      };
    },
  });
  assert.equal(adminCalled, true);
  assert.equal(verifiedViaAdmin.uid, 'user_admin_sdk_1');
  assert.equal(verifiedViaAdmin.audience, 'frameforge-test-proj');
  assert.equal(verifiedViaAdmin.verifier, 'firebase-admin');

  // Admin verifier mismatch on audience/project must still be rejected
  await assert.rejects(
    verifyFirebaseIdToken(validToken, {
      projectId: 'frameforge-test-proj',
      nowSec,
      adminVerifier: async () => ({
        uid: 'user_admin_sdk_1',
        emailVerified: true,
        issuer: 'https://securetoken.google.com/different-project',
        audience: 'different-project',
        expiresAt: nowSec + 3600,
        issuedAt: nowSec - 20,
        verifier: 'firebase-admin',
      }),
    }),
    /audience mismatch/i
  );

  // RS256 JWKS verification path
  const verifiedViaCerts = await verifyFirebaseIdToken(validToken, {
    projectId: 'frameforge-test-proj',
    nowSec,
    certFetcher: mockCertFetcher,
  });
  assert.equal(verifiedViaCerts.uid, 'user_admin_sdk_1');
  assert.equal(verifiedViaCerts.email, 'creator@example.com');
  assert.equal(verifiedViaCerts.emailVerified, true);
});

test('verifyFirebaseIdToken rejects empty, tampered, expired, wrong-audience, wrong-issuer, and alg:none tokens', async () => {
  const nowSec = Math.floor(Date.now() / 1000);

  await assert.rejects(
    verifyFirebaseIdToken('', { projectId: 'frameforge-test-proj', nowSec, certFetcher: mockCertFetcher }),
    /Malformed Firebase ID token/i
  );

  const validToken = signTestJwt({
    aud: 'frameforge-test-proj',
    iss: 'https://securetoken.google.com/frameforge-test-proj',
    sub: 'user_abc123',
    iat: nowSec - 30,
    exp: nowSec + 3600,
  });

  // Tampered payload
  const parts = validToken.split('.');
  const fakePayload = Buffer.from(
    JSON.stringify({
      aud: 'frameforge-test-proj',
      iss: 'https://securetoken.google.com/frameforge-test-proj',
      sub: 'admin_hijack',
      iat: nowSec - 30,
      exp: nowSec + 3600,
    })
  ).toString('base64url');
  await assert.rejects(
    verifyFirebaseIdToken(`${parts[0]}.${fakePayload}.${parts[2]}`, {
      projectId: 'frameforge-test-proj',
      nowSec,
      certFetcher: mockCertFetcher,
    }),
    /signature verification failed/i
  );

  // Expired token
  const expiredToken = signTestJwt({
    aud: 'frameforge-test-proj',
    iss: 'https://securetoken.google.com/frameforge-test-proj',
    sub: 'user_abc123',
    iat: nowSec - 7200,
    exp: nowSec - 300,
  });
  await assert.rejects(
    verifyFirebaseIdToken(expiredToken, {
      projectId: 'frameforge-test-proj',
      nowSec,
      certFetcher: mockCertFetcher,
    }),
    /expired/i
  );

  // Wrong audience
  const wrongAudToken = signTestJwt({
    aud: 'other-project',
    iss: 'https://securetoken.google.com/frameforge-test-proj',
    sub: 'user_abc123',
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });
  await assert.rejects(
    verifyFirebaseIdToken(wrongAudToken, {
      projectId: 'frameforge-test-proj',
      nowSec,
      certFetcher: mockCertFetcher,
    }),
    /audience mismatch/i
  );

  // Wrong issuer
  const wrongIssToken = signTestJwt({
    aud: 'frameforge-test-proj',
    iss: 'https://evil.example.com/frameforge-test-proj',
    sub: 'user_abc123',
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });
  await assert.rejects(
    verifyFirebaseIdToken(wrongIssToken, {
      projectId: 'frameforge-test-proj',
      nowSec,
      certFetcher: mockCertFetcher,
    }),
    /issuer mismatch/i
  );

  // alg: none attack
  const algNoneToken = signTestJwt(
    {
      aud: 'frameforge-test-proj',
      iss: 'https://securetoken.google.com/frameforge-test-proj',
      sub: 'user_abc123',
      iat: nowSec - 10,
      exp: nowSec + 3600,
    },
    { alg: 'none', kid: 'test-kid-1' }
  );
  await assert.rejects(
    verifyFirebaseIdToken(algNoneToken, {
      projectId: 'frameforge-test-proj',
      nowSec,
      certFetcher: mockCertFetcher,
    }),
    /Unsupported Firebase ID token signing algorithm/i
  );
});

test('createAuthAndOwnershipMiddleware never falls back to IP identity and enforces strict cross-user isolation', async () => {
  const localDevMw = createAuthAndOwnershipMiddleware({
    projectId: 'frameforge-test-proj',
    requireAuth: false,
    certFetcher: mockCertFetcher,
    env: { NODE_ENV: 'development' },
  });

  // 1) Missing token & missing X-FrameForge-Session MUST return 401 (NEVER fall back to req.ip!)
  const noHeaderReq = { headers: {}, ip: '203.0.113.42' } as unknown as Request;
  const noHeaderRes = createMockRes();
  let noHeaderNext = false;
  await localDevMw(noHeaderReq, noHeaderRes.res, () => {
    noHeaderNext = true;
  });
  assert.equal(noHeaderRes.getStatus(), 401);
  assert.equal(noHeaderNext, false);
  const unauthPrincipal = getRequestPrincipal(noHeaderReq);
  assert.equal(unauthPrincipal.ownerId, '');
  assert.equal(unauthPrincipal.authMethod, 'unauthenticated');
  assert.equal(isOwnerAuthorized('session:anything', unauthPrincipal), false);

  // 2) Public read-only mode (e.g. /api/health) succeeds without session but keeps unauthenticated principal
  const healthMw = createAuthAndOwnershipMiddleware({
    projectId: 'frameforge-test-proj',
    requireAuth: true,
    allowUnauthenticatedRead: true,
    certFetcher: mockCertFetcher,
    env: { NODE_ENV: 'production' },
  });
  const healthReq = { headers: {}, ip: '203.0.113.42' } as unknown as Request;
  const healthRes = createMockRes();
  let healthNext = false;
  await healthMw(healthReq, healthRes.res, () => {
    healthNext = true;
  });
  assert.equal(healthNext, true);
  assert.equal(getRequestPrincipal(healthReq).ownerId, '');

  // 3) Invalid Bearer token fails closed with 401 even when requireAuth=false
  const badReq = {
    headers: { authorization: 'Bearer not.a.valid.jwt' },
    ip: '127.0.0.1',
  } as unknown as Request;
  const badRes = createMockRes();
  let badNext = false;
  await localDevMw(badReq, badRes.res, () => {
    badNext = true;
  });
  assert.equal(badRes.getStatus(), 401);
  assert.equal(badNext, false);

  // 4) Distinct local sessions resolve to isolated ownerIds (sharing the same IP does NOT share access)
  const reqA = {
    headers: { 'x-frameforge-session': 'session_alpha_1234567890' },
    ip: '127.0.0.1',
  } as unknown as Request;
  const reqB = {
    headers: { 'x-frameforge-session': 'session_beta_0987654321' },
    ip: '127.0.0.1',
  } as unknown as Request;

  await localDevMw(reqA, createMockRes().res, () => {});
  await localDevMw(reqB, createMockRes().res, () => {});

  const principalA = getRequestPrincipal(reqA);
  const principalB = getRequestPrincipal(reqB);
  assert.notEqual(principalA.ownerId, principalB.ownerId);
  assert.equal(principalA.ownerId.includes('127.0.0.1'), false);
  assert.equal(isOwnerAuthorized(principalA.ownerId, principalA), true);
  assert.equal(isOwnerAuthorized(principalA.ownerId, principalB), false);

  // 5) Production multi-user middleware rejects anonymous session AND isolates Firebase users Alice vs Bob
  const nowSec = Math.floor(Date.now() / 1000);
  const aliceToken = signTestJwt({
    aud: 'frameforge-test-proj',
    iss: 'https://securetoken.google.com/frameforge-test-proj',
    sub: 'alice_uid',
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });
  const bobToken = signTestJwt({
    aud: 'frameforge-test-proj',
    iss: 'https://securetoken.google.com/frameforge-test-proj',
    sub: 'bob_uid',
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });

  const prodMw = createAuthAndOwnershipMiddleware({
    projectId: 'frameforge-test-proj',
    requireAuth: true,
    backendAccessToken: 'single_user_token_value_24_plus_chars',
    certFetcher: mockCertFetcher,
    env: { NODE_ENV: 'production' },
  });

  // Anonymous session rejected in production
  const anonProdRes = createMockRes();
  await prodMw(reqA, anonProdRes.res, () => {});
  assert.equal(anonProdRes.getStatus(), 401);

  // Alice and Bob authenticate cleanly and cannot access each other's resources
  const reqAlice = { headers: { authorization: `Bearer ${aliceToken}` } } as unknown as Request;
  const reqBob = { headers: { authorization: `Bearer ${bobToken}` } } as unknown as Request;
  await prodMw(reqAlice, createMockRes().res, () => {});
  await prodMw(reqBob, createMockRes().res, () => {});

  const principalAlice = getRequestPrincipal(reqAlice);
  const principalBob = getRequestPrincipal(reqBob);
  assert.equal(principalAlice.ownerId, 'uid:alice_uid');
  assert.equal(principalBob.ownerId, 'uid:bob_uid');
  assert.equal(isOwnerAuthorized('uid:alice_uid', principalAlice), true);
  assert.equal(isOwnerAuthorized('uid:alice_uid', principalBob), false);

  // Single-user backend token is NOT admin and CANNOT read Alice's resources
  const reqSingle = {
    headers: { authorization: 'Bearer single_user_token_value_24_plus_chars' },
  } as unknown as Request;
  await prodMw(reqSingle, createMockRes().res, () => {});
  const principalSingle = getRequestPrincipal(reqSingle);
  assert.equal(principalSingle.ownerId, 'service:single-user');
  assert.equal(principalSingle.isAdmin, false);
  assert.equal(isOwnerAuthorized('uid:alice_uid', principalSingle), false);
});

test('createAdminOnlyMiddleware separates admin endpoints from user/backend tokens and fails closed when unset', () => {
  // 1) Unconfigured ADMIN_API_TOKEN fails closed with 503
  const disabledAdminMw = createAdminOnlyMiddleware({ adminAccessToken: '', env: {} });
  const r503 = createMockRes();
  let called503 = false;
  disabledAdminMw(
    { headers: { authorization: 'Bearer anything' } } as unknown as Request,
    r503.res,
    () => {
      called503 = true;
    }
  );
  assert.equal(r503.getStatus(), 503);
  assert.equal(called503, false);

  // 2) Configured ADMIN_API_TOKEN rejects missing/wrong token with 403 and accepts exact token
  const adminAccessToken = 'admin_only_secret_token_32_characters_ok';
  const activeAdminMw = createAdminOnlyMiddleware({ adminAccessToken, env: {} });

  const rWrong = createMockRes();
  activeAdminMw(
    { headers: { authorization: 'Bearer wrong_token_value' } } as unknown as Request,
    rWrong.res,
    () => {}
  );
  assert.equal(rWrong.getStatus(), 403);

  const reqAdmin = {
    headers: { authorization: `Bearer ${adminAccessToken}` },
  } as unknown as Request;
  const rOk = createMockRes();
  let adminPassed = false;
  activeAdminMw(reqAdmin, rOk.res, () => {
    adminPassed = true;
  });
  assert.equal(adminPassed, true);
  const adminPrincipal = getRequestPrincipal(reqAdmin);
  assert.equal(adminPrincipal.isAdmin, true);
  assert.equal(adminPrincipal.authMethod, 'admin-token');
  assert.equal(isOwnerAuthorized('uid:alice_uid', adminPrincipal), true);
});
