/**
 * CloudBoost Endpoint URL Validation & Secret Redaction Utilities
 *
 * Prevents SSRF against cloud metadata services, private/loopback ranges for
 * remote cloud providers, unsafe URL schemes, and embedded URL credentials.
 */

export interface EndpointValidationResult {
  ok: boolean;
  normalizedUrl?: string;
  isSameOrigin?: boolean;
  isLocalLoopback?: boolean;
  error?: string;
}

const PRIVATE_OR_METADATA_IPV4_REGEXES = [
  /^0\./,
  /^10\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, // CGNAT 100.64.0.0/10
  /^127\./,
  /^169\.254\./, // Link-local & cloud metadata (169.254.169.254)
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^192\.0\.0\./,
  /^192\.168\./,
  /^198\.(1[89])\./,
  /^224\./,
  /^240\./,
  /^255\.255\.255\.255$/,
];

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  if (clean === '::1' || clean === '::' || clean === '0:0:0:0:0:0:0:1') return true;
  if (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd')) return true;
  if (clean.startsWith('::ffff:')) {
    const mappedV4 = clean.slice('::ffff:'.length);
    return PRIVATE_OR_METADATA_IPV4_REGEXES.some((rx) => rx.test(mappedV4));
  }
  return PRIVATE_OR_METADATA_IPV4_REGEXES.some((rx) => rx.test(clean));
}

export function isLocalhostHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower.endsWith('.localhost');
}

export function isMetadataHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return (
    lower === 'metadata.google.internal' ||
    lower === 'metadata' ||
    lower === '169.254.169.254' ||
    lower === '100.100.100.200' ||
    lower.endsWith('.internal') ||
    lower.endsWith('.local')
  );
}

/**
 * Validates a user-supplied CloudBoost endpoint URL.
 *
 * - Always rejects `javascript:`, `file:`, `data:`, `ftp:`, and embedded `user:pass@` URLs.
 * - Always rejects cloud metadata addresses (`169.254.169.254`, `metadata.google.internal`, `.internal`).
 * - For `allowSameOriginOrLoopback = false` (strict external HTTPS cloud check, used by backend proxy):
 *   requires `https:` and blocks all loopback/private/LAN/reserved IPs.
 * - For `allowSameOriginOrLoopback = true` (browser self-hosted same-origin / local server connection):
 *   allows same-origin URL or `http://localhost` / `http://127.0.0.1` for local self-hosted dev servers,
 *   while still requiring `https:` for any remote hostname.
 */
export function validateCloudBoostEndpointUrl(
  rawUrl: string,
  options?: {
    allowSameOriginOrLoopback?: boolean;
    currentOrigin?: string;
  }
): EndpointValidationResult {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Please enter a server endpoint URL.' };
  }
  if (trimmed.length > 512) {
    return { ok: false, error: 'Endpoint URL is too long (maximum 512 characters).' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: 'Enter a valid full URL starting with https:// (for example, https://render.example.com).',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: 'Do not embed usernames or passwords inside the URL. Use the separate token field instead.',
    };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      ok: false,
      error: `Unsupported URL scheme "${parsed.protocol}". Only HTTPS endpoints are allowed.`,
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host) {
    return { ok: false, error: 'Endpoint URL is missing a valid hostname.' };
  }

  if (isMetadataHostname(host)) {
    return {
      ok: false,
      error: 'Blocked unsafe internal or cloud metadata address.',
    };
  }

  const normalizedOrigin = parsed.origin;
  const isSameOrigin = Boolean(options?.currentOrigin && normalizedOrigin === options.currentOrigin);
  const isLocal = isLocalhostHostname(host);

  if (isSameOrigin && options?.allowSameOriginOrLoopback) {
    return {
      ok: true,
      normalizedUrl: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, ''),
      isSameOrigin: true,
      isLocalLoopback: isLocal,
    };
  }

  if (isLocal) {
    if (options?.allowSameOriginOrLoopback) {
      return {
        ok: true,
        normalizedUrl: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, ''),
        isSameOrigin,
        isLocalLoopback: true,
      };
    }
    return {
      ok: false,
      error: 'Loopback addresses (localhost / 127.0.0.1) cannot be probed via backend cloud relay for security.',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: 'Remote compute servers must use HTTPS so media and auth tokens are encrypted in transit.',
    };
  }

  if (isPrivateOrReservedIp(host)) {
    return {
      ok: false,
      error: 'Private, link-local, or reserved IP addresses are blocked to protect internal networks.',
    };
  }

  // Reject bare single-label hostnames without a dot (e.g., http://intranet)
  if (!host.includes('.')) {
    return {
      ok: false,
      error: 'Use a fully qualified HTTPS domain name (for example, https://compute.yourdomain.com).',
    };
  }

  return {
    ok: true,
    normalizedUrl: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, ''),
    isSameOrigin,
    isLocalLoopback: false,
  };
}

/**
 * Redacts bearer tokens, API keys, and query tokens from diagnostic/error strings
 * so user credentials never leak into logs, toasts, or error UI.
 */
export function redactSecretsFromText(text: string, knownSecrets: string[] = []): string {
  let out = String(text || '');
  for (const secret of knownSecrets) {
    if (secret && secret.trim().length >= 4) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]');
  out = out.replace(/(api[_-]?key|token|secret|password)\s*[:=]\s*['"]?[A-Za-z0-9._~+/=-]{6,}['"]?/gi, '$1=[REDACTED]');
  return out;
}
