import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DailyAIQuotaGuard,
  SlidingWindowRateLimiter,
  buildAllowedOrigins,
  isOriginAllowed,
  sanitizePublicError,
  validateAIEditPayload,
  validateTranscribePayload,
  verifyOptionalBackendToken,
} from './securityMiddleware';

test('securityMiddleware: SlidingWindowRateLimiter blocks bursts and recovers after window', () => {
  const limiter = new SlidingWindowRateLimiter(10_000, 3);
  const t0 = 1_000_000;

  assert.equal(limiter.check('ai:1.2.3.4', t0).allowed, true);
  assert.equal(limiter.check('ai:1.2.3.4', t0 + 100).allowed, true);
  assert.equal(limiter.check('ai:1.2.3.4', t0 + 200).allowed, true);

  const blocked = limiter.check('ai:1.2.3.4', t0 + 300);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.ok(blocked.retryAfterSec >= 9);

  // Separate client is unaffected
  assert.equal(limiter.check('ai:5.6.7.8', t0 + 300).allowed, true);

  // Window slides past t0
  const recovered = limiter.check('ai:1.2.3.4', t0 + 10_050);
  assert.equal(recovered.allowed, true);
});

test('securityMiddleware: DailyAIQuotaGuard enforces per-user and global daily caps with UTC rollover', () => {
  const guard = new DailyAIQuotaGuard(2, 3);
  const day1 = new Date('2026-12-06T12:00:00Z');
  const day2 = new Date('2026-12-07T00:01:00Z');

  assert.equal(guard.consume('userA', day1).allowed, true);
  assert.equal(guard.consume('userA', day1).allowed, true);
  const userCap = guard.consume('userA', day1);
  assert.equal(userCap.allowed, false);
  assert.match(userCap.reason ?? '', /per-user AI request limit/i);

  assert.equal(guard.consume('userB', day1).allowed, true);
  const globalCap = guard.consume('userC', day1);
  assert.equal(globalCap.allowed, false);
  assert.match(globalCap.reason ?? '', /Daily server AI quota/i);

  // Next UTC day resets cleanly
  assert.equal(guard.consume('userA', day2).allowed, true);
});

test('securityMiddleware: strict CORS allows same-origin, explicit allowlist, and Tauri; blocks unknown origins', () => {
  const allowed = buildAllowedOrigins({
    APP_URL: 'https://studio.frameforge.app',
    ALLOWED_ORIGINS: 'https://preview.frameforge.app',
  });

  assert.equal(isOriginAllowed('https://studio.frameforge.app', allowed, 'api.frameforge.app'), true);
  assert.equal(isOriginAllowed('https://preview.frameforge.app', allowed, 'api.frameforge.app'), true);
  assert.equal(isOriginAllowed('tauri://localhost', allowed, 'api.frameforge.app'), true);
  assert.equal(isOriginAllowed('https://api.frameforge.app', allowed, 'api.frameforge.app'), true);
  assert.equal(isOriginAllowed('https://evil-site.example', allowed, 'api.frameforge.app'), false);
  assert.equal(isOriginAllowed('javascript:alert(1)', allowed, 'api.frameforge.app'), false);
});

test('securityMiddleware: sanitizePublicError redacts leaked keys, tokens, and internal paths', () => {
  const leaked = new Error(
    'Upstream failed with key AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456 and Bearer secret_token_value_12345 at /app/applet/server.ts'
  );
  const safe = sanitizePublicError(leaked, 'Fallback error');
  assert.equal(safe.includes('AIzaSy'), false);
  assert.equal(safe.includes('secret_token_value_12345'), false);
  assert.equal(safe.includes('/app/applet/server.ts'), false);
  assert.ok(safe.includes('[REDACTED]'));
});

test('securityMiddleware: optional backend token verification uses strict matching', () => {
  assert.equal(verifyOptionalBackendToken(undefined, undefined), true);
  assert.equal(verifyOptionalBackendToken(undefined, 'my-private-token'), false);
  assert.equal(verifyOptionalBackendToken('Bearer wrong-token', 'my-private-token'), false);
  assert.equal(verifyOptionalBackendToken('Bearer my-private-token', 'my-private-token'), true);
});

test('securityMiddleware: AI and transcription payload validators reject malformed or oversized input', () => {
  assert.equal(validateAIEditPayload({ instruction: '', project: { clips: [], tracks: [] } }).ok, false);
  assert.equal(
    validateAIEditPayload({ instruction: 'x'.repeat(2001), project: { clips: [], tracks: [] } }).ok,
    false
  );
  assert.equal(
    validateAIEditPayload({ instruction: 'Make it cinematic', project: { clips: [], tracks: [] } }).ok,
    true
  );

  assert.equal(validateTranscribePayload({ mimeType: 'application/javascript' }).ok, false);
  assert.equal(validateTranscribePayload({ mimeType: 'audio/wav', audioBase64: 'AAAA' }).ok, true);
});
