import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultAudio,
  createDefaultColorGrade,
  createDefaultSpeed,
  createDefaultTransform,
  createInitialProject,
  type TimelineClip,
} from '../types/project';
import {
  computeProjectDuration,
  findSnapTime,
  insertClipWithRipple,
  overwriteClipOnTrack,
  rippleDeleteClips,
  secondsToTimecode,
  snapToFrame,
  splitClipAtTime,
  trimClipBounds,
} from './timebase';
import { applyEasing, evaluateCubicBezier, evaluateKeyframes } from './keyframes';
import { generateSRT, parseSRT } from './srt';
import { applyAIEditPlan, validateAIEditPlan } from './aiOperations';

function makeVideoClip(id: string, startTime: number, duration: number, trackId = 'trk_vid_1'): TimelineClip {
  return {
    id,
    mediaId: 'med_1',
    kind: 'video',
    name: `Clip ${id}`,
    trackId,
    startTime,
    duration,
    sourceIn: 0,
    sourceOut: duration,
    transform: createDefaultTransform(),
    speed: createDefaultSpeed(),
    color: createDefaultColorGrade(),
    effects: [],
    transitionIn: null,
    transitionOut: null,
    keyframes: [],
    audio: createDefaultAudio(),
  };
}

test('timebase: frame snapping and SMPTE timecode formatting', () => {
  assert.equal(secondsToTimecode(0, 30), '00:00:00:00');
  assert.equal(secondsToTimecode(65.5, 30), '00:01:05:15');
  assert.equal(secondsToTimecode(3661, 24), '01:01:01:00');
  assert.equal(snapToFrame(1.034, 30), 1.0333333333333334);
});

test('timebase: splitClipAtTime divides clip, source points, and keyframes accurately', () => {
  const clip = makeVideoClip('c1', 2, 6);
  clip.keyframes = [
    { id: 'k1', time: 1, property: 'opacity', value: 0.5, easing: 'linear' },
    { id: 'k2', time: 4, property: 'opacity', value: 1.0, easing: 'linear' },
  ];
  const split = splitClipAtTime(clip, 5, 30, 'c2');
  assert.ok(split);
  const [left, right] = split;
  assert.equal(left.startTime, 2);
  assert.equal(left.duration, 3);
  assert.equal(left.sourceOut, 3);
  assert.equal(left.keyframes.length, 1);

  assert.equal(right.id, 'c2');
  assert.equal(right.startTime, 5);
  assert.equal(right.duration, 3);
  assert.equal(right.sourceIn, 3);
  assert.equal(right.sourceOut, 6);
  assert.equal(right.keyframes.length, 1);
  assert.equal(right.keyframes[0].time, 1);
});

test('timebase: trimClipBounds respects media duration and left clamp', () => {
  const clip = makeVideoClip('c1', 0, 5);
  const trimmedRight = trimClipBounds(clip, 'right', 12, 30, 8);
  assert.equal(trimmedRight.duration, 8);
  assert.equal(trimmedRight.sourceOut, 8);

  const trimmedLeft = trimClipBounds(trimmedRight, 'left', 2, 30, 8);
  assert.equal(trimmedLeft.startTime, 2);
  assert.equal(trimmedLeft.duration, 6);
  assert.equal(trimmedLeft.sourceIn, 2);
});

test('timebase: ripple delete, insert edit, overwrite edit, and snapping', () => {
  const c1 = makeVideoClip('c1', 0, 3);
  const c2 = makeVideoClip('c2', 3, 4);
  const c3 = makeVideoClip('c3', 7, 2);

  const afterRipple = rippleDeleteClips([c1, c2, c3], ['c1'], 30);
  assert.equal(afterRipple.length, 2);
  assert.equal(afterRipple.find((c) => c.id === 'c2')?.startTime, 0);
  assert.equal(afterRipple.find((c) => c.id === 'c3')?.startTime, 4);

  const inserted = insertClipWithRipple(afterRipple, makeVideoClip('c4', 0, 2), 30);
  assert.equal(inserted.find((c) => c.id === 'c2')?.startTime, 2);
  assert.equal(computeProjectDuration(inserted), 8);

  const overwritten = overwriteClipOnTrack([makeVideoClip('base', 0, 10)], makeVideoClip('patch', 3, 4), 30);
  assert.equal(overwritten.length, 3);

  const snap = findSnapTime(2.96, [c1, c2], 5, [1.5, 3.0], [], 0.1);
  assert.equal(snap.didSnap, true);
  assert.equal(snap.snappedTime, 3);
});

test('keyframes: linear, easeInOut, and custom cubic bezier interpolation', () => {
  const kfs = [
    { id: 'k1', time: 0, property: 'scaleX' as const, value: 1, easing: 'linear' as const },
    { id: 'k2', time: 2, property: 'scaleX' as const, value: 2, easing: 'easeInOut' as const },
  ];
  assert.equal(evaluateKeyframes(kfs, 'scaleX', 0, 1), 1);
  assert.equal(evaluateKeyframes(kfs, 'scaleX', 1, 1), 1.5);
  assert.equal(evaluateKeyframes(kfs, 'scaleX', 2, 1), 2);
  assert.equal(applyEasing(0.5, 'easeInOut'), 0.5);
  const bezMid = evaluateCubicBezier(0.5, 0.42, 0, 0.58, 1);
  assert.ok(Math.abs(bezMid - 0.5) < 0.02);
});

test('srt: round-trip generation and parsing with word timing', () => {
  const srt = generateSRT([
    { id: '1', startTime: 0.5, endTime: 2.75, text: 'Welcome to FrameForge Studio' },
    { id: '2', startTime: 3.0, endTime: 5.2, text: 'Edit faster with precision' },
  ]);
  assert.ok(srt.includes('00:00:00,500 --> 00:00:02,750'));
  const parsed = parseSRT(srt);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].text, 'Welcome to FrameForge Studio');
  assert.equal(parsed[0].words?.length, 4);
  assert.ok(Math.abs(parsed[1].endTime - 5.2) < 0.01);
});

test('aiOperations: validates safe operations and supports conversational follow-ups', () => {
  const project = createInitialProject('AI Test');
  project.clips.push(makeVideoClip('c1', 0, 4), makeVideoClip('c2', 4, 4));
  project.clips[0].transitionIn = { type: 'fade', duration: 0.5, intensity: 80 };
  project.clips[1].transitionIn = { type: 'zoom', duration: 0.5, intensity: 80 };

  const validation = validateAIEditPlan(
    [
      { op: 'eval_js', description: 'malicious' },
      { op: 'set_aspect_ratio', aspectRatio: '9:16', description: 'Switch to Reel 9:16' },
      { op: 'set_color_grade', colorPreset: 'teal_orange', description: 'Apply Teal & Amber grade' },
      { op: 'remove_transition', transitionIndex: 1, description: 'Remove second transition' },
      { op: 'update_caption_style', captionFontSize: 54, description: 'Make subtitles bigger' },
      { op: 'add_text', textContent: 'CINEMATIC OPENING', startTime: 0, duration: 3, description: 'Add hook title' },
    ],
    project
  );

  assert.equal(validation.validOperations.length, 5);
  assert.equal(validation.warnings.length, 1);

  const updated = applyAIEditPlan(project, {
    id: 'plan_1',
    summary: 'Follow-up adjustments',
    reasoning: 'Refined edit',
    mode: 'custom',
    operations: validation.validOperations,
  });

  assert.equal(updated.aspectRatio, '9:16');
  assert.equal(updated.width, 608);
  assert.equal(updated.clips[0].color.presetId, 'teal_orange');
  assert.ok(updated.clips[0].transitionIn !== null);
  assert.equal(updated.clips[1].transitionIn, null);
  assert.equal(updated.captionStyle.fontSize, 54);
  assert.ok(updated.clips.some((c) => c.kind === 'text' && c.text?.content === 'CINEMATIC OPENING'));
});
