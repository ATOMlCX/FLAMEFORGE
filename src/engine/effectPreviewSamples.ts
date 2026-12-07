import type { AudioProps } from '../types/project';

/**
 * Offline-first procedural sample scene & audio generator for Effect Preview.
 * Zero external network downloads — generates calibrated studio scenes and a
 * real Web Audio harmonic sample locally and caches them with bounded disposal.
 */

export interface CachedPreviewSampleScenes {
  sceneA: HTMLCanvasElement;
  sceneB: HTMLCanvasElement;
  width: number;
  height: number;
}

const sceneCache = new Map<string, CachedPreviewSampleScenes>();

function drawCalibratedStudioSceneA(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  // Golden-hour architectural studio sky with wide luminance range (shadows -> specular highlights)
  const sky = ctx.createLinearGradient(0, 0, w, h);
  sky.addColorStop(0, '#0F1B33');
  sky.addColorStop(0.38, '#284B6E');
  sky.addColorStop(0.68, '#C97B3A');
  sky.addColorStop(1, '#F6D399');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  // Specular sun disc for glow / bloom / highlight clipping verification
  const sunGrad = ctx.createRadialGradient(w * 0.72, h * 0.28, w * 0.01, w * 0.72, h * 0.28, w * 0.22);
  sunGrad.addColorStop(0, '#FFFDF5');
  sunGrad.addColorStop(0.28, 'rgba(255, 224, 150, 0.85)');
  sunGrad.addColorStop(1, 'rgba(255, 190, 90, 0)');
  ctx.fillStyle = sunGrad;
  ctx.fillRect(0, 0, w, h);

  // Midground warm architectural silhouettes & perspective grid (great for sharpen/blur/shake testing)
  ctx.fillStyle = '#182436';
  ctx.beginPath();
  ctx.moveTo(0, h * 0.62);
  ctx.lineTo(w * 0.24, h * 0.48);
  ctx.lineTo(w * 0.44, h * 0.56);
  ctx.lineTo(w * 0.68, h * 0.42);
  ctx.lineTo(w, h * 0.58);
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fill();

  // Lit studio glass facade lines (fine detail for sharpness & lens blur)
  ctx.strokeStyle = 'rgba(248, 222, 178, 0.42)';
  ctx.lineWidth = Math.max(1, w / 360);
  for (let i = 0; i < 8; i++) {
    const x = w * 0.08 + i * (w * 0.045);
    ctx.beginPath();
    ctx.moveTo(x, h * 0.55);
    ctx.lineTo(x, h * 0.88);
    ctx.stroke();
  }

  // Portrait-like warm skin-tone sphere (for Vectorscope I-line & colour balance verification)
  const skinX = w * 0.34;
  const skinY = h * 0.52;
  const skinR = Math.min(w, h) * 0.16;
  const skinGrad = ctx.createRadialGradient(
    skinX - skinR * 0.28,
    skinY - skinR * 0.28,
    skinR * 0.08,
    skinX,
    skinY,
    skinR
  );
  skinGrad.addColorStop(0, '#F5CBA7');
  skinGrad.addColorStop(0.55, '#D4946A');
  skinGrad.addColorStop(1, '#6E3F29');
  ctx.fillStyle = skinGrad;
  ctx.beginPath();
  ctx.arc(skinX, skinY, skinR, 0, Math.PI * 2);
  ctx.fill();

  // Foreground dark floor reflection
  const ground = ctx.createLinearGradient(0, h * 0.74, 0, h);
  ground.addColorStop(0, '#101520');
  ground.addColorStop(1, '#07090D');
  ctx.fillStyle = ground;
  ctx.fillRect(0, h * 0.74, w, h * 0.26);

  // Subtle calibrated Rec.709 studio reference chips in bottom-right corner
  const swatches = ['#D94A4A', '#46B36B', '#3E7AD9', '#E0B93C', '#C457B8', '#3EB8C4', '#F2F4F8', '#14171D'];
  const swW = Math.max(10, Math.floor((w * 0.34) / swatches.length));
  const swH = Math.max(8, Math.floor(h * 0.055));
  const startX = w - swW * swatches.length - Math.round(w * 0.04);
  const startY = h - swH - Math.round(h * 0.05);
  swatches.forEach((hex, idx) => {
    ctx.fillStyle = hex;
    ctx.fillRect(startX + idx * swW, startY, swW - 1, swH);
  });
}

function drawContrastMotionSceneB(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  // Cool nocturnal teal-cyan & amber studio horizon for crisp transition previews
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, '#07131E');
  bg.addColorStop(0.5, '#0F364B');
  bg.addColorStop(1, '#1B5E6E');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Geometric light ribbons
  ctx.save();
  ctx.strokeStyle = '#38BDF8';
  ctx.lineWidth = Math.max(2, w / 160);
  for (let i = 0; i < 6; i++) {
    ctx.globalAlpha = 0.2 + i * 0.12;
    ctx.beginPath();
    ctx.moveTo(0, h * (0.2 + i * 0.11));
    ctx.bezierCurveTo(w * 0.35, h * (0.05 + i * 0.08), w * 0.65, h * (0.9 - i * 0.09), w, h * (0.25 + i * 0.1));
    ctx.stroke();
  }
  ctx.restore();

  // Warm amber focal studio beacon
  const beacon = ctx.createRadialGradient(w * 0.28, h * 0.38, 4, w * 0.28, h * 0.38, w * 0.2);
  beacon.addColorStop(0, '#FEF3C7');
  beacon.addColorStop(0.35, 'rgba(245, 158, 11, 0.72)');
  beacon.addColorStop(1, 'rgba(245, 158, 11, 0)');
  ctx.fillStyle = beacon;
  ctx.fillRect(0, 0, w, h);

  // Crisp studio badge text for motion/wipe/spin transition legibility
  ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.font = `700 ${Math.max(14, Math.round(h * 0.11))}px "Plus Jakarta Sans", sans-serif`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  ctx.fillText('SCENE B', w * 0.92, h * 0.88);
}

export function getPreviewSampleScenes(width: number, height: number): CachedPreviewSampleScenes | null {
  if (typeof document === 'undefined') return null;
  const key = `${width}x${height}`;
  const existing = sceneCache.get(key);
  if (existing) return existing;

  if (sceneCache.size >= 4) {
    const oldest = sceneCache.keys().next().value;
    if (oldest) sceneCache.delete(oldest);
  }

  const sceneA = document.createElement('canvas');
  sceneA.width = width;
  sceneA.height = height;
  const ctxA = sceneA.getContext('2d', { alpha: false });
  if (ctxA) drawCalibratedStudioSceneA(ctxA, width, height);

  const sceneB = document.createElement('canvas');
  sceneB.width = width;
  sceneB.height = height;
  const ctxB = sceneB.getContext('2d', { alpha: false });
  if (ctxB) drawContrastMotionSceneB(ctxB, width, height);

  const bundle = { sceneA, sceneB, width, height };
  sceneCache.set(key, bundle);
  return bundle;
}

export function clearPreviewSampleSceneCache(): void {
  sceneCache.clear();
}

/**
 * Generates deterministic, pleasant, zero-download harmonic audio PCM samples
 * so audio effects (EQ, studio voice, reverb, radio, bass boost) can be auditioned
 * offline with genuine Web Audio processing and real waveform visualization.
 */
export function generateSampleAudioPcm(sampleRate = 44100, durationSec = 3.2): Float32Array {
  const length = Math.max(1, Math.floor(sampleRate * durationSec));
  const out = new Float32Array(length);
  const chordFreqs = [130.81, 196.0, 261.63, 329.63, 392.0, 523.25]; // C major studio pad + vocal harmonics

  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const beatPhase = (t * 2) % 1; // 120 BPM subtle pulse
    const kickEnv = Math.exp(-beatPhase * 12);
    const kick = Math.sin(2 * Math.PI * (62 + 85 * Math.exp(-beatPhase * 28)) * beatPhase) * kickEnv * 0.32;

    const env = Math.min(1, t / 0.08) * Math.min(1, (durationSec - t) / 0.18);
    let tone = 0;
    for (let fIdx = 0; fIdx < chordFreqs.length; fIdx++) {
      const weight = 0.14 / (1 + fIdx * 0.35);
      tone += Math.sin(2 * Math.PI * chordFreqs[fIdx] * t) * weight;
    }

    // Add gentle midrange harmonic formant sweep to make Voice/Radio/Treble EQ changes clearly audible
    const formant = Math.sin(2 * Math.PI * (920 + Math.sin(t * 2.5) * 240) * t) * 0.06 * (0.5 + 0.5 * Math.sin(t * 4));
    out[i] = Math.max(-0.95, Math.min(0.95, (kick + tone + formant) * env));
  }
  return out;
}

export function computeWaveformPeaks(pcm: Float32Array, bins = 96): number[] {
  const safeBins = Math.max(8, bins);
  const step = Math.max(1, Math.floor(pcm.length / safeBins));
  const peaks: number[] = [];
  for (let b = 0; b < safeBins; b++) {
    const start = b * step;
    const end = Math.min(pcm.length, start + step);
    let maxAbs = 0;
    for (let i = start; i < end; i++) {
      const v = Math.abs(pcm[i]);
      if (v > maxAbs) maxAbs = v;
    }
    peaks.push(Number(maxAbs.toFixed(3)));
  }
  return peaks;
}

/**
 * Real-time Web Audio auditioner for Audio Effect previews.
 * Builds a genuine BiquadFilter / Reverb / Gain DSP chain and releases all nodes on stop/dispose.
 */
export class AudioEffectPreviewPlayer {
  private ctx: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private lowFilter: BiquadFilterNode | null = null;
  private midFilter: BiquadFilterNode | null = null;
  private highFilter: BiquadFilterNode | null = null;
  private gainNode: GainNode | null = null;
  private playing = false;

  private createImpulseResponse(ctx: BaseAudioContext, seconds = 1.1): AudioBuffer {
    const rate = ctx.sampleRate;
    const length = Math.floor(rate * seconds);
    const impulse = ctx.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const decay = Math.pow(1 - i / length, 2.6);
        data[i] = (Math.sin(i * 12.9898 + ch * 78.233) * 0.5) * decay * 0.45;
      }
    }
    return impulse;
  }

  async play(
    audioConfig: Partial<AudioProps>,
    bypassDry: boolean,
    onEnded?: () => void
  ): Promise<boolean> {
    this.stop();
    const AudioCtxCtor =
      typeof window !== 'undefined'
        ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        : undefined;
    if (!AudioCtxCtor) return false;

    const ctx = new AudioCtxCtor();
    this.ctx = ctx;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }

    const pcm = generateSampleAudioPcm(ctx.sampleRate, 3.2);
    const buffer = ctx.createBuffer(1, pcm.length, ctx.sampleRate);
    buffer.getChannelData(0).set(pcm);

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    this.source = src;

    const gain = ctx.createGain();
    gain.gain.value = bypassDry ? 1 : Math.max(0, Math.min(2, audioConfig.volume ?? 1));
    this.gainNode = gain;

    if (bypassDry) {
      src.connect(gain);
      gain.connect(ctx.destination);
    } else {
      const low = ctx.createBiquadFilter();
      low.type = 'lowshelf';
      low.frequency.value = 180;
      low.gain.value = audioConfig.eqLow ?? 0;

      const mid = ctx.createBiquadFilter();
      mid.type = 'peaking';
      mid.frequency.value = 1400;
      mid.Q.value = 1.1;
      mid.gain.value = audioConfig.eqMid ?? 0;

      const high = ctx.createBiquadFilter();
      high.type = 'highshelf';
      high.frequency.value = 5000;
      high.gain.value = audioConfig.eqHigh ?? 0;

      this.lowFilter = low;
      this.midFilter = mid;
      this.highFilter = high;

      let tail: AudioNode = src;
      tail.connect(low);
      low.connect(mid);
      mid.connect(high);
      tail = high;

      if (audioConfig.audioEffect === 'radio') {
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 1600;
        bp.Q.value = 1.4;
        tail.connect(bp);
        tail = bp;
      } else if (audioConfig.audioEffect === 'studio_voice') {
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -20;
        comp.ratio.value = 4;
        tail.connect(comp);
        tail = comp;
      } else if (audioConfig.audioEffect === 'cinema_reverb') {
        const conv = ctx.createConvolver();
        conv.buffer = this.createImpulseResponse(ctx, 1.0);
        const wetGain = ctx.createGain();
        wetGain.gain.value = 0.45;
        const dryGain = ctx.createGain();
        dryGain.gain.value = 0.75;
        tail.connect(dryGain);
        dryGain.connect(gain);
        tail.connect(conv);
        conv.connect(wetGain);
        wetGain.connect(gain);
        gain.connect(ctx.destination);
        tail = gain;
      }

      if (tail !== gain) {
        tail.connect(gain);
        gain.connect(ctx.destination);
      }
    }

    this.playing = true;
    src.onended = () => {
      this.playing = false;
      onEnded?.();
    };
    src.start(0);
    return true;
  }

  updateLiveParams(audioConfig: Partial<AudioProps>): void {
    if (!this.playing) return;
    if (this.gainNode && typeof audioConfig.volume === 'number') {
      this.gainNode.gain.value = Math.max(0, Math.min(2, audioConfig.volume));
    }
    if (this.lowFilter && typeof audioConfig.eqLow === 'number') {
      this.lowFilter.gain.value = audioConfig.eqLow;
    }
    if (this.midFilter && typeof audioConfig.eqMid === 'number') {
      this.midFilter.gain.value = audioConfig.eqMid;
    }
    if (this.highFilter && typeof audioConfig.eqHigh === 'number') {
      this.highFilter.gain.value = audioConfig.eqHigh;
    }
  }

  stop(): void {
    this.playing = false;
    if (this.source) {
      try {
        this.source.onended = null;
        this.source.stop();
        this.source.disconnect();
      } catch {
        // already stopped
      }
      this.source = null;
    }
    this.lowFilter = null;
    this.midFilter = null;
    this.highFilter = null;
    this.gainNode = null;
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
  }
}
