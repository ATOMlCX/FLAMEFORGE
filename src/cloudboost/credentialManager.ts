/**
 * FrameForge CloudBoost — Volatile In-Memory Credential Manager
 *
 * Mandatory Privacy & Security Guarantee:
 * - Credentials (API keys, Bearer tokens, server tokens) are held strictly in
 *   process/browser JavaScript memory.
 * - NEVER written to Firestore, localStorage, sessionStorage, IndexedDB,
 *   analytics, error logs, or exported project JSON backups.
 * - Automatically wiped when the browser tab closes or when the user revokes/disconnects.
 */

import type { CloudBoostProviderId } from './types';

interface StoredVolatileCredential {
  providerId: CloudBoostProviderId;
  token: string;
  label: string;
  storedAt: number;
  expiresAt: number | null;
}

export interface CredentialStatusSummary {
  hasStoredCredential: boolean;
  providerId: CloudBoostProviderId | null;
  storageLocation: 'volatile-memory-only';
  persistedInFirestore: false;
  persistedInLocalStorage: false;
  storedAt: number | null;
  maskedPreview: string | null;
}

class CloudBoostCredentialManager {
  private readonly credentials = new Map<CloudBoostProviderId, StoredVolatileCredential>();

  setCredential(
    providerId: CloudBoostProviderId,
    rawToken: string,
    options?: { label?: string; ttlMs?: number }
  ): void {
    const trimmed = rawToken.trim();
    if (!trimmed) {
      this.credentials.delete(providerId);
      return;
    }
    const now = Date.now();
    this.credentials.set(providerId, {
      providerId,
      token: trimmed,
      label: options?.label || 'Session Bearer Token',
      storedAt: now,
      expiresAt: options?.ttlMs ? now + options.ttlMs : null,
    });
  }

  getCredential(providerId: CloudBoostProviderId): string | undefined {
    const entry = this.credentials.get(providerId);
    if (!entry) return undefined;
    if (entry.expiresAt !== null && Date.now() > entry.expiresAt) {
      this.credentials.delete(providerId);
      return undefined;
    }
    return entry.token;
  }

  hasCredential(providerId: CloudBoostProviderId): boolean {
    return Boolean(this.getCredential(providerId));
  }

  revokeCredential(providerId: CloudBoostProviderId): void {
    this.credentials.delete(providerId);
  }

  revokeAll(): void {
    this.credentials.clear();
  }

  getAllActiveTokensForRedaction(): string[] {
    const list: string[] = [];
    for (const entry of this.credentials.values()) {
      list.push(entry.token);
    }
    return list;
  }

  getStatusSummary(providerId?: CloudBoostProviderId | null): CredentialStatusSummary {
    const targetEntry = providerId
      ? this.credentials.get(providerId)
      : Array.from(this.credentials.values())[0];

    if (!targetEntry || (targetEntry.expiresAt !== null && Date.now() > targetEntry.expiresAt)) {
      if (targetEntry) this.credentials.delete(targetEntry.providerId);
      return {
        hasStoredCredential: false,
        providerId: null,
        storageLocation: 'volatile-memory-only',
        persistedInFirestore: false,
        persistedInLocalStorage: false,
        storedAt: null,
        maskedPreview: null,
      };
    }

    const token = targetEntry.token;
    const maskedPreview =
      token.length <= 6 ? '••••••' : `${token.slice(0, 2)}••••••${token.slice(-2)}`;

    return {
      hasStoredCredential: true,
      providerId: targetEntry.providerId,
      storageLocation: 'volatile-memory-only',
      persistedInFirestore: false,
      persistedInLocalStorage: false,
      storedAt: targetEntry.storedAt,
      maskedPreview,
    };
  }
}

export const cloudBoostCredentialManager = new CloudBoostCredentialManager();
export { CloudBoostCredentialManager };
