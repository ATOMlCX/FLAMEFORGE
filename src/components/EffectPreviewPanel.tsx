import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Pause,
  Play,
  RotateCcw,
  SplitSquareHorizontal,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  getEffectRegistryEntry,
  listEffectsByCategory,
  type EffectApplyAction,
  type EffectParamValues,
  type EffectPreviewSceneOptions,
  type EffectRegistryEntry,
} from '../engine/effectRegistry';
import {
  AudioEffectPreviewPlayer,
  computeWaveformPeaks,
  generateSampleAudioPcm,
  getPreviewSampleScenes,
} from '../engine/effectPreviewSamples';
import { renderFrameToCanvas, type CompositorMediaSource } from '../engine/compositor';
import { PreviewFrameCache } from '../engine/frameCache';
import { sharedResourceManager } from '../engine/resourceManager';
import type { AudioProps, MediaAsset } from '../types/project';
import type { DeviceTier } from '../types/hybrid';

interface EffectPreviewPanelProps {
  effectId: string | null;
  deviceTier?: DeviceTier;
  isMobile?: boolean;
  onSelectEffectId: (nextId: string) => void;
  onApply: (action: EffectApplyAction, entry: EffectRegistryEntry) => void;
  onClose: () => void;
}

const SAMPLE_MEDIA_ID_A = 'sample_scene_a';
const SAMPLE_MEDIA_ID_B = 'sample_scene_b';

const TEXT_BG_OPTIONS: Array<{ id: string; label: string; color?: string }> = [
  { id: 'scene', label: 'Sample Scene' },
  { id: 'dark', label: 'Dark Cinema', color: '#0B0D10' },
  { id: 'slate', label: 'Editorial Slate', color: '#1E293B' },
  { id: 'light', label: 'Bright Matte', color: '#E2E8F0' },
];

const TEXT_STYLE_OPTIONS: Array<{
  id: NonNullable<EffectPreviewSceneOptions['textSampleStyle']>;
  label: string;
}> = [
  { id: 'editorial', label: 'Editorial' },
  { id: 'social', label: 'Social Hook' },
  { id: 'lower_third', label: 'Lower Third' },
  { id: 'documentary', label: 'Documentary' },
];

export const EffectPreviewPanel: React.FC<EffectPreviewPanelProps> = ({
  effectId,
  deviceTier = 'MEDIUM',
  isMobile = false,
  onSelectEffectId,
  onApply,
  onClose,
}) => {
  const entry = useMemo(() => (effectId ? getEffectRegistryEntry(effectId) : undefined), [effectId]);
  const siblingEntries = useMemo(
    () => (entry ? listEffectsByCategory(entry.category) : []),
    [entry]
  );

  const [params, setParams] = useState<EffectParamValues>({});
  const [compareBeforeAfter, setCompareBeforeAfter] = useState(false);
  const [compareSplitX, setCompareSplitX] = useState(0.5);
  const [isPlaying, setIsPlaying] = useState(true);
  const [sceneChoice, setSceneChoice] = useState<'sceneA' | 'sceneB'>('sceneA');
  const [textStyle, setTextStyle] = useState<NonNullable<EffectPreviewSceneOptions['textSampleStyle']>>('editorial');
  const [textBgId, setTextBgId] = useState<string>('scene');
  const [audioDryBypass, setAudioDryBypass] = useState(false);
  const [audioPlaying, setAudioPlaying] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playTimeRef = useRef<number>(0);
  const frameCacheRef = useRef<PreviewFrameCache<ImageBitmap>>(new PreviewFrameCache<ImageBitmap>(16));
  const audioPlayerRef = useRef<AudioEffectPreviewPlayer | null>(null);

  // Adaptive low-resolution preview sizing so Android & low-end PCs stay responsive
  const previewDims = useMemo(() => {
    if (isMobile || deviceTier === 'LOW') {
      return { width: 384, height: 216 };
    }
    return { width: 512, height: 288 };
  }, [isMobile, deviceTier]);

  const sampleWaveform = useMemo(() => {
    const pcm = generateSampleAudioPcm(22050, 2.4);
    return computeWaveformPeaks(pcm, 72);
  }, []);

  // Reset parameters whenever the inspected effect changes
  useEffect(() => {
    if (!entry) return;
    setParams({ ...entry.defaultSettings });
    setCompareBeforeAfter(entry.category === 'color_filter' || entry.category === 'color_adjustment');
    setCompareSplitX(0.5);
    setIsPlaying(entry.animated);
    playTimeRef.current = entry.category === 'transition' ? 0.45 : 0.8;
    audioPlayerRef.current?.stop();
    setAudioPlaying(false);
    frameCacheRef.current.clear();
  }, [entry]);

  // Register preview cache with shared AdaptiveResourceManager & cleanup on unmount
  useEffect(() => {
    const cache = frameCacheRef.current;
    const unregister = sharedResourceManager.registerCache({
      id: 'effect-preview-lab-cache',
      getSize: () => cache.size,
      trimToLimit: (limit) => cache.setMaxEntries(limit),
      clear: () => cache.clear(),
    });
    return () => {
      unregister();
      cache.dispose();
      audioPlayerRef.current?.stop();
      audioPlayerRef.current = null;
    };
  }, []);

  const previewProject = useMemo(() => {
    if (!entry) return null;
    const bgOpt = TEXT_BG_OPTIONS.find((b) => b.id === textBgId);
    const primaryScene = sceneChoice === 'sceneA' ? SAMPLE_MEDIA_ID_A : SAMPLE_MEDIA_ID_B;
    const secondaryScene = sceneChoice === 'sceneA' ? SAMPLE_MEDIA_ID_B : SAMPLE_MEDIA_ID_A;
    return entry.buildPreviewProject(params, {
      sceneMediaIdA: primaryScene,
      sceneMediaIdB: secondaryScene,
      width: previewDims.width,
      height: previewDims.height,
      fps: 30,
      textSampleStyle: textStyle,
      textBackgroundColor: bgOpt?.color,
    });
  }, [entry, params, previewDims.height, previewDims.width, sceneChoice, textBgId, textStyle]);

  const mediaResources = useMemo(() => {
    const scenes = getPreviewSampleScenes(previewDims.width, previewDims.height);
    const mediaElements = new Map<string, CompositorMediaSource>();
    const mediaAssets = new Map<string, MediaAsset>();
    if (scenes) {
      mediaElements.set(SAMPLE_MEDIA_ID_A, scenes.sceneA);
      mediaElements.set(SAMPLE_MEDIA_ID_B, scenes.sceneB);
      const baseAsset = (id: string, name: string): MediaAsset => ({
        id,
        name,
        type: 'image',
        mimeType: 'image/png',
        size: 0,
        duration: 4,
        width: scenes.width,
        height: scenes.height,
        fps: 30,
        createdAt: 0,
      });
      mediaAssets.set(SAMPLE_MEDIA_ID_A, baseAsset(SAMPLE_MEDIA_ID_A, 'Studio Sample A'));
      mediaAssets.set(SAMPLE_MEDIA_ID_B, baseAsset(SAMPLE_MEDIA_ID_B, 'Studio Sample B'));
    }
    return { mediaElements, mediaAssets };
  }, [previewDims.height, previewDims.width]);

  const drawAudioWaveformCanvas = useCallback(
    (canvas: HTMLCanvasElement, timeSec: number) => {
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) return;
      const w = canvas.width;
      const h = canvas.height;

      ctx.fillStyle = '#090C11';
      ctx.fillRect(0, 0, w, h);

      // Subtle dB gridlines
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
      ctx.lineWidth = 1;
      for (const ratio of [0.25, 0.5, 0.75]) {
        const y = Math.round(h * ratio) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }

      const vol = typeof params.volume === 'number' ? params.volume / 100 : 1;
      const low = typeof params.eqLow === 'number' ? params.eqLow : 0;
      const mid = typeof params.eqMid === 'number' ? params.eqMid : 0;
      const high = typeof params.eqHigh === 'number' ? params.eqHigh : 0;
      const barW = w / sampleWaveform.length;
      const playProgress = audioPlaying ? (timeSec % 3.2) / 3.2 : 0;

      for (let i = 0; i < sampleWaveform.length; i++) {
        const rawPeak = sampleWaveform[i];
        const bandPos = i / sampleWaveform.length;
        const eqBoostDb = bandPos < 0.33 ? low : bandPos < 0.66 ? mid : high;
        const eqMul = audioDryBypass ? 1 : Math.pow(10, eqBoostDb / 36);
        const processedPeak = Math.min(1, rawPeak * (audioDryBypass ? 1 : vol) * eqMul);

        // Draw original dry silhouette behind processed waveform
        const rawH = Math.max(2, rawPeak * (h * 0.76));
        ctx.fillStyle = 'rgba(148, 163, 184, 0.24)';
        ctx.fillRect(i * barW + 1, (h - rawH) / 2, Math.max(1.5, barW - 2), rawH);

        // Draw processed waveform
        const procH = Math.max(2, processedPeak * (h * 0.8));
        const isPast = audioPlaying && bandPos <= playProgress;
        ctx.fillStyle = audioDryBypass
          ? isPast
            ? '#94A3B8'
            : '#64748B'
          : isPast
            ? '#FBBF24'
            : '#F59E0B';
        ctx.fillRect(i * barW + 1, (h - procH) / 2, Math.max(1.5, barW - 2), procH);
      }

      if (audioPlaying) {
        const px = Math.round(playProgress * w);
        ctx.strokeStyle = '#F8FAFC';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, h);
        ctx.stroke();
      }
    },
    [audioDryBypass, audioPlaying, params, sampleWaveform]
  );

  // Live RAF rendering loop for the real compositor preview canvas
  useEffect(() => {
    if (!entry || !previewProject) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (canvas.width !== previewDims.width || canvas.height !== previewDims.height) {
      canvas.width = previewDims.width;
      canvas.height = previewDims.height;
    }

    const cycleDuration =
      entry.category === 'transition'
        ? Math.max(1.8, (typeof params.duration === 'number' ? params.duration : 0.6) + 1.2)
        : 3.2;

    const paramSig = JSON.stringify(params);
    const staticCacheKey = `${entry.id}:${paramSig}:${compareBeforeAfter}:${compareSplitX.toFixed(2)}:${sceneChoice}:${textStyle}:${textBgId}`;

    let rafId = 0;
    let cancelled = false;
    let lastTs = performance.now();
    let lastDrawTs = 0;
    const minFrameMs = isMobile || deviceTier === 'LOW' ? 42 : 30;

    const drawOnce = (tSec: number) => {
      if (entry.category === 'audio_effect') {
        drawAudioWaveformCanvas(canvas, tSec);
        return;
      }

      if (!entry.animated) {
        const cached = frameCacheRef.current.get(staticCacheKey);
        if (cached) {
          const ctx = canvas.getContext('2d', { alpha: false });
          if (ctx) {
            try {
              ctx.drawImage(cached, 0, 0, canvas.width, canvas.height);
              return;
            } catch {
              // Evicted or closed ImageBitmap — fall through and re-render cleanly
              frameCacheRef.current.clear();
            }
          }
        }
      }

      renderFrameToCanvas(canvas, previewProject, tSec, {
        mediaElements: mediaResources.mediaElements,
        mediaAssets: mediaResources.mediaAssets,
        selectedClipId: null,
        showTransformHandles: false,
        compareBeforeAfter: compareBeforeAfter && entry.category !== 'transition',
        compareSplitX,
      });

      if (!entry.animated && typeof createImageBitmap === 'function') {
        void createImageBitmap(canvas)
          .then((bmp) => {
            if (cancelled) {
              bmp.close();
              return;
            }
            frameCacheRef.current.set(staticCacheKey, bmp);
          })
          .catch(() => {});
      }
    };

    // Immediate first frame draw so slider edits feel instantaneous
    drawOnce(playTimeRef.current);

    if (!isPlaying && !audioPlaying) {
      return () => {
        cancelled = true;
      };
    }

    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;
      playTimeRef.current = (playTimeRef.current + dt) % cycleDuration;

      if (now - lastDrawTs >= minFrameMs) {
        lastDrawTs = now;
        drawOnce(playTimeRef.current);
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [
    audioPlaying,
    compareBeforeAfter,
    compareSplitX,
    deviceTier,
    drawAudioWaveformCanvas,
    entry,
    isMobile,
    isPlaying,
    mediaResources,
    params,
    previewDims.height,
    previewDims.width,
    previewProject,
    sceneChoice,
    textBgId,
    textStyle,
  ]);

  // Update live audio DSP parameters if audio auditioning is active
  useEffect(() => {
    if (!entry || entry.category !== 'audio_effect' || !audioPlaying) return;
    const action = entry.buildApplyAction(params);
    if (action.kind === 'update_audio') {
      audioPlayerRef.current?.updateLiveParams(action.audioPatch);
    }
  }, [audioPlaying, entry, params]);

  const handleToggleAudioAudition = async () => {
    if (!entry || entry.category !== 'audio_effect') return;
    if (audioPlaying) {
      audioPlayerRef.current?.stop();
      setAudioPlaying(false);
      return;
    }
    if (!audioPlayerRef.current) {
      audioPlayerRef.current = new AudioEffectPreviewPlayer();
    }
    const action = entry.buildApplyAction(params);
    const audioPatch: Partial<AudioProps> = action.kind === 'update_audio' ? action.audioPatch : {};
    playTimeRef.current = 0;
    const ok = await audioPlayerRef.current.play(audioPatch, audioDryBypass, () => {
      setAudioPlaying(false);
    });
    setAudioPlaying(ok);
  };

  const handleReplay = () => {
    if (entry?.category === 'audio_effect') {
      void handleToggleAudioAudition();
      return;
    }
    playTimeRef.current = entry?.category === 'transition' ? 0.4 : 0;
    setIsPlaying(true);
  };

  const handleReset = () => {
    if (!entry) return;
    setParams({ ...entry.defaultSettings });
    frameCacheRef.current.clear();
  };

  if (!entry) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="effect-preview-title"
      data-testid="effect-preview-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-2 sm:p-4"
    >
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-[#252C38] bg-[#10141C] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#222834] px-4 py-3">
          <div className="min-w-0">
            <h2 id="effect-preview-title" className="truncate text-sm font-semibold text-white">
              {entry.name}
            </h2>
            <p className="mt-0.5 truncate text-[11px] text-[#8692A6]">
              <span>{entry.subCategory}</span>
              <span aria-hidden="true"> · </span>
              <span>{entry.performanceTier} load</span>
              <span aria-hidden="true"> · </span>
              <span>Sandbox preview (project unchanged until Apply)</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close effect preview"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded text-[#94A3B8] hover:bg-[#1B212C] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="grid flex-1 min-h-0 grid-cols-1 overflow-y-auto md:grid-cols-12">
          {/* Left: Real Live Compositor Canvas Preview */}
          <div className="flex flex-col gap-3 border-b border-[#1E2430] bg-[#090C11] p-4 md:col-span-7 md:border-b-0 md:border-r">
            <div className="relative overflow-hidden rounded border border-[#222834] bg-black">
              <canvas
                ref={canvasRef}
                data-testid="effect-preview-canvas"
                data-effect-id={entry.id}
                data-compare={compareBeforeAfter ? 'true' : 'false'}
                width={previewDims.width}
                height={previewDims.height}
                className="block aspect-video w-full object-contain"
              />
            </div>

            {/* Playback & Comparison Controls */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {entry.category === 'audio_effect' ? (
                  <button
                    type="button"
                    onClick={() => void handleToggleAudioAudition()}
                    aria-label={audioPlaying ? 'Stop audio preview' : 'Play audio preview'}
                    className="flex items-center gap-1.5 rounded bg-amber-500 px-3 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-amber-400"
                  >
                    {audioPlaying ? <Pause className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                    <span>{audioPlaying ? 'Stop Audio' : 'Audition Processed Audio'}</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => setIsPlaying((p) => !p)}
                      aria-label={isPlaying ? 'Pause effect preview' : 'Play effect preview'}
                      className="flex items-center gap-1.5 rounded border border-[#252C38] bg-[#141821] px-2.5 py-1.5 text-xs font-medium text-white hover:border-amber-500/60"
                    >
                      {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                      <span>{isPlaying ? 'Pause' : 'Play'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleReplay}
                      aria-label="Replay effect preview"
                      className="flex items-center gap-1 rounded border border-[#252C38] bg-[#141821] px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] hover:text-white"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Replay</span>
                    </button>
                  </>
                )}
              </div>

              {entry.category === 'audio_effect' ? (
                <button
                  type="button"
                  onClick={() => {
                    setAudioDryBypass((prev) => !prev);
                    if (audioPlaying) {
                      audioPlayerRef.current?.stop();
                      setAudioPlaying(false);
                    }
                  }}
                  aria-pressed={audioDryBypass}
                  className={`flex items-center gap-1.5 rounded border px-2.5 py-1.5 text-xs font-medium ${
                    audioDryBypass
                      ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                      : 'border-[#252C38] bg-[#141821] text-[#CBD5E1]'
                  }`}
                >
                  {audioDryBypass ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                  <span>{audioDryBypass ? 'Dry (Before)' : 'Processed (After)'}</span>
                </button>
              ) : (
                entry.category !== 'transition' && (
                  <button
                    type="button"
                    onClick={() => setCompareBeforeAfter((v) => !v)}
                    aria-pressed={compareBeforeAfter}
                    className={`flex items-center gap-1.5 rounded border px-2.5 py-1.5 text-xs font-medium ${
                      compareBeforeAfter
                        ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                        : 'border-[#252C38] bg-[#141821] text-[#CBD5E1] hover:text-white'
                    }`}
                  >
                    <SplitSquareHorizontal className="h-3.5 w-3.5" />
                    <span>Before / After</span>
                  </button>
                )
              )}
            </div>

            {compareBeforeAfter && entry.category !== 'transition' && entry.category !== 'audio_effect' && (
              <label className="flex items-center gap-3 text-[11px] text-[#94A3B8]">
                <span className="shrink-0">Split Position</span>
                <input
                  type="range"
                  aria-label="Preview before after split"
                  min={0.1}
                  max={0.9}
                  step={0.01}
                  value={compareSplitX}
                  onChange={(e) => setCompareSplitX(Number(e.target.value))}
                  className="studio-slider flex-1"
                />
                <span className="w-9 text-right font-mono tabular-nums text-[#E2E8F0]">
                  {Math.round(compareSplitX * 100)}%
                </span>
              </label>
            )}

            {/* Sample Scene / Text Context Switchers */}
            {entry.category === 'text_effect' ? (
              <div className="space-y-2 border-t border-[#1C222D] pt-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-[#7C8798]">Sample Copy:</span>
                  {TEXT_STYLE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setTextStyle(opt.id)}
                      className={`rounded px-2 py-1 text-[11px] font-medium ${
                        textStyle === opt.id
                          ? 'bg-amber-500 text-[#0B0D10]'
                          : 'bg-[#141923] text-[#94A3B8] hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-[#7C8798]">Backdrop:</span>
                  {TEXT_BG_OPTIONS.map((bg) => (
                    <button
                      key={bg.id}
                      type="button"
                      onClick={() => setTextBgId(bg.id)}
                      className={`rounded px-2 py-1 text-[11px] font-medium ${
                        textBgId === bg.id
                          ? 'bg-[#232B3A] text-amber-300'
                          : 'bg-[#141923] text-[#94A3B8] hover:text-white'
                      }`}
                    >
                      {bg.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : entry.category !== 'audio_effect' ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1C222D] pt-2.5 text-[11px]">
                <div className="flex items-center gap-1.5">
                  <span className="text-[#7C8798]">Sample Scene:</span>
                  <button
                    type="button"
                    onClick={() => setSceneChoice('sceneA')}
                    className={`rounded px-2 py-1 font-medium ${
                      sceneChoice === 'sceneA'
                        ? 'bg-[#232B3A] text-amber-300'
                        : 'bg-[#141923] text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    Golden Studio
                  </button>
                  <button
                    type="button"
                    onClick={() => setSceneChoice('sceneB')}
                    className={`rounded px-2 py-1 font-medium ${
                      sceneChoice === 'sceneB'
                        ? 'bg-[#232B3A] text-amber-300'
                        : 'bg-[#141923] text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    Night Horizon
                  </button>
                </div>
                <span className="font-mono text-[10px] text-[#64748B] tabular-nums">
                  {previewDims.width}×{previewDims.height} local offline
                </span>
              </div>
            ) : null}

            <p className="text-[11px] leading-relaxed text-[#7C8798]">{entry.parityNote}</p>
          </div>

          {/* Right: Live Parameter Sliders & Preset Comparison */}
          <div className="flex flex-col gap-4 p-4 md:col-span-5">
            {/* Compare Presets Switcher */}
            {siblingEntries.length > 1 && (
              <label className="space-y-1 text-[11px] text-[#94A3B8]">
                <span>Compare Preset</span>
                <select
                  aria-label="Compare effect preset"
                  value={entry.id}
                  onChange={(e) => onSelectEffectId(e.target.value)}
                  className="w-full rounded border border-[#252C38] bg-[#141821] px-2.5 py-1.5 text-xs text-white outline-none focus:border-amber-500/60"
                >
                  {siblingEntries.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} ({item.subCategory})
                    </option>
                  ))}
                </select>
              </label>
            )}

            <p className="text-xs leading-relaxed text-[#CBD5E1]">{entry.description}</p>

            {/* Live Adjustable Controls */}
            <div className="space-y-3 border-t border-[#1E2430] pt-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-white">Live Parameters</span>
                <button
                  type="button"
                  onClick={handleReset}
                  className="flex items-center gap-1 rounded px-2 py-1 text-[11px] text-[#94A3B8] hover:bg-[#1B212C] hover:text-white"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Reset</span>
                </button>
              </div>

              {entry.parameters.map((schema) => {
                const rawVal = params[schema.key] ?? schema.defaultValue;
                if (schema.type === 'range') {
                  const numVal = typeof rawVal === 'number' ? rawVal : Number(schema.defaultValue);
                  return (
                    <div key={schema.key} className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-[#94A3B8]">{schema.label}</span>
                        <span className="font-mono tabular-nums text-white">
                          {Number(numVal.toFixed((schema.step ?? 1) < 1 ? 2 : 0))}
                          {schema.unit ?? ''}
                        </span>
                      </div>
                      <input
                        type="range"
                        aria-label={`Preview ${schema.label}`}
                        min={schema.min ?? 0}
                        max={schema.max ?? 100}
                        step={schema.step ?? 1}
                        value={numVal}
                        onChange={(e) =>
                          setParams((prev) => ({
                            ...prev,
                            [schema.key]: Number(e.target.value),
                          }))
                        }
                        className="studio-slider w-full"
                      />
                    </div>
                  );
                }

                if (schema.type === 'select' && schema.options) {
                  return (
                    <label key={schema.key} className="block space-y-1 text-[11px] text-[#94A3B8]">
                      <span>{schema.label}</span>
                      <select
                        aria-label={`Preview ${schema.label}`}
                        value={String(rawVal)}
                        onChange={(e) =>
                          setParams((prev) => ({
                            ...prev,
                            [schema.key]: e.target.value,
                          }))
                        }
                        className="w-full rounded border border-[#252C38] bg-[#141821] px-2 py-1.5 text-xs text-white"
                      >
                        {schema.options.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                }

                if (schema.type === 'color') {
                  return (
                    <label
                      key={schema.key}
                      className="flex items-center justify-between text-[11px] text-[#94A3B8]"
                    >
                      <span>{schema.label}</span>
                      <input
                        type="color"
                        aria-label={`Preview ${schema.label}`}
                        value={String(rawVal)}
                        onChange={(e) =>
                          setParams((prev) => ({
                            ...prev,
                            [schema.key]: e.target.value,
                          }))
                        }
                        className="h-7 w-14 cursor-pointer rounded border border-[#252C38] bg-transparent"
                      />
                    </label>
                  );
                }

                return (
                  <label
                    key={schema.key}
                    className="flex cursor-pointer items-center justify-between text-xs text-[#CBD5E1]"
                  >
                    <span>{schema.label}</span>
                    <input
                      type="checkbox"
                      aria-label={`Preview ${schema.label}`}
                      checked={Boolean(rawVal)}
                      onChange={(e) =>
                        setParams((prev) => ({
                          ...prev,
                          [schema.key]: e.target.checked,
                        }))
                      }
                      className="h-4 w-4 accent-amber-500"
                    />
                  </label>
                );
              })}
            </div>

            <div className="mt-auto border-t border-[#1E2430] pt-3 text-[10px] text-[#7C8798]">
              Engine: {entry.license.name} · {entry.supportedPlatforms.join(' / ')}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-[#222834] px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-[#252C38] px-4 py-2 text-xs font-medium text-[#CBD5E1] hover:bg-[#1B212C] hover:text-white"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              const action = entry.buildApplyAction(params);
              onApply(action, entry);
              onClose();
            }}
            className="flex items-center gap-1.5 rounded bg-amber-500 px-4 py-2 text-xs font-semibold text-[#0B0D10] hover:bg-amber-400"
          >
            <Check className="h-3.5 w-3.5" />
            <span>Apply to Project</span>
          </button>
        </div>
      </div>
    </div>
  );
};
