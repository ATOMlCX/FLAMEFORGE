import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BlobUrlOwnershipTracker,
  runGenerateSampleMediaWorkflow,
  runImportMediaFilesWorkflow,
  runImportRecordedAudioWorkflow,
  runRelinkMediaAssetWorkflow,
  safeRevokeAssetBlobUrls,
  type ImportMediaFilesWorkflowDeps,
  type MediaKind,
} from './mediaImportWorkflow';
import type { MediaAsset } from '../types/project';
import type { BrowserCodecSupportReport } from './mediaCodecSupport';
import { CloudQuotaExceededError } from './processingOrchestrator';

function makeCodecSupport(): BrowserCodecSupportReport {
  return {
    h264: true,
    vp9: true,
    av1: false,
    hevc: false,
    aac: true,
    opus: true,
    mp3: true,
    mediaRecorderSupported: true,
    mediaRecorderVideoMimes: ['video/webm'],
    webCodecsVideoDecoder: false,
    webAudioSupported: true,
  };
}

function classifyTestMedia(fileName: string, mimeType: string): MediaKind | null {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  if (mimeType.startsWith('video/') || ['mp4', 'mov', 'webm', 'mkv'].includes(ext)) return 'video';
  if (mimeType.startsWith('audio/') || ['mp3', 'wav', 'aac', 'm4a', 'ogg'].includes(ext)) return 'audio';
  if (mimeType.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp'].includes(ext)) return 'image';
  return null;
}

function makeFile(name: string, type: string, content = 'sample-media-bytes'): File {
  return new File([content], name, { type });
}

function createMockHarness() {
  let isImporting = false;
  const importingHistory: boolean[] = [];
  let urlSeq = 0;
  let idSeq = 0;

  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  const activeUrls = new Set<string>();
  const committedAssets: MediaAsset[] = [];
  const committedBlobs: Record<string, Blob> = {};
  const persistedDb = new Map<string, { projectId: string; asset: MediaAsset; blob: Blob }>();
  const toasts: Array<{ type: 'info' | 'success' | 'error'; message: string }> = [];
  const enqueuedProxies: string[] = [];

  const createObjectURL = () => {
    const url = `blob:https://frameforge.test/${++urlSeq}`;
    createdUrls.push(url);
    activeUrls.add(url);
    return url;
  };

  const revokeObjectURL = (url: string) => {
    revokedUrls.push(url);
    activeUrls.delete(url);
  };

  const baseImportDeps = (
    files: File[],
    overrides: Partial<ImportMediaFilesWorkflowDeps> = {}
  ): ImportMediaFilesWorkflowDeps => ({
    files,
    setImporting: (val) => {
      isImporting = val;
      importingHistory.push(val);
    },
    getProjectId: () => 'proj_test',
    getActiveMode: () => 'local',
    getCloudQuota: () => null,
    setCloudQuota: () => {},
    isOnline: () => true,
    probeCodecSupport: makeCodecSupport,
    checkCompatibility: (fileName) => {
      if (fileName.endsWith('.exe')) {
        return { supported: false, error: `"${fileName}" is not supported.` };
      }
      return { supported: true };
    },
    classifyMedia: classifyTestMedia,
    generateMediaId: () => `med_test_${++idSeq}`,
    createObjectURL,
    revokeObjectURL,
    generateThumbnail: async (_file, kind) => ({
      thumbnailUrl: kind === 'audio' ? undefined : 'data:image/jpeg;base64,thumb',
      width: kind === 'audio' ? 0 : 1280,
      height: kind === 'audio' ? 0 : 720,
      duration: 4.5,
    }),
    analyzeAudio: async () => ({
      waveform: [0.2, 0.8, 0.5],
      beatMarkers: [0.5, 1.5],
      duration: 4.5,
    }),
    uploadToCloud: async () => {
      throw new Error('Should not upload in local mode');
    },
    requestCloudProxy: async () => {
      throw new Error('Should not request proxy in local mode');
    },
    saveLocalMedia: async (projectId, asset, blob) => {
      persistedDb.set(asset.id, { projectId, asset, blob });
    },
    deleteLocalMedia: async (mediaId) => {
      persistedDb.delete(mediaId);
    },
    commitAsset: (asset, blob) => {
      committedAssets.unshift(asset);
      committedBlobs[asset.id] = blob;
    },
    enqueueProxy: (asset) => {
      enqueuedProxies.push(asset.id);
    },
    showToast: (type, message) => {
      toasts.push({ type, message });
    },
    ...overrides,
  });

  return {
    get isImporting() {
      return isImporting;
    },
    importingHistory,
    createdUrls,
    revokedUrls,
    activeUrls,
    committedAssets,
    committedBlobs,
    persistedDb,
    toasts,
    enqueuedProxies,
    createObjectURL,
    revokeObjectURL,
    baseImportDeps,
  };
}

test('1. Thumbnail generation failure resets isImporting, revokes temporary object URL, and commits nothing', async () => {
  const h = createMockHarness();
  const file = makeFile('broken-thumb.mp4', 'video/mp4');

  const result = await runImportMediaFilesWorkflow(
    h.baseImportDeps([file], {
      generateThumbnail: async () => {
        throw new Error('Canvas decode failed');
      },
    })
  );

  assert.equal(h.isImporting, false);
  assert.deepEqual(h.importingHistory, [true, false]);
  assert.equal(result.importedIds.length, 0);
  assert.equal(result.failed.length, 1);
  assert.match(result.failed[0].error, /Canvas decode failed/);
  assert.equal(h.committedAssets.length, 0);
  assert.equal(h.persistedDb.size, 0);
  assert.equal(h.createdUrls.length, 1);
  assert.deepEqual(h.revokedUrls, h.createdUrls);
  assert.equal(h.activeUrls.size, 0);
});

test('2. Audio analysis failure revokes primary object URL and separate blob thumbnail URL without double revocation', async () => {
  const h = createMockHarness();
  const file = makeFile('bad-audio.mp4', 'video/mp4');

  const result = await runImportMediaFilesWorkflow(
    h.baseImportDeps([file], {
      generateThumbnail: async () => {
        const thumbBlobUrl = h.createObjectURL();
        return { thumbnailUrl: thumbBlobUrl, width: 1920, height: 1080, duration: 6 };
      },
      analyzeAudio: async () => {
        throw new Error('AudioContext decodeAudioData failed');
      },
    })
  );

  assert.equal(h.isImporting, false);
  assert.equal(result.importedIds.length, 0);
  assert.equal(result.failed.length, 1);
  assert.match(result.failed[0].error, /decodeAudioData failed/);
  assert.equal(h.committedAssets.length, 0);
  assert.equal(h.persistedDb.size, 0);
  // Both primary objectUrl and blob thumbnailUrl created & revoked exactly once
  assert.equal(h.createdUrls.length, 2);
  assert.equal(h.revokedUrls.length, 2);
  assert.deepEqual(new Set(h.revokedUrls), new Set(h.createdUrls));
  assert.equal(h.activeUrls.size, 0);
});

test('3. IndexedDB persistence failure does not commit asset, resets isImporting, and revokes temporary URLs', async () => {
  const h = createMockHarness();
  const file = makeFile('quota-full.mp4', 'video/mp4');

  const result = await runImportMediaFilesWorkflow(
    h.baseImportDeps([file], {
      generateThumbnail: async () => ({
        thumbnailUrl: h.createObjectURL(),
        width: 1280,
        height: 720,
        duration: 5,
      }),
      saveLocalMedia: async () => {
        throw new Error('IndexedDB QuotaExceededError');
      },
    })
  );

  assert.equal(h.isImporting, false);
  assert.equal(result.importedIds.length, 0);
  assert.equal(result.failed.length, 1);
  assert.match(result.failed[0].error, /QuotaExceededError/);
  assert.equal(h.committedAssets.length, 0);
  assert.equal(h.persistedDb.size, 0);
  assert.equal(h.revokedUrls.length, 2);
  assert.equal(h.activeUrls.size, 0);
});

test('4, 5, 6, 7, 8. Multi-file batch: successful files remain visible with valid URLs when a later file fails, failed temporary URLs are revoked, and isImporting resets', async () => {
  const h = createMockHarness();
  const goodFirst = makeFile('clip-1.mp4', 'video/mp4', 'clip-one');
  const failingSecond = makeFile('clip-2-fail.mp4', 'video/mp4', 'clip-two');
  const goodThird = makeFile('clip-3.png', 'image/png', 'clip-three');

  const result = await runImportMediaFilesWorkflow(
    h.baseImportDeps([goodFirst, failingSecond, goodThird], {
      generateThumbnail: async (blob, kind) => {
        if (blob === failingSecond) {
          return { thumbnailUrl: h.createObjectURL(), width: 1280, height: 720, duration: 3 };
        }
        return {
          thumbnailUrl: kind === 'image' ? 'data:image/jpeg;base64,img' : h.createObjectURL(),
          width: 1280,
          height: 720,
          duration: 5,
        };
      },
      saveLocalMedia: async (projectId, asset, blob) => {
        if (asset.name === 'clip-2-fail.mp4') {
          throw new Error('Disk write interrupted');
        }
        h.persistedDb.set(asset.id, { projectId, asset, blob });
      },
    })
  );

  // isImporting always resets
  assert.equal(h.isImporting, false);
  assert.deepEqual(h.importingHistory, [true, false]);

  // First and third files succeeded and are visible in both store state and IndexedDB
  assert.equal(result.importedIds.length, 2);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].fileName, 'clip-2-fail.mp4');
  assert.equal(h.committedAssets.length, 2);
  assert.equal(h.persistedDb.size, 2);
  assert.deepEqual(
    h.committedAssets.map((a) => a.name).sort(),
    ['clip-1.mp4', 'clip-3.png']
  );

  // Committed assets' URLs remain valid (not revoked); only clip-2-fail's 2 temporary blob URLs were revoked
  const committedUrlSet = new Set(
    h.committedAssets.flatMap((a) => [a.objectUrl, a.thumbnailUrl]).filter((u): u is string => Boolean(u?.startsWith('blob:')))
  );
  for (const liveUrl of committedUrlSet) {
    assert.ok(h.activeUrls.has(liveUrl), `Committed URL ${liveUrl} must remain active`);
    assert.ok(!h.revokedUrls.includes(liveUrl), `Committed URL ${liveUrl} must not be revoked`);
  }
  assert.equal(h.revokedUrls.length, 2);
  assert.deepEqual(h.activeUrls, committedUrlSet);

  // Toast reports both successful count and failure detail
  assert.ok(h.toasts.some((t) => t.type === 'error' && t.message.includes('Imported 2 files, 1 failed')));
});

test('5b. Outer finally resets isImporting even if probeCodecSupport throws, and commitAsset failure rolls back IndexedDB', async () => {
  const h1 = createMockHarness();
  const r1 = await runImportMediaFilesWorkflow(
    h1.baseImportDeps([makeFile('a.mp4', 'video/mp4')], {
      probeCodecSupport: () => {
        throw new Error('Codec probe crashed');
      },
    })
  );
  assert.equal(h1.isImporting, false);
  assert.equal(r1.importedIds.length, 0);
  assert.equal(r1.failed.length, 1);

  // Commit failure after saveLocalMedia rolls back IndexedDB and revokes temporary URLs
  const h2 = createMockHarness();
  const r2 = await runImportMediaFilesWorkflow(
    h2.baseImportDeps([makeFile('b.mp4', 'video/mp4')], {
      commitAsset: () => {
        throw new Error('Store commit rejected');
      },
    })
  );
  assert.equal(h2.isImporting, false);
  assert.equal(r2.importedIds.length, 0);
  assert.equal(r2.failed.length, 1);
  assert.equal(h2.persistedDb.size, 0, 'IndexedDB record must be rolled back if state commit throws');
  assert.equal(h2.activeUrls.size, 0);
  assert.equal(h2.revokedUrls.length, 1);
});

test('9. Rejected voiceover recording inserts NO timeline clip even when older assets already exist', async () => {
  const insertedCalls: Array<{ mediaId: string; startTime?: number }> = [];
  const existingOlderAsset: MediaAsset = {
    id: 'med_older_video',
    name: 'ExistingOlderVideo.mp4',
    type: 'video',
    mimeType: 'video/mp4',
    size: 1024,
    duration: 10,
    width: 1920,
    height: 1080,
    fps: 30,
    objectUrl: 'blob:https://frameforge.test/existing',
    createdAt: Date.now() - 10_000,
  };
  const stateAssets = [existingOlderAsset];

  const created = await runImportRecordedAudioWorkflow({
    blob: new Blob(['bad-data'], { type: 'application/octet-stream' }),
    name: 'bad_recording.exe',
    importFiles: async (files) => {
      const h = createMockHarness();
      return runImportMediaFilesWorkflow(h.baseImportDeps(files));
    },
    addMediaToTimeline: (mediaId, startTime) => {
      insertedCalls.push({ mediaId, startTime });
    },
    getPlayheadTime: () => 3.5,
  });

  assert.equal(created, null);
  assert.equal(insertedCalls.length, 0);
  assert.equal(stateAssets[0].id, 'med_older_video');
});

test('10. Successful voiceover inserts ONLY the exact newly created recording ID regardless of mediaAssets ordering', async () => {
  const h = createMockHarness();
  const insertedCalls: Array<{ mediaId: string; startTime?: number }> = [];

  // Pre-populate an older asset at index 0 AND simulate another concurrent asset being inserted at index 0
  const olderAsset: MediaAsset = {
    id: 'med_older_0',
    name: 'Older.mp4',
    type: 'video',
    mimeType: 'video/mp4',
    size: 2048,
    duration: 8,
    width: 1920,
    height: 1080,
    fps: 30,
    objectUrl: 'blob:https://frameforge.test/older',
    createdAt: Date.now() - 5000,
  };
  const concurrentAsset: MediaAsset = {
    id: 'med_concurrent_front',
    name: 'ConcurrentOther.mp4',
    type: 'video',
    mimeType: 'video/mp4',
    size: 4096,
    duration: 5,
    width: 1920,
    height: 1080,
    fps: 30,
    objectUrl: 'blob:https://frameforge.test/concurrent',
    createdAt: Date.now() + 1000,
  };
  h.committedAssets.push(olderAsset);

  const created = await runImportRecordedAudioWorkflow({
    blob: new Blob(['voice-pcm'], { type: 'audio/webm' }),
    name: 'Take_01.webm',
    importFiles: async (files) => {
      const res = await runImportMediaFilesWorkflow(
        h.baseImportDeps(files, {
          commitAsset: (asset, blob) => {
            // Put concurrentAsset at index 0 AFTER the voiceover asset so mediaAssets[0] is NOT the recording!
            h.committedAssets.unshift(asset);
            h.committedAssets.unshift(concurrentAsset);
            h.committedBlobs[asset.id] = blob;
          },
        })
      );
      return res;
    },
    addMediaToTimeline: (mediaId, startTime) => {
      insertedCalls.push({ mediaId, startTime });
    },
    getPlayheadTime: () => 2.25,
  });

  assert.ok(created);
  assert.equal(created.name, 'Take_01.webm');
  // Even though mediaAssets[0] is med_concurrent_front, the timeline receives the exact voiceover ID!
  assert.equal(h.committedAssets[0].id, 'med_concurrent_front');
  assert.deepEqual(insertedCalls, [{ mediaId: created.id, startTime: 2.25 }]);
  assert.notEqual(insertedCalls[0].mediaId, 'med_older_0');
  assert.notEqual(insertedCalls[0].mediaId, 'med_concurrent_front');
});

/**
 * Simulates Dexie's readwrite transaction semantics over `mediaBlobs` and `proxyBlobs`:
 * writes are staged against a snapshot and only published when the transaction
 * callback finishes, `shouldCommit()` passes, and the simulated commit flush succeeds.
 * Any failure leaves both `mediaBlobs` and `proxyBlobs` completely unchanged.
 */
function createTransactionalDbMock(events?: string[]) {
  const mediaBlobs = new Map<string, { projectId: string; asset: MediaAsset; blob: Blob }>();
  const proxyBlobs = new Map<string, { mediaId: string; blob: Blob }>();

  const replaceTransactional = async (
    projectId: string,
    asset: MediaAsset,
    blob: Blob,
    shouldCommit?: () => boolean,
    options?: { failWrite?: Error; failFlush?: Error; onBeforeShouldCommit?: () => void }
  ) => {
    events?.push('db:start');
    const stagedMedia = new Map(mediaBlobs);
    const stagedProxies = new Map(proxyBlobs);

    if (options?.failWrite) {
      events?.push('db:abort:write');
      throw options.failWrite;
    }

    stagedMedia.set(asset.id, { projectId, asset, blob });
    stagedProxies.delete(asset.id);

    options?.onBeforeShouldCommit?.();
    if (shouldCommit && !shouldCommit()) {
      events?.push('db:abort:guard');
      throw new Error('Project changed before media relink committed.');
    }

    if (options?.failFlush) {
      events?.push('db:abort:flush');
      throw options.failFlush;
    }

    mediaBlobs.clear();
    for (const [k, v] of stagedMedia) mediaBlobs.set(k, v);
    proxyBlobs.clear();
    for (const [k, v] of stagedProxies) proxyBlobs.set(k, v);
    events?.push('db:commit');
  };

  return { mediaBlobs, proxyBlobs, replaceTransactional };
}

function createRelinkStateFixture() {
  const events: string[] = [];
  const h = createMockHarness();
  const db = createTransactionalDbMock(events);
  const existingUrl = h.createObjectURL();
  const existingProxyUrl = h.createObjectURL();
  const existingBlob = new Blob(['original-video-bytes'], { type: 'video/mp4' });
  const existingProxyBlob = new Blob(['original-proxy-bytes'], { type: 'video/mp4' });
  const existingAsset: MediaAsset = {
    id: 'med_missing_1',
    name: 'OriginalMaster.mp4',
    type: 'video',
    mimeType: 'video/mp4',
    size: existingBlob.size,
    duration: 5,
    width: 1280,
    height: 720,
    fps: 30,
    objectUrl: existingUrl,
    proxyObjectUrl: existingProxyUrl,
    createdAt: 1,
  };

  h.committedAssets.push(existingAsset);
  h.committedBlobs[existingAsset.id] = existingBlob;
  db.mediaBlobs.set(existingAsset.id, {
    projectId: 'proj_test',
    asset: { ...existingAsset, objectUrl: undefined, proxyObjectUrl: undefined },
    blob: existingBlob,
  });
  db.proxyBlobs.set(existingAsset.id, { mediaId: existingAsset.id, blob: existingProxyBlob });

  const proxyStatuses: Record<string, string> = { [existingAsset.id]: 'ready' };
  const cancelledProxies: string[] = [];
  let commitCallCount = 0;

  const revokeObjectURLTracked = (url: string) => {
    events.push(
      url === existingUrl || url === existingProxyUrl ? `url:revoke:old` : `url:revoke:temp`
    );
    h.revokeObjectURL(url);
  };

  const commitRelink = (targetId: string, asset: MediaAsset, file: File) => {
    commitCallCount++;
    events.push('state:commit');
    const previousAsset = h.committedAssets.find((a) => a.id === targetId);
    const remaining = h.committedAssets.filter((a) => a.id !== targetId);
    h.committedAssets.splice(0, h.committedAssets.length, asset, ...remaining);
    h.committedBlobs[targetId] = file;
    delete proxyStatuses[targetId];
    return previousAsset;
  };

  return {
    events,
    h,
    db,
    existingUrl,
    existingProxyUrl,
    existingBlob,
    existingProxyBlob,
    existingAsset,
    proxyStatuses,
    cancelledProxies,
    revokeObjectURLTracked,
    commitRelink,
    get commitCallCount() {
      return commitCallCount;
    },
  };
}

test('11a. Relink failure BEFORE database commit leaves IndexedDB, Zustand, proxy state, and active URLs untouched and cleans up temp URLs', async () => {
  const fx = createRelinkStateFixture();
  let dbTxCalled = false;

  const res = await runRelinkMediaAssetWorkflow({
    missingMediaId: fx.existingAsset.id,
    file: makeFile('ReplacementBrokenAudio.mp4', 'video/mp4', 'new-bytes'),
    setImporting: (val) => fx.h.importingHistory.push(val),
    getProjectId: () => 'proj_test',
    classifyMedia: classifyTestMedia,
    createObjectURL: fx.h.createObjectURL,
    revokeObjectURL: fx.revokeObjectURLTracked,
    generateThumbnail: async () => ({
      thumbnailUrl: fx.h.createObjectURL(),
      width: 1920,
      height: 1080,
      duration: 8,
    }),
    analyzeAudio: async () => {
      throw new Error('Corrupt audio stream before DB commit');
    },
    replaceLocalMediaTransactional: async () => {
      dbTxCalled = true;
    },
    commitRelink: fx.commitRelink,
    cancelPendingProxy: (id) => {
        fx.cancelledProxies.push(id);
      },
    showToast: (type, message) => fx.h.toasts.push({ type, message }),
  });

  assert.equal(res, null);
  assert.equal(dbTxCalled, false, 'Database transaction must not start when pre-DB analysis fails');
  assert.equal(fx.commitCallCount, 0, 'Zustand must never be updated on pre-DB failure');
  assert.deepEqual(fx.h.importingHistory, [true, false]);
  assert.equal(fx.cancelledProxies.length, 0);
  assert.equal(fx.proxyStatuses[fx.existingAsset.id], 'ready');

  assert.equal(fx.db.mediaBlobs.get(fx.existingAsset.id)?.blob, fx.existingBlob);
  assert.equal(fx.db.mediaBlobs.get(fx.existingAsset.id)?.asset.name, 'OriginalMaster.mp4');
  assert.equal(fx.db.proxyBlobs.get(fx.existingAsset.id)?.blob, fx.existingProxyBlob);
  assert.equal(fx.h.committedAssets[0], fx.existingAsset);
  assert.equal(fx.h.committedBlobs[fx.existingAsset.id], fx.existingBlob);
  assert.equal(fx.h.revokedUrls.length, 2);
  assert.deepEqual(fx.h.activeUrls, new Set([fx.existingUrl, fx.existingProxyUrl]));
});

test('11b. Relink database transaction failure (write error or commit-flush abort) leaves Zustand completely untouched, preserves DB/proxy state, and cleans up temp URLs', async () => {
  // Case 1: IndexedDB write error inside transaction
  {
    const fx = createRelinkStateFixture();
    const res = await runRelinkMediaAssetWorkflow({
      missingMediaId: fx.existingAsset.id,
      file: makeFile('ReplacementQuota.mp4', 'video/mp4', 'new-bytes-1'),
      setImporting: (val) => fx.h.importingHistory.push(val),
      getProjectId: () => 'proj_test',
      classifyMedia: classifyTestMedia,
      createObjectURL: fx.h.createObjectURL,
      revokeObjectURL: fx.revokeObjectURLTracked,
      generateThumbnail: async () => ({
        thumbnailUrl: fx.h.createObjectURL(),
        width: 1920,
        height: 1080,
        duration: 7,
      }),
      analyzeAudio: async () => ({ waveform: [0.5], beatMarkers: [] }),
      replaceLocalMediaTransactional: (projectId, asset, blob, shouldCommit) =>
        fx.db.replaceTransactional(projectId, asset, blob, shouldCommit, {
          failWrite: new Error('QuotaExceededError during mediaBlobs.put'),
        }),
      commitRelink: fx.commitRelink,
      cancelPendingProxy: (id) => {
        fx.cancelledProxies.push(id);
      },
      showToast: (type, message) => fx.h.toasts.push({ type, message }),
    });

    assert.equal(res, null);
    assert.equal(fx.commitCallCount, 0, 'Zustand must NEVER be touched when DB write fails');
    assert.deepEqual(fx.h.importingHistory, [true, false]);
    assert.equal(fx.cancelledProxies.length, 0);
    assert.equal(fx.proxyStatuses[fx.existingAsset.id], 'ready');
    assert.equal(fx.db.mediaBlobs.get(fx.existingAsset.id)?.blob, fx.existingBlob);
    assert.equal(fx.db.proxyBlobs.get(fx.existingAsset.id)?.blob, fx.existingProxyBlob);
    assert.equal(fx.h.committedAssets[0], fx.existingAsset);
    assert.equal(fx.h.committedBlobs[fx.existingAsset.id], fx.existingBlob);
    assert.equal(fx.h.revokedUrls.length, 2);
    assert.deepEqual(fx.h.activeUrls, new Set([fx.existingUrl, fx.existingProxyUrl]));
  }

  // Case 2: IndexedDB aborts at commit flush -> Zustand was never mutated (zero transient renders)
  {
    const fx = createRelinkStateFixture();
    const res = await runRelinkMediaAssetWorkflow({
      missingMediaId: fx.existingAsset.id,
      file: makeFile('ReplacementFlushAbort.mp4', 'video/mp4', 'new-bytes-2'),
      setImporting: (val) => fx.h.importingHistory.push(val),
      getProjectId: () => 'proj_test',
      classifyMedia: classifyTestMedia,
      createObjectURL: fx.h.createObjectURL,
      revokeObjectURL: fx.revokeObjectURLTracked,
      generateThumbnail: async () => ({
        thumbnailUrl: fx.h.createObjectURL(),
        width: 1920,
        height: 1080,
        duration: 7,
      }),
      analyzeAudio: async () => ({ waveform: [0.5], beatMarkers: [] }),
      replaceLocalMediaTransactional: (projectId, asset, blob, shouldCommit) =>
        fx.db.replaceTransactional(projectId, asset, blob, shouldCommit, {
          failFlush: new Error('AbortError during IndexedDB commit flush'),
        }),
      commitRelink: fx.commitRelink,
      cancelPendingProxy: (id) => {
        fx.cancelledProxies.push(id);
      },
      showToast: (type, message) => fx.h.toasts.push({ type, message }),
    });

    assert.equal(res, null);
    assert.equal(fx.commitCallCount, 0, 'Zustand must NEVER see uncommitted replacement on flush abort');
    assert.deepEqual(fx.h.importingHistory, [true, false]);
    assert.equal(fx.cancelledProxies.length, 0);
    assert.equal(fx.proxyStatuses[fx.existingAsset.id], 'ready');
    assert.equal(fx.db.mediaBlobs.get(fx.existingAsset.id)?.blob, fx.existingBlob);
    assert.equal(fx.db.proxyBlobs.get(fx.existingAsset.id)?.blob, fx.existingProxyBlob);
    assert.equal(fx.h.committedAssets[0], fx.existingAsset);
    assert.equal(fx.h.committedBlobs[fx.existingAsset.id], fx.existingBlob);
    assert.equal(fx.h.revokedUrls.length, 2);
    assert.deepEqual(fx.h.activeUrls, new Set([fx.existingUrl, fx.existingProxyUrl]));
  }

  // Case 3: If commitRelink throws after DB commit, old URLs are NOT revoked and temp URLs ARE revoked
  {
    const fx = createRelinkStateFixture();
    const res = await runRelinkMediaAssetWorkflow({
      missingMediaId: fx.existingAsset.id,
      file: makeFile('ReplacementStateThrow.mp4', 'video/mp4', 'new-bytes-3'),
      setImporting: (val) => fx.h.importingHistory.push(val),
      getProjectId: () => 'proj_test',
      classifyMedia: classifyTestMedia,
      createObjectURL: fx.h.createObjectURL,
      revokeObjectURL: fx.revokeObjectURLTracked,
      generateThumbnail: async () => ({
        thumbnailUrl: fx.h.createObjectURL(),
        width: 1920,
        height: 1080,
        duration: 7,
      }),
      analyzeAudio: async () => ({ waveform: [0.5], beatMarkers: [] }),
      replaceLocalMediaTransactional: (projectId, asset, blob, shouldCommit) =>
        fx.db.replaceTransactional(projectId, asset, blob, shouldCommit),
      commitRelink: () => {
        throw new Error('Unexpected state update failure');
      },
      cancelPendingProxy: (id) => {
        fx.cancelledProxies.push(id);
      },
      showToast: (type, message) => fx.h.toasts.push({ type, message }),
    });

    assert.equal(res, null);
    assert.deepEqual(fx.h.importingHistory, [true, false]);
    assert.equal(fx.cancelledProxies.length, 0);
    assert.equal(fx.h.revokedUrls.length, 2);
    assert.deepEqual(fx.h.activeUrls, new Set([fx.existingUrl, fx.existingProxyUrl]));
  }
});

test('11c. Successful relink commits DB first, updates Zustand exactly once after DB commit, then cancels proxy and revokes old URLs once', async () => {
  const fx = createRelinkStateFixture();
  const replacementFile = makeFile('RelinkedOk.mp4', 'video/mp4', 'fresh-master-bytes');

  const succeededRelink = await runRelinkMediaAssetWorkflow({
    missingMediaId: fx.existingAsset.id,
    file: replacementFile,
    setImporting: (val) => fx.h.importingHistory.push(val),
    getProjectId: () => 'proj_test',
    classifyMedia: classifyTestMedia,
    createObjectURL: fx.h.createObjectURL,
    revokeObjectURL: fx.revokeObjectURLTracked,
    generateThumbnail: async () => ({
      thumbnailUrl: fx.h.createObjectURL(),
      width: 1920,
      height: 1080,
      duration: 7.25,
    }),
    analyzeAudio: async () => ({ waveform: [0.4], beatMarkers: [] }),
    replaceLocalMediaTransactional: (projectId, asset, blob, shouldCommit) =>
      fx.db.replaceTransactional(projectId, asset, blob, shouldCommit),
    commitRelink: fx.commitRelink,
    cancelPendingProxy: (id) => {
      fx.events.push('proxy:cancel');
      fx.cancelledProxies.push(id);
      // Simulate ProxyMediaManager revoking its tracked proxyObjectUrl and returning it
      fx.revokeObjectURLTracked(fx.existingProxyUrl);
      return fx.existingProxyUrl;
    },
    enqueueProxy: (asset) => {
      fx.events.push('proxy:enqueue');
      fx.h.enqueuedProxies.push(asset.id);
    },
    showToast: (type, message) => fx.h.toasts.push({ type, message }),
  });

  assert.ok(succeededRelink);
  assert.equal(fx.commitCallCount, 1, 'Zustand must be updated exactly once');
  assert.deepEqual(fx.h.importingHistory, [true, false]);
  assert.equal(succeededRelink.name, 'RelinkedOk.mp4');
  assert.equal(succeededRelink.duration, 7.25);

  // Verify strict execution order: DB commits -> Zustand updates -> old proxy cancelled (revokes proxy URL once) -> old primary URL revoked once -> new proxy queued
  assert.deepEqual(fx.events, [
    'db:start',
    'db:commit',
    'state:commit',
    'proxy:cancel',
    'url:revoke:old',
    'url:revoke:old',
    'proxy:enqueue',
  ]);

  // IndexedDB and in-memory state both reflect the replacement consistently
  assert.equal(fx.db.mediaBlobs.get(fx.existingAsset.id)?.blob, replacementFile);
  assert.equal(fx.db.mediaBlobs.get(fx.existingAsset.id)?.asset.name, 'RelinkedOk.mp4');
  assert.equal(fx.db.proxyBlobs.has(fx.existingAsset.id), false, 'Stale cached proxy must be cleared atomically');
  assert.equal(fx.h.committedAssets[0].name, 'RelinkedOk.mp4');
  assert.equal(fx.h.committedBlobs[fx.existingAsset.id], replacementFile);
  assert.equal(fx.proxyStatuses[fx.existingAsset.id], undefined);
  assert.deepEqual(fx.cancelledProxies, [fx.existingAsset.id]);
  assert.deepEqual(fx.h.enqueuedProxies, [fx.existingAsset.id]);

  // New URLs stay active; old URLs were revoked exactly once each (no double revocation of proxyObjectUrl)
  assert.ok(fx.h.activeUrls.has(succeededRelink.objectUrl!));
  assert.ok(fx.h.activeUrls.has(succeededRelink.thumbnailUrl!));
  assert.ok(!fx.h.activeUrls.has(fx.existingUrl));
  assert.ok(!fx.h.activeUrls.has(fx.existingProxyUrl));
  assert.equal(fx.h.revokedUrls.length, 2);
  assert.deepEqual(new Set(fx.h.revokedUrls), new Set([fx.existingUrl, fx.existingProxyUrl]));
});

test('11d. Project switch before or during DB relink transaction never updates the wrong project or leaks temporary URLs', async () => {
  // Switch during preparation (before DB starts)
  {
    const fx = createRelinkStateFixture();
    let activeProjectId = 'proj_test';

    const res = await runRelinkMediaAssetWorkflow({
      missingMediaId: fx.existingAsset.id,
      file: makeFile('LateRelinkPrep.mp4', 'video/mp4', 'late-bytes-1'),
      setImporting: (val) => fx.h.importingHistory.push(val),
      getProjectId: () => activeProjectId,
      classifyMedia: classifyTestMedia,
      createObjectURL: fx.h.createObjectURL,
      revokeObjectURL: fx.revokeObjectURLTracked,
      generateThumbnail: async () => {
        activeProjectId = 'proj_other';
        return { thumbnailUrl: fx.h.createObjectURL(), width: 1280, height: 720, duration: 4 };
      },
      analyzeAudio: async () => ({ waveform: [0.2], beatMarkers: [] }),
      replaceLocalMediaTransactional: (projectId, asset, blob, shouldCommit) =>
        fx.db.replaceTransactional(projectId, asset, blob, shouldCommit),
      commitRelink: fx.commitRelink,
      showToast: (type, message) => fx.h.toasts.push({ type, message }),
    });

    assert.equal(res, null);
    assert.equal(fx.commitCallCount, 0);
    assert.deepEqual(fx.h.importingHistory, [true, false]);
    assert.equal(fx.db.mediaBlobs.get(fx.existingAsset.id)?.blob, fx.existingBlob);
    assert.equal(fx.db.proxyBlobs.get(fx.existingAsset.id)?.blob, fx.existingProxyBlob);
    assert.equal(fx.h.committedAssets[0], fx.existingAsset);
    assert.equal(fx.h.revokedUrls.length, 2);
    assert.deepEqual(fx.h.activeUrls, new Set([fx.existingUrl, fx.existingProxyUrl]));
  }

  // Switch while DB transaction is open -> shouldCommit() aborts DB transaction and skips Zustand commit
  {
    const fx = createRelinkStateFixture();
    let activeProjectId = 'proj_test';

    const res = await runRelinkMediaAssetWorkflow({
      missingMediaId: fx.existingAsset.id,
      file: makeFile('LateRelinkInTx.mp4', 'video/mp4', 'late-bytes-2'),
      setImporting: (val) => fx.h.importingHistory.push(val),
      getProjectId: () => activeProjectId,
      classifyMedia: classifyTestMedia,
      createObjectURL: fx.h.createObjectURL,
      revokeObjectURL: fx.revokeObjectURLTracked,
      generateThumbnail: async () => ({
        thumbnailUrl: fx.h.createObjectURL(),
        width: 1280,
        height: 720,
        duration: 4,
      }),
      analyzeAudio: async () => ({ waveform: [0.2], beatMarkers: [] }),
      replaceLocalMediaTransactional: (projectId, asset, blob, shouldCommit) =>
        fx.db.replaceTransactional(projectId, asset, blob, shouldCommit, {
          onBeforeShouldCommit: () => {
            activeProjectId = 'proj_other';
          },
        }),
      commitRelink: fx.commitRelink,
      cancelPendingProxy: (id) => {
        fx.cancelledProxies.push(id);
      },
      showToast: (type, message) => fx.h.toasts.push({ type, message }),
    });

    assert.equal(res, null);
    assert.equal(fx.commitCallCount, 0);
    assert.equal(fx.cancelledProxies.length, 0);
    assert.equal(fx.proxyStatuses[fx.existingAsset.id], 'ready');
    assert.equal(fx.db.mediaBlobs.get(fx.existingAsset.id)?.blob, fx.existingBlob);
    assert.equal(fx.db.proxyBlobs.get(fx.existingAsset.id)?.blob, fx.existingProxyBlob);
    assert.equal(fx.h.committedAssets[0], fx.existingAsset);
    assert.equal(fx.h.revokedUrls.length, 2);
    assert.deepEqual(fx.h.activeUrls, new Set([fx.existingUrl, fx.existingProxyUrl]));
  }

  // Switch AFTER DB transaction commits -> never mutates new project's Zustand, emits info (not error), cleans up temp URLs
  {
    const fx = createRelinkStateFixture();
    let activeProjectId = 'proj_test';
    const postCommitFile = makeFile('LateRelinkPostCommit.mp4', 'video/mp4', 'post-commit-bytes');

    const res = await runRelinkMediaAssetWorkflow({
      missingMediaId: fx.existingAsset.id,
      file: postCommitFile,
      setImporting: (val) => fx.h.importingHistory.push(val),
      getProjectId: () => activeProjectId,
      classifyMedia: classifyTestMedia,
      createObjectURL: fx.h.createObjectURL,
      revokeObjectURL: fx.revokeObjectURLTracked,
      generateThumbnail: async () => ({
        thumbnailUrl: fx.h.createObjectURL(),
        width: 1280,
        height: 720,
        duration: 4,
      }),
      analyzeAudio: async () => ({ waveform: [0.2], beatMarkers: [] }),
      replaceLocalMediaTransactional: async (projectId, asset, blob, shouldCommit) => {
        await fx.db.replaceTransactional(projectId, asset, blob, shouldCommit);
        activeProjectId = 'proj_other';
      },
      commitRelink: fx.commitRelink,
      cancelPendingProxy: (id) => {
        fx.cancelledProxies.push(id);
      },
      enqueueProxy: (asset) => fx.h.enqueuedProxies.push(asset.id),
      showToast: (type, message) => fx.h.toasts.push({ type, message }),
    });

    assert.equal(res, null);
    assert.equal(fx.commitCallCount, 0, 'Newly active project Zustand state must not be touched');
    assert.equal(fx.cancelledProxies.length, 0);
    assert.equal(fx.h.enqueuedProxies.length, 0);
    assert.equal(fx.h.toasts.some((t) => t.type === 'error'), false, 'Committed DB write must not show error toast');
    assert.ok(fx.h.toasts.some((t) => t.type === 'info' && t.message.includes('Saved relinked')));
    assert.equal(fx.db.mediaBlobs.get(fx.existingAsset.id)?.projectId, 'proj_test');
    assert.equal(fx.db.mediaBlobs.get(fx.existingAsset.id)?.blob, postCommitFile);
    assert.equal(fx.db.proxyBlobs.has(fx.existingAsset.id), false);
    assert.equal(fx.h.revokedUrls.length, 2);
    assert.deepEqual(fx.h.activeUrls, new Set([fx.existingUrl, fx.existingProxyUrl]));
  }
});

test('12. Sample-generation failure cleans up temporary URLs and resets isImporting; success retains active URLs', async () => {
  const h = createMockHarness();

  const failedSample = await runGenerateSampleMediaWorkflow({
    variant: 'cinematic',
    setImporting: (val) => h.importingHistory.push(val),
    getProjectId: () => 'proj_test',
    requestSample: async () => ({
      serverMediaId: 'srv_sample_1',
      serverUrl: '/api/media/file/srv_sample_1',
      name: 'Cinematic_Sample.mp4',
      mimeType: 'video/mp4',
      size: 5000,
      duration: 6,
      width: 1280,
      height: 720,
      fps: 30,
    }),
    downloadSampleBlob: async () => new Blob(['fake-mp4'], { type: 'video/mp4' }),
    createObjectURL: h.createObjectURL,
    revokeObjectURL: h.revokeObjectURL,
    generateThumbnail: async () => ({
      thumbnailUrl: h.createObjectURL(),
      width: 1280,
      height: 720,
      duration: 6,
    }),
    analyzeAudio: async () => {
      throw new Error('Sample audio decode failed');
    },
    saveLocalMedia: async () => {},
    commitAsset: () => {
      throw new Error('Should not commit failed sample');
    },
    showToast: (type, message) => h.toasts.push({ type, message }),
  });

  assert.equal(failedSample, null);
  assert.deepEqual(h.importingHistory, [true, false]);
  assert.equal(h.revokedUrls.length, 2);
  assert.equal(h.activeUrls.size, 0);

  // Success path keeps active URLs valid
  const okSample = await runGenerateSampleMediaWorkflow({
    variant: 'cinematic',
    setImporting: () => {},
    getProjectId: () => 'proj_test',
    requestSample: async () => ({
      serverMediaId: 'srv_sample_2',
      serverUrl: '/api/media/file/srv_sample_2',
      name: 'Cinematic_Sample_2.mp4',
      mimeType: 'video/mp4',
      size: 5000,
      duration: 6,
      width: 1280,
      height: 720,
      fps: 30,
    }),
    downloadSampleBlob: async () => new Blob(['fake-mp4-2'], { type: 'video/mp4' }),
    createObjectURL: h.createObjectURL,
    revokeObjectURL: h.revokeObjectURL,
    generateThumbnail: async () => ({
      thumbnailUrl: 'data:image/jpeg;base64,samplethumb',
      width: 1280,
      height: 720,
      duration: 6,
    }),
    analyzeAudio: async () => ({ waveform: [0.3, 0.7], beatMarkers: [1.0] }),
    saveLocalMedia: async (projectId, asset, blob) => {
      h.persistedDb.set(asset.id, { projectId, asset, blob });
    },
    commitAsset: (asset, blob) => {
      h.committedAssets.unshift(asset);
      h.committedBlobs[asset.id] = blob;
    },
    showToast: (type, message) => h.toasts.push({ type, message }),
  });

  assert.ok(okSample);
  assert.equal(okSample.id, 'srv_sample_2');
  assert.ok(h.activeUrls.has(okSample.objectUrl!));
  assert.equal(h.persistedDb.has('srv_sample_2'), true);
});

test('Cloud upload fallback and BlobUrlOwnershipTracker non-blob / dedup safety are preserved', async () => {
  // Verify tracker ignores data: URLs, avoids double revocation, and respects transferOwnership
  const revoked: string[] = [];
  const tracker = new BlobUrlOwnershipTracker((u) => revoked.push(u));
  tracker.track('data:image/jpeg;base64,abc');
  tracker.track('blob:https://test/1');
  tracker.track('blob:https://test/1'); // duplicate
  tracker.track('blob:https://test/2');
  tracker.revokeUnowned();
  tracker.revokeUnowned(); // second call must be a no-op
  assert.deepEqual(revoked, ['blob:https://test/1', 'blob:https://test/2']);

  // Verify safeRevokeAssetBlobUrls skips non-blob URLs and excludes protected URLs
  const revokedAssetUrls: string[] = [];
  safeRevokeAssetBlobUrls(
    {
      objectUrl: 'blob:https://test/keep',
      proxyObjectUrl: 'blob:https://test/old-proxy',
      thumbnailUrl: 'data:image/jpeg;base64,not-a-blob',
    },
    (u) => revokedAssetUrls.push(u),
    ['blob:https://test/keep']
  );
  assert.deepEqual(revokedAssetUrls, ['blob:https://test/old-proxy']);

  // Verify CloudQuotaExceededError in cloud mode falls back locally without discarding asset or revoking URL
  const h = createMockHarness();
  const file = makeFile('cloud-fallback.mp4', 'video/mp4');
  const res = await runImportMediaFilesWorkflow(
    h.baseImportDeps([file], {
      getActiveMode: () => 'cloud',
      uploadToCloud: async () => {
        throw new CloudQuotaExceededError('Free cloud upload limit reached.');
      },
    })
  );
  assert.equal(h.isImporting, false);
  assert.equal(res.importedIds.length, 1);
  assert.equal(res.failed.length, 0);
  assert.equal(h.committedAssets.length, 1);
  assert.equal(h.persistedDb.size, 1);
  assert.ok(h.activeUrls.has(res.importedAssets[0].objectUrl!));
  assert.equal(h.revokedUrls.length, 0);
});

test('Empty voiceover blob and mid-import project switch abort cleanly without committing or leaking URLs', async () => {
  let importCalled = false;
  let timelineCalled = false;
  const emptyVoiceover = await runImportRecordedAudioWorkflow({
    blob: new Blob([], { type: 'audio/webm' }),
    name: 'Empty.webm',
    importFiles: async () => {
      importCalled = true;
      return { importedIds: [], importedAssets: [], failed: [] };
    },
    addMediaToTimeline: () => {
      timelineCalled = true;
    },
    getPlayheadTime: () => 1,
  });
  assert.equal(emptyVoiceover, null);
  assert.equal(importCalled, false);
  assert.equal(timelineCalled, false);

  const h = createMockHarness();
  let activeProjectId = 'proj_a';
  const switchedResult = await runImportMediaFilesWorkflow(
    h.baseImportDeps([makeFile('switched.mp4', 'video/mp4')], {
      getProjectId: () => activeProjectId,
      generateThumbnail: async () => {
        activeProjectId = 'proj_b';
        return { thumbnailUrl: h.createObjectURL(), width: 1280, height: 720, duration: 5 };
      },
    })
  );
  assert.equal(h.isImporting, false);
  assert.equal(switchedResult.importedIds.length, 0);
  assert.equal(switchedResult.failed.length, 1);
  assert.equal(h.committedAssets.length, 0);
  assert.equal(h.persistedDb.size, 0);
  assert.equal(h.revokedUrls.length, 2);
  assert.equal(h.activeUrls.size, 0);
});

test('Cloud proxy blob: URLs are tracked/revoked on import failure and revoked once by safeRevokeAssetBlobUrls', async () => {
  const h = createMockHarness();
  let cloudProxyBlobUrl = '';
  const failedCloudImport = await runImportMediaFilesWorkflow(
    h.baseImportDeps([makeFile('cloud-proxy-fail.mp4', 'video/mp4')], {
      getActiveMode: () => 'cloud',
      uploadToCloud: async () => ({
        serverMediaId: 'srv_1',
        serverUrl: '/api/media/srv_1',
        duration: 5,
        width: 1280,
        height: 720,
        fps: 30,
      }),
      requestCloudProxy: async () => {
        cloudProxyBlobUrl = h.createObjectURL();
        return { proxyUrl: cloudProxyBlobUrl };
      },
      saveLocalMedia: async () => {
        throw new Error('IndexedDB write failed after cloud proxy');
      },
    })
  );

  assert.equal(h.isImporting, false);
  assert.equal(failedCloudImport.importedIds.length, 0);
  assert.equal(failedCloudImport.failed.length, 1);
  assert.ok(cloudProxyBlobUrl.startsWith('blob:'));
  assert.ok(h.revokedUrls.includes(cloudProxyBlobUrl), 'Transient blob: proxyUrl must be revoked on import failure');
  assert.equal(h.activeUrls.size, 0, 'Zero Blob URLs may remain active after failed cloud import');

  const revoked: string[] = [];
  safeRevokeAssetBlobUrls(
    {
      objectUrl: 'blob:https://test/main',
      proxyObjectUrl: 'blob:https://test/proxy-obj',
      proxyUrl: 'blob:https://test/proxy-cloud-blob',
      thumbnailUrl: 'data:image/jpeg;base64,thumb',
    },
    (u) => revoked.push(u),
    ['blob:https://test/proxy-obj']
  );
  assert.deepEqual(revoked, [
    'blob:https://test/main',
    'blob:https://test/proxy-cloud-blob',
  ]);
});


