import type { TimelineClip } from '../types/project';

export const MIN_CLIP_DURATION = 0.1;

export function snapToFrame(seconds: number, fps: number): number {
  const safeFps = Number.isFinite(fps) ? Math.max(1, fps) : 30;
  const clamped = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  return Math.round(clamped * safeFps) / safeFps;
}

export function secondsToTimecode(seconds: number, fps: number): string {
  const safeFps = Number.isFinite(fps) ? Math.max(1, Math.round(fps)) : 30;
  const safeSeconds = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalFrames = Math.floor(safeSeconds * safeFps + 1e-6);
  const frames = totalFrames % safeFps;
  const totalSec = Math.floor(totalFrames / safeFps);
  const secs = totalSec % 60;
  const mins = Math.floor(totalSec / 60) % 60;
  const hours = Math.floor(totalSec / 3600);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hours)}:${pad(mins)}:${pad(secs)}:${pad(frames)}`;
}

export function formatDurationShort(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  if (mins > 0) {
    return `${mins}:${String(secs).padStart(2, '0')}.${tenths}`;
  }
  return `${secs}.${tenths}s`;
}

export function computeProjectDuration(clips: TimelineClip[], captionEndTimes: number[] = []): number {
  let maxEnd = 0;
  for (const clip of clips) {
    const end = clip.startTime + clip.duration;
    if (end > maxEnd) maxEnd = end;
  }
  for (const end of captionEndTimes) {
    if (end > maxEnd) maxEnd = end;
  }
  return Math.max(maxEnd, 0);
}

export function findSnapTime(
  targetTime: number,
  clips: TimelineClip[],
  playheadTime: number,
  beatMarkers: number[],
  excludeClipIds: string[],
  thresholdSeconds: number
): { snappedTime: number; didSnap: boolean; snapSource?: 'playhead' | 'clip' | 'beat' | 'zero' } {
  const candidates: Array<{ time: number; source: 'playhead' | 'clip' | 'beat' | 'zero' }> = [
    { time: 0, source: 'zero' },
    { time: playheadTime, source: 'playhead' },
  ];

  for (const clip of clips) {
    if (excludeClipIds.includes(clip.id)) continue;
    candidates.push({ time: clip.startTime, source: 'clip' });
    candidates.push({ time: clip.startTime + clip.duration, source: 'clip' });
  }

  for (const beat of beatMarkers) {
    candidates.push({ time: beat, source: 'beat' });
  }

  let best = { time: Math.max(0, targetTime), dist: thresholdSeconds + 0.0001, source: undefined as 'playhead' | 'clip' | 'beat' | 'zero' | undefined };
  for (const c of candidates) {
    const d = Math.abs(targetTime - c.time);
    if (d < best.dist) {
      best = { time: c.time, dist: d, source: c.source };
    }
  }

  if (best.source) {
    return { snappedTime: Math.max(0, best.time), didSnap: true, snapSource: best.source };
  }
  return { snappedTime: Math.max(0, targetTime), didSnap: false };
}

export function splitClipAtTime(
  clip: TimelineClip,
  splitTime: number,
  fps: number,
  newId: string
): [TimelineClip, TimelineClip] | null {
  const snappedSplit = snapToFrame(splitTime, fps);
  const clipEnd = clip.startTime + clip.duration;
  if (snappedSplit <= clip.startTime + MIN_CLIP_DURATION || snappedSplit >= clipEnd - MIN_CLIP_DURATION) {
    return null;
  }

  const firstDuration = snapToFrame(snappedSplit - clip.startTime, fps);
  const secondDuration = snapToFrame(clip.duration - firstDuration, fps);
  const speedRate = Math.max(0.1, clip.speed.rate || 1);
  const sourceSplit = clip.sourceIn + firstDuration * speedRate;

  const leftClip: TimelineClip = {
    ...clip,
    duration: firstDuration,
    sourceOut: sourceSplit,
    transitionOut: null,
    keyframes: clip.keyframes.filter((k) => k.time <= firstDuration),
  };

  const rightClip: TimelineClip = {
    ...clip,
    id: newId,
    startTime: snappedSplit,
    duration: secondDuration,
    sourceIn: sourceSplit,
    sourceOut: clip.sourceOut,
    transitionIn: null,
    keyframes: clip.keyframes
      .filter((k) => k.time >= firstDuration)
      .map((k, idx) => ({
        ...k,
        id: `${k.id}_split_${idx}`,
        time: Math.max(0, snapToFrame(k.time - firstDuration, fps)),
      })),
  };

  return [leftClip, rightClip];
}

export function trimClipBounds(
  clip: TimelineClip,
  edge: 'left' | 'right',
  newTime: number,
  fps: number,
  maxMediaDuration?: number
): TimelineClip {
  const snapped = snapToFrame(Math.max(0, newTime), fps);
  const speedRate = Math.max(0.1, clip.speed.rate || 1);
  const clipEnd = clip.startTime + clip.duration;

  if (edge === 'left') {
    const maxStart = clipEnd - MIN_CLIP_DURATION;
    let clampedStart = Math.min(snapped, maxStart);
    const delta = clampedStart - clip.startTime;
    let nextSourceIn = clip.sourceIn + delta * speedRate;

    if (nextSourceIn < 0 && (clip.kind === 'video' || clip.kind === 'audio')) {
      const overshoot = -nextSourceIn / speedRate;
      clampedStart = snapToFrame(clampedStart + overshoot, fps);
      nextSourceIn = 0;
    }

    const actualDelta = clampedStart - clip.startTime;
    const nextDuration = Math.max(MIN_CLIP_DURATION, snapToFrame(clipEnd - clampedStart, fps));

    return {
      ...clip,
      startTime: clampedStart,
      duration: nextDuration,
      sourceIn: Math.max(0, nextSourceIn),
      keyframes: clip.keyframes
        .map((k) => ({ ...k, time: snapToFrame(k.time - actualDelta, fps) }))
        .filter((k) => k.time >= 0 && k.time <= nextDuration),
    };
  }

  const minEnd = clip.startTime + MIN_CLIP_DURATION;
  let clampedEnd = Math.max(snapped, minEnd);
  let nextDuration = snapToFrame(clampedEnd - clip.startTime, fps);
  let nextSourceOut = clip.sourceIn + nextDuration * speedRate;

  if (
    maxMediaDuration !== undefined &&
    (clip.kind === 'video' || clip.kind === 'audio') &&
    nextSourceOut > maxMediaDuration
  ) {
    nextSourceOut = maxMediaDuration;
    nextDuration = Math.max(MIN_CLIP_DURATION, snapToFrame((nextSourceOut - clip.sourceIn) / speedRate, fps));
  }

  return {
    ...clip,
    duration: nextDuration,
    sourceOut: nextSourceOut,
    keyframes: clip.keyframes.filter((k) => k.time <= nextDuration),
  };
}

export function rippleDeleteClips(clips: TimelineClip[], clipIdsToDelete: string[], fps: number): TimelineClip[] {
  const toDelete = clips.filter((c) => clipIdsToDelete.includes(c.id));
  if (toDelete.length === 0) return clips;

  let remaining = clips.filter((c) => !clipIdsToDelete.includes(c.id));

  // Group deleted ranges by track so ripple shifts subsequent clips cleanly on the same track
  const deletedByTrack = new Map<string, TimelineClip[]>();
  for (const clip of toDelete) {
    const arr = deletedByTrack.get(clip.trackId) ?? [];
    arr.push(clip);
    deletedByTrack.set(clip.trackId, arr);
  }

  for (const [trackId, removedClips] of deletedByTrack.entries()) {
    removedClips.sort((a, b) => b.startTime - a.startTime);
    for (const removed of removedClips) {
      remaining = remaining.map((c) => {
        if (c.trackId === trackId && c.startTime >= removed.startTime + removed.duration - 1e-4) {
          return {
            ...c,
            startTime: Math.max(0, snapToFrame(c.startTime - removed.duration, fps)),
          };
        }
        return c;
      });
    }
  }

  return remaining;
}

export function insertClipWithRipple(clips: TimelineClip[], newClip: TimelineClip, fps: number): TimelineClip[] {
  const shifted = clips.map((c) => {
    if (c.trackId === newClip.trackId && c.startTime >= newClip.startTime - 1e-4) {
      return {
        ...c,
        startTime: snapToFrame(c.startTime + newClip.duration, fps),
      };
    }
    return c;
  });
  return [...shifted, newClip];
}

export function overwriteClipOnTrack(clips: TimelineClip[], newClip: TimelineClip, fps: number): TimelineClip[] {
  const newStart = newClip.startTime;
  const newEnd = newClip.startTime + newClip.duration;
  const result: TimelineClip[] = [];

  for (const existing of clips) {
    if (existing.trackId !== newClip.trackId) {
      result.push(existing);
      continue;
    }
    const exStart = existing.startTime;
    const exEnd = existing.startTime + existing.duration;

    // No overlap
    if (exEnd <= newStart + 1e-4 || exStart >= newEnd - 1e-4) {
      result.push(existing);
      continue;
    }

    // Completely covered -> drop
    if (exStart >= newStart - 1e-4 && exEnd <= newEnd + 1e-4) {
      continue;
    }

    // Covers middle of existing -> split into left and right pieces
    if (exStart < newStart && exEnd > newEnd) {
      const left = trimClipBounds(existing, 'right', newStart, fps);
      const rightBase = trimClipBounds(existing, 'left', newEnd, fps);
      result.push(left, { ...rightBase, id: `${existing.id}_ovr_r` });
      continue;
    }

    // Overlaps right tail of existing
    if (exStart < newStart && exEnd > newStart) {
      result.push(trimClipBounds(existing, 'right', newStart, fps));
      continue;
    }

    // Overlaps left head of existing
    if (exStart < newEnd && exEnd > newEnd) {
      result.push(trimClipBounds(existing, 'left', newEnd, fps));
      continue;
    }
  }

  result.push(newClip);
  return result;
}

export function computeSpeedRampMultiplier(
  rampPreset: 'none' | 'hero_slow' | 'ramp_in' | 'ramp_out' | 'pulse',
  normalizedProgress: number
): number {
  const t = Math.max(0, Math.min(1, normalizedProgress));
  switch (rampPreset) {
    case 'hero_slow': {
      // Fast entry/exit, smooth 0.35x slow motion in the center
      const centerDist = Math.abs(t - 0.5) * 2;
      return 0.35 + Math.pow(centerDist, 1.8) * 1.45;
    }
    case 'ramp_in':
      return 0.4 + t * 1.4;
    case 'ramp_out':
      return 1.8 - t * 1.4;
    case 'pulse':
      return 0.65 + 0.75 * (0.5 + 0.5 * Math.sin(t * Math.PI * 4));
    case 'none':
    default:
      return 1;
  }
}
