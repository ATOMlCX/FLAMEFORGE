import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeSpeedRampMultiplier,
  insertClipWithRipple,
  overwriteClipOnTrack,
  rippleDeleteClips,
  secondsToTimecode,
  snapToFrame,
  splitClipAtTime,
  trimClipBounds,
} from './timebase';
import { evaluateClipAtLocalTime } from './keyframes';
import {
  insertRippleHybrid,
  overwriteClipHybrid,
  rippleDeleteHybrid,
  splitClipHybrid,
  trimClipHybrid,
} from './hybridTimelineOps';
import { enginePerformanceMonitor } from './dualEngine';
import { rustEngineBridge, type RustBridgeAdapter, type RustEngineCapabilities } from './rustBridge';
import type { TimelineClip } from '../types/project';

interface ParityFixtures {
  tolerances: { timeSec: number; scalar: number; bezier: number };
  snapToFrameCases: Array<{ seconds: number; fps: number; expected: number }>;
  timecodeCases: Array<{ seconds: number; fps: number; expected: string }>;
  speedRampCases: Array<{ preset: 'none' | 'hero_slow' | 'ramp_in' | 'ramp_out' | 'pulse'; progress: number; expected: number }>;
  splitCase: {
    fps: number;
    splitTime: number;
    newId: string;
    clip: TimelineClip;
    expected: {
      leftDuration: number;
      leftSourceOut: number;
      rightStartTime: number;
      rightDuration: number;
      rightSourceIn: number;
      leftKeyframeCount: number;
      rightKeyframeCount: number;
      rightFirstKeyframeTime: number;
    };
  };
  trimCases: {
    fps: number;
    leftEdgeClampSourceZero: {
      newTime: number;
      expectedStartTime: number;
      expectedDuration: number;
      expectedSourceIn: number;
    };
    rightEdgeMaxMediaClamp: {
      newTime: number;
      maxMediaDuration: number;
      expectedDuration: number;
      expectedSourceOut: number;
    };
  };
  keyframeCases: {
    clip: TimelineClip;
    samples: Array<{ localTime: number; x: number; y: number; rotation: number; opacity: number }>;
  };
}

const FIXTURES: ParityFixtures = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'src/engine/parityFixtures.json'), 'utf8')
) as ParityFixtures;

function createParityReferenceRustAdapter(target: 'rust-native' | 'rust-wasm' = 'rust-wasm'): {
  adapter: RustBridgeAdapter;
  dispatchedOps: string[];
} {
  const dispatchedOps: string[] = [];
  const isNative = target === 'rust-native';
  const caps: RustEngineCapabilities = {
    engineId: target,
    protocolVersion: '1.0.0',
    schemaVersion: 1,
    crates: ['ff-core', 'ff-timeline', 'ff-render', 'ff-effects', 'ff-export'],
    supportsTimelineMath: true,
    supportsKeyframeEval: true,
    supportsRenderPlan: true,
    supportsEffectValidation: isNative,
    supportsAudioEnvelope: false,
    supportsExportPlan: isNative,
    supportsWasmThreads: false,
  };

  const adapter: RustBridgeAdapter = {
    target,
    getInfo: async () => caps,
    dispatchTimelineJson: async (payloadJson: string) => {
      const cmd = JSON.parse(payloadJson) as Record<string, unknown>;
      const op = String(cmd.op || '');
      dispatchedOps.push(op);

      let result: unknown = null;
      if (op === 'snap_to_frame') {
        result = snapToFrame(Number(cmd.seconds), Number(cmd.fps));
      } else if (op === 'split_clip') {
        result = splitClipAtTime(
          cmd.clip as TimelineClip,
          Number(cmd.split_time),
          Number(cmd.fps),
          String(cmd.new_id)
        );
      } else if (op === 'trim_clip') {
        result = trimClipBounds(
          cmd.clip as TimelineClip,
          cmd.edge as 'left' | 'right',
          Number(cmd.new_time),
          Number(cmd.fps),
          typeof cmd.max_media_duration === 'number' ? cmd.max_media_duration : undefined
        );
      } else if (op === 'ripple_delete') {
        result = rippleDeleteClips(
          cmd.clips as TimelineClip[],
          cmd.clip_ids as string[],
          Number(cmd.fps)
        );
      } else if (op === 'insert_ripple') {
        result = insertClipWithRipple(
          cmd.clips as TimelineClip[],
          cmd.new_clip as TimelineClip,
          Number(cmd.fps)
        );
      } else if (op === 'overwrite_clip') {
        result = overwriteClipOnTrack(
          cmd.clips as TimelineClip[],
          cmd.new_clip as TimelineClip,
          Number(cmd.fps)
        );
      } else {
        throw new Error(`Unsupported mock op: ${op}`);
      }

      return JSON.stringify({ ok: true, engine: target, result });
    },
  };

  return { adapter, dispatchedOps };
}

test('Cross-engine parity: shared fixtures match TS timebase, speed ramps, split, trim, ripple, overwrite, and keyframes', () => {
  const { timeSec, scalar, bezier } = FIXTURES.tolerances;

  // 1. Timebase snapping + invalid NaN handling
  for (const c of FIXTURES.snapToFrameCases) {
    assert.ok(Math.abs(snapToFrame(c.seconds, c.fps) - c.expected) <= timeSec);
  }
  assert.equal(snapToFrame(Number.NaN, 30), 0);
  assert.equal(snapToFrame(1.0, Number.NaN), 1.0);

  // 2. Timecode formatting
  for (const c of FIXTURES.timecodeCases) {
    assert.equal(secondsToTimecode(c.seconds, c.fps), c.expected);
  }

  // 3. Speed ramps
  for (const c of FIXTURES.speedRampCases) {
    const actual = computeSpeedRampMultiplier(c.preset, c.progress);
    assert.ok(Math.abs(actual - c.expected) <= scalar, `ramp ${c.preset}@${c.progress}: ${actual} vs ${c.expected}`);
  }

  // 4. Split clip with 2x speed, keyframes, transitions, custom fields, and boundary rejection
  const { clip, fps, splitTime, newId, expected } = FIXTURES.splitCase;
  const split = splitClipAtTime(clip, splitTime, fps, newId);
  assert.ok(split);
  const [left, right] = split;
  assert.ok(Math.abs(left.duration - expected.leftDuration) <= timeSec);
  assert.ok(Math.abs(left.sourceOut - expected.leftSourceOut) <= timeSec);
  assert.ok(Math.abs(right.startTime - expected.rightStartTime) <= timeSec);
  assert.ok(Math.abs(right.duration - expected.rightDuration) <= timeSec);
  assert.ok(Math.abs(right.sourceIn - expected.rightSourceIn) <= timeSec);
  assert.equal(left.keyframes.length, expected.leftKeyframeCount);
  assert.equal(right.keyframes.length, expected.rightKeyframeCount);
  assert.ok(Math.abs(right.keyframes[0].time - expected.rightFirstKeyframeTime) <= timeSec);
  assert.equal(left.transitionOut, null);
  assert.equal(right.transitionIn, null);
  assert.equal(splitClipAtTime(clip, clip.startTime + 0.05, fps, 'bad'), null);
  assert.equal(splitClipAtTime(clip, clip.startTime + clip.duration - 0.05, fps, 'bad'), null);

  // 5. Trim left (clamp sourceIn=0) & right (clamp maxMediaDuration)
  const trimLeftExp = FIXTURES.trimCases.leftEdgeClampSourceZero;
  const trimmedLeft = trimClipBounds(clip, 'left', trimLeftExp.newTime, fps);
  assert.ok(Math.abs(trimmedLeft.startTime - trimLeftExp.expectedStartTime) <= timeSec);
  assert.ok(Math.abs(trimmedLeft.duration - trimLeftExp.expectedDuration) <= timeSec);
  assert.ok(Math.abs(trimmedLeft.sourceIn - trimLeftExp.expectedSourceIn) <= timeSec);

  const trimRightExp = FIXTURES.trimCases.rightEdgeMaxMediaClamp;
  const trimmedRight = trimClipBounds(clip, 'right', trimRightExp.newTime, fps, trimRightExp.maxMediaDuration);
  assert.ok(Math.abs(trimmedRight.duration - trimRightExp.expectedDuration) <= timeSec);
  assert.ok(Math.abs(trimmedRight.sourceOut - trimRightExp.expectedSourceOut) <= timeSec);

  // 6. Ripple delete, insert ripple, overwrite middle split
  const inserted = insertClipWithRipple([left, right], { ...left, id: 'ins_clip' }, fps);
  assert.equal(inserted.length, 3);
  const afterRipple = rippleDeleteClips([left, right], [left.id], fps);
  assert.equal(afterRipple.length, 1);
  assert.ok(Math.abs(afterRipple[0].startTime - left.startTime) <= timeSec);

  const midOverlay: TimelineClip = { ...clip, id: 'ovr_mid', startTime: 2.0, duration: 1.0 };
  const overwritten = overwriteClipOnTrack([clip], midOverlay, fps);
  assert.equal(overwritten.length, 3);

  // 7. Keyframe easing parity (linear, easeIn, easeOut, easeInOut, cubic bezier, unsorted, bounds)
  for (const s of FIXTURES.keyframeCases.samples) {
    const evalState = evaluateClipAtLocalTime(FIXTURES.keyframeCases.clip, s.localTime);
    assert.ok(Math.abs(evalState.x - s.x) <= bezier, `x@${s.localTime}: ${evalState.x} vs ${s.x}`);
    assert.ok(Math.abs(evalState.y - s.y) <= bezier, `y@${s.localTime}: ${evalState.y} vs ${s.y}`);
    assert.ok(Math.abs(evalState.rotation - s.rotation) <= bezier, `rot@${s.localTime}`);
    assert.ok(Math.abs(evalState.opacity - s.opacity) <= bezier, `op@${s.localTime}`);
  }
});

test('Dual-Engine hybrid timeline operations route to verified Rust in Lite mode and safely fall back to TS Pro on failure', async () => {
  enginePerformanceMonitor.clear();
  const { adapter, dispatchedOps } = createParityReferenceRustAdapter('rust-wasm');
  const status = await rustEngineBridge.setCustomAdapter(adapter);
  assert.equal(status.available, true);
  assert.equal(status.verifiedSelfTest, true);

  try {
    const { clip, fps, splitTime, newId } = FIXTURES.splitCase;

    // Lite mode routes real timeline edits through the verified Rust bridge
    const splitRes = await splitClipHybrid(clip, splitTime, fps, newId, {
      preference: 'lite',
      clipCount: 1,
    });
    assert.equal(splitRes.engineUsed, 'rust-wasm');
    assert.equal(splitRes.fallbackTriggered, false);
    assert.ok(splitRes.result);
    assert.ok(dispatchedOps.includes('split_clip'));

    const trimRes = await trimClipHybrid(clip, 'right', 12.0, fps, 7.0, {
      preference: 'lite',
      clipCount: 2,
    });
    assert.equal(trimRes.engineUsed, 'rust-wasm');
    assert.equal(trimRes.result.sourceOut, 7.0);

    const rippleRes = await rippleDeleteHybrid(
      [splitRes.result[0], splitRes.result[1]],
      [splitRes.result[0].id],
      fps,
      { preference: 'lite', clipCount: 2 }
    );
    assert.equal(rippleRes.engineUsed, 'rust-wasm');
    assert.equal(rippleRes.result.length, 1);

    const insertRes = await insertRippleHybrid(
      [splitRes.result[0]],
      { ...splitRes.result[1], startTime: splitRes.result[0].startTime },
      fps,
      { preference: 'lite', clipCount: 1 }
    );
    assert.equal(insertRes.engineUsed, 'rust-wasm');
    assert.equal(insertRes.result.length, 2);

    const overwriteRes = await overwriteClipHybrid(
      [clip],
      { ...clip, id: 'ovr_1', startTime: 2.0, duration: 1.0 },
      fps,
      { preference: 'lite', clipCount: 1 }
    );
    assert.equal(overwriteRes.engineUsed, 'rust-wasm');
    assert.equal(overwriteRes.result.length, 3);
    assert.ok(rustEngineBridge.getStatus().executedRustOps >= 5);

    // Pro mode stays in TypeScript Pro for small timelines
    const proRes = await splitClipHybrid(clip, splitTime, fps, 'pro_split', {
      preference: 'pro',
      clipCount: 2,
    });
    assert.equal(proRes.engineUsed, 'ts-pro');
    assert.ok(proRes.result);

    // Inject failing adapter -> must transparently fall back to TypeScript Pro with identical result
    await rustEngineBridge.setCustomAdapter({
      target: 'rust-wasm',
      getInfo: adapter.getInfo,
      dispatchTimelineJson: async (payloadJson) => {
        const parsed = JSON.parse(payloadJson) as { op?: string };
        if (parsed.op === 'snap_to_frame') {
          return adapter.dispatchTimelineJson(payloadJson);
        }
        throw new Error('Simulated Rust runtime trap');
      },
    });
    const fallbackRes = await splitClipHybrid(clip, splitTime, fps, newId, {
      preference: 'lite',
      clipCount: 1,
    });
    assert.equal(fallbackRes.engineUsed, 'ts-pro');
    assert.equal(fallbackRes.fallbackTriggered, true);
    assert.ok(fallbackRes.result);
    assert.equal(fallbackRes.result[0].duration, splitRes.result[0].duration);
  } finally {
    await rustEngineBridge.setCustomAdapter(null);
    enginePerformanceMonitor.clear();
  }
});
