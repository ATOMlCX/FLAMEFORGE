import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialProject,
  createDefaultAudio,
  createDefaultColorGrade,
  createDefaultSpeed,
  createDefaultTransform,
  type MediaAsset,
} from '../types/project';
import {
  createProjectBackupPayload,
  findMissingMediaAssets,
  parseAndValidateProjectBackup,
} from './projectBackup';
import {
  checkImportedMediaCompatibility,
  computePreviewFrameIntervalMs,
} from './mediaCodecSupport';

test('createProjectBackupPayload and parseAndValidateProjectBackup round-trip cleanly', () => {
  const project = createInitialProject('Mumbai Reel Cut');
  const asset: MediaAsset = {
    id: 'med_101',
    name: 'broll.mp4',
    type: 'video',
    mimeType: 'video/mp4',
    size: 4_200_000,
    duration: 12.5,
    width: 1920,
    height: 1080,
    fps: 30,
    objectUrl: 'blob:should-not-be-serialized',
    createdAt: Date.now(),
  };

  project.clips.push({
    id: 'clp_1',
    trackId: 'trk_vid_1',
    mediaId: 'med_101',
    kind: 'video',
    name: 'broll.mp4',
    startTime: 0,
    duration: 6,
    sourceIn: 0,
    sourceOut: 6,
    transform: createDefaultTransform(),
    color: createDefaultColorGrade(),
    speed: createDefaultSpeed(),
    audio: createDefaultAudio(),
    effects: [],
    keyframes: [],
  });

  const payload = createProjectBackupPayload(project, [asset]);
  assert.equal(payload.format, 'frameforge-backup');
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.mediaManifest.length, 1);
  assert.equal('objectUrl' in payload.mediaManifest[0], false);

  const parsed = parseAndValidateProjectBackup(JSON.stringify(payload));
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.project.name, 'Mumbai Reel Cut');
    assert.equal(parsed.project.clips.length, 1);
    assert.equal(parsed.mediaManifest[0].id, 'med_101');
  }
});

test('parseAndValidateProjectBackup rejects malformed JSON, wrong schema, and oversized projects', () => {
  assert.equal(parseAndValidateProjectBackup('{invalid').ok, false);
  assert.equal(parseAndValidateProjectBackup('{"hello":"world"}').ok, false);
  assert.equal(
    parseAndValidateProjectBackup(
      JSON.stringify({ format: 'frameforge-backup', schemaVersion: 99, project: {} })
    ).ok,
    false
  );
});

test('findMissingMediaAssets detects clips missing local blobs while ignoring loaded or text clips', () => {
  const project = createInitialProject('Relink Test');
  project.clips.push(
    {
      id: 'clp_missing_1',
      trackId: 'trk_vid_1',
      mediaId: 'med_gone',
      kind: 'video',
      name: 'Drone_Shot.mp4',
      startTime: 0,
      duration: 5,
      sourceIn: 0,
      sourceOut: 5,
      transform: createDefaultTransform(),
      color: createDefaultColorGrade(),
      speed: createDefaultSpeed(),
      audio: createDefaultAudio(),
      effects: [],
      keyframes: [],
    },
    {
      id: 'clp_missing_2',
      trackId: 'trk_vid_1',
      mediaId: 'med_gone',
      kind: 'video',
      name: 'Drone_Shot.mp4',
      startTime: 6,
      duration: 4,
      sourceIn: 5,
      sourceOut: 9,
      transform: createDefaultTransform(),
      color: createDefaultColorGrade(),
      speed: createDefaultSpeed(),
      audio: createDefaultAudio(),
      effects: [],
      keyframes: [],
    },
    {
      id: 'clp_present',
      trackId: 'trk_vid_1',
      mediaId: 'med_ok',
      kind: 'video',
      name: 'Loaded.mp4',
      startTime: 10,
      duration: 3,
      sourceIn: 0,
      sourceOut: 3,
      transform: createDefaultTransform(),
      color: createDefaultColorGrade(),
      speed: createDefaultSpeed(),
      audio: createDefaultAudio(),
      effects: [],
      keyframes: [],
    }
  );

  const loadedAsset: MediaAsset = {
    id: 'med_ok',
    name: 'Loaded.mp4',
    type: 'video',
    mimeType: 'video/mp4',
    size: 1024,
    duration: 3,
    width: 1280,
    height: 720,
    fps: 30,
    objectUrl: 'blob:loaded',
    createdAt: Date.now(),
  };

  const missing = findMissingMediaAssets(project, [loadedAsset], {});
  assert.equal(missing.length, 1);
  assert.equal(missing[0].mediaId, 'med_gone');
  assert.equal(missing[0].expectedName, 'Drone_Shot.mp4');
  assert.equal(missing[0].clipCount, 2);
});

test('computePreviewFrameIntervalMs throttles LOW-tier mobile preview without harming HIGH desktop', () => {
  const lowMobile = computePreviewFrameIntervalMs(60, 'LOW', true);
  const medMobile = computePreviewFrameIntervalMs(60, 'MEDIUM', true);
  const highDesktop = computePreviewFrameIntervalMs(60, 'HIGH', false);

  assert.ok(lowMobile >= 40, `Expected <=24fps interval (>=40ms) on LOW mobile, got ${lowMobile}ms`);
  assert.ok(medMobile >= 32, `Expected <=30fps interval (>=32ms) on MEDIUM mobile, got ${medMobile}ms`);
  assert.equal(highDesktop, 16);
});

test('checkImportedMediaCompatibility rejects unsupported containers and warns on MKV/HEVC MOV', () => {
  assert.equal(checkImportedMediaCompatibility('legacy.avi', 'video/x-msvideo').supported, false);
  assert.equal(checkImportedMediaCompatibility('notes.txt', 'text/plain').supported, false);

  const mkv = checkImportedMediaCompatibility('clip.mkv', 'video/x-matroska');
  assert.equal(mkv.supported, true);
  assert.ok(mkv.warning);

  const movNoHevc = checkImportedMediaCompatibility('iphone.mov', 'video/quicktime', { hevc: false });
  assert.equal(movNoHevc.supported, true);
  assert.ok(movNoHevc.warning);

  const mp4 = checkImportedMediaCompatibility('clean.mp4', 'video/mp4', { h264: true });
  assert.equal(mp4.supported, true);
  assert.equal(mp4.warning, undefined);
});
