/**
 * Server-Side CloudBoost Security & SSRF Protection Utilities
 *
 * Enforces strict SSRF protections before any backend outbound fetch to a
 * user-supplied CloudBoost provider endpoint:
 * - Only HTTPS endpoints with valid public hostnames
 * - Rejects embedded credentials, loopback, private RFC1918, link-local,
 *   and cloud metadata addresses (both literal IP and DNS-resolved IPs)
 * - Disables automatic redirects (`redirect: 'error'`) to prevent redirect-to-metadata SSRF
 * - Enforces tight timeout and response byte caps
 * - Redacts secrets from any error text
 */

import dns from 'node:dns/promises';
import {
  isPrivateOrReservedIp,
  redactSecretsFromText,
  validateCloudBoostEndpointUrl,
} from '../cloudboost/endpointSecurity';

export interface SafeOutboundCheckResult {
  ok: boolean;
  normalizedUrl?: string;
  resolvedIps?: string[];
  error?: string;
}

export async function assertSafeExternalProviderUrl(
  rawUrl: string,
  dnsLookup: (hostname: string) => Promise<Array<{ address: string }>> = (host) =>
    dns.lookup(host, { all: true })
): Promise<SafeOutboundCheckResult> {
  const staticCheck = validateCloudBoostEndpointUrl(rawUrl, {
    allowSameOriginOrLoopback: false,
  });
  if (!staticCheck.ok || !staticCheck.normalizedUrl) {
    return { ok: false, error: staticCheck.error || 'Unsafe endpoint URL.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(staticCheck.normalizedUrl);
  } catch {
    return { ok: false, error: 'Malformed endpoint URL.' };
  }

  try {
    const records = await dnsLookup(parsed.hostname);
    if (!records || records.length === 0) {
      return { ok: false, error: 'Endpoint hostname did not resolve to any IP address.' };
    }
    const ips = records.map((r) => r.address);
    for (const ip of ips) {
      if (isPrivateOrReservedIp(ip)) {
        return {
          ok: false,
          error: 'Endpoint hostname resolves to a private, loopback, or metadata IP address and was blocked.',
        };
      }
    }
    return {
      ok: true,
      normalizedUrl: staticCheck.normalizedUrl,
      resolvedIps: ips,
    };
  } catch {
    return {
      ok: false,
      error: 'Could not resolve endpoint hostname via DNS. Verify the domain name and try again.',
    };
  }
}

export async function safeBoundedJsonFetch(
  url: string,
  options: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    maxBytes?: number;
    secretsToRedact?: string[];
  } = {}
): Promise<{ ok: boolean; status: number; data?: Record<string, unknown>; error?: string }> {
  const timeoutMs = Math.min(8_000, Math.max(1_000, options.timeoutMs ?? 5_000));
  const maxBytes = Math.min(256 * 1024, Math.max(4 * 1024, options.maxBytes ?? 64 * 1024));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(url, {
      method: options.method || 'GET',
      headers: options.headers,
      body: options.body,
      redirect: 'error',
      signal: controller.signal,
    });

    const contentLength = Number(resp.headers.get('content-length') || 0);
    if (contentLength > maxBytes) {
      return { ok: false, status: resp.status, error: 'Remote endpoint response exceeded safety size limit.' };
    }

    const rawText = await resp.text();
    if (Buffer.byteLength(rawText, 'utf8') > maxBytes) {
      return { ok: false, status: resp.status, error: 'Remote endpoint response exceeded safety size limit.' };
    }

    let parsed: Record<string, unknown> | undefined;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      parsed = undefined;
    }

    if (!resp.ok) {
      const remoteErr =
        typeof parsed?.error === 'string'
          ? redactSecretsFromText(parsed.error, options.secretsToRedact)
          : `Remote server returned HTTP ${resp.status}.`;
      return { ok: false, status: resp.status, data: parsed, error: remoteErr };
    }

    return { ok: true, status: resp.status, data: parsed };
  } catch (err) {
    const rawMsg =
      err instanceof Error && err.name === 'AbortError'
        ? 'Connection timed out while contacting remote provider.'
        : err instanceof Error
          ? err.message
          : 'Network error contacting remote provider.';
    return {
      ok: false,
      status: 0,
      error: redactSecretsFromText(rawMsg, options.secretsToRedact),
    };
  } finally {
    clearTimeout(timer);
  }
}
