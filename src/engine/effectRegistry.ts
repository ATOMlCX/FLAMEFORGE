import {
  createDefaultAudio,
  createDefaultColorGrade,
  createDefaultSpeed,
  createDefaultText,
  createDefaultTransform,
  createInitialProject,
  type AudioProps,
  type ColorGrade,
  type EffectType,
  type ProjectData,
  type StickerProps,
  type TextAnimationType,
  type TextProps,
  type TimelineClip,
  type TransitionType,
} from '../types/project';
import {
  COLOR_PRESETS,
  EFFECT_CATALOG,
  STICKER_PRESETS,
  TEXT_PRESETS,
  TRANSITION_CATALOG,
} from './presets';

export type EffectRegistryCategory =
  | 'video_effect'
  | 'transition'
  | 'color_filter'
  | 'color_adjustment'
  | 'text_effect'
  | 'overlay'
  | 'audio_effect';

export type EffectPlatformSupport = 'web' | 'pwa' | 'desktop' | 'android';

export interface EffectParameterOption {
  value: string;
  label: string;
}

export interface EffectParameterSchema {
  key: string;
  label: string;
  type: 'range' | 'select' | 'color' | 'boolean';
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: EffectParameterOption[];
  defaultValue: number | string | boolean;
}

export interface EffectCapabilityRequirements {
  canvas2d: boolean;
  cssFilter?: boolean;
  webAudio?: boolean;
}

export interface EffectLicenseInfo {
  name: string;
  source: string;
}

export type EffectParamValues = Record<string, number | string | boolean>;

export type EffectApplyAction =
  | { kind: 'add_effect'; effectType: EffectType; intensity: number }
  | { kind: 'set_transition'; transitionType: TransitionType; edge: 'in' | 'out'; duration: number; intensity: number }
  | { kind: 'apply_color_grade'; presetId?: string; patch: Partial<ColorGrade> }
  | { kind: 'add_text'; presetId?: string; textPatch: Partial<TextProps> }
  | { kind: 'add_sticker'; presetId: string; stickerPatch: Partial<StickerProps> }
  | { kind: 'update_audio'; audioPatch: Partial<AudioProps> };

export interface EffectPreviewSceneOptions {
  sceneMediaIdA: string;
  sceneMediaIdB: string;
  width: number;
  height: number;
  fps?: number;
  textSampleStyle?: 'editorial' | 'social' | 'lower_third' | 'documentary';
  textBackgroundColor?: string;
}

export type EffectFallbackBehavior =
  | 'ts-pro-canvas'
  | 'ts-pro-webaudio'
  | 'preserve-metadata-passthrough';

export interface EffectEngineCompatibility {
  version: number;
  /** True when Rust JSON schema recognizes the effect descriptor and preserves its parameters. */
  schemaRecognizedByRust: boolean;
  /** Engines with verified rendering/DSP execution for this effect (never includes metadata-only engines). */
  supportedEngines: Array<'ts-pro' | 'rust-native' | 'rust-wasm'>;
  previewSupport: {
    tsPro: boolean;
    rustLite: boolean;
  };
  exportSupport: {
    webCodecs: boolean;
    mediaRecorder: boolean;
    cloudFfmpeg: boolean;
    rustLite: boolean;
  };
  fallbackBehavior: EffectFallbackBehavior;
}

export interface EffectRegistryEntry {
  id: string;
  name: string;
  category: EffectRegistryCategory;
  subCategory: string;
  description: string;
  animated: boolean;
  parameters: EffectParameterSchema[];
  defaultSettings: EffectParamValues;
  supportedPlatforms: EffectPlatformSupport[];
  performanceTier: 'light' | 'medium' | 'heavy';
  capabilityRequirements: EffectCapabilityRequirements;
  license: EffectLicenseInfo;
  parityNote: string;
  compatibility?: EffectEngineCompatibility;
  buildPreviewProject: (params: EffectParamValues, opts: EffectPreviewSceneOptions) => ProjectData;
  buildApplyAction: (params: EffectParamValues) => EffectApplyAction;
}

const ALL_PLATFORMS: EffectPlatformSupport[] = ['web', 'pwa', 'desktop', 'android'];
const NATIVE_CANVAS_LICENSE: EffectLicenseInfo = {
  name: 'MIT (FrameForge Native)',
  source: 'Built-in Canvas 2D compositor (src/engine/compositor.ts)',
};
const NATIVE_AUDIO_LICENSE: EffectLicenseInfo = {
  name: 'MIT (FrameForge Native)',
  source: 'Built-in Web Audio API DSP graph',
};

const FONT_OPTIONS: EffectParameterOption[] = [
  { value: 'Plus Jakarta Sans', label: 'Plus Jakarta Sans' },
  { value: 'JetBrains Mono', label: 'JetBrains Mono' },
  { value: 'Georgia', label: 'Georgia Serif' },
  { value: 'Impact', label: 'Impact Display' },
];

const TEXT_ANIMATION_OPTIONS: EffectParameterOption[] = [
  { value: 'fade_up', label: 'Fade Up' },
  { value: 'kinetic_pop', label: 'Kinetic Pop' },
  { value: 'cinematic_reveal', label: 'Cinematic Reveal' },
  { value: 'typewriter', label: 'Typewriter' },
  { value: 'glitch_in', label: 'Glitch In' },
  { value: 'slide_left', label: 'Slide Left' },
  { value: 'zoom_punch', label: 'Zoom Punch' },
  { value: 'credits_crawl', label: 'Credits Crawl' },
  { value: 'none', label: 'Static (None)' },
];

function numParam(params: EffectParamValues, key: string, fallback: number): number {
  const v = params[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function strParam(params: EffectParamValues, key: string, fallback: string): string {
  const v = params[key];
  return typeof v === 'string' ? v : fallback;
}

function boolParam(params: EffectParamValues, key: string, fallback: boolean): boolean {
  const v = params[key];
  return typeof v === 'boolean' ? v : fallback;
}

function makeBasePreviewProject(opts: EffectPreviewSceneOptions): ProjectData {
  const proj = createInitialProject('Effect Preview Sandbox');
  proj.id = 'preview_sandbox_isolated';
  // Keep logical 1280x720 coordinate space so text sizes, stroke widths, and transition offsets
  // scale proportionally onto adaptive low-res preview canvases (512x288 desktop / 384x216 mobile).
  proj.width = 1280;
  proj.height = 720;
  proj.fps = opts.fps || 30;
  proj.backgroundColor = opts.textBackgroundColor || '#0B0D10';
  return proj;
}

function makeSampleVideoClip(
  id: string,
  mediaId: string,
  trackId: string,
  startTime: number,
  duration: number
): TimelineClip {
  return {
    id,
    mediaId,
    kind: 'video',
    name: 'Sample Scene',
    trackId,
    startTime,
    duration,
    sourceIn: 0,
    sourceOut: duration,
    transform: { ...createDefaultTransform(), fitMode: 'cover' },
    speed: createDefaultSpeed(),
    color: createDefaultColorGrade(),
    effects: [],
    transitionIn: null,
    transitionOut: null,
    keyframes: [],
    audio: createDefaultAudio(),
  };
}

function getTextSampleCopy(style: EffectPreviewSceneOptions['textSampleStyle']): {
  heading: string;
  subtitle: string;
  caption: string;
} {
  switch (style) {
    case 'social':
      return {
        heading: 'WAIT FOR THE DROP',
        subtitle: '9:16 Creator Reel · High Impact',
        caption: '60 FPS · FrameForge Motion',
      };
    case 'lower_third':
      return {
        heading: 'AARAV MEHTA',
        subtitle: 'Director of Photography · Mumbai',
        caption: 'Unit A — Rec.709 Master',
      };
    case 'documentary':
      return {
        heading: 'DAWN OVER MARINE DRIVE',
        subtitle: 'Chapter 01 · Monsoon Light',
        caption: '06:15 AM · 24 FPS Anamorphic',
      };
    case 'editorial':
    default:
      return {
        heading: 'THE NEXT CHAPTER',
        subtitle: 'Non-Destructive Real-Time Typography',
        caption: 'Heading · Subtitle · Caption Hierarchy',
      };
  }
}

const ANIMATED_VIDEO_EFFECTS = new Set<EffectType>([
  'film_grain',
  'camera_shake',
  'smooth_zoom',
  'glitch',
  'vhs',
  'retro',
  'flash',
  'exposure_pulse',
  'light_leaks',
  'light_rays',
]);

const HEAVY_VIDEO_EFFECTS = new Set<EffectType>([
  'lens_blur',
  'motion_blur',
  'zoom_blur',
  'directional_blur',
  'halftone',
]);

function buildVideoEffectEntries(): EffectRegistryEntry[] {
  return EFFECT_CATALOG.map((item) => ({
    id: `effect:${item.type}`,
    name: item.label,
    category: 'video_effect',
    subCategory: item.category,
    description: item.description,
    animated: ANIMATED_VIDEO_EFFECTS.has(item.type),
    parameters: [
      {
        key: 'intensity',
        label: 'Intensity',
        type: 'range',
        min: 0,
        max: 100,
        step: 1,
        unit: '%',
        defaultValue: item.defaultIntensity,
      },
    ],
    defaultSettings: { intensity: item.defaultIntensity },
    supportedPlatforms: ALL_PLATFORMS,
    performanceTier: HEAVY_VIDEO_EFFECTS.has(item.type) ? 'medium' : 'light',
    capabilityRequirements: {
      canvas2d: true,
      cssFilter: HEAVY_VIDEO_EFFECTS.has(item.type),
    },
    license: NATIVE_CANVAS_LICENSE,
    parityNote:
      'Rendered via shared renderFrameToCanvas() in both live preview and local WebCodecs/MediaRecorder export.',
    buildPreviewProject: (params, opts) => {
      const proj = makeBasePreviewProject(opts);
      const clip = makeSampleVideoClip('preview_clip_a', opts.sceneMediaIdA, 'trk_vid_1', 0, 4);
      clip.effects = [
        {
          id: 'preview_fx',
          type: item.type,
          label: item.label,
          intensity: numParam(params, 'intensity', item.defaultIntensity),
          enabled: true,
        },
      ];
      proj.clips = [clip];
      return proj;
    },
    buildApplyAction: (params) => ({
      kind: 'add_effect',
      effectType: item.type,
      intensity: numParam(params, 'intensity', item.defaultIntensity),
    }),
  }));
}

function buildTransitionEntries(): EffectRegistryEntry[] {
  return TRANSITION_CATALOG.map((tr) => ({
    id: `transition:${tr.type}`,
    name: tr.label,
    category: 'transition',
    subCategory: 'Clip Transition',
    description: tr.description,
    animated: true,
    parameters: [
      {
        key: 'duration',
        label: 'Duration',
        type: 'range',
        min: 0.2,
        max: 2.0,
        step: 0.05,
        unit: 's',
        defaultValue: tr.defaultDuration,
      },
      {
        key: 'intensity',
        label: 'Intensity',
        type: 'range',
        min: 10,
        max: 100,
        step: 5,
        unit: '%',
        defaultValue: 85,
      },
      {
        key: 'edge',
        label: 'Apply To Edge',
        type: 'select',
        options: [
          { value: 'in', label: 'Transition In' },
          { value: 'out', label: 'Transition Out' },
        ],
        defaultValue: 'in',
      },
    ],
    defaultSettings: {
      duration: tr.defaultDuration,
      intensity: 85,
      edge: 'in',
    },
    supportedPlatforms: ALL_PLATFORMS,
    performanceTier: tr.type === 'blur' ? 'medium' : 'light',
    capabilityRequirements: { canvas2d: true, cssFilter: tr.type === 'blur' },
    license: NATIVE_CANVAS_LICENSE,
    parityNote:
      'Transition curves use computeTransitionEnvelope() identically across Effect Preview, Viewport, and Export.',
    buildPreviewProject: (params, opts) => {
      const proj = makeBasePreviewProject(opts);
      const duration = numParam(params, 'duration', tr.defaultDuration);
      const intensity = numParam(params, 'intensity', 85);
      // Scene A sits on V1 (behind) while Scene B enters on V2 (overlay) at t = 0.6s with the exact transition
      const clipA = makeSampleVideoClip('preview_scene_a', opts.sceneMediaIdA, 'trk_vid_1', 0, 3.0);
      const clipB = makeSampleVideoClip('preview_scene_b', opts.sceneMediaIdB, 'trk_ovl_1', 0.6, 2.4);
      clipB.transitionIn = { type: tr.type, duration, intensity };
      proj.clips = [clipA, clipB];
      return proj;
    },
    buildApplyAction: (params) => ({
      kind: 'set_transition',
      transitionType: tr.type,
      edge: strParam(params, 'edge', 'in') === 'out' ? 'out' : 'in',
      duration: numParam(params, 'duration', tr.defaultDuration),
      intensity: numParam(params, 'intensity', 85),
    }),
  }));
}

function buildColorFilterEntries(): EffectRegistryEntry[] {
  const presets: EffectRegistryEntry[] = COLOR_PRESETS.map((preset) => {
    const base = { ...createDefaultColorGrade(), ...preset.grade, presetId: preset.id };
    return {
      id: `filter:${preset.id}`,
      name: preset.name,
      category: 'color_filter',
      subCategory: preset.category,
      description: `${preset.category} colour look preset with live exposure, contrast, saturation, and temperature fine-tuning.`,
      animated: false,
      parameters: [
        { key: 'exposure', label: 'Exposure', type: 'range', min: -100, max: 100, step: 1, defaultValue: base.exposure },
        { key: 'brightness', label: 'Brightness', type: 'range', min: -100, max: 100, step: 1, defaultValue: base.brightness },
        { key: 'contrast', label: 'Contrast', type: 'range', min: -100, max: 100, step: 1, defaultValue: base.contrast },
        { key: 'saturation', label: 'Saturation', type: 'range', min: -100, max: 100, step: 1, defaultValue: base.saturation },
        { key: 'temperature', label: 'Temperature', type: 'range', min: -100, max: 100, step: 1, defaultValue: base.temperature },
        { key: 'sharpness', label: 'Sharpen', type: 'range', min: 0, max: 100, step: 1, defaultValue: base.sharpness },
        { key: 'vignette', label: 'Vignette', type: 'range', min: 0, max: 100, step: 1, defaultValue: base.vignette },
      ],
      defaultSettings: {
        exposure: base.exposure,
        brightness: base.brightness,
        contrast: base.contrast,
        saturation: base.saturation,
        temperature: base.temperature,
        sharpness: base.sharpness,
        vignette: base.vignette,
      },
      supportedPlatforms: ALL_PLATFORMS,
      performanceTier: 'light',
      capabilityRequirements: { canvas2d: true, cssFilter: true },
      license: NATIVE_CANVAS_LICENSE,
      parityNote:
        'Uses identical buildCssFilterFromColor() and RGB/vignette passes in preview, scopes, and local export.',
      buildPreviewProject: (params, opts) => {
        const proj = makeBasePreviewProject(opts);
        const clip = makeSampleVideoClip('preview_color_clip', opts.sceneMediaIdA, 'trk_vid_1', 0, 3);
        clip.color = {
          ...base,
          exposure: numParam(params, 'exposure', base.exposure),
          brightness: numParam(params, 'brightness', base.brightness),
          contrast: numParam(params, 'contrast', base.contrast),
          saturation: numParam(params, 'saturation', base.saturation),
          temperature: numParam(params, 'temperature', base.temperature),
          sharpness: numParam(params, 'sharpness', base.sharpness),
          vignette: numParam(params, 'vignette', base.vignette),
        };
        proj.clips = [clip];
        return proj;
      },
      buildApplyAction: (params) => ({
        kind: 'apply_color_grade',
        presetId: preset.id,
        patch: {
          ...preset.grade,
          presetId: preset.id,
          exposure: numParam(params, 'exposure', base.exposure),
          brightness: numParam(params, 'brightness', base.brightness),
          contrast: numParam(params, 'contrast', base.contrast),
          saturation: numParam(params, 'saturation', base.saturation),
          temperature: numParam(params, 'temperature', base.temperature),
          sharpness: numParam(params, 'sharpness', base.sharpness),
          vignette: numParam(params, 'vignette', base.vignette),
        },
      }),
    };
  });

  // Dedicated interactive Color Adjustment Lab tool (exposure, brightness, contrast, saturation, RGB, sharpen)
  const adjustmentTool: EffectRegistryEntry = {
    id: 'color_adjust:manual_grade',
    name: 'Colour Grading Lab',
    category: 'color_adjustment',
    subCategory: 'Manual Grade',
    description:
      'Interactive exposure, brightness, contrast, saturation, temperature, sharpening, and RGB channel balance preview.',
    animated: false,
    parameters: [
      { key: 'exposure', label: 'Exposure', type: 'range', min: -100, max: 100, step: 1, defaultValue: 0 },
      { key: 'brightness', label: 'Brightness', type: 'range', min: -100, max: 100, step: 1, defaultValue: 0 },
      { key: 'contrast', label: 'Contrast', type: 'range', min: -100, max: 100, step: 1, defaultValue: 0 },
      { key: 'saturation', label: 'Saturation', type: 'range', min: -100, max: 100, step: 1, defaultValue: 0 },
      { key: 'temperature', label: 'Temperature', type: 'range', min: -100, max: 100, step: 1, defaultValue: 0 },
      { key: 'sharpness', label: 'Sharpen', type: 'range', min: 0, max: 100, step: 1, defaultValue: 0 },
      { key: 'rgbR', label: 'Red Balance', type: 'range', min: -50, max: 50, step: 1, defaultValue: 0 },
      { key: 'rgbG', label: 'Green Balance', type: 'range', min: -50, max: 50, step: 1, defaultValue: 0 },
      { key: 'rgbB', label: 'Blue Balance', type: 'range', min: -50, max: 50, step: 1, defaultValue: 0 },
    ],
    defaultSettings: {
      exposure: 0,
      brightness: 0,
      contrast: 0,
      saturation: 0,
      temperature: 0,
      sharpness: 0,
      rgbR: 0,
      rgbG: 0,
      rgbB: 0,
    },
    supportedPlatforms: ALL_PLATFORMS,
    performanceTier: 'light',
    capabilityRequirements: { canvas2d: true, cssFilter: true },
    license: NATIVE_CANVAS_LICENSE,
    parityNote: 'Direct 1:1 parity with Clip Colour Grade in Viewport, Video Scopes, and Local Export.',
    buildPreviewProject: (params, opts) => {
      const proj = makeBasePreviewProject(opts);
      const clip = makeSampleVideoClip('preview_color_lab', opts.sceneMediaIdA, 'trk_vid_1', 0, 3);
      clip.color = {
        ...createDefaultColorGrade(),
        exposure: numParam(params, 'exposure', 0),
        brightness: numParam(params, 'brightness', 0),
        contrast: numParam(params, 'contrast', 0),
        saturation: numParam(params, 'saturation', 0),
        temperature: numParam(params, 'temperature', 0),
        sharpness: numParam(params, 'sharpness', 0),
        rgbR: numParam(params, 'rgbR', 0),
        rgbG: numParam(params, 'rgbG', 0),
        rgbB: numParam(params, 'rgbB', 0),
      };
      proj.clips = [clip];
      return proj;
    },
    buildApplyAction: (params) => ({
      kind: 'apply_color_grade',
      patch: {
        exposure: numParam(params, 'exposure', 0),
        brightness: numParam(params, 'brightness', 0),
        contrast: numParam(params, 'contrast', 0),
        saturation: numParam(params, 'saturation', 0),
        temperature: numParam(params, 'temperature', 0),
        sharpness: numParam(params, 'sharpness', 0),
        rgbR: numParam(params, 'rgbR', 0),
        rgbG: numParam(params, 'rgbG', 0),
        rgbB: numParam(params, 'rgbB', 0),
      },
    }),
  };

  return [adjustmentTool, ...presets];
}

function buildTextEntries(): EffectRegistryEntry[] {
  return TEXT_PRESETS.map((preset) => ({
    id: `text:${preset.id}`,
    name: preset.name,
    category: 'text_effect',
    subCategory: preset.category,
    description: `${preset.category} animated typography with real font, outline, shadow/glow, and motion preview.`,
    animated: preset.animation !== 'none',
    parameters: [
      { key: 'fontFamily', label: 'Font Family', type: 'select', options: FONT_OPTIONS, defaultValue: preset.fontFamily },
      { key: 'animation', label: 'Text Animation', type: 'select', options: TEXT_ANIMATION_OPTIONS, defaultValue: preset.animation },
      { key: 'fontSize', label: 'Heading Size', type: 'range', min: 24, max: 110, step: 2, unit: 'px', defaultValue: preset.fontSize },
      { key: 'strokeWidth', label: 'Outline Width', type: 'range', min: 0, max: 12, step: 1, unit: 'px', defaultValue: preset.strokeWidth },
      { key: 'shadowBlur', label: 'Shadow / Glow Blur', type: 'range', min: 0, max: 40, step: 1, unit: 'px', defaultValue: 14 },
      { key: 'letterSpacing', label: 'Letter Spacing', type: 'range', min: -2, max: 20, step: 1, unit: 'px', defaultValue: preset.letterSpacing },
      { key: 'color', label: 'Text Colour', type: 'color', defaultValue: preset.color },
      { key: 'shadowColor', label: 'Shadow / Glow Colour', type: 'color', defaultValue: '#000000' },
      { key: 'backgroundOpacity', label: 'Box Opacity', type: 'range', min: 0, max: 100, step: 5, unit: '%', defaultValue: Math.round(preset.backgroundOpacity * 100) },
    ],
    defaultSettings: {
      fontFamily: preset.fontFamily,
      animation: preset.animation,
      fontSize: preset.fontSize,
      strokeWidth: preset.strokeWidth,
      shadowBlur: 14,
      letterSpacing: preset.letterSpacing,
      color: preset.color,
      shadowColor: '#000000',
      backgroundOpacity: Math.round(preset.backgroundOpacity * 100),
    },
    supportedPlatforms: ALL_PLATFORMS,
    performanceTier: 'light',
    capabilityRequirements: { canvas2d: true },
    license: NATIVE_CANVAS_LICENSE,
    parityNote:
      'Rendered with the exact Canvas 2D drawTextLayer() used during viewport playback and MP4 export.',
    buildPreviewProject: (params, opts) => {
      const proj = makeBasePreviewProject(opts);
      const copy = getTextSampleCopy(opts.textSampleStyle);
      const fontFamily = strParam(params, 'fontFamily', preset.fontFamily);
      const animation = strParam(params, 'animation', preset.animation) as TextAnimationType;
      const fontSize = numParam(params, 'fontSize', preset.fontSize);
      const strokeWidth = numParam(params, 'strokeWidth', preset.strokeWidth);
      const shadowBlur = numParam(params, 'shadowBlur', 14);
      const letterSpacing = numParam(params, 'letterSpacing', preset.letterSpacing);
      const color = strParam(params, 'color', preset.color);
      const shadowColor = strParam(params, 'shadowColor', '#000000');
      const backgroundOpacity = numParam(params, 'backgroundOpacity', Math.round(preset.backgroundOpacity * 100)) / 100;

      const bgClip = opts.textBackgroundColor
        ? null
        : makeSampleVideoClip('preview_text_bg', opts.sceneMediaIdA, 'trk_vid_1', 0, 3.5);

      const makeTextClip = (id: string, content: string, size: number, y: number, weight: number, opacity = 1): TimelineClip => ({
        id,
        kind: 'text',
        name: id,
        trackId: 'trk_txt_1',
        startTime: 0,
        duration: 3.5,
        sourceIn: 0,
        sourceOut: 3.5,
        transform: { ...createDefaultTransform(), y, opacity },
        speed: createDefaultSpeed(),
        color: createDefaultColorGrade(),
        effects: [],
        transitionIn: null,
        transitionOut: null,
        keyframes: [],
        audio: createDefaultAudio(),
        text: {
          ...createDefaultText(content),
          fontFamily,
          fontSize: size,
          fontWeight: weight,
          color,
          strokeColor: preset.strokeColor,
          strokeWidth,
          shadowColor,
          shadowBlur,
          backgroundColor: preset.backgroundColor,
          backgroundOpacity,
          letterSpacing,
          animation,
          presetId: preset.id,
        },
      });

      // Multi-hierarchy typography preview: Heading + Subtitle + Small Caption
      const headingClip = makeTextClip('preview_txt_heading', copy.heading, fontSize, -86, preset.fontWeight);
      const subtitleClip = makeTextClip(
        'preview_txt_subtitle',
        copy.subtitle,
        Math.max(26, Math.round(fontSize * 0.52)),
        24,
        600,
        0.92
      );
      const captionClip = makeTextClip(
        'preview_txt_caption',
        copy.caption,
        Math.max(20, Math.round(fontSize * 0.36)),
        112,
        500,
        0.8
      );

      proj.clips = bgClip
        ? [bgClip, headingClip, subtitleClip, captionClip]
        : [headingClip, subtitleClip, captionClip];
      return proj;
    },
    buildApplyAction: (params) => ({
      kind: 'add_text',
      presetId: preset.id,
      textPatch: {
        fontFamily: strParam(params, 'fontFamily', preset.fontFamily),
        animation: strParam(params, 'animation', preset.animation) as TextAnimationType,
        fontSize: numParam(params, 'fontSize', preset.fontSize),
        strokeWidth: numParam(params, 'strokeWidth', preset.strokeWidth),
        shadowBlur: numParam(params, 'shadowBlur', 14),
        letterSpacing: numParam(params, 'letterSpacing', preset.letterSpacing),
        color: strParam(params, 'color', preset.color),
        shadowColor: strParam(params, 'shadowColor', '#000000'),
        backgroundOpacity: numParam(params, 'backgroundOpacity', Math.round(preset.backgroundOpacity * 100)) / 100,
      },
    }),
  }));
}

function buildOverlayEntries(): EffectRegistryEntry[] {
  return STICKER_PRESETS.map((st) => ({
    id: `overlay:${st.id}`,
    name: st.name,
    category: 'overlay',
    subCategory: 'Motion Graphic',
    description: `Vector ${st.shape.replace('_', ' ')} compositing overlay with live animated preview.`,
    animated: true,
    parameters: [
      { key: 'primaryColor', label: 'Primary Colour', type: 'color', defaultValue: st.primaryColor },
      { key: 'secondaryColor', label: 'Secondary Colour', type: 'color', defaultValue: st.secondaryColor },
      { key: 'animated', label: 'Motion Pulse', type: 'boolean', defaultValue: true },
    ],
    defaultSettings: {
      primaryColor: st.primaryColor,
      secondaryColor: st.secondaryColor,
      animated: true,
    },
    supportedPlatforms: ALL_PLATFORMS,
    performanceTier: 'light',
    capabilityRequirements: { canvas2d: true },
    license: NATIVE_CANVAS_LICENSE,
    parityNote: 'Rendered via shared drawStickerLayer() across preview and export.',
    buildPreviewProject: (params, opts) => {
      const proj = makeBasePreviewProject(opts);
      const bg = makeSampleVideoClip('preview_ovl_bg', opts.sceneMediaIdA, 'trk_vid_1', 0, 3.5);
      const stickerClip: TimelineClip = {
        id: 'preview_ovl_sticker',
        kind: 'sticker',
        name: st.name,
        trackId: 'trk_ovl_1',
        startTime: 0,
        duration: 3.5,
        sourceIn: 0,
        sourceOut: 3.5,
        transform: createDefaultTransform(),
        speed: createDefaultSpeed(),
        color: createDefaultColorGrade(),
        effects: [],
        transitionIn: null,
        transitionOut: null,
        keyframes: [],
        audio: createDefaultAudio(),
        sticker: {
          shape: st.shape,
          primaryColor: strParam(params, 'primaryColor', st.primaryColor),
          secondaryColor: strParam(params, 'secondaryColor', st.secondaryColor),
          label: st.label,
          animated: boolParam(params, 'animated', true),
        },
      };
      proj.clips = [bg, stickerClip];
      return proj;
    },
    buildApplyAction: (params) => ({
      kind: 'add_sticker',
      presetId: st.id,
      stickerPatch: {
        primaryColor: strParam(params, 'primaryColor', st.primaryColor),
        secondaryColor: strParam(params, 'secondaryColor', st.secondaryColor),
        animated: boolParam(params, 'animated', true),
      },
    }),
  }));
}

const AUDIO_EFFECT_PRESETS: Array<{
  id: AudioProps['audioEffect'];
  name: string;
  description: string;
  defaults: { volume: number; eqLow: number; eqMid: number; eqHigh: number };
}> = [
  {
    id: 'studio_voice',
    name: 'Studio Voice Clarity',
    description: 'High-pass rumble cut, vocal presence boost, and gentle dynamic compression.',
    defaults: { volume: 105, eqLow: -3, eqMid: 5, eqHigh: 3 },
  },
  {
    id: 'cinema_reverb',
    name: 'Cinema Hall Reverb',
    description: 'Warm spatial stereo tail with smooth high-frequency rolloff.',
    defaults: { volume: 100, eqLow: 2, eqMid: 0, eqHigh: -2 },
  },
  {
    id: 'radio',
    name: 'Broadcast Radio',
    description: 'Band-limited midrange focus for vintage radio and walkie-talkie voice effects.',
    defaults: { volume: 105, eqLow: -10, eqMid: 6, eqHigh: -8 },
  },
  {
    id: 'bass_boost',
    name: 'Sub Bass Boost',
    description: 'Punchy low-shelf enhancement for music drops and action trailers.',
    defaults: { volume: 100, eqLow: 9, eqMid: -1, eqHigh: 2 },
  },
];

function buildAudioEffectEntries(): EffectRegistryEntry[] {
  return AUDIO_EFFECT_PRESETS.map((preset) => ({
    id: `audio:${preset.id}`,
    name: preset.name,
    category: 'audio_effect',
    subCategory: 'Web Audio DSP',
    description: preset.description,
    animated: true,
    parameters: [
      { key: 'volume', label: 'Output Gain', type: 'range', min: 0, max: 160, step: 5, unit: '%', defaultValue: preset.defaults.volume },
      { key: 'eqLow', label: 'Low (Bass)', type: 'range', min: -12, max: 12, step: 1, unit: ' dB', defaultValue: preset.defaults.eqLow },
      { key: 'eqMid', label: 'Mid (Voice)', type: 'range', min: -12, max: 12, step: 1, unit: ' dB', defaultValue: preset.defaults.eqMid },
      { key: 'eqHigh', label: 'High (Treble)', type: 'range', min: -12, max: 12, step: 1, unit: ' dB', defaultValue: preset.defaults.eqHigh },
    ],
    defaultSettings: { ...preset.defaults },
    supportedPlatforms: ALL_PLATFORMS,
    performanceTier: 'light',
    capabilityRequirements: { canvas2d: true, webAudio: true },
    license: NATIVE_AUDIO_LICENSE,
    parityNote:
      'Audio preview uses the same Web Audio BiquadFilter / Gain DSP chain used by OfflineAudioContext during MP4 export.',
    buildPreviewProject: (_params, opts) => makeBasePreviewProject(opts),
    buildApplyAction: (params) => ({
      kind: 'update_audio',
      audioPatch: {
        audioEffect: preset.id,
        volume: numParam(params, 'volume', preset.defaults.volume) / 100,
        eqLow: numParam(params, 'eqLow', preset.defaults.eqLow),
        eqMid: numParam(params, 'eqMid', preset.defaults.eqMid),
        eqHigh: numParam(params, 'eqHigh', preset.defaults.eqHigh),
      },
    }),
  }));
}

const RUST_DESCRIPTOR_READY_IDS = new Set<string>([
  'color_adjust:manual_grade',
  'effect:vignette',
  'effect:film_grain',
  'effect:cinematic_grade',
  'transition:fade',
  'transition:dissolve',
  'transition:slide',
  'transition:wipe',
]);

function attachEngineCompatibility(entry: EffectRegistryEntry): EffectRegistryEntry {
  const isAudio = entry.category === 'audio_effect';
  const rustSchemaRecognized = RUST_DESCRIPTOR_READY_IDS.has(entry.id);
  const compatibility: EffectEngineCompatibility = {
    version: 1,
    schemaRecognizedByRust: rustSchemaRecognized,
    // Pixel rendering & Web Audio DSP currently execute strictly in FrameForge Pro (ts-pro).
    // Rust Lite recognizes & preserves schema metadata but does not render effect pixels yet.
    supportedEngines: ['ts-pro'],
    previewSupport: {
      tsPro: true,
      rustLite: false,
    },
    exportSupport: {
      webCodecs: true,
      mediaRecorder: true,
      cloudFfmpeg: !isAudio,
      rustLite: false,
    },
    fallbackBehavior: isAudio ? 'ts-pro-webaudio' : 'ts-pro-canvas',
  };
  return { ...entry, compatibility };
}

export const EFFECT_REGISTRY: EffectRegistryEntry[] = [
  ...buildVideoEffectEntries(),
  ...buildTransitionEntries(),
  ...buildColorFilterEntries(),
  ...buildTextEntries(),
  ...buildOverlayEntries(),
  ...buildAudioEffectEntries(),
].map(attachEngineCompatibility);

const REGISTRY_BY_ID = new Map<string, EffectRegistryEntry>(
  EFFECT_REGISTRY.map((entry) => [entry.id, entry])
);

export function getEffectRegistryEntry(id: string): EffectRegistryEntry | undefined {
  return REGISTRY_BY_ID.get(id);
}

export function listEffectsByCategory(category: EffectRegistryCategory): EffectRegistryEntry[] {
  return EFFECT_REGISTRY.filter((e) => e.category === category);
}

export interface ProjectEffectCompatibilityReport {
  targetEngine: 'ts-pro' | 'rust-native' | 'rust-wasm';
  totalEffects: number;
  /** Effects whose descriptor schema is recognized & preserved by targetEngine. */
  schemaRecognizedCount: number;
  /** Effects that actually render/execute natively in targetEngine (0 for Rust until pixel renderer exists). */
  nativelySupportedCount: number;
  fallbackToTsProCount: number;
  unknownEffectIds: string[];
  preservedWithoutModification: true;
}

/**
 * Audits all effects & transitions in a project for cross-engine compatibility.
 * Strictly separates schema recognition from actual rendering support, and guarantees
 * that engine switching never removes or alters unsupported effects.
 */
export function checkProjectEffectCompatibility(
  project: ProjectData,
  targetEngine: 'ts-pro' | 'rust-native' | 'rust-wasm'
): ProjectEffectCompatibilityReport {
  let totalEffects = 0;
  let schemaRecognizedCount = 0;
  let nativelySupportedCount = 0;
  let fallbackToTsProCount = 0;
  const unknownEffectIds: string[] = [];

  const inspectId = (registryId: string) => {
    totalEffects += 1;
    const entry = REGISTRY_BY_ID.get(registryId);
    if (!entry) {
      unknownEffectIds.push(registryId);
      fallbackToTsProCount += 1;
      return;
    }
    const isRustTarget = targetEngine === 'rust-native' || targetEngine === 'rust-wasm';
    if (!isRustTarget || entry.compatibility?.schemaRecognizedByRust) {
      schemaRecognizedCount += 1;
    }
    const renderSupported =
      entry.compatibility?.supportedEngines.includes(targetEngine) ?? targetEngine === 'ts-pro';
    if (renderSupported) {
      nativelySupportedCount += 1;
    } else {
      fallbackToTsProCount += 1;
    }
  };

  for (const clip of project.clips) {
    for (const fx of clip.effects) {
      inspectId(`effect:${fx.type}`);
    }
    if (clip.transitionIn) {
      inspectId(`transition:${clip.transitionIn.type}`);
    }
    if (clip.transitionOut) {
      inspectId(`transition:${clip.transitionOut.type}`);
    }
    if (clip.audio.audioEffect && clip.audio.audioEffect !== 'none') {
      inspectId(`audio:${clip.audio.audioEffect}`);
    }
  }

  return {
    targetEngine,
    totalEffects,
    schemaRecognizedCount,
    nativelySupportedCount,
    fallbackToTsProCount,
    unknownEffectIds,
    preservedWithoutModification: true,
  };
}
