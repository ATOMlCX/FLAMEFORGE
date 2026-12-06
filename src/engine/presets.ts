import type { ColorGrade, EffectType, TextAnimationType, TransitionType } from '../types/project';

export interface EffectCatalogItem {
  type: EffectType;
  label: string;
  category: 'Cinematic' | 'Motion' | 'Stylised' | 'Lighting';
  description: string;
  defaultIntensity: number;
}

export const EFFECT_CATALOG: EffectCatalogItem[] = [
  // Cinematic
  { type: 'film_grain', label: 'Film Grain', category: 'Cinematic', description: '35mm organic silver-halide grain texture', defaultIntensity: 35 },
  { type: 'vignette', label: 'Vignette', category: 'Cinematic', description: 'Soft optical edge falloff', defaultIntensity: 45 },
  { type: 'lens_blur', label: 'Lens Blur', category: 'Cinematic', description: 'Shallow aperture bokeh softness', defaultIntensity: 30 },
  { type: 'chromatic_aberration', label: 'Chromatic Aberration', category: 'Cinematic', description: 'Anamorphic RGB edge fringing', defaultIntensity: 40 },
  { type: 'light_leaks', label: 'Light Leaks', category: 'Cinematic', description: 'Warm film-gate amber light flare', defaultIntensity: 45 },
  { type: 'cinematic_grade', label: 'Cinematic Letterbox', category: 'Cinematic', description: '2.39:1 anamorphic framing + contrast', defaultIntensity: 60 },
  // Motion
  { type: 'camera_shake', label: 'Camera Shake', category: 'Motion', description: 'Handheld kinetic impact tremor', defaultIntensity: 40 },
  { type: 'motion_blur', label: 'Motion Blur', category: 'Motion', description: 'Horizontal directional speed streak', defaultIntensity: 45 },
  { type: 'zoom_blur', label: 'Zoom Blur', category: 'Motion', description: 'Radial burst focus toward center', defaultIntensity: 50 },
  { type: 'directional_blur', label: 'Directional Blur', category: 'Motion', description: 'Diagonal kinetic streak blur', defaultIntensity: 40 },
  { type: 'smooth_zoom', label: 'Smooth Zoom', category: 'Motion', description: 'Continuous Ken Burns push-in', defaultIntensity: 55 },
  // Stylised
  { type: 'glitch', label: 'Glitch', category: 'Stylised', description: 'Digital scanline displacement bursts', defaultIntensity: 50 },
  { type: 'rgb_split', label: 'RGB Split', category: 'Stylised', description: 'Offset red/cyan colour channel split', defaultIntensity: 50 },
  { type: 'vhs', label: 'VHS Tape', category: 'Stylised', description: 'Analog scanlines, tracking jitter & warm bleed', defaultIntensity: 55 },
  { type: 'retro', label: 'Retro 16mm', category: 'Stylised', description: 'Faded vintage sepia stock & dust', defaultIntensity: 50 },
  { type: 'pixelation', label: 'Pixelation', category: 'Stylised', description: 'Mosaic block quantization', defaultIntensity: 45 },
  { type: 'halftone', label: 'Halftone Print', category: 'Stylised', description: 'Graphic comic-dot raster overlay', defaultIntensity: 50 },
  // Lighting
  { type: 'glow', label: 'Soft Glow', category: 'Lighting', description: 'Luminous highlight halation', defaultIntensity: 45 },
  { type: 'bloom', label: 'Cinema Bloom', category: 'Lighting', description: 'Pro-Mist dreamy highlight bloom', defaultIntensity: 55 },
  { type: 'flash', label: 'Strobe Flash', category: 'Lighting', description: 'Beat-ready white exposure flash', defaultIntensity: 60 },
  { type: 'light_rays', label: 'Light Rays', category: 'Lighting', description: 'Volumetric diagonal sun shafts', defaultIntensity: 50 },
  { type: 'exposure_pulse', label: 'Exposure Pulse', category: 'Lighting', description: 'Rhythmic luminance swell', defaultIntensity: 45 },
];

export interface TransitionCatalogItem {
  type: TransitionType;
  label: string;
  description: string;
  defaultDuration: number;
}

export const TRANSITION_CATALOG: TransitionCatalogItem[] = [
  { type: 'fade', label: 'Fade', description: 'Fade through black', defaultDuration: 0.6 },
  { type: 'dissolve', label: 'Dissolve', description: 'Smooth opacity blend', defaultDuration: 0.6 },
  { type: 'crossfade', label: 'Crossfade', description: 'Balanced audio-visual dissolve', defaultDuration: 0.7 },
  { type: 'zoom', label: 'Zoom Punch', description: 'Scale-in optical warp', defaultDuration: 0.45 },
  { type: 'slide', label: 'Slide In', description: 'Horizontal frame slide', defaultDuration: 0.5 },
  { type: 'wipe', label: 'Linear Wipe', description: 'Directional edge reveal', defaultDuration: 0.55 },
  { type: 'spin', label: 'Whip Spin', description: 'Rotational whip transition', defaultDuration: 0.4 },
  { type: 'push', label: 'Push', description: 'Momentum push sweep', defaultDuration: 0.5 },
  { type: 'glitch', label: 'Glitch Cut', description: 'RGB digital static cut', defaultDuration: 0.35 },
  { type: 'flash', label: 'White Flash', description: 'Camera strobe flash transition', defaultDuration: 0.35 },
  { type: 'blur', label: 'Focus Blur', description: 'Rack-focus defocus transition', defaultDuration: 0.5 },
];

export interface ColorPreset {
  id: string;
  name: string;
  category: string;
  swatch: [string, string, string];
  grade: Partial<ColorGrade>;
}

export const COLOR_PRESETS: ColorPreset[] = [
  {
    id: 'neutral',
    name: 'Neutral Rec.709',
    category: 'Standard',
    swatch: ['#334155', '#64748B', '#CBD5E1'],
    grade: { exposure: 0, brightness: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, highlights: 0, shadows: 0, fade: 0, vignette: 0, rgbR: 0, rgbG: 0, rgbB: 0 },
  },
  {
    id: 'teal_orange',
    name: 'Blockbuster Teal & Amber',
    category: 'Cinema',
    swatch: ['#0F4C5C', '#D97706', '#FDE68A'],
    grade: { contrast: 22, saturation: 14, temperature: 16, shadows: -12, highlights: 8, vignette: 24, rgbR: 8, rgbG: -2, rgbB: -6 },
  },
  {
    id: 'noir_mono',
    name: 'Silver Noir B&W',
    category: 'Cinema',
    swatch: ['#111317', '#525866', '#E5E7EB'],
    grade: { saturation: -100, contrast: 38, blacks: -18, highlights: 15, vignette: 35, fade: 6 },
  },
  {
    id: 'golden_mumbai',
    name: 'Golden Hour Warmth',
    category: 'Film',
    swatch: ['#78350F', '#D97706', '#FEF3C7'],
    grade: { exposure: 8, temperature: 32, tint: 4, saturation: 18, contrast: 12, fade: 8, vignette: 18 },
  },
  {
    id: 'kodak_2383',
    name: 'Kodak 2383 Print',
    category: 'Film',
    swatch: ['#1E293B', '#B45309', '#F59E0B'],
    grade: { contrast: 26, saturation: 10, temperature: 10, shadows: -10, fade: 14, sharpness: 15, vignette: 22 },
  },
  {
    id: 'cyber_gaming',
    name: 'High-Contrast Esports',
    category: 'Gaming',
    swatch: ['#1E1B4B', '#0284C7', '#38BDF8'],
    grade: { contrast: 30, saturation: 28, temperature: -16, sharpness: 25, blacks: -12, highlights: 12 },
  },
  {
    id: 'anime_vivid',
    name: 'Anime Vivid Pop',
    category: 'Stylised',
    swatch: ['#3B0764', '#E11D48', '#FBBF24'],
    grade: { exposure: 6, contrast: 24, saturation: 42, sharpness: 20, highlights: 14, tint: 8 },
  },
  {
    id: 'nordic_cold',
    name: 'Arctic Slate',
    category: 'Moody',
    swatch: ['#0F172A', '#334155', '#93C5FD'],
    grade: { temperature: -28, saturation: -18, contrast: 18, shadows: -14, fade: 10, vignette: 26 },
  },
  {
    id: 'vintage_fade',
    name: 'Faded 70s Matte',
    category: 'Film',
    swatch: ['#44403C', '#A8A29E', '#E7E5E4'],
    grade: { contrast: -10, saturation: -24, temperature: 18, fade: 34, vignette: 20 },
  },
  {
    id: 'clean_commercial',
    name: 'Commercial Crisp',
    category: 'Promo',
    swatch: ['#1E293B', '#64748B', '#F8FAFC'],
    grade: { exposure: 10, contrast: 14, saturation: 12, sharpness: 22, whites: 10, shadows: 8 },
  },
];

export interface TextPresetItem {
  id: string;
  name: string;
  category: 'Cinematic' | 'Captions' | 'Social' | 'Credits' | 'Promo';
  sampleText: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  color: string;
  strokeColor: string;
  strokeWidth: number;
  backgroundColor: string;
  backgroundOpacity: number;
  letterSpacing: number;
  animation: TextAnimationType;
  yOffset: number;
}

export const TEXT_PRESETS: TextPresetItem[] = [
  {
    id: 'cinematic_title',
    name: 'Cinematic Title',
    category: 'Cinematic',
    sampleText: 'THE NEXT CHAPTER',
    fontFamily: 'Plus Jakarta Sans',
    fontSize: 64,
    fontWeight: 700,
    color: '#F8FAFC',
    strokeColor: '#000000',
    strokeWidth: 0,
    backgroundColor: '#000000',
    backgroundOpacity: 0,
    letterSpacing: 8,
    animation: 'cinematic_reveal',
    yOffset: 0,
  },
  {
    id: 'reel_hook',
    name: 'Viral Reel Hook',
    category: 'Social',
    sampleText: 'WAIT FOR THE DROP',
    fontFamily: 'Plus Jakarta Sans',
    fontSize: 62,
    fontWeight: 700,
    color: '#F59E0B',
    strokeColor: '#0B0D10',
    strokeWidth: 6,
    backgroundColor: '#0B0D10',
    backgroundOpacity: 0,
    letterSpacing: 1,
    animation: 'kinetic_pop',
    yOffset: -60,
  },
  {
    id: 'lower_third',
    name: 'Editorial Lower Third',
    category: 'Cinematic',
    sampleText: 'Aarav Mehta — Director of Photography',
    fontFamily: 'Plus Jakarta Sans',
    fontSize: 32,
    fontWeight: 600,
    color: '#F8FAFC',
    strokeColor: '#000000',
    strokeWidth: 0,
    backgroundColor: '#0F172A',
    backgroundOpacity: 0.85,
    letterSpacing: 0.5,
    animation: 'slide_left',
    yOffset: 340,
  },
  {
    id: 'bold_caption',
    name: 'Creator Caption Box',
    category: 'Captions',
    sampleText: 'Built for precision editing',
    fontFamily: 'Plus Jakarta Sans',
    fontSize: 42,
    fontWeight: 700,
    color: '#FFFFFF',
    strokeColor: '#000000',
    strokeWidth: 0,
    backgroundColor: '#0B0D10',
    backgroundOpacity: 0.8,
    letterSpacing: 0,
    animation: 'fade_up',
    yOffset: 300,
  },
  {
    id: 'glitch_promo',
    name: 'Glitch Impact Callout',
    category: 'Promo',
    sampleText: 'LAUNCHING NOW',
    fontFamily: 'JetBrains Mono',
    fontSize: 58,
    fontWeight: 700,
    color: '#F8FAFC',
    strokeColor: '#F59E0B',
    strokeWidth: 3,
    backgroundColor: '#000000',
    backgroundOpacity: 0,
    letterSpacing: 4,
    animation: 'glitch_in',
    yOffset: 0,
  },
  {
    id: 'typewriter_story',
    name: 'Documentary Typewriter',
    category: 'Captions',
    sampleText: 'MUMBAI, INDIA — 06:15 AM',
    fontFamily: 'JetBrains Mono',
    fontSize: 30,
    fontWeight: 500,
    color: '#E2E8F0',
    strokeColor: '#000000',
    strokeWidth: 0,
    backgroundColor: '#0B0D10',
    backgroundOpacity: 0.65,
    letterSpacing: 2,
    animation: 'typewriter',
    yOffset: 330,
  },
  {
    id: 'end_credits',
    name: 'End Credits Crawl',
    category: 'Credits',
    sampleText: 'DIRECTED & EDITED IN\nFRAMEFORGE STUDIO\n\nCOLOUR & SOUND\nSTUDIO POST TEAM',
    fontFamily: 'Plus Jakarta Sans',
    fontSize: 34,
    fontWeight: 500,
    color: '#E2E8F0',
    strokeColor: '#000000',
    strokeWidth: 0,
    backgroundColor: '#000000',
    backgroundOpacity: 0,
    letterSpacing: 2,
    animation: 'credits_crawl',
    yOffset: 0,
  },
  {
    id: 'promo_cta',
    name: 'Promo Offer Banner',
    category: 'Promo',
    sampleText: 'NEW COLLECTION · 2026',
    fontFamily: 'Plus Jakarta Sans',
    fontSize: 48,
    fontWeight: 700,
    color: '#0B0D10',
    strokeColor: '#000000',
    strokeWidth: 0,
    backgroundColor: '#F59E0B',
    backgroundOpacity: 1,
    letterSpacing: 3,
    animation: 'zoom_punch',
    yOffset: 240,
  },
];

export interface StickerPresetItem {
  id: string;
  name: string;
  shape: 'badge' | 'arrow' | 'frame' | 'burst' | 'rec_indicator' | 'lower_third_bar' | 'progress_bar' | 'particles';
  primaryColor: string;
  secondaryColor: string;
  label: string;
}

export const STICKER_PRESETS: StickerPresetItem[] = [
  { id: 'rec_hud', name: 'Camera REC HUD', shape: 'rec_indicator', primaryColor: '#EF4444', secondaryColor: '#F8FAFC', label: 'REC 4K 30FPS' },
  { id: 'cinema_frame', name: 'Viewfinder Frame', shape: 'frame', primaryColor: '#F59E0B', secondaryColor: '#E2E8F0', label: 'SAFE AREA' },
  { id: 'pointer_arrow', name: 'Motion Arrow', shape: 'arrow', primaryColor: '#F59E0B', secondaryColor: '#0B0D10', label: 'FOCUS' },
  { id: 'impact_burst', name: 'Impact Burst', shape: 'burst', primaryColor: '#F59E0B', secondaryColor: '#FDE68A', label: 'BOOM' },
  { id: 'promo_badge', name: 'Feature Stamp', shape: 'badge', primaryColor: '#F59E0B', secondaryColor: '#0B0D10', label: 'NEW' },
  { id: 'lower_bar', name: 'Accent Bar', shape: 'lower_third_bar', primaryColor: '#F59E0B', secondaryColor: '#1E293B', label: 'CHAPTER 01' },
  { id: 'progress_line', name: 'Timeline Progress Bar', shape: 'progress_bar', primaryColor: '#F59E0B', secondaryColor: '#334155', label: '' },
  { id: 'ambient_particles', name: 'Floating Embers', shape: 'particles', primaryColor: '#F59E0B', secondaryColor: '#FEF3C7', label: '' },
];

export interface ProjectTemplateItem {
  id: string;
  name: string;
  description: string;
  aspectRatio: '16:9' | '9:16' | '1:1' | '4:5';
  fps: number;
  colorPresetId: string;
  titleText: string;
  titlePresetId: string;
  effectType?: EffectType;
  transitionType: TransitionType;
}

export const PROJECT_TEMPLATES: ProjectTemplateItem[] = [
  {
    id: 'tpl_reel',
    name: 'Instagram Reel Hook',
    description: '9:16 vertical framing, kinetic hook title, punchy zoom transitions & warm grade',
    aspectRatio: '9:16',
    fps: 30,
    colorPresetId: 'golden_mumbai',
    titleText: 'WATCH TILL THE END',
    titlePresetId: 'reel_hook',
    effectType: 'smooth_zoom',
    transitionType: 'zoom',
  },
  {
    id: 'tpl_cinema',
    name: 'Cinematic Film Edit',
    description: '16:9 24fps, Teal & Amber print grade, film grain, dissolves & wide title',
    aspectRatio: '16:9',
    fps: 24,
    colorPresetId: 'teal_orange',
    titleText: 'CINEMATIC REEL',
    titlePresetId: 'cinematic_title',
    effectType: 'film_grain',
    transitionType: 'dissolve',
  },
  {
    id: 'tpl_gaming',
    name: 'Gaming Montage 60fps',
    description: 'High-contrast esports grade, camera shake impact, glitch cuts & bold callout',
    aspectRatio: '16:9',
    fps: 60,
    colorPresetId: 'cyber_gaming',
    titleText: 'CLUTCH MOMENT',
    titlePresetId: 'glitch_promo',
    effectType: 'rgb_split',
    transitionType: 'glitch',
  },
  {
    id: 'tpl_promo',
    name: 'Product Promo Square',
    description: '1:1 feed format, commercial crisp colour, clean banner CTA & slide transitions',
    aspectRatio: '1:1',
    fps: 30,
    colorPresetId: 'clean_commercial',
    titleText: 'CRAFTED FOR CREATORS',
    titlePresetId: 'promo_cta',
    effectType: 'bloom',
    transitionType: 'slide',
  },
];
