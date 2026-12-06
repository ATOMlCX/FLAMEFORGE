import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  getDimensionsForAspectRatio,
  type ExportSettings,
  type ProjectData,
  type RenderJobStatus,
  type TimelineClip,
} from '../types/project';
import {
  validateProbedMediaMetadata,
  validateUploadedFileSignature,
} from './mediaValidation';

const execFileAsync = promisify(execFile);

export const WORKSPACE_ROOT = path.resolve(os.tmpdir(), 'frameforge-studio-workspace');
export const MEDIA_DIR = path.resolve(WORKSPACE_ROOT, 'media');
export const RENDER_DIR = path.resolve(WORKSPACE_ROOT, 'renders');
export const UPLOADS_DIR = path.resolve(WORKSPACE_ROOT, 'uploads');
export const PROXIES_DIR = path.resolve(WORKSPACE_ROOT, 'proxies');
export const SERVER_STATE_FILE = path.resolve(WORKSPACE_ROOT, 'server_state.json');

fs.mkdirSync(MEDIA_DIR, { recursive: true });
fs.mkdirSync(RENDER_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(PROXIES_DIR, { recursive: true });

export interface ServerMediaRecord {
  id: string;
  ownerId: string;
  filePath: string;
  originalName: string;
  mimeType: string;
  size: number;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  hasVideo: boolean;
  proxyPath?: string;
  createdAt: number;
}

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;

export function isValidSafeId(id: string): boolean {
  return SAFE_ID_RE.test(id);
}

export function resolveConfinedPath(baseDir: string, fileName: string): string {
  const resolved = path.resolve(baseDir, fileName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid file path outside workspace boundary.');
  }
  return resolved;
}

const FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  '/usr/share/fonts/truetype/freefont/FreeSansBold.ttf',
];

function findSystemFont(): string | null {
  for (const candidate of FONT_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export async function probeMediaFile(filePath: string): Promise<{
  duration: number;
  width: number;
  height: number;
  fps: number;
  videoCodec?: string;
  audioCodec?: string;
  hasVideo: boolean;
  hasAudio: boolean;
}> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ],
    { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 }
  );
  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
      r_frame_rate?: string;
      duration?: string;
    }>;
  };

  const streams = parsed.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  let fps = 30;
  const rateRaw = videoStream?.avg_frame_rate || videoStream?.r_frame_rate;
  if (rateRaw && rateRaw.includes('/')) {
    const [num, den] = rateRaw.split('/').map(Number);
    if (num > 0 && den > 0) {
      fps = Math.round((num / den) * 100) / 100;
    }
  }

  const dur =
    Number(parsed.format?.duration) ||
    Number(videoStream?.duration) ||
    Number(audioStream?.duration) ||
    0;

  return {
    duration: Number.isFinite(dur) ? Math.max(0, dur) : 0,
    width: videoStream?.width ?? 0,
    height: videoStream?.height ?? 0,
    fps: fps > 0 && fps <= 240 ? fps : 30,
    videoCodec: videoStream?.codec_name,
    audioCodec: audioStream?.codec_name,
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
  };
}

export async function generateSampleVideoOnServer(
  mediaId: string,
  variant: 'cinematic' | 'neon_action' | 'studio_beat' = 'cinematic',
  ownerId = 'system'
): Promise<ServerMediaRecord> {
  if (!isValidSafeId(mediaId)) throw new Error('Invalid sample media ID.');
  const fileName = `${mediaId}.mp4`;
  const outPath = resolveConfinedPath(MEDIA_DIR, fileName);

  const duration = 6;
  const videoSource =
    variant === 'neon_action'
      ? `mandelbrot=size=1280x720:rate=30:maxiter=64`
      : variant === 'studio_beat'
        ? `life=size=1280x720:rate=30:ratio=0.35:mold=10:life_color=#F59E0B:death_color=#1E293B`
        : `testsrc2=size=1280x720:rate=30:duration=${duration}`;

  // Synthesize a clean rhythmic chord + pulse beat so waveform & beat detection have real transients
  const audioExpr =
    variant === 'neon_action'
      ? `aevalsrc='0.25*sin(2*PI*110*t)*exp(-4*mod(t,0.5))+0.14*sin(2*PI*440*t)*exp(-6*mod(t+0.25,0.5))':s=48000:d=${duration}`
      : `aevalsrc='0.28*sin(2*PI*130.81*t)*exp(-3.5*mod(t,0.75))+0.16*sin(2*PI*261.63*t)*exp(-2*mod(t,1.5))+0.08*sin(2*PI*392*t)':s=48000:d=${duration}`;

  const vf =
    variant === 'cinematic'
      ? 'eq=contrast=1.12:saturation=1.2,vignette=PI/5'
      : 'format=yuv420p';

  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-f',
      'lavfi',
      '-t',
      String(duration),
      '-i',
      videoSource,
      '-f',
      'lavfi',
      '-t',
      String(duration),
      '-i',
      audioExpr,
      '-vf',
      `${vf},format=yuv420p`,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '22',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-shortest',
      outPath,
    ],
    { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }
  );

  const stat = fs.statSync(outPath);
  const meta = await probeMediaFile(outPath);
  return {
    id: mediaId,
    ownerId,
    filePath: outPath,
    originalName:
      variant === 'neon_action'
        ? 'Sample_Action_Sequence.mp4'
        : variant === 'studio_beat'
          ? 'Sample_Motion_Pulse.mp4'
          : 'Sample_Cinema_Footage.mp4',
    mimeType: 'video/mp4',
    size: stat.size,
    duration: meta.duration || duration,
    width: meta.width || 1280,
    height: meta.height || 720,
    fps: meta.fps || 30,
    hasAudio: meta.hasAudio,
    hasVideo: meta.hasVideo,
    createdAt: Date.now(),
  };
}

interface ActiveRenderJob {
  ownerId: string;
  createdAt: number;
  status: RenderJobStatus;
  outputPath?: string;
  process?: ChildProcess;
  tempFiles: string[];
}

interface PersistedServerState {
  version: 1;
  savedAt: number;
  media: ServerMediaRecord[];
  jobs: Array<{
    ownerId: string;
    createdAt: number;
    status: RenderJobStatus;
    outputPath?: string;
  }>;
}

const RENDER_TIMEOUT_MS = 5 * 60 * 1000;

export class RenderQueueManager {
  private jobs = new Map<string, ActiveRenderJob>();
  private mediaRegistry = new Map<string, ServerMediaRecord>();
  private stateFilePath: string;

  constructor(stateFilePath = SERVER_STATE_FILE) {
    this.stateFilePath = stateFilePath;
    this.loadState();
  }

  private loadState(): void {
    try {
      if (!fs.existsSync(this.stateFilePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.stateFilePath, 'utf8')) as Partial<PersistedServerState>;
      if (Array.isArray(raw.media)) {
        for (const rec of raw.media) {
          if (
            rec &&
            typeof rec.id === 'string' &&
            typeof rec.filePath === 'string' &&
            fs.existsSync(rec.filePath)
          ) {
            this.mediaRegistry.set(rec.id, {
              ...rec,
              ownerId: typeof rec.ownerId === 'string' && rec.ownerId ? rec.ownerId : 'legacy',
              createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : Date.now(),
              proxyPath: rec.proxyPath && fs.existsSync(rec.proxyPath) ? rec.proxyPath : undefined,
            });
          }
        }
      }
      if (Array.isArray(raw.jobs)) {
        for (const item of raw.jobs) {
          if (!item?.status?.jobId) continue;
          const statusCopy: RenderJobStatus = { ...item.status };
          // Any in-flight render job at crash/restart time cannot resume an orphaned child process
          if (
            statusCopy.status === 'queued' ||
            statusCopy.status === 'rendering' ||
            statusCopy.status === 'verifying'
          ) {
            statusCopy.status = 'failed';
            statusCopy.stage = 'Interrupted by server restart';
            statusCopy.error = 'Server restarted while render was in progress. Please retry export.';
          }
          if (statusCopy.status === 'completed' && (!item.outputPath || !fs.existsSync(item.outputPath))) {
            continue;
          }
          this.jobs.set(statusCopy.jobId, {
            ownerId: typeof item.ownerId === 'string' && item.ownerId ? item.ownerId : 'legacy',
            createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
            status: statusCopy,
            outputPath: item.outputPath,
            tempFiles: [],
          });
        }
      }
    } catch {
      // Ignore corrupt persisted state and start clean
    }
  }

  persistState(): void {
    try {
      const dir = path.dirname(this.stateFilePath);
      fs.mkdirSync(dir, { recursive: true });
      const payload: PersistedServerState = {
        version: 1,
        savedAt: Date.now(),
        media: Array.from(this.mediaRegistry.values()),
        jobs: Array.from(this.jobs.values()).map((j) => ({
          ownerId: j.ownerId,
          createdAt: j.createdAt,
          status: j.status,
          outputPath: j.outputPath,
        })),
      };
      const tmpPath = `${this.stateFilePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmpPath, this.stateFilePath);
    } catch {
      // Best-effort persistence
    }
  }

  registerMedia(record: ServerMediaRecord): void {
    this.mediaRegistry.set(record.id, {
      ...record,
      createdAt: record.createdAt || Date.now(),
    });
    this.persistState();
  }

  getMedia(id: string): ServerMediaRecord | undefined {
    return this.mediaRegistry.get(id);
  }

  updateMediaProxy(id: string, proxyPath: string): void {
    const rec = this.mediaRegistry.get(id);
    if (rec) {
      rec.proxyPath = proxyPath;
      this.persistState();
    }
  }

  hasActiveRenders(ownerId?: string): boolean {
    for (const job of this.jobs.values()) {
      if (ownerId && job.ownerId !== ownerId) continue;
      if (
        job.status.status === 'queued' ||
        job.status.status === 'rendering' ||
        job.status.status === 'verifying'
      ) {
        return true;
      }
    }
    return false;
  }

  clearMediaRegistry(): void {
    this.mediaRegistry.clear();
    this.persistState();
  }

  getOwnerPrivacySummary(ownerId: string): {
    mediaFiles: Array<{ id: string; originalName: string; size: number; createdAt: number; hasProxy: boolean }>;
    totalMediaBytes: number;
    jobCount: number;
    activeJobCount: number;
  } {
    const mediaFiles: Array<{ id: string; originalName: string; size: number; createdAt: number; hasProxy: boolean }> = [];
    let totalMediaBytes = 0;
    for (const rec of this.mediaRegistry.values()) {
      if (rec.ownerId !== ownerId) continue;
      mediaFiles.push({
        id: rec.id,
        originalName: rec.originalName,
        size: rec.size,
        createdAt: rec.createdAt,
        hasProxy: Boolean(rec.proxyPath && fs.existsSync(rec.proxyPath)),
      });
      totalMediaBytes += rec.size;
    }

    let jobCount = 0;
    let activeJobCount = 0;
    for (const job of this.jobs.values()) {
      if (job.ownerId !== ownerId) continue;
      jobCount++;
      if (
        job.status.status === 'queued' ||
        job.status.status === 'rendering' ||
        job.status.status === 'verifying'
      ) {
        activeJobCount++;
      }
    }

    return {
      mediaFiles,
      totalMediaBytes,
      jobCount,
      activeJobCount,
    };
  }

  /**
   * Removes only media, proxies, and completed render outputs owned by the caller.
   */
  cleanupOwnedWorkspace(ownerId: string): { removedItems: number } {
    let removedItems = 0;
    for (const [id, rec] of this.mediaRegistry.entries()) {
      if (rec.ownerId !== ownerId) continue;
      if (rec.filePath && fs.existsSync(rec.filePath)) {
        try {
          fs.unlinkSync(rec.filePath);
          removedItems++;
        } catch {
          // ignore
        }
      }
      if (rec.proxyPath && fs.existsSync(rec.proxyPath)) {
        try {
          fs.unlinkSync(rec.proxyPath);
          removedItems++;
        } catch {
          // ignore
        }
      }
      this.mediaRegistry.delete(id);
    }

    for (const [jobId, job] of this.jobs.entries()) {
      if (job.ownerId !== ownerId) continue;
      if (
        job.status.status === 'queued' ||
        job.status.status === 'rendering' ||
        job.status.status === 'verifying'
      ) {
        continue;
      }
      if (job.outputPath && fs.existsSync(job.outputPath)) {
        try {
          fs.unlinkSync(job.outputPath);
          removedItems++;
        } catch {
          // ignore
        }
      }
      this.jobs.delete(jobId);
    }

    this.persistState();
    return { removedItems };
  }

  /**
   * Expires temporary media, proxies, and old render artifacts beyond ttlMs.
   */
  cleanupExpiredArtifacts(ttlMs: number): { removedItems: number } {
    const cutoff = Date.now() - ttlMs;
    let removedItems = 0;

    for (const [id, rec] of this.mediaRegistry.entries()) {
      if (rec.createdAt >= cutoff) continue;
      if (rec.filePath && fs.existsSync(rec.filePath)) {
        try {
          fs.unlinkSync(rec.filePath);
          removedItems++;
        } catch {
          // ignore
        }
      }
      if (rec.proxyPath && fs.existsSync(rec.proxyPath)) {
        try {
          fs.unlinkSync(rec.proxyPath);
          removedItems++;
        } catch {
          // ignore
        }
      }
      this.mediaRegistry.delete(id);
    }

    for (const [jobId, job] of this.jobs.entries()) {
      if (job.createdAt >= cutoff) continue;
      if (
        job.status.status === 'queued' ||
        job.status.status === 'rendering' ||
        job.status.status === 'verifying'
      ) {
        continue;
      }
      if (job.outputPath && fs.existsSync(job.outputPath)) {
        try {
          fs.unlinkSync(job.outputPath);
          removedItems++;
        } catch {
          // ignore
        }
      }
      this.jobs.delete(jobId);
    }

    if (removedItems > 0) {
      this.persistState();
    }
    return { removedItems };
  }

  getJob(jobId: string): RenderJobStatus | undefined {
    return this.jobs.get(jobId)?.status;
  }

  getJobOwner(jobId: string): string | undefined {
    return this.jobs.get(jobId)?.ownerId;
  }

  getJobOutputPath(jobId: string): string | undefined {
    const job = this.jobs.get(jobId);
    if (!job || job.status.status !== 'completed') return undefined;
    return job.outputPath;
  }

  cancelJob(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    if (!job) return false;
    if (job.process && !job.process.killed) {
      job.process.kill('SIGKILL');
    }
    job.status.status = 'cancelled';
    job.status.stage = 'Cancelled by user';
    this.cleanupTempFiles(job.tempFiles);
    this.persistState();
    return true;
  }

  private cleanupTempFiles(files: string[]) {
    for (const f of files) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {
        // ignore cleanup error
      }
    }
  }

  startRender(
    project: ProjectData,
    settings: ExportSettings,
    mediaIdMap: Record<string, string>,
    ownerId: string,
    onJobFinished?: (status: RenderJobStatus) => void
  ): RenderJobStatus {
    const jobId = `rnd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const ext = settings.format === 'webm' ? 'webm' : settings.format === 'mov' ? 'mov' : 'mp4';
    const safeProjectSlug = (project.name || 'frameforge_export')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 48) || 'frameforge_export';
    const fileName = `${safeProjectSlug}_${settings.resolution}_${settings.fps}fps.${ext}`;
    const outputPath = resolveConfinedPath(RENDER_DIR, `${jobId}.${ext}`);

    const job: ActiveRenderJob = {
      ownerId,
      createdAt: Date.now(),
      status: {
        jobId,
        status: 'queued',
        progress: 2,
        stage: 'Preparing FFmpeg filtergraph',
        fileName,
      },
      outputPath,
      tempFiles: [],
    };
    this.jobs.set(jobId, job);
    this.persistState();

    void this.executeRender(job, project, settings, mediaIdMap, outputPath).finally(() => {
      this.persistState();
      onJobFinished?.(job.status);
    });
    return job.status;
  }

  private async executeRender(
    job: ActiveRenderJob,
    project: ProjectData,
    settings: ExportSettings,
    mediaIdMap: Record<string, string>,
    outputPath: string
  ) {
    try {
      job.status.status = 'rendering';
      job.status.progress = 5;
      job.status.stage = 'Analyzing tracks and source media';

      const baseHeightMap: Record<ExportSettings['resolution'], number> = {
        '480p': 480,
        '720p': 720,
        '1080p': 1080,
        '1440p': 1440,
        '4K': 2160,
      };
      const targetDims = getDimensionsForAspectRatio(
        settings.aspectRatio,
        baseHeightMap[settings.resolution] || 1080,
        settings.customWidth,
        settings.customHeight
      );
      const outW = targetDims.width;
      const outH = targetDims.height;
      const outFps = settings.fps || project.fps || 30;

      // Determine total duration
      let totalDuration = 0;
      for (const c of project.clips) {
        totalDuration = Math.max(totalDuration, c.startTime + c.duration);
      }
      for (const cap of project.captions) {
        totalDuration = Math.max(totalDuration, cap.endTime);
      }
      totalDuration = Math.max(1, Math.min(totalDuration, 600));

      const trackMap = new Map(project.tracks.map((t) => [t.id, t]));
      const visibleVideoClips = project.clips
        .filter((c) => {
          const t = trackMap.get(c.trackId);
          return (c.kind === 'video' || c.kind === 'image') && t && t.visible && c.mediaId;
        })
        .sort((a, b) => {
          const ta = trackMap.get(a.trackId)?.order ?? 0;
          const tb = trackMap.get(b.trackId)?.order ?? 0;
          if (ta !== tb) return tb - ta; // bottom track first
          return a.startTime - b.startTime;
        });

      const activeAudioClips = project.clips.filter((c) => {
        const t = trackMap.get(c.trackId);
        return (
          (c.kind === 'audio' || c.kind === 'video') &&
          t &&
          !t.muted &&
          !c.audio.muted &&
          c.audio.volume > 0.001 &&
          c.mediaId
        );
      });

      const args: string[] = ['-y'];
      const filterParts: string[] = [];

      // Input 0: black base canvas
      args.push(
        '-f',
        'lavfi',
        '-i',
        `color=c=${(project.backgroundColor || '#000000').replace('#', '0x')}:s=${outW}x${outH}:r=${outFps}:d=${totalDuration.toFixed(3)}`
      );
      // Input 1: silent audio base
      args.push('-f', 'lavfi', '-i', `anullsrc=channel_layout=stereo:sample_rate=48000:d=${totalDuration.toFixed(3)}`);

      let nextInputIdx = 2;
      const inputIndexByClip = new Map<string, { idx: number; record: ServerMediaRecord }>();

      const clipsNeedingMedia = new Map<string, TimelineClip>();
      for (const c of [...visibleVideoClips, ...activeAudioClips]) {
        clipsNeedingMedia.set(c.id, c);
      }

      for (const clip of clipsNeedingMedia.values()) {
        if (!clip.mediaId) continue;
        const serverMediaId = mediaIdMap[clip.mediaId] || clip.mediaId;
        const record = this.mediaRegistry.get(serverMediaId);
        if (!record || !fs.existsSync(record.filePath)) continue;

        if (clip.kind === 'image') {
          args.push('-loop', '1', '-t', clip.duration.toFixed(3), '-i', record.filePath);
        } else {
          args.push('-i', record.filePath);
        }
        inputIndexByClip.set(clip.id, { idx: nextInputIdx++, record });
      }

      // Build video compositing chain
      let currentVideoLabel = '[0:v]';
      let vStep = 0;

      for (const clip of visibleVideoClips) {
        const mapped = inputIndexByClip.get(clip.id);
        if (!mapped || !mapped.record.hasVideo) continue;

        const speed = Math.max(0.25, Math.min(4.0, clip.speed.rate || 1));
        const chain: string[] = [];

        if (clip.kind === 'video') {
          const srcEnd = Math.max(clip.sourceIn + 0.05, clip.sourceOut);
          chain.push(`trim=start=${clip.sourceIn.toFixed(3)}:end=${srcEnd.toFixed(3)}`);
          chain.push(`setpts=(PTS-STARTPTS)/${speed.toFixed(4)}`);
          if (clip.speed.reverse && clip.duration <= 20) {
            chain.push('reverse');
          }
        } else {
          chain.push(`trim=duration=${clip.duration.toFixed(3)}`, 'setpts=PTS-STARTPTS');
        }

        // Fit & scale to output resolution
        const scaleW = Math.max(16, Math.round((outW * Math.abs(clip.transform.scaleX || 1)) / 2) * 2);
        const scaleH = Math.max(16, Math.round((outH * Math.abs(clip.transform.scaleY || 1)) / 2) * 2);
        if (clip.transform.fitMode === 'cover') {
          chain.push(`scale=${scaleW}:${scaleH}:force_original_aspect_ratio=increase`, `crop=${Math.min(scaleW, outW)}:${Math.min(scaleH, outH)}`);
        } else if (clip.transform.fitMode === 'fill') {
          chain.push(`scale=${scaleW}:${scaleH}`);
        } else {
          chain.push(`scale=${scaleW}:${scaleH}:force_original_aspect_ratio=decrease`);
        }

        if (clip.transform.flipH) chain.push('hflip');
        if (clip.transform.flipV) chain.push('vflip');

        // Colour grading eq + hue + vignette
        const brightness = Math.max(-0.8, Math.min(0.8, (clip.color.brightness + clip.color.exposure * 0.7) / 160));
        const contrast = Math.max(0.2, Math.min(2.5, 1 + clip.color.contrast / 100));
        const saturation = Math.max(0, Math.min(3, 1 + clip.color.saturation / 100));
        if (Math.abs(brightness) > 0.01 || Math.abs(contrast - 1) > 0.01 || Math.abs(saturation - 1) > 0.01) {
          chain.push(`eq=brightness=${brightness.toFixed(3)}:contrast=${contrast.toFixed(3)}:saturation=${saturation.toFixed(3)}`);
        }
        if (Math.abs(clip.color.hueShift) > 1 || Math.abs(clip.color.temperature) > 4) {
          const hueDeg = clip.color.hueShift + clip.color.temperature * 0.25;
          chain.push(`hue=h=${hueDeg.toFixed(1)}`);
        }
        if (clip.color.vignette > 5) {
          chain.push(`vignette=angle=${((clip.color.vignette / 100) * (Math.PI / 3.2)).toFixed(3)}`);
        }

        // Clip effects translated to native FFmpeg filters
        for (const fx of clip.effects) {
          if (!fx.enabled || fx.intensity <= 0) continue;
          const s = fx.intensity / 100;
          if (fx.type === 'film_grain' || fx.type === 'retro') {
            chain.push(`noise=alls=${Math.max(4, Math.round(s * 28))}:allf=t+u`);
          } else if (fx.type === 'vignette') {
            chain.push(`vignette=angle=${(s * Math.PI / 3).toFixed(3)}`);
          } else if (fx.type === 'lens_blur' || fx.type === 'motion_blur' || fx.type === 'zoom_blur' || fx.type === 'directional_blur') {
            chain.push(`gblur=sigma=${Math.max(0.5, s * 8).toFixed(2)}`);
          } else if (fx.type === 'chromatic_aberration' || fx.type === 'rgb_split') {
            const shift = Math.max(2, Math.round(s * 10));
            chain.push(`rgbashift=rh=${shift}:bh=-${shift}`);
          } else if (fx.type === 'pixelation') {
            const factor = Math.max(2, Math.round(s * 24));
            chain.push(`scale=iw/${factor}:ih/${factor}:flags=neighbor,scale=iw*${factor}:ih*${factor}:flags=neighbor`);
          } else if (fx.type === 'cinematic_grade') {
            const bar = Math.round(outH * 0.1 * s);
            if (bar > 2) {
              chain.push(`drawbox=x=0:y=0:w=iw:h=${bar}:color=black:t=fill,drawbox=x=0:y=ih-${bar}:w=iw:h=${bar}:color=black:t=fill`);
            }
          }
        }

        // Opacity & Fade transitions
        chain.push('format=yuva420p');
        if (clip.transform.opacity < 0.99) {
          chain.push(`colorchannelmixer=aa=${Math.max(0.01, clip.transform.opacity).toFixed(3)}`);
        }
        if (clip.transitionIn && clip.transitionIn.duration > 0.05) {
          chain.push(`fade=t=in:st=0:d=${Math.min(clip.duration / 2, clip.transitionIn.duration).toFixed(3)}:alpha=1`);
        }
        if (clip.transitionOut && clip.transitionOut.duration > 0.05) {
          const outDur = Math.min(clip.duration / 2, clip.transitionOut.duration);
          const outStart = Math.max(0, clip.duration - outDur);
          chain.push(`fade=t=out:st=${outStart.toFixed(3)}:d=${outDur.toFixed(3)}:alpha=1`);
        }

        // Shift PTS to clip timeline startTime
        chain.push(`setpts=PTS+${clip.startTime.toFixed(3)}/TB`);

        const clipLabel = `[vc_${vStep}]`;
        const nextBaseLabel = `[vb_${vStep}]`;
        const scaleRatio = outH / Math.max(1, project.height || 1080);
        const posX = Math.round((clip.transform.x || 0) * scaleRatio);
        const posY = Math.round((clip.transform.y || 0) * scaleRatio);
        const clipEnd = (clip.startTime + clip.duration).toFixed(3);

        filterParts.push(`[${mapped.idx}:v]${chain.join(',')}${clipLabel}`);
        filterParts.push(
          `${currentVideoLabel}${clipLabel}overlay=x=(W-w)/2+(${posX}):y=(H-h)/2+(${posY}):eof_action=pass:enable='between(t,${clip.startTime.toFixed(3)},${clipEnd})'${nextBaseLabel}`
        );
        currentVideoLabel = nextBaseLabel;
        vStep++;
      }

      // Burn in Text clips and Captions safely via textfile= (zero filter injection risk)
      const fontPath = findSystemFont();
      if (fontPath) {
        const textClips = project.clips.filter((c) => {
          const t = trackMap.get(c.trackId);
          return c.kind === 'text' && c.text && t && t.visible;
        });
        const scaleRatio = outH / Math.max(1, project.height || 1080);

        for (let i = 0; i < textClips.length; i++) {
          const clip = textClips[i];
          if (!clip.text) continue;
          const txtFile = resolveConfinedPath(RENDER_DIR, `${job.status.jobId}_txt_${i}.txt`);
          fs.writeFileSync(txtFile, clip.text.content, 'utf8');
          job.tempFiles.push(txtFile);

          const fontSize = Math.max(14, Math.round(clip.text.fontSize * scaleRatio));
          const fontColor = (clip.text.color || '#FFFFFF').replace('#', '0x');
          const posX = Math.round((clip.transform.x || 0) * scaleRatio);
          const posY = Math.round((clip.transform.y || 0) * scaleRatio);
          const startT = clip.startTime.toFixed(3);
          const endT = (clip.startTime + clip.duration).toFixed(3);
          const nextLabel = `[vt_${i}]`;

          const bgOpt =
            clip.text.backgroundOpacity > 0.05
              ? `:box=1:boxcolor=${(clip.text.backgroundColor || '#000000').replace('#', '0x')}@${clip.text.backgroundOpacity.toFixed(2)}:boxborderw=14`
              : '';

          filterParts.push(
            `${currentVideoLabel}drawtext=fontfile='${fontPath}':textfile='${txtFile}':fontsize=${fontSize}:fontcolor=${fontColor}:x=(w-text_w)/2+(${posX}):y=(h-text_h)/2+(${posY}):shadowcolor=black@0.65:shadowx=2:shadowy=2${bgOpt}:enable='between(t,${startT},${endT})'${nextLabel}`
          );
          currentVideoLabel = nextLabel;
        }

        for (let i = 0; i < project.captions.length; i++) {
          const cap = project.captions[i];
          const capFile = resolveConfinedPath(RENDER_DIR, `${job.status.jobId}_cap_${i}.txt`);
          fs.writeFileSync(capFile, cap.text, 'utf8');
          job.tempFiles.push(capFile);

          const fontSize = Math.max(14, Math.round(project.captionStyle.fontSize * scaleRatio));
          const fontColor = (project.captionStyle.color || '#FFFFFF').replace('#', '0x');
          const yPos = Math.round(outH * project.captionStyle.positionY);
          const nextLabel = `[vcap_${i}]`;

          filterParts.push(
            `${currentVideoLabel}drawtext=fontfile='${fontPath}':textfile='${capFile}':fontsize=${fontSize}:fontcolor=${fontColor}:x=(w-text_w)/2:y=${yPos}:box=1:boxcolor=0x0B0D10@${project.captionStyle.backgroundOpacity.toFixed(2)}:boxborderw=12:enable='between(t,${cap.startTime.toFixed(3)},${cap.endTime.toFixed(3)})'${nextLabel}`
          );
          currentVideoLabel = nextLabel;
        }
      }

      // Final video pixel format
      filterParts.push(`${currentVideoLabel}fps=${outFps},format=yuv420p[vout]`);

      // Build audio mixing chain
      const audioLabels: string[] = ['[1:a]'];
      let aStep = 0;
      for (const clip of activeAudioClips) {
        const mapped = inputIndexByClip.get(clip.id);
        if (!mapped || !mapped.record.hasAudio) continue;

        const aChain: string[] = [];
        const srcEnd = Math.max(clip.sourceIn + 0.05, clip.sourceOut);
        aChain.push(`atrim=start=${clip.sourceIn.toFixed(3)}:end=${srcEnd.toFixed(3)}`);
        aChain.push('asetpts=PTS-STARTPTS');

        const speed = Math.max(0.5, Math.min(2.0, clip.speed.rate || 1));
        if (Math.abs(speed - 1) > 0.02) {
          aChain.push(`atempo=${speed.toFixed(3)}`);
        }
        if (Math.abs(clip.audio.volume - 1) > 0.01) {
          aChain.push(`volume=${clip.audio.volume.toFixed(3)}`);
        }
        if (clip.audio.fadeIn > 0.05) {
          aChain.push(`afade=t=in:st=0:d=${Math.min(clip.duration / 2, clip.audio.fadeIn).toFixed(3)}`);
        }
        if (clip.audio.fadeOut > 0.05) {
          const outD = Math.min(clip.duration / 2, clip.audio.fadeOut);
          aChain.push(`afade=t=out:st=${Math.max(0, clip.duration - outD).toFixed(3)}:d=${outD.toFixed(3)}`);
        }
        if (Math.abs(clip.audio.eqLow) > 0.5) {
          aChain.push(`bass=g=${clip.audio.eqLow.toFixed(1)}`);
        }
        if (Math.abs(clip.audio.eqHigh) > 0.5) {
          aChain.push(`treble=g=${clip.audio.eqHigh.toFixed(1)}`);
        }
        const delayMs = Math.max(0, Math.round(clip.startTime * 1000));
        if (delayMs > 0) {
          aChain.push(`adelay=${delayMs}|${delayMs}`);
        }

        const aLabel = `[ac_${aStep}]`;
        filterParts.push(`[${mapped.idx}:a]${aChain.join(',')}${aLabel}`);
        audioLabels.push(aLabel);
        aStep++;
      }

      if (audioLabels.length === 1) {
        filterParts.push('[1:a]acopy[aout]');
      } else {
        filterParts.push(
          `${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=first:dropout_transition=0:normalize=0[aout]`
        );
      }

      args.push('-filter_complex', filterParts.join(';'));
      args.push('-map', '[vout]', '-map', '[aout]');

      // Video encoder selection
      const crfMap = { draft: '28', standard: '22', high: '18', master: '14' };
      const crf = crfMap[settings.quality] || '22';
      if (settings.format === 'webm' || settings.videoCodec === 'vp9') {
        args.push('-c:v', 'libvpx-vp9', '-b:v', `${settings.bitrateMbps}M`, '-crf', crf, '-deadline', 'realtime');
      } else if (settings.videoCodec === 'h265') {
        args.push('-c:v', 'libx265', '-preset', 'veryfast', '-crf', crf);
      } else {
        args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', crf, '-maxrate', `${settings.bitrateMbps}M`, '-bufsize', `${settings.bitrateMbps * 2}M`, '-movflags', '+faststart');
      }

      // Audio encoder selection
      if (settings.format === 'webm' || settings.audioCodec === 'opus') {
        args.push('-c:a', 'libopus', '-b:a', `${settings.audioBitrateKbps}k`);
      } else if (settings.audioCodec === 'mp3') {
        args.push('-c:a', 'libmp3lame', '-b:a', `${settings.audioBitrateKbps}k`);
      } else {
        args.push('-c:a', 'aac', '-b:a', `${settings.audioBitrateKbps}k`);
      }

      args.push('-t', totalDuration.toFixed(3), outputPath);

      job.status.stage = `Encoding ${settings.resolution} ${settings.format.toUpperCase()} (${outW}x${outH} @ ${outFps}fps)`;
      job.status.progress = 12;

      await new Promise<void>((resolve, reject) => {
        const child = spawn('ffmpeg', args, { shell: false });
        job.process = child;
        let stderrTail = '';
        let timedOut = false;

        const timer = setTimeout(() => {
          timedOut = true;
          if (!child.killed) {
            child.kill('SIGKILL');
          }
        }, RENDER_TIMEOUT_MS);

        child.stderr.on('data', (chunk: Buffer) => {
          const str = chunk.toString();
          stderrTail = (stderrTail + str).slice(-2400);
          const timeMatch = /time=(\d{2}):(\d{2}):(\d{2}\.\d+)/.exec(str);
          if (timeMatch) {
            const curSec =
              Number(timeMatch[1]) * 3600 + Number(timeMatch[2]) * 60 + Number(timeMatch[3]);
            const pct = Math.min(92, Math.max(12, Math.round(12 + (curSec / totalDuration) * 80)));
            job.status.progress = pct;
            job.status.stage = `Encoding frame ${Math.round(curSec * outFps)} / ${Math.round(totalDuration * outFps)}`;
          }
        });

        child.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          if (job.status.status === 'cancelled') {
            resolve();
            return;
          }
          if (timedOut) {
            reject(new Error('FFmpeg render exceeded the 5-minute safety timeout. Try a shorter duration or local render.'));
            return;
          }
          if (code === 0) {
            resolve();
          } else {
            reject(new Error(`FFmpeg exited with code ${code}: ${stderrTail.slice(-400)}`));
          }
        });
      });

      if ((job.status.status as string) === 'cancelled') return;

      // Mandatory export verification via ffprobe
      job.status.status = 'verifying';
      job.status.progress = 95;
      job.status.stage = 'Verifying exported file integrity with ffprobe';

      if (!fs.existsSync(outputPath)) {
        throw new Error('Rendered output file was not created.');
      }
      const stat = fs.statSync(outputPath);
      if (stat.size < 1024) {
        throw new Error('Rendered output file is unexpectedly empty.');
      }
      const verified = await probeMediaFile(outputPath);
      if (!verified.hasVideo) {
        throw new Error('Export verification failed: no video stream detected.');
      }

      job.status.status = 'completed';
      job.status.progress = 100;
      job.status.stage = 'Export verified and ready';
      job.status.fileSizeBytes = stat.size;
      job.status.downloadUrl = `/api/render/${job.status.jobId}/download`;
      job.status.verifiedMeta = {
        duration: Number(verified.duration.toFixed(2)),
        width: verified.width,
        height: verified.height,
        videoCodec: verified.videoCodec || 'h264',
        audioCodec: verified.audioCodec,
        fps: verified.fps,
      };
    } catch (err) {
      if (job.status.status !== 'cancelled') {
        job.status.status = 'failed';
        job.status.error = err instanceof Error ? err.message : 'Unknown rendering error';
        job.status.stage = 'Render failed';
      }
    } finally {
      this.cleanupTempFiles(job.tempFiles);
    }
  }
}

let activeProxyJobs = 0;
const MAX_CONCURRENT_PROXIES = 2;

export async function generatePreviewProxyOnServer(record: ServerMediaRecord): Promise<{
  proxyPath: string;
  width: number;
  height: number;
  size: number;
}> {
  if (!isValidSafeId(record.id)) {
    throw new Error('Invalid media ID for proxy generation.');
  }
  if (!record.hasVideo) {
    throw new Error('Preview proxies are only generated for video files.');
  }
  const proxyPath = resolveConfinedPath(PROXIES_DIR, `${record.id}_proxy480.mp4`);
  if (!fs.existsSync(proxyPath)) {
    if (activeProxyJobs >= MAX_CONCURRENT_PROXIES) {
      throw new Error('Proxy worker is busy with another video. Please retry in a few seconds or continue with local preview.');
    }
    activeProxyJobs++;
    try {
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-i',
          record.filePath,
          '-vf',
          "scale=-2:'min(480,ih)'",
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '28',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
          '-c:a',
          'aac',
          '-b:a',
          '96k',
          '-ac',
          '2',
          proxyPath,
        ],
        { timeout: 90_000, maxBuffer: 4 * 1024 * 1024 }
      );
    } finally {
      activeProxyJobs = Math.max(0, activeProxyJobs - 1);
    }
  }
  const stat = fs.statSync(proxyPath);
  const meta = await probeMediaFile(proxyPath);
  record.proxyPath = proxyPath;
  return {
    proxyPath,
    width: meta.width || 854,
    height: meta.height || 480,
    size: stat.size,
  };
}

export interface ResumableUploadSession {
  uploadId: string;
  ownerId: string;
  fileName: string;
  safeExt: string;
  mimeType: string;
  fileSize: number;
  totalChunks: number;
  receivedChunks: Set<number>;
  sessionDir: string;
  createdAt: number;
  updatedAt: number;
}

const MAX_UPLOAD_BYTES = 250 * 1024 * 1024;
const MAX_UPLOAD_CHUNKS = 260;
const MAX_TOTAL_UPLOAD_SESSIONS = 24;
const MAX_UPLOAD_SESSIONS_PER_OWNER = 4;
const DEFAULT_UPLOAD_SESSION_TTL_MS = 30 * 60 * 1000;

export class ResumableUploadManager {
  private sessions = new Map<string, ResumableUploadSession>();
  private allowedExtensions: Set<string>;
  private uploadsDir: string;
  private mediaDir: string;

  constructor(
    allowedExtensions: Set<string>,
    dirs?: { uploadsDir?: string; mediaDir?: string }
  ) {
    this.allowedExtensions = allowedExtensions;
    this.uploadsDir = dirs?.uploadsDir ?? UPLOADS_DIR;
    this.mediaDir = dirs?.mediaDir ?? MEDIA_DIR;
    fs.mkdirSync(this.uploadsDir, { recursive: true });
    fs.mkdirSync(this.mediaDir, { recursive: true });
  }

  cleanupExpiredSessions(ttlMs = DEFAULT_UPLOAD_SESSION_TTL_MS, now = Date.now()): number {
    const cutoff = now - ttlMs;
    let cleaned = 0;
    for (const [uploadId, session] of this.sessions.entries()) {
      if (session.updatedAt < cutoff) {
        try {
          fs.rmSync(session.sessionDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
        this.sessions.delete(uploadId);
        cleaned++;
      }
    }
    return cleaned;
  }

  initSession(params: {
    ownerId: string;
    fileName: string;
    fileSize: number;
    mimeType: string;
    totalChunks: number;
  }): ResumableUploadSession {
    this.cleanupExpiredSessions();

    if (this.sessions.size >= MAX_TOTAL_UPLOAD_SESSIONS) {
      throw new Error('Server has reached maximum concurrent upload sessions. Please retry shortly.');
    }
    let ownerCount = 0;
    for (const s of this.sessions.values()) {
      if (s.ownerId === params.ownerId) ownerCount++;
    }
    if (ownerCount >= MAX_UPLOAD_SESSIONS_PER_OWNER) {
      throw new Error('Too many concurrent upload sessions for your account. Complete or wait for active uploads.');
    }

    const ext = path.extname(params.fileName || '').toLowerCase();
    if (!this.allowedExtensions.has(ext)) {
      throw new Error(`Unsupported format "${ext || params.mimeType}". Supported: MP4, MOV, WEBM, MP3, WAV, AAC, PNG, JPG, WEBP.`);
    }
    if (!Number.isFinite(params.fileSize) || params.fileSize <= 0 || params.fileSize > MAX_UPLOAD_BYTES) {
      throw new Error('File size exceeds maximum 250 MB limit or is empty.');
    }
    const totalChunks = Math.floor(params.totalChunks);
    if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > MAX_UPLOAD_CHUNKS) {
      throw new Error('Invalid chunk count for resumable upload.');
    }

    const uploadId = `upl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const sessionDir = resolveConfinedPath(this.uploadsDir, uploadId);
    fs.mkdirSync(sessionDir, { recursive: true });

    const now = Date.now();
    const session: ResumableUploadSession = {
      uploadId,
      ownerId: params.ownerId,
      fileName: path.basename(params.fileName || `media${ext}`),
      safeExt: ext,
      mimeType: params.mimeType || 'application/octet-stream',
      fileSize: params.fileSize,
      totalChunks,
      receivedChunks: new Set<number>(),
      sessionDir,
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(uploadId, session);
    return session;
  }

  getSession(uploadId: string): ResumableUploadSession | undefined {
    if (!isValidSafeId(uploadId)) return undefined;
    return this.sessions.get(uploadId);
  }

  storeChunk(uploadId: string, chunkIndex: number, data: Buffer): { receivedCount: number; totalChunks: number } {
    const session = this.getSession(uploadId);
    if (!session) throw new Error('Resumable upload session not found.');
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= session.totalChunks) {
      throw new Error('Chunk index out of bounds.');
    }
    if (!Buffer.isBuffer(data) || data.length === 0 || data.length > 2 * 1024 * 1024) {
      throw new Error('Chunk payload is empty or exceeds 2 MB chunk cap.');
    }
    const chunkPath = resolveConfinedPath(session.sessionDir, `part_${chunkIndex}`);
    fs.writeFileSync(chunkPath, data);
    session.receivedChunks.add(chunkIndex);
    session.updatedAt = Date.now();
    return {
      receivedCount: session.receivedChunks.size,
      totalChunks: session.totalChunks,
    };
  }

  async completeSession(uploadId: string): Promise<ServerMediaRecord> {
    const session = this.getSession(uploadId);
    if (!session) throw new Error('Resumable upload session not found.');
    for (let i = 0; i < session.totalChunks; i++) {
      if (!session.receivedChunks.has(i)) {
        throw new Error(`Upload incomplete: missing chunk ${i}.`);
      }
    }

    const mediaId = `med_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const targetPath = resolveConfinedPath(this.mediaDir, `${mediaId}${session.safeExt}`);

    // Assemble chunks sequentially into final confined media file
    const outFd = fs.openSync(targetPath, 'w');
    try {
      let writtenTotal = 0;
      for (let i = 0; i < session.totalChunks; i++) {
        const chunkPath = resolveConfinedPath(session.sessionDir, `part_${i}`);
        const buf = fs.readFileSync(chunkPath);
        writtenTotal += buf.length;
        if (writtenTotal > MAX_UPLOAD_BYTES) {
          throw new Error('Assembled upload exceeds maximum 250 MB size limit.');
        }
        fs.writeSync(outFd, buf);
      }
    } catch (err) {
      fs.closeSync(outFd);
      try {
        if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
      } catch {
        // ignore
      }
      throw err;
    }
    fs.closeSync(outFd);

    // Cleanup chunk workspace immediately
    try {
      fs.rmSync(session.sessionDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
    this.sessions.delete(uploadId);

    // Verify file magic bytes & probed media metadata before registering
    const sigCheck = validateUploadedFileSignature(targetPath, session.safeExt);
    if (!sigCheck.ok) {
      try {
        if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
      } catch {
        // ignore
      }
      throw new Error(sigCheck.error);
    }

    try {
      const stat = fs.statSync(targetPath);
      const meta = await probeMediaFile(targetPath);
      const metaCheck = validateProbedMediaMetadata(meta, sigCheck.category);
      if (!metaCheck.ok) {
        throw new Error(metaCheck.error);
      }
      return {
        id: mediaId,
        ownerId: session.ownerId,
        filePath: targetPath,
        originalName: session.fileName,
        mimeType: sigCheck.canonicalMime,
        size: stat.size,
        duration: meta.duration,
        width: meta.width,
        height: meta.height,
        fps: meta.fps,
        hasAudio: meta.hasAudio,
        hasVideo: meta.hasVideo,
        createdAt: Date.now(),
      };
    } catch (err) {
      try {
        if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
      } catch {
        // ignore
      }
      throw err;
    }
  }
}

