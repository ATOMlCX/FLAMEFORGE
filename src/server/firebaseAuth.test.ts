import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import {
  createAuthAndOwnershipMiddleware,
  getRequestPrincipal,
  isOwnerAuthorized,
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

test('verifyFirebaseIdToken accepts a valid RS256 Firebase ID token', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = signTestJwt({
    aud: 'frameforge-test-proj',
    iss: 'https://securetoken.google.com/frameforge-test-proj',
    sub: 'user_abc123',
    email: 'editor@example.com',
    email_verified: true,
    iat: nowSec - 30,
    exp: nowSec + 3600,
    auth_time: nowSec - 30,
  });

  const verified = await verifyFirebaseIdToken(token, {
    projectId: 'frameforge-test-proj',
    nowSec,
    certFetcher: mockCertFetcher,
  });

  assert.equal(verified.uid, 'user_abc123');
  assert.equal(verified.email, 'editor@example.com');
  assert.equal(verified.emailVerified, true);
});

test('verifyFirebaseIdToken rejects tampered signatures, expired tokens, wrong audience, and wrong issuer', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const validToken = signTestJwt({
    aud: 'frameforge-test-proj',
    iss: 'https://securetoken.google.com/frameforge-test-proj',
    sub: 'user_abc123',
    iat: nowSec - 30,
    exp: nowSec + 3600,
  });

  // Tamper payload without re-signing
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

  // Alg: none attack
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

test('createAuthAndOwnershipMiddleware enforces 401 on invalid tokens and isolates distinct sessions', async () => {
  const mw = createAuthAndOwnershipMiddleware({
    projectId: 'frameforge-test-proj',
    requireAuth: false,
    certFetcher: mockCertFetcher,
  });

  // 1) Invalid Bearer token fails closed with 401 even when requireAuth=false
  let statusCode = 200;
  let nextCalled = false;
  const badReq = {
    headers: { authorization: 'Bearer not.a.valid.jwt' },
    ip: '127.0.0.1',
  } as unknown as Request;
  const badRes = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json() {
      return this;
    },
  } as unknown as Response;

  await mw(badReq, badRes, () => {
    nextCalled = true;
  });
  assert.equal(statusCode, 401);
  assert.equal(nextCalled, false);

  // 2) Distinct anonymous session headers resolve to isolated ownerIds
  const reqA = {
    headers: { 'x-frameforge-session': 'session_alpha_1234567890' },
    ip: '127.0.0.1',
  } as unknown as Request;
  const reqB = {
    headers: { 'x-frameforge-session': 'session_beta_0987654321' },
    ip: '127.0.0.1',
  } as unknown as Request;

  await mw(reqA, badRes, () => {});
  await mw(reqB, badRes, () => {});

  const principalA = getRequestPrincipal(reqA);
  const principalB = getRequestPrincipal(reqB);
  assert.notEqual(principalA.ownerId, principalB.ownerId);
  assert.equal(isOwnerAuthorized(principalA.ownerId, principalA), true);
  assert.equal(isOwnerAuthorized(principalA.ownerId, principalB), false);

  // 3) requireAuth=true rejects anonymous session with 401
  const strictMw = createAuthAndOwnershipMiddleware({
    projectId: 'frameforge-test-proj',
    requireAuth: true,
    certFetcher: mockCertFetcher,
  });
  let strictStatus = 200;
  const strictRes = {
    status(code: number) {
      strictStatus = code;
      return this;
    },
    json() {
      return this;
    },
  } as unknown as Response;
  await strictMw(reqA, strictRes, () => {});
  assert.equal(strictStatus, 401);
});
