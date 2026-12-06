import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inspectMediaMagicBytes,
  validateMediaHeaderBuffer,
  validateProbedMediaMetadata,
} from './mediaValidation';

test('inspectMediaMagicBytes identifies valid container headers', () => {
  // MP4 ftyp header
  const mp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  assert.equal(inspectMediaMagicBytes(mp4), 'mp4_mov');

  // WebM EBML header
  const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);
  assert.equal(inspectMediaMagicBytes(webm), 'webm_mkv');

  // PNG header
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  assert.equal(inspectMediaMagicBytes(png), 'png');

  // JPEG header
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  assert.equal(inspectMediaMagicBytes(jpg), 'jpeg');

  // WAV RIFF header
  const wav = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'latin1');
  assert.equal(inspectMediaMagicBytes(wav), 'wav');

  // WEBP RIFF header
  const webp = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'latin1');
  assert.equal(inspectMediaMagicBytes(webp), 'webp');

  // OGG header
  const ogg = Buffer.from('OggS\x00\x02\x00\x00', 'latin1');
  assert.equal(inspectMediaMagicBytes(ogg), 'ogg');

  // MP3 ID3 header
  const mp3 = Buffer.from('ID3\x03\x00\x00\x00', 'latin1');
  assert.equal(inspectMediaMagicBytes(mp3), 'mp3');
});

test('validateMediaHeaderBuffer rejects disguised HTML, SVG, executables, archives, and extension spoofing', () => {
  const htmlAsMp4 = validateMediaHeaderBuffer(Buffer.from('<!DOCTYPE html><html><script>alert(1)</script></html>'), '.mp4');
  assert.equal(htmlAsMp4.ok, false);

  const svgAsPng = validateMediaHeaderBuffer(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), '.png');
  assert.equal(svgAsPng.ok, false);

  const elfAsMp4 = validateMediaHeaderBuffer(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]), '.mp4');
  assert.equal(elfAsMp4.ok, false);

  const zipAsMov = validateMediaHeaderBuffer(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]), '.mov');
  assert.equal(zipAsMov.ok, false);

  // PNG bytes uploaded with .mp4 extension must fail mismatch check
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  const mismatch = validateMediaHeaderBuffer(pngHeader, '.mp4');
  assert.equal(mismatch.ok, false);

  // Matching PNG header & extension passes
  const validPng = validateMediaHeaderBuffer(pngHeader, '.png');
  assert.equal(validPng.ok, true);
  if (validPng.ok) {
    assert.equal(validPng.canonicalMime, 'image/png');
    assert.equal(validPng.category, 'image');
  }
});

test('validateProbedMediaMetadata enforces stream presence and safety ceilings', () => {
  assert.equal(
    validateProbedMediaMetadata(
      { duration: 12, width: 1920, height: 1080, hasVideo: true, hasAudio: true },
      'video'
    ).ok,
    true
  );

  assert.equal(
    validateProbedMediaMetadata(
      { duration: 0, width: 0, height: 0, hasVideo: false, hasAudio: false },
      'video'
    ).ok,
    false
  );

  assert.equal(
    validateProbedMediaMetadata(
      { duration: 10, width: 12000, height: 8000, hasVideo: true, hasAudio: false },
      'image'
    ).ok,
    false
  );

  assert.equal(
    validateProbedMediaMetadata(
      { duration: 7200, width: 1280, height: 720, hasVideo: true, hasAudio: true },
      'video'
    ).ok,
    false
  );
});
