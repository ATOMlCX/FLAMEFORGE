import React, { useState } from 'react';
import {
  Activity,
  AudioLines,
  Diamond,
  Eye,
  FlipHorizontal2,
  FlipVertical2,
  Gauge,
  Move,
  Palette,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useEditorStore, type InspectorTab } from '../store/editorStore';
import { COLOR_PRESETS } from '../engine/presets';
import { createDefaultColorGrade } from '../types/project';
import type {
  BlendMode,
  EasingType,
  KeyframeProperty,
  MaskShape,
  TextAnimationType,
} from '../types/project';

const INSPECTOR_TABS: Array<{ id: InspectorTab; label: string; icon: React.FC<{ className?: string }> }> = [
  { id: 'transform', label: 'Transform', icon: Move },
  { id: 'speed', label: 'Speed', icon: Gauge },
  { id: 'animation', label: 'Keyframes', icon: Sparkles },
  { id: 'color', label: 'Colour', icon: Palette },
  { id: 'audio', label: 'Audio', icon: AudioLines },
  { id: 'effects', label: 'FX / Text', icon: SlidersHorizontal },
];

const SliderRow: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  onChange: (v: number) => void;
  onKeyframe?: () => void;
  hasKeyframe?: boolean;
}> = React.memo(({ label, value, min, max, step = 1, suffix = '', onChange, onKeyframe, hasKeyframe }) => (
  <div className="space-y-1">
    <div className="flex items-center justify-between text-[11px]">
      <div className="flex items-center gap-1.5">
        {onKeyframe && (
          <button
            type="button"
            onClick={onKeyframe}
            aria-label={`Add keyframe for ${label}`}
            title={`Toggle keyframe for ${label} at playhead`}
            className={`rounded p-0.5 transition-colors ${
              hasKeyframe ? 'text-amber-400' : 'text-[#525E70] hover:text-amber-300'
            }`}
          >
            <Diamond className="h-3 w-3 fill-current" />
          </button>
        )}
        <span className="text-[#94A3B8]">{label}</span>
      </div>
      <span className="font-mono text-[11px] text-[#E2E8F0] tabular-nums">
        {Number(value.toFixed(step < 1 ? 2 : 0))}
        {suffix}
      </span>
    </div>
    <input
      type="range"
      aria-label={label}
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className="studio-slider w-full"
    />
  </div>
));
SliderRow.displayName = 'SliderRow';

interface RightInspectorProps {
  fullWidth?: boolean;
}

export const RightInspector: React.FC<RightInspectorProps> = React.memo(({ fullWidth = false }) => {
  const clips = useEditorStore((s) => s.project.clips);
  const selectedClipIds = useEditorStore((s) => s.selectedClipIds);
  // Quantized only while paused -> ZERO re-renders at 60Hz during playback
  const pausedPlayheadBucket = useEditorStore((s) => (s.isPlaying ? -1 : Math.round(s.playheadTime * 15)));
  const activeTab = useEditorStore((s) => s.activeInspectorTab);
  const compareBeforeAfter = useEditorStore((s) => s.compareBeforeAfter);
  const scopesPanelOpen = useEditorStore((s) => s.scopesPanelOpen);

  const setActiveTab = useEditorStore((s) => s.setActiveInspectorTab);
  const setCompareBeforeAfter = useEditorStore((s) => s.setCompareBeforeAfter);
  const setScopesPanelOpen = useEditorStore((s) => s.setScopesPanelOpen);
  const openEffectPreview = useEditorStore((s) => s.openEffectPreview);
  const updateClipTransform = useEditorStore((s) => s.updateClipTransform);
  const updateClipColor = useEditorStore((s) => s.updateClipColor);
  const applyColorPresetToClip = useEditorStore((s) => s.applyColorPresetToClip);
  const updateClipSpeed = useEditorStore((s) => s.updateClipSpeed);
  const freezeFrameAtPlayhead = useEditorStore((s) => s.freezeFrameAtPlayhead);
  const updateClipAudio = useEditorStore((s) => s.updateClipAudio);
  const updateClipText = useEditorStore((s) => s.updateClipText);
  const updateClipSticker = useEditorStore((s) => s.updateClipSticker);
  const updateClipEffect = useEditorStore((s) => s.updateClipEffect);
  const removeClipEffect = useEditorStore((s) => s.removeClipEffect);
  const setClipTransition = useEditorStore((s) => s.setClipTransition);
  const upsertKeyframe = useEditorStore((s) => s.upsertKeyframe);
  const updateKeyframe = useEditorStore((s) => s.updateKeyframe);
  const removeKeyframe = useEditorStore((s) => s.removeKeyframe);

  const [uniformScale, setUniformScale] = useState(true);
  const [kfProp, setKfProp] = useState<KeyframeProperty>('scaleX');
  const [kfEasing, setKfEasing] = useState<EasingType>('easeInOut');
  const [bezierPts, setBezierPts] = useState<[number, number, number, number]>([0.25, 0.1, 0.25, 1.0]);

  const clip = clips.find((c) => selectedClipIds.includes(c.id)) ?? null;
  const playheadTime = pausedPlayheadBucket >= 0 ? useEditorStore.getState().playheadTime : useEditorStore.getState().playheadTime;
  const localTime = clip ? Math.max(0, Math.min(clip.duration, playheadTime - clip.startTime)) : 0;

  const hasKfAtNow = (prop: KeyframeProperty) =>
    clip?.keyframes.some((k) => k.property === prop && Math.abs(k.time - localTime) < 0.08) ?? false;

  const getCurrentPropValue = (prop: KeyframeProperty): number => {
    if (!clip) return 0;
    switch (prop) {
      case 'x': return clip.transform.x;
      case 'y': return clip.transform.y;
      case 'scaleX': return clip.transform.scaleX;
      case 'scaleY': return clip.transform.scaleY;
      case 'rotation': return clip.transform.rotation;
      case 'opacity': return clip.transform.opacity;
      case 'volume': return clip.audio.volume;
      case 'exposure': return clip.color.exposure;
      case 'saturation': return clip.color.saturation;
    }
  };

  return (
    <aside
      aria-label="Clip properties inspector"
      className={`flex h-full w-full min-h-0 shrink-0 flex-col bg-[#10141B] ${
        fullWidth ? '' : 'border-l border-[#222834] md:w-[310px] lg:w-[324px]'
      }`}
    >
      {/* Inspector Tab Bar */}
      <div className="grid grid-cols-6 border-b border-[#222834] bg-[#0D1015]">
        {INSPECTOR_TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              title={tab.label}
              aria-label={`Inspector ${tab.label}`}
              className={`flex flex-col items-center justify-center gap-0.5 px-0.5 py-2 text-[9px] font-medium transition-colors ${
                active
                  ? 'border-b-2 border-amber-500 bg-[#141923] text-amber-400'
                  : 'text-[#8692A6] hover:text-white'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span className="whitespace-nowrap">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {!clip ? (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <p className="text-xs font-semibold text-[#CBD5E1]">No Clip Selected</p>
          <p className="mt-1.5 text-[11px] leading-relaxed text-[#7C8798]">
            Select any video, audio, text, or overlay clip on the timeline to inspect and keyframe its properties.
          </p>
        </div>
      ) : (
        <div className="flex-1 space-y-4 overflow-y-auto p-3">
          {/* Active Clip Header */}
          <div className="flex items-center justify-between border-b border-[#1E2430] pb-2">
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-white">{clip.name}</div>
              <div className="text-[10px] text-[#7C8798] font-mono tabular-nums">
                {clip.kind} · {clip.startTime.toFixed(2)}s – {(clip.startTime + clip.duration).toFixed(2)}s
              </div>
            </div>
            <span className="font-mono text-[10px] text-amber-400 tabular-nums">
              {clip.duration.toFixed(2)}s
            </span>
          </div>

          {activeTab === 'transform' && (
            <div className="space-y-3.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[#CBD5E1]">Position & Scale</span>
                <label className="flex items-center gap-1 text-[10px] text-[#94A3B8]">
                  <input
                    type="checkbox"
                    checked={uniformScale}
                    onChange={(e) => setUniformScale(e.target.checked)}
                    className="accent-amber-500"
                  />
                  <span>Uniform</span>
                </label>
              </div>

              <SliderRow
                label="Position X"
                value={clip.transform.x}
                min={-960}
                max={960}
                suffix="px"
                hasKeyframe={hasKfAtNow('x')}
                onKeyframe={() => upsertKeyframe(clip.id, 'x', localTime, clip.transform.x)}
                onChange={(v) => updateClipTransform(clip.id, { x: v })}
              />
              <SliderRow
                label="Position Y"
                value={clip.transform.y}
                min={-540}
                max={540}
                suffix="px"
                hasKeyframe={hasKfAtNow('y')}
                onKeyframe={() => upsertKeyframe(clip.id, 'y', localTime, clip.transform.y)}
                onChange={(v) => updateClipTransform(clip.id, { y: v })}
              />
              <SliderRow
                label="Scale X"
                value={Math.round(clip.transform.scaleX * 100)}
                min={10}
                max={300}
                suffix="%"
                hasKeyframe={hasKfAtNow('scaleX')}
                onKeyframe={() => upsertKeyframe(clip.id, 'scaleX', localTime, clip.transform.scaleX)}
                onChange={(v) =>
                  updateClipTransform(
                    clip.id,
                    uniformScale ? { scaleX: v / 100, scaleY: v / 100 } : { scaleX: v / 100 }
                  )
                }
              />
              {!uniformScale && (
                <SliderRow
                  label="Scale Y"
                  value={Math.round(clip.transform.scaleY * 100)}
                  min={10}
                  max={300}
                  suffix="%"
                  hasKeyframe={hasKfAtNow('scaleY')}
                  onKeyframe={() => upsertKeyframe(clip.id, 'scaleY', localTime, clip.transform.scaleY)}
                  onChange={(v) => updateClipTransform(clip.id, { scaleY: v / 100 })}
                />
              )}
              <SliderRow
                label="Rotation"
                value={clip.transform.rotation}
                min={-180}
                max={180}
                suffix="°"
                hasKeyframe={hasKfAtNow('rotation')}
                onKeyframe={() => upsertKeyframe(clip.id, 'rotation', localTime, clip.transform.rotation)}
                onChange={(v) => updateClipTransform(clip.id, { rotation: v })}
              />
              <SliderRow
                label="Opacity"
                value={Math.round(clip.transform.opacity * 100)}
                min={0}
                max={100}
                suffix="%"
                hasKeyframe={hasKfAtNow('opacity')}
                onKeyframe={() => upsertKeyframe(clip.id, 'opacity', localTime, clip.transform.opacity)}
                onChange={(v) => updateClipTransform(clip.id, { opacity: v / 100 })}
              />

              {/* Fit / Fill / Flip */}
              <div className="space-y-2 border-t border-[#1E2430] pt-3">
                <div className="text-[11px] font-semibold text-[#CBD5E1]">Framing & Flip</div>
                <div className="grid grid-cols-3 gap-1">
                  {(['contain', 'cover', 'fill'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => updateClipTransform(clip.id, { fitMode: mode })}
                      className={`rounded py-1 text-[11px] font-medium capitalize ${
                        clip.transform.fitMode === mode
                          ? 'bg-amber-500 text-[#0B0D10]'
                          : 'bg-[#171C26] text-[#94A3B8] hover:text-white'
                      }`}
                    >
                      {mode === 'contain' ? 'Fit' : mode === 'cover' ? 'Fill' : 'Stretch'}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => updateClipTransform(clip.id, { flipH: !clip.transform.flipH })}
                    className={`flex items-center justify-center gap-1.5 rounded border py-1.5 text-[11px] font-medium ${
                      clip.transform.flipH
                        ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                        : 'border-[#252C38] bg-[#141821] text-[#CBD5E1]'
                    }`}
                  >
                    <FlipHorizontal2 className="h-3.5 w-3.5" />
                    <span>Flip H</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => updateClipTransform(clip.id, { flipV: !clip.transform.flipV })}
                    className={`flex items-center justify-center gap-1.5 rounded border py-1.5 text-[11px] font-medium ${
                      clip.transform.flipV
                        ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                        : 'border-[#252C38] bg-[#141821] text-[#CBD5E1]'
                    }`}
                  >
                    <FlipVertical2 className="h-3.5 w-3.5" />
                    <span>Flip V</span>
                  </button>
                </div>
              </div>

              {/* Crop */}
              <div className="space-y-2 border-t border-[#1E2430] pt-3">
                <div className="text-[11px] font-semibold text-[#CBD5E1]">Crop</div>
                <SliderRow label="Top" value={Math.round(clip.transform.cropTop * 100)} min={0} max={45} suffix="%" onChange={(v) => updateClipTransform(clip.id, { cropTop: v / 100 })} />
                <SliderRow label="Bottom" value={Math.round(clip.transform.cropBottom * 100)} min={0} max={45} suffix="%" onChange={(v) => updateClipTransform(clip.id, { cropBottom: v / 100 })} />
                <SliderRow label="Left" value={Math.round(clip.transform.cropLeft * 100)} min={0} max={45} suffix="%" onChange={(v) => updateClipTransform(clip.id, { cropLeft: v / 100 })} />
                <SliderRow label="Right" value={Math.round(clip.transform.cropRight * 100)} min={0} max={45} suffix="%" onChange={(v) => updateClipTransform(clip.id, { cropRight: v / 100 })} />
              </div>

              {/* Mask & Blend */}
              <div className="grid grid-cols-2 gap-2 border-t border-[#1E2430] pt-3 text-[11px]">
                <label className="space-y-1 text-[#94A3B8]">
                  <span>Mask</span>
                  <select
                    value={clip.transform.mask}
                    onChange={(e) => updateClipTransform(clip.id, { mask: e.target.value as MaskShape })}
                    className="w-full rounded border border-[#252C38] bg-[#141821] px-2 py-1 text-white"
                  >
                    <option value="none">None</option>
                    <option value="circle">Circle</option>
                    <option value="rounded">Rounded</option>
                    <option value="cinema235">Cinema 2.35:1</option>
                    <option value="split">Half Split</option>
                  </select>
                </label>
                <label className="space-y-1 text-[#94A3B8]">
                  <span>Blend Mode</span>
                  <select
                    value={clip.transform.blendMode}
                    onChange={(e) => updateClipTransform(clip.id, { blendMode: e.target.value as BlendMode })}
                    className="w-full rounded border border-[#252C38] bg-[#141821] px-2 py-1 text-white"
                  >
                    <option value="normal">Normal</option>
                    <option value="screen">Screen</option>
                    <option value="multiply">Multiply</option>
                    <option value="overlay">Overlay</option>
                    <option value="lighten">Lighten</option>
                    <option value="darken">Darken</option>
                  </select>
                </label>
              </div>
            </div>
          )}

          {activeTab === 'speed' && (
            <div className="space-y-3.5">
              <SliderRow
                label="Playback Speed"
                value={clip.speed.rate}
                min={0.25}
                max={4.0}
                step={0.05}
                suffix="×"
                onChange={(v) => updateClipSpeed(clip.id, { rate: v })}
              />

              <div className="grid grid-cols-4 gap-1">
                {[0.5, 1, 1.5, 2].map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    onClick={() => updateClipSpeed(clip.id, { rate })}
                    className={`rounded py-1 font-mono text-[11px] tabular-nums ${
                      Math.abs(clip.speed.rate - rate) < 0.02
                        ? 'bg-amber-500 font-semibold text-[#0B0D10]'
                        : 'bg-[#171C26] text-[#CBD5E1] hover:text-white'
                    }`}
                  >
                    {rate}×
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => updateClipSpeed(clip.id, { reverse: !clip.speed.reverse })}
                  className={`rounded border py-2 text-xs font-medium ${
                    clip.speed.reverse
                      ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                      : 'border-[#252C38] bg-[#141821] text-[#CBD5E1]'
                  }`}
                >
                  {clip.speed.reverse ? 'Reverse: ON' : 'Reverse Clip'}
                </button>
                <button
                  type="button"
                  onClick={() => freezeFrameAtPlayhead(clip.id)}
                  className={`rounded border py-2 text-xs font-medium ${
                    clip.speed.freezeFrameAt !== null
                      ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                      : 'border-[#252C38] bg-[#141821] text-[#CBD5E1]'
                  }`}
                >
                  {clip.speed.freezeFrameAt !== null ? 'Unfreeze Frame' : 'Freeze Frame'}
                </button>
              </div>

              <div className="space-y-1.5 border-t border-[#1E2430] pt-3">
                <span className="text-[11px] font-semibold text-[#CBD5E1]">Speed Ramp Curve</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {([
                    { id: 'none', label: 'Constant' },
                    { id: 'hero_slow', label: 'Hero Slow-Mo' },
                    { id: 'ramp_in', label: 'Ramp In' },
                    { id: 'ramp_out', label: 'Ramp Out' },
                    { id: 'pulse', label: 'Beat Pulse' },
                  ] as const).map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => updateClipSpeed(clip.id, { rampPreset: r.id })}
                      className={`rounded border px-2 py-1.5 text-[11px] font-medium ${
                        clip.speed.rampPreset === r.id
                          ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                          : 'border-[#252C38] bg-[#141821] text-[#94A3B8] hover:text-white'
                      }`}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'animation' && (
            <div className="space-y-3.5">
              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-[#CBD5E1]">Add Keyframe at {localTime.toFixed(2)}s</div>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <label className="space-y-1 text-[#94A3B8]">
                    <span>Property</span>
                    <select
                      value={kfProp}
                      onChange={(e) => setKfProp(e.target.value as KeyframeProperty)}
                      className="w-full rounded border border-[#252C38] bg-[#141821] px-2 py-1 text-white"
                    >
                      <option value="x">Position X</option>
                      <option value="y">Position Y</option>
                      <option value="scaleX">Scale X</option>
                      <option value="scaleY">Scale Y</option>
                      <option value="rotation">Rotation</option>
                      <option value="opacity">Opacity</option>
                      <option value="volume">Volume</option>
                      <option value="exposure">Exposure</option>
                      <option value="saturation">Saturation</option>
                    </select>
                  </label>
                  <label className="space-y-1 text-[#94A3B8]">
                    <span>Easing</span>
                    <select
                      value={kfEasing}
                      onChange={(e) => setKfEasing(e.target.value as EasingType)}
                      className="w-full rounded border border-[#252C38] bg-[#141821] px-2 py-1 text-white"
                    >
                      <option value="linear">Linear</option>
                      <option value="easeIn">Ease In</option>
                      <option value="easeOut">Ease Out</option>
                      <option value="easeInOut">Ease In/Out</option>
                      <option value="bezier">Custom Bezier</option>
                    </select>
                  </label>
                </div>

                {/* Interactive Visual Animation Curve Preview */}
                <div className="rounded border border-[#222834] bg-[#0B0D10] p-2">
                  <svg viewBox="0 0 120 80" className="h-24 w-full">
                    <line x1="10" y1="70" x2="110" y2="70" stroke="#222834" strokeWidth="1" />
                    <line x1="10" y1="10" x2="10" y2="70" stroke="#222834" strokeWidth="1" />
                    <line x1="10" y1="70" x2="110" y2="10" stroke="#1E293B" strokeDasharray="3 3" strokeWidth="1" />
                    {(() => {
                      const [x1, y1, x2, y2] =
                        kfEasing === 'linear'
                          ? [0, 0, 1, 1]
                          : kfEasing === 'easeIn'
                            ? [0.42, 0, 1, 1]
                            : kfEasing === 'easeOut'
                              ? [0, 0, 0.58, 1]
                              : kfEasing === 'easeInOut'
                                ? [0.42, 0, 0.58, 1]
                                : bezierPts;
                      const cx1 = 10 + x1 * 100;
                      const cy1 = 70 - y1 * 60;
                      const cx2 = 10 + x2 * 100;
                      const cy2 = 70 - y2 * 60;
                      return (
                        <>
                          <line x1="10" y1="70" x2={cx1} y2={cy1} stroke="#475569" strokeWidth="1" />
                          <line x1="110" y1="10" x2={cx2} y2={cy2} stroke="#475569" strokeWidth="1" />
                          <path
                            d={`M 10 70 C ${cx1} ${cy1}, ${cx2} ${cy2}, 110 10`}
                            fill="none"
                            stroke="#F59E0B"
                            strokeWidth="2.2"
                          />
                          <circle cx={cx1} cy={cy1} r="3.2" fill="#F59E0B" />
                          <circle cx={cx2} cy={cy2} r="3.2" fill="#38BDF8" />
                        </>
                      );
                    })()}
                  </svg>
                  {kfEasing === 'bezier' && (
                    <div className="mt-1.5 grid grid-cols-2 gap-2 text-[10px]">
                      <SliderRow label="P1 X" value={bezierPts[0]} min={0} max={1} step={0.05} onChange={(v) => setBezierPts([v, bezierPts[1], bezierPts[2], bezierPts[3]])} />
                      <SliderRow label="P1 Y" value={bezierPts[1]} min={0} max={1} step={0.05} onChange={(v) => setBezierPts([bezierPts[0], v, bezierPts[2], bezierPts[3]])} />
                      <SliderRow label="P2 X" value={bezierPts[2]} min={0} max={1} step={0.05} onChange={(v) => setBezierPts([bezierPts[0], bezierPts[1], v, bezierPts[3]])} />
                      <SliderRow label="P2 Y" value={bezierPts[3]} min={0} max={1} step={0.05} onChange={(v) => setBezierPts([bezierPts[0], bezierPts[1], bezierPts[2], v])} />
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() =>
                    upsertKeyframe(
                      clip.id,
                      kfProp,
                      localTime,
                      getCurrentPropValue(kfProp),
                      kfEasing,
                      bezierPts
                    )
                  }
                  className="flex w-full items-center justify-center gap-1.5 rounded bg-amber-500 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-amber-400"
                >
                  <Diamond className="h-3.5 w-3.5 fill-current" />
                  <span>Add Keyframe ({kfProp})</span>
                </button>
              </div>

              {/* Active Keyframes List */}
              <div className="space-y-1.5 border-t border-[#1E2430] pt-3">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-[#CBD5E1]">Active Keyframes</span>
                  <span className="font-mono text-[#7C8798] tabular-nums">{clip.keyframes.length}</span>
                </div>
                {clip.keyframes.length === 0 ? (
                  <p className="text-[11px] text-[#7C8798]">
                    No keyframes yet. Move the playhead and click Add Keyframe to animate smoothly.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {[...clip.keyframes]
                      .sort((a, b) => a.time - b.time)
                      .map((kf) => (
                        <div
                          key={kf.id}
                          className="flex items-center justify-between gap-2 rounded border border-[#222834] bg-[#141821] px-2 py-1.5 text-[11px]"
                        >
                          <div className="min-w-0">
                            <div className="font-medium text-white">
                              {kf.property}{' '}
                              <span className="font-mono text-amber-400 tabular-nums">@ {kf.time.toFixed(2)}s</span>
                            </div>
                            <div className="flex items-center gap-2 text-[10px] text-[#7C8798]">
                              <span>val: {kf.value.toFixed(2)}</span>
                              <span>·</span>
                              <select
                                aria-label="Keyframe easing"
                                value={kf.easing}
                                onChange={(e) =>
                                  updateKeyframe(clip.id, kf.id, { easing: e.target.value as EasingType })
                                }
                                className="bg-transparent text-[#CBD5E1] outline-none"
                              >
                                <option value="linear">linear</option>
                                <option value="easeIn">easeIn</option>
                                <option value="easeOut">easeOut</option>
                                <option value="easeInOut">easeInOut</option>
                                <option value="bezier">bezier</option>
                              </select>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => removeKeyframe(clip.id, kf.id)}
                            aria-label={`Remove ${kf.property} keyframe`}
                            className="rounded p-1 text-[#7C8798] hover:text-red-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'color' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setScopesPanelOpen(!scopesPanelOpen)}
                  className={`flex items-center justify-center gap-1 rounded border py-1.5 text-[11px] font-medium ${
                    scopesPanelOpen
                      ? 'border-emerald-500 bg-emerald-500/15 text-emerald-300'
                      : 'border-[#252C38] bg-[#141821] text-[#CBD5E1] hover:text-white'
                  }`}
                >
                  <Activity className="h-3 w-3" />
                  <span>{scopesPanelOpen ? 'Scopes: ON' : 'Video Scopes'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => openEffectPreview('color_adjust:manual_grade')}
                  className="flex items-center justify-center gap-1 rounded border border-[#252C38] bg-[#141821] py-1.5 text-[11px] font-medium text-amber-300 hover:border-amber-500/50"
                >
                  <Eye className="h-3 w-3" />
                  <span>Preview Lab</span>
                </button>
              </div>

              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setCompareBeforeAfter(!compareBeforeAfter)}
                  className={`flex-1 rounded border py-1 text-[11px] font-medium ${
                    compareBeforeAfter
                      ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                      : 'border-[#252C38] bg-[#141821] text-[#CBD5E1]'
                  }`}
                >
                  {compareBeforeAfter ? 'Before/After: ON' : 'Compare Before/After'}
                </button>
                <button
                  type="button"
                  onClick={() => updateClipColor(clip.id, createDefaultColorGrade())}
                  title="Reset colour grade"
                  className="flex items-center gap-1 rounded border border-[#252C38] bg-[#141821] px-2 py-1 text-[11px] text-[#94A3B8] hover:text-white"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Reset</span>
                </button>
              </div>

              <label className="block space-y-1 text-[11px] text-[#94A3B8]">
                <span>Look Preset</span>
                <select
                  value={clip.color.presetId || 'neutral'}
                  onChange={(e) => applyColorPresetToClip(clip.id, e.target.value)}
                  className="w-full rounded border border-[#252C38] bg-[#141821] px-2 py-1.5 text-xs text-white"
                >
                  {COLOR_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>

              <SliderRow
                label="Exposure"
                value={clip.color.exposure}
                min={-100}
                max={100}
                hasKeyframe={hasKfAtNow('exposure')}
                onKeyframe={() => upsertKeyframe(clip.id, 'exposure', localTime, clip.color.exposure)}
                onChange={(v) => updateClipColor(clip.id, { exposure: v })}
              />
              <SliderRow label="Brightness" value={clip.color.brightness} min={-100} max={100} onChange={(v) => updateClipColor(clip.id, { brightness: v })} />
              <SliderRow label="Contrast" value={clip.color.contrast} min={-100} max={100} onChange={(v) => updateClipColor(clip.id, { contrast: v })} />
              <SliderRow
                label="Saturation"
                value={clip.color.saturation}
                min={-100}
                max={100}
                hasKeyframe={hasKfAtNow('saturation')}
                onKeyframe={() => upsertKeyframe(clip.id, 'saturation', localTime, clip.color.saturation)}
                onChange={(v) => updateClipColor(clip.id, { saturation: v })}
              />
              <SliderRow label="Temperature" value={clip.color.temperature} min={-100} max={100} onChange={(v) => updateClipColor(clip.id, { temperature: v })} />
              <SliderRow label="Tint" value={clip.color.tint} min={-100} max={100} onChange={(v) => updateClipColor(clip.id, { tint: v })} />
              <SliderRow label="Highlights" value={clip.color.highlights} min={-100} max={100} onChange={(v) => updateClipColor(clip.id, { highlights: v })} />
              <SliderRow label="Shadows" value={clip.color.shadows} min={-100} max={100} onChange={(v) => updateClipColor(clip.id, { shadows: v })} />
              <SliderRow label="Whites" value={clip.color.whites} min={-100} max={100} onChange={(v) => updateClipColor(clip.id, { whites: v })} />
              <SliderRow label="Blacks" value={clip.color.blacks} min={-100} max={100} onChange={(v) => updateClipColor(clip.id, { blacks: v })} />
              <SliderRow label="Sharpness" value={clip.color.sharpness} min={0} max={100} onChange={(v) => updateClipColor(clip.id, { sharpness: v })} />
              <SliderRow label="Fade" value={clip.color.fade} min={0} max={100} onChange={(v) => updateClipColor(clip.id, { fade: v })} />
              <SliderRow label="Vignette" value={clip.color.vignette} min={0} max={100} onChange={(v) => updateClipColor(clip.id, { vignette: v })} />
              <SliderRow label="HSL Hue Shift" value={clip.color.hueShift} min={-180} max={180} suffix="°" onChange={(v) => updateClipColor(clip.id, { hueShift: v })} />

              <div className="space-y-2 border-t border-[#1E2430] pt-3">
                <div className="text-[11px] font-semibold text-[#CBD5E1]">RGB Channel Balance</div>
                <SliderRow label="Red Balance" value={clip.color.rgbR} min={-50} max={50} onChange={(v) => updateClipColor(clip.id, { rgbR: v })} />
                <SliderRow label="Green Balance" value={clip.color.rgbG} min={-50} max={50} onChange={(v) => updateClipColor(clip.id, { rgbG: v })} />
                <SliderRow label="Blue Balance" value={clip.color.rgbB} min={-50} max={50} onChange={(v) => updateClipColor(clip.id, { rgbB: v })} />
              </div>
            </div>
          )}

          {activeTab === 'audio' && (
            <div className="space-y-3.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[#CBD5E1]">Clip Audio</span>
                <button
                  type="button"
                  onClick={() => updateClipAudio(clip.id, { muted: !clip.audio.muted })}
                  className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                    clip.audio.muted ? 'bg-red-500/20 text-red-400' : 'bg-[#1A202C] text-[#CBD5E1]'
                  }`}
                >
                  {clip.audio.muted ? 'Muted' : 'Active'}
                </button>
              </div>

              <SliderRow
                label="Volume"
                value={Math.round(clip.audio.volume * 100)}
                min={0}
                max={200}
                suffix="%"
                hasKeyframe={hasKfAtNow('volume')}
                onKeyframe={() => upsertKeyframe(clip.id, 'volume', localTime, clip.audio.volume)}
                onChange={(v) => updateClipAudio(clip.id, { volume: v / 100 })}
              />
              <SliderRow label="Fade In" value={clip.audio.fadeIn} min={0} max={5} step={0.1} suffix="s" onChange={(v) => updateClipAudio(clip.id, { fadeIn: v })} />
              <SliderRow label="Fade Out" value={clip.audio.fadeOut} min={0} max={5} step={0.1} suffix="s" onChange={(v) => updateClipAudio(clip.id, { fadeOut: v })} />

              <div className="space-y-2 border-t border-[#1E2430] pt-3">
                <div className="text-[11px] font-semibold text-[#CBD5E1]">3-Band Equalizer</div>
                <SliderRow label="Low (Bass)" value={clip.audio.eqLow} min={-12} max={12} suffix=" dB" onChange={(v) => updateClipAudio(clip.id, { eqLow: v })} />
                <SliderRow label="Mid (Voice)" value={clip.audio.eqMid} min={-12} max={12} suffix=" dB" onChange={(v) => updateClipAudio(clip.id, { eqMid: v })} />
                <SliderRow label="High (Treble)" value={clip.audio.eqHigh} min={-12} max={12} suffix=" dB" onChange={(v) => updateClipAudio(clip.id, { eqHigh: v })} />
              </div>

              <SliderRow label="Noise Reduction" value={clip.audio.noiseReduction} min={0} max={100} suffix="%" onChange={(v) => updateClipAudio(clip.id, { noiseReduction: v })} />

              <label className="block space-y-1 text-[11px] text-[#94A3B8]">
                <span>Audio Preset</span>
                <select
                  value={clip.audio.audioEffect}
                  onChange={(e) =>
                    updateClipAudio(clip.id, {
                      audioEffect: e.target.value as 'none' | 'studio_voice' | 'cinema_reverb' | 'radio' | 'bass_boost',
                    })
                  }
                  className="w-full rounded border border-[#252C38] bg-[#141821] px-2 py-1.5 text-xs text-white"
                >
                  <option value="none">None</option>
                  <option value="studio_voice">Studio Voice Clarity</option>
                  <option value="cinema_reverb">Cinema Hall Reverb</option>
                  <option value="radio">Broadcast Radio</option>
                  <option value="bass_boost">Sub Bass Boost</option>
                </select>
              </label>

              <button
                type="button"
                onClick={() =>
                  openEffectPreview(
                    `audio:${clip.audio.audioEffect === 'none' ? 'studio_voice' : clip.audio.audioEffect}`
                  )
                }
                className="flex w-full items-center justify-center gap-1.5 rounded border border-[#252C38] bg-[#141821] py-1.5 text-[11px] font-medium text-amber-300 hover:border-amber-500/50"
              >
                <Eye className="h-3.5 w-3.5" />
                <span>Audition Audio Effect Preview</span>
              </button>
            </div>
          )}

          {activeTab === 'effects' && (
            <div className="space-y-4">
              {/* Text Properties when a Text clip is selected */}
              {clip.kind === 'text' && clip.text && (
                <div className="space-y-3 border-b border-[#1E2430] pb-4">
                  <div className="text-[11px] font-semibold text-amber-400">Typography Editor</div>
                  <textarea
                    rows={3}
                    aria-label="Text layer content"
                    value={clip.text.content}
                    onChange={(e) => updateClipText(clip.id, { content: e.target.value })}
                    className="w-full rounded border border-[#252C38] bg-[#0B0D10] p-2 text-xs text-white outline-none focus:border-amber-500"
                  />
                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <label className="space-y-1 text-[#94A3B8]">
                      <span>Font</span>
                      <select
                        value={clip.text.fontFamily}
                        onChange={(e) => updateClipText(clip.id, { fontFamily: e.target.value })}
                        className="w-full rounded border border-[#252C38] bg-[#141821] px-1.5 py-1 text-white"
                      >
                        <option value="Plus Jakarta Sans">Plus Jakarta Sans</option>
                        <option value="JetBrains Mono">JetBrains Mono</option>
                        <option value="Georgia">Georgia Serif</option>
                        <option value="Impact">Impact Display</option>
                      </select>
                    </label>
                    <label className="space-y-1 text-[#94A3B8]">
                      <span>Animation</span>
                      <select
                        value={clip.text.animation}
                        onChange={(e) =>
                          updateClipText(clip.id, { animation: e.target.value as TextAnimationType })
                        }
                        className="w-full rounded border border-[#252C38] bg-[#141821] px-1.5 py-1 text-white"
                      >
                        <option value="fade_up">Fade Up</option>
                        <option value="kinetic_pop">Kinetic Pop</option>
                        <option value="cinematic_reveal">Cinematic Reveal</option>
                        <option value="typewriter">Typewriter</option>
                        <option value="glitch_in">Glitch In</option>
                        <option value="slide_left">Slide Left</option>
                        <option value="zoom_punch">Zoom Punch</option>
                        <option value="credits_crawl">Credits Crawl</option>
                        <option value="none">None</option>
                      </select>
                    </label>
                  </div>
                  <SliderRow label="Font Size" value={clip.text.fontSize} min={14} max={140} suffix="px" onChange={(v) => updateClipText(clip.id, { fontSize: v })} />
                  <SliderRow label="Letter Spacing" value={clip.text.letterSpacing} min={-2} max={24} suffix="px" onChange={(v) => updateClipText(clip.id, { letterSpacing: v })} />
                  <SliderRow label="Stroke Width" value={clip.text.strokeWidth} min={0} max={14} suffix="px" onChange={(v) => updateClipText(clip.id, { strokeWidth: v })} />
                  <SliderRow label="Box Opacity" value={Math.round(clip.text.backgroundOpacity * 100)} min={0} max={100} suffix="%" onChange={(v) => updateClipText(clip.id, { backgroundOpacity: v / 100 })} />
                  <div className="grid grid-cols-3 gap-2 text-[10px] text-[#94A3B8]">
                    <label className="flex flex-col gap-1">
                      <span>Text</span>
                      <input type="color" value={clip.text.color} onChange={(e) => updateClipText(clip.id, { color: e.target.value })} className="h-7 w-full rounded bg-transparent" />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span>Stroke</span>
                      <input type="color" value={clip.text.strokeColor} onChange={(e) => updateClipText(clip.id, { strokeColor: e.target.value })} className="h-7 w-full rounded bg-transparent" />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span>Backdrop</span>
                      <input type="color" value={clip.text.backgroundColor} onChange={(e) => updateClipText(clip.id, { backgroundColor: e.target.value })} className="h-7 w-full rounded bg-transparent" />
                    </label>
                  </div>
                </div>
              )}

              {/* Sticker Properties when a Sticker clip is selected */}
              {clip.kind === 'sticker' && clip.sticker && (
                <div className="space-y-2.5 border-b border-[#1E2430] pb-4">
                  <div className="text-[11px] font-semibold text-amber-400">Graphic Overlay</div>
                  <input
                    type="text"
                    aria-label="Overlay label"
                    value={clip.sticker.label}
                    onChange={(e) => updateClipSticker(clip.id, { label: e.target.value })}
                    className="w-full rounded border border-[#252C38] bg-[#0B0D10] px-2 py-1.5 text-xs text-white"
                  />
                  <div className="grid grid-cols-2 gap-2 text-[10px] text-[#94A3B8]">
                    <label className="flex flex-col gap-1">
                      <span>Primary</span>
                      <input type="color" value={clip.sticker.primaryColor} onChange={(e) => updateClipSticker(clip.id, { primaryColor: e.target.value })} className="h-7 w-full" />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span>Secondary</span>
                      <input type="color" value={clip.sticker.secondaryColor} onChange={(e) => updateClipSticker(clip.id, { secondaryColor: e.target.value })} className="h-7 w-full" />
                    </label>
                  </div>
                </div>
              )}

              {/* Active Transitions */}
              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-[#CBD5E1]">Transitions</div>
                {(['in', 'out'] as const).map((edge) => {
                  const tr = edge === 'in' ? clip.transitionIn : clip.transitionOut;
                  return (
                    <div key={edge} className="rounded border border-[#222834] bg-[#141821] p-2 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-medium text-[#CBD5E1]">
                          {edge === 'in' ? 'Transition In' : 'Transition Out'}:{' '}
                          <span className="text-amber-400">{tr ? tr.type : 'None'}</span>
                        </span>
                        {tr && (
                          <button
                            type="button"
                            onClick={() => setClipTransition(clip.id, edge, null)}
                            aria-label={`Remove transition ${edge}`}
                            className="text-[#7C8798] hover:text-red-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      {tr && (
                        <div className="mt-2">
                          <SliderRow
                            label="Duration"
                            value={tr.duration}
                            min={0.15}
                            max={2.5}
                            step={0.05}
                            suffix="s"
                            onChange={(v) => setClipTransition(clip.id, edge, { ...tr, duration: v })}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Active Effects */}
              <div className="space-y-2 border-t border-[#1E2430] pt-3">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-[#CBD5E1]">Applied Effects</span>
                  <span className="font-mono text-[#7C8798] tabular-nums">{clip.effects.length}</span>
                </div>
                {clip.effects.length === 0 ? (
                  <p className="text-[11px] text-[#7C8798]">
                    Open the Effects tab on the left to stack cinematic, motion, stylised, or lighting effects.
                  </p>
                ) : (
                  clip.effects.map((fx) => (
                    <div key={fx.id} className="rounded border border-[#222834] bg-[#141821] p-2 space-y-2">
                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-1.5 text-xs font-medium text-white">
                          <input
                            type="checkbox"
                            checked={fx.enabled}
                            onChange={(e) => updateClipEffect(clip.id, fx.id, { enabled: e.target.checked })}
                            className="accent-amber-500"
                          />
                          <span>{fx.label}</span>
                        </label>
                        <button
                          type="button"
                          onClick={() => removeClipEffect(clip.id, fx.id)}
                          aria-label={`Remove ${fx.label}`}
                          className="text-[#7C8798] hover:text-red-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <SliderRow
                        label="Intensity"
                        value={fx.intensity}
                        min={0}
                        max={100}
                        suffix="%"
                        onChange={(v) => updateClipEffect(clip.id, fx.id, { intensity: v })}
                      />
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  );
});
RightInspector.displayName = 'RightInspector';
