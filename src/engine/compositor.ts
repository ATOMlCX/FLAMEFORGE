import type {
  CaptionSegment,
  CaptionStyle,
  ColorGrade,
  MediaAsset,
  ProjectData,
  TimelineClip,
  TimelineTrack,
} from '../types/project';
import { evaluateClipAtLocalTime } from './keyframes';

export type CompositorMediaSource =
  | HTMLVideoElement
  | HTMLImageElement
  | HTMLCanvasElement
  | ImageBitmap;

export interface RenderContextOptions {
  compareBeforeAfter?: boolean;
  compareSplitX?: number; // 0..1
  selectedClipId?: string | null;
  showTransformHandles?: boolean;
  bypassColorAndEffects?: boolean;
  mediaElements: Map<string, CompositorMediaSource>;
  mediaAssets: Map<string, MediaAsset>;
}

const pixelateScratchMap = new WeakMap<CanvasRenderingContext2D, HTMLCanvasElement>();

function getPixelateScratchCanvas(ctx: CanvasRenderingContext2D, w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  let scratch = pixelateScratchMap.get(ctx);
  if (!scratch) {
    scratch = document.createElement('canvas');
    pixelateScratchMap.set(ctx, scratch);
  }
  if (scratch.width !== w || scratch.height !== h) {
    scratch.width = w;
    scratch.height = h;
  }
  return scratch;
}

const radialGradientCache = new WeakMap<CanvasRenderingContext2D, Map<string, CanvasGradient>>();

function getCachedRadialGradient(
  ctx: CanvasRenderingContext2D,
  key: string,
  create: () => CanvasGradient
): CanvasGradient {
  let map = radialGradientCache.get(ctx);
  if (!map) {
    map = new Map<string, CanvasGradient>();
    radialGradientCache.set(ctx, map);
  }
  const existing = map.get(key);
  if (existing) return existing;
  if (map.size >= 24) {
    const firstKey = map.keys().next().value;
    if (firstKey !== undefined) map.delete(firstKey);
  }
  const created = create();
  map.set(key, created);
  return created;
}

const trackLayoutCache = new WeakMap<
  TimelineTrack[],
  { visibleTracks: TimelineTrack[]; visibleMap: Map<string, boolean> }
>();

function getTrackLayout(tracks: TimelineTrack[]): {
  visibleTracks: TimelineTrack[];
  visibleMap: Map<string, boolean>;
} {
  const cached = trackLayoutCache.get(tracks);
  if (cached) return cached;

  const visibleMap = new Map<string, boolean>();
  const visibleTracks: TimelineTrack[] = [];
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    visibleMap.set(t.id, t.visible);
    if (t.visible && t.type !== 'audio') {
      visibleTracks.push(t);
    }
  }
  visibleTracks.sort((a, b) => b.order - a.order);

  const layout = { visibleTracks, visibleMap };
  trackLayoutCache.set(tracks, layout);
  return layout;
}

export function buildCssFilterFromColor(
  color: ColorGrade,
  exposureOverride: number,
  saturationOverride: number,
  extraBlurPx = 0
): string {
  const sharpnessContrastBoost = Math.max(0, color.sharpness || 0) * 0.24;
  const brightness = Math.max(
    0.1,
    1 + (color.brightness + exposureOverride * 0.85 + color.whites * 0.25 + color.highlights * 0.2) / 100
  );
  const contrast = Math.max(
    0.2,
    1 + (color.contrast + sharpnessContrastBoost - color.fade * 0.35 - color.blacks * 0.2) / 100
  );
  const saturate = Math.max(0, 1 + saturationOverride / 100);
  const sepia = Math.max(0, (color.temperature > 0 ? color.temperature * 0.35 : 0) + color.fade * 0.15) / 100;
  const hue = color.hueShift + color.tint * 0.45 + (color.temperature < 0 ? color.temperature * 0.25 : 0);

  const hasBrightness = Math.abs(brightness - 1) > 0.002;
  const hasContrast = Math.abs(contrast - 1) > 0.002;
  const hasSaturate = Math.abs(saturate - 1) > 0.002;
  const hasSepia = sepia > 0.01;
  const hasHue = Math.abs(hue) > 0.5;
  const hasBlur = extraBlurPx > 0.2;

  // Critical GPU fast path: skip ctx.filter entirely when neutral so drawImage stays hardware-blitted
  if (!hasBrightness && !hasContrast && !hasSaturate && !hasSepia && !hasHue && !hasBlur) {
    return 'none';
  }

  const filters: string[] = [];
  if (hasBrightness) filters.push(`brightness(${brightness.toFixed(3)})`);
  if (hasContrast) filters.push(`contrast(${contrast.toFixed(3)})`);
  if (hasSaturate) filters.push(`saturate(${saturate.toFixed(3)})`);
  if (hasSepia) filters.push(`sepia(${Math.min(1, sepia).toFixed(3)})`);
  if (hasHue) filters.push(`hue-rotate(${hue.toFixed(1)}deg)`);
  if (hasBlur) filters.push(`blur(${extraBlurPx.toFixed(1)}px)`);

  return filters.join(' ');
}

function mapBlendMode(mode: TimelineClip['transform']['blendMode']): GlobalCompositeOperation {
  switch (mode) {
    case 'screen':
      return 'screen';
    case 'multiply':
      return 'multiply';
    case 'overlay':
      return 'overlay';
    case 'lighten':
      return 'lighten';
    case 'darken':
      return 'darken';
    case 'normal':
    default:
      return 'source-over';
  }
}

export function computeTransitionEnvelope(clip: TimelineClip, localTime: number) {
  let alpha = 1;
  let offsetX = 0;
  let offsetY = 0;
  let scale = 1;
  let rotationDeg = 0;
  let blurPx = 0;
  let flashAlpha = 0;
  let wipeProgress = 1; // 1 = full visible
  let glitchShift = 0;

  if (clip.transitionIn && localTime < clip.transitionIn.duration) {
    const p = Math.max(0, Math.min(1, localTime / Math.max(0.05, clip.transitionIn.duration)));
    const eased = 1 - Math.pow(1 - p, 3);
    switch (clip.transitionIn.type) {
      case 'fade':
      case 'dissolve':
      case 'crossfade':
        alpha *= eased;
        break;
      case 'zoom':
        scale *= 1.45 - 0.45 * eased;
        alpha *= Math.min(1, p * 1.6);
        break;
      case 'slide':
      case 'push':
        offsetX += (1 - eased) * 420;
        break;
      case 'wipe':
        wipeProgress = eased;
        break;
      case 'spin':
        rotationDeg += (1 - eased) * -90;
        scale *= 0.65 + 0.35 * eased;
        alpha *= eased;
        break;
      case 'glitch':
        glitchShift = (1 - p) * 28;
        alpha *= Math.min(1, p * 1.5);
        break;
      case 'flash':
        flashAlpha = Math.max(flashAlpha, (1 - p) * 0.9);
        break;
      case 'blur':
        blurPx += (1 - eased) * 18;
        alpha *= eased;
        break;
    }
  }

  const timeRemaining = clip.duration - localTime;
  if (clip.transitionOut && timeRemaining < clip.transitionOut.duration) {
    const p = Math.max(0, Math.min(1, timeRemaining / Math.max(0.05, clip.transitionOut.duration)));
    const eased = 1 - Math.pow(1 - p, 3);
    switch (clip.transitionOut.type) {
      case 'fade':
      case 'dissolve':
      case 'crossfade':
        alpha *= eased;
        break;
      case 'zoom':
        scale *= 1 + (1 - eased) * 0.35;
        alpha *= eased;
        break;
      case 'slide':
      case 'push':
        offsetX -= (1 - eased) * 420;
        break;
      case 'wipe':
        wipeProgress = Math.min(wipeProgress, eased);
        break;
      case 'spin':
        rotationDeg += (1 - eased) * 90;
        alpha *= eased;
        break;
      case 'glitch':
        glitchShift = Math.max(glitchShift, (1 - p) * 28);
        break;
      case 'flash':
        flashAlpha = Math.max(flashAlpha, (1 - p) * 0.9);
        break;
      case 'blur':
        blurPx += (1 - eased) * 18;
        alpha *= eased;
        break;
    }
  }

  return { alpha, offsetX, offsetY, scale, rotationDeg, blurPx, flashAlpha, wipeProgress, glitchShift };
}

export function drawVisualEffectsOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  clip: TimelineClip,
  playheadTime: number
) {
  let hasVignetteFx = false;

  for (let idx = 0; idx < clip.effects.length; idx++) {
    const fx = clip.effects[idx];
    if (!fx.enabled || fx.intensity <= 0) continue;
    const strength = fx.intensity / 100;

    if (fx.type === 'vignette') {
      hasVignetteFx = true;
      const alphaStr = Math.min(0.88, strength * 0.85).toFixed(2);
      const grad = getCachedRadialGradient(ctx, `vig:${w}x${h}:${alphaStr}`, () => {
        const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.28, w / 2, h / 2, Math.max(w, h) * 0.72);
        g.addColorStop(0, 'rgba(0,0,0,0)');
        g.addColorStop(1, `rgba(0,0,0,${alphaStr})`);
        return g;
      });
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    if (fx.type === 'film_grain' || fx.type === 'retro') {
      ctx.save();
      ctx.globalAlpha = strength * 0.16;
      const seed = Math.floor(playheadTime * 30);
      const count = Math.floor(240 * strength);
      // Batch white dots and black dots separately (2 state changes instead of 240)
      ctx.fillStyle = '#ffffff';
      for (let i = 0; i < count; i += 2) {
        const rx = ((seed * 9301 + i * 49297) % 233280) / 233280;
        const ry = ((seed * 49297 + i * 9301) % 233280) / 233280;
        ctx.fillRect(rx * w, ry * h, 2, 2);
      }
      ctx.fillStyle = '#000000';
      for (let i = 1; i < count; i += 2) {
        const rx = ((seed * 9301 + i * 49297) % 233280) / 233280;
        const ry = ((seed * 49297 + i * 9301) % 233280) / 233280;
        ctx.fillRect(rx * w, ry * h, 2, 2);
      }
      if (fx.type === 'retro') {
        ctx.fillStyle = `rgba(180, 120, 60, ${(strength * 0.22).toFixed(2)})`;
        ctx.fillRect(0, 0, w, h);
      }
      ctx.restore();
    }

    if (fx.type === 'light_leaks' || fx.type === 'light_rays') {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const shift = Math.sin(playheadTime * 1.4) * w * 0.08;
      const grad = ctx.createLinearGradient(shift, 0, w * 0.65 + shift, h);
      grad.addColorStop(0, `rgba(245, 158, 11, ${(strength * 0.42).toFixed(2)})`);
      grad.addColorStop(0.45, `rgba(251, 146, 60, ${(strength * 0.18).toFixed(2)})`);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }

    if (fx.type === 'vhs' || fx.type === 'glitch' || fx.type === 'halftone') {
      ctx.save();
      if (fx.type === 'vhs') {
        ctx.fillStyle = `rgba(0,0,0,${(strength * 0.22).toFixed(2)})`;
        ctx.beginPath();
        for (let y = 0; y < h; y += 4) {
          ctx.rect(0, y, w, 1.5);
        }
        ctx.fill();
        const barY = (playheadTime * 90) % h;
        ctx.fillStyle = `rgba(255,255,255,${(strength * 0.14).toFixed(2)})`;
        ctx.fillRect(0, barY, w, 6);
      } else if (fx.type === 'glitch') {
        const bands = Math.max(2, Math.floor(strength * 6));
        for (let i = 0; i < bands; i++) {
          const y = (Math.sin(playheadTime * 19 + i * 7.3) * 0.5 + 0.5) * h;
          const bh = 6 + (i % 3) * 8;
          ctx.fillStyle =
            i % 2 === 0
              ? `rgba(239,68,68,${(strength * 0.22).toFixed(2)})`
              : `rgba(56,189,248,${(strength * 0.22).toFixed(2)})`;
          ctx.fillRect(0, y, w, bh);
        }
      } else if (fx.type === 'halftone') {
        ctx.fillStyle = `rgba(0,0,0,${(strength * 0.28).toFixed(2)})`;
        const step = Math.max(10, Math.round(22 - strength * 10));
        const r = step * 0.22;
        ctx.beginPath();
        for (let y = 0; y < h; y += step) {
          for (let x = 0; x < w; x += step) {
            ctx.moveTo(x + r, y);
            ctx.arc(x, y, r, 0, Math.PI * 2);
          }
        }
        ctx.fill();
      }
      ctx.restore();
    }

    if (fx.type === 'chromatic_aberration' || fx.type === 'rgb_split') {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const offset = Math.round(strength * 14);
      ctx.strokeStyle = `rgba(239, 68, 68, ${(strength * 0.28).toFixed(2)})`;
      ctx.lineWidth = offset;
      ctx.strokeRect(offset / 2, 0, w - offset, h);
      ctx.strokeStyle = `rgba(34, 211, 238, ${(strength * 0.25).toFixed(2)})`;
      ctx.strokeRect(-offset / 2, 0, w + offset, h);
      ctx.restore();
    }

    if (fx.type === 'glow' || fx.type === 'bloom') {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const alphaStr = (strength * 0.22).toFixed(2);
      const grad = getCachedRadialGradient(ctx, `glow:${w}x${h}:${alphaStr}`, () => {
        const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.6);
        g.addColorStop(0, `rgba(255, 245, 225, ${alphaStr})`);
        g.addColorStop(1, 'rgba(255, 245, 225, 0)');
        return g;
      });
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }

    if (fx.type === 'flash' || fx.type === 'exposure_pulse') {
      const pulse = Math.pow(0.5 + 0.5 * Math.sin(playheadTime * (fx.type === 'flash' ? 14 : 4)), 3);
      ctx.save();
      ctx.fillStyle = `rgba(255,255,255,${(pulse * strength * 0.55).toFixed(2)})`;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }

    if (fx.type === 'cinematic_grade') {
      const barH = Math.round(h * 0.11 * strength);
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, w, barH);
      ctx.fillRect(0, h - barH, w, barH);
    }
  }

  // Color grade vignette + RGB tint overlay
  if (clip.color.vignette > 0 && !hasVignetteFx) {
    const vig = clip.color.vignette / 100;
    const alphaStr = (vig * 0.8).toFixed(2);
    const grad = getCachedRadialGradient(ctx, `cvig:${w}x${h}:${alphaStr}`, () => {
      const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.72);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, `rgba(0,0,0,${alphaStr})`);
      return g;
    });
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  if (clip.color.fade > 0) {
    ctx.fillStyle = `rgba(28, 32, 42, ${((clip.color.fade / 100) * 0.32).toFixed(2)})`;
    ctx.fillRect(0, 0, w, h);
  }

  // RGB channel balance & temperature/tint colour-cast pass so scopes & viewport reflect RGB adjustments accurately
  const rShift = (clip.color.rgbR || 0) + (clip.color.temperature > 0 ? clip.color.temperature * 0.14 : 0);
  const gShift = (clip.color.rgbG || 0) - (clip.color.tint || 0) * 0.12;
  const bShift = (clip.color.rgbB || 0) - (clip.color.temperature < 0 ? clip.color.temperature * 0.18 : 0);
  if (Math.abs(rShift) > 0.5 || Math.abs(gShift) > 0.5 || Math.abs(bShift) > 0.5) {
    const posR = Math.max(0, rShift);
    const posG = Math.max(0, gShift);
    const posB = Math.max(0, bShift);
    if (posR > 0.5 || posG > 0.5 || posB > 0.5) {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const maxPos = Math.max(posR, posG, posB);
      const alpha = Math.min(0.45, maxPos / 110);
      const rr = Math.round((posR / Math.max(1, maxPos)) * 255);
      const gg = Math.round((posG / Math.max(1, maxPos)) * 255);
      const bb = Math.round((posB / Math.max(1, maxPos)) * 255);
      ctx.fillStyle = `rgba(${rr},${gg},${bb},${alpha.toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }

    const negR = Math.max(0, -rShift);
    const negG = Math.max(0, -gShift);
    const negB = Math.max(0, -bShift);
    if (negR > 0.5 || negG > 0.5 || negB > 0.5) {
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      const rr = Math.round(255 * Math.max(0.55, 1 - negR / 110));
      const gg = Math.round(255 * Math.max(0.55, 1 - negG / 110));
      const bb = Math.round(255 * Math.max(0.55, 1 - negB / 110));
      ctx.fillStyle = `rgb(${rr},${gg},${bb})`;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }
  }
}

function drawTextLayer(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  clip: TimelineClip,
  localTime: number,
  scaleFactor: number
) {
  if (!clip.text) return;
  const text = clip.text;
  const evalState = evaluateClipAtLocalTime(clip, localTime);
  const trans = computeTransitionEnvelope(clip, localTime);

  let displayContent = text.content;
  let animY = 0;
  let animX = 0;
  let animScale = 1;
  let animAlpha = 1;
  let extraSpacing = 0;

  const enterP = Math.min(1, localTime / 0.55);
  const easedEnter = 1 - Math.pow(1 - enterP, 3);

  switch (text.animation) {
    case 'fade_up':
      animY = (1 - easedEnter) * 36 * scaleFactor;
      animAlpha = easedEnter;
      break;
    case 'kinetic_pop':
      animScale = enterP < 0.7 ? 0.4 + (enterP / 0.7) * 0.72 : 1.12 - ((enterP - 0.7) / 0.3) * 0.12;
      animAlpha = Math.min(1, enterP * 2);
      break;
    case 'typewriter': {
      const chars = Math.max(1, Math.floor((localTime / Math.max(0.5, clip.duration * 0.75)) * text.content.length));
      displayContent = text.content.slice(0, Math.min(text.content.length, chars));
      break;
    }
    case 'glitch_in':
      if (enterP < 1) {
        animX = Math.sin(localTime * 80) * (1 - enterP) * 26 * scaleFactor;
      }
      break;
    case 'cinematic_reveal':
      extraSpacing = (1 - easedEnter) * 14 * scaleFactor;
      animAlpha = easedEnter;
      break;
    case 'credits_crawl': {
      const progress = localTime / Math.max(0.5, clip.duration);
      animY = (0.55 - progress * 1.1) * h;
      break;
    }
    case 'slide_left':
      animX = (1 - easedEnter) * -220 * scaleFactor;
      animAlpha = easedEnter;
      break;
    case 'zoom_punch':
      animScale = 1.6 - 0.6 * easedEnter;
      animAlpha = easedEnter;
      break;
    case 'none':
    default:
      break;
  }

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, evalState.opacity * trans.alpha * animAlpha));
  ctx.translate(
    w / 2 + (evalState.x + trans.offsetX) * scaleFactor + animX,
    h / 2 + (evalState.y + trans.offsetY) * scaleFactor + animY
  );
  ctx.rotate(((evalState.rotation + trans.rotationDeg) * Math.PI) / 180);
  ctx.scale(evalState.scaleX * trans.scale * animScale, evalState.scaleY * trans.scale * animScale);

  const fontSize = Math.max(10, text.fontSize * scaleFactor);
  ctx.font = `${text.fontWeight} ${fontSize}px "${text.fontFamily}", sans-serif`;
  ctx.textAlign = text.align;
  ctx.textBaseline = 'middle';

  const lines = displayContent.split('\n');
  const lineH = fontSize * text.lineHeight;
  const totalH = lines.length * lineH;
  const spacing = (text.letterSpacing + extraSpacing) * scaleFactor;

  let maxLineW = 0;
  for (const line of lines) {
    const measured = ctx.measureText(line).width + Math.max(0, line.length - 1) * spacing;
    if (measured > maxLineW) maxLineW = measured;
  }

  if (text.backgroundOpacity > 0.01) {
    const padX = 24 * scaleFactor;
    const padY = 14 * scaleFactor;
    ctx.save();
    ctx.globalAlpha *= text.backgroundOpacity;
    ctx.fillStyle = text.backgroundColor;
    const boxX = text.align === 'left' ? -padX : text.align === 'right' ? -maxLineW - padX : -maxLineW / 2 - padX;
    ctx.beginPath();
    ctx.roundRect(boxX, -totalH / 2 - padY, maxLineW + padX * 2, totalH + padY * 2, 10 * scaleFactor);
    ctx.fill();
    ctx.restore();
  }

  ctx.shadowColor = text.shadowColor;
  ctx.shadowBlur = text.shadowBlur * scaleFactor;
  ctx.shadowOffsetY = 3 * scaleFactor;

  lines.forEach((line, idx) => {
    const y = -totalH / 2 + lineH * (idx + 0.5);
    if (text.strokeWidth > 0) {
      ctx.strokeStyle = text.strokeColor;
      ctx.lineWidth = text.strokeWidth * scaleFactor;
      ctx.lineJoin = 'round';
      ctx.strokeText(line, 0, y);
    }
    ctx.fillStyle = text.color;
    ctx.fillText(line, 0, y);
  });

  ctx.restore();
}

function drawStickerLayer(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  clip: TimelineClip,
  localTime: number,
  scaleFactor: number
) {
  if (!clip.sticker) return;
  const st = clip.sticker;
  const evalState = evaluateClipAtLocalTime(clip, localTime);
  const pulse = st.animated ? 1 + Math.sin(localTime * 5) * 0.04 : 1;

  ctx.save();
  ctx.globalAlpha = evalState.opacity;
  ctx.translate(w / 2 + evalState.x * scaleFactor, h / 2 + evalState.y * scaleFactor);
  ctx.rotate((evalState.rotation * Math.PI) / 180);
  ctx.scale(evalState.scaleX * pulse, evalState.scaleY * pulse);

  const s = scaleFactor;

  if (st.shape === 'rec_indicator') {
    const blink = Math.sin(localTime * 6) > -0.2;
    ctx.fillStyle = 'rgba(11,13,16,0.75)';
    ctx.beginPath();
    ctx.roundRect(-140 * s, -28 * s, 280 * s, 56 * s, 8 * s);
    ctx.fill();
    if (blink) {
      ctx.fillStyle = st.primaryColor;
      ctx.beginPath();
      ctx.arc(-108 * s, 0, 9 * s, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = st.secondaryColor;
    ctx.font = `600 ${24 * s}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(st.label || 'REC', -86 * s, 1 * s);
  } else if (st.shape === 'frame') {
    const fw = w * 0.86;
    const fh = h * 0.82;
    const corner = 44 * s;
    ctx.strokeStyle = st.primaryColor;
    ctx.lineWidth = 4 * s;
    const coords = [
      [-fw / 2, -fh / 2, 1, 1],
      [fw / 2, -fh / 2, -1, 1],
      [-fw / 2, fh / 2, 1, -1],
      [fw / 2, fh / 2, -1, -1],
    ];
    for (const [cx, cy, dx, dy] of coords) {
      ctx.beginPath();
      ctx.moveTo(cx + dx * corner, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy + dy * corner);
      ctx.stroke();
    }
  } else if (st.shape === 'arrow') {
    ctx.fillStyle = st.primaryColor;
    ctx.beginPath();
    ctx.moveTo(-90 * s, -18 * s);
    ctx.lineTo(30 * s, -18 * s);
    ctx.lineTo(30 * s, -48 * s);
    ctx.lineTo(100 * s, 0);
    ctx.lineTo(30 * s, 48 * s);
    ctx.lineTo(30 * s, 18 * s);
    ctx.lineTo(-90 * s, 18 * s);
    ctx.closePath();
    ctx.fill();
  } else if (st.shape === 'burst') {
    ctx.fillStyle = st.primaryColor;
    ctx.beginPath();
    const spikes = 12;
    for (let i = 0; i < spikes * 2; i++) {
      const r = (i % 2 === 0 ? 96 : 56) * s;
      const angle = (i * Math.PI) / spikes + localTime * 0.8;
      const px = Math.cos(angle) * r;
      const py = Math.sin(angle) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    if (st.label) {
      ctx.fillStyle = '#0B0D10';
      ctx.font = `700 ${28 * s}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(st.label, 0, 0);
    }
  } else if (st.shape === 'badge') {
    ctx.fillStyle = st.primaryColor;
    ctx.beginPath();
    ctx.roundRect(-110 * s, -34 * s, 220 * s, 68 * s, 12 * s);
    ctx.fill();
    ctx.fillStyle = st.secondaryColor;
    ctx.font = `700 ${28 * s}px "Plus Jakarta Sans", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(st.label || 'NEW', 0, 1 * s);
  } else if (st.shape === 'lower_third_bar') {
    ctx.fillStyle = st.secondaryColor;
    ctx.fillRect(-260 * s, -28 * s, 520 * s, 56 * s);
    ctx.fillStyle = st.primaryColor;
    ctx.fillRect(-260 * s, -28 * s, 12 * s, 56 * s);
    ctx.fillStyle = '#F8FAFC';
    ctx.font = `600 ${24 * s}px "Plus Jakarta Sans", sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(st.label || 'CHAPTER', -230 * s, 1 * s);
  } else if (st.shape === 'progress_bar') {
    const progress = Math.max(0, Math.min(1, localTime / Math.max(0.1, clip.duration)));
    const bw = w * 0.88;
    ctx.fillStyle = st.secondaryColor;
    ctx.fillRect(-bw / 2, h * 0.44, bw, 8 * s);
    ctx.fillStyle = st.primaryColor;
    ctx.fillRect(-bw / 2, h * 0.44, bw * progress, 8 * s);
  } else if (st.shape === 'particles') {
    for (let i = 0; i < 28; i++) {
      const px = ((Math.sin(i * 12.7 + localTime * 0.7) * 0.48) * w);
      const py = (((((i * 73) % 100) / 100 - localTime * 0.12) % 1 + 1) % 1 - 0.5) * h;
      const r = (2.5 + (i % 4) * 1.4) * s;
      ctx.fillStyle = i % 3 === 0 ? st.secondaryColor : st.primaryColor;
      ctx.globalAlpha = evalState.opacity * (0.35 + (i % 5) * 0.12);
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

function drawCaptionsOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  captions: CaptionSegment[],
  style: CaptionStyle,
  playheadTime: number,
  scaleFactor: number
) {
  const active = captions.find((c) => playheadTime >= c.startTime && playheadTime <= c.endTime);
  if (!active) return;

  const fontSize = Math.max(12, style.fontSize * scaleFactor);
  ctx.save();
  ctx.font = `700 ${fontSize}px "${style.fontFamily}", sans-serif`;
  ctx.textBaseline = 'middle';

  const y = h * style.positionY;
  const words = active.words && active.words.length > 0
    ? active.words
    : active.text.split(/\s+/).map((word) => ({ word, start: active.startTime, end: active.endTime }));

  const spaceW = ctx.measureText(' ').width;
  const wordWidths = new Array<number>(words.length);
  let totalW = 0;
  for (let i = 0; i < words.length; i++) {
    const ww = ctx.measureText(words[i].word).width;
    wordWidths[i] = ww;
    totalW += ww + (i > 0 ? spaceW : 0);
  }

  if (style.backgroundOpacity > 0.01) {
    const padX = 20 * scaleFactor;
    const padY = 12 * scaleFactor;
    ctx.fillStyle = style.backgroundColor;
    ctx.globalAlpha = style.backgroundOpacity;
    ctx.beginPath();
    ctx.roundRect(w / 2 - totalW / 2 - padX, y - fontSize * 0.65 - padY / 2, totalW + padX * 2, fontSize * 1.3 + padY, 10 * scaleFactor);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  let cursorX = w / 2 - totalW / 2;
  ctx.textAlign = 'left';
  ctx.shadowColor = 'rgba(0,0,0,0.8)';
  ctx.shadowBlur = 8 * scaleFactor;
  for (let i = 0; i < words.length; i++) {
    const item = words[i];
    const isCurrent = style.animation === 'karaoke' && playheadTime >= item.start && playheadTime <= item.end;
    ctx.fillStyle = isCurrent ? style.highlightColor : style.color;
    ctx.fillText(item.word, cursorX, y);
    cursorX += wordWidths[i] + spaceW;
  }
  ctx.restore();
}

export function renderFrameToCanvas(
  canvas: HTMLCanvasElement,
  project: ProjectData,
  playheadTime: number,
  options: RenderContextOptions
) {
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  const scaleFactor = h / Math.max(1, project.height);

  // Clear background
  ctx.save();
  ctx.fillStyle = project.backgroundColor || '#000000';
  ctx.fillRect(0, 0, w, h);

  // Cached ordered visible tracks bottom-to-top (higher order renders first / behind)
  const { visibleTracks, visibleMap } = getTrackLayout(project.tracks);

  // Single-pass index of active clips at current playhead (avoids O(tracks * clips) scans)
  let activeEffectClips: TimelineClip[] | null = null;
  let activeByTrack: Map<string, TimelineClip[]> | null = null;

  for (let i = 0; i < project.clips.length; i++) {
    const c = project.clips[i];
    if (playheadTime < c.startTime || playheadTime >= c.startTime + c.duration) continue;
    if (visibleMap.get(c.trackId) === false) continue;

    if (c.kind === 'effect') {
      if (!activeEffectClips) activeEffectClips = [];
      activeEffectClips.push(c);
    } else if (c.kind !== 'audio') {
      if (!activeByTrack) activeByTrack = new Map();
      let list = activeByTrack.get(c.trackId);
      if (!list) {
        list = [];
        activeByTrack.set(c.trackId, list);
      }
      list.push(c);
    }
  }

  for (let tIdx = 0; tIdx < visibleTracks.length; tIdx++) {
    const track = visibleTracks[tIdx];
    if (track.type === 'effect') continue;

    const activeClips = activeByTrack?.get(track.id);
    if (!activeClips) continue;

    for (let cIdx = 0; cIdx < activeClips.length; cIdx++) {
      const clip = activeClips[cIdx];
      const localTime = Math.max(0, playheadTime - clip.startTime);

      if (clip.kind === 'text') {
        drawTextLayer(ctx, w, h, clip, localTime, scaleFactor);
        continue;
      }

      if (clip.kind === 'sticker') {
        drawStickerLayer(ctx, w, h, clip, localTime, scaleFactor);
        continue;
      }

      if (clip.kind !== 'video' && clip.kind !== 'image') continue;

      const el = clip.mediaId ? options.mediaElements.get(clip.mediaId) : undefined;
      if (!el) continue;

      const mediaW =
        typeof HTMLVideoElement !== 'undefined' && el instanceof HTMLVideoElement
          ? el.videoWidth
          : typeof HTMLImageElement !== 'undefined' && el instanceof HTMLImageElement
            ? el.naturalWidth
            : el.width;
      const mediaH =
        typeof HTMLVideoElement !== 'undefined' && el instanceof HTMLVideoElement
          ? el.videoHeight
          : typeof HTMLImageElement !== 'undefined' && el instanceof HTMLImageElement
            ? el.naturalHeight
            : el.height;
      if (!mediaW || !mediaH) continue;

      const evalState = evaluateClipAtLocalTime(clip, localTime);
      const trans = computeTransitionEnvelope(clip, localTime);

      // Compute camera shake / smooth zoom / motion effects
      let fxOffsetX = 0;
      let fxOffsetY = 0;
      let fxScale = 1;
      let fxBlur = trans.blurPx;
      let pixelateScale = 1;

      for (const fx of clip.effects) {
        if (!fx.enabled) continue;
        const s = fx.intensity / 100;
        if (fx.type === 'camera_shake') {
          fxOffsetX += Math.sin(playheadTime * 37) * 16 * s;
          fxOffsetY += Math.cos(playheadTime * 43) * 12 * s;
        } else if (fx.type === 'smooth_zoom') {
          const prog = localTime / Math.max(0.1, clip.duration);
          fxScale *= 1 + prog * 0.22 * s;
        } else if (fx.type === 'lens_blur' || fx.type === 'motion_blur' || fx.type === 'zoom_blur' || fx.type === 'directional_blur') {
          fxBlur += 10 * s;
        } else if (fx.type === 'pixelation') {
          pixelateScale = Math.max(0.06, 1 - s * 0.9);
        }
      }

      const drawMediaPass = (applyGrade: boolean) => {
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, evalState.opacity * trans.alpha));
        ctx.globalCompositeOperation = mapBlendMode(clip.transform.blendMode);

        if (trans.wipeProgress < 0.999) {
          ctx.beginPath();
          ctx.rect(0, 0, w * trans.wipeProgress, h);
          ctx.clip();
        }

        // Masking
        if (clip.transform.mask === 'circle') {
          ctx.beginPath();
          ctx.arc(w / 2, h / 2, Math.min(w, h) * 0.44, 0, Math.PI * 2);
          ctx.clip();
        } else if (clip.transform.mask === 'rounded') {
          ctx.beginPath();
          ctx.roundRect(w * 0.05, h * 0.05, w * 0.9, h * 0.9, 40 * scaleFactor);
          ctx.clip();
        } else if (clip.transform.mask === 'cinema235') {
          const bar = h * 0.12;
          ctx.beginPath();
          ctx.rect(0, bar, w, h - bar * 2);
          ctx.clip();
        } else if (clip.transform.mask === 'split') {
          ctx.beginPath();
          ctx.rect(0, 0, w / 2, h);
          ctx.clip();
        }

        ctx.translate(
          w / 2 + (evalState.x + trans.offsetX + fxOffsetX + trans.glitchShift) * scaleFactor,
          h / 2 + (evalState.y + trans.offsetY + fxOffsetY) * scaleFactor
        );
        ctx.rotate(((evalState.rotation + trans.rotationDeg) * Math.PI) / 180);
        ctx.scale(
          evalState.scaleX * trans.scale * fxScale * (clip.transform.flipH ? -1 : 1),
          evalState.scaleY * trans.scale * fxScale * (clip.transform.flipV ? -1 : 1)
        );

        // Fit calculation
        const mediaAspect = mediaW / mediaH;
        const canvasAspect = w / h;
        let drawW = w;
        let drawH = h;
        if (clip.transform.fitMode === 'contain') {
          if (mediaAspect > canvasAspect) {
            drawW = w;
            drawH = w / mediaAspect;
          } else {
            drawH = h;
            drawW = h * mediaAspect;
          }
        } else if (clip.transform.fitMode === 'cover') {
          if (mediaAspect > canvasAspect) {
            drawH = h;
            drawW = h * mediaAspect;
          } else {
            drawW = w;
            drawH = w / mediaAspect;
          }
        }

        const cropL = clip.transform.cropLeft * mediaW;
        const cropR = clip.transform.cropRight * mediaW;
        const cropT = clip.transform.cropTop * mediaH;
        const cropB = clip.transform.cropBottom * mediaH;
        const srcW = Math.max(4, mediaW - cropL - cropR);
        const srcH = Math.max(4, mediaH - cropT - cropB);

        const filterStr = applyGrade
          ? buildCssFilterFromColor(clip.color, evalState.exposure, evalState.saturation, fxBlur * scaleFactor)
          : 'none';
        if (filterStr !== 'none') {
          ctx.filter = filterStr;
        }

        if (applyGrade && pixelateScale < 0.95) {
          const lowW = Math.max(8, Math.round(drawW * pixelateScale));
          const lowH = Math.max(8, Math.round(drawH * pixelateScale));
          const scratch = getPixelateScratchCanvas(ctx, lowW, lowH);
          const sCtx = scratch?.getContext('2d');
          if (scratch && sCtx) {
            sCtx.imageSmoothingEnabled = true;
            sCtx.clearRect(0, 0, lowW, lowH);
            sCtx.drawImage(el, cropL, cropT, srcW, srcH, 0, 0, lowW, lowH);
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(scratch, 0, 0, lowW, lowH, -drawW / 2, -drawH / 2, drawW, drawH);
            ctx.imageSmoothingEnabled = true;
          } else {
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(el, cropL, cropT, srcW, srcH, -drawW / 2, -drawH / 2, drawW, drawH);
          }
        } else {
          ctx.drawImage(el, cropL, cropT, srcW, srcH, -drawW / 2, -drawH / 2, drawW, drawH);
        }
        if (filterStr !== 'none') {
          ctx.filter = 'none';
        }
        ctx.restore();

        if (applyGrade) {
          drawVisualEffectsOverlay(ctx, w, h, clip, playheadTime);
        }

        if (trans.flashAlpha > 0.01) {
          ctx.fillStyle = `rgba(255,255,255,${trans.flashAlpha.toFixed(2)})`;
          ctx.fillRect(0, 0, w, h);
        }
      };

      if (options.bypassColorAndEffects) {
        drawMediaPass(false);
      } else if (options.compareBeforeAfter) {
        const splitPx = Math.round(w * (options.compareSplitX ?? 0.5));
        // Left side: Before (ungraded)
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, splitPx, h);
        ctx.clip();
        drawMediaPass(false);
        ctx.restore();

        // Right side: After (graded + effects)
        ctx.save();
        ctx.beginPath();
        ctx.rect(splitPx, 0, w - splitPx, h);
        ctx.clip();
        drawMediaPass(true);
        ctx.restore();

        // Split divider line
        ctx.save();
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(splitPx, 0);
        ctx.lineTo(splitPx, h);
        ctx.stroke();
        ctx.fillStyle = 'rgba(11,13,16,0.78)';
        ctx.fillRect(14, 14, 82, 26);
        ctx.fillRect(w - 96, 14, 82, 26);
        ctx.fillStyle = '#E6E9EF';
        ctx.font = '600 12px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('BEFORE', 55, 27);
        ctx.fillStyle = '#F59E0B';
        ctx.fillText('AFTER', w - 55, 27);
        ctx.restore();
      } else {
        drawMediaPass(true);
      }
    }
  }

  // Apply adjustment / FX track overlays
  if (activeEffectClips && !options.bypassColorAndEffects) {
    for (let i = 0; i < activeEffectClips.length; i++) {
      drawVisualEffectsOverlay(ctx, w, h, activeEffectClips[i], playheadTime);
    }
  }

  // Captions layer on top
  if (project.captions.length > 0) {
    drawCaptionsOverlay(ctx, w, h, project.captions, project.captionStyle, playheadTime, scaleFactor);
  }

  // Transform handles for selected clip
  if (options.showTransformHandles && options.selectedClipId) {
    const sel = project.clips.find(
      (c) =>
        c.id === options.selectedClipId &&
        c.kind !== 'audio' &&
        c.kind !== 'effect' &&
        playheadTime >= c.startTime &&
        playheadTime <= c.startTime + c.duration
    );
    if (sel) {
      const localTime = Math.max(0, playheadTime - sel.startTime);
      const ev = evaluateClipAtLocalTime(sel, localTime);
      const boxW = (sel.kind === 'text' ? w * 0.52 : w * 0.72) * ev.scaleX;
      const boxH = (sel.kind === 'text' ? h * 0.2 : h * 0.72) * ev.scaleY;

      ctx.save();
      ctx.translate(w / 2 + ev.x * scaleFactor, h / 2 + ev.y * scaleFactor);
      ctx.rotate((ev.rotation * Math.PI) / 180);
      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(-boxW / 2, -boxH / 2, boxW, boxH);
      ctx.setLineDash([]);

      // Corner scale handles
      const corners = [
        [-boxW / 2, -boxH / 2],
        [boxW / 2, -boxH / 2],
        [-boxW / 2, boxH / 2],
        [boxW / 2, boxH / 2],
      ];
      ctx.fillStyle = '#F59E0B';
      ctx.strokeStyle = '#0B0D10';
      ctx.lineWidth = 1.5;
      for (const [cx, cy] of corners) {
        ctx.fillRect(cx - 5, cy - 5, 10, 10);
        ctx.strokeRect(cx - 5, cy - 5, 10, 10);
      }

      // Rotation stem
      ctx.beginPath();
      ctx.moveTo(0, -boxH / 2);
      ctx.lineTo(0, -boxH / 2 - 22);
      ctx.strokeStyle = '#F59E0B';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, -boxH / 2 - 26, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  ctx.restore();
}
