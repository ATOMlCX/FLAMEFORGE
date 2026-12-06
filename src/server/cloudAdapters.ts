import {
  FREE_TIER_PROVIDER_SPECS,
  isSafeExternalHttpsEndpoint,
  type CloudAdapterStatuses,
} from '../engine/freeCloudPolicy';

export interface JobCoordinationEvent {
  jobId: string;
  task: 'render' | 'proxy' | 'upload';
  status: string;
  progress: number;
  updatedAt: number;
}

/**
 * Optional Cloudflare Workers (Free) lightweight task coordination adapter.
 *
 * Strictly limited to small JSON metadata (job status, quota sync, auth checks)
 * respecting Cloudflare Workers Free limits (10ms CPU / 100k req/day).
 * NEVER streams video bytes or executes FFmpeg rendering.
 */
export class CloudCoordinationAdapter {
  private readonly workerUrl: string | null;
  private readonly sharedToken: string | null;

  constructor() {
    const candidate = process.env.CLOUDFLARE_WORKER_COORDINATOR_URL;
    this.workerUrl = isSafeExternalHttpsEndpoint(candidate) ? candidate!.trim().replace(/\/+$/, '') : null;
    this.sharedToken = process.env.CLOUDFLARE_WORKER_SHARED_TOKEN?.trim() || null;
  }

  getStatus(): CloudAdapterStatuses['coordinator'] {
    if (this.workerUrl) {
      return {
        provider: 'cloudflare-workers-free',
        configured: true,
        active: true,
        role: FREE_TIER_PROVIDER_SPECS.cloudflareWorkersFree.role,
        limitsSummary: '100k req/day · 10ms CPU · 128 MB RAM (coordination only, no FFmpeg)',
      };
    }
    return {
      provider: 'local-coordinator',
      configured: false,
      active: true,
      role: 'Built-in local job coordinator (zero external cloud account required). Ready for optional Cloudflare Workers Free URL.',
      limitsSummary: 'Optional Cloudflare Workers Free adapter (10ms CPU / 100k req/day)',
    };
  }

  /**
   * Non-blocking best-effort metadata sync to an owner-configured Cloudflare Worker.
   * Never sends media payloads or blocks local editing.
   */
  async syncJobStatus(event: JobCoordinationEvent): Promise<void> {
    if (!this.workerUrl) return;
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (this.sharedToken) {
        headers.Authorization = `Bearer ${this.sharedToken}`;
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 2500);
      try {
        await fetch(`${this.workerUrl}/jobs/${encodeURIComponent(event.jobId)}`, {
          method: 'PUT',
          headers,
          body: JSON.stringify(event),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }
    } catch {
      // Never fail or block local workflow if optional free coordinator is unreachable
    }
  }
}

/**
 * Optional Cloudflare R2 (Free Allowance) media storage adapter status.
 *
 * Honestly reports configuration state and enforces that R2 is storage-only
 * (no video rendering) and disabled unless owner explicitly supplies credentials.
 */
export class CloudStorageAdapter {
  private readonly endpoint: string | null;
  private readonly bucket: string | null;
  private readonly hasCredentials: boolean;

  constructor() {
    const rawEndpoint = process.env.CLOUDFLARE_R2_ENDPOINT;
    this.endpoint = isSafeExternalHttpsEndpoint(rawEndpoint) ? rawEndpoint!.trim() : null;
    this.bucket = process.env.CLOUDFLARE_R2_BUCKET?.trim() || null;
    this.hasCredentials = Boolean(
      this.endpoint &&
        this.bucket &&
        process.env.CLOUDFLARE_R2_ACCESS_KEY_ID?.trim() &&
        process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY?.trim()
    );
  }

  getStatus(): CloudAdapterStatuses['storage'] {
    if (this.hasCredentials) {
      return {
        provider: 'cloudflare-r2-free',
        configured: true,
        active: true,
        role: 'Optional Cloudflare R2 object storage (capped strictly below 10 GB / 1M Class A / 10M Class B free limits; no video rendering).',
        supportsRendering: false,
        requiresCardWarning: true,
      };
    }
    return {
      provider: 'local-workspace-storage',
      configured: false,
      active: true,
      role: 'Temporary local workspace storage (₹0, no credit card). Optional Cloudflare R2 adapter remains disabled unless explicitly configured.',
      supportsRendering: false,
      requiresCardWarning: true,
    };
  }
}

/**
 * Pluggable Cloud FFmpeg Render Adapter.
 *
 * Ready for future free/self-hosted FFmpeg worker integration (`FREE_CLOUD_RENDER_WORKER_URL`),
 * while keeping heavy rendering local by default and strictly capping any optional server FFmpeg usage.
 */
export class CloudRenderAdapter {
  private readonly externalWorkerUrl: string | null;
  private readonly localFfmpegAvailable: boolean;

  constructor(localFfmpegAvailable: boolean) {
    const candidate = process.env.FREE_CLOUD_RENDER_WORKER_URL;
    this.externalWorkerUrl = isSafeExternalHttpsEndpoint(candidate) ? candidate!.trim().replace(/\/+$/, '') : null;
    this.localFfmpegAvailable = localFfmpegAvailable;
  }

  getStatus(): CloudAdapterStatuses['renderWorker'] {
    if (this.externalWorkerUrl) {
      return {
        provider: 'external-free-adapter',
        configured: true,
        available: true,
        role: 'Owner-configured external free/self-hosted FFmpeg worker adapter (strictly quota-capped, zero paid fallback).',
      };
    }
    if (this.localFfmpegAvailable) {
      return {
        provider: 'local-ffmpeg-capped',
        configured: false,
        available: true,
        role: 'Quota-capped workspace FFmpeg worker (₹0 dev/self-hosted). Heavy rendering defaults to Local Browser Hardware; adapter ready for future free render worker.',
      };
    }
    return {
      provider: 'local-browser-only',
      configured: false,
      available: false,
      role: 'Heavy rendering runs 100% locally in your browser (₹0). No external cloud render worker configured.',
    };
  }
}
