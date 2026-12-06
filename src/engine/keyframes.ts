import type { EasingType, Keyframe, KeyframeProperty, TimelineClip } from '../types/project';

/**
 * Evaluates a cubic Bezier curve defined by control points (0,0), (x1,y1), (x2,y2), (1,1)
 * for a given input x in [0, 1] using Newton-Raphson + bisection fallback.
 */
export function evaluateCubicBezier(
  x: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;

  const sampleX = (t: number) => ((1 - 3 * x2 + 3 * x1) * t + (3 * x2 - 6 * x1)) * t * t + 3 * x1 * t;
  const sampleY = (t: number) => ((1 - 3 * y2 + 3 * y1) * t + (3 * y2 - 6 * y1)) * t * t + 3 * y1 * t;
  const sampleDX = (t: number) => (3 * (1 - 3 * x2 + 3 * x1) * t + 2 * (3 * x2 - 6 * x1)) * t + 3 * x1;

  let t = x;
  for (let i = 0; i < 6; i++) {
    const err = sampleX(t) - x;
    if (Math.abs(err) < 1e-6) break;
    const dx = sampleDX(t);
    if (Math.abs(dx) < 1e-6) break;
    t = Math.max(0, Math.min(1, t - err / dx));
  }

  // Bisection guarantee if Newton did not converge tightly
  if (Math.abs(sampleX(t) - x) > 1e-4) {
    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < 16; i++) {
      const mid = sampleX(t);
      if (Math.abs(mid - x) < 1e-5) break;
      if (mid < x) lo = t;
      else hi = t;
      t = (lo + hi) * 0.5;
    }
  }

  return sampleY(t);
}

export function applyEasing(
  t: number,
  easing: EasingType,
  bezier?: [number, number, number, number]
): number {
  const clamped = Math.max(0, Math.min(1, t));
  switch (easing) {
    case 'easeIn':
      return clamped * clamped * clamped;
    case 'easeOut': {
      const inv = 1 - clamped;
      return 1 - inv * inv * inv;
    }
    case 'easeInOut':
      return clamped < 0.5
        ? 4 * clamped * clamped * clamped
        : 1 - Math.pow(-2 * clamped + 2, 3) / 2;
    case 'bezier': {
      const [x1, y1, x2, y2] = bezier ?? [0.25, 0.1, 0.25, 1.0];
      return evaluateCubicBezier(clamped, x1, y1, x2, y2);
    }
    case 'linear':
    default:
      return clamped;
  }
}

const sortedKeyframesCache = new WeakMap<Keyframe[], Map<KeyframeProperty, Keyframe[]>>();

function getSortedKeyframesByProperty(keyframes: Keyframe[]): Map<KeyframeProperty, Keyframe[]> {
  let map = sortedKeyframesCache.get(keyframes);
  if (map) return map;

  map = new Map<KeyframeProperty, Keyframe[]>();
  for (let i = 0; i < keyframes.length; i++) {
    const k = keyframes[i];
    let list = map.get(k.property);
    if (!list) {
      list = [];
      map.set(k.property, list);
    }
    list.push(k);
  }
  for (const list of map.values()) {
    if (list.length > 1) {
      list.sort((a, b) => a.time - b.time);
    }
  }
  sortedKeyframesCache.set(keyframes, map);
  return map;
}

function interpolateSortedKeyframes(
  matching: Keyframe[] | undefined,
  localTime: number,
  defaultValue: number
): number {
  if (!matching || matching.length === 0) return defaultValue;
  const len = matching.length;
  if (len === 1 || localTime <= matching[0].time) return matching[0].value;
  if (localTime >= matching[len - 1].time) return matching[len - 1].value;

  for (let i = 0; i < len - 1; i++) {
    const a = matching[i];
    const b = matching[i + 1];
    if (localTime >= a.time && localTime <= b.time) {
      const span = b.time - a.time;
      if (span <= 1e-6) return b.value;
      const rawT = (localTime - a.time) / span;
      const easedT = applyEasing(rawT, a.easing, a.bezier);
      return a.value + (b.value - a.value) * easedT;
    }
  }

  return defaultValue;
}

export function evaluateKeyframes(
  keyframes: Keyframe[],
  property: KeyframeProperty,
  localTime: number,
  defaultValue: number
): number {
  if (keyframes.length === 0) return defaultValue;
  const byProp = getSortedKeyframesByProperty(keyframes);
  return interpolateSortedKeyframes(byProp.get(property), localTime, defaultValue);
}

export interface EvaluatedClipState {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  opacity: number;
  volume: number;
  exposure: number;
  saturation: number;
}

export function evaluateClipAtLocalTime(clip: TimelineClip, localTime: number): EvaluatedClipState {
  // Fast path: 95%+ of clips have zero keyframes — avoid all allocations and lookups
  if (clip.keyframes.length === 0) {
    return {
      x: clip.transform.x,
      y: clip.transform.y,
      scaleX: clip.transform.scaleX,
      scaleY: clip.transform.scaleY,
      rotation: clip.transform.rotation,
      opacity: Math.max(0, Math.min(1, clip.transform.opacity)),
      volume: Math.max(0, Math.min(2, clip.audio.volume)),
      exposure: clip.color.exposure,
      saturation: clip.color.saturation,
    };
  }

  const byProp = getSortedKeyframesByProperty(clip.keyframes);
  return {
    x: interpolateSortedKeyframes(byProp.get('x'), localTime, clip.transform.x),
    y: interpolateSortedKeyframes(byProp.get('y'), localTime, clip.transform.y),
    scaleX: interpolateSortedKeyframes(byProp.get('scaleX'), localTime, clip.transform.scaleX),
    scaleY: interpolateSortedKeyframes(byProp.get('scaleY'), localTime, clip.transform.scaleY),
    rotation: interpolateSortedKeyframes(byProp.get('rotation'), localTime, clip.transform.rotation),
    opacity: Math.max(0, Math.min(1, interpolateSortedKeyframes(byProp.get('opacity'), localTime, clip.transform.opacity))),
    volume: Math.max(0, Math.min(2, interpolateSortedKeyframes(byProp.get('volume'), localTime, clip.audio.volume))),
    exposure: interpolateSortedKeyframes(byProp.get('exposure'), localTime, clip.color.exposure),
    saturation: interpolateSortedKeyframes(byProp.get('saturation'), localTime, clip.color.saturation),
  };
}
