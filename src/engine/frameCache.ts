/**
 * Bounded LRU preview frame cache for responsive timeline scrubbing without
 * redundant compositing. Releases ImageBitmap GPU/RAM resources cleanly on
 * eviction or disposal.
 */

export interface DisposableFrame {
  close?: () => void;
}

export class PreviewFrameCache<T extends DisposableFrame = ImageBitmap> {
  private maxEntries: number;
  private readonly store = new Map<string, T>();
  private hits = 0;
  private misses = 0;

  constructor(maxEntries = 24) {
    this.maxEntries = Math.max(4, maxEntries);
  }

  get size(): number {
    return this.store.size;
  }

  setMaxEntries(limit: number): number {
    this.maxEntries = Math.max(2, Math.floor(limit));
    return this.trimToLimit(this.maxEntries);
  }

  trimToLimit(limit: number): number {
    const safeLimit = Math.max(0, Math.floor(limit));
    let evicted = 0;
    while (this.store.size > safeLimit) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.store.get(oldestKey);
      this.store.delete(oldestKey);
      if (oldest) {
        this.safeClose(oldest);
      }
      evicted += 1;
    }
    return evicted;
  }

  getStats(): { size: number; maxEntries: number; hits: number; misses: number } {
    return {
      size: this.store.size,
      maxEntries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
    };
  }

  get(key: string): T | undefined {
    const existing = this.store.get(key);
    if (!existing) {
      this.misses++;
      return undefined;
    }
    this.hits++;
    // Refresh recency (Map preserves insertion order)
    this.store.delete(key);
    this.store.set(key, existing);
    return existing;
  }

  set(key: string, frame: T): void {
    const existing = this.store.get(key);
    if (existing) {
      if (existing !== frame) {
        this.safeClose(existing);
      }
      this.store.delete(key);
    }
    this.store.set(key, frame);
    this.trimToLimit(this.maxEntries);
  }

  clear(): void {
    for (const frame of this.store.values()) {
      this.safeClose(frame);
    }
    this.store.clear();
  }

  dispose(): void {
    this.clear();
  }

  private safeClose(frame: T): void {
    try {
      frame.close?.();
    } catch {
      // Ignore already-closed bitmaps
    }
  }
}

export function buildPreviewFrameCacheKey(
  projectUpdatedAt: number,
  frameIndex: number,
  width: number,
  height: number,
  activeClipSignature: string
): string {
  return `${projectUpdatedAt}:${frameIndex}:${width}x${height}:${activeClipSignature}`;
}
