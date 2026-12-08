import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeExportEtaSeconds,
  evaluateLongExportAdvisory,
  isStaticFrameSpan,
  parseAndValidateMp4Structure,
  planAudioMixChunks,
  probeWebCodecsExportCapability,
  renderProjectWithWebCodecs,
  resolveExportDurationSec,
  verifyMp4BlobContainer,
  WebCodecsAudioUnavailableError,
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

function makeBox(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function makeHdlrBox(handlerFourCC: string): Uint8Array {
  // 4 bytes version/flags + 4 bytes pre_defined + 4 bytes handler_type + 12 bytes reserved
  const payload = new Uint8Array(24);
  for (let i = 0; i < 4; i++) payload[8 + i] = handlerFourCC.charCodeAt(i);
  return makeBox('hdlr', payload);
}

function makeTrackBox(handlerFourCC: string, includeStbl = true): Uint8Array {
  const minfPayload = includeStbl ? makeBox('stbl', new Uint8Array(8)) : new Uint8Array(8);
  const minf = makeBox('minf', minfPayload);
  const mdia = makeBox('mdia', concatBytes(makeHdlrBox(handlerFourCC), minf));
  return makeBox('trak', mdia);
}

function buildMinimalValidMp4(options?: {
  includeAudio?: boolean;
  includeMvhd?: boolean;
  includeVideoStbl?: boolean;
  mdatPayloadBytes?: number;
}): Uint8Array<ArrayBuffer> {
  const includeAudio = options?.includeAudio ?? false;
  const includeMvhd = options?.includeMvhd ?? true;
  const includeVideoStbl = options?.includeVideoStbl ?? true;
  const mdatPayloadBytes = options?.mdatPayloadBytes ?? 64;

  const ftypPayload = new Uint8Array(12);
  ftypPayload.set([0x69, 0x73, 0x6f, 0x6d], 0); // isom
  const ftyp = makeBox('ftyp', ftypPayload);

  const moovParts: Uint8Array[] = [];
  if (includeMvhd) {
    moovParts.push(makeBox('mvhd', new Uint8Array(32)));
  }
  moovParts.push(makeTrackBox('vide', includeVideoStbl));
  if (includeAudio) {
    moovParts.push(makeTrackBox('soun', true));
  }
  const moov = makeBox('moov', concatBytes(...moovParts));
  const mdat = makeBox('mdat', new Uint8Array(mdatPayloadBytes));
  return concatBytes(ftyp, moov, mdat);
}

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

test('8b. Unclamped export duration preserves >10 minute timelines and provides honest long-export advisory', () => {
  const proj = createInitialProject('Long Documentary');
  proj.clips.push({
    id: 'clip_long',
    kind: 'video',
    name: 'Act 1',
    trackId: 'trk_vid_1',
    mediaId: 'med_1',
    startTime: 0,
    duration: 900, // 15 minutes (> old 600s clamp)
    sourceIn: 0,
    sourceOut: 900,
    transform: createDefaultTransform(),
    speed: createDefaultSpeed(),
    color: createDefaultColorGrade(),
    effects: [],
    transitionIn: null,
    transitionOut: null,
    keyframes: [],
    audio: createDefaultAudio(),
  });

  // Must NOT truncate at 600s
  assert.equal(resolveExportDurationSec(proj), 900);

  // Short timeline has no warning
  const shortAdv = evaluateLongExportAdvisory(30, BASE_EXPORT_SETTINGS, 'MEDIUM');
  assert.equal(shortAdv.shouldWarn, false);
  assert.equal(shortAdv.message, null);

  // 15-minute timeline shows an advisory while clearly promising no truncation
  const longAdv = evaluateLongExportAdvisory(900, BASE_EXPORT_SETTINGS, 'MEDIUM');
  assert.equal(longAdv.shouldWarn, true);
  assert.ok(longAdv.estimatedOutputMB > 800);
  assert.match(longAdv.message || '', /without truncation/i);

  // Low-tier mobile high-bitrate clip warns on estimated RAM even under 10 minutes
  const mobileLargeAdv = evaluateLongExportAdvisory(
    240,
    { ...BASE_EXPORT_SETTINGS, bitrateMbps: 12 },
    'LOW'
  );
  assert.equal(mobileLargeAdv.shouldWarn, true);
});

test('8c. Chunked audio mix planner maintains exact integer sample coverage with zero drift over 15 minutes', () => {
  const sampleRate = 48000;
  const durationSec = 900.5;
  const chunks = planAudioMixChunks(durationSec, sampleRate, 12);

  assert.equal(chunks.length, 76); // 75 * 12s = 900s + 1 final 0.5s chunk
  let expectedStart = 0;
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    assert.equal(c.index, i);
    assert.equal(c.startSample, expectedStart);
    assert.ok(c.sampleCount > 0 && c.sampleCount <= 12 * sampleRate);
    assert.equal(c.startSec, c.startSample / sampleRate);
    expectedStart += c.sampleCount;
  }
  assert.equal(expectedStart, Math.ceil(durationSec * sampleRate));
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

test('9b. ISO BMFF MP4 structural validator checks ftyp, moov/mvhd, trak/hdlr/stbl, and mdat payload', async () => {
  // Valid video-only MP4 passes
  const validVideoOnly = buildMinimalValidMp4({ includeAudio: false });
  const videoOnlyResult = await verifyMp4BlobContainer(new Blob([validVideoOnly], { type: 'video/mp4' }));
  assert.equal(videoOnlyResult.hasFtyp, true);
  assert.equal(videoOnlyResult.hasMoov, true);
  assert.equal(videoOnlyResult.hasMvhd, true);
  assert.equal(videoOnlyResult.hasVideoTrack, true);
  assert.equal(videoOnlyResult.hasAudioTrack, false);
  assert.equal(videoOnlyResult.hasSampleTable, true);
  assert.equal(videoOnlyResult.hasMdat, true);
  assert.equal(videoOnlyResult.mdatBytes, 64);
  assert.equal(videoOnlyResult.verificationScope, 'container-structure');

  // Expecting audio on a video-only MP4 fails explicitly
  await assert.rejects(
    () => verifyMp4BlobContainer(new Blob([validVideoOnly], { type: 'video/mp4' }), { expectAudio: true }),
    /audio track/i
  );

  // Valid video + audio MP4 passes expectAudio: true
  const validWithAudio = buildMinimalValidMp4({ includeAudio: true });
  const avResult = parseAndValidateMp4Structure(validWithAudio, { expectAudio: true });
  assert.equal(avResult.hasAudioTrack, true);

  // Rejects header-only ftyp without moov/mdat (previous naive check would have falsely passed this)
  const ftypOnly = new Uint8Array(128);
  ftypOnly[3] = 0x18;
  ftypOnly[4] = 0x66;
  ftypOnly[5] = 0x74;
  ftypOnly[6] = 0x79;
  ftypOnly[7] = 0x70;
  assert.throws(() => parseAndValidateMp4Structure(ftypOnly), /malformed|moov/i);

  // Rejects missing mvhd
  const noMvhd = buildMinimalValidMp4({ includeMvhd: false });
  assert.throws(() => parseAndValidateMp4Structure(noMvhd), /mvhd/i);

  // Rejects missing stbl sample table
  const noStbl = buildMinimalValidMp4({ includeVideoStbl: false });
  assert.throws(() => parseAndValidateMp4Structure(noStbl), /video track|stbl/i);

  // Rejects empty mdat payload
  const emptyMdat = buildMinimalValidMp4({ mdatPayloadBytes: 0 });
  assert.throws(() => parseAndValidateMp4Structure(emptyMdat), /mdat/i);

  // Rejects corrupt zero-filled blob and undersized blob
  await assert.rejects(
    () => verifyMp4BlobContainer(new Blob([new Uint8Array(128)], { type: 'video/mp4' })),
    /ftyp|malformed/i
  );
  await assert.rejects(
    () => verifyMp4BlobContainer(new Blob([new Uint8Array(32)], { type: 'video/mp4' })),
    /small/i
  );
});

test('9c. WebCodecs never silently discards audio when AAC AudioEncoder is unavailable on an audible project', async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const origVideoEncoder = g.VideoEncoder;
  const origVideoFrame = g.VideoFrame;
  const origAudioEncoder = g.AudioEncoder;

  try {
    g.VideoEncoder = class FakeVideoEncoder {
      static async isConfigSupported() {
        return { supported: true };
      }
    };
    g.VideoFrame = function FakeVideoFrame() {};
    delete g.AudioEncoder;

    const proj = createInitialProject('Audible Project');
    proj.clips.push({
      id: 'clip_aud_1',
      kind: 'audio',
      name: 'Voiceover.wav',
      trackId: 'trk_aud_1',
      mediaId: 'med_aud_1',
      startTime: 0,
      duration: 3,
      sourceIn: 0,
      sourceOut: 3,
      transform: createDefaultTransform(),
      speed: createDefaultSpeed(),
      color: createDefaultColorGrade(),
      effects: [],
      transitionIn: null,
      transitionOut: null,
      keyframes: [],
      audio: createDefaultAudio(),
    });

    const controller = new AbortController();
    await assert.rejects(
      () =>
        renderProjectWithWebCodecs({
          project: proj,
          settings: BASE_EXPORT_SETTINGS,
          mediaAssets: [
            {
              id: 'med_aud_1',
              name: 'Voiceover.wav',
              type: 'audio',
              mimeType: 'audio/wav',
              size: 1024,
              duration: 3,
              width: 0,
              height: 0,
              fps: 0,
              createdAt: Date.now(),
            },
          ],
          mediaBlobs: {
            med_aud_1: new Blob([new Uint8Array(1024)], { type: 'audio/wav' }),
          },
          signal: controller.signal,
          onProgress: () => {},
        }),
      (err: unknown) => err instanceof WebCodecsAudioUnavailableError && err.code === 'WEBCODECS_AAC_UNAVAILABLE'
    );
  } finally {
    if (origVideoEncoder === undefined) delete g.VideoEncoder;
    else g.VideoEncoder = origVideoEncoder;
    if (origVideoFrame === undefined) delete g.VideoFrame;
    else g.VideoFrame = origVideoFrame;
    if (origAudioEncoder === undefined) delete g.AudioEncoder;
    else g.AudioEncoder = origAudioEncoder;
  }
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
