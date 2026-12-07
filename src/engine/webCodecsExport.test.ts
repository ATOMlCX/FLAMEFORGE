import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeExportEtaSeconds,
  isStaticFrameSpan,
  probeWebCodecsExportCapability,
  renderProjectWithWebCodecs,
  verifyMp4BlobContainer,
} from './webCodecsExport';
import { renderProjectLocallyMediaRecorder } from './localRenderEngine';
import {
  createDefaultAudio,
  createDefaultColorGrade,
  createDefaultSpeed,
  createDefaultText,
  createDefaultTransform,
  createInitialProject,
  type ExportSettings,
} from '../types/project';

const BASE_EXPORT_SETTINGS: ExportSettings = {
  resolution: '720p',
  fps: 30,
  aspectRatio: '16:9',
  bitrateMbps: 8,
  videoCodec: 'h264',
  audioCodec: 'aac',
  audioBitrateKbps: 192,
  format: 'mp4',
  quality: 'standard',
};

test('7. WebCodecs export capability probe falls back cleanly when unsupported or when WebM/VP9 requested', async () => {
  // In Node.js test environment VideoEncoder is undefined -> must report supported: false gracefully
  const capMp4 = await probeWebCodecsExportCapability(BASE_EXPORT_SETTINGS, 1280, 720);
  assert.equal(capMp4.supported, false);
  assert.ok(capMp4.reason.toLowerCase().includes('fallback'));

  // Explicit WebM/VP9 request routes cleanly to MediaRecorder even if WebCodecs existed
  const capWebm = await probeWebCodecsExportCapability(
    { ...BASE_EXPORT_SETTINGS, format: 'webm', videoCodec: 'vp9' },
    1280,
    720
  );
  assert.equal(capWebm.supported, false);
  assert.ok(capWebm.reason.toLowerCase().includes('webm'));
});

test('8. Export ETA calculation accurately reflects measured frame throughput', () => {
  assert.equal(computeExportEtaSeconds(0, 300, 1000), null);
  assert.equal(computeExportEtaSeconds(100, 300, 0), null);
  // 100 frames in 2000ms (20ms/frame) -> 200 remaining frames = 4.0s
  assert.equal(computeExportEtaSeconds(100, 300, 2000), 4);
  // Completed all frames -> 0s remaining
  assert.equal(computeExportEtaSeconds(300, 300, 6000), 0);
});

test('9. Static-frame span detector accelerates unchanged frames while respecting motion, video, and transitions', () => {
  const proj = createInitialProject('Static Span Test');
  // Static image clip with no keyframes, transitions, or animated effects
  proj.clips.push({
    id: 'clip_img',
    kind: 'image',
    name: 'Still Poster',
    trackId: 'trk_vid_1',
    mediaId: 'med_img',
    startTime: 0,
    duration: 4,
    sourceIn: 0,
    sourceOut: 4,
    transform: createDefaultTransform(),
    speed: createDefaultSpeed(),
    color: createDefaultColorGrade(),
    effects: [],
    transitionIn: null,
    transitionOut: null,
    keyframes: [],
    audio: createDefaultAudio(),
  });
  assert.equal(isStaticFrameSpan(proj, 1.0, 1.033), true, 'Static image span should allow canvas reuse');

  // Crossing clip boundary must NOT reuse
  assert.equal(isStaticFrameSpan(proj, 3.98, 4.02), false, 'Crossing clip end must redraw');

  // Adding an animated effect (film_grain) disables static reuse
  proj.clips[0].effects.push({ id: 'fx1', type: 'film_grain', label: 'Film Grain', intensity: 40, enabled: true });
  assert.equal(isStaticFrameSpan(proj, 1.0, 1.033), false, 'Animated effect must redraw every frame');

  // Remove animated effect, add animated text clip -> must redraw
  proj.clips[0].effects = [];
  proj.clips.push({
    id: 'clip_txt',
    kind: 'text',
    name: 'Title',
    trackId: 'trk_txt_1',
    startTime: 0.5,
    duration: 2.0,
    sourceIn: 0,
    sourceOut: 2.0,
    transform: createDefaultTransform(),
    speed: createDefaultSpeed(),
    color: createDefaultColorGrade(),
    effects: [],
    transitionIn: null,
    transitionOut: null,
    keyframes: [],
    audio: createDefaultAudio(),
    text: { ...createDefaultText('Hello'), animation: 'fade_up' },
  });
  assert.equal(isStaticFrameSpan(proj, 1.0, 1.033), false, 'Animated text must redraw');
  assert.equal(isStaticFrameSpan(proj, 3.0, 3.033), true, 'After animated text ends, still image is static again');
});

test('9b. MP4 container verification validates ftyp signature and rejects corrupt/empty blobs', async () => {
  const validBytes = new Uint8Array(1024);
  validBytes[3] = 0x18;
  validBytes[4] = 0x66; // f
  validBytes[5] = 0x74; // t
  validBytes[6] = 0x79; // y
  validBytes[7] = 0x70; // p
  await verifyMp4BlobContainer(new Blob([validBytes], { type: 'video/mp4' }));

  const corruptBytes = new Uint8Array(1024);
  await assert.rejects(
    () => verifyMp4BlobContainer(new Blob([corruptBytes], { type: 'video/mp4' })),
    /ftyp/i
  );

  await assert.rejects(
    () => verifyMp4BlobContainer(new Blob([new Uint8Array(64)], { type: 'video/mp4' })),
    /small/i
  );
});

test('10. Cancel export handling aborts cleanly on both WebCodecs and MediaRecorder pipelines', async () => {
  const proj = createInitialProject('Cancel Test');
  const controller = new AbortController();
  controller.abort();

  await assert.rejects(
    () =>
      renderProjectWithWebCodecs({
        project: proj,
        settings: BASE_EXPORT_SETTINGS,
        mediaAssets: [],
        mediaBlobs: {},
        signal: controller.signal,
        onProgress: () => {},
      }),
    (err: unknown) => err instanceof DOMException && err.name === 'AbortError'
  );

  await assert.rejects(
    () =>
      renderProjectLocallyMediaRecorder({
        project: proj,
        settings: BASE_EXPORT_SETTINGS,
        mediaAssets: [],
        mediaBlobs: {},
        signal: controller.signal,
        onProgress: () => {},
      }),
    (err: unknown) => err instanceof DOMException && err.name === 'AbortError'
  );
});
