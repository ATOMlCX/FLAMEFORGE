/**
 * Deterministic regression tests for ProxyMediaManager & transcodeLocalEditingProxy:
 * - Abort-aware loadeddata wait, independently abortable drawLoop (backgrounded rAF),
 *   and guaranteed once-per-track MediaStream cleanup on every exit path
 * - Cross-tab writeToken ownership safety & backward compatibility with legacy records
 * - Cloud AbortError non-fallthrough, active superseding, mid-save replacement ordering,
 *   deduplication, cache reuse, asset deletion race, and exact-once Blob URL lifecycle
 * backed by real Dexie + `fake-indexeddb/auto`.
 */
import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deleteLocalMediaBlob,
  deleteLocalProxyBlobIfMatches,
  loadLocalProxyBlob,
  localDb,
  saveLocalMediaBlob,
  saveLocalProject,
  saveLocalProxyBlob,
} from '../storage/localDb';
import {
  ProxyMediaManager,
  proxyMediaManager,
  transcodeLocalEditingProxy,
  type LoadCachedProxyOptions,
  type ProxyMediaManagerDeps,
} from './proxyManager';
import { requestCloudPreviewProxy } from './processingOrchestrator';
import { createProjectBackupPayload } from './projectBackup';
import { useEditorStore } from '../store/editorStore';
import { createInitialProject, type MediaAsset } from '../types/project';
import type { ProxyAssetStatus } from '../types/hybrid';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err?: unknown) => void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeVideoAsset(
  overrides: Partial<MediaAsset> & { id: string; name: string; sourceFingerprint: string }
): MediaAsset {
  return {
    type: 'video',
    mimeType: 'video/mp4',
    size: 16 * 1024 * 1024,
    duration: 6,
    width: 1920,
    height: 1080,
    fps: 30,
    createdAt: 1000,
    ...overrides,
  };
}

function createUrlTracker() {
  let seq = 0;
  const active = new Set<string>();
  const revokeCounts = new Map<string, number>();

  return {
    active,
    revokeCounts,
    createObjectURL: () => {
      const url = `blob:https://frameforge.test/proxy_${++seq}`;
      active.add(url);
      return url;
    },
    revokeObjectURL: (url: string) => {
      active.delete(url);
      revokeCounts.set(url, (revokeCounts.get(url) ?? 0) + 1);
    },
    assertNoDoubleRevocations() {
      for (const [url, count] of revokeCounts.entries()) {
        assert.equal(count, 1, `Expected ${url} to be revoked at most once, got ${count}`);
      }
    },
  };
}

async function seedUnrelatedProxy() {
  await localDb.mediaBlobs.clear();
  await localDb.proxyBlobs.clear();
  const unrelatedBlob = new Blob(['unrelated-proxy-bytes'], { type: 'video/webm' });
  await saveLocalProxyBlob({
    mediaId: 'med_unrelated',
    projectId: 'proj_a',
    sourceFingerprint: 'fp_unrelated',
    resolution: '480p',
    source: 'local-transcode',
    mimeType: 'video/webm',
    blob: unrelatedBlob,
    sizeBytes: unrelatedBlob.size,
  });
}

async function assertUnrelatedProxyIntact() {
  const row = await loadLocalProxyBlob('med_unrelated');
  assert.ok(row, 'Unrelated cached proxy must remain intact');
  assert.equal(row.projectId, 'proj_a');
  assert.equal(row.sourceFingerprint, 'fp_unrelated');
  assert.equal(await row.blob.text(), 'unrelated-proxy-bytes');
}

async function waitForCondition(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for deterministic test condition.');
    }
    await new Promise((r) => setTimeout(r, 5));
  }
}

class TrackedEventTarget extends EventTarget {
  readonly listenerCounts = new Map<string, number>();

  override addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions
  ): void {
    if (listener) {
      this.listenerCounts.set(type, (this.listenerCounts.get(type) ?? 0) + 1);
    }
    super.addEventListener(type, listener, options);
  }

  override removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions
  ): void {
    if (listener) {
      const next = Math.max(0, (this.listenerCounts.get(type) ?? 0) - 1);
      if (next === 0) {
        this.listenerCounts.delete(type);
      } else {
        this.listenerCounts.set(type, next);
      }
    }
    super.removeEventListener(type, listener, options);
  }
}

class FakeMediaStreamTrack {
  readonly kind: 'video' | 'audio';
  stopCount = 0;

  constructor(kind: 'video' | 'audio') {
    this.kind = kind;
  }

  stop(): void {
    this.stopCount += 1;
  }
}

class FakeVideoElement extends TrackedEventTarget {
  src = '';
  muted = false;
  playsInline = false;
  preload = '';
  playbackRate = 1;
  currentTime = 0;
  ended = false;
  readyState = 0;
  pauseCount = 0;
  loadCount = 0;
  onLoadBehavior?: (video: FakeVideoElement) => void;
  onPlayBehavior?: (video: FakeVideoElement) => Promise<void>;

  load(): void {
    this.loadCount += 1;
    if (this.src && this.onLoadBehavior) {
      this.onLoadBehavior(this);
    }
  }

  pause(): void {
    this.pauseCount += 1;
  }

  play(): Promise<void> {
    if (this.onPlayBehavior) {
      return this.onPlayBehavior(this);
    }
    return Promise.resolve();
  }

  removeAttribute(name: string): void {
    if (name === 'src') {
      this.src = '';
    }
  }
}

class FakeMediaRecorder extends TrackedEventTarget {
  static isTypeSupported = (mime: string) => mime.startsWith('video/webm');

  state: 'inactive' | 'recording' = 'inactive';
  mimeType: string;
  ondataavailable: ((ev: { data: Blob }) => void) | null = null;
  stopCallCount = 0;
  emitDataOnStop = true;
  emitStopEvent = true;
  onStopCalled?: () => void;
  outputBytes = 'encoded-local-proxy-bytes';

  constructor(_stream: unknown, opts?: { mimeType?: string }) {
    super();
    this.mimeType = opts?.mimeType || 'video/webm';
  }

  start(): void {
    this.state = 'recording';
  }

  stop(): void {
    if (this.state === 'inactive') return;
    this.stopCallCount += 1;
    this.state = 'inactive';
    this.onStopCalled?.();
    if (!this.emitStopEvent) {
      return;
    }
    if (this.emitDataOnStop && this.ondataavailable) {
      this.ondataavailable({
        data: new Blob([this.outputBytes], { type: this.mimeType }),
      });
    }
    this.dispatchEvent(new Event('stop'));
  }

  triggerError(): void {
    this.state = 'inactive';
    this.dispatchEvent(new Event('error'));
  }
}

interface MediaHarness {
  videos: FakeVideoElement[];
  recorders: FakeMediaRecorder[];
  tracks: FakeMediaStreamTrack[];
  drawCount: () => number;
  pendingRafIds: () => number[];
  cancelledRafIds: number[];
  flushNextRaf: () => boolean;
  flushAllRafs: () => number;
  urlTracker: ReturnType<typeof createUrlTracker>;
  setNextVideoSetup: (setup: (video: FakeVideoElement) => void) => void;
  setNextRecorderSetup: (setup: (recorder: FakeMediaRecorder) => void) => void;
  setThrowOnDraw: (err: Error | null) => void;
  setThrowOnCanvasCreate: (err: Error | null) => void;
  setThrowOnGetContext: (err: Error | null) => void;
  restore: () => void;
}

function installBrowserMediaHarness(): MediaHarness {
  const globals = globalThis as unknown as Record<string, unknown>;
  const origDocument = globals.document;
  const origMediaRecorder = globals.MediaRecorder;
  const origRaf = globals.requestAnimationFrame;
  const origCancelRaf = globals.cancelAnimationFrame;
  const origHtmlMediaElement = globals.HTMLMediaElement;
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;

  const urlTracker = createUrlTracker();
  const videos: FakeVideoElement[] = [];
  const recorders: FakeMediaRecorder[] = [];
  const tracks: FakeMediaStreamTrack[] = [];
  const cancelledRafIds: number[] = [];
  const pendingRafs = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;
  let drawCount = 0;
  let throwOnDraw: Error | null = null;
  let throwOnCanvasCreate: Error | null = null;
  let throwOnGetContext: Error | null = null;
  const videoSetups: Array<(video: FakeVideoElement) => void> = [];
  const recorderSetups: Array<(recorder: FakeMediaRecorder) => void> = [];

  class HarnessMediaRecorder extends FakeMediaRecorder {
    constructor(stream: unknown, opts?: { mimeType?: string }) {
      super(stream, opts);
      recorders.push(this);
      const setup = recorderSetups.shift();
      if (setup) setup(this);
    }
  }

  globals.HTMLMediaElement = { HAVE_CURRENT_DATA: 2 };
  globals.MediaRecorder = HarnessMediaRecorder;
  URL.createObjectURL = urlTracker.createObjectURL;
  URL.revokeObjectURL = urlTracker.revokeObjectURL;

  globals.requestAnimationFrame = (cb: FrameRequestCallback): number => {
    const id = nextRafId++;
    pendingRafs.set(id, cb);
    return id;
  };
  globals.cancelAnimationFrame = (id: number): void => {
    cancelledRafIds.push(id);
    pendingRafs.delete(id);
  };

  globals.document = {
    createElement: (tag: string) => {
      if (tag === 'video') {
        const video = new FakeVideoElement();
        videos.push(video);
        const setup = videoSetups.shift();
        if (setup) setup(video);
        return video;
      }
      if (tag === 'canvas') {
        if (throwOnCanvasCreate) {
          throw throwOnCanvasCreate;
        }
        return {
          width: 0,
          height: 0,
          getContext: (kind: string) => {
            if (throwOnGetContext) {
              throw throwOnGetContext;
            }
            if (kind !== '2d') return null;
            return {
              drawImage: () => {
                if (throwOnDraw) {
                  throw throwOnDraw;
                }
                drawCount += 1;
              },
            };
          },
          captureStream: () => {
            const videoTrack = new FakeMediaStreamTrack('video');
            const audioTrack = new FakeMediaStreamTrack('audio');
            tracks.push(videoTrack, audioTrack);
            return {
              getTracks: () => [videoTrack, audioTrack],
            };
          },
        };
      }
      throw new Error(`Unexpected element tag: ${tag}`);
    },
  };

  return {
    videos,
    recorders,
    tracks,
    drawCount: () => drawCount,
    pendingRafIds: () => Array.from(pendingRafs.keys()),
    cancelledRafIds,
    flushNextRaf: () => {
      const first = pendingRafs.entries().next();
      if (first.done) return false;
      const [id, cb] = first.value;
      pendingRafs.delete(id);
      cb(performance.now());
      return true;
    },
    flushAllRafs: () => {
      let ran = 0;
      while (pendingRafs.size > 0) {
        const first = pendingRafs.entries().next();
        if (first.done) break;
        const [id, cb] = first.value;
        pendingRafs.delete(id);
        cb(performance.now());
        ran += 1;
      }
      return ran;
    },
    urlTracker,
    setNextVideoSetup: (setup) => {
      videoSetups.push(setup);
    },
    setNextRecorderSetup: (setup) => {
      recorderSetups.push(setup);
    },
    setThrowOnDraw: (err) => {
      throwOnDraw = err;
    },
    setThrowOnCanvasCreate: (err) => {
      throwOnCanvasCreate = err;
    },
    setThrowOnGetContext: (err) => {
      throwOnGetContext = err;
    },
    restore: () => {
      globals.document = origDocument;
      globals.MediaRecorder = origMediaRecorder;
      globals.requestAnimationFrame = origRaf;
      globals.cancelAnimationFrame = origCancelRaf;
      globals.HTMLMediaElement = origHtmlMediaElement;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    },
  };
}

// ============================================================================
// A. Abort while waiting for video.onloadeddata
// ============================================================================
test('A. Abort while waiting for video.onloadeddata settles promptly, cleans listeners, and lets replacement job run (also handles already-ready video)', async () => {
  await seedUnrelatedProxy();
  const harness = installBrowserMediaHarness();
  try {
    const video1LoadCalled = createDeferred<void>();
    const job2Done = createDeferred<void>();

    // Video 1: never fires loadeddata or error
    harness.setNextVideoSetup((video) => {
      video.onLoadBehavior = () => {
        video1LoadCalled.resolve();
      };
    });

    // Video 2: already ready before listener registration (readyState >= HAVE_CURRENT_DATA)
    // and ends immediately so transcode finishes cleanly
    harness.setNextVideoSetup((video) => {
      video.readyState = 2;
      video.onPlayBehavior = async (v) => {
        v.ended = true;
      };
    });
    harness.setNextRecorderSetup((recorder) => {
      recorder.outputBytes = 'replacement-after-loadeddata-abort';
    });

    const manager = new ProxyMediaManager({
      createObjectURL: harness.urlTracker.createObjectURL,
      revokeObjectURL: harness.urlTracker.revokeObjectURL,
      canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
      // Intentionally use REAL transcodeLocalEditingProxy
    });

    const job1Statuses: ProxyAssetStatus[] = [];
    const job1Ready: string[] = [];
    const job2Ready: Array<{ url: string; fp: string }> = [];

    manager.enqueue({
      projectId: 'proj_a',
      asset: makeVideoAsset({
        id: 'med_load_hang',
        name: 'SlowDecode.mp4',
        sourceFingerprint: 'fp_load_hang_v1',
      }),
      sourceBlob: new Blob(['slow-src'], { type: 'video/mp4' }),
      targetResolution: '480p',
      preferCloudProxy: false,
      onStatus: (s) => job1Statuses.push(s),
      onReady: (url) => job1Ready.push(url),
    });

    await video1LoadCalled.promise;
    const video1 = harness.videos[0];
    assert.equal(video1.listenerCounts.get('loadeddata'), 1, 'loadeddata listener should be active while waiting');
    assert.equal(video1.listenerCounts.get('error'), 1, 'error listener should be active while waiting');

    // Abort job 1 while loadeddata is permanently pending, and immediately enqueue replacement
    manager.cancelMedia('med_load_hang');
    manager.enqueue({
      projectId: 'proj_a',
      asset: makeVideoAsset({
        id: 'med_load_hang',
        name: 'FastReplacement.mp4',
        sourceFingerprint: 'fp_load_fast_v2',
      }),
      sourceBlob: new Blob(['fast-src'], { type: 'video/mp4' }),
      targetResolution: '480p',
      preferCloudProxy: false,
      onStatus: () => {},
      onReady: (url, _res, fp) => {
        job2Ready.push({ url, fp });
        job2Done.resolve();
      },
    });

    await job2Done.promise;

    assert.equal(job1Ready.length, 0, 'Aborted job 1 must never emit onReady');
    assert.equal(
      job1Statuses.some((s) => s.state === 'error' || s.state === 'ready'),
      false,
      'Aborted job 1 must not emit error or ready'
    );
    assert.equal(video1.listenerCounts.size, 0, 'All event listeners on video 1 must be removed on abort');

    // Video 2 was already ready (readyState === 2) so load() was NOT called to reset it before teardown
    const video2 = harness.videos[1];
    assert.equal(video2.loadCount, 1, 'Already-ready video should only call load() during finally teardown, not pre-play');
    assert.equal(video2.listenerCounts.size, 0, 'All event listeners on video 2 must be removed on completion');

    assert.equal(job2Ready.length, 1);
    assert.equal(job2Ready[0].fp, 'fp_load_fast_v2');

    const stored = await loadLocalProxyBlob('med_load_hang');
    assert.ok(stored);
    assert.equal(stored.sourceFingerprint, 'fp_load_fast_v2');
    assert.equal(await stored.blob.text(), 'replacement-after-loadeddata-abort');
    assert.ok(stored.writeToken, 'Persisted proxy record must store a writeToken');

    harness.urlTracker.assertNoDoubleRevocations();
    await assertUnrelatedProxyIntact();
  } finally {
    harness.restore();
  }
});

// ============================================================================
// B. Abort during drawLoop (backgrounded tab / rAF never fires again)
// ============================================================================
test('B. Abort during drawLoop settles immediately without another requestAnimationFrame, cancels rAF, and prevents further draws', async () => {
  const harness = installBrowserMediaHarness();
  try {
    harness.setNextVideoSetup((video) => {
      video.onLoadBehavior = (v) => {
        queueMicrotask(() => {
          v.readyState = 2;
          v.dispatchEvent(new Event('loadeddata'));
        });
      };
    });

    const abort = new AbortController();
    const progressValues: number[] = [];
    const asset = makeVideoAsset({
      id: 'med_bg_tab',
      name: 'BackgroundTab.mp4',
      sourceFingerprint: 'fp_bg_tab',
      duration: 6,
    });

    const transcodePromise = transcodeLocalEditingProxy(
      new Blob(['src-video'], { type: 'video/mp4' }),
      asset,
      '480p',
      abort.signal,
      (pct) => progressValues.push(pct)
    );

    // Wait until drawLoop has scheduled its first requestAnimationFrame
    await waitForCondition(() => harness.pendingRafIds().length === 1);

    // Run 1 animation frame so drawImage executes once and schedules rAF #2
    harness.videos[0].currentTime = 1.5;
    assert.equal(harness.flushNextRaf(), true);
    assert.equal(harness.drawCount(), 1);
    assert.equal(progressValues.length, 1);

    // Now simulate tab being backgrounded: rAF #2 is pending and will NEVER fire
    const pendingBeforeAbort = harness.pendingRafIds();
    assert.equal(pendingBeforeAbort.length, 1);
    const pendingRafId = pendingBeforeAbort[0];

    // Abort WITHOUT ever running another requestAnimationFrame
    abort.abort();

    await assert.rejects(
      transcodePromise,
      (err: unknown) => err instanceof DOMException && err.name === 'AbortError',
      'drawLoop must settle promptly with AbortError even when rAF never fires again'
    );

    assert.ok(
      harness.cancelledRafIds.includes(pendingRafId),
      'Outstanding animation frame handle must be cancelled on abort'
    );
    assert.equal(harness.pendingRafIds().length, 0, 'No pending rAF handles may remain');
    assert.equal(harness.drawCount(), 1, 'No additional frame draws may occur after abort');
    assert.equal(harness.videos[0].listenerCounts.size, 0, 'Video listeners must be cleaned up');
    assert.equal(harness.recorders[0].listenerCounts.size, 0, 'Recorder listeners must be cleaned up');
    assert.equal(harness.tracks.length, 2);
    for (const track of harness.tracks) {
      assert.equal(track.stopCount, 1, `Track (${track.kind}) must be stopped exactly once`);
    }
    assert.equal(harness.urlTracker.active.size, 0, 'Source Blob URL must be revoked');
    harness.urlTracker.assertNoDoubleRevocations();
  } finally {
    harness.restore();
  }
});

// ============================================================================
// C. Stream track cleanup on abort during video.play(), play() rejection,
//    MediaRecorder error, unexpected draw exception, and normal completion
// ============================================================================
test('C. MediaStream tracks are stopped exactly once on every exit path (abort during play, play rejection, recorder error, draw error, normal completion)', async () => {
  const harness = installBrowserMediaHarness();
  try {
    const baseAsset = makeVideoAsset({
      id: 'med_stream_cleanup',
      name: 'StreamCleanup.mp4',
      sourceFingerprint: 'fp_stream',
      duration: 4,
    });

    // 1. Abort during video.play(), followed by video.play() rejecting
    const playDeferred = createDeferred<void>();
    harness.setNextVideoSetup((video) => {
      video.readyState = 2;
      video.onPlayBehavior = () => playDeferred.promise;
    });

    const abort1 = new AbortController();
    const p1 = transcodeLocalEditingProxy(
      new Blob(['src1']),
      baseAsset,
      '480p',
      abort1.signal,
      () => {}
    );
    await waitForCondition(() => harness.tracks.length === 2);
    const tracks1 = harness.tracks.slice(0, 2);

    abort1.abort();
    playDeferred.reject(new Error('play() interrupted by pause()'));

    await assert.rejects(p1, (err: unknown) => err instanceof DOMException && err.name === 'AbortError');
    for (const t of tracks1) {
      assert.equal(t.stopCount, 1, `Abort during play(): ${t.kind} track must be stopped exactly once`);
    }

    // 2. Unaborted video.play() rejection (e.g. autoplay policy)
    harness.setNextVideoSetup((video) => {
      video.readyState = 2;
      video.onPlayBehavior = () => Promise.reject(new Error('Autoplay blocked'));
    });

    await assert.rejects(
      transcodeLocalEditingProxy(
        new Blob(['src2']),
        baseAsset,
        '480p',
        new AbortController().signal,
        () => {}
      ),
      /Autoplay blocked/
    );
    const tracks2 = harness.tracks.slice(2, 4);
    assert.equal(tracks2.length, 2);
    for (const t of tracks2) {
      assert.equal(t.stopCount, 1, `play() rejection: ${t.kind} track must be stopped exactly once`);
    }

    // 3. MediaRecorder error during drawLoop
    harness.setNextVideoSetup((video) => {
      video.readyState = 2;
    });
    const p3 = transcodeLocalEditingProxy(
      new Blob(['src3']),
      baseAsset,
      '480p',
      new AbortController().signal,
      () => {}
    );
    await waitForCondition(() => harness.pendingRafIds().length === 1);
    const recorder3 = harness.recorders[harness.recorders.length - 1];
    recorder3.triggerError();

    await assert.rejects(p3, /Local proxy recorder encountered an error/);
    const tracks3 = harness.tracks.slice(4, 6);
    assert.equal(tracks3.length, 2);
    for (const t of tracks3) {
      assert.equal(t.stopCount, 1, `MediaRecorder error: ${t.kind} track must be stopped exactly once`);
    }

    // 4. Unexpected exception thrown inside drawImage
    harness.setNextVideoSetup((video) => {
      video.readyState = 2;
    });
    harness.setThrowOnDraw(new Error('GPU context lost'));
    const p4 = transcodeLocalEditingProxy(
      new Blob(['src4']),
      baseAsset,
      '480p',
      new AbortController().signal,
      () => {}
    );
    await waitForCondition(() => harness.pendingRafIds().length === 1);
    harness.flushNextRaf();
    harness.setThrowOnDraw(null);

    await assert.rejects(p4, /GPU context lost/);
    const tracks4 = harness.tracks.slice(6, 8);
    assert.equal(tracks4.length, 2);
    for (const t of tracks4) {
      assert.equal(t.stopCount, 1, `Unexpected draw exception: ${t.kind} track must be stopped exactly once`);
    }

    // 5. Normal completion
    harness.setNextVideoSetup((video) => {
      video.readyState = 2;
    });
    const p5 = transcodeLocalEditingProxy(
      new Blob(['src5']),
      baseAsset,
      '480p',
      new AbortController().signal,
      () => {}
    );
    await waitForCondition(() => harness.pendingRafIds().length === 1);
    const video5 = harness.videos[harness.videos.length - 1];
    video5.currentTime = 4;
    harness.flushNextRaf();

    const result5 = await p5;
    assert.equal(await result5.blob.text(), 'encoded-local-proxy-bytes');
    const tracks5 = harness.tracks.slice(8, 10);
    assert.equal(tracks5.length, 2);
    for (const t of tracks5) {
      assert.equal(t.stopCount, 1, `Normal completion: ${t.kind} track must be stopped exactly once`);
    }

    assert.equal(harness.urlTracker.active.size, 0, 'Every source Blob URL must be revoked');
    harness.urlTracker.assertNoDoubleRevocations();
  } finally {
    harness.restore();
  }
});

// ============================================================================
// D. Cross-tab ownership: Tab A never started saving -> never deletes Tab B's row
// ============================================================================
test('D. Cross-tab ownership: cancelled Tab A job that never saved cannot delete Tab B proxy with identical mediaId/projectId/sourceFingerprint', async () => {
  await seedUnrelatedProxy();
  const urls = createUrlTracker();

  const tabATranscodeEntered = createDeferred<void>();
  const tabATranscodeRelease = createDeferred<void>();
  let tabADeleteAttemptCount = 0;

  const managerTabA = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    transcodeLocalProxy: async (_blob, _asset, _res, signal) => {
      tabATranscodeEntered.resolve();
      await tabATranscodeRelease.promise;
      if (signal.aborted) {
        throw new DOMException('Proxy cancelled', 'AbortError');
      }
      return { blob: new Blob(['tabA-never-saved']), mimeType: 'video/webm' };
    },
    deleteLocalProxyBlobIfMatches: async (mediaId, projectId, fp, token) => {
      tabADeleteAttemptCount += 1;
      return deleteLocalProxyBlobIfMatches(mediaId, projectId, fp, token);
    },
  });

  managerTabA.enqueue({
    projectId: 'proj_shared',
    asset: makeVideoAsset({
      id: 'med_cross_tab',
      name: 'SharedClip.mp4',
      sourceFingerprint: 'fp_identical_123',
    }),
    sourceBlob: new Blob(['src'], { type: 'video/mp4' }),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: () => {},
  });

  // Tab A is actively transcoding and has NOT started saveLocalProxyBlob
  await tabATranscodeEntered.promise;

  // Tab B finishes and saves a valid proxy with the EXACT SAME mediaId, projectId, and sourceFingerprint
  const tabBBlob = new Blob(['valid-tab-b-proxy-bytes'], { type: 'video/webm' });
  await saveLocalProxyBlob({
    mediaId: 'med_cross_tab',
    projectId: 'proj_shared',
    sourceFingerprint: 'fp_identical_123',
    resolution: '480p',
    source: 'local-transcode',
    mimeType: 'video/webm',
    blob: tabBBlob,
    sizeBytes: tabBBlob.size,
  });

  // Now Tab A is cancelled and throws AbortError from transcodeLocalProxy
  managerTabA.cancelMedia('med_cross_tab');
  tabATranscodeRelease.resolve();
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(
    tabADeleteAttemptCount,
    0,
    'Cancelled job that never started saving must NEVER run saved-record cleanup'
  );
  const stored = await loadLocalProxyBlob('med_cross_tab');
  assert.ok(stored, 'Tab B valid proxy must remain intact in IndexedDB');
  assert.equal(await stored.blob.text(), 'valid-tab-b-proxy-bytes');
  await assertUnrelatedProxyIntact();
});

// ============================================================================
// E. Pending save ownership: waits for pending save to settle and deletes own row
// ============================================================================
test('E. Pending save ownership: cancelling Tab A while save is pending waits for save to settle and deletes only Tab A record', async () => {
  await seedUnrelatedProxy();
  const urls = createUrlTracker();

  const saveStarted = createDeferred<void>();
  const allowSaveToCommit = createDeferred<void>();
  const cleanupFinished = createDeferred<boolean>();
  let observedSaveToken: string | undefined;
  let observedCleanupToken: string | undefined;

  const managerTabA = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    transcodeLocalProxy: async () => ({
      blob: new Blob(['tabA-pending-proxy']),
      mimeType: 'video/webm',
    }),
    saveLocalProxyBlob: async (record) => {
      observedSaveToken = record.writeToken;
      saveStarted.resolve();
      await allowSaveToCommit.promise;
      await saveLocalProxyBlob(record);
    },
    deleteLocalProxyBlobIfMatches: async (mediaId, projectId, fp, token) => {
      observedCleanupToken = token;
      const deleted = await deleteLocalProxyBlobIfMatches(mediaId, projectId, fp, token);
      cleanupFinished.resolve(deleted);
      return deleted;
    },
  });

  let readyCalls = 0;
  managerTabA.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_pending_own',
      name: 'PendingOwn.mp4',
      sourceFingerprint: 'fp_pending_own',
    }),
    sourceBlob: new Blob(['src']),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: () => {
      readyCalls += 1;
    },
  });

  await saveStarted.promise;
  assert.ok(observedSaveToken, 'ProxyMediaManager must assign a writeToken before saving');

  // Cancel while Tab A's save is still pending
  managerTabA.cancelMedia('med_pending_own');
  // Cleanup must NOT have run yet before the pending save settles
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(observedCleanupToken, undefined, 'Cleanup must wait for pending save to settle');

  // Now allow Tab A's save to finish
  allowSaveToCommit.resolve();
  const deleted = await cleanupFinished.promise;

  assert.equal(deleted, true, 'Cleanup must delete Tab A own record');
  assert.equal(observedCleanupToken, observedSaveToken, 'Cleanup must target the exact writeToken of Tab A');
  assert.equal(readyCalls, 0);
  assert.equal(await loadLocalProxyBlob('med_pending_own'), null);
  await assertUnrelatedProxyIntact();
});

// ============================================================================
// F. Replacement write protection (identical projectId & sourceFingerprint)
//    + legacy record compatibility (writeToken === undefined)
// ============================================================================
test('F. Replacement write protection: Tab B replacing Tab A row with identical projectId and sourceFingerprint is preserved; legacy records remain compatible', async () => {
  await seedUnrelatedProxy();
  const urls = createUrlTracker();

  const tabASaveCommitted = createDeferred<void>();
  const tabASaveRelease = createDeferred<void>();
  const tabACleanupDone = createDeferred<boolean>();
  let tabAToken: string | undefined;

  const managerTabA = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    transcodeLocalProxy: async () => ({
      blob: new Blob(['tabA-stale-bytes'], { type: 'video/webm' }),
      mimeType: 'video/webm',
    }),
    saveLocalProxyBlob: async (record) => {
      tabAToken = record.writeToken;
      await saveLocalProxyBlob(record);
      tabASaveCommitted.resolve();
      await tabASaveRelease.promise;
    },
    deleteLocalProxyBlobIfMatches: async (mediaId, projectId, fp, token) => {
      const deleted = await deleteLocalProxyBlobIfMatches(mediaId, projectId, fp, token);
      tabACleanupDone.resolve(deleted);
      return deleted;
    },
  });

  managerTabA.enqueue({
    projectId: 'proj_shared',
    asset: makeVideoAsset({
      id: 'med_same_fp_race',
      name: 'SameClip.mp4',
      sourceFingerprint: 'fp_exact_match',
    }),
    sourceBlob: new Blob(['src']),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: () => {},
  });

  await tabASaveCommitted.promise;
  assert.ok(tabAToken);
  managerTabA.cancelMedia('med_same_fp_race');

  // Before Tab A's cleanup runs, Tab B writes a replacement with the EXACT SAME
  // mediaId, projectId, and sourceFingerprint!
  const tabBBlob = new Blob(['tabB-newer-identical-fp-bytes'], { type: 'video/webm' });
  await saveLocalProxyBlob({
    mediaId: 'med_same_fp_race',
    projectId: 'proj_shared',
    sourceFingerprint: 'fp_exact_match',
    resolution: '480p',
    source: 'local-transcode',
    mimeType: 'video/webm',
    blob: tabBBlob,
    sizeBytes: tabBBlob.size,
  });
  const tabBRowBeforeCleanup = await loadLocalProxyBlob('med_same_fp_race');
  assert.ok(tabBRowBeforeCleanup?.writeToken);
  assert.notEqual(tabBRowBeforeCleanup.writeToken, tabAToken);

  // Allow Tab A's save promise to settle so its cleanup executes
  tabASaveRelease.resolve();
  const deletedByTabA = await tabACleanupDone.promise;

  assert.equal(
    deletedByTabA,
    false,
    'Tab A cleanup must NOT delete Tab B replacement even when projectId and sourceFingerprint match'
  );
  const storedAfter = await loadLocalProxyBlob('med_same_fp_race');
  assert.ok(storedAfter, 'Tab B replacement record must remain in IndexedDB');
  assert.equal(storedAfter.writeToken, tabBRowBeforeCleanup.writeToken);
  assert.equal(await storedAfter.blob.text(), 'tabB-newer-identical-fp-bytes');

  // Legacy compatibility: pre-existing record without writeToken loads cleanly
  // and cannot be deleted by a cancelled job with a writeToken
  await localDb.proxyBlobs.put({
    mediaId: 'med_legacy_row',
    projectId: 'proj_shared',
    sourceFingerprint: 'fp_legacy_ok',
    resolution: '480p',
    source: 'local-transcode',
    mimeType: 'video/webm',
    blob: new Blob(['legacy-cached-proxy'], { type: 'video/webm' }),
    sizeBytes: 19,
    updatedAt: 500,
  });

  const legacyDeletedByToken = await deleteLocalProxyBlobIfMatches(
    'med_legacy_row',
    'proj_shared',
    'fp_legacy_ok',
    'pw_some_cancelled_job'
  );
  assert.equal(legacyDeletedByToken, false, 'Cancelled job token must not delete legacy record');

  const restored = await managerTabA.restoreCachedProxy(
    makeVideoAsset({
      id: 'med_legacy_row',
      name: 'Legacy.mp4',
      sourceFingerprint: 'fp_legacy_ok',
    }),
    { projectId: 'proj_shared' }
  );
  assert.ok(restored, 'Legacy cached proxy without writeToken must still restore cleanly');
  assert.equal(restored.status.state, 'ready');
  managerTabA.revokeProxyUrl('med_legacy_row');
  urls.assertNoDoubleRevocations();
  await assertUnrelatedProxyIntact();
});

// ============================================================================
// G. Cloud cancellation when fetchFn throws AbortError
// ============================================================================
test('G. Cloud cancellation: fetchFn throwing AbortError does not fall back to local transcode, emits no error/ready, and revokes transient cloud blob URL once', async () => {
  await seedUnrelatedProxy();
  const urls = createUrlTracker();

  const fetchEntered = createDeferred<void>();
  let localFallbackCalled = false;
  let deleteCalled = false;
  let transientCloudUrl = '';

  const manager = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    requestCloudPreviewProxy: async () => {
      transientCloudUrl = urls.createObjectURL();
      return { proxyUrl: transientCloudUrl, width: 854, height: 480, size: 128 };
    },
    fetchFn: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      fetchEntered.resolve();
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
          return;
        }
        signal?.addEventListener(
          'abort',
          () => reject(new DOMException('The operation was aborted.', 'AbortError')),
          { once: true }
        );
      });
    }) as ProxyMediaManagerDeps['fetchFn'],
    transcodeLocalProxy: async () => {
      localFallbackCalled = true;
      return { blob: new Blob(['must-not-run']), mimeType: 'video/webm' };
    },
    deleteLocalProxyBlobIfMatches: async (mediaId, projectId, fp, token) => {
      deleteCalled = true;
      return deleteLocalProxyBlobIfMatches(mediaId, projectId, fp, token);
    },
  });

  const statuses: ProxyAssetStatus[] = [];
  let readyCalls = 0;

  manager.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_cloud_fetch_abort',
      name: 'CloudAbort.mp4',
      serverMediaId: 'srv_cloud_abort',
      sourceFingerprint: 'fp_cloud_abort',
    }),
    sourceBlob: new Blob(['src']),
    targetResolution: '480p',
    preferCloudProxy: true,
    onStatus: (s) => statuses.push(s),
    onReady: () => {
      readyCalls += 1;
    },
  });

  await fetchEntered.promise;
  manager.cancelMedia('med_cloud_fetch_abort');
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(localFallbackCalled, false, 'AbortError in fetchFn must never fall back to local transcoding');
  assert.equal(readyCalls, 0, 'Aborted cloud job must not fire onReady');
  assert.equal(
    statuses.some((s) => s.state === 'error' || s.state === 'ready'),
    false,
    'Aborted cloud job must not emit error or ready status'
  );
  assert.equal(deleteCalled, false, 'Aborted cloud job that never started saving must not run cleanup');
  assert.equal(urls.revokeCounts.get(transientCloudUrl), 1, 'Transient cloud blob URL must be revoked once');
  assert.equal(urls.active.size, 0);
  urls.assertNoDoubleRevocations();
  await assertUnrelatedProxyIntact();
});

// ============================================================================
// H. Active superseding without calling cancelMedia() first
// ============================================================================
test('H. Active superseding: enqueuing a newer sourceFingerprint while active aborts old job and runs replacement sequentially', async () => {
  await seedUnrelatedProxy();
  const urls = createUrlTracker();

  let activeConcurrency = 0;
  let maxConcurrency = 0;
  const started: string[] = [];
  let oldSignalAborted = false;

  const oldStarted = createDeferred<void>();
  const oldRelease = createDeferred<void>();
  const newDone = createDeferred<void>();

  const manager = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    transcodeLocalProxy: async (_blob, asset, _res, signal) => {
      activeConcurrency += 1;
      maxConcurrency = Math.max(maxConcurrency, activeConcurrency);
      const fp = asset.sourceFingerprint || '';
      started.push(fp);
      try {
        if (fp === 'fp_active_v1') {
          signal.addEventListener('abort', () => {
            oldSignalAborted = true;
          });
          oldStarted.resolve();
          await oldRelease.promise;
          if (signal.aborted) {
            throw new DOMException('Superseded', 'AbortError');
          }
          return { blob: new Blob(['v1-bytes']), mimeType: 'video/webm' };
        }
        assert.equal(signal.aborted, false, 'Superseding job signal must not be aborted');
        return { blob: new Blob(['v2-superseded-bytes']), mimeType: 'video/webm' };
      } finally {
        activeConcurrency -= 1;
      }
    },
  });

  const oldStatuses: ProxyAssetStatus[] = [];
  let oldReady = 0;
  const newReady: string[] = [];

  manager.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_supersede',
      name: 'ClipV1.mp4',
      sourceFingerprint: 'fp_active_v1',
    }),
    sourceBlob: new Blob(['v1']),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: (s) => oldStatuses.push(s),
    onReady: () => {
      oldReady += 1;
    },
  });

  await oldStarted.promise;

  // Enqueue replacement WITHOUT calling cancelMedia() first
  manager.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_supersede',
      name: 'ClipV2.mp4',
      sourceFingerprint: 'fp_active_v2',
    }),
    sourceBlob: new Blob(['v2']),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: (_url, _res, fp) => {
      newReady.push(fp);
      newDone.resolve();
    },
  });

  assert.equal(oldSignalAborted, true, 'Enqueuing newer sourceFingerprint must abort the active older job');
  assert.deepEqual(started, ['fp_active_v1'], 'Replacement job must wait until old active job unwinds');

  oldRelease.resolve();
  await newDone.promise;

  assert.equal(maxConcurrency, 1, 'Jobs for the same mediaId must execute strictly sequentially');
  assert.deepEqual(started, ['fp_active_v1', 'fp_active_v2']);
  assert.equal(oldReady, 0);
  assert.equal(oldStatuses.some((s) => s.state === 'ready' || s.state === 'error'), false);
  assert.deepEqual(newReady, ['fp_active_v2']);

  const stored = await loadLocalProxyBlob('med_supersede');
  assert.ok(stored);
  assert.equal(stored.sourceFingerprint, 'fp_active_v2');
  assert.equal(await stored.blob.text(), 'v2-superseded-bytes');
  urls.assertNoDoubleRevocations();
  await assertUnrelatedProxyIntact();
});

// ============================================================================
// I. Mid-save replacement ordering (old cleanup completes BEFORE replacement writes)
// ============================================================================
test('I. Mid-save replacement ordering: cancelling during save and immediately enqueuing replacement finishes old cleanup before replacement writes', async () => {
  await seedUnrelatedProxy();
  const urls = createUrlTracker();

  const events: string[] = [];
  const job1SaveEntered = createDeferred<void>();
  const job1SaveRelease = createDeferred<void>();
  const job2Done = createDeferred<void>();
  let saveCallIndex = 0;
  let job1Token = '';
  let job2Token = '';

  const manager = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    transcodeLocalProxy: async (_blob, asset) => {
      const label = asset.name;
      events.push(`transcode:${label}`);
      return {
        blob: new Blob([`proxy-for-${label}`], { type: 'video/webm' }),
        mimeType: 'video/webm',
      };
    },
    saveLocalProxyBlob: async (record) => {
      const idx = ++saveCallIndex;
      events.push(`save-start:${idx}`);
      if (idx === 1) {
        job1Token = record.writeToken || '';
        await saveLocalProxyBlob(record);
        job1SaveEntered.resolve();
        await job1SaveRelease.promise;
      } else {
        job2Token = record.writeToken || '';
        await saveLocalProxyBlob(record);
      }
      events.push(`save-end:${idx}`);
    },
    deleteLocalProxyBlobIfMatches: async (mediaId, projectId, fp, token) => {
      events.push('cleanup-start');
      const deleted = await deleteLocalProxyBlobIfMatches(mediaId, projectId, fp, token);
      events.push(`cleanup-end:${deleted}`);
      return deleted;
    },
  });

  // Intentionally reuse the EXACT SAME sourceFingerprint to prove strict ordering & token isolation
  manager.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_order',
      name: 'OriginalJob',
      sourceFingerprint: 'fp_same_order',
    }),
    sourceBlob: new Blob(['orig']),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: () => {},
  });

  await job1SaveEntered.promise;

  // Cancel during save and immediately enqueue replacement
  manager.cancelMedia('med_order');
  manager.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_order',
      name: 'ReplacementJob',
      sourceFingerprint: 'fp_same_order',
    }),
    sourceBlob: new Blob(['repl']),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: () => {
      job2Done.resolve();
    },
  });

  job1SaveRelease.resolve();
  await job2Done.promise;

  assert.deepEqual(events, [
    'transcode:OriginalJob',
    'save-start:1',
    'save-end:1',
    'cleanup-start',
    'cleanup-end:true',
    'transcode:ReplacementJob',
    'save-start:2',
    'save-end:2',
  ]);
  assert.ok(job1Token && job2Token && job1Token !== job2Token);

  const stored = await loadLocalProxyBlob('med_order');
  assert.ok(stored);
  assert.equal(stored.writeToken, job2Token);
  assert.equal(await stored.blob.text(), 'proxy-for-ReplacementJob');
  urls.assertNoDoubleRevocations();
  await assertUnrelatedProxyIntact();
});

// ============================================================================
// J. Existing behaviors (cancel + immediate relink, cloud/local mid-save cancel,
//    cross-project/fingerprint guard, deduplication, cache reuse, asset deletion)
// ============================================================================
test('J1. Active proxy job cancelled and replacement enqueued immediately: replacement runs, old job cannot attach URL, never two active jobs', async () => {
  await seedUnrelatedProxy();
  const urls = createUrlTracker();

  let activeConcurrency = 0;
  let maxConcurrency = 0;
  const startedFingerprints: string[] = [];

  const job1Started = createDeferred<void>();
  const job1Release = createDeferred<void>();
  const job2Done = createDeferred<void>();

  const manager = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    transcodeLocalProxy: async (_blob, asset, _res, signal, onProgress) => {
      activeConcurrency++;
      maxConcurrency = Math.max(maxConcurrency, activeConcurrency);
      const fp = asset.sourceFingerprint || '';
      startedFingerprints.push(fp);
      try {
        if (fp === 'fp_old_v1') {
          job1Started.resolve();
          await job1Release.promise;
          // Simulate slow unwind where transcode ignores signal until returning
          onProgress(90);
          return {
            blob: new Blob(['old-proxy-bytes'], { type: 'video/webm' }),
            mimeType: 'video/webm',
          };
        }
        assert.equal(signal.aborted, false, 'Replacement job signal must not be aborted');
        onProgress(50);
        return {
          blob: new Blob(['new-relinked-proxy-bytes'], { type: 'video/webm' }),
          mimeType: 'video/webm',
        };
      } finally {
        activeConcurrency--;
      }
    },
  });

  const oldStatuses: ProxyAssetStatus[] = [];
  const oldReadyCalls: Array<{ url: string; fp: string }> = [];
  const newStatuses: ProxyAssetStatus[] = [];
  const newReadyCalls: Array<{ url: string; fp: string }> = [];

  const oldAsset = makeVideoAsset({
    id: 'med_relink',
    name: 'OldMaster.mp4',
    sourceFingerprint: 'fp_old_v1',
  });
  const newAsset = makeVideoAsset({
    id: 'med_relink',
    name: 'NewMaster.mp4',
    sourceFingerprint: 'fp_new_v2',
  });

  manager.enqueue({
    projectId: 'proj_a',
    asset: oldAsset,
    sourceBlob: new Blob(['old-src'], { type: 'video/mp4' }),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: (s) => oldStatuses.push(s),
    onReady: (url, _res, fp) => oldReadyCalls.push({ url, fp }),
  });

  await job1Started.promise;

  manager.cancelMedia('med_relink');
  manager.enqueue({
    projectId: 'proj_a',
    asset: newAsset,
    sourceBlob: new Blob(['new-src'], { type: 'video/mp4' }),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: (s) => newStatuses.push(s),
    onReady: (url, _res, fp) => {
      newReadyCalls.push({ url, fp });
      job2Done.resolve();
    },
  });

  assert.equal(newStatuses[0]?.state, 'queued');
  assert.equal(startedFingerprints.length, 1, 'Replacement job must wait for old active job to unwind');

  job1Release.resolve();
  await job2Done.promise;

  assert.equal(maxConcurrency, 1, 'Must never run two active proxy jobs for the same media ID concurrently');
  assert.deepEqual(startedFingerprints, ['fp_old_v1', 'fp_new_v2']);
  assert.equal(oldReadyCalls.length, 0, 'Cancelled old job must never attach its proxy URL');
  assert.equal(
    oldStatuses.some((s) => s.state === 'ready' || s.state === 'error' || s.progress === 90),
    false,
    'Cancelled old job must not emit ready/error/post-abort progress statuses'
  );

  assert.equal(newReadyCalls.length, 1);
  assert.equal(newReadyCalls[0].fp, 'fp_new_v2');
  assert.equal(manager.getActiveProxyUrl('med_relink'), newReadyCalls[0].url);
  assert.deepEqual(urls.active, new Set([newReadyCalls[0].url]));
  urls.assertNoDoubleRevocations();

  const stored = await loadLocalProxyBlob('med_relink');
  assert.ok(stored);
  assert.equal(stored.sourceFingerprint, 'fp_new_v2');
  assert.equal(await stored.blob.text(), 'new-relinked-proxy-bytes');
  await assertUnrelatedProxyIntact();
});

test('J2. Cancellation during IndexedDB save cleans up stale proxy data on BOTH local and cloud paths and revokes temporary cloud blob URL once', async () => {
  await seedUnrelatedProxy();
  const urls = createUrlTracker();

  // --- Local transcode path cancelled while saveLocalProxyBlob is pending ---
  const localSaveEntered = createDeferred<void>();
  const localSaveRelease = createDeferred<void>();
  const localCleanupDone = createDeferred<void>();

  const localManager = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    transcodeLocalProxy: async () => ({
      blob: new Blob(['stale-local-proxy'], { type: 'video/webm' }),
      mimeType: 'video/webm',
    }),
    saveLocalProxyBlob: async (record) => {
      await saveLocalProxyBlob(record);
      localSaveEntered.resolve();
      await localSaveRelease.promise;
    },
    deleteLocalProxyBlobIfMatches: async (mediaId, projectId, fp, token) => {
      const deleted = await deleteLocalProxyBlobIfMatches(mediaId, projectId, fp, token);
      localCleanupDone.resolve();
      return deleted;
    },
  });

  let localReadyCount = 0;
  localManager.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_local_save_cancel',
      name: 'LocalSaveCancel.mp4',
      sourceFingerprint: 'fp_local_stale',
    }),
    sourceBlob: new Blob(['src'], { type: 'video/mp4' }),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: () => {
      localReadyCount++;
    },
  });

  await localSaveEntered.promise;
  assert.ok(await loadLocalProxyBlob('med_local_save_cancel'));
  localManager.cancelMedia('med_local_save_cancel');
  localSaveRelease.resolve();
  await localCleanupDone.promise;

  assert.equal(localReadyCount, 0);
  assert.equal(await loadLocalProxyBlob('med_local_save_cancel'), null, 'Stale local proxy must be deleted');
  assert.equal(urls.active.size, 0);
  urls.assertNoDoubleRevocations();
  await assertUnrelatedProxyIntact();

  // --- Cloud proxy path cancelled while saveLocalProxyBlob is pending ---
  const cloudSaveEntered = createDeferred<void>();
  const cloudSaveRelease = createDeferred<void>();
  const cloudCleanupDone = createDeferred<void>();
  let localFallbackCalled = false;
  let transientCloudUrl = '';

  const cloudManager = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    requestCloudPreviewProxy: async () => {
      transientCloudUrl = urls.createObjectURL();
      return { proxyUrl: transientCloudUrl, width: 854, height: 480, size: 18 };
    },
    fetchFn: (async () =>
      new Response(new Blob(['stale-cloud-proxy'], { type: 'video/mp4' }), {
        status: 200,
      })) as ProxyMediaManagerDeps['fetchFn'],
    transcodeLocalProxy: async () => {
      localFallbackCalled = true;
      return { blob: new Blob(['should-not-run']), mimeType: 'video/webm' };
    },
    saveLocalProxyBlob: async (record) => {
      await saveLocalProxyBlob(record);
      cloudSaveEntered.resolve();
      await cloudSaveRelease.promise;
    },
    deleteLocalProxyBlobIfMatches: async (mediaId, projectId, fp, token) => {
      const deleted = await deleteLocalProxyBlobIfMatches(mediaId, projectId, fp, token);
      cloudCleanupDone.resolve();
      return deleted;
    },
  });

  let cloudReadyCount = 0;
  cloudManager.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_cloud_save_cancel',
      name: 'CloudSaveCancel.mp4',
      serverMediaId: 'srv_cloud_1',
      sourceFingerprint: 'fp_cloud_stale',
    }),
    sourceBlob: new Blob(['src'], { type: 'video/mp4' }),
    targetResolution: '480p',
    preferCloudProxy: true,
    onStatus: () => {},
    onReady: () => {
      cloudReadyCount++;
    },
  });

  await cloudSaveEntered.promise;
  assert.ok(await loadLocalProxyBlob('med_cloud_save_cancel'));
  cloudManager.cancelMedia('med_cloud_save_cancel');
  cloudSaveRelease.resolve();
  await cloudCleanupDone.promise;

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(cloudReadyCount, 0);
  assert.equal(localFallbackCalled, false, 'Aborted cloud proxy must not fall through to local transcode');
  assert.equal(await loadLocalProxyBlob('med_cloud_save_cancel'), null, 'Stale cloud proxy must be deleted');
  assert.equal(urls.revokeCounts.get(transientCloudUrl), 1, 'Transient cloud proxy Blob URL must be revoked exactly once');
  assert.equal(urls.active.size, 0);
  urls.assertNoDoubleRevocations();
  await assertUnrelatedProxyIntact();
});

test('J3. Normal proxy generation, cache reuse, queue deduplication, URL cleanup, and project/fingerprint guards work cleanly', async () => {
  await seedUnrelatedProxy();
  const urls = createUrlTracker();

  const m1Started = createDeferred<void>();
  const m1Release = createDeferred<void>();
  const m2Ready = createDeferred<void>();
  const cacheHitReady = createDeferred<void>();

  const runs: Array<{ mediaId: string; fp: string }> = [];

  const manager = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    transcodeLocalProxy: async (_blob, asset) => {
      const fp = asset.sourceFingerprint || '';
      runs.push({ mediaId: asset.id, fp });
      if (asset.id === 'med_1') {
        m1Started.resolve();
        await m1Release.promise;
      }
      return {
        blob: new Blob([`proxy:${asset.id}:${fp}`], { type: 'video/webm' }),
        mimeType: 'video/webm',
      };
    },
  });

  const m1Asset = makeVideoAsset({ id: 'med_1', name: 'One.mp4', sourceFingerprint: 'fp_m1' });
  const m2AssetOld = makeVideoAsset({ id: 'med_2', name: 'TwoA.mp4', sourceFingerprint: 'fp_m2_a' });
  const m2AssetNew = makeVideoAsset({ id: 'med_2', name: 'TwoB.mp4', sourceFingerprint: 'fp_m2_b' });

  const m1ReadyUrls: string[] = [];
  const m2OldReadyUrls: string[] = [];
  const m2NewReadyUrls: string[] = [];
  let m1DupStatusCount = 0;

  manager.enqueue({
    projectId: 'proj_a',
    asset: m1Asset,
    sourceBlob: new Blob(['1'], { type: 'video/mp4' }),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: (url) => m1ReadyUrls.push(url),
  });
  await m1Started.promise;

  // Duplicate enqueue of exact same active job must be deduplicated
  manager.enqueue({
    projectId: 'proj_a',
    asset: m1Asset,
    sourceBlob: new Blob(['1'], { type: 'video/mp4' }),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {
      m1DupStatusCount++;
    },
    onReady: () => {
      m1DupStatusCount++;
    },
  });

  // Enqueue med_2 twice while queued -> newest fingerprint replaces older queued entry
  manager.enqueue({
    projectId: 'proj_a',
    asset: m2AssetOld,
    sourceBlob: new Blob(['2a'], { type: 'video/mp4' }),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: (url) => m2OldReadyUrls.push(url),
  });
  manager.enqueue({
    projectId: 'proj_a',
    asset: m2AssetNew,
    sourceBlob: new Blob(['2b'], { type: 'video/mp4' }),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: (url) => {
      m2NewReadyUrls.push(url);
      m2Ready.resolve();
    },
  });

  m1Release.resolve();
  await m2Ready.promise;
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(m1DupStatusCount, 0, 'Duplicate active job must be deduplicated');
  assert.deepEqual(runs, [
    { mediaId: 'med_1', fp: 'fp_m1' },
    { mediaId: 'med_2', fp: 'fp_m2_b' },
  ]);
  assert.equal(m1ReadyUrls.length, 1);
  assert.equal(m2OldReadyUrls.length, 0);
  assert.equal(m2NewReadyUrls.length, 1);

  // Re-enqueuing med_1 after completion should reuse IndexedDB cache without transcoding again
  let cacheSource = '';
  manager.enqueue({
    projectId: 'proj_a',
    asset: m1Asset,
    sourceBlob: new Blob(['1'], { type: 'video/mp4' }),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: (s) => {
      if (s.state === 'ready' && s.source) cacheSource = s.source;
    },
    onReady: () => cacheHitReady.resolve(),
  });
  await cacheHitReady.promise;
  assert.equal(cacheSource, 'local-indexeddb-cache', 'Subsequent enqueue must reuse valid IndexedDB proxy cache');
  assert.equal(runs.length, 2, 'Cache hit must not invoke transcodeLocalProxy again');

  // ProjectId guard directly prevents deleting another project's proxy even with matching fingerprint/token
  const m1Row = await loadLocalProxyBlob('med_1');
  assert.ok(m1Row?.writeToken);
  const deletedWrongProject = await deleteLocalProxyBlobIfMatches(
    'med_1',
    'proj_other',
    'fp_m1',
    m1Row.writeToken
  );
  assert.equal(deletedWrongProject, false, 'Must not delete proxy belonging to a different projectId');

  // Revoke all proxy URLs cleanly (exact-once)
  manager.revokeAllProxyUrls();
  assert.equal(urls.active.size, 0);
  urls.assertNoDoubleRevocations();
  await assertUnrelatedProxyIntact();
});

test('J4. Deleting an asset during proxy generation (even mid-IndexedDB save) leaves no orphaned proxy record or leaked URL', async () => {
  await seedUnrelatedProxy();
  const urls = createUrlTracker();

  const doomedAsset = makeVideoAsset({
    id: 'med_delete_race',
    name: 'DeleteMe.mp4',
    sourceFingerprint: 'fp_delete_me',
  });
  await saveLocalMediaBlob('proj_a', doomedAsset, new Blob(['doomed-master'], { type: 'video/mp4' }));

  const saveStarted = createDeferred<void>();
  const allowSaveWrite = createDeferred<void>();
  const cleanupFinished = createDeferred<void>();

  const manager = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    transcodeLocalProxy: async () => ({
      blob: new Blob(['orphaned-proxy-candidate'], { type: 'video/webm' }),
      mimeType: 'video/webm',
    }),
    saveLocalProxyBlob: async (record) => {
      saveStarted.resolve();
      await allowSaveWrite.promise;
      await saveLocalProxyBlob(record);
    },
    deleteLocalProxyBlobIfMatches: async (mediaId, projectId, fp, token) => {
      const deleted = await deleteLocalProxyBlobIfMatches(mediaId, projectId, fp, token);
      cleanupFinished.resolve();
      return deleted;
    },
  });

  let readyCalled = false;
  manager.enqueue({
    projectId: 'proj_a',
    asset: doomedAsset,
    sourceBlob: new Blob(['doomed-master'], { type: 'video/mp4' }),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: () => {
      readyCalled = true;
    },
  });

  await saveStarted.promise;

  // Simulate deleteMediaAsset: cancels proxy & deletes both mediaBlobs and proxyBlobs
  manager.cancelMedia('med_delete_race');
  await deleteLocalMediaBlob('med_delete_race');

  // Now the in-flight proxy save finishes writing to IndexedDB AFTER deleteLocalMediaBlob ran
  allowSaveWrite.resolve();
  await cleanupFinished.promise;

  await waitForCondition(() => manager.getActiveProxyUrl('med_delete_race') === undefined);

  assert.equal(readyCalled, false, 'Deleted asset must never receive onReady');
  assert.equal(await localDb.mediaBlobs.get('med_delete_race'), undefined);
  assert.equal(
    await loadLocalProxyBlob('med_delete_race'),
    null,
    'Orphaned proxy record written during delete race must be cleaned up'
  );
  assert.equal(urls.active.size, 0);
  urls.assertNoDoubleRevocations();
  await assertUnrelatedProxyIntact();
});

// ============================================================================
// K. Fix 1 — Prevent deletion of another job's cached proxy during cache lookup
// ============================================================================
test('K. Fix 1: Cancelled old cache lookup cannot delete a newer valid proxy; legacy cached record cannot delete a tokenized replacement; cross-project caches are isolated', async () => {
  await seedUnrelatedProxy();
  const urls = createUrlTracker();

  // --- Scenario K1: Old job begins cache lookup, newer proxy written, old job cancelled, lookup resolves ---
  const lookupEntered = createDeferred<void>();
  const lookupRelease = createDeferred<void>();
  const job2Ready = createDeferred<void>();
  let deleteAttemptCount = 0;
  let lookupCall = 0;

  const manager = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    loadLocalProxyBlob: async (mediaId) => {
      lookupCall += 1;
      if (lookupCall === 1) {
        lookupEntered.resolve();
        await lookupRelease.promise;
      }
      return loadLocalProxyBlob(mediaId);
    },
    deleteLocalProxyBlobIfMatches: async (mediaId, projectId, fp, token) => {
      deleteAttemptCount += 1;
      return deleteLocalProxyBlobIfMatches(mediaId, projectId, fp, token);
    },
    transcodeLocalProxy: async () => {
      throw new Error('Transcode must not run when newer valid cache exists');
    },
  });

  manager.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_lookup_race',
      name: 'OldClip.mp4',
      sourceFingerprint: 'fp_old_v1',
    }),
    sourceBlob: new Blob(['old']),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: () => {
      throw new Error('Cancelled old job must not emit onReady');
    },
  });

  await lookupEntered.promise;

  // Another job/tab writes a newer fingerprint while old job's lookup is in flight
  const newerBlob = new Blob(['newer-valid-proxy-from-tab-b'], { type: 'video/webm' });
  await saveLocalProxyBlob({
    mediaId: 'med_lookup_race',
    projectId: 'proj_a',
    sourceFingerprint: 'fp_newer_v2',
    resolution: '480p',
    source: 'local-transcode',
    mimeType: 'video/webm',
    blob: newerBlob,
    sizeBytes: newerBlob.size,
  });
  const writtenNewer = await loadLocalProxyBlob('med_lookup_race');
  assert.ok(writtenNewer?.writeToken);

  // Old job is cancelled, then replacement job enqueued, then old lookup resolves
  manager.cancelMedia('med_lookup_race');
  let replacementReadyUrl = '';
  manager.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_lookup_race',
      name: 'NewClip.mp4',
      sourceFingerprint: 'fp_newer_v2',
    }),
    sourceBlob: new Blob(['new']),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: (url) => {
      replacementReadyUrl = url;
      job2Ready.resolve();
    },
  });

  lookupRelease.resolve();
  await job2Ready.promise;

  assert.equal(
    deleteAttemptCount,
    0,
    'Cancelled lookup must NEVER attempt stale-cache deletion on newer proxy'
  );
  const afterRace = await loadLocalProxyBlob('med_lookup_race');
  assert.ok(afterRace, 'Newer proxy must remain intact');
  assert.equal(afterRace.sourceFingerprint, 'fp_newer_v2');
  assert.equal(afterRace.writeToken, writtenNewer.writeToken);
  assert.equal(await afterRace.blob.text(), 'newer-valid-proxy-from-tab-b');
  assert.ok(replacementReadyUrl);

  // --- Scenario K2: Legacy cached record (writeToken: undefined) cannot delete a tokenized replacement ---
  await localDb.proxyBlobs.put({
    mediaId: 'med_legacy_race',
    projectId: 'proj_a',
    sourceFingerprint: 'fp_stale_same',
    resolution: '480p',
    source: 'local-transcode',
    mimeType: 'video/webm',
    blob: new Blob(['legacy-bytes']),
    sizeBytes: 12,
    updatedAt: 100,
  });

  const legacyReadDone = createDeferred<void>();
  const allowLegacyDelete = createDeferred<void>();
  let legacyDeleteResult: boolean | null = null;

  const legacyManager = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    loadLocalProxyBlob: async (mediaId) => {
      const row = await loadLocalProxyBlob(mediaId);
      legacyReadDone.resolve();
      await allowLegacyDelete.promise;
      return row;
    },
    deleteLocalProxyBlobIfMatches: async (mediaId, projectId, fp, token) => {
      const deleted = await deleteLocalProxyBlobIfMatches(mediaId, projectId, fp, token);
      legacyDeleteResult = deleted;
      return deleted;
    },
  });

  const legacyLookupPromise = legacyManager.loadValidCachedProxyBlob(
    makeVideoAsset({
      id: 'med_legacy_race',
      name: 'Relinked.mp4',
      sourceFingerprint: 'fp_relinked_v2',
    }),
    { projectId: 'proj_a' }
  );

  await legacyReadDone.promise;

  // Before stale-cache deletion executes, another tab persists a tokenized record with the same fingerprint
  const tokenizedReplacement = new Blob(['tokenized-replacement-bytes'], { type: 'video/webm' });
  await saveLocalProxyBlob({
    mediaId: 'med_legacy_race',
    projectId: 'proj_a',
    sourceFingerprint: 'fp_stale_same',
    resolution: '480p',
    source: 'local-transcode',
    mimeType: 'video/webm',
    blob: tokenizedReplacement,
    sizeBytes: tokenizedReplacement.size,
  });

  allowLegacyDelete.resolve();
  const legacyResult = await legacyLookupPromise;

  assert.equal(legacyResult, null);
  assert.equal(
    legacyDeleteResult,
    false,
    'Legacy stale-cache deletion (expectedWriteToken: undefined) must NOT delete a tokenized replacement'
  );
  const protectedTokenized = await loadLocalProxyBlob('med_legacy_race');
  assert.ok(protectedTokenized?.writeToken);
  assert.equal(await protectedTokenized.blob.text(), 'tokenized-replacement-bytes');

  // --- Scenario K3: Cross-project isolation — never delete or use another project's proxy ---
  const otherProjResult = await manager.loadValidCachedProxyBlob(
    makeVideoAsset({
      id: 'med_lookup_race',
      name: 'OtherProjectAsset.mp4',
      sourceFingerprint: 'fp_other_project',
    }),
    { projectId: 'proj_other' }
  );
  assert.equal(otherProjResult, null);
  assert.ok(
    await loadLocalProxyBlob('med_lookup_race'),
    'Project B lookup must never delete Project A cached proxy'
  );

  manager.revokeAllProxyUrls();
  urls.assertNoDoubleRevocations();
  await assertUnrelatedProxyIntact();
});

// ============================================================================
// L. Fix 2 — Strict write-token matching semantics for deleteLocalProxyBlobIfMatches
// ============================================================================
test('L. Fix 2: deleteLocalProxyBlobIfMatches enforces strict legacy vs tokenized ownership without wildcard deletes', async () => {
  await seedUnrelatedProxy();

  // 1. Legacy record (writeToken: undefined) vs legacy expectation (undefined) -> deletes
  await localDb.proxyBlobs.put({
    mediaId: 'med_strict_legacy',
    projectId: 'proj_a',
    sourceFingerprint: 'fp_1',
    resolution: '480p',
    source: 'local-transcode',
    mimeType: 'video/webm',
    blob: new Blob(['legacy']),
    sizeBytes: 6,
    updatedAt: 100,
  });
  assert.equal(
    await deleteLocalProxyBlobIfMatches('med_strict_legacy', 'proj_a', 'fp_1', undefined),
    true,
    'Explicit undefined expectation must match a legacy record whose writeToken is undefined'
  );
  assert.equal(await loadLocalProxyBlob('med_strict_legacy'), null);

  // 2. Tokenized record vs legacy expectation (undefined) -> preserves
  await saveLocalProxyBlob({
    mediaId: 'med_strict_tokenized',
    projectId: 'proj_a',
    sourceFingerprint: 'fp_2',
    resolution: '480p',
    source: 'local-transcode',
    mimeType: 'video/webm',
    blob: new Blob(['tokenized']),
    sizeBytes: 9,
    writeToken: 'pw_exact_owner',
  });
  assert.equal(
    await deleteLocalProxyBlobIfMatches('med_strict_tokenized', 'proj_a', 'fp_2', undefined),
    false,
    'Undefined expectation must NEVER act as a wildcard against a tokenized record'
  );
  assert.ok(await loadLocalProxyBlob('med_strict_tokenized'));

  // 3. Tokenized record vs empty string -> preserves
  assert.equal(
    await deleteLocalProxyBlobIfMatches('med_strict_tokenized', 'proj_a', 'fp_2', ''),
    false,
    'Empty token must never delete a record'
  );

  // 4. Tokenized record vs different token -> preserves
  assert.equal(
    await deleteLocalProxyBlobIfMatches('med_strict_tokenized', 'proj_a', 'fp_2', 'pw_wrong_owner'),
    false,
    'Different token must NOT delete tokenized record'
  );
  assert.ok(await loadLocalProxyBlob('med_strict_tokenized'));

  // 5. Tokenized record vs matching token -> deletes
  assert.equal(
    await deleteLocalProxyBlobIfMatches('med_strict_tokenized', 'proj_a', 'fp_2', 'pw_exact_owner'),
    true,
    'Matching token must delete its exact tokenized record'
  );
  assert.equal(await loadLocalProxyBlob('med_strict_tokenized'), null);

  await assertUnrelatedProxyIntact();
});

// ============================================================================
// M. Fix 3 & Fix 6 — Throwing callbacks never strand the queue, trigger duplicate
//    local transcoding, or leak registered proxy Blob URLs
// ============================================================================
test('M. Fix 3 & 6: Throwing enqueue, cloud-ready, local-ready, and cache-hit callbacks never strand the queue, trigger duplicate local transcode, or leak Blob URLs', async () => {
  await seedUnrelatedProxy();
  const urls = createUrlTracker();

  // --- M1: Throwing enqueue() status callback still starts drainQueue() and completes job ---
  const m1Done = createDeferred<void>();
  let m1ReadyUrl = '';
  const enqueueManager = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    transcodeLocalProxy: async () => ({
      blob: new Blob(['after-throwing-enqueue-status']),
      mimeType: 'video/webm',
    }),
  });

  enqueueManager.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_throw_enqueue',
      name: 'ThrowEnqueue.mp4',
      sourceFingerprint: 'fp_throw_enqueue',
    }),
    sourceBlob: new Blob(['src']),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: (s) => {
      if (s.state === 'queued') {
        throw new Error('UI subscriber crashed on queued status');
      }
    },
    onReady: (url) => {
      m1ReadyUrl = url;
      m1Done.resolve();
    },
  });

  await m1Done.promise;
  assert.ok(m1ReadyUrl, 'Job must drain and complete even when enqueue onStatus throws');
  enqueueManager.revokeAllProxyUrls();

  // --- M2 & M3: Throwing cloud-ready onStatus and onReady must NOT run local transcode,
  //     must revoke registered URL once, report error, and continue draining next queued job ---
  let localTranscodeCallsForCloudAssets = 0;
  const followUp1Done = createDeferred<void>();
  const followUp2Done = createDeferred<void>();
  const cloudStatusErrors: ProxyAssetStatus[] = [];
  const cloudReadyErrors: ProxyAssetStatus[] = [];

  const cloudCbManager = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    requestCloudPreviewProxy: async (serverMediaId) => ({
      proxyUrl: `https://cloud.test/${serverMediaId}.mp4`,
      width: 854,
      height: 480,
      size: 64,
    }),
    fetchFn: (async () =>
      new Response(new Blob(['cloud-ready-bytes'], { type: 'video/mp4' }), {
        status: 200,
      })) as ProxyMediaManagerDeps['fetchFn'],
    transcodeLocalProxy: async (_blob, asset) => {
      if (asset.id.startsWith('med_cloud_throw')) {
        localTranscodeCallsForCloudAssets += 1;
      }
      return { blob: new Blob([`local:${asset.id}`]), mimeType: 'video/webm' };
    },
  });

  // Cloud job 1: throws in onStatus({ state: 'ready' })
  cloudCbManager.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_cloud_throw_status',
      name: 'CloudThrowStatus.mp4',
      serverMediaId: 'srv_throw_status',
      sourceFingerprint: 'fp_cloud_throw_status',
    }),
    sourceBlob: new Blob(['src']),
    targetResolution: '480p',
    preferCloudProxy: true,
    onStatus: (s) => {
      if (s.state === 'ready') {
        throw new Error('Cloud ready status callback exploded');
      }
      if (s.state === 'error') {
        cloudStatusErrors.push(s);
      }
    },
    onReady: () => {},
  });

  // Follow-up job 1 proves queue is NOT stranded
  cloudCbManager.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_followup_1',
      name: 'Followup1.mp4',
      sourceFingerprint: 'fp_followup_1',
    }),
    sourceBlob: new Blob(['src']),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: () => followUp1Done.resolve(),
  });

  // Cloud job 2: throws in onReady()
  cloudCbManager.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_cloud_throw_ready',
      name: 'CloudThrowReady.mp4',
      serverMediaId: 'srv_throw_ready',
      sourceFingerprint: 'fp_cloud_throw_ready',
    }),
    sourceBlob: new Blob(['src']),
    targetResolution: '480p',
    preferCloudProxy: true,
    onStatus: (s) => {
      if (s.state === 'error') {
        cloudReadyErrors.push(s);
      }
    },
    onReady: () => {
      throw new Error('Cloud onReady callback exploded');
    },
  });

  // Follow-up job 2 proves queue continues draining after onReady throw
  cloudCbManager.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_followup_2',
      name: 'Followup2.mp4',
      sourceFingerprint: 'fp_followup_2',
    }),
    sourceBlob: new Blob(['src']),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: () => followUp2Done.resolve(),
  });

  await Promise.all([followUp1Done.promise, followUp2Done.promise]);

  assert.equal(
    localTranscodeCallsForCloudAssets,
    0,
    'Throwing cloud onStatus/onReady must NEVER fall through to duplicate local transcoding'
  );
  assert.equal(cloudStatusErrors.length, 1, 'Error status must still be reported on cloud status throw');
  assert.equal(cloudReadyErrors.length, 1, 'Error status must still be reported on cloud onReady throw');
  assert.equal(
    cloudCbManager.getActiveProxyUrl('med_cloud_throw_status'),
    undefined,
    'Registered proxy URL must be revoked when cloud onStatus throws'
  );
  assert.equal(
    cloudCbManager.getActiveProxyUrl('med_cloud_throw_ready'),
    undefined,
    'Registered proxy URL must be revoked when cloud onReady throws'
  );

  // --- M4: Throwing local-ready and cache-hit callbacks also revoke registered proxy URL once ---
  const localThrowErrorDone = createDeferred<void>();
  const cacheThrowErrorDone = createDeferred<void>();

  cloudCbManager.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_local_throw_ready',
      name: 'LocalThrowReady.mp4',
      sourceFingerprint: 'fp_local_throw_ready',
    }),
    sourceBlob: new Blob(['src']),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: (s) => {
      if (s.state === 'error') localThrowErrorDone.resolve();
    },
    onReady: () => {
      throw new Error('Local onReady exploded');
    },
  });
  await localThrowErrorDone.promise;
  assert.equal(cloudCbManager.getActiveProxyUrl('med_local_throw_ready'), undefined);

  // Re-enqueue same asset -> hits IndexedDB cache -> throws in cache-hit onStatus
  cloudCbManager.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_local_throw_ready',
      name: 'LocalThrowReady.mp4',
      sourceFingerprint: 'fp_local_throw_ready',
    }),
    sourceBlob: new Blob(['src']),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: (s) => {
      if (s.state === 'ready') throw new Error('Cache-hit status exploded');
      if (s.state === 'error') cacheThrowErrorDone.resolve();
    },
    onReady: () => {},
  });
  await cacheThrowErrorDone.promise;
  assert.equal(cloudCbManager.getActiveProxyUrl('med_local_throw_ready'), undefined);

  cloudCbManager.revokeAllProxyUrls();
  assert.equal(urls.active.size, 0, 'Zero proxy Blob URLs may remain leaked');
  urls.assertNoDoubleRevocations();
  await assertUnrelatedProxyIntact();
});

// ============================================================================
// N. Fix 4 — Stale cloud writeToken cleared on fallback; save rejection while
//    cancelled still cleans up its own writeToken
// ============================================================================
test('N. Fix 4: Cloud save rejection without cancel clears stale token before local fallback; save rejection while cancelled cleans up own committed row', async () => {
  await seedUnrelatedProxy();
  const urls = createUrlTracker();

  // --- N1: Cloud save rejects (no cancel) -> local fallback -> cancelled before local save ---
  const localEntered = createDeferred<void>();
  const localRelease = createDeferred<void>();
  const followUpDone = createDeferred<void>();
  const cleanupTokensBeforeLocal: Array<string | undefined> = [];
  const cleanupTokensAfterLocal: Array<string | undefined> = [];
  let inLocalFallback = false;

  const manager1 = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    createWriteToken: () => 'pw_stale_cloud_token',
    requestCloudPreviewProxy: async () => ({
      proxyUrl: 'https://cloud.test/fallback.mp4',
      width: 854,
      height: 480,
      size: 16,
    }),
    fetchFn: (async () =>
      new Response(new Blob(['cloud-bytes']), { status: 200 })) as ProxyMediaManagerDeps['fetchFn'],
    saveLocalProxyBlob: async (record) => {
      if (record.mediaId === 'med_cloud_save_fail') {
        throw new Error('Simulated cloud IndexedDB QuotaExceededError');
      }
      await saveLocalProxyBlob(record);
    },
    transcodeLocalProxy: async (_blob, asset, _res, signal) => {
      if (asset.id === 'med_cloud_save_fail') {
        inLocalFallback = true;
        localEntered.resolve();
        await localRelease.promise;
        if (signal.aborted) {
          throw new DOMException('Cancelled during local fallback', 'AbortError');
        }
      }
      return { blob: new Blob(['followup-ok']), mimeType: 'video/webm' };
    },
    deleteLocalProxyBlobIfMatches: async (mediaId, projectId, fp, token) => {
      if (inLocalFallback) {
        cleanupTokensAfterLocal.push(token);
      } else {
        cleanupTokensBeforeLocal.push(token);
      }
      return deleteLocalProxyBlobIfMatches(mediaId, projectId, fp, token);
    },
  });

  manager1.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_cloud_save_fail',
      name: 'CloudSaveFail.mp4',
      serverMediaId: 'srv_fail',
      sourceFingerprint: 'fp_cloud_save_fail',
    }),
    sourceBlob: new Blob(['src']),
    targetResolution: '480p',
    preferCloudProxy: true,
    onStatus: () => {},
    onReady: () => {},
  });

  // Wait until cloud save rejected, recovered its token, and fell back to local transcode
  await localEntered.promise;

  // Cancel before local save begins, and enqueue a sentinel job so we deterministically wait for drain
  manager1.cancelMedia('med_cloud_save_fail');
  manager1.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_sentinel_n1',
      name: 'Sentinel.mp4',
      sourceFingerprint: 'fp_sentinel_n1',
    }),
    sourceBlob: new Blob(['sentinel']),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: () => followUpDone.resolve(),
  });
  localRelease.resolve();
  await followUpDone.promise;

  assert.deepEqual(
    cleanupTokensBeforeLocal,
    ['pw_stale_cloud_token'],
    'Cloud persistence failure recovery must attempt token-scoped cleanup exactly once before falling back to local transcode'
  );
  assert.deepEqual(
    cleanupTokensAfterLocal,
    [],
    'Local cancellation before local save must NOT run cleanup with stale cloud writeToken'
  );

  // --- N2: Save rejects WHILE cancellation is already in progress -> cleans up exact writeToken ---
  const saveEntered = createDeferred<void>();
  const saveReleaseReject = createDeferred<void>();
  const cleanupDone = createDeferred<boolean>();
  let rejectedSaveToken: string | undefined;
  let cleanedToken: string | undefined;

  const manager2 = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    transcodeLocalProxy: async () => ({
      blob: new Blob(['partial-committed-before-throw']),
      mimeType: 'video/webm',
    }),
    saveLocalProxyBlob: async (record) => {
      rejectedSaveToken = record.writeToken;
      // Simulate commit succeeded then wrapper/post-write threw while cancelled
      await saveLocalProxyBlob(record);
      saveEntered.resolve();
      await saveReleaseReject.promise;
      throw new Error('Post-write I/O rejection while cancelled');
    },
    deleteLocalProxyBlobIfMatches: async (mediaId, projectId, fp, token) => {
      cleanedToken = token;
      const deleted = await deleteLocalProxyBlobIfMatches(mediaId, projectId, fp, token);
      cleanupDone.resolve(deleted);
      return deleted;
    },
  });

  manager2.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_reject_while_cancelled',
      name: 'RejectWhileCancelled.mp4',
      sourceFingerprint: 'fp_reject_cancelled',
    }),
    sourceBlob: new Blob(['src']),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: () => {},
  });

  await saveEntered.promise;
  manager2.cancelMedia('med_reject_while_cancelled');
  saveReleaseReject.resolve();

  const deletedOnReject = await cleanupDone.promise;
  assert.equal(deletedOnReject, true, 'Save rejection while cancelled must clean up committed row');
  assert.equal(cleanedToken, rejectedSaveToken, 'Cleanup must match exact writeToken');
  assert.equal(await loadLocalProxyBlob('med_reject_while_cancelled'), null);

  manager1.revokeAllProxyUrls();
  manager2.revokeAllProxyUrls();
  urls.assertNoDoubleRevocations();
  await assertUnrelatedProxyIntact();
});

// ============================================================================
// O. Fix 5 — Abort responsiveness for non-settling video.play(), pending
//    MediaRecorder.stop(), and requestCloudPreviewProxy() sequential fetches
// ============================================================================
test('O. Fix 5: Non-settling video.play(), stalled MediaRecorder.stop(), and sequential requestCloudPreviewProxy fetches unwind immediately on abort and let replacements run', async () => {
  await seedUnrelatedProxy();

  // --- O1 & O2: Non-settling video.play() AND stalled MediaRecorder.stop() ---
  const harness = installBrowserMediaHarness();
  try {
    const baseAsset = makeVideoAsset({
      id: 'med_abort_responsive',
      name: 'AbortResponsive.mp4',
      sourceFingerprint: 'fp_abort_resp',
      duration: 4,
    });

    // O1: video.play() promise NEVER settles (and rejects later after abort — must not cause unhandledRejection)
    const playNeverSettles = createDeferred<void>();
    const playCalled = createDeferred<void>();
    harness.setNextVideoSetup((video) => {
      video.readyState = 2;
      video.onPlayBehavior = () => {
        playCalled.resolve();
        return playNeverSettles.promise;
      };
    });

    const abortPlay = new AbortController();
    const pPlay = transcodeLocalEditingProxy(
      new Blob(['src-play-hang']),
      baseAsset,
      '480p',
      abortPlay.signal,
      () => {}
    );
    await playCalled.promise;
    const tracksPlay = harness.tracks.slice(0, 2);
    assert.equal(tracksPlay.length, 2);

    // Abort WITHOUT ever settling playNeverSettles!
    abortPlay.abort();
    await assert.rejects(
      pPlay,
      (err: unknown) => err instanceof DOMException && err.name === 'AbortError',
      'Non-settling video.play() must settle promptly with AbortError on abort'
    );
    for (const t of tracksPlay) {
      assert.equal(t.stopCount, 1, `Non-settling play(): ${t.kind} track must be stopped exactly once`);
    }
    assert.equal(harness.recorders[0].listenerCounts.size, 0);

    // Reject detached play promise AFTER abort to confirm zero unhandled rejection
    playNeverSettles.reject(new Error('Late detached play() rejection'));
    await Promise.resolve();

    // O2: Abort while awaiting MediaRecorder.stop() when browser NEVER fires 'stop' event
    const stopCalled = createDeferred<void>();
    harness.setNextVideoSetup((video) => {
      video.readyState = 2;
      video.onPlayBehavior = async (v) => {
        v.ended = true;
      };
    });
    harness.setNextRecorderSetup((recorder) => {
      recorder.emitStopEvent = false; // Simulate recorder never firing 'stop'
      recorder.onStopCalled = () => {
        stopCalled.resolve();
      };
    });

    const abortStop = new AbortController();
    const pStop = transcodeLocalEditingProxy(
      new Blob(['src-stop-hang']),
      baseAsset,
      '480p',
      abortStop.signal,
      () => {}
    );
    await stopCalled.promise;
    const tracksStop = harness.tracks.slice(2, 4);
    assert.equal(tracksStop.length, 2);

    // Abort while await stopPromise is stuck waiting for recorder 'stop' event
    abortStop.abort();
    await assert.rejects(
      pStop,
      (err: unknown) => err instanceof DOMException && err.name === 'AbortError',
      'Stalled MediaRecorder.stop() must settle promptly with AbortError on abort'
    );
    for (const t of tracksStop) {
      assert.equal(t.stopCount, 1, `Stalled stop(): ${t.kind} track must be stopped exactly once`);
    }
    assert.equal(harness.recorders[1].listenerCounts.size, 0, 'Recorder listeners must be removed');
    assert.equal(harness.urlTracker.active.size, 0);
    harness.urlTracker.assertNoDoubleRevocations();
  } finally {
    harness.restore();
  }

  // --- O3: Real requestCloudPreviewProxy() aborts first fetch, never starts second fetch,
  //     does not fall back to local transcode, and replacement job completes ---
  const origGlobalFetch = globalThis.fetch;
  const origCreateObjUrl = URL.createObjectURL;
  const origRevokeObjUrl = URL.revokeObjectURL;
  const urls = createUrlTracker();

  try {
    URL.createObjectURL = urls.createObjectURL;
    URL.revokeObjectURL = urls.revokeObjectURL;

    const firstFetchStarted = createDeferred<void>();
    const fetchCalls: Array<{ url: string; method: string; hasSignal: boolean }> = [];
    let localFallbackCount = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      const method = init?.method || 'GET';
      fetchCalls.push({ url: urlStr, method, hasSignal: Boolean(init?.signal) });

      if (urlStr.includes('/api/media/srv_cancel_first/proxy')) {
        firstFetchStarted.resolve();
        return new Promise<Response>((_resolve, reject) => {
          const sig = init?.signal;
          if (sig?.aborted) {
            reject(new DOMException('Aborted', 'AbortError'));
            return;
          }
          sig?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true }
          );
        });
      }

      if (urlStr.includes('/api/media/srv_replacement/proxy')) {
        return new Response(
          JSON.stringify({
            proxyUrl: 'https://cloud.test/replacement-proxy.mp4',
            width: 854,
            height: 480,
            size: 24,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (urlStr === 'https://cloud.test/replacement-proxy.mp4') {
        return new Response(new Blob(['replacement-cloud-bytes'], { type: 'video/mp4' }), {
          status: 200,
        });
      }

      throw new Error(`Unexpected fetch URL: ${urlStr}`);
    }) as typeof fetch;

    const replacementDone = createDeferred<void>();
    let replacementFp = '';

    const manager = new ProxyMediaManager({
      createObjectURL: urls.createObjectURL,
      revokeObjectURL: urls.revokeObjectURL,
      canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
      // Use REAL requestCloudPreviewProxy!
      requestCloudPreviewProxy,
      fetchFn: (async () =>
        new Response(new Blob(['replacement-cloud-bytes'], { type: 'video/mp4' }), {
          status: 200,
        })) as ProxyMediaManagerDeps['fetchFn'],
      transcodeLocalProxy: async () => {
        localFallbackCount += 1;
        return { blob: new Blob(['must-not-run']), mimeType: 'video/webm' };
      },
    });

    const job1Statuses: ProxyAssetStatus[] = [];
    manager.enqueue({
      projectId: 'proj_a',
      asset: makeVideoAsset({
        id: 'med_cloud_seq',
        name: 'CloudFirst.mp4',
        serverMediaId: 'srv_cancel_first',
        sourceFingerprint: 'fp_cloud_first',
      }),
      sourceBlob: new Blob(['src1']),
      targetResolution: '480p',
      preferCloudProxy: true,
      onStatus: (s) => job1Statuses.push(s),
      onReady: () => {
        throw new Error('Cancelled cloud job must not emit onReady');
      },
    });

    await firstFetchStarted.promise;
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].hasSignal, true, 'AbortSignal must be propagated to first cloud fetch');

    // Cancel during first cloud request and immediately enqueue replacement
    manager.cancelMedia('med_cloud_seq');
    manager.enqueue({
      projectId: 'proj_a',
      asset: makeVideoAsset({
        id: 'med_cloud_seq',
        name: 'CloudReplacement.mp4',
        serverMediaId: 'srv_replacement',
        sourceFingerprint: 'fp_cloud_replacement',
      }),
      sourceBlob: new Blob(['src2']),
      targetResolution: '480p',
      preferCloudProxy: true,
      onStatus: () => {},
      onReady: (_url, _res, fp) => {
        replacementFp = fp;
        replacementDone.resolve();
      },
    });

    await replacementDone.promise;

    // Verify no second request ever ran for srv_cancel_first
    const cancelledJobFetches = fetchCalls.filter((c) => c.url.includes('srv_cancel_first'));
    assert.equal(
      cancelledJobFetches.length,
      1,
      'Cancellation during first cloud request must prevent any subsequent request for that job'
    );
    assert.equal(localFallbackCount, 0, 'Aborted cloud job must NOT fall through to local transcode');
    assert.equal(
      job1Statuses.some((s) => s.state === 'error' || s.state === 'ready'),
      false
    );
    assert.equal(replacementFp, 'fp_cloud_replacement');

    const stored = await loadLocalProxyBlob('med_cloud_seq');
    assert.ok(stored);
    assert.equal(stored.sourceFingerprint, 'fp_cloud_replacement');
    assert.equal(await stored.blob.text(), 'replacement-cloud-bytes');

    // Also verify abort during second sequential fetch inside requestCloudPreviewProxy rejects with AbortError
    const secondFetchStarted = createDeferred<void>();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      if (urlStr.includes('/api/media/srv_cancel_second/proxy')) {
        return new Response(
          JSON.stringify({ proxyUrl: 'https://cloud.test/second-step.mp4', width: 854, height: 480, size: 10 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      secondFetchStarted.resolve();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted step 2', 'AbortError')),
          { once: true }
        );
      });
    }) as typeof fetch;

    const abortStep2 = new AbortController();
    const step2Promise = requestCloudPreviewProxy('srv_cancel_second', abortStep2.signal);
    await secondFetchStarted.promise;
    abortStep2.abort();
    await assert.rejects(
      step2Promise,
      (err: unknown) => err instanceof DOMException && err.name === 'AbortError',
      'Abort during second sequential fetch in requestCloudPreviewProxy must reject with AbortError (not be swallowed)'
    );

    manager.revokeAllProxyUrls();
    urls.assertNoDoubleRevocations();
    await assertUnrelatedProxyIntact();
  } finally {
    globalThis.fetch = origGlobalFetch;
    URL.createObjectURL = origCreateObjUrl;
    URL.revokeObjectURL = origRevokeObjUrl;
  }
});

// ============================================================================
// P. Fix 6 — Minor resource cleanup: canvas/getContext throw revokes srcUrl once,
//    synchronous video.load() throw removes abort listener from AbortSignal
// ============================================================================
test('P. Fix 6: Canvas/getContext throw revokes srcUrl once and synchronous video.load() throw removes abort listener from AbortSignal', async () => {
  const harness = installBrowserMediaHarness();
  try {
    const asset = makeVideoAsset({
      id: 'med_minor_cleanup',
      name: 'MinorCleanup.mp4',
      sourceFingerprint: 'fp_minor',
      duration: 3,
    });

    // 1. Canvas creation throws -> srcUrl revoked once
    harness.setThrowOnCanvasCreate(new Error('Canvas OOM'));
    await assert.rejects(
      transcodeLocalEditingProxy(new Blob(['a']), asset, '480p', new AbortController().signal, () => {}),
      /Canvas OOM/
    );
    harness.setThrowOnCanvasCreate(null);
    assert.equal(harness.urlTracker.active.size, 0, 'srcUrl must be revoked if canvas creation throws');

    // 2. canvas.getContext('2d') throws -> srcUrl revoked once
    harness.setThrowOnGetContext(new Error('2D context crashed'));
    await assert.rejects(
      transcodeLocalEditingProxy(new Blob(['b']), asset, '480p', new AbortController().signal, () => {}),
      /2D context crashed/
    );
    harness.setThrowOnGetContext(null);
    assert.equal(harness.urlTracker.active.size, 0, 'srcUrl must be revoked if getContext throws');

    // 3. Synchronous video.load() throw -> abort listener removed from AbortSignal and srcUrl revoked once
    let signalAbortListeners = 0;
    const abortController = new AbortController();
    const trackedSignal = abortController.signal;
    const origAdd = trackedSignal.addEventListener.bind(trackedSignal);
    const origRemove = trackedSignal.removeEventListener.bind(trackedSignal);
    trackedSignal.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject | null, opts?: boolean | AddEventListenerOptions) => {
      if (!listener) return;
      if (type === 'abort') signalAbortListeners += 1;
      origAdd(type, listener, opts);
    }) as typeof trackedSignal.addEventListener;
    trackedSignal.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject | null, opts?: boolean | EventListenerOptions) => {
      if (!listener) return;
      if (type === 'abort') signalAbortListeners -= 1;
      origRemove(type, listener, opts);
    }) as typeof trackedSignal.removeEventListener;

    harness.setNextVideoSetup((video) => {
      video.onLoadBehavior = () => {
        throw new Error('Synchronous video.load() failure');
      };
    });

    await assert.rejects(
      transcodeLocalEditingProxy(new Blob(['c']), asset, '480p', trackedSignal, () => {}),
      /Synchronous video\.load\(\) failure/
    );

    assert.equal(
      signalAbortListeners,
      0,
      'Abort listener must be removed from AbortSignal when video.load() throws synchronously'
    );
    assert.equal(harness.videos[harness.videos.length - 1].listenerCounts.size, 0);
    assert.equal(harness.urlTracker.active.size, 0);
    harness.urlTracker.assertNoDoubleRevocations();
  } finally {
    harness.restore();
  }

  // Clean up test DB
  await localDb.mediaBlobs.clear();
  await localDb.proxyBlobs.clear();
});

// ============================================================================
// Q. Fix 1 (Manager) — Strict project ownership and unknown projectId safety
//    during cache restoration
// ============================================================================
test('Q. Fix 1 (Manager): Two projects with colliding mediaId cannot consume or delete each other; missing/empty projectId fails safely without side effects', async () => {
  await seedUnrelatedProxy();
  const urls = createUrlTracker();
  let deleteCalls = 0;

  const manager = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    deleteLocalProxyBlobIfMatches: async (mediaId, projectId, fp, token) => {
      deleteCalls += 1;
      return deleteLocalProxyBlobIfMatches(mediaId, projectId, fp, token);
    },
  });

  // Seed Project B's newer proxy for colliding mediaId `med_collide`
  await saveLocalProxyBlob({
    mediaId: 'med_collide',
    projectId: 'proj_b',
    sourceFingerprint: 'fp_proj_b_v2',
    resolution: '480p',
    source: 'local-transcode',
    mimeType: 'video/webm',
    blob: new Blob(['proj-b-proxy-bytes']),
    sizeBytes: 18,
    writeToken: 'pw_proj_b_v2',
  });

  // 1. Project A has SAME mediaId and IDENTICAL fingerprint -> MUST NOT consume Project B's proxy
  const sameFpOtherProj = await manager.loadValidCachedProxyBlob(
    makeVideoAsset({
      id: 'med_collide',
      name: 'Collide.mp4',
      sourceFingerprint: 'fp_proj_b_v2',
    }),
    { projectId: 'proj_a' }
  );
  assert.equal(
    sameFpOtherProj,
    null,
    'Project A must never consume Project B cached proxy even with identical mediaId and fingerprint'
  );

  // 2. Project A has SAME mediaId and DIFFERENT fingerprint -> MUST NOT delete Project B's newer proxy
  const diffFpOtherProj = await manager.restoreCachedProxy(
    makeVideoAsset({
      id: 'med_collide',
      name: 'Collide.mp4',
      sourceFingerprint: 'fp_proj_a_v1',
    }),
    { projectId: 'proj_a' }
  );
  assert.equal(diffFpOtherProj, null);
  assert.equal(deleteCalls, 0, 'Restoring Project A must not attempt to delete Project B proxy');
  const stillProjB = await loadLocalProxyBlob('med_collide');
  assert.ok(stillProjB);
  assert.equal(stillProjB.projectId, 'proj_b');
  assert.equal(stillProjB.writeToken, 'pw_proj_b_v2');

  // 3. Missing / empty / whitespace projectId -> fail safely: no consume, no delete, no URL revocation
  const existingUrl = urls.createObjectURL();
  manager.registerProxyUrl('med_collide', existingUrl);

  const missingOpts = undefined as unknown as LoadCachedProxyOptions;
  const emptyOpts = { projectId: '' };
  const whitespaceOpts = { projectId: '   ' };

  // Matching fingerprint with unknown projectId -> must NOT consume
  assert.equal(
    await manager.loadValidCachedProxyBlob(
      makeVideoAsset({ id: 'med_collide', name: 'Collide.mp4', sourceFingerprint: 'fp_proj_b_v2' }),
      missingOpts
    ),
    null
  );
  assert.equal(
    await manager.loadValidCachedProxyBlob(
      makeVideoAsset({ id: 'med_collide', name: 'Collide.mp4', sourceFingerprint: 'fp_proj_b_v2' }),
      emptyOpts
    ),
    null
  );
  assert.equal(
    await manager.restoreCachedProxy(
      makeVideoAsset({ id: 'med_collide', name: 'Collide.mp4', sourceFingerprint: 'fp_proj_b_v2' }),
      whitespaceOpts
    ),
    null
  );

  // Differing fingerprint with unknown projectId -> must NOT delete cached row or revoke active URL
  assert.equal(
    await manager.loadValidCachedProxyBlob(
      makeVideoAsset({ id: 'med_collide', name: 'Collide.mp4', sourceFingerprint: 'fp_different_unknown' }),
      missingOpts
    ),
    null
  );
  assert.equal(
    await manager.restoreCachedProxy(
      makeVideoAsset({ id: 'med_collide', name: 'Collide.mp4', sourceFingerprint: 'fp_different_unknown' }),
      emptyOpts
    ),
    null
  );
  assert.equal(deleteCalls, 0, 'Unknown projectId must never delete cached proxy even on fingerprint mismatch');
  assert.equal(
    manager.getActiveProxyUrl('med_collide'),
    existingUrl,
    'Unknown projectId in restoreCachedProxy must not revoke an existing active proxy URL'
  );
  const intactAfterUnknown = await loadLocalProxyBlob('med_collide');
  assert.ok(intactAfterUnknown);
  assert.equal(intactAfterUnknown.writeToken, 'pw_proj_b_v2');

  // 4. Valid restoration for owning project (proj_b) still succeeds cleanly
  const validProjB = await manager.restoreCachedProxy(
    makeVideoAsset({
      id: 'med_collide',
      name: 'Collide.mp4',
      sourceFingerprint: 'fp_proj_b_v2',
    }),
    { projectId: 'proj_b' }
  );
  assert.ok(validProjB, 'Owning project proj_b must restore its valid cached proxy cleanly');
  assert.equal(validProjB.status.state, 'ready');
  assert.equal(
    await (
      await manager.loadValidCachedProxyBlob(
        makeVideoAsset({ id: 'med_collide', name: 'Collide.mp4', sourceFingerprint: 'fp_proj_b_v2' }),
        { projectId: 'proj_b' }
      )
    )?.blob.text(),
    'proj-b-proxy-bytes'
  );

  // 5. Same-project stale invalidation remains project- and write-token-scoped
  const staleProjB = await manager.loadValidCachedProxyBlob(
    makeVideoAsset({
      id: 'med_collide',
      name: 'Collide.mp4',
      sourceFingerprint: 'fp_proj_b_v3_relinked',
    }),
    { projectId: 'proj_b' }
  );
  assert.equal(staleProjB, null);
  assert.equal(deleteCalls, 1);
  assert.equal(
    await loadLocalProxyBlob('med_collide'),
    null,
    'Same-project stale proxy must be deleted using its exact projectId and writeToken'
  );

  manager.revokeAllProxyUrls();
  urls.assertNoDoubleRevocations();
  await assertUnrelatedProxyIntact();
});

// ============================================================================
// R. Fix 1 (Store End-to-End) — Hydration, project switching, backup restore,
//    and cloud-project restoration enforce project ownership on colliding IDs
// ============================================================================
test('R. Fix 1 (Store): Hydration, project switching, backup import, and cloud project loading isolate colliding mediaIds across projects', async () => {
  await localDb.projects.clear();
  await localDb.mediaBlobs.clear();
  await localDb.proxyBlobs.clear();
  await localDb.settings.clear();
  await localDb.recoverySnapshots.clear();

  const urls = createUrlTracker();
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  URL.createObjectURL = urls.createObjectURL as typeof URL.createObjectURL;
  URL.revokeObjectURL = urls.revokeObjectURL as typeof URL.revokeObjectURL;

  try {
    const projectA = {
      ...createInitialProject('Project Alpha'),
      id: 'proj_alpha',
      updatedAt: 2000,
    };
    const projectB = {
      ...createInitialProject('Project Beta'),
      id: 'proj_beta',
      updatedAt: 1000,
    };

    const assetAlpha = makeVideoAsset({
      id: 'med_shared_clip',
      name: 'Shared.mp4',
      sourceFingerprint: 'fp_alpha_v1',
    });
    const assetBeta = makeVideoAsset({
      id: 'med_shared_clip',
      name: 'Shared.mp4',
      sourceFingerprint: 'fp_beta_v2',
    });

    await saveLocalProject(projectB);
    await saveLocalProject(projectA); // makes proj_alpha lastProjectId

    // Store proj_alpha's media blob under med_shared_clip
    await saveLocalMediaBlob(projectA.id, assetAlpha, new Blob(['alpha-source-video']));

    // Meanwhile proj_beta owns a newer cached proxy under the SAME mediaId `med_shared_clip`
    await saveLocalProxyBlob({
      mediaId: 'med_shared_clip',
      projectId: projectB.id,
      sourceFingerprint: assetBeta.sourceFingerprint!,
      resolution: '480p',
      source: 'local-transcode',
      mimeType: 'video/webm',
      blob: new Blob(['beta-newer-proxy']),
      sizeBytes: 16,
      writeToken: 'pw_beta_v2',
    });

    // 1. Normal hydration of Project Alpha must NOT consume or delete Project Beta's proxy
    await useEditorStore.getState().hydrateFromStorage();
    let state = useEditorStore.getState();
    assert.equal(state.project.id, projectA.id);
    assert.equal(state.mediaAssets.length, 1);
    assert.equal(state.mediaAssets[0].id, 'med_shared_clip');
    assert.equal(
      state.mediaAssets[0].proxyObjectUrl,
      undefined,
      'Hydrating Project Alpha must not attach Project Beta cached proxy'
    );
    assert.equal(state.proxyStatuses['med_shared_clip'], undefined);
    let betaProxyRow = await loadLocalProxyBlob('med_shared_clip');
    assert.ok(betaProxyRow, 'Hydrating Project Alpha must not delete Project Beta newer proxy');
    assert.equal(betaProxyRow.projectId, projectB.id);
    assert.equal(betaProxyRow.writeToken, 'pw_beta_v2');

    // Even when Project Alpha's fingerprint happens to EQUAL Project Beta's proxy fingerprint,
    // Project Alpha hydration MUST STILL refuse cross-project consumption.
    await saveLocalMediaBlob(
      projectA.id,
      { ...assetAlpha, sourceFingerprint: assetBeta.sourceFingerprint },
      new Blob(['alpha-same-fp-source'])
    );
    await useEditorStore.getState().hydrateFromStorage();
    state = useEditorStore.getState();
    assert.equal(
      state.mediaAssets[0].proxyObjectUrl,
      undefined,
      'Hydrating Project Alpha must not attach Project Beta proxy even when fingerprints match'
    );
    betaProxyRow = await loadLocalProxyBlob('med_shared_clip');
    assert.ok(betaProxyRow);
    assert.equal(betaProxyRow.writeToken, 'pw_beta_v2');

    // 2. Project switching: switch to Project Beta (owning its media + proxy), then back to Project Alpha, then back to Project Beta
    await saveLocalMediaBlob(projectB.id, assetBeta, new Blob(['beta-source-video']));
    await useEditorStore.getState().loadProjectById(projectB.id);
    state = useEditorStore.getState();
    assert.equal(state.project.id, projectB.id);
    assert.equal(state.mediaAssets.length, 1);
    assert.ok(
      state.mediaAssets[0].proxyObjectUrl,
      'Switching to Project Beta must restore Project Beta own valid cached proxy'
    );
    assert.equal(state.proxyStatuses['med_shared_clip']?.state, 'ready');

    // Switch to a third project (Project Gamma) while Project Beta is active and has proxy registered.
    // Re-seed med_shared_clip media for proj_gamma to simulate colliding mediaId during switch.
    const projectGamma = {
      ...createInitialProject('Project Gamma'),
      id: 'proj_gamma',
      updatedAt: 3000,
    };
    await saveLocalProject(projectGamma);
    await saveLocalMediaBlob(
      projectGamma.id,
      makeVideoAsset({
        id: 'med_shared_clip',
        name: 'Gamma.mp4',
        sourceFingerprint: 'fp_gamma_v1',
      }),
      new Blob(['gamma-source-video'])
    );

    // Note: active project right now is STILL proj_beta; loadProjectById('proj_gamma') must use proj_gamma, NOT active proj_beta!
    await useEditorStore.getState().loadProjectById(projectGamma.id);
    state = useEditorStore.getState();
    assert.equal(state.project.id, projectGamma.id);
    assert.equal(
      state.mediaAssets[0].proxyObjectUrl,
      undefined,
      'Switching from Project Beta to Project Gamma must not attach Project Beta proxy'
    );
    betaProxyRow = await loadLocalProxyBlob('med_shared_clip');
    assert.ok(betaProxyRow, 'Switching to Project Gamma must leave Project Beta proxy intact');
    assert.equal(betaProxyRow.projectId, projectB.id);
    assert.equal(betaProxyRow.writeToken, 'pw_beta_v2');

    // Switch back to Project Beta and verify its proxy still restores cleanly
    await saveLocalMediaBlob(projectB.id, assetBeta, new Blob(['beta-source-video']));
    await useEditorStore.getState().loadProjectById(projectB.id);
    state = useEditorStore.getState();
    assert.equal(state.project.id, projectB.id);
    assert.ok(state.mediaAssets[0].proxyObjectUrl);
    assert.equal(state.proxyStatuses['med_shared_clip']?.state, 'ready');

    // 3. Backup restoration while Project Beta is active:
    // Import a backup for Project Alpha referencing `med_shared_clip`.
    // Must use restoredProject.id (`proj_alpha`), never active `proj_beta`.
    await saveLocalMediaBlob(projectA.id, assetAlpha, new Blob(['alpha-backup-source']));
    const backupJson = JSON.stringify(createProjectBackupPayload(projectA, [assetAlpha]));
    const backupRes = await useEditorStore.getState().importProjectBackupJson(backupJson);
    assert.equal(backupRes.ok, true);
    state = useEditorStore.getState();
    assert.equal(state.project.id, projectA.id);
    assert.equal(
      state.mediaAssets[0].proxyObjectUrl,
      undefined,
      'Backup restoration for Project Alpha must not attach Project Beta proxy'
    );
    betaProxyRow = await loadLocalProxyBlob('med_shared_clip');
    assert.ok(betaProxyRow, 'Backup restoration for Project Alpha must not delete Project Beta proxy');
    assert.equal(betaProxyRow.projectId, projectB.id);
    assert.equal(betaProxyRow.writeToken, 'pw_beta_v2');

    // 4. Cloud-project restoration while Project Beta is active:
    await saveLocalMediaBlob(projectB.id, assetBeta, new Blob(['beta-source-video']));
    await useEditorStore.getState().loadProjectById(projectB.id);
    assert.equal(useEditorStore.getState().project.id, projectB.id);

    // Load cloud project for Project Alpha (colliding mediaId in storage)
    await saveLocalMediaBlob(projectA.id, assetAlpha, new Blob(['alpha-cloud-source']));
    await useEditorStore.getState().loadCloudProjectData(projectA);
    state = useEditorStore.getState();
    assert.equal(state.project.id, projectA.id);
    assert.equal(
      state.mediaAssets[0].proxyObjectUrl,
      undefined,
      'Cloud project load for Project Alpha must not attach Project Beta proxy'
    );
    betaProxyRow = await loadLocalProxyBlob('med_shared_clip');
    assert.ok(betaProxyRow, 'Cloud project load must not delete Project Beta proxy');
    assert.equal(betaProxyRow.projectId, projectB.id);
    assert.equal(betaProxyRow.writeToken, 'pw_beta_v2');

    // Cloud project with empty/whitespace ID gets a fresh non-empty ID and never touches Project Beta's proxy
    await useEditorStore.getState().loadCloudProjectData({
      ...projectB,
      id: '   ',
      name: 'Cloud Empty ID',
    });
    state = useEditorStore.getState();
    assert.ok(state.project.id.trim().length > 0);
    assert.notEqual(state.project.id, projectB.id);
    assert.equal(state.mediaAssets.length, 0);
    betaProxyRow = await loadLocalProxyBlob('med_shared_clip');
    assert.ok(betaProxyRow);
    assert.equal(betaProxyRow.writeToken, 'pw_beta_v2');

    // Tear down store URLs cleanly
    proxyMediaManager.cancelAll();
    proxyMediaManager.revokeAllProxyUrls();
  } finally {
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
    await localDb.projects.clear();
    await localDb.mediaBlobs.clear();
    await localDb.proxyBlobs.clear();
    await localDb.settings.clear();
    await localDb.recoverySnapshots.clear();
  }
});

// ============================================================================
// S. Fix 2 — Cloud persistence rejection recovery & token-scoped cleanup safety
// ============================================================================
test('S. Fix 2: Cloud persistence failure cleans up only exact committed cloud write, preserves other tabs and AbortError, survives cleanup errors, and preserves normal cloud/local flows', async () => {
  await seedUnrelatedProxy();
  const urls = createUrlTracker();

  // --- S1: Cloud save rejects BEFORE writing -> unrelated/existing record survives, local fallback works ---
  await saveLocalProxyBlob({
    mediaId: 'med_s1',
    projectId: 'proj_a',
    sourceFingerprint: 'fp_s1_other_tab',
    resolution: '480p',
    source: 'free-cloud-ffmpeg',
    mimeType: 'video/mp4',
    blob: new Blob(['preexisting-row']),
    sizeBytes: 15,
    writeToken: 'pw_preexisting_other_tab',
  });

  const s1CleanupTokens: Array<string | undefined> = [];
  const s1SkippedDone = createDeferred<void>();
  let s1TokenCounter = 0;

  const managerS1 = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    // Disable local fallback first to inspect DB right after cloud save pre-write rejection
    canRunBackgroundTasks: () => ({ allowed: false, pressureLevel: 'high' }),
    createWriteToken: () => `pw_s1_cloud_${++s1TokenCounter}`,
    requestCloudPreviewProxy: async () => ({
      proxyUrl: 'https://cloud.test/s1.mp4',
      width: 854,
      height: 480,
      size: 12,
    }),
    fetchFn: (async () =>
      new Response(new Blob(['cloud-s1']), { status: 200 })) as ProxyMediaManagerDeps['fetchFn'],
    // Note: loadLocalProxyBlob returns null so cache check misses and cloud save path executes
    loadLocalProxyBlob: async () => null,
    saveLocalProxyBlob: async () => {
      throw new Error('IDB failed BEFORE writing row');
    },
    deleteLocalProxyBlobIfMatches: async (mediaId, projectId, fp, token) => {
      s1CleanupTokens.push(token);
      return deleteLocalProxyBlobIfMatches(mediaId, projectId, fp, token);
    },
  });

  managerS1.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_s1',
      name: 'S1.mp4',
      serverMediaId: 'srv_s1',
      sourceFingerprint: 'fp_s1_other_tab',
    }),
    sourceBlob: new Blob(['src-s1']),
    targetResolution: '480p',
    preferCloudProxy: true,
    onStatus: (s) => {
      if (s.state === 'skipped') s1SkippedDone.resolve();
    },
    onReady: () => {},
  });

  await s1SkippedDone.promise;
  assert.deepEqual(s1CleanupTokens, ['pw_s1_cloud_1']);
  const s1RowAfter = await loadLocalProxyBlob('med_s1');
  assert.ok(s1RowAfter, 'Pre-write cloud save rejection must NOT delete another tab existing row');
  assert.equal(s1RowAfter.writeToken, 'pw_preexisting_other_tab');

  // --- S2: Cloud save COMMITS and THEN rejects -> exact committed cloud row is removed;
  //         local fallback still works when allowed ---
  const s2Statuses: ProxyAssetStatus[] = [];
  const s2Done = createDeferred<void>();
  let s2SaveSettledBeforeCleanup = false;
  let s2SaveSettled = false;

  const managerS2SkipLocal = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: false, pressureLevel: 'high' }),
    createWriteToken: () => 'pw_s2_cloud_commit_reject',
    requestCloudPreviewProxy: async () => ({
      proxyUrl: 'https://cloud.test/s2.mp4',
      width: 854,
      height: 480,
      size: 16,
    }),
    fetchFn: (async () =>
      new Response(new Blob(['cloud-s2-committed']), { status: 200 })) as ProxyMediaManagerDeps['fetchFn'],
    saveLocalProxyBlob: async (record) => {
      // Commit record to IndexedDB FIRST, then reject
      await saveLocalProxyBlob(record);
      await new Promise((r) => setTimeout(r, 10));
      s2SaveSettled = true;
      throw new Error('Post-commit cloud persistence rejection');
    },
    deleteLocalProxyBlobIfMatches: async (mediaId, projectId, fp, token) => {
      s2SaveSettledBeforeCleanup = s2SaveSettled;
      return deleteLocalProxyBlobIfMatches(mediaId, projectId, fp, token);
    },
  });

  managerS2SkipLocal.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_s2_orphan_check',
      name: 'S2.mp4',
      serverMediaId: 'srv_s2',
      sourceFingerprint: 'fp_s2',
    }),
    sourceBlob: new Blob(['src-s2']),
    targetResolution: '480p',
    preferCloudProxy: true,
    onStatus: (s) => {
      s2Statuses.push(s);
      if (s.state === 'skipped') s2Done.resolve();
    },
    onReady: () => {},
  });

  await s2Done.promise;
  assert.equal(s2SaveSettledBeforeCleanup, true, 'Cleanup must wait for rejected cloud save promise to settle');
  assert.equal(
    await loadLocalProxyBlob('med_s2_orphan_check'),
    null,
    'Exact committed cloud proxy row must be deleted when cloud save rejects after committing'
  );

  // Verify local fallback succeeds after genuine cloud commit-then-reject failure
  const s2FallbackReady = createDeferred<string>();
  let s2FallbackTokens = 0;
  const managerS2Fallback = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    createWriteToken: () => `pw_s2_fb_${++s2FallbackTokens}`,
    requestCloudPreviewProxy: async () => ({
      proxyUrl: 'https://cloud.test/s2fb.mp4',
      width: 854,
      height: 480,
      size: 16,
    }),
    fetchFn: (async () =>
      new Response(new Blob(['cloud-s2-bad']), { status: 200 })) as ProxyMediaManagerDeps['fetchFn'],
    saveLocalProxyBlob: async (record) => {
      await saveLocalProxyBlob(record);
      if (record.source === 'free-cloud-ffmpeg') {
        throw new Error('Cloud post-commit failure');
      }
    },
    transcodeLocalProxy: async () => ({
      blob: new Blob(['local-fallback-recovered']),
      mimeType: 'video/webm',
    }),
  });

  managerS2Fallback.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_s2_fallback',
      name: 'S2Fallback.mp4',
      serverMediaId: 'srv_s2fb',
      sourceFingerprint: 'fp_s2fb',
    }),
    sourceBlob: new Blob(['src-s2fb']),
    targetResolution: '480p',
    preferCloudProxy: true,
    onStatus: () => {},
    onReady: (url) => s2FallbackReady.resolve(url),
  });

  const fbUrl = await s2FallbackReady.promise;
  assert.ok(fbUrl);
  const fbRow = await loadLocalProxyBlob('med_s2_fallback');
  assert.ok(fbRow);
  assert.equal(fbRow.source, 'local-transcode');
  assert.equal(fbRow.writeToken, 'pw_s2_fb_2');
  assert.equal(await fbRow.blob.text(), 'local-fallback-recovered');

  // --- S3: Another tab replaces the record BEFORE cleanup -> newer tokenized record survives ---
  const s3Done = createDeferred<void>();
  const s3CleanupTokens: Array<string | undefined> = [];

  const managerS3 = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: false, pressureLevel: 'high' }),
    createWriteToken: () => 'pw_s3_tab_a_cloud',
    requestCloudPreviewProxy: async () => ({
      proxyUrl: 'https://cloud.test/s3.mp4',
      width: 854,
      height: 480,
      size: 16,
    }),
    fetchFn: (async () =>
      new Response(new Blob(['tab-a-cloud-bytes']), { status: 200 })) as ProxyMediaManagerDeps['fetchFn'],
    saveLocalProxyBlob: async (record) => {
      // Tab A writes its cloud row...
      await saveLocalProxyBlob(record);
      // ...before Tab A rejects, Tab B overwrites the exact same mediaId/projectId/fingerprint with a newer token
      await saveLocalProxyBlob({
        ...record,
        blob: new Blob(['tab-b-newer-bytes']),
        sizeBytes: 17,
        writeToken: 'pw_s3_tab_b_newer',
      });
      throw new Error('Tab A cloud persistence rejected after Tab B replaced row');
    },
    deleteLocalProxyBlobIfMatches: async (mediaId, projectId, fp, token) => {
      s3CleanupTokens.push(token);
      return deleteLocalProxyBlobIfMatches(mediaId, projectId, fp, token);
    },
  });

  managerS3.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_s3_cross_tab',
      name: 'S3.mp4',
      serverMediaId: 'srv_s3',
      sourceFingerprint: 'fp_s3_identical',
    }),
    sourceBlob: new Blob(['src-s3']),
    targetResolution: '480p',
    preferCloudProxy: true,
    onStatus: (s) => {
      if (s.state === 'skipped') s3Done.resolve();
    },
    onReady: () => {},
  });

  await s3Done.promise;
  assert.deepEqual(s3CleanupTokens, ['pw_s3_tab_a_cloud']);
  const s3Row = await loadLocalProxyBlob('med_s3_cross_tab');
  assert.ok(s3Row, 'Tab B newer tokenized record must survive Tab A cloud recovery cleanup');
  assert.equal(s3Row.writeToken, 'pw_s3_tab_b_newer');
  assert.equal(await s3Row.blob.text(), 'tab-b-newer-bytes');

  // --- S4: Cloud save commits and rejects WHILE cancellation is active ---
  const s4SaveStarted = createDeferred<void>();
  const s4ReleaseReject = createDeferred<void>();
  const s4SentinelDone = createDeferred<void>();
  let s4CleanupCount = 0;
  let s4LocalFallbackCalled = false;
  let s4ReadyOrErrorFired = false;

  const managerS4 = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    createWriteToken: () => 'pw_s4_cancelled_cloud',
    requestCloudPreviewProxy: async () => ({
      proxyUrl: 'https://cloud.test/s4.mp4',
      width: 854,
      height: 480,
      size: 16,
    }),
    fetchFn: (async () =>
      new Response(new Blob(['s4-cloud-committed']), { status: 200 })) as ProxyMediaManagerDeps['fetchFn'],
    saveLocalProxyBlob: async (record) => {
      await saveLocalProxyBlob(record);
      if (record.mediaId === 'med_s4_cancel_reject') {
        s4SaveStarted.resolve();
        await s4ReleaseReject.promise;
        throw new Error('Cloud save rejected while cancelled');
      }
    },
    transcodeLocalProxy: async (_blob, asset) => {
      if (asset.id === 'med_s4_cancel_reject') {
        s4LocalFallbackCalled = true;
      }
      return { blob: new Blob(['s4-sentinel']), mimeType: 'video/webm' };
    },
    deleteLocalProxyBlobIfMatches: async (mediaId, projectId, fp, token) => {
      if (mediaId === 'med_s4_cancel_reject') s4CleanupCount += 1;
      return deleteLocalProxyBlobIfMatches(mediaId, projectId, fp, token);
    },
  });

  managerS4.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_s4_cancel_reject',
      name: 'S4.mp4',
      serverMediaId: 'srv_s4',
      sourceFingerprint: 'fp_s4',
    }),
    sourceBlob: new Blob(['src-s4']),
    targetResolution: '480p',
    preferCloudProxy: true,
    onStatus: (s) => {
      if (s.state === 'error' || s.state === 'ready') s4ReadyOrErrorFired = true;
    },
    onReady: () => {
      s4ReadyOrErrorFired = true;
    },
  });

  await s4SaveStarted.promise;
  managerS4.cancelMedia('med_s4_cancel_reject');
  managerS4.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_s4_sentinel',
      name: 'S4Sentinel.mp4',
      sourceFingerprint: 'fp_s4_sentinel',
    }),
    sourceBlob: new Blob(['sentinel']),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: () => s4SentinelDone.resolve(),
  });
  s4ReleaseReject.resolve();

  await s4SentinelDone.promise;
  assert.equal(s4CleanupCount, 1, 'Cloud save rejection while cancelled must run token-scoped cleanup exactly once');
  assert.equal(s4LocalFallbackCalled, false, 'Cancelled cloud save rejection must not fall back to local transcode');
  assert.equal(s4ReadyOrErrorFired, false, 'Cancelled cloud save rejection must not emit ready or error');
  assert.equal(await loadLocalProxyBlob('med_s4_cancel_reject'), null);

  // --- S5: Cleanup itself throws during cloud persistence recovery -> queue stays healthy
  //         and original persistence error (non-abort AND AbortError) is NOT hidden ---
  const s5LocalFallbackReady = createDeferred<string>();
  const s5AbortSentinelDone = createDeferred<void>();
  let s5AbortLocalFallbackCalled = false;
  let s5AbortErrorEmitted = false;

  const managerS5 = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    canRunBackgroundTasks: () => ({ allowed: true, pressureLevel: 'nominal' }),
    requestCloudPreviewProxy: async (serverId) => ({
      proxyUrl: `https://cloud.test/${serverId}.mp4`,
      width: 854,
      height: 480,
      size: 16,
    }),
    fetchFn: (async () =>
      new Response(new Blob(['s5-cloud']), { status: 200 })) as ProxyMediaManagerDeps['fetchFn'],
    saveLocalProxyBlob: async (record) => {
      if (record.mediaId === 'med_s5_non_abort' && record.source === 'free-cloud-ffmpeg') {
        throw new Error('Original non-abort cloud save error');
      }
      if (record.mediaId === 'med_s5_abort_err' && record.source === 'free-cloud-ffmpeg') {
        throw new DOMException('Original AbortError from cloud save', 'AbortError');
      }
      await saveLocalProxyBlob(record);
    },
    deleteLocalProxyBlobIfMatches: async () => {
      throw new Error('Simulated IndexedDB cleanup transaction error');
    },
    transcodeLocalProxy: async (_blob, asset) => {
      if (asset.id === 'med_s5_abort_err') {
        s5AbortLocalFallbackCalled = true;
      }
      return { blob: new Blob([`local-${asset.id}`]), mimeType: 'video/webm' };
    },
  });

  // S5a: Non-abort cloud save error + throwing cleanup -> still falls back to local transcode cleanly
  managerS5.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_s5_non_abort',
      name: 'S5NonAbort.mp4',
      serverMediaId: 'srv_s5a',
      sourceFingerprint: 'fp_s5a',
    }),
    sourceBlob: new Blob(['src-s5a']),
    targetResolution: '480p',
    preferCloudProxy: true,
    onStatus: () => {},
    onReady: (url) => s5LocalFallbackReady.resolve(url),
  });
  assert.ok(await s5LocalFallbackReady.promise, 'Non-abort cloud error with throwing cleanup must still fall back to local transcode');

  // S5b: AbortError from cloud save + throwing cleanup -> AbortError is NOT masked, no local fallback, sentinel drains
  managerS5.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_s5_abort_err',
      name: 'S5Abort.mp4',
      serverMediaId: 'srv_s5b',
      sourceFingerprint: 'fp_s5b',
    }),
    sourceBlob: new Blob(['src-s5b']),
    targetResolution: '480p',
    preferCloudProxy: true,
    onStatus: (s) => {
      if (s.state === 'error' || s.state === 'ready') s5AbortErrorEmitted = true;
    },
    onReady: () => {
      s5AbortErrorEmitted = true;
    },
  });
  managerS5.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_s5_sentinel',
      name: 'S5Sentinel.mp4',
      sourceFingerprint: 'fp_s5_sentinel',
    }),
    sourceBlob: new Blob(['sentinel']),
    targetResolution: '480p',
    preferCloudProxy: false,
    onStatus: () => {},
    onReady: () => s5AbortSentinelDone.resolve(),
  });

  await s5AbortSentinelDone.promise;
  assert.equal(
    s5AbortLocalFallbackCalled,
    false,
    'Cleanup error must NOT hide original AbortError or trigger local fallback'
  );
  assert.equal(s5AbortErrorEmitted, false);

  // --- S6: Normal cloud save still succeeds cleanly with zero cleanup deletions ---
  const s6Ready = createDeferred<string>();
  let s6DeleteCalls = 0;

  const managerS6 = new ProxyMediaManager({
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    createWriteToken: () => 'pw_s6_cloud_ok',
    requestCloudPreviewProxy: async () => ({
      proxyUrl: 'https://cloud.test/s6-ok.mp4',
      width: 854,
      height: 480,
      size: 16,
    }),
    fetchFn: (async () =>
      new Response(new Blob(['s6-normal-cloud-ok']), { status: 200 })) as ProxyMediaManagerDeps['fetchFn'],
    deleteLocalProxyBlobIfMatches: async (mediaId, projectId, fp, token) => {
      s6DeleteCalls += 1;
      return deleteLocalProxyBlobIfMatches(mediaId, projectId, fp, token);
    },
  });

  managerS6.enqueue({
    projectId: 'proj_a',
    asset: makeVideoAsset({
      id: 'med_s6_normal',
      name: 'S6Ok.mp4',
      serverMediaId: 'srv_s6',
      sourceFingerprint: 'fp_s6',
    }),
    sourceBlob: new Blob(['src-s6']),
    targetResolution: '480p',
    preferCloudProxy: true,
    onStatus: () => {},
    onReady: (url) => s6Ready.resolve(url),
  });

  assert.ok(await s6Ready.promise);
  assert.equal(s6DeleteCalls, 0);
  const s6Row = await loadLocalProxyBlob('med_s6_normal');
  assert.ok(s6Row);
  assert.equal(s6Row.source, 'free-cloud-ffmpeg');
  assert.equal(s6Row.writeToken, 'pw_s6_cloud_ok');
  assert.equal(await s6Row.blob.text(), 's6-normal-cloud-ok');

  managerS1.revokeAllProxyUrls();
  managerS2SkipLocal.revokeAllProxyUrls();
  managerS2Fallback.revokeAllProxyUrls();
  managerS3.revokeAllProxyUrls();
  managerS4.revokeAllProxyUrls();
  managerS5.revokeAllProxyUrls();
  managerS6.revokeAllProxyUrls();
  urls.assertNoDoubleRevocations();
  await assertUnrelatedProxyIntact();

  // Final cleanup of test DB
  await localDb.mediaBlobs.clear();
  await localDb.proxyBlobs.clear();
});
