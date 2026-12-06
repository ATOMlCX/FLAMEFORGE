import {
  createDefaultAudio,
  createDefaultColorGrade,
  createDefaultSpeed,
  createDefaultText,
  createDefaultTransform,
  getDimensionsForAspectRatio,
  type AIEditOperation,
  type AIEditPlan,
  type EffectType,
  type KeyframeProperty,
  type ProjectData,
  type TextAnimationType,
  type TimelineClip,
  type TransitionType,
} from '../types/project';
import { COLOR_PRESETS, EFFECT_CATALOG } from './presets';
import { MIN_CLIP_DURATION, snapToFrame, splitClipAtTime } from './timebase';

const VALID_OPS = new Set<AIEditOperation['op']>([
  'set_aspect_ratio',
  'trim_clip',
  'split_clip',
  'remove_clip',
  'move_clip',
  'set_speed',
  'set_color_grade',
  'add_effect',
  'add_transition',
  'remove_transition',
  'add_text',
  'update_text',
  'add_keyframe',
  'add_caption',
  'update_caption_style',
  'sync_to_beats',
]);

const VALID_EFFECTS = new Set<EffectType>(EFFECT_CATALOG.map((e) => e.type));
const VALID_TRANSITIONS = new Set<TransitionType>([
  'fade',
  'dissolve',
  'crossfade',
  'zoom',
  'slide',
  'wipe',
  'spin',
  'push',
  'glitch',
  'flash',
  'blur',
]);
const VALID_KEYFRAME_PROPS = new Set<KeyframeProperty>([
  'x',
  'y',
  'scaleX',
  'scaleY',
  'rotation',
  'opacity',
  'volume',
  'exposure',
  'saturation',
]);
const VALID_TEXT_ANIMS = new Set<TextAnimationType>([
  'none',
  'fade_up',
  'kinetic_pop',
  'typewriter',
  'glitch_in',
  'cinematic_reveal',
  'credits_crawl',
  'slide_left',
  'zoom_punch',
]);

export interface ValidationResult {
  validOperations: AIEditOperation[];
  warnings: string[];
}

export function validateAIEditPlan(
  operations: unknown,
  project: ProjectData
): ValidationResult {
  const validOperations: AIEditOperation[] = [];
  const warnings: string[] = [];

  if (!Array.isArray(operations)) {
    return { validOperations, warnings: ['AI response contained no valid operations array.'] };
  }

  const clipIdSet = new Set(project.clips.map((c) => c.id));
  const videoClips = project.clips
    .filter((c) => c.kind === 'video' || c.kind === 'image')
    .sort((a, b) => a.startTime - b.startTime);

  for (let i = 0; i < Math.min(operations.length, 40); i++) {
    const raw = operations[i] as Record<string, unknown>;
    if (!raw || typeof raw !== 'object') continue;
    const op = raw.op as AIEditOperation['op'];
    if (!VALID_OPS.has(op)) {
      warnings.push(`Ignored unsupported operation "${String(raw.op)}".`);
      continue;
    }

    const description =
      typeof raw.description === 'string' && raw.description.trim()
        ? raw.description.trim().slice(0, 180)
        : `Apply ${op.replace(/_/g, ' ')}`;

    let resolvedClipId = typeof raw.clipId === 'string' ? raw.clipId : undefined;
    if (resolvedClipId && !clipIdSet.has(resolvedClipId)) {
      if (typeof raw.clipIndex === 'number' && videoClips[raw.clipIndex]) {
        resolvedClipId = videoClips[raw.clipIndex].id;
      } else if (videoClips[0]) {
        resolvedClipId = videoClips[0].id;
      } else {
        resolvedClipId = undefined;
      }
    } else if (!resolvedClipId && typeof raw.clipIndex === 'number' && videoClips[raw.clipIndex]) {
      resolvedClipId = videoClips[raw.clipIndex].id;
    }

    const sanitized: AIEditOperation = {
      op,
      description,
      clipId: resolvedClipId,
      clipIndex: typeof raw.clipIndex === 'number' ? raw.clipIndex : undefined,
      transitionIndex: typeof raw.transitionIndex === 'number' ? raw.transitionIndex : undefined,
      trackId: typeof raw.trackId === 'string' ? raw.trackId : undefined,
    };

    if (op === 'set_aspect_ratio') {
      const ar = raw.aspectRatio;
      if (ar === '16:9' || ar === '9:16' || ar === '1:1' || ar === '4:5') {
        sanitized.aspectRatio = ar;
        validOperations.push(sanitized);
      } else {
        warnings.push(`Skipped invalid aspect ratio "${String(ar)}".`);
      }
      continue;
    }

    if (op === 'add_effect') {
      const effectType = raw.effectType as EffectType;
      if (!VALID_EFFECTS.has(effectType)) {
        warnings.push(`Skipped unknown effect "${String(raw.effectType)}".`);
        continue;
      }
      sanitized.effectType = effectType;
      sanitized.effectIntensity = Math.max(5, Math.min(100, Number(raw.effectIntensity) || 45));
      validOperations.push(sanitized);
      continue;
    }

    if (op === 'add_transition') {
      const tType = raw.transitionType as TransitionType;
      if (!VALID_TRANSITIONS.has(tType)) {
        warnings.push(`Skipped unknown transition "${String(raw.transitionType)}".`);
        continue;
      }
      sanitized.transitionType = tType;
      sanitized.transitionDuration = Math.max(0.15, Math.min(2.5, Number(raw.transitionDuration) || 0.5));
      sanitized.transitionPosition = raw.transitionPosition === 'out' ? 'out' : 'in';
      validOperations.push(sanitized);
      continue;
    }

    if (op === 'remove_transition') {
      sanitized.transitionPosition = raw.transitionPosition === 'out' ? 'out' : 'in';
      validOperations.push(sanitized);
      continue;
    }

    if (op === 'set_speed') {
      sanitized.speedRate = Math.max(0.25, Math.min(4.0, Number(raw.speedRate) || 1.25));
      validOperations.push(sanitized);
      continue;
    }

    if (op === 'set_color_grade') {
      if (typeof raw.colorPreset === 'string') {
        sanitized.colorPreset = raw.colorPreset;
      }
      if (raw.colorPatch && typeof raw.colorPatch === 'object') {
        const patch: Record<string, number> = {};
        const allowedKeys = ['exposure', 'brightness', 'contrast', 'saturation', 'temperature', 'tint', 'highlights', 'shadows', 'fade', 'vignette', 'sharpness'];
        for (const key of allowedKeys) {
          const v = (raw.colorPatch as Record<string, unknown>)[key];
          if (typeof v === 'number' && Number.isFinite(v)) {
            patch[key] = Math.max(-100, Math.min(100, v));
          }
        }
        sanitized.colorPatch = patch;
      }
      validOperations.push(sanitized);
      continue;
    }

    if (op === 'add_text' || op === 'update_text') {
      sanitized.textContent = typeof raw.textContent === 'string' ? raw.textContent.slice(0, 200) : undefined;
      sanitized.fontSize = typeof raw.fontSize === 'number' ? Math.max(16, Math.min(140, raw.fontSize)) : undefined;
      sanitized.textColor = typeof raw.textColor === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(raw.textColor) ? raw.textColor : undefined;
      if (typeof raw.textAnimation === 'string' && VALID_TEXT_ANIMS.has(raw.textAnimation as TextAnimationType)) {
        sanitized.textAnimation = raw.textAnimation as TextAnimationType;
      }
      sanitized.startTime = typeof raw.startTime === 'number' ? Math.max(0, raw.startTime) : 0;
      sanitized.duration = typeof raw.duration === 'number' ? Math.max(0.5, Math.min(30, raw.duration)) : 3.5;
      validOperations.push(sanitized);
      continue;
    }

    if (op === 'add_keyframe') {
      const prop = raw.keyframeProperty as KeyframeProperty;
      if (!VALID_KEYFRAME_PROPS.has(prop)) {
        warnings.push(`Skipped unknown keyframe property "${String(raw.keyframeProperty)}".`);
        continue;
      }
      sanitized.keyframeProperty = prop;
      sanitized.keyframeTime = Math.max(0, Number(raw.keyframeTime) || 0);
      sanitized.keyframeValue = Number(raw.keyframeValue) || 1;
      sanitized.keyframeEasing =
        raw.keyframeEasing === 'easeIn' ||
        raw.keyframeEasing === 'easeOut' ||
        raw.keyframeEasing === 'easeInOut' ||
        raw.keyframeEasing === 'linear'
          ? raw.keyframeEasing
          : 'easeInOut';
      validOperations.push(sanitized);
      continue;
    }

    if (op === 'add_caption') {
      const text = typeof raw.captionText === 'string' ? raw.captionText.trim().slice(0, 160) : '';
      if (!text) continue;
      sanitized.captionText = text;
      sanitized.captionStart = Math.max(0, Number(raw.captionStart) || 0);
      sanitized.captionEnd = Math.max(sanitized.captionStart + 0.4, Number(raw.captionEnd) || sanitized.captionStart + 2.5);
      validOperations.push(sanitized);
      continue;
    }

    if (op === 'update_caption_style') {
      sanitized.captionFontSize = typeof raw.captionFontSize === 'number' ? Math.max(18, Math.min(96, raw.captionFontSize)) : undefined;
      sanitized.textColor = typeof raw.textColor === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(raw.textColor) ? raw.textColor : undefined;
      validOperations.push(sanitized);
      continue;
    }

    if (op === 'trim_clip') {
      sanitized.sourceIn = typeof raw.sourceIn === 'number' ? Math.max(0, raw.sourceIn) : undefined;
      sanitized.duration = typeof raw.duration === 'number' ? Math.max(MIN_CLIP_DURATION, raw.duration) : undefined;
      validOperations.push(sanitized);
      continue;
    }

    if (op === 'split_clip') {
      sanitized.splitTime = typeof raw.splitTime === 'number' ? Math.max(0.1, raw.splitTime) : undefined;
      validOperations.push(sanitized);
      continue;
    }

    if (op === 'move_clip') {
      sanitized.startTime = typeof raw.startTime === 'number' ? Math.max(0, raw.startTime) : 0;
      validOperations.push(sanitized);
      continue;
    }

    if (op === 'remove_clip' || op === 'sync_to_beats') {
      validOperations.push(sanitized);
    }
  }

  return { validOperations, warnings };
}

export function applyAIEditPlan(project: ProjectData, plan: AIEditPlan): ProjectData {
  let next: ProjectData = {
    ...project,
    clips: project.clips.map((c) => ({
      ...c,
      transform: { ...c.transform },
      speed: { ...c.speed },
      color: { ...c.color },
      effects: c.effects.map((e) => ({ ...e })),
      keyframes: c.keyframes.map((k) => ({ ...k })),
      audio: { ...c.audio },
      text: c.text ? { ...c.text } : undefined,
      sticker: c.sticker ? { ...c.sticker } : undefined,
      transitionIn: c.transitionIn ? { ...c.transitionIn } : null,
      transitionOut: c.transitionOut ? { ...c.transitionOut } : null,
    })),
    captions: project.captions.map((cap) => ({ ...cap })),
    captionStyle: { ...project.captionStyle },
    updatedAt: Date.now(),
  };

  const findTargetClip = (op: AIEditOperation): TimelineClip | undefined => {
    if (op.clipId) {
      const exact = next.clips.find((c) => c.id === op.clipId);
      if (exact) return exact;
    }
    const visual = next.clips
      .filter((c) => c.kind === 'video' || c.kind === 'image')
      .sort((a, b) => a.startTime - b.startTime);
    if (typeof op.clipIndex === 'number' && visual[op.clipIndex]) {
      return visual[op.clipIndex];
    }
    return visual[0] ?? next.clips[0];
  };

  const textTrack = next.tracks.find((t) => t.type === 'text') ?? next.tracks[0];

  for (let opIdx = 0; opIdx < plan.operations.length; opIdx++) {
    const op = plan.operations[opIdx];

    switch (op.op) {
      case 'set_aspect_ratio': {
        if (op.aspectRatio) {
          const dims = getDimensionsForAspectRatio(op.aspectRatio, 1080);
          next = {
            ...next,
            aspectRatio: op.aspectRatio,
            width: dims.width,
            height: dims.height,
            clips: next.clips.map((c) =>
              c.kind === 'video' || c.kind === 'image'
                ? { ...c, transform: { ...c.transform, fitMode: op.aspectRatio === '9:16' ? 'cover' : c.transform.fitMode } }
                : c
            ),
          };
        }
        break;
      }

      case 'trim_clip': {
        const target = findTargetClip(op);
        if (!target) break;
        const newDur = Math.max(MIN_CLIP_DURATION, snapToFrame(op.duration ?? target.duration, next.fps));
        const newSourceIn = op.sourceIn !== undefined ? Math.max(0, op.sourceIn) : target.sourceIn;
        target.sourceIn = newSourceIn;
        target.duration = newDur;
        target.sourceOut = newSourceIn + newDur * (target.speed.rate || 1);
        break;
      }

      case 'split_clip': {
        const target = findTargetClip(op);
        if (!target) break;
        const splitAt = op.splitTime ?? target.startTime + target.duration / 2;
        const parts = splitClipAtTime(target, splitAt, next.fps, `clip_ai_split_${Date.now().toString(36)}_${opIdx}`);
        if (parts) {
          next.clips = next.clips.flatMap((c) => (c.id === target.id ? parts : [c]));
        }
        break;
      }

      case 'remove_clip': {
        const target = findTargetClip(op);
        if (target) {
          next.clips = next.clips.filter((c) => c.id !== target.id);
        }
        break;
      }

      case 'move_clip': {
        const target = findTargetClip(op);
        if (target && op.startTime !== undefined) {
          target.startTime = snapToFrame(op.startTime, next.fps);
        }
        break;
      }

      case 'set_speed': {
        const targets = op.clipId || op.clipIndex !== undefined
          ? [findTargetClip(op)].filter((c): c is TimelineClip => Boolean(c))
          : next.clips.filter((c) => c.kind === 'video');
        const rate = Math.max(0.25, Math.min(4.0, op.speedRate ?? 1.25));
        for (const clip of targets) {
          const sourceSpan = Math.max(MIN_CLIP_DURATION, clip.sourceOut - clip.sourceIn);
          clip.speed.rate = rate;
          clip.duration = Math.max(MIN_CLIP_DURATION, snapToFrame(sourceSpan / rate, next.fps));
        }
        // Close gaps on video track sequentially so faster pacing feels tight
        const mainTrack = next.tracks.find((t) => t.type === 'video');
        if (mainTrack && !op.clipId && op.clipIndex === undefined) {
          let cursor = 0;
          const mainClips = next.clips
            .filter((c) => c.trackId === mainTrack.id)
            .sort((a, b) => a.startTime - b.startTime);
          for (const mc of mainClips) {
            mc.startTime = snapToFrame(cursor, next.fps);
            cursor += mc.duration;
          }
        }
        break;
      }

      case 'set_color_grade': {
        const preset = op.colorPreset
          ? COLOR_PRESETS.find((p) => p.id === op.colorPreset || p.name.toLowerCase().includes(op.colorPreset!.toLowerCase()))
          : undefined;
        const targets = op.clipId || op.clipIndex !== undefined
          ? [findTargetClip(op)].filter((c): c is TimelineClip => Boolean(c))
          : next.clips.filter((c) => c.kind === 'video' || c.kind === 'image');
        for (const clip of targets) {
          clip.color = {
            ...clip.color,
            ...(preset ? preset.grade : {}),
            ...(op.colorPatch ?? {}),
            presetId: preset?.id ?? clip.color.presetId,
          };
        }
        break;
      }

      case 'add_effect': {
        if (!op.effectType) break;
        const catalogItem = EFFECT_CATALOG.find((e) => e.type === op.effectType);
        const targets = op.clipId || op.clipIndex !== undefined
          ? [findTargetClip(op)].filter((c): c is TimelineClip => Boolean(c))
          : next.clips.filter((c) => c.kind === 'video' || c.kind === 'image');
        for (const clip of targets) {
          const existing = clip.effects.find((e) => e.type === op.effectType);
          if (existing) {
            existing.intensity = op.effectIntensity ?? existing.intensity;
            existing.enabled = true;
          } else {
            clip.effects.push({
              id: `fx_ai_${Date.now().toString(36)}_${opIdx}`,
              type: op.effectType,
              label: catalogItem?.label ?? op.effectType,
              intensity: op.effectIntensity ?? catalogItem?.defaultIntensity ?? 45,
              enabled: true,
            });
          }
        }
        break;
      }

      case 'add_transition': {
        if (!op.transitionType) break;
        const targets = op.clipId || op.clipIndex !== undefined
          ? [findTargetClip(op)].filter((c): c is TimelineClip => Boolean(c))
          : next.clips
              .filter((c) => c.kind === 'video' || c.kind === 'image')
              .sort((a, b) => a.startTime - b.startTime);
        const transition = {
          type: op.transitionType,
          duration: op.transitionDuration ?? 0.5,
          intensity: 80,
        };
        for (const clip of targets) {
          if (op.transitionPosition === 'out') {
            clip.transitionOut = { ...transition };
          } else {
            clip.transitionIn = { ...transition };
          }
        }
        break;
      }

      case 'remove_transition': {
        const clipsWithTransitions: Array<{ clip: TimelineClip; edge: 'in' | 'out' }> = [];
        const sortedClips = [...next.clips].sort((a, b) => a.startTime - b.startTime);
        for (const clip of sortedClips) {
          if (clip.transitionIn) clipsWithTransitions.push({ clip, edge: 'in' });
          if (clip.transitionOut) clipsWithTransitions.push({ clip, edge: 'out' });
        }
        if (typeof op.transitionIndex === 'number' && clipsWithTransitions[op.transitionIndex]) {
          const chosen = clipsWithTransitions[op.transitionIndex];
          if (chosen.edge === 'in') chosen.clip.transitionIn = null;
          else chosen.clip.transitionOut = null;
        } else {
          const target = findTargetClip(op);
          if (target) {
            if (op.transitionPosition === 'out') target.transitionOut = null;
            else target.transitionIn = null;
          }
        }
        break;
      }

      case 'add_text': {
        if (!textTrack) break;
        const textProps = createDefaultText(op.textContent || 'FRAMEFORGE');
        if (op.fontSize) textProps.fontSize = op.fontSize;
        if (op.textColor) textProps.color = op.textColor;
        if (op.textAnimation) textProps.animation = op.textAnimation;
        const newTextClip: TimelineClip = {
          id: `clip_ai_txt_${Date.now().toString(36)}_${opIdx}`,
          kind: 'text',
          name: (op.textContent || 'AI Title').slice(0, 26),
          trackId: textTrack.id,
          startTime: snapToFrame(op.startTime ?? 0, next.fps),
          duration: snapToFrame(op.duration ?? 3.5, next.fps),
          sourceIn: 0,
          sourceOut: op.duration ?? 3.5,
          transform: createDefaultTransform(),
          speed: createDefaultSpeed(),
          color: createDefaultColorGrade(),
          effects: [],
          transitionIn: { type: 'fade', duration: 0.35, intensity: 80 },
          transitionOut: { type: 'fade', duration: 0.35, intensity: 80 },
          keyframes: [],
          audio: createDefaultAudio(),
          text: textProps,
        };
        next.clips.push(newTextClip);
        break;
      }

      case 'update_text': {
        const textClips = next.clips.filter((c) => c.kind === 'text' && c.text);
        const targets = op.clipId
          ? textClips.filter((c) => c.id === op.clipId)
          : textClips;
        for (const clip of targets) {
          if (!clip.text) continue;
          if (op.textContent) {
            clip.text.content = op.textContent;
            clip.name = op.textContent.slice(0, 26);
          }
          if (op.fontSize) clip.text.fontSize = op.fontSize;
          if (op.textColor) clip.text.color = op.textColor;
          if (op.textAnimation) clip.text.animation = op.textAnimation;
        }
        break;
      }

      case 'add_keyframe': {
        const target = findTargetClip(op);
        if (!target || !op.keyframeProperty) break;
        const kfTime = Math.min(target.duration, Math.max(0, snapToFrame(op.keyframeTime ?? 0, next.fps)));
        target.keyframes = [
          ...target.keyframes.filter(
            (k) => !(k.property === op.keyframeProperty && Math.abs(k.time - kfTime) < 0.05)
          ),
          {
            id: `kf_ai_${Date.now().toString(36)}_${opIdx}`,
            time: kfTime,
            property: op.keyframeProperty,
            value: op.keyframeValue ?? 1,
            easing: op.keyframeEasing ?? 'easeInOut',
          },
        ];
        break;
      }

      case 'add_caption': {
        if (!op.captionText) break;
        const start = op.captionStart ?? 0;
        const end = op.captionEnd ?? start + 2.5;
        const words = op.captionText.split(/\s+/).filter(Boolean);
        const wDur = words.length > 0 ? (end - start) / words.length : 0;
        next.captions.push({
          id: `cap_ai_${Date.now().toString(36)}_${opIdx}`,
          startTime: start,
          endTime: end,
          text: op.captionText,
          words: words.map((word, idx) => ({
            word,
            start: Number((start + idx * wDur).toFixed(3)),
            end: Number((start + (idx + 1) * wDur).toFixed(3)),
          })),
        });
        break;
      }

      case 'update_caption_style': {
        if (op.captionFontSize) next.captionStyle.fontSize = op.captionFontSize;
        if (op.textColor) next.captionStyle.color = op.textColor;
        break;
      }

      case 'sync_to_beats': {
        const beats = [...next.beatMarkers].sort((a, b) => a - b);
        const videoTrack = next.tracks.find((t) => t.type === 'video');
        if (!videoTrack || beats.length < 2) break;
        const vClips = next.clips
          .filter((c) => c.trackId === videoTrack.id)
          .sort((a, b) => a.startTime - b.startTime);
        for (let i = 0; i < vClips.length && i < beats.length - 1; i++) {
          const clip = vClips[i];
          const beatStart = snapToFrame(beats[i], next.fps);
          const beatEnd = snapToFrame(beats[i + 1], next.fps);
          const beatDur = Math.max(MIN_CLIP_DURATION, beatEnd - beatStart);
          clip.startTime = beatStart;
          clip.duration = beatDur;
          clip.sourceOut = clip.sourceIn + beatDur * (clip.speed.rate || 1);
          clip.transitionIn = { type: 'flash', duration: 0.2, intensity: 75 };
        }
        break;
      }
    }
  }

  return next;
}
