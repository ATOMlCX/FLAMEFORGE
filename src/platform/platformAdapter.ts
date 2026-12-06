import { useEffect, useState } from 'react';

export type PlatformTarget = 'web' | 'pwa' | 'desktop-tauri';
export type LayoutBreakpoint = 'mobile' | 'tablet' | 'desktop';
export type ScreenOrientation = 'portrait' | 'landscape';

export interface PlatformLayoutInfo {
  target: PlatformTarget;
  breakpoint: LayoutBreakpoint;
  width: number;
  height: number;
  orientation: ScreenOrientation;
  isTouchCapable: boolean;
  isCoarsePointer: boolean;
}

/**
 * Pure breakpoint classifier shared across the responsive shell and unit tests.
 * - mobile:  < 768px  (CapCut-style bottom toolbar + contextual sheet)
 * - tablet:  768px – 1023px (adaptive workspace with collapsible docked drawer)
 * - desktop: >= 1024px (full 3-column pro NLE workstation)
 */
export function classifyBreakpoint(width: number): LayoutBreakpoint {
  if (!Number.isFinite(width) || width <= 0) return 'desktop';
  if (width < 768) return 'mobile';
  if (width < 1024) return 'tablet';
  return 'desktop';
}

export function detectPlatformTarget(): PlatformTarget {
  if (typeof window === 'undefined') return 'web';

  const win = window as unknown as {
    __TAURI__?: unknown;
    __TAURI_INTERNALS__?: unknown;
  };
  if (win.__TAURI__ || win.__TAURI_INTERNALS__) {
    return 'desktop-tauri';
  }

  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true;
  if (isStandalone) {
    return 'pwa';
  }

  return 'web';
}

/**
 * Resolves an API path against an optional configured backend URL (`VITE_API_BASE_URL`).
 * - Web / PWA default (empty base): returns the same-origin path (e.g. `/api/ai/edit`).
 * - Desktop / self-hosted remote backend: joins safely with `https://` or `http://` origin.
 * - Rejects non-HTTP(S) schemes to prevent URL injection.
 */
export function resolveApiUrl(path: string, customBaseUrl?: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const rawBase =
    customBaseUrl !== undefined
      ? customBaseUrl
      : (typeof import.meta !== 'undefined' &&
          (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE_URL) ||
        '';

  const trimmedBase = rawBase.trim().replace(/\/+$/, '');
  if (!trimmedBase) {
    return normalizedPath;
  }

  try {
    const parsed = new URL(trimmedBase);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return normalizedPath;
    }
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}${normalizedPath}`;
  } catch {
    return normalizedPath;
  }
}

const SESSION_STORAGE_KEY = 'frameforge_session_token_v1';
let inMemorySessionToken: string | null = null;

/**
 * Returns a random per-browser-session token used to isolate anonymous workspace
 * uploads/jobs when a user has not signed in to Firebase.
 */
export function getClientSessionToken(): string {
  if (inMemorySessionToken) return inMemorySessionToken;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const existing = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
      if (existing && /^[a-zA-Z0-9_-]{16,128}$/.test(existing)) {
        inMemorySessionToken = existing;
        return existing;
      }
    }
  } catch {
    // ignore storage restriction
  }

  let generated = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    generated = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } else {
    generated = `ff_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`;
  }
  inMemorySessionToken = generated;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(SESSION_STORAGE_KEY, generated);
    }
  } catch {
    // ignore storage restriction
  }
  return generated;
}

/**
 * Builds standard backend API headers including session isolation and optional
 * Firebase ID Bearer token when the user is signed in.
 */
export async function buildApiAuthHeaders(
  extraHeaders?: Record<string, string>,
  tokenProvider?: () => Promise<string | null>
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'X-FrameForge-Session': getClientSessionToken(),
    ...(extraHeaders ?? {}),
  };

  if (tokenProvider) {
    const token = await tokenProvider().catch(() => null);
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }

  return headers;
}

export function getPlatformLayoutSnapshot(): PlatformLayoutInfo {
  if (typeof window === 'undefined') {
    return {
      target: 'web',
      breakpoint: 'desktop',
      width: 1440,
      height: 900,
      orientation: 'landscape',
      isTouchCapable: false,
      isCoarsePointer: false,
    };
  }

  const width = window.innerWidth;
  const height = window.innerHeight;
  const isCoarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const isTouchCapable =
    isCoarsePointer ||
    'ontouchstart' in window ||
    (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0);

  return {
    target: detectPlatformTarget(),
    breakpoint: classifyBreakpoint(width),
    width,
    height,
    orientation: width >= height ? 'landscape' : 'portrait',
    isTouchCapable,
    isCoarsePointer,
  };
}

export function usePlatformLayout(): PlatformLayoutInfo {
  const [info, setInfo] = useState<PlatformLayoutInfo>(() => getPlatformLayoutSnapshot());

  useEffect(() => {
    let rafId: number | null = null;
    const update = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        const next = getPlatformLayoutSnapshot();
        setInfo((prev) => {
          if (
            prev.target === next.target &&
            prev.breakpoint === next.breakpoint &&
            prev.orientation === next.orientation &&
            prev.isTouchCapable === next.isTouchCapable &&
            prev.isCoarsePointer === next.isCoarsePointer &&
            Math.abs(prev.width - next.width) < 12 &&
            Math.abs(prev.height - next.height) < 12
          ) {
            return prev;
          }
          return next;
        });
      });
    };

    window.addEventListener('resize', update, { passive: true });
    window.addEventListener('orientationchange', update, { passive: true });
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);

  return info;
}
