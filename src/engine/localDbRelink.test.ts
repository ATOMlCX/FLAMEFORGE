/**
 * Genuine Dexie + IndexedDB integration tests for `replaceLocalMediaBlobTransactional`
 * and the post-commit project-switch relink race, backed by `fake-indexeddb/auto`
 * (an in-process W3C IndexedDB implementation in Node — not hand-written Map mocks).
 */
import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  localDb,
  loadLocalProxyBlob,
  loadProjectMediaBlobs,
  RelinkProjectSwitchedError,
  replaceLocalMediaBlobTransactional,
  saveLocalMediaBlob,
  saveLocalProxyBlob,
} from '../storage/localDb';
import { runRelinkMediaAssetWorkflow } from './mediaImportWorkflow';
import type { MediaAsset } from '../types/project';

function makeAsset(overrides: Partial<MediaAsset> & { id: string; name: string }): MediaAsset {
  return {
    type: 'video',
    mimeType: 'video/mp4',
    size: 128,
    duration: 5,
    width: 1280,
    height: 720,
    fps: 30,
    createdAt: 1000,
    ...overrides,
  };
}

async function seedDatabaseFixture() {
  await localDb.mediaBlobs.clear();
  await localDb.proxyBlobs.clear();

  const targetAsset = makeAsset({
    id: 'med_relink_target',
    name: 'OriginalMaster.mp4',
    sourceFingerprint: 'fp_original_1',
    thumbnailUrl: 'data:image/jpeg;base64,origthumb',
  });
  const targetBlob = new Blob(['original-master-video-bytes'], { type: 'video/mp4' });
  const targetProxyBlob = new Blob(['original-proxy-video-bytes'], { type: 'video/webm' });

  const unrelatedAsset = makeAsset({
    id: 'med_unrelated_keep',
    name: 'UnrelatedClip.mp4',
    sourceFingerprint: 'fp_unrelated_2',
    thumbnailUrl: 'data:image/jpeg;base64,unrelatedthumb',
  });
  const unrelatedBlob = new Blob(['unrelated-master-bytes'], { type: 'video/mp4' });
  const unrelatedProxyBlob = new Blob(['unrelated-proxy-bytes'], { type: 'video/webm' });

  const otherProjectAsset = makeAsset({
    id: 'med_project_b_clip',
    name: 'ProjectBClip.mp4',
    sourceFingerprint: 'fp_proj_b',
  });
  const otherProjectBlob = new Blob(['project-b-bytes'], { type: 'video/mp4' });

  await saveLocalMediaBlob('proj_a', targetAsset, targetBlob);
  await saveLocalProxyBlob({
    mediaId: targetAsset.id,
    projectId: 'proj_a',
    sourceFingerprint: 'fp_original_1',
    resolution: '480p',
    source: 'local-transcode',
    mimeType: 'video/webm',
    blob: targetProxyBlob,
    sizeBytes: targetProxyBlob.size,
  });

  await saveLocalMediaBlob('proj_a', unrelatedAsset, unrelatedBlob);
  await saveLocalProxyBlob({
    mediaId: unrelatedAsset.id,
    projectId: 'proj_a',
    sourceFingerprint: 'fp_unrelated_2',
    resolution: '480p',
    source: 'local-transcode',
    mimeType: 'video/webm',
    blob: unrelatedProxyBlob,
    sizeBytes: unrelatedProxyBlob.size,
  });

  await saveLocalMediaBlob('proj_b', otherProjectAsset, otherProjectBlob);

  return {
    targetAsset,
    targetBlob,
    targetProxyBlob,
    unrelatedAsset,
    unrelatedBlob,
    unrelatedProxyBlob,
    otherProjectAsset,
    otherProjectBlob,
  };
}

async function assertUnrelatedUntouched(fx: Awaited<ReturnType<typeof seedDatabaseFixture>>) {
  const unrelatedMedia = await localDb.mediaBlobs.get(fx.unrelatedAsset.id);
  const unrelatedProxy = await loadLocalProxyBlob(fx.unrelatedAsset.id);
  const projBMedia = await localDb.mediaBlobs.get(fx.otherProjectAsset.id);

  assert.ok(unrelatedMedia, 'Unrelated media record must remain in IndexedDB');
  assert.equal(unrelatedMedia.projectId, 'proj_a');
  assert.equal(unrelatedMedia.asset.name, 'UnrelatedClip.mp4');
  assert.equal(await unrelatedMedia.blob.text(), 'unrelated-master-bytes');

  assert.ok(unrelatedProxy, 'Unrelated proxy record must remain in IndexedDB');
  assert.equal(await unrelatedProxy.blob.text(), 'unrelated-proxy-bytes');

  assert.ok(projBMedia, 'Other project media record must remain in IndexedDB');
  assert.equal(projBMedia.projectId, 'proj_b');
  assert.equal(await projBMedia.blob.text(), 'project-b-bytes');
}

test('Dexie + IndexedDB: 1. Project guard fails BEFORE writes -> aborts with zero writes and preserves both records', async () => {
  const fx = await seedDatabaseFixture();
  let mediaWriteAttempted = false;
  let proxyDeleteAttempted = false;

  const onUpdating = () => {
    mediaWriteAttempted = true;
  };
  const onDeleting = () => {
    proxyDeleteAttempted = true;
  };
  localDb.mediaBlobs.hook('updating', onUpdating);
  localDb.proxyBlobs.hook('deleting', onDeleting);

  const replacement = makeAsset({
    id: fx.targetAsset.id,
    name: 'ShouldNotWrite.mp4',
    objectUrl: 'blob:https://frameforge.test/temp-1',
    thumbnailUrl: 'blob:https://frameforge.test/temp-thumb-1',
  });
  const replacementBlob = new Blob(['replacement-bytes-1'], { type: 'video/mp4' });

  try {
    await assert.rejects(
      () => replaceLocalMediaBlobTransactional('proj_a', replacement, replacementBlob, () => false),
      (err: unknown) => err instanceof RelinkProjectSwitchedError
    );
  } finally {
    localDb.mediaBlobs.hook('updating').unsubscribe(onUpdating);
    localDb.proxyBlobs.hook('deleting').unsubscribe(onDeleting);
  }

  assert.equal(mediaWriteAttempted, false, 'mediaBlobs.put must not execute when pre-write guard fails');
  assert.equal(proxyDeleteAttempted, false, 'proxyBlobs.delete must not execute when pre-write guard fails');

  const storedMedia = await localDb.mediaBlobs.get(fx.targetAsset.id);
  const storedProxy = await loadLocalProxyBlob(fx.targetAsset.id);
  assert.equal(storedMedia?.asset.name, 'OriginalMaster.mp4');
  assert.equal(await storedMedia?.blob.text(), 'original-master-video-bytes');
  assert.equal(await storedProxy?.blob.text(), 'original-proxy-video-bytes');
  await assertUnrelatedUntouched(fx);
});

test('Dexie + IndexedDB: 2. Project guard fails AFTER writes -> explicit tx.abort() rolls back BOTH mediaBlobs.put and proxyBlobs.delete', async () => {
  const fx = await seedDatabaseFixture();
  let guardCalls = 0;
  let mediaWriteExecuted = false;
  let proxyDeleteExecuted = false;

  const onUpdating = () => {
    mediaWriteExecuted = true;
  };
  const onDeleting = () => {
    proxyDeleteExecuted = true;
  };
  localDb.mediaBlobs.hook('updating', onUpdating);
  localDb.proxyBlobs.hook('deleting', onDeleting);

  const replacement = makeAsset({
    id: fx.targetAsset.id,
    name: 'AbortedAfterWrites.mp4',
    sourceFingerprint: 'fp_aborted',
  });
  const replacementBlob = new Blob(['aborted-replacement-bytes'], { type: 'video/mp4' });

  try {
    await assert.rejects(
      () =>
        replaceLocalMediaBlobTransactional('proj_a', replacement, replacementBlob, () => {
          guardCalls++;
          // Pass pre-write guard (call 1), fail post-write guard (call 2)
          return guardCalls === 1;
        }),
      (err: unknown) => err instanceof RelinkProjectSwitchedError
    );
  } finally {
    localDb.mediaBlobs.hook('updating').unsubscribe(onUpdating);
    localDb.proxyBlobs.hook('deleting').unsubscribe(onDeleting);
  }

  assert.equal(guardCalls, 2, 'Guard must be checked both before and after DB writes');
  assert.equal(mediaWriteExecuted, true, 'mediaBlobs.put must have run inside the transaction before rollback');
  assert.equal(proxyDeleteExecuted, true, 'proxyBlobs.delete must have run inside the transaction before rollback');

  // Verify in a fresh read transaction that BOTH writes were genuinely rolled back by IndexedDB
  const storedMedia = await localDb.mediaBlobs.get(fx.targetAsset.id);
  const storedProxy = await loadLocalProxyBlob(fx.targetAsset.id);
  assert.ok(storedMedia);
  assert.equal(storedMedia.projectId, 'proj_a');
  assert.equal(storedMedia.asset.name, 'OriginalMaster.mp4');
  assert.equal(await storedMedia.blob.text(), 'original-master-video-bytes');
  assert.ok(storedProxy, 'Deleted proxy must be restored by IndexedDB transaction rollback');
  assert.equal(await storedProxy.blob.text(), 'original-proxy-video-bytes');
  await assertUnrelatedUntouched(fx);
});

test('Dexie + IndexedDB: 3. Database write failure rolls back earlier write atomically and preserves original DB error', async () => {
  const fx = await seedDatabaseFixture();
  const originalDbError = new DOMException('Simulated disk quota exceeded during proxy delete', 'QuotaExceededError');

  const onDeleting = () => {
    throw originalDbError;
  };
  localDb.proxyBlobs.hook('deleting', onDeleting);

  const replacement = makeAsset({
    id: fx.targetAsset.id,
    name: 'FailedMidTransaction.mp4',
  });
  const replacementBlob = new Blob(['failed-mid-tx-bytes'], { type: 'video/mp4' });

  try {
    await assert.rejects(
      () => replaceLocalMediaBlobTransactional('proj_a', replacement, replacementBlob, () => true),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Simulated disk quota exceeded during proxy delete/);
        assert.equal(err instanceof RelinkProjectSwitchedError, false);
        return true;
      }
    );
  } finally {
    localDb.proxyBlobs.hook('deleting').unsubscribe(onDeleting);
  }

  // mediaBlobs.put ran BEFORE proxyBlobs.delete threw -> IndexedDB must have rolled it back
  const storedMedia = await localDb.mediaBlobs.get(fx.targetAsset.id);
  const storedProxy = await loadLocalProxyBlob(fx.targetAsset.id);
  assert.equal(storedMedia?.asset.name, 'OriginalMaster.mp4');
  assert.equal(await storedMedia?.blob.text(), 'original-master-video-bytes');
  assert.equal(await storedProxy?.blob.text(), 'original-proxy-video-bytes');
  await assertUnrelatedUntouched(fx);
});

test('Dexie + IndexedDB: 3b. First-write failure (mediaBlobs.put) preserves original DB error and leaves proxyBlobs intact', async () => {
  const fx = await seedDatabaseFixture();
  const originalWriteError = new DOMException('Simulated disk full during mediaBlobs.put', 'QuotaExceededError');

  const onUpdating = () => {
    throw originalWriteError;
  };
  localDb.mediaBlobs.hook('updating', onUpdating);

  const replacement = makeAsset({
    id: fx.targetAsset.id,
    name: 'FailedFirstWrite.mp4',
  });
  const replacementBlob = new Blob(['failed-first-write-bytes'], { type: 'video/mp4' });

  try {
    await assert.rejects(
      () => replaceLocalMediaBlobTransactional('proj_a', replacement, replacementBlob, () => true),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Simulated disk full during mediaBlobs\.put/);
        assert.equal(err instanceof RelinkProjectSwitchedError, false);
        return true;
      }
    );
  } finally {
    localDb.mediaBlobs.hook('updating').unsubscribe(onUpdating);
  }

  const storedMedia = await localDb.mediaBlobs.get(fx.targetAsset.id);
  const storedProxy = await loadLocalProxyBlob(fx.targetAsset.id);
  assert.equal(storedMedia?.asset.name, 'OriginalMaster.mp4');
  assert.equal(await storedMedia?.blob.text(), 'original-master-video-bytes');
  assert.equal(await storedProxy?.blob.text(), 'original-proxy-video-bytes');
  await assertUnrelatedUntouched(fx);
});

test('Dexie + IndexedDB: 4. Successful relink persists sanitized media, deletes stale proxy atomically, and leaves unrelated records intact', async () => {
  const fx = await seedDatabaseFixture();

  const replacement = makeAsset({
    id: fx.targetAsset.id,
    name: 'RelinkedMaster.mp4',
    sourceFingerprint: 'fp_relinked_new',
    objectUrl: 'blob:https://frameforge.test/should-strip-obj',
    proxyObjectUrl: 'blob:https://frameforge.test/should-strip-proxy',
    proxyUrl: 'blob:https://frameforge.test/should-strip-cloud-proxy-blob',
    thumbnailUrl: 'blob:https://frameforge.test/should-strip-thumb',
  });
  const replacementBlob = new Blob(['new-relinked-master-bytes'], { type: 'video/mp4' });

  await replaceLocalMediaBlobTransactional('proj_a', replacement, replacementBlob, () => true);

  const storedMedia = await localDb.mediaBlobs.get(fx.targetAsset.id);
  const storedProxy = await loadLocalProxyBlob(fx.targetAsset.id);

  assert.ok(storedMedia);
  assert.equal(storedMedia.projectId, 'proj_a');
  assert.equal(storedMedia.asset.name, 'RelinkedMaster.mp4');
  assert.equal(await storedMedia.blob.text(), 'new-relinked-master-bytes');
  // Transient runtime Blob URLs must never be persisted to IndexedDB
  assert.equal(storedMedia.asset.objectUrl, undefined);
  assert.equal(storedMedia.asset.proxyObjectUrl, undefined);
  assert.equal(storedMedia.asset.proxyUrl, undefined);
  assert.equal(storedMedia.asset.thumbnailUrl, undefined);
  // Stale cached proxy must be deleted atomically
  assert.equal(storedProxy, null);

  // Non-blob server proxyUrl must still be preserved when saved
  const serverPathAsset = makeAsset({
    id: 'med_server_proxy_path',
    name: 'ServerPathClip.mp4',
    proxyUrl: '/api/media/med_server_proxy_path/proxy',
  });
  await saveLocalMediaBlob('proj_a', serverPathAsset, new Blob(['srv'], { type: 'video/mp4' }));
  const storedServerPath = await localDb.mediaBlobs.get('med_server_proxy_path');
  assert.equal(storedServerPath?.asset.proxyUrl, '/api/media/med_server_proxy_path/proxy');
  await localDb.mediaBlobs.delete('med_server_proxy_path');

  await assertUnrelatedUntouched(fx);
});

test('Dexie + IndexedDB: 5. Post-commit project switch never contaminates new project, reports info (not DB failure), cleans temp URLs, and reopening original project loads updated media', async () => {
  const fx = await seedDatabaseFixture();

  let activeProjectId = 'proj_a';
  let urlSeq = 0;
  const activeUrls = new Set<string>();
  const revokedUrls: string[] = [];
  const createObjectURL = () => {
    const u = `blob:https://frameforge.test/idb_${++urlSeq}`;
    activeUrls.add(u);
    return u;
  };
  const revokeObjectURL = (u: string) => {
    revokedUrls.push(u);
    activeUrls.delete(u);
  };

  // Existing valid URL belonging to project B (active after switch)
  const projBValidUrl = createObjectURL();
  let commitRelinkCalls = 0;
  const toasts: Array<{ type: 'info' | 'success' | 'error'; message: string }> = [];

  const relinkFile = new File(['committed-proj-a-relink-bytes'], 'ProjAUpdated.mp4', {
    type: 'video/mp4',
  });

  const result = await runRelinkMediaAssetWorkflow({
    missingMediaId: fx.targetAsset.id,
    file: relinkFile,
    setImporting: () => {},
    getProjectId: () => activeProjectId,
    classifyMedia: () => 'video',
    createObjectURL,
    revokeObjectURL,
    generateThumbnail: async () => ({
      thumbnailUrl: createObjectURL(),
      width: 1920,
      height: 1080,
      duration: 6.5,
    }),
    analyzeAudio: async () => ({ waveform: [0.3, 0.7], beatMarkers: [1.0] }),
    replaceLocalMediaTransactional: async (projectId, asset, blob, shouldCommit) => {
      // Execute the REAL Dexie transaction through fake-indexeddb
      await replaceLocalMediaBlobTransactional(projectId, asset, blob, shouldCommit);
      // Simulate user switching to proj_b right after IndexedDB commit resolves
      activeProjectId = 'proj_b';
    },
    commitRelink: () => {
      commitRelinkCalls++;
      return undefined;
    },
    showToast: (type, message) => toasts.push({ type, message }),
  });

  // Never inserted into project B's Zustand state
  assert.equal(result, null);
  assert.equal(commitRelinkCalls, 0);

  // Must NOT falsely describe a committed DB write as a failure
  assert.equal(toasts.some((t) => t.type === 'error'), false);
  assert.ok(toasts.some((t) => t.type === 'info' && t.message.includes('Saved relinked')));

  // Temporary relink URLs cleaned up; project B's existing URL remains valid
  assert.equal(revokedUrls.length, 2);
  assert.deepEqual(activeUrls, new Set([projBValidUrl]));

  // Reopening proj_a from IndexedDB loads the updated media cleanly; proj_b is unaffected
  const projAMedia = await loadProjectMediaBlobs('proj_a');
  const reloadedTarget = projAMedia.find((m) => m.asset.id === fx.targetAsset.id);
  assert.ok(reloadedTarget);
  assert.equal(reloadedTarget.asset.name, 'ProjAUpdated.mp4');
  assert.equal(await reloadedTarget.blob.text(), 'committed-proj-a-relink-bytes');
  assert.equal(reloadedTarget.asset.objectUrl, undefined);
  assert.equal(reloadedTarget.asset.thumbnailUrl, undefined);
  assert.equal(await loadLocalProxyBlob(fx.targetAsset.id), null);

  const projBMedia = await loadProjectMediaBlobs('proj_b');
  assert.deepEqual(
    projBMedia.map((m) => m.asset.id),
    ['med_project_b_clip']
  );
  await assertUnrelatedUntouched(fx);

  // Clean up test database
  await localDb.mediaBlobs.clear();
  await localDb.proxyBlobs.clear();
});
