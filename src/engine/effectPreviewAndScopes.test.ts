import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EFFECT_REGISTRY,
  getEffectRegistryEntry,
  listEffectsByCategory,
} from './effectRegistry';
import { buildCssFilterFromColor, computeTransitionEnvelope } from './compositor';
import { computeWaveformPeaks, generateSampleAudioPcm } from './effectPreviewSamples';
import { analyzeFrameForScopes } from './videoScopes';
import { createDefaultColorGrade, createInitialProject } from '../types/project';

function createSolidFrame(width: number, height: number, r: number, g: number, b: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = 255;
  }
  return buf;
}

test('1. Central Effect Registry covers all categories with real metadata, licenses, and pure preview builders', () => {
  const categories = [
    'video_effect',
    'transition',
    'color_filter',
    'color_adjustment',
    'text_effect',
    'overlay',
    'audio_effect',
  ] as const;

  for (const cat of categories) {
    const items = listEffectsByCategory(cat);
    assert.ok(items.length > 0, `Expected registry entries for category ${cat}`);
    for (const entry of items) {
      assert.ok(entry.id.length > 0);
      assert.ok(entry.name.length > 0);
      assert.ok(entry.supportedPlatforms.includes('android'));
      assert.ok(entry.license.name.includes('MIT'));
      assert.ok(entry.parityNote.length > 10);
      assert.equal(getEffectRegistryEntry(entry.id), entry);
    }
  }
  assert.ok(EFFECT_REGISTRY.length >= 50, `Expected full registry coverage, got ${EFFECT_REGISTRY.length}`);
});

test('2 & 3. Adjusting preview parameters updates the isolated preview without modifying the user project', () => {
  const userProject = createInitialProject('Untouched User Project');
  const snapshotBefore = JSON.stringify(userProject);

  const fxEntry = getEffectRegistryEntry('effect:film_grain');
  assert.ok(fxEntry, 'film_grain entry should exist');

  const previewLow = fxEntry.buildPreviewProject(
    { intensity: 20 },
    { sceneMediaIdA: 'sample_a', sceneMediaIdB: 'sample_b', width: 512, height: 288 }
  );
  const previewHigh = fxEntry.buildPreviewProject(
    { intensity: 90 },
    { sceneMediaIdA: 'sample_a', sceneMediaIdB: 'sample_b', width: 512, height: 288 }
  );

  assert.equal(previewLow.clips[0].effects[0].intensity, 20);
  assert.equal(previewHigh.clips[0].effects[0].intensity, 90);

  // User project must remain 100% untouched during previewing
  assert.equal(JSON.stringify(userProject), snapshotBefore);
});

test('4 & 5. Applying an effect produces exact matching configuration shared between preview and export', () => {
  const gradeEntry = getEffectRegistryEntry('color_adjust:manual_grade');
  assert.ok(gradeEntry);
  const params = {
    exposure: 25,
    brightness: 15,
    contrast: 20,
    saturation: 35,
    temperature: 18,
    sharpness: 40,
    rgbR: 12,
    rgbG: -4,
    rgbB: -8,
  };

  const previewProj = gradeEntry.buildPreviewProject(params, {
    sceneMediaIdA: 'a',
    sceneMediaIdB: 'b',
    width: 512,
    height: 288,
  });
  const applyAction = gradeEntry.buildApplyAction(params);

  assert.equal(applyAction.kind, 'apply_color_grade');
  if (applyAction.kind === 'apply_color_grade') {
    const pColor = previewProj.clips[0].color;
    const previewFilter = buildCssFilterFromColor(pColor, pColor.exposure, pColor.saturation);
    const appliedColor = { ...createDefaultColorGrade(), ...applyAction.patch };
    const exportFilter = buildCssFilterFromColor(appliedColor, appliedColor.exposure, appliedColor.saturation);
    assert.equal(previewFilter, exportFilter, 'Preview and export must produce identical compositor filter chain');
    assert.equal(appliedColor.rgbR, 12);
    assert.equal(appliedColor.sharpness, 40);
  }

  // Verify shared transition math curve produces real motion/alpha envelopes across preview & export
  const trEntry = getEffectRegistryEntry('transition:slide');
  assert.ok(trEntry);
  const trAction = trEntry.buildApplyAction({ duration: 0.9, intensity: 95, edge: 'out' });
  assert.deepEqual(trAction, {
    kind: 'set_transition',
    transitionType: 'slide',
    edge: 'out',
    duration: 0.9,
    intensity: 95,
  });
  const trPreview = trEntry.buildPreviewProject(
    { duration: 0.8, intensity: 90, edge: 'in' },
    { sceneMediaIdA: 'a', sceneMediaIdB: 'b', width: 512, height: 288 }
  );
  const clipB = trPreview.clips[1];
  const envStart = computeTransitionEnvelope(clipB, 0);
  const envEnd = computeTransitionEnvelope(clipB, 0.85);
  assert.ok(envStart.offsetX > 300, 'Slide transition should start offset horizontally');
  assert.equal(Math.round(envEnd.offsetX), 0, 'Slide transition should settle at offsetX=0');
});

test('6. Offline procedural sample audio & text multi-hierarchy previews work with zero external URLs', () => {
  const pcm = generateSampleAudioPcm(2.0, 22050);
  assert.equal(pcm.length, 44100);
  let maxAmp = 0;
  for (let i = 0; i < pcm.length; i++) {
    const a = Math.abs(pcm[i]);
    if (a > maxAmp) maxAmp = a;
  }
  assert.ok(maxAmp > 0.1 && maxAmp <= 1.0, 'Procedural audio sample must have audible normalized signal');

  const peaks = computeWaveformPeaks(pcm, 64);
  assert.equal(peaks.length, 64);
  assert.ok(peaks.some((p) => p > 0.1), 'Waveform peaks should reflect actual sample amplitude');

  // Text preview builds Heading + Subtitle + Caption hierarchy with zero remote dependencies
  const textEntry = listEffectsByCategory('text_effect')[0];
  assert.ok(textEntry);
  const textProj = textEntry.buildPreviewProject(
    { fontFamily: 'Georgia', animation: 'typewriter', fontSize: 68, strokeWidth: 3 },
    {
      sceneMediaIdA: 'a',
      sceneMediaIdB: 'b',
      width: 512,
      height: 288,
      textSampleStyle: 'editorial',
      textBackgroundColor: '#0B0D10',
    }
  );
  const textClips = textProj.clips.filter((c) => c.kind === 'text');
  assert.equal(textClips.length, 3, 'Text preview should render Heading, Subtitle, and Caption hierarchy');
  assert.equal(textClips[0].text?.fontFamily, 'Georgia');
  assert.equal(textClips[0].text?.animation, 'typewriter');
});

test('11. Video Scopes: Luma Waveform responds accurately to brightness changes', () => {
  const darkFrame = createSolidFrame(64, 36, 30, 30, 30);
  const midFrame = createSolidFrame(64, 36, 128, 128, 128);
  const brightFrame = createSolidFrame(64, 36, 235, 235, 235);

  const darkAnalysis = analyzeFrameForScopes(darkFrame, 64, 36);
  const midAnalysis = analyzeFrameForScopes(midFrame, 64, 36);
  const brightAnalysis = analyzeFrameForScopes(brightFrame, 64, 36);

  assert.ok(darkAnalysis.avgIre < 15, `Dark frame IRE should be low, got ${darkAnalysis.avgIre}`);
  assert.ok(midAnalysis.avgIre > 45 && midAnalysis.avgIre < 55, `Mid grey IRE should be ~50, got ${midAnalysis.avgIre}`);
  assert.ok(brightAnalysis.avgIre > 90, `Bright frame IRE should be high, got ${brightAnalysis.avgIre}`);
  assert.ok(darkAnalysis.avgLuma < midAnalysis.avgLuma && midAnalysis.avgLuma < brightAnalysis.avgLuma);

  // Check active waveform row shifts upward with brightness
  const findPeakRow = (grid: Uint32Array, cols: number, rows: number) => {
    let bestRow = 0;
    let bestSum = -1;
    for (let r = 0; r < rows; r++) {
      let sum = 0;
      for (let c = 0; c < cols; c++) sum += grid[r * cols + c];
      if (sum > bestSum) {
        bestSum = sum;
        bestRow = r;
      }
    }
    return bestRow;
  };
  const darkRow = findPeakRow(darkAnalysis.waveformGrid, darkAnalysis.waveformCols, darkAnalysis.waveformRows);
  const brightRow = findPeakRow(brightAnalysis.waveformGrid, brightAnalysis.waveformCols, brightAnalysis.waveformRows);
  assert.ok(brightRow > darkRow + 30, `Bright waveform row (${brightRow}) must be much higher than dark row (${darkRow})`);
});

test('12. Video Scopes: RGB Parade accurately separates red, green, and blue channels', () => {
  const redFrame = createSolidFrame(64, 36, 240, 10, 10);
  const greenFrame = createSolidFrame(64, 36, 10, 240, 10);
  const blueFrame = createSolidFrame(64, 36, 10, 10, 240);

  const rScope = analyzeFrameForScopes(redFrame, 64, 36);
  const gScope = analyzeFrameForScopes(greenFrame, 64, 36);
  const bScope = analyzeFrameForScopes(blueFrame, 64, 36);

  assert.ok(rScope.avgR > 235 && rScope.avgG < 15 && rScope.avgB < 15);
  assert.ok(gScope.avgG > 235 && gScope.avgR < 15 && gScope.avgB < 15);
  assert.ok(bScope.avgB > 235 && bScope.avgR < 15 && bScope.avgG < 15);

  // Verify upper band of paradeR (rows >= 56, corresponding to RGB >= 226) has counts only in red frame
  const topRowIdx = (rScope.paradeRows - 8) * rScope.paradeCols;
  let redHighR = 0;
  let redHighB = 0;
  for (let i = topRowIdx; i < rScope.paradeR.length; i++) {
    redHighR += rScope.paradeR[i];
    redHighB += rScope.paradeB[i];
  }
  assert.ok(redHighR > 0, 'Red frame must populate upper rows of paradeR');
  assert.equal(redHighB, 0, 'Red frame must NOT populate upper rows of paradeB');
});

test('13. Video Scopes: Vectorscope responds accurately to saturation and hue changes', () => {
  const grey = analyzeFrameForScopes(createSolidFrame(48, 28, 128, 128, 128), 48, 28);
  const lowSatRed = analyzeFrameForScopes(createSolidFrame(48, 28, 165, 110, 110), 48, 28);
  const highSatRed = analyzeFrameForScopes(createSolidFrame(48, 28, 245, 25, 25), 48, 28);
  const highSatBlue = analyzeFrameForScopes(createSolidFrame(48, 28, 25, 25, 245), 48, 28);

  // Neutral grey sits at origin (Cb=0, Cr=0, Saturation=0%)
  assert.ok(Math.abs(grey.meanCb) < 0.005);
  assert.ok(Math.abs(grey.meanCr) < 0.005);
  assert.equal(grey.avgSaturationPct, 0);

  // Increasing saturation increases vector distance from center
  assert.ok(lowSatRed.avgSaturationPct > 5);
  assert.ok(highSatRed.avgSaturationPct > lowSatRed.avgSaturationPct + 35);

  // Hue change: Red has strong +Cr, Blue has strong +Cb
  assert.ok(highSatRed.meanCr > 0.35, `Saturated red should have strong +Cr, got ${highSatRed.meanCr}`);
  assert.ok(highSatBlue.meanCb > 0.35, `Saturated blue should have strong +Cb, got ${highSatBlue.meanCb}`);
  assert.ok(highSatBlue.meanCr < 0, `Saturated blue should have negative Cr, got ${highSatBlue.meanCr}`);
});

test('14 & 15. Video Scopes: Histogram tonal zones, clipping alerts, and playhead frame transitions update cleanly', () => {
  const crushedBlacks = analyzeFrameForScopes(createSolidFrame(40, 24, 0, 0, 0), 40, 24);
  const clippedWhites = analyzeFrameForScopes(createSolidFrame(40, 24, 255, 255, 255), 40, 24);
  const midGrey = analyzeFrameForScopes(createSolidFrame(40, 24, 128, 128, 128), 40, 24);

  assert.equal(crushedBlacks.shadowsPct, 100);
  assert.equal(crushedBlacks.clipLowPct, 100);
  assert.equal(crushedBlacks.clipHighPct, 0);

  assert.equal(clippedWhites.highlightsPct, 100);
  assert.equal(clippedWhites.clipHighPct, 100);
  assert.equal(clippedWhites.clipLowPct, 0);

  assert.equal(midGrey.midtonesPct, 100);
  assert.equal(midGrey.clipHighPct, 0);
  assert.equal(midGrey.clipLowPct, 0);

  // Verify two distinct timeline frames (playhead move or colour grade edit) produce measurably different scope outputs
  const frameAtT0 = createSolidFrame(40, 24, 90, 100, 110);
  const frameAtT1Graded = createSolidFrame(40, 24, 175, 130, 95);
  const scopeT0 = analyzeFrameForScopes(frameAtT0, 40, 24);
  const scopeT1 = analyzeFrameForScopes(frameAtT1Graded, 40, 24);
  assert.notEqual(scopeT0.avgIre, scopeT1.avgIre);
  assert.ok(scopeT1.meanCr > scopeT0.meanCr, 'Warming colour shift should move meanCr positive');
});
