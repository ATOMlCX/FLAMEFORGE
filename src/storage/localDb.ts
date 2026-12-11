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
  /**
   * Unique identifier for the write operation that persisted this record.
   * Optional for backward compatibility with pre-existing cached proxy records.
   */
  writeToken?: string;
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

export async function loadProjectMediaBlobs(
  projectId: string
): Promise<Array<{ projectId: string; asset: MediaAsset; blob: Blob }>> {
  const normalizedProjectId = typeof projectId === 'string' ? projectId.trim() : '';
  if (!normalizedProjectId) {
    return [];
  }
  const rows = await localDb.mediaBlobs.where('projectId').equals(normalizedProjectId).toArray();
  return rows.map((r) => ({ projectId: r.projectId, asset: r.asset, blob: r.blob }));
}

export async function deleteLocalMediaBlob(mediaId: string): Promise<void> {
  await localDb.mediaBlobs.delete(mediaId);
  await localDb.proxyBlobs.delete(mediaId);
}

let proxyWriteTokenSeq = 0;

/**
 * Generates a unique ownership token for a single proxy write operation so
 * cancellation cleanup can only delete the exact row written by that job.
 */
export function createProxyWriteToken(): string {
  proxyWriteTokenSeq += 1;
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `pw_${crypto.randomUUID()}`;
  }
  return `pw_${Date.now()}_${proxyWriteTokenSeq}_${Math.random().toString(36).slice(2, 12)}`;
}

export async function saveLocalProxyBlob(record: Omit<LocalProxyRecord, 'updatedAt'>): Promise<void> {
  await localDb.proxyBlobs.put({
    ...record,
    writeToken: record.writeToken || createProxyWriteToken(),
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

/**
 * Atomically deletes a cached proxy record only if the currently stored row
 * still matches `projectId`, `sourceFingerprint`, and `expectedWriteToken`:
 * - A non-empty `expectedWriteToken` matches only a row with that exact token.
 * - An explicit `undefined` `expectedWriteToken` matches ONLY a legacy row
 *   whose `writeToken` is also `undefined` (never a wildcard for tokenized rows).
 * - An empty string matches nothing.
 *
 * For unconditional deletion, callers must use `deleteLocalProxyBlob()`.
 */
export async function deleteLocalProxyBlobIfMatches(
  mediaId: string,
  projectId: string,
  sourceFingerprint: string,
  expectedWriteToken: string | undefined
): Promise<boolean> {
  const normalizedProjectId = typeof projectId === 'string' ? projectId.trim() : '';
  if (!normalizedProjectId) {
    return false;
  }

  let deleted = false;
  await localDb.transaction('rw', localDb.proxyBlobs, async () => {
    const existing = await localDb.proxyBlobs.get(mediaId);
    if (!existing) return;

    const tokenMatches =
      expectedWriteToken === undefined
        ? existing.writeToken === undefined
        : Boolean(expectedWriteToken) && existing.writeToken === expectedWriteToken;

    if (
      existing.projectId === normalizedProjectId &&
      existing.sourceFingerprint === sourceFingerprint &&
      tokenMatches
    ) {
      await localDb.proxyBlobs.delete(mediaId);
      deleted = true;
    }
  });
  return deleted;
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
