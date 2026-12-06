import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Clipboard,
  Copy,
  CopyPlus,
  Eye,
  EyeOff,
  Group,
  Lock,
  Magnet,
  Plus,
  Scissors,
  Trash2,
  Ungroup,
  Unlock,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useEditorStore } from '../store/editorStore';
import { computeProjectDuration, findSnapTime, secondsToTimecode } from '../engine/timebase';
import type { TimelineClip, TimelineTrack } from '../types/project';

const CLIP_COLORS: Record<TimelineClip['kind'], string> = {
  video: 'bg-[#1D3557] border-[#3B82F6]/60',
  audio: 'bg-[#14433B] border-[#10B981]/60',
  image: 'bg-[#3B2E58] border-[#A78BFA]/60',
  text: 'bg-[#4C3210] border-[#F59E0B]/70',
  caption: 'bg-[#4A3728] border-[#F59E0B]/60',
  sticker: 'bg-[#4A1D4B] border-[#EC4899]/60',
  effect: 'bg-[#293040] border-[#94A3B8]/60',
};

// Collapse 140 individual SVG <rect> elements per clip into 1 cached <path> (140x fewer DOM nodes, identical look)
const waveformPathCache = new WeakMap<number[], string>();
function getWaveformPath(waveform: number[]): string {
  const cached = waveformPathCache.get(waveform);
  if (cached !== undefined) return cached;
  let d = '';
  for (let i = 0; i < waveform.length; i++) {
    const h = Math.max(1.5, waveform[i] * 22);
    const y = (24 - h).toFixed(2);
    d += `M${i} ${y}h0.72v${h.toFixed(2)}h-0.72z`;
  }
  waveformPathCache.set(waveform, d);
  return d;
}

// GPU-composited playhead needle updated via direct store subscription -> 0 React re-renders during playback
const TimelinePlayhead: React.FC<{
  zoomPxPerSec: number;
  rulerRef: React.RefObject<HTMLDivElement | null>;
}> = React.memo(({ zoomPxPerSec, rulerRef }) => {
  const needleRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const applyPos = (time: number) => {
      if (needleRef.current) {
        needleRef.current.style.transform = `translate3d(${time * zoomPxPerSec}px, 0, 0)`;
      }
      if (rulerRef.current) {
        const rounded = String(Math.round(time));
        if (rulerRef.current.getAttribute('aria-valuenow') !== rounded) {
          rulerRef.current.setAttribute('aria-valuenow', rounded);
        }
      }
    };

    applyPos(useEditorStore.getState().playheadTime);
    let lastTime = useEditorStore.getState().playheadTime;
    return useEditorStore.subscribe((state) => {
      if (state.playheadTime !== lastTime) {
        lastTime = state.playheadTime;
        applyPos(state.playheadTime);
      }
    });
  }, [zoomPxPerSec, rulerRef]);

  return (
    <div
      ref={needleRef}
      style={{
        left: 0,
        transform: `translate3d(${useEditorStore.getState().playheadTime * zoomPxPerSec}px, 0, 0)`,
        willChange: 'transform',
      }}
      className="pointer-events-none absolute top-0 bottom-0 z-30 w-0.5 bg-amber-400"
    >
      <div className="h-3 w-3 -translate-x-[5px] rounded-b-sm bg-amber-400" />
    </div>
  );
});
TimelinePlayhead.displayName = 'TimelinePlayhead';

interface TimelineClipCardProps {
  clip: TimelineClip;
  trackHeight: number;
  zoomPxPerSec: number;
  isSelected: boolean;
  waveform?: number[];
  onDragStart: (e: React.PointerEvent, clip: TimelineClip) => void;
  onSelect: (clipId: string, shiftKey: boolean) => void;
  onTrimStart: (e: React.PointerEvent, clip: TimelineClip, edge: 'left' | 'right') => void;
}

const TimelineClipCard: React.FC<TimelineClipCardProps> = React.memo(
  ({ clip, trackHeight, zoomPxPerSec, isSelected, waveform, onDragStart, onSelect, onTrimStart }) => {
    const leftPx = clip.startTime * zoomPxPerSec;
    const widthPx = Math.max(26, clip.duration * zoomPxPerSec);
    const waveformPath =
      waveform && waveform.length > 0 && (clip.kind === 'audio' || clip.kind === 'video')
        ? getWaveformPath(waveform)
        : null;

    return (
      <div
        data-testid={`timeline-clip-${clip.id}`}
        onPointerDown={(e) => onDragStart(e, clip)}
        onClick={(e) => {
          e.stopPropagation();
          onSelect(clip.id, e.shiftKey);
        }}
        style={{
          left: leftPx,
          width: widthPx,
          top: 4,
          height: trackHeight - 8,
        }}
        className={`group absolute flex select-none flex-col justify-between overflow-hidden rounded border px-1.5 py-1 text-[10px] cursor-grab active:cursor-grabbing ${
          CLIP_COLORS[clip.kind]
        } ${isSelected ? 'ring-2 ring-amber-400 z-10' : 'hover:brightness-110'}`}
      >
        {/* Single-path SVG waveform backdrop for audio & video clips */}
        {waveformPath && waveform && (
          <svg
            preserveAspectRatio="none"
            viewBox={`0 0 ${waveform.length} 24`}
            className="pointer-events-none absolute inset-x-0 bottom-0 h-5 w-full opacity-45"
          >
            <path d={waveformPath} fill={clip.kind === 'audio' ? '#34D399' : '#93C5FD'} />
          </svg>
        )}

        {/* Clip Label Row */}
        <div className="relative z-10 flex items-center justify-between gap-1 truncate">
          <span className="truncate font-semibold text-white drop-shadow">{clip.name}</span>
          <span className="shrink-0 font-mono text-[9px] text-white/75 tabular-nums">
            {clip.speed.rate !== 1 ? `${clip.speed.rate}× · ` : ''}
            {clip.duration.toFixed(1)}s
          </span>
        </div>

        {/* Transition & Keyframe indicators */}
        <div className="relative z-10 flex items-center justify-between text-[9px] text-amber-200/90">
          <span>{clip.transitionIn ? `↳ ${clip.transitionIn.type}` : ''}</span>
          <span>{clip.effects.length > 0 ? `${clip.effects.length} FX` : ''}</span>
        </div>

        {/* Keyframe diamonds on clip */}
        {clip.keyframes.map((kf) => (
          <span
            key={kf.id}
            style={{ left: Math.min(widthPx - 6, Math.max(4, kf.time * zoomPxPerSec)) }}
            title={`${kf.property} @ ${kf.time.toFixed(2)}s`}
            className="pointer-events-none absolute bottom-1 z-10 h-2 w-2 -translate-x-1/2 rotate-45 bg-amber-400"
          />
        ))}

        {/* Left Trim Handle */}
        <div
          role="presentation"
          title="Drag to trim clip start"
          onPointerDown={(e) => onTrimStart(e, clip, 'left')}
          className="absolute inset-y-0 left-0 z-20 w-2 cursor-ew-resize bg-transparent transition-colors hover:bg-amber-400/70"
        />
        {/* Right Trim Handle */}
        <div
          role="presentation"
          title="Drag to trim clip end"
          onPointerDown={(e) => onTrimStart(e, clip, 'right')}
          className="absolute inset-y-0 right-0 z-20 w-2 cursor-ew-resize bg-transparent transition-colors hover:bg-amber-400/70"
        />
      </div>
    );
  }
);
TimelineClipCard.displayName = 'TimelineClipCard';

export const TimelinePanel: React.FC = React.memo(() => {
  const project = useEditorStore((s) => s.project);
  const mediaAssets = useEditorStore((s) => s.mediaAssets);
  const selectedClipIds = useEditorStore((s) => s.selectedClipIds);
  const zoomPxPerSec = useEditorStore((s) => s.zoomPxPerSec);
  const snappingEnabled = useEditorStore((s) => s.snappingEnabled);
  const rippleMode = useEditorStore((s) => s.rippleMode);
  const editMode = useEditorStore((s) => s.editMode);

  const setPlayheadTime = useEditorStore((s) => s.setPlayheadTime);
  const setIsPlaying = useEditorStore((s) => s.setIsPlaying);
  const setZoomPxPerSec = useEditorStore((s) => s.setZoomPxPerSec);
  const setSnappingEnabled = useEditorStore((s) => s.setSnappingEnabled);
  const setRippleMode = useEditorStore((s) => s.setRippleMode);
  const setEditMode = useEditorStore((s) => s.setEditMode);
  const selectClips = useEditorStore((s) => s.selectClips);
  const moveClip = useEditorStore((s) => s.moveClip);
  const trimClip = useEditorStore((s) => s.trimClip);
  const splitSelectedAtPlayhead = useEditorStore((s) => s.splitSelectedAtPlayhead);
  const deleteSelectedClips = useEditorStore((s) => s.deleteSelectedClips);
  const duplicateSelectedClips = useEditorStore((s) => s.duplicateSelectedClips);
  const copySelectedClips = useEditorStore((s) => s.copySelectedClips);
  const pasteClipsAtPlayhead = useEditorStore((s) => s.pasteClipsAtPlayhead);
  const groupSelectedClips = useEditorStore((s) => s.groupSelectedClips);
  const ungroupSelectedClips = useEditorStore((s) => s.ungroupSelectedClips);
  const addTrack = useEditorStore((s) => s.addTrack);
  const reorderTrack = useEditorStore((s) => s.reorderTrack);
  const toggleTrackProp = useEditorStore((s) => s.toggleTrackProp);

  const tracksScrollRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);

  const sortedTracks = useMemo(
    () => [...project.tracks].sort((a, b) => a.order - b.order),
    [project.tracks]
  );

  const totalDuration = useMemo(
    () =>
      Math.max(
        18,
        computeProjectDuration(
          project.clips,
          project.captions.map((c) => c.endTime)
        ) + 8
      ),
    [project.clips, project.captions]
  );

  const timelineWidthPx = Math.max(960, Math.round(totalDuration * zoomPxPerSec));

  const mediaMap = useMemo(
    () => new Map(mediaAssets.map((m) => [m.id, m])),
    [mediaAssets]
  );

  const selectedSet = useMemo(() => new Set(selectedClipIds), [selectedClipIds]);

  const clipsByTrack = useMemo(() => {
    const map = new Map<string, TimelineClip[]>();
    for (let i = 0; i < project.clips.length; i++) {
      const c = project.clips[i];
      let list = map.get(c.trackId);
      if (!list) {
        list = [];
        map.set(c.trackId, list);
      }
      list.push(c);
    }
    return map;
  }, [project.clips]);

  // Ruler scrubbing (RAF-coalesced)
  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    setIsPlaying(false);

    const rect = el.getBoundingClientRect();
    let rafId = 0;
    let latestClientX = e.clientX;

    const flush = () => {
      rafId = 0;
      const x = Math.max(0, latestClientX - rect.left);
      setPlayheadTime(x / zoomPxPerSec);
    };

    flush();
    const onMove = (ev: PointerEvent) => {
      latestClientX = ev.clientX;
      if (!rafId) rafId = requestAnimationFrame(flush);
    };
    const onUp = () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Clip horizontal drag & cross-track move with snapping (RAF-coalesced)
  const handleClipDragStart = useCallback(
    (e: React.PointerEvent, clip: TimelineClip) => {
      e.stopPropagation();
      const state = useEditorStore.getState();
      const track = state.project.tracks.find((t) => t.id === clip.trackId);
      if (track?.locked) return;

      selectClips([clip.id], e.shiftKey);
      const startX = e.clientX;
      const origStart = clip.startTime;
      const curZoom = state.zoomPxPerSec;

      let rafId = 0;
      let latestEv: PointerEvent | null = null;

      const flush = () => {
        rafId = 0;
        const ev = latestEv;
        if (!ev) return;
        const live = useEditorStore.getState();
        const dx = ev.clientX - startX;
        let candidate = Math.max(0, origStart + dx / curZoom);
        if (live.snappingEnabled) {
          const snap = findSnapTime(
            candidate,
            live.project.clips,
            live.playheadTime,
            live.project.beatMarkers,
            [clip.id],
            10 / curZoom
          );
          if (snap.didSnap) candidate = snap.snappedTime;
        }

        // Check hovered track element for vertical track reassignment
        const elem = document.elementFromPoint(ev.clientX, ev.clientY);
        const trackRow = elem?.closest('[data-track-id]') as HTMLElement | null;
        const hoverTrackId = trackRow?.dataset.trackId;
        const hoverTrackType = trackRow?.dataset.trackType;

        const compatibleTrack =
          hoverTrackId &&
          ((clip.kind === 'audio' && hoverTrackType === 'audio') ||
            (clip.kind === 'text' && (hoverTrackType === 'text' || hoverTrackType === 'overlay')) ||
            (clip.kind === 'effect' && hoverTrackType === 'effect') ||
            ((clip.kind === 'video' || clip.kind === 'image' || clip.kind === 'sticker') &&
              (hoverTrackType === 'video' || hoverTrackType === 'overlay')));

        moveClip(clip.id, candidate, compatibleTrack ? hoverTrackId : clip.trackId);
      };

      const onMove = (ev: PointerEvent) => {
        latestEv = ev;
        if (!rafId) rafId = requestAnimationFrame(flush);
      };

      const onUp = () => {
        if (rafId) cancelAnimationFrame(rafId);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [selectClips, moveClip]
  );

  const handleSelectSingle = useCallback(
    (clipId: string, shiftKey: boolean) => {
      selectClips([clipId], shiftKey);
    },
    [selectClips]
  );

  // Clip left/right edge trimming (RAF-coalesced)
  const handleTrimStart = useCallback(
    (e: React.PointerEvent, clip: TimelineClip, edge: 'left' | 'right') => {
      e.stopPropagation();
      const state = useEditorStore.getState();
      const track = state.project.tracks.find((t) => t.id === clip.trackId);
      if (track?.locked) return;

      const startX = e.clientX;
      const origTime = edge === 'left' ? clip.startTime : clip.startTime + clip.duration;
      const curZoom = state.zoomPxPerSec;

      let rafId = 0;
      let latestClientX = e.clientX;

      const flush = () => {
        rafId = 0;
        const live = useEditorStore.getState();
        const dx = latestClientX - startX;
        let candidate = Math.max(0, origTime + dx / curZoom);
        if (live.snappingEnabled) {
          const snap = findSnapTime(
            candidate,
            live.project.clips,
            live.playheadTime,
            live.project.beatMarkers,
            [clip.id],
            8 / curZoom
          );
          if (snap.didSnap) candidate = snap.snappedTime;
        }
        trimClip(clip.id, edge, candidate);
      };

      const onMove = (ev: PointerEvent) => {
        latestClientX = ev.clientX;
        if (!rafId) rafId = requestAnimationFrame(flush);
      };

      const onUp = () => {
        if (rafId) cancelAnimationFrame(rafId);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [trimClip]
  );

  // Generate memoized ruler tick marks
  const ticks = useMemo(() => {
    const tickStepSec = zoomPxPerSec >= 140 ? 0.5 : zoomPxPerSec >= 65 ? 1 : zoomPxPerSec >= 35 ? 2 : 5;
    const list: number[] = [];
    for (let t = 0; t <= totalDuration; t += tickStepSec) {
      list.push(Number(t.toFixed(2)));
    }
    return list;
  }, [zoomPxPerSec, totalDuration]);

  return (
    <section
      aria-label="Multitrack editing timeline"
      data-testid="timeline-panel"
      className="flex h-[212px] shrink-0 flex-col border-t border-[#222834] bg-[#0D1015] md:h-[260px] lg:h-[272px]"
    >
      {/* Timeline Action Toolbar */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-[#1D222D] bg-[#10141B] px-3">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={splitSelectedAtPlayhead}
            title="Split clip at playhead (S)"
            className="flex h-7 items-center gap-1 rounded bg-[#181E29] px-2 text-[11px] font-medium text-[#E2E8F0] hover:bg-amber-500 hover:text-[#0B0D10] whitespace-nowrap shrink-0"
          >
            <Scissors className="h-3.5 w-3.5" />
            <span>Split</span>
          </button>

          <button
            type="button"
            onClick={() => setRippleMode(!rippleMode)}
            title="Toggle Ripple Delete Mode"
            className={`h-7 rounded px-2 text-[11px] font-medium whitespace-nowrap shrink-0 ${
              rippleMode ? 'bg-amber-500/20 text-amber-300' : 'text-[#94A3B8] hover:bg-[#181E29] hover:text-white'
            }`}
          >
            Ripple {rippleMode ? 'On' : 'Off'}
          </button>

          <div className="mx-1 h-4 w-px bg-[#222834]" />

          <div className="flex items-center rounded bg-[#141821] p-0.5 text-[10px]">
            {(['select', 'insert', 'overwrite'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setEditMode(m)}
                className={`rounded px-1.5 py-0.5 capitalize ${
                  editMode === m ? 'bg-[#263042] text-amber-300' : 'text-[#7C8798] hover:text-white'
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <div className="mx-1 h-4 w-px bg-[#222834]" />

          <button
            type="button"
            onClick={copySelectedClips}
            disabled={selectedClipIds.length === 0}
            aria-label="Copy selected clips"
            title="Copy (Ctrl+C)"
            className="flex h-7 w-7 items-center justify-center rounded text-[#94A3B8] hover:bg-[#181E29] hover:text-white disabled:opacity-35"
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={pasteClipsAtPlayhead}
            aria-label="Paste clips at playhead"
            title="Paste (Ctrl+V)"
            className="flex h-7 w-7 items-center justify-center rounded text-[#94A3B8] hover:bg-[#181E29] hover:text-white"
          >
            <Clipboard className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={duplicateSelectedClips}
            disabled={selectedClipIds.length === 0}
            aria-label="Duplicate selected clips"
            title="Duplicate (Ctrl+D)"
            className="flex h-7 w-7 items-center justify-center rounded text-[#94A3B8] hover:bg-[#181E29] hover:text-white disabled:opacity-35"
          >
            <CopyPlus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={groupSelectedClips}
            aria-label="Group selected clips"
            title="Group clips"
            className="flex h-7 w-7 items-center justify-center rounded text-[#94A3B8] hover:bg-[#181E29] hover:text-white"
          >
            <Group className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={ungroupSelectedClips}
            aria-label="Ungroup selected clips"
            title="Ungroup clips"
            className="flex h-7 w-7 items-center justify-center rounded text-[#94A3B8] hover:bg-[#181E29] hover:text-white"
          >
            <Ungroup className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={deleteSelectedClips}
            disabled={selectedClipIds.length === 0}
            aria-label="Delete selected clips"
            title="Delete (Del)"
            className="flex h-7 w-7 items-center justify-center rounded text-[#94A3B8] hover:bg-red-500/20 hover:text-red-400 disabled:opacity-35"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Right Timeline Controls: Add Track, Snapping, Zoom */}
        <div className="flex shrink-0 items-center gap-2">
          <div className="hidden items-center gap-1 md:flex">
            <button
              type="button"
              onClick={() => addTrack('video')}
              className="flex h-6 items-center gap-0.5 rounded border border-[#252C38] px-1.5 text-[10px] text-[#94A3B8] hover:border-amber-500/50 hover:text-white"
            >
              <Plus className="h-3 w-3" /> Video
            </button>
            <button
              type="button"
              onClick={() => addTrack('audio')}
              className="flex h-6 items-center gap-0.5 rounded border border-[#252C38] px-1.5 text-[10px] text-[#94A3B8] hover:border-amber-500/50 hover:text-white"
            >
              <Plus className="h-3 w-3" /> Audio
            </button>
            <button
              type="button"
              onClick={() => addTrack('text')}
              className="flex h-6 items-center gap-0.5 rounded border border-[#252C38] px-1.5 text-[10px] text-[#94A3B8] hover:border-amber-500/50 hover:text-white"
            >
              <Plus className="h-3 w-3" /> Text
            </button>
          </div>

          <button
            type="button"
            onClick={() => setSnappingEnabled(!snappingEnabled)}
            aria-label="Toggle timeline snapping"
            title="Snap to playhead, clips, and beats"
            className={`flex h-7 items-center gap-1 rounded px-2 text-[11px] font-medium whitespace-nowrap ${
              snappingEnabled ? 'bg-amber-500/20 text-amber-300' : 'text-[#8692A6] hover:text-white'
            }`}
          >
            <Magnet className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Snap</span>
          </button>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setZoomPxPerSec(zoomPxPerSec - 20)}
              aria-label="Zoom out timeline"
              className="rounded p-1 text-[#94A3B8] hover:text-white"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <input
              type="range"
              aria-label="Timeline zoom"
              min={24}
              max={280}
              value={zoomPxPerSec}
              onChange={(e) => setZoomPxPerSec(Number(e.target.value))}
              className="studio-slider w-20"
            />
            <button
              type="button"
              onClick={() => setZoomPxPerSec(zoomPxPerSec + 20)}
              aria-label="Zoom in timeline"
              className="rounded p-1 text-[#94A3B8] hover:text-white"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Main Multitrack Body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Track Headers Column */}
        <div className="flex w-[148px] shrink-0 flex-col border-r border-[#222834] bg-[#0F1218] sm:w-[172px]">
          <div className="flex h-7 shrink-0 items-center justify-between border-b border-[#1E2430] px-2.5 text-[10px] font-medium text-[#7C8798]">
            <span>Tracks</span>
            <span className="font-mono tabular-nums">{sortedTracks.length}</span>
          </div>
          <div className="flex-1 overflow-y-auto">
            {sortedTracks.map((track: TimelineTrack, idx) => (
              <div
                key={track.id}
                style={{ height: track.height }}
                className="flex items-center justify-between border-b border-[#1A1F2A] px-2 text-[11px]"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium text-[#CBD5E1]">{track.name}</div>
                  <div className="flex items-center gap-0.5 text-[9px] text-[#64748B]">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => reorderTrack(track.id, 'up')}
                      aria-label={`Move ${track.name} up`}
                      className="rounded p-0.5 hover:text-white disabled:opacity-25"
                    >
                      <ArrowUp className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === sortedTracks.length - 1}
                      onClick={() => reorderTrack(track.id, 'down')}
                      aria-label={`Move ${track.name} down`}
                      className="rounded p-0.5 hover:text-white disabled:opacity-25"
                    >
                      <ArrowDown className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => toggleTrackProp(track.id, 'locked')}
                    aria-label={`${track.locked ? 'Unlock' : 'Lock'} ${track.name}`}
                    className={`rounded p-1 ${track.locked ? 'text-amber-400' : 'text-[#64748B] hover:text-white'}`}
                  >
                    {track.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                  </button>
                  {track.type !== 'audio' ? (
                    <button
                      type="button"
                      onClick={() => toggleTrackProp(track.id, 'visible')}
                      aria-label={`${track.visible ? 'Hide' : 'Show'} ${track.name}`}
                      className={`rounded p-1 ${!track.visible ? 'text-red-400' : 'text-[#64748B] hover:text-white'}`}
                    >
                      {track.visible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => toggleTrackProp(track.id, 'muted')}
                      aria-label={`${track.muted ? 'Unmute' : 'Mute'} ${track.name}`}
                      className={`rounded p-1 ${track.muted ? 'text-red-400' : 'text-[#64748B] hover:text-white'}`}
                    >
                      {track.muted ? <VolumeX className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Scrollable Time Ruler + Tracks Canvas */}
        <div ref={tracksScrollRef} className="relative flex-1 overflow-auto bg-[#0A0D12]">
          <div style={{ width: timelineWidthPx }} className="relative min-h-full">
            {/* Time Ruler */}
            <div
              ref={rulerRef}
              role="slider"
              aria-label="Timeline scrubber"
              aria-valuemin={0}
              aria-valuemax={Math.round(totalDuration)}
              aria-valuenow={Math.round(useEditorStore.getState().playheadTime)}
              tabIndex={0}
              onPointerDown={handleRulerPointerDown}
              className="sticky top-0 z-20 flex h-7 cursor-ew-resize select-none items-end border-b border-[#222834] bg-[#0E1218]"
            >
              {ticks.map((t) => (
                <div
                  key={t}
                  style={{ left: t * zoomPxPerSec }}
                  className="pointer-events-none absolute bottom-0 flex flex-col items-start"
                >
                  <span className="pl-1 font-mono text-[9px] text-[#7C8798] tabular-nums">
                    {secondsToTimecode(t, project.fps).slice(3, 8)}
                  </span>
                  <div className="h-2 w-px bg-[#2D3545]" />
                </div>
              ))}

              {/* Beat Markers on Ruler */}
              {project.beatMarkers.map((beat, i) => (
                <div
                  key={`beat_${i}`}
                  style={{ left: beat * zoomPxPerSec }}
                  title={`Beat marker at ${beat.toFixed(2)}s`}
                  className="pointer-events-none absolute top-0 h-2.5 w-1.5 -translate-x-1/2 rounded-b bg-amber-400"
                />
              ))}
            </div>

            {/* Track Lanes */}
            <div className="relative">
              {sortedTracks.map((track) => {
                const laneClips = clipsByTrack.get(track.id) ?? [];
                return (
                  <div
                    key={track.id}
                    data-track-id={track.id}
                    data-track-type={track.type}
                    style={{ height: track.height }}
                    onClick={() => selectClips([])}
                    className={`relative border-b border-[#161B25] ${
                      track.locked ? 'bg-[#0C0F14]/70 opacity-70' : 'bg-[#0B0E14]'
                    }`}
                  >
                    {laneClips.map((clip) => {
                      const asset = clip.mediaId ? mediaMap.get(clip.mediaId) : undefined;
                      return (
                        <TimelineClipCard
                          key={clip.id}
                          clip={clip}
                          trackHeight={track.height}
                          zoomPxPerSec={zoomPxPerSec}
                          isSelected={selectedSet.has(clip.id)}
                          waveform={asset?.waveform}
                          onDragStart={handleClipDragStart}
                          onSelect={handleSelectSingle}
                          onTrimStart={handleTrimStart}
                        />
                      );
                    })}
                  </div>
                );
              })}

              {/* Captions Lane Summary if Captions Exist */}
              {project.captions.length > 0 && (
                <div className="relative h-8 border-b border-[#161B25] bg-[#0D1018]">
                  {project.captions.map((cap) => (
                    <div
                      key={cap.id}
                      style={{
                        left: cap.startTime * zoomPxPerSec,
                        width: Math.max(24, (cap.endTime - cap.startTime) * zoomPxPerSec),
                      }}
                      className="absolute top-1 bottom-1 truncate rounded border border-amber-500/50 bg-amber-500/20 px-1.5 text-[10px] leading-5 text-amber-200"
                    >
                      {cap.text}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* GPU-Composited Playhead Needle */}
            <TimelinePlayhead zoomPxPerSec={zoomPxPerSec} rulerRef={rulerRef} />
          </div>
        </div>
      </div>
    </section>
  );
});
TimelinePanel.displayName = 'TimelinePanel';
