export type AspectRatioKey = '16:9' | '9:16' | '1:1' | '4:5' | 'custom';
export type PreviewQuality = 'adaptive' | '360p' | '480p' | '540p' | '720p' | 'quarter' | 'half' | 'full';
export type TrackType = 'video' | 'audio' | 'text' | 'overlay' | 'effect';
export type ClipKind = 'video' | 'audio' | 'image' | 'text' | 'caption' | 'sticker' | 'effect';
export type BlendMode = 'normal' | 'screen' | 'multiply' | 'overlay' | 'lighten' | 'darken';
export type MaskShape = 'none' | 'circle' | 'rounded' | 'cinema235' | 'split';
export type EasingType = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'bezier';

export type KeyframeProperty =
  | 'x'
  | 'y'
  | 'scaleX'
  | 'scaleY'
  | 'rotation'
  | 'opacity'
  | 'volume'
  | 'exposure'
  | 'saturation';

export type EffectType =
  | 'film_grain'
  | 'vignette'
  | 'lens_blur'
  | 'chromatic_aberration'
  | 'light_leaks'
  | 'cinematic_grade'
  | 'camera_shake'
  | 'motion_blur'
  | 'zoom_blur'
  | 'directional_blur'
  | 'smooth_zoom'
  | 'glitch'
  | 'rgb_split'
  | 'vhs'
  | 'retro'
  | 'pixelation'
  | 'halftone'
  | 'glow'
  | 'bloom'
  | 'flash'
  | 'light_rays'
  | 'exposure_pulse';

export type TransitionType =
  | 'fade'
  | 'dissolve'
  | 'crossfade'
  | 'zoom'
  | 'slide'
  | 'wipe'
  | 'spin'
  | 'push'
  | 'glitch'
  | 'flash'
  | 'blur';

export type TextAnimationType =
  | 'none'
  | 'fade_up'
  | 'kinetic_pop'
  | 'typewriter'
  | 'glitch_in'
  | 'cinematic_reveal'
  | 'credits_crawl'
  | 'slide_left'
  | 'zoom_punch';

export interface MediaAsset {
  id: string;
  name: string;
  type: 'video' | 'audio' | 'image';
  mimeType: string;
  size: number;
  duration: number;
  width: number;
  height: number;
  fps: number;
  serverMediaId?: string;
  serverUrl?: string;
  proxyUrl?: string;
  proxyObjectUrl?: string;
  proxyResolution?: '360p' | '480p' | '540p' | '720p';
  sourceFingerprint?: string;
  objectUrl?: string;
  thumbnailUrl?: string;
  waveform?: number[];
  beatMarkers?: number[];
  createdAt: number;
}

export interface TransformProps {
  x: number; // px offset from center
  y: number; // px offset from center
  scaleX: number; // 1 = 100%
  scaleY: number; // 1 = 100%
  rotation: number; // degrees
  opacity: number; // 0..1
  cropTop: number; // 0..0.45
  cropRight: number;
  cropBottom: number;
  cropLeft: number;
  fitMode: 'contain' | 'cover' | 'fill';
  flipH: boolean;
  flipV: boolean;
  blendMode: BlendMode;
  mask: MaskShape;
}

export interface ColorGrade {
  exposure: number; // -100..100
  brightness: number; // -100..100
  contrast: number; // -100..100
  saturation: number; // -100..100
  temperature: number; // -100..100
  tint: number; // -100..100
  highlights: number; // -100..100
  shadows: number; // -100..100
  whites: number; // -100..100
  blacks: number; // -100..100
  sharpness: number; // 0..100
  fade: number; // 0..100
  vignette: number; // 0..100
  hueShift: number; // -180..180
  rgbR: number; // -50..50
  rgbG: number; // -50..50
  rgbB: number; // -50..50
  presetId?: string;
}

export interface SpeedProps {
  rate: number; // 0.25..4.0
  reverse: boolean;
  freezeFrameAt: number | null; // relative seconds or null
  rampPreset: 'none' | 'hero_slow' | 'ramp_in' | 'ramp_out' | 'pulse';
}

export interface ClipEffect {
  id: string;
  type: EffectType;
  label: string;
  intensity: number; // 0..100
  enabled: boolean;
}

export interface ClipTransition {
  type: TransitionType;
  duration: number; // seconds, 0.1..3.0
  intensity: number; // 0..100
}

export interface Keyframe {
  id: string;
  time: number; // seconds relative to clip start
  property: KeyframeProperty;
  value: number;
  easing: EasingType;
  bezier?: [number, number, number, number];
}

export interface TextProps {
  content: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  color: string;
  strokeColor: string;
  strokeWidth: number;
  shadowColor: string;
  shadowBlur: number;
  backgroundColor: string;
  backgroundOpacity: number;
  align: 'left' | 'center' | 'right';
  letterSpacing: number;
  lineHeight: number;
  animation: TextAnimationType;
  presetId?: string;
}

export interface AudioProps {
  volume: number; // 0..2
  pan: number; // -1..1
  fadeIn: number; // seconds
  fadeOut: number; // seconds
  muted: boolean;
  eqLow: number; // -12..12 dB
  eqMid: number; // -12..12 dB
  eqHigh: number; // -12..12 dB
  noiseReduction: number; // 0..100
  audioEffect: 'none' | 'studio_voice' | 'cinema_reverb' | 'radio' | 'bass_boost';
}

export interface StickerProps {
  shape: 'badge' | 'arrow' | 'frame' | 'burst' | 'rec_indicator' | 'lower_third_bar' | 'progress_bar' | 'particles';
  primaryColor: string;
  secondaryColor: string;
  label: string;
  animated: boolean;
}

export interface TimelineClip {
  id: string;
  mediaId?: string;
  kind: ClipKind;
  name: string;
  trackId: string;
  startTime: number;
  duration: number;
  sourceIn: number;
  sourceOut: number;
  groupId?: string;
  transform: TransformProps;
  speed: SpeedProps;
  color: ColorGrade;
  effects: ClipEffect[];
  transitionIn?: ClipTransition | null;
  transitionOut?: ClipTransition | null;
  keyframes: Keyframe[];
  audio: AudioProps;
  text?: TextProps;
  sticker?: StickerProps;
}

export interface TimelineTrack {
  id: string;
  name: string;
  type: TrackType;
  locked: boolean;
  visible: boolean;
  muted: boolean;
  solo: boolean;
  height: number;
  order: number;
}

export interface CaptionWord {
  word: string;
  start: number;
  end: number;
}

export interface CaptionSegment {
  id: string;
  startTime: number;
  endTime: number;
  text: string;
  words?: CaptionWord[];
}

export interface CaptionStyle {
  fontFamily: string;
  fontSize: number;
  color: string;
  highlightColor: string;
  backgroundColor: string;
  backgroundOpacity: number;
  positionY: number; // 0..1 from top
  animation: 'none' | 'pop' | 'karaoke' | 'fade';
}

export interface ProjectData {
  id: string;
  name: string;
  fps: number;
  width: number;
  height: number;
  aspectRatio: AspectRatioKey;
  previewQuality: PreviewQuality;
  backgroundColor: string;
  tracks: TimelineTrack[];
  clips: TimelineClip[];
  beatMarkers: number[];
  captions: CaptionSegment[];
  captionStyle: CaptionStyle;
  createdAt: number;
  updatedAt: number;
  cloudSyncedAt?: number;
}

export interface ExportSettings {
  resolution: '480p' | '720p' | '1080p' | '1440p' | '4K';
  fps: 24 | 25 | 30 | 50 | 60;
  aspectRatio: AspectRatioKey;
  customWidth?: number;
  customHeight?: number;
  bitrateMbps: number;
  videoCodec: 'h264' | 'h265' | 'vp9';
  audioCodec: 'aac' | 'opus' | 'mp3';
  audioBitrateKbps: 128 | 192 | 256 | 320;
  format: 'mp4' | 'webm' | 'mov';
  quality: 'draft' | 'standard' | 'high' | 'master';
}

export interface RenderJobStatus {
  jobId: string;
  status: 'queued' | 'rendering' | 'verifying' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  stage: string;
  error?: string;
  downloadUrl?: string;
  fileName?: string;
  fileSizeBytes?: number;
  verifiedMeta?: {
    duration: number;
    width: number;
    height: number;
    videoCodec: string;
    audioCodec?: string;
    fps: number;
  };
}

export type AIAutomationMode =
  | 'custom'
  | 'auto_reels'
  | 'gaming_montage'
  | 'cinematic'
  | 'storytime'
  | 'beat_sync'
  | 'smart_cleanup';

export interface AIEditOperation {
  op:
    | 'set_aspect_ratio'
    | 'trim_clip'
    | 'split_clip'
    | 'remove_clip'
    | 'move_clip'
    | 'set_speed'
    | 'set_color_grade'
    | 'add_effect'
    | 'add_transition'
    | 'remove_transition'
    | 'add_text'
    | 'update_text'
    | 'add_keyframe'
    | 'add_caption'
    | 'update_caption_style'
    | 'sync_to_beats';
  clipId?: string;
  clipIndex?: number;
  transitionIndex?: number;
  trackId?: string;
  startTime?: number;
  duration?: number;
  sourceIn?: number;
  sourceOut?: number;
  splitTime?: number;
  speedRate?: number;
  aspectRatio?: AspectRatioKey;
  colorPreset?: string;
  colorPatch?: Partial<ColorGrade>;
  effectType?: EffectType;
  effectIntensity?: number;
  transitionType?: TransitionType;
  transitionDuration?: number;
  transitionPosition?: 'in' | 'out';
  textContent?: string;
  fontSize?: number;
  textColor?: string;
  textAnimation?: TextAnimationType;
  keyframeProperty?: KeyframeProperty;
  keyframeTime?: number;
  keyframeValue?: number;
  keyframeEasing?: EasingType;
  captionText?: string;
  captionStart?: number;
  captionEnd?: number;
  captionFontSize?: number;
  description: string;
}

export interface AIEditPlan {
  id: string;
  summary: string;
  reasoning: string;
  mode: AIAutomationMode;
  operations: AIEditOperation[];
  warnings?: string[];
  applied?: boolean;
}

export interface AIMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  plan?: AIEditPlan;
  error?: string;
}

export function createDefaultTransform(): TransformProps {
  return {
    x: 0,
    y: 0,
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    opacity: 1,
    cropTop: 0,
    cropRight: 0,
    cropBottom: 0,
    cropLeft: 0,
    fitMode: 'contain',
    flipH: false,
    flipV: false,
    blendMode: 'normal',
    mask: 'none',
  };
}

export function createDefaultColorGrade(): ColorGrade {
  return {
    exposure: 0,
    brightness: 0,
    contrast: 0,
    saturation: 0,
    temperature: 0,
    tint: 0,
    highlights: 0,
    shadows: 0,
    whites: 0,
    blacks: 0,
    sharpness: 0,
    fade: 0,
    vignette: 0,
    hueShift: 0,
    rgbR: 0,
    rgbG: 0,
    rgbB: 0,
    presetId: 'neutral',
  };
}

export function createDefaultSpeed(): SpeedProps {
  return {
    rate: 1,
    reverse: false,
    freezeFrameAt: null,
    rampPreset: 'none',
  };
}

export function createDefaultAudio(): AudioProps {
  return {
    volume: 1,
    pan: 0,
    fadeIn: 0,
    fadeOut: 0,
    muted: false,
    eqLow: 0,
    eqMid: 0,
    eqHigh: 0,
    noiseReduction: 0,
    audioEffect: 'none',
  };
}

export function createDefaultText(content = 'FRAMEFORGE TITLE'): TextProps {
  return {
    content,
    fontFamily: 'Plus Jakarta Sans',
    fontSize: 56,
    fontWeight: 700,
    color: '#F8FAFC',
    strokeColor: '#0B0D10',
    strokeWidth: 0,
    shadowColor: 'rgba(0,0,0,0.65)',
    shadowBlur: 14,
    backgroundColor: '#0B0D10',
    backgroundOpacity: 0,
    align: 'center',
    letterSpacing: 1,
    lineHeight: 1.15,
    animation: 'fade_up',
  };
}

export function createDefaultCaptionStyle(): CaptionStyle {
  return {
    fontFamily: 'Plus Jakarta Sans',
    fontSize: 38,
    color: '#FFFFFF',
    highlightColor: '#F59E0B',
    backgroundColor: '#0B0D10',
    backgroundOpacity: 0.72,
    positionY: 0.84,
    animation: 'karaoke',
  };
}

export function getDimensionsForAspectRatio(
  aspectRatio: AspectRatioKey,
  baseHeight = 1080,
  customWidth?: number,
  customHeight?: number
): { width: number; height: number } {
  if (aspectRatio === 'custom' && customWidth && customHeight) {
    return {
      width: Math.max(128, Math.round(customWidth / 2) * 2),
      height: Math.max(128, Math.round(customHeight / 2) * 2),
    };
  }
  switch (aspectRatio) {
    case '9:16':
      return { width: Math.round((baseHeight * 9) / 16 / 2) * 2, height: baseHeight };
    case '1:1':
      return { width: baseHeight, height: baseHeight };
    case '4:5':
      return { width: Math.round((baseHeight * 4) / 5 / 2) * 2, height: baseHeight };
    case '16:9':
    default:
      return { width: Math.round((baseHeight * 16) / 9 / 2) * 2, height: baseHeight };
  }
}

export function normalizePreviewQuality(
  quality?: PreviewQuality | string | null
): 'adaptive' | '360p' | '480p' | '540p' | '720p' {
  switch (quality) {
    case 'adaptive':
      return 'adaptive';
    case '360p':
    case 'quarter':
      return '360p';
    case '480p':
      return '480p';
    case '540p':
    case 'half':
      return '540p';
    case '720p':
    case 'full':
      return '720p';
    default:
      return 'adaptive';
  }
}

export function getPreviewDimensionsForResolution(
  projectWidth: number,
  projectHeight: number,
  resolution: '360p' | '480p' | '540p' | '720p'
): { width: number; height: number } {
  const targetShortEdgeMap: Record<'360p' | '480p' | '540p' | '720p', number> = {
    '360p': 360,
    '480p': 480,
    '540p': 540,
    '720p': 720,
  };
  const safeW = Math.max(128, projectWidth || 1920);
  const safeH = Math.max(128, projectHeight || 1080);
  const currentShortEdge = Math.min(safeW, safeH);
  const desiredShortEdge = targetShortEdgeMap[resolution] || 720;
  const scale = Math.min(1, desiredShortEdge / currentShortEdge);
  return {
    width: Math.max(128, Math.round((safeW * scale) / 2) * 2),
    height: Math.max(128, Math.round((safeH * scale) / 2) * 2),
  };
}

export function createInitialProject(name = 'Untitled Project'): ProjectData {
  const now = Date.now();
  return {
    id: `proj_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name,
    fps: 30,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    previewQuality: 'adaptive',
    backgroundColor: '#000000',
    tracks: [
      { id: 'trk_fx_1', name: 'FX 1', type: 'effect', locked: false, visible: true, muted: false, solo: false, height: 42, order: 0 },
      { id: 'trk_txt_1', name: 'T1 Titles', type: 'text', locked: false, visible: true, muted: false, solo: false, height: 46, order: 1 },
      { id: 'trk_ovl_1', name: 'V2 Overlay', type: 'overlay', locked: false, visible: true, muted: false, solo: false, height: 54, order: 2 },
      { id: 'trk_vid_1', name: 'V1 Main', type: 'video', locked: false, visible: true, muted: false, solo: false, height: 64, order: 3 },
      { id: 'trk_aud_1', name: 'A1 Audio', type: 'audio', locked: false, visible: true, muted: false, solo: false, height: 54, order: 4 },
      { id: 'trk_aud_2', name: 'A2 Music', type: 'audio', locked: false, visible: true, muted: false, solo: false, height: 50, order: 5 },
    ],
    clips: [],
    beatMarkers: [],
    captions: [],
    captionStyle: createDefaultCaptionStyle(),
    createdAt: now,
    updatedAt: now,
  };
}
