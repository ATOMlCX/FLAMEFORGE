import Dexie, { type Table } from 'dexie';
import type { MediaAsset, ProjectData } from '../types/project';
import type { ResolvedPreviewResolution } from '../types/hybrid';

export interface LocalMediaRecord {
  id: string;
  projectId: string;
  asset: MediaAsset;
  blob: Blob;
  updatedAt: number;
}

/**
 * Separate IndexedDB table for cached lower-resolution editing proxies.
 * Kept strictly isolated from original mediaBlobs and portable ProjectData
 * so original media is never altered and projects remain cross-device portable.
 */
export interface LocalProxyRecord {
  mediaId: string;
  projectId: string;
  sourceFingerprint: string;
  resolution: ResolvedPreviewResolution;
  source: 'local-transcode' | 'free-cloud-ffmpeg';
  mimeType: string;
  blob: Blob;
  sizeBytes: number;
  updatedAt: number;
}

export interface LocalProjectRecord {
  id: string;
  project: ProjectData;
  updatedAt: number;
}

export interface LocalSettingRecord {
  key: string;
  value: string;
}

export interface LocalRecoverySnapshotRecord {
  projectId: string;
  project: ProjectData;
  savedAt: number;
}

class FrameForgeDatabase extends Dexie {
  projects!: Table<LocalProjectRecord, string>;
  mediaBlobs!: Table<LocalMediaRecord, string>;
  proxyBlobs!: Table<LocalProxyRecord, string>;
  settings!: Table<LocalSettingRecord, string>;
  recoverySnapshots!: Table<LocalRecoverySnapshotRecord, string>;

  constructor() {
    super('FrameForgeStudioDB');
    this.version(1).stores({
      projects: 'id, updatedAt',
      mediaBlobs: 'id, projectId, updatedAt',
      settings: 'key',
    });
    this.version(2).stores({
      projects: 'id, updatedAt',
      mediaBlobs: 'id, projectId, updatedAt',
      proxyBlobs: 'mediaId, projectId, sourceFingerprint, updatedAt',
      settings: 'key',
    });
    this.version(3).stores({
      projects: 'id, updatedAt',
      mediaBlobs: 'id, projectId, updatedAt',
      proxyBlobs: 'mediaId, projectId, sourceFingerprint, updatedAt',
      settings: 'key',
      recoverySnapshots: 'projectId, savedAt',
    });
  }
}

export const localDb = new FrameForgeDatabase();

export async function saveLocalProject(project: ProjectData): Promise<void> {
  await localDb.projects.put({
    id: project.id,
    project: { ...project, updatedAt: Date.now() },
    updatedAt: Date.now(),
  });
  await localDb.settings.put({ key: 'lastProjectId', value: project.id });
}

export async function loadAllLocalProjects(): Promise<ProjectData[]> {
  const rows = await localDb.projects.orderBy('updatedAt').reverse().toArray();
  return rows.map((r) => r.project);
}

export async function loadLastLocalProject(): Promise<ProjectData | null> {
  const lastSetting = await localDb.settings.get('lastProjectId');
  if (lastSetting?.value) {
    const found = await localDb.projects.get(lastSetting.value);
    if (found) return found.project;
  }
  const latest = await localDb.projects.orderBy('updatedAt').reverse().first();
  return latest?.project ?? null;
}

export async function deleteLocalProject(projectId: string): Promise<void> {
  await localDb.projects.delete(projectId);
  await localDb.mediaBlobs.where('projectId').equals(projectId).delete();
  await localDb.proxyBlobs.where('projectId').equals(projectId).delete();
  await localDb.recoverySnapshots.delete(projectId);
}

function stripTransientMediaUrls(asset: MediaAsset): MediaAsset {
  // Never persist transient runtime Blob URLs inside stored metadata
  return {
    ...asset,
    objectUrl: undefined,
    proxyObjectUrl: undefined,
    proxyUrl: asset.proxyUrl?.startsWith('blob:') ? undefined : asset.proxyUrl,
    thumbnailUrl: asset.thumbnailUrl?.startsWith('blob:') ? undefined : asset.thumbnailUrl,
  };
}

export async function saveLocalMediaBlob(projectId: string, asset: MediaAsset, blob: Blob): Promise<void> {
  const cleanAsset = stripTransientMediaUrls(asset);
  await localDb.mediaBlobs.put({
    id: asset.id,
    projectId,
    asset: cleanAsset,
    blob,
    updatedAt: Date.now(),
  });
}

export class RelinkProjectSwitchedError extends Error {
  constructor(message = 'Project changed before media relink committed.') {
    super(message);
    this.name = 'RelinkProjectSwitchedError';
  }
}

/**
 * Atomically replaces a media blob (and clears any stale cached proxy) inside a
 * single Dexie readwrite transaction over `mediaBlobs` and `proxyBlobs`.
 *
 * The optional read-only `shouldCommit` guard is evaluated inside the open
 * transaction both BEFORE issuing writes and AFTER writes before commit. If it
 * returns false, the Dexie transaction is explicitly aborted via `tx.abort()`
 * so neither `mediaBlobs` nor `proxyBlobs` persists partial changes. Genuine
 * IndexedDB errors are re-thrown untouched.
 */
export async function replaceLocalMediaBlobTransactional(
  projectId: string,
  asset: MediaAsset,
  blob: Blob,
  shouldCommit?: () => boolean
): Promise<void> {
  const cleanAsset = stripTransientMediaUrls(asset);
  let abortedByGuard = false;
  try {
    await localDb.transaction('rw', [localDb.mediaBlobs, localDb.proxyBlobs], async (tx) => {
      if (shouldCommit && !shouldCommit()) {
        abortedByGuard = true;
        tx.abort();
        return;
      }
      await localDb.mediaBlobs.put({
        id: asset.id,
        projectId,
        asset: cleanAsset,
        blob,
        updatedAt: Date.now(),
      });
      await localDb.proxyBlobs.delete(asset.id);
      if (shouldCommit && !shouldCommit()) {
        abortedByGuard = true;
        tx.abort();
      }
    });
  } catch (err) {
    if (abortedByGuard) {
      throw new RelinkProjectSwitchedError();
    }
    throw err;
  }
}

export async function loadProjectMediaBlobs(projectId: string): Promise<Array<{ asset: MediaAsset; blob: Blob }>> {
  const rows = await localDb.mediaBlobs.where('projectId').equals(projectId).toArray();
  return rows.map((r) => ({ asset: r.asset, blob: r.blob }));
}

export async function deleteLocalMediaBlob(mediaId: string): Promise<void> {
  await localDb.mediaBlobs.delete(mediaId);
  await localDb.proxyBlobs.delete(mediaId);
}

export async function saveLocalProxyBlob(record: Omit<LocalProxyRecord, 'updatedAt'>): Promise<void> {
  await localDb.proxyBlobs.put({
    ...record,
    updatedAt: Date.now(),
  });
}

export async function loadLocalProxyBlob(mediaId: string): Promise<LocalProxyRecord | null> {
  const row = await localDb.proxyBlobs.get(mediaId);
  return row ?? null;
}

export async function loadProjectProxyBlobs(projectId: string): Promise<LocalProxyRecord[]> {
  return localDb.proxyBlobs.where('projectId').equals(projectId).toArray();
}

export async function deleteLocalProxyBlob(mediaId: string): Promise<void> {
  await localDb.proxyBlobs.delete(mediaId);
}

export async function clearProjectProxyBlobs(projectId: string): Promise<void> {
  await localDb.proxyBlobs.where('projectId').equals(projectId).delete();
}

export async function saveLocalSetting(key: string, value: string): Promise<void> {
  await localDb.settings.put({ key, value });
}

export async function loadLocalSetting(key: string): Promise<string | null> {
  const row = await localDb.settings.get(key);
  return row?.value ?? null;
}

export async function saveRecoverySnapshot(project: ProjectData): Promise<void> {
  await localDb.recoverySnapshots.put({
    projectId: project.id,
    project,
    savedAt: Date.now(),
  });
}

export async function loadRecoverySnapshot(
  projectId: string
): Promise<LocalRecoverySnapshotRecord | null> {
  const row = await localDb.recoverySnapshots.get(projectId);
  return row ?? null;
}

export async function clearRecoverySnapshot(projectId: string): Promise<void> {
  await localDb.recoverySnapshots.delete(projectId);
}
