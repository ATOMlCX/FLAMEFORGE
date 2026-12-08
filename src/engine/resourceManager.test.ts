import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AdaptiveResourceManager,
  assessMemoryPressure,
  computeResourceBudget,
  planMediaBufferStrategy,
} from './resourceManager';
import { PreviewFrameCache } from './frameCache';

test('assessMemoryPressure handles missing browser RAM telemetry honestly without fabricating figures', () => {
  const assessment = assessMemoryPressure({
    jsHeapUsedMB: null,
    jsHeapLimitMB: null,
    deviceMemoryGBHint: null,
  });
  assert.equal(assessment.ramTelemetryAvailable, false);
  assert.equal(assessment.heapUsageRatio, null);
  assert.equal(assessment.level, 'normal');
  assert.ok(assessment.reasons.some((r) => /not exposed/i.test(r)));

  const highHeap = assessMemoryPressure({
    jsHeapUsedMB: 900,
    jsHeapLimitMB: 1024,
  });
  assert.equal(highHeap.ramTelemetryAvailable, true);
  assert.equal(highHeap.level, 'critical');
});

test('AdaptiveResourceManager shrinks frame caches and closes evicted buffers under memory pressure', () => {
  const manager = new AdaptiveResourceManager(false);
  const cache = new PreviewFrameCache<{ id: number; close: () => void }>(24);
  let closed = 0;

  for (let i = 0; i < 20; i++) {
    cache.set(`f_${i}`, {
      id: i,
      close: () => {
        closed += 1;
      },
    });
  }
  assert.equal(cache.size, 20);

  const unregister = manager.registerCache({
    id: 'test-viewport-cache',
    getSize: () => cache.size,
    trimToLimit: (limit) => cache.trimToLimit(limit),
    clear: () => cache.clear(),
  });

  // Switch to critical pressure -> cache must shrink to <= 4 entries and dispose evicted bitmaps
  const snapCritical = manager.updateTelemetry({
    jsHeapUsedMB: 920,
    jsHeapLimitMB: 1000,
  });
  assert.equal(snapCritical.budget.pressure, 'critical');
  assert.equal(snapCritical.budget.maxFrameCacheEntries, 4);
  assert.equal(cache.size, 4);
  assert.equal(closed, 16);

  // Explicit cache release frees remaining entries
  const released = manager.releaseAllCaches();
  assert.equal(released, 4);
  assert.equal(cache.size, 0);
  assert.equal(closed, 20);

  unregister();
});

test('AdaptiveResourceManager prioritizes high tasks, defers low background work under pressure, and supports AbortSignal', async () => {
  const manager = new AdaptiveResourceManager(true);

  // Under elevated pressure, low-priority background work is deferred while high-priority succeeds
  manager.updateTelemetry({ jsHeapUsedMB: 720, jsHeapLimitMB: 1000 });
  await assert.rejects(
    manager.runManagedTask({
      priority: 'low',
      label: 'background-thumbnails',
      task: async () => 'done',
    }),
    /Deferred background task/i
  );

  const highVal = await manager.runManagedTask({
    priority: 'high',
    label: 'visible-playhead-seek',
    task: async () => 'ok',
  });
  assert.equal(highVal, 'ok');

  // Cancellation via AbortSignal aborts cleanly
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    manager.runManagedTask({
      priority: 'normal',
      label: 'cancelled-preview',
      signal: controller.signal,
      task: async () => 'never',
    }),
    /Task cancelled/i
  );
});

test('planMediaBufferStrategy refuses loading large video files wholly into RAM', () => {
  const normalBudget = computeResourceBudget('normal', false);
  const criticalBudget = computeResourceBudget('critical', true);

  const largeFilePlan = planMediaBufferStrategy(600 * 1024 * 1024, normalBudget);
  assert.equal(largeFilePlan.allowFullMemoryLoad, false);
  assert.equal(largeFilePlan.strategy, 'chunked-slice-stream');
  assert.ok(largeFilePlan.chunkCount >= 75);

  const criticalPlan = planMediaBufferStrategy(50 * 1024 * 1024, criticalBudget);
  assert.equal(criticalPlan.chunkBytes, 2 * 1024 * 1024);
  assert.equal(criticalPlan.allowFullMemoryLoad, false);
});

test('AdaptiveResourceManager keeps dynamic cache limits enforced on subsequent inserts and defers queued low tasks on pressure spike', async () => {
  const manager = new AdaptiveResourceManager(false);
  const cache = new PreviewFrameCache<{ close: () => void }>(24);
  let closed = 0;

  const unregister = manager.registerCache({
    id: 'dynamic-cap-cache',
    getSize: () => cache.size,
    trimToLimit: (limit) => cache.setMaxEntries(limit),
    clear: () => cache.clear(),
  });

  manager.updateTelemetry({ jsHeapUsedMB: 910, jsHeapLimitMB: 1000 });
  for (let i = 0; i < 12; i++) {
    cache.set(`frame_${i}`, {
      close: () => {
        closed += 1;
      },
    });
  }
  assert.equal(cache.size, 4);
  assert.equal(closed, 8);

  // Reset to normal pressure so concurrency = 1 in lite mode + pressure escalation test
  const manager2 = new AdaptiveResourceManager(true);
  manager2.updateTelemetry({ jsHeapUsedMB: 100, jsHeapLimitMB: 1000 });
  let releaseBlocker!: () => void;
  const blocker = new Promise<void>((r) => {
    releaseBlocker = r;
  });

  // Occupy both normal-lite slots (maxConcurrentTasks = 2)
  const slot1 = manager2.runManagedTask({ priority: 'high', label: 'slot-1', task: async () => blocker });
  const slot2 = manager2.runManagedTask({ priority: 'high', label: 'slot-2', task: async () => blocker });

  // Queue a low-priority background job while pressure is still normal
  const queuedLow = manager2.runManagedTask({
    priority: 'low',
    label: 'queued-bg-job',
    task: async () => 'should-not-run',
  });

  // Escalate memory pressure to critical before slots free up
  manager2.updateTelemetry({ jsHeapUsedMB: 950, jsHeapLimitMB: 1000 });
  releaseBlocker();
  await Promise.all([slot1, slot2]);

  await assert.rejects(queuedLow, /Deferred background task/i);
  unregister();
});

test('AdaptiveResourceManager cancels queued tasks mid-queue without hanging and switches Pro/Lite budgets safely', async () => {
  const manager = new AdaptiveResourceManager(false);
  manager.updateTelemetry({ jsHeapUsedMB: 200, jsHeapLimitMB: 1000 });
  assert.equal(manager.getSnapshot().budget.maxConcurrentTasks, 3);

  // Switch to Lite mode mid-session and confirm cache budget tightens without corrupting registered cache
  const cache = new PreviewFrameCache<{ id: number; close: () => void }>(24);
  let closed = 0;
  for (let i = 0; i < 16; i++) {
    cache.set(`k_${i}`, {
      id: i,
      close: () => {
        closed += 1;
      },
    });
  }
  const unregister = manager.registerCache({
    id: 'mode-switch-cache',
    getSize: () => cache.size,
    trimToLimit: (limit) => cache.setMaxEntries(limit),
    clear: () => cache.clear(),
  });

  const liteSnap = manager.setLiteMode(true);
  assert.equal(liteSnap.budget.maxFrameCacheEntries, 14);
  assert.equal(cache.size, 14);
  assert.equal(closed, 2);

  // Occupy Lite concurrency slots (2) and cancel a 3rd queued task mid-queue
  let releaseSlots!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseSlots = resolve;
  });
  const active1 = manager.runManagedTask({ priority: 'high', label: 'active-1', task: async () => gate });
  const active2 = manager.runManagedTask({ priority: 'high', label: 'active-2', task: async () => gate });

  const abortCtrl = new AbortController();
  const cancelledQueued = manager.runManagedTask({
    priority: 'normal',
    label: 'queued-to-cancel',
    signal: abortCtrl.signal,
    task: async () => 'must-not-run',
  });
  const survivingQueued = manager.runManagedTask({
    priority: 'normal',
    label: 'queued-survivor',
    task: async () => 'survived',
  });

  // Cancel mid-queue before active slots finish
  abortCtrl.abort();
  await assert.rejects(cancelledQueued, /Task cancelled/i);

  releaseSlots();
  await Promise.all([active1, active2]);
  assert.equal(await survivingQueued, 'survived');

  // Switch back to Pro mode
  const proSnap = manager.setLiteMode(false);
  assert.equal(proSnap.budget.maxConcurrentTasks, 3);
  unregister();
});

test('Worker clients (mediaWorkerClient & ScopeAnalysisRunner) handle cancellation and dispose cleanly', async () => {
  const { analyzePcmOffMainThread } = await import('./mediaWorkerClient');
  const { ScopeAnalysisRunner } = await import('./scopesWorker');

  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    () => analyzePcmOffMainThread(new Float32Array(2048), 48000, 64, aborted.signal),
    (err: unknown) => err instanceof DOMException && err.name === 'AbortError'
  );

  // Non-aborted analysis succeeds via sync fallback in Node.js (no Worker global)
  const pcm = new Float32Array(4096);
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.sin(i * 0.05) * 0.5;
  const res = await analyzePcmOffMainThread(pcm, 48000, 32);
  assert.equal(res.ranInWorker, false);
  assert.equal(res.waveform.length, 32);

  // ScopeAnalysisRunner disposes cleanly without hanging
  const runner = new ScopeAnalysisRunner();
  const fakeImageData = {
    width: 4,
    height: 4,
    data: new Uint8ClampedArray(4 * 4 * 4).fill(128),
  } as unknown as ImageData;
  const analysis = await runner.analyze(fakeImageData);
  assert.ok(analysis.sampledPixels > 0);
  runner.dispose();
  assert.equal(runner.isBusy, false);
});

