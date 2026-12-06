import {
  normalizePreviewQuality,
  type MediaAsset,
  type ProjectData,
} from '../types/project';

export interface BackupMediaManifestItem {
  id: string;
  name: string;
  type: MediaAsset['type'];
  mimeType: string;
  size: number;
  duration: number;
  width: number;
  height: number;
  fps: number;
  sourceFingerprint?: string;
}

export interface FrameForgeBackupFile {
  format: 'frameforge-backup';
  schemaVersion: 1;
  exportedAt: number;
  project: ProjectData;
  mediaManifest: BackupMediaManifestItem[];
}

export interface MissingMediaItem {
  mediaId: string;
  expectedName: string;
  expectedKind: 'video' | 'audio' | 'image';
  clipIds: string[];
  clipCount: number;
}

export function createProjectBackupPayload(
  project: ProjectData,
  mediaAssets: MediaAsset[]
): FrameForgeBackupFile {
  const referencedIds = new Set(
    project.clips.map((c) => c.mediaId).filter((id): id is string => Boolean(id))
  );

  const manifest: BackupMediaManifestItem[] = mediaAssets
    .filter((a) => referencedIds.has(a.id) || mediaAssets.length <= 50)
    .map((a) => ({
      id: a.id,
      name: a.name,
      type: a.type,
      mimeType: a.mimeType,
      size: a.size,
      duration: a.duration,
      width: a.width,
      height: a.height,
      fps: a.fps,
      sourceFingerprint: a.sourceFingerprint,
    }));

  return {
    format: 'frameforge-backup',
    schemaVersion: 1,
    exportedAt: Date.now(),
    project: {
      ...project,
      previewQuality: normalizePreviewQuality(project.previewQuality),
    },
    mediaManifest: manifest,
  };
}

export function parseAndValidateProjectBackup(
  rawText: string
):
  | { ok: true; project: ProjectData; mediaManifest: BackupMediaManifestItem[] }
  | { ok: false; error: string } {
  if (!rawText || typeof rawText !== 'string') {
    return { ok: false, error: 'Backup file is empty.' };
  }
  if (rawText.length > 10 * 1024 * 1024) {
    return { ok: false, error: 'Backup file exceeds 10 MB safety limit.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'Backup file is not valid JSON.' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'Backup root must be a JSON object.' };
  }

  const obj = parsed as Partial<FrameForgeBackupFile> & {
    id?: string;
    tracks?: unknown;
    clips?: unknown;
  };

  // Support both wrapped FrameForgeBackupFile and raw ProjectData exports
  let candidateProject: Partial<ProjectData> | undefined;
  let manifest: BackupMediaManifestItem[] = [];

  if (obj.format === 'frameforge-backup') {
    if (obj.schemaVersion !== 1) {
      return { ok: false, error: `Unsupported backup schema version: ${String(obj.schemaVersion)}.` };
    }
    candidateProject = obj.project;
    if (Array.isArray(obj.mediaManifest)) {
      manifest = obj.mediaManifest.filter(
        (m): m is BackupMediaManifestItem =>
          Boolean(m && typeof m.id === 'string' && typeof m.name === 'string')
      );
    }
  } else if (typeof obj.id === 'string' && Array.isArray(obj.tracks) && Array.isArray(obj.clips)) {
    candidateProject = obj as Partial<ProjectData>;
  } else {
    return { ok: false, error: 'File is not a recognized FrameForge Studio project backup.' };
  }

  if (
    !candidateProject ||
    typeof candidateProject.id !== 'string' ||
    !candidateProject.id.trim() ||
    typeof candidateProject.name !== 'string' ||
    !Array.isArray(candidateProject.tracks) ||
    !Array.isArray(candidateProject.clips)
  ) {
    return { ok: false, error: 'Backup is missing required project metadata, tracks, or clips.' };
  }

  if (candidateProject.tracks.length === 0 || candidateProject.tracks.length > 64) {
    return { ok: false, error: 'Backup track count is out of valid bounds (1–64).' };
  }
  if (candidateProject.clips.length > 500) {
    return { ok: false, error: 'Backup exceeds maximum 500 clips limit.' };
  }

  const normalizedProject: ProjectData = {
    ...(candidateProject as ProjectData),
    id: candidateProject.id.trim(),
    name: candidateProject.name.trim() || 'Restored Project',
    fps:
      typeof candidateProject.fps === 'number' &&
      candidateProject.fps >= 15 &&
      candidateProject.fps <= 120
        ? candidateProject.fps
        : 30,
    width:
      typeof candidateProject.width === 'number' && candidateProject.width >= 160
        ? candidateProject.width
        : 1920,
    height:
      typeof candidateProject.height === 'number' && candidateProject.height >= 160
        ? candidateProject.height
        : 1080,
    previewQuality: normalizePreviewQuality(candidateProject.previewQuality),
    captions: Array.isArray(candidateProject.captions) ? candidateProject.captions : [],
    beatMarkers: Array.isArray(candidateProject.beatMarkers) ? candidateProject.beatMarkers : [],
    updatedAt: Date.now(),
  };

  return {
    ok: true,
    project: normalizedProject,
    mediaManifest: manifest,
  };
}

/**
 * Inspects every timeline clip referencing a mediaId and reports any media assets
 * that are missing their local media blob/file so the user can relink them cleanly.
 */
export function findMissingMediaAssets(
  project: ProjectData,
  mediaAssets: MediaAsset[],
  mediaBlobs: Record<string, Blob>
): MissingMediaItem[] {
  const assetById = new Map(mediaAssets.map((a) => [a.id, a]));
  const missingMap = new Map<string, MissingMediaItem>();

  for (const clip of project.clips) {
    if (!clip.mediaId) continue;
    if (clip.kind !== 'video' && clip.kind !== 'audio' && clip.kind !== 'image') continue;

    const asset = assetById.get(clip.mediaId);
    const hasBlob = Boolean(mediaBlobs[clip.mediaId]);
    const hasUsableSource = Boolean(hasBlob || asset?.objectUrl);
    if (asset && hasUsableSource) continue;

    const existing = missingMap.get(clip.mediaId);
    if (existing) {
      existing.clipIds.push(clip.id);
      existing.clipCount++;
    } else {
      missingMap.set(clip.mediaId, {
        mediaId: clip.mediaId,
        expectedName: asset?.name || clip.name || clip.mediaId,
        expectedKind: clip.kind,
        clipIds: [clip.id],
        clipCount: 1,
      });
    }
  }

  return Array.from(missingMap.values());
}
