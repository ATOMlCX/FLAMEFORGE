/**
 * Server-Side CloudBoost SSRF & DNS Resolution Security Tests
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { assertSafeExternalProviderUrl } from './cloudBoostSecurity';

test('assertSafeExternalProviderUrl blocks DNS-resolved private, loopback, link-local, and metadata IPs', async () => {
  const privateIps = [
    '127.0.0.1',
    '10.20.30.40',
    '172.16.5.4',
    '192.168.0.1',
    '169.254.169.254',
    '::1',
    'fe80::1',
    'fc00::1234',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
  ];

  for (const ip of privateIps) {
    const res = await assertSafeExternalProviderUrl('https://evil-rebind.example.com', async () => [
      { address: ip },
    ]);
    assert.equal(res.ok, false, `Expected DNS-resolved IP ${ip} to be blocked`);
  }
});

test('assertSafeExternalProviderUrl fails closed when DNS resolution fails or returns empty', async () => {
  const emptyDns = await assertSafeExternalProviderUrl('https://no-record.example.com', async () => []);
  assert.equal(emptyDns.ok, false);

  const errDns = await assertSafeExternalProviderUrl('https://nxdomain.example.com', async () => {
    throw new Error('ENOTFOUND');
  });
  assert.equal(errDns.ok, false);
});

test('assertSafeExternalProviderUrl allows valid HTTPS host resolving strictly to public IPs', async () => {
  const res = await assertSafeExternalProviderUrl('https://compute.example.com/', async () => [
    { address: '93.184.216.34' },
  ]);
  assert.equal(res.ok, true);
  assert.equal(res.normalizedUrl, 'https://compute.example.com');
  assert.deepEqual(res.resolvedIps, ['93.184.216.34']);
});

test('assertSafeExternalProviderUrl rejects mixed public + private DNS records', async () => {
  const res = await assertSafeExternalProviderUrl('https://dual-dns.example.com', async () => [
    { address: '93.184.216.34' },
    { address: '10.0.0.1' },
  ]);
  assert.equal(res.ok, false);
});
