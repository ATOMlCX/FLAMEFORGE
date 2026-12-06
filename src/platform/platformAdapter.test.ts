import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyBreakpoint, resolveApiUrl } from './platformAdapter.ts';

test('classifyBreakpoint cleanly separates mobile, tablet, and desktop viewports', () => {
  assert.equal(classifyBreakpoint(360), 'mobile');
  assert.equal(classifyBreakpoint(390), 'mobile');
  assert.equal(classifyBreakpoint(767), 'mobile');
  assert.equal(classifyBreakpoint(768), 'tablet');
  assert.equal(classifyBreakpoint(834), 'tablet');
  assert.equal(classifyBreakpoint(1023), 'tablet');
  assert.equal(classifyBreakpoint(1024), 'desktop');
  assert.equal(classifyBreakpoint(1440), 'desktop');
  assert.equal(classifyBreakpoint(0), 'desktop');
});

test('resolveApiUrl supports same-origin web/PWA and optional remote HTTPS backend safely', () => {
  assert.equal(resolveApiUrl('/api/health', ''), '/api/health');
  assert.equal(resolveApiUrl('api/ai/edit', ''), '/api/ai/edit');
  assert.equal(
    resolveApiUrl('/api/ai/edit', 'https://api.frameforge.example/'),
    'https://api.frameforge.example/api/ai/edit'
  );
  assert.equal(
    resolveApiUrl('/api/health', 'http://localhost:3000'),
    'http://localhost:3000/api/health'
  );
  // Rejects unsafe schemes
  assert.equal(resolveApiUrl('/api/health', 'javascript:alert(1)'), '/api/health');
  assert.equal(resolveApiUrl('/api/health', 'file:///etc/passwd'), '/api/health');
  assert.equal(resolveApiUrl('/api/health', 'not a url'), '/api/health');
});
