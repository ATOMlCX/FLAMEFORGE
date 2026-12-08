import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Maximize2,
  Move,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  SplitSquareHorizontal,
  StepBack,
  StepForward,
} from 'lucide-react';
import { useEditorStore } from '../store/editorStore';
import { renderFrameToCanvas } from '../engine/compositor';
import { computeProjectDuration, computeSpeedRampMultiplier, secondsToTimecode } from '../engine/timebase';
import { evaluateClipAtLocalTime } from '../engine/keyframes';
import { buildPreviewFrameCacheKey, PreviewFrameCache } from '../engine/frameCache';
import { computePreviewFrameIntervalMs } from '../engine/mediaCodecSupport';
import type { ScopeSourceMode } from '../engine/videoScopes';

const VideoScopesPanel = React.lazy(() =>
  import('./VideoScopesPanel').then((m) => ({ default: m.VideoScopesPanel }))
);
import {
  getPreviewDimensionsForResolution,
  normalizePreviewQuality,
  type AspectRatioKey,
} from '../types/project';
import type { AdaptivePreviewSetting } from '../types/hybrid';

export const ViewportPreview: React.FC = React.memo(() => {
  const project = useEditorStore((s) => s.project);
  const mediaAssets = useEditorStore((s) => s.mediaAssets);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const selectedClipIds = useEditorStore((s) => s.selectedClipIds);
  const compareBeforeAfter = useEditorStore((s) => s.compareBeforeAfter);
  const compareSplitX = useEditorStore((s) => s.compareSplitX);
  const showTransformHandles = useEditorStore((s) => s.showTransformHandles);
  const scopesPanelOpen = useEditorStore((s) => s.scopesPanelOpen);
  const activeProcessingMode = useEditorStore((s) => s.hybridResolution?.activeMode ?? 'local');
  const deviceTier = useEditorStore((s) => s.deviceCapabilities?.deviceTier ?? 'MEDIUM');
  const isMobileDevice = useEditorStore((s) => s.deviceCapabilities?.deviceClass === 'mobile');
  const activeResolution = useEditorStore((s) => s.adaptivePreview.activeResolution);

  const setPlayheadTime = useEditorStore((s) => s.setPlayheadTime);
  const stepFrames = useEditorStore((s) => s.stepFrames);
  const setIsPlaying = useEditorStore((s) => s.setIsPlaying);
  const togglePlay = useEditorStore((s) => s.togglePlay);
  const setProjectSettings = useEditorStore((s) => s.setProjectSettings);
  const setPreviewQualitySetting = useEditorStore((s) => s.setPreviewQualitySetting);
  const recordPlaybackSample = useEditorStore((s) => s.recordPlaybackSample);
  const setCompareBeforeAfter = useEditorStore((s) => s.setCompareBeforeAfter);
  const setCompareSplitX = useEditorStore((s) => s.setCompareSplitX);
  const setShowTransformHandles = useEditorStore((s) => s.setShowTransformHandles);
  const setScopesPanelOpen = useEditorStore((s) => s.setScopesPanelOpen);
  const updateClipTransform = useEditorStore((s) => s.updateClipTransform);
  const registerFrameCapture = useEditorStore((s) => s.registerFrameCapture);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scopeScratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const scopesOpenRef = useRef<boolean>(scopesPanelOpen);
  scopesOpenRef.current = scopesPanelOpen;
  const lastScopeBumpMsRef = useRef<number>(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const timecodeElRef = useRef<HTMLDivElement>(null);
  const mediaElementsRef = useRef<Map<string, HTMLVideoElement | HTMLImageElement>>(new Map());
  const audioElementsRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const frameCacheRef = useRef<PreviewFrameCache<ImageBitmap>>(new PreviewFrameCache<ImageBitmap>(24));
  const lastCacheInvalidateRef = useRef<string>('');
  const lastTimecodeTextRef = useRef<string>('');
  const usingProxyRef = useRef<boolean>(false);
  const dragRafRef = useRef<number>(0);
  const pendingDragPosRef = useRef<{ clipId: string; x: number; y: number } | null>(null);

  // Live playback telemetry accumulators (measured cleanly over ~1000ms windows)
  const telemetryRef = useRef<{
    windowStartMs: number;
    renderedFrames: number;
    totalRenderMs: number;
    prevVideoQuality: Map<string, { dropped: number; total: number }>;
  }>({
    windowStartMs: 0,
    renderedFrames: 0,
    totalRenderMs: 0,
    prevVideoQuality: new Map(),
  });

  const dragRef = useRef<{
    clipId: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    scaleX: number;
    scaleY: number;
  } | null>(null);

  const [mediaVersion, setMediaVersion] = useState(0);
  const [usingProxyAtPlayhead, setUsingProxyAtPlayhead] = useState(false);
  const [scopeFrameRevision, setScopeFrameRevision] = useState(0);

  const totalDuration = useMemo(
    () =>
      computeProjectDuration(
        project.clips,
        project.captions.map((c) => c.endTime)
      ),
    [project.clips, project.captions]
  );

  const trackMap = useMemo(
    () => new Map(project.tracks.map((t) => [t.id, t])),
    [project.tracks]
  );
  const anySolo = useMemo(() => project.tracks.some((t) => t.solo), [project.tracks]);
  const assetMap = useMemo(
    () => new Map(mediaAssets.map((a) => [a.id, a])),
    [mediaAssets]
  );

  // Dispose frame cache, pending drag RAF, and media pool cleanly on unmount
  useEffect(() => {
    const cache = frameCacheRef.current;
    const videoImgMap = mediaElementsRef.current;
    const audioMap = audioElementsRef.current;
    return () => {
      if (dragRafRef.current) cancelAnimationFrame(dragRafRef.current);
      cache.dispose();
      for (const el of videoImgMap.values()) {
        if (el instanceof HTMLVideoElement) {
          el.pause();
          el.removeAttribute('src');
          el.load();
        }
      }
      videoImgMap.clear();
      for (const aud of audioMap.values()) {
        aud.pause();
        aud.removeAttribute('src');
      }
      audioMap.clear();
    };
  }, []);

  // Register frame capture callback for Gemini AI multimodal inspection
  useEffect(() => {
    registerFrameCapture(() => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      try {
        return canvas.toDataURL('image/jpeg', 0.65);
      } catch {
        return null;
      }
    });
    return () => registerFrameCapture(null);
  }, [registerFrameCapture]);

  // Synchronize HTMLVideoElement / HTMLImageElement / HTMLAudioElement pool with mediaAssets
  // Uses cached editing proxies for timeline playback while keeping originals untouched for export.
  useEffect(() => {
    const videoImgMap = mediaElementsRef.current;
    const audioMap = audioElementsRef.current;
    const activeIds = new Set(mediaAssets.map((a) => a.id));

    for (const [id, el] of videoImgMap.entries()) {
      if (!activeIds.has(id)) {
        if (el instanceof HTMLVideoElement) {
          el.pause();
          el.removeAttribute('src');
          el.load();
        }
        videoImgMap.delete(id);
      }
    }
    for (const [id, el] of audioMap.entries()) {
      if (!activeIds.has(id)) {
        el.pause();
        el.removeAttribute('src');
        audioMap.delete(id);
      }
    }

    for (const asset of mediaAssets) {
      // Prioritize cached local IndexedDB proxy -> cloud proxy -> original local media -> server media
      const preferredVideoSrc =
        asset.proxyObjectUrl ||
        asset.proxyUrl ||
        asset.objectUrl ||
        asset.serverUrl;
      const preferredGenericSrc = asset.objectUrl || asset.serverUrl;
      if (!preferredVideoSrc && !preferredGenericSrc) continue;

      const existing = videoImgMap.get(asset.id);
      if (asset.type === 'video' && preferredVideoSrc) {
        const shouldConserveMemory = activeProcessingMode === 'cloud' || deviceTier === 'LOW' || isMobileDevice;
        if (!existing) {
          const vid = document.createElement('video');
          vid.preload = shouldConserveMemory ? 'metadata' : 'auto';
          vid.playsInline = true;
          vid.crossOrigin = 'anonymous';
          vid.src = preferredVideoSrc;
          vid.dataset.srcKey = preferredVideoSrc;
          vid.onloadeddata = () => setMediaVersion((v) => v + 1);
          videoImgMap.set(asset.id, vid);
        } else if (existing instanceof HTMLVideoElement && existing.dataset.srcKey !== preferredVideoSrc) {
          const prevTime = existing.currentTime;
          existing.preload = shouldConserveMemory ? 'metadata' : 'auto';
          existing.src = preferredVideoSrc;
          existing.dataset.srcKey = preferredVideoSrc;
          existing.load();
          if (prevTime > 0) {
            existing.onloadedmetadata = () => {
              existing.currentTime = Math.min(prevTime, Math.max(0, (existing.duration || prevTime) - 0.05));
              setMediaVersion((v) => v + 1);
            };
          }
        }
      } else if (asset.type === 'image' && preferredGenericSrc && !existing) {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => setMediaVersion((v) => v + 1);
        img.src = preferredGenericSrc;
        videoImgMap.set(asset.id, img);
      } else if (asset.type === 'audio' && preferredGenericSrc && !audioMap.has(asset.id)) {
        const aud = new Audio();
        aud.preload = deviceTier === 'LOW' || isMobileDevice ? 'metadata' : 'auto';
        aud.src = preferredGenericSrc;
        audioMap.set(asset.id, aud);
      }
    }
  }, [mediaAssets, activeProcessingMode, deviceTier, isMobileDevice]);

  // Keep latest render dependencies in a ref so RAF & playhead subscriptions run with 0 React re-renders
  const renderDepsRef = useRef({
    project,
    totalDuration,
    trackMap,
    anySolo,
    assetMap,
    selectedClipIds,
    compareBeforeAfter,
    compareSplitX,
    showTransformHandles,
    mediaVersion,
    activeResolution,
    deviceTier,
    isMobileDevice,
    recordPlaybackSample,
  });
  renderDepsRef.current = {
    project,
    totalDuration,
    trackMap,
    anySolo,
    assetMap,
    selectedClipIds,
    compareBeforeAfter,
    compareSplitX,
    showTransformHandles,
    mediaVersion,
    activeResolution,
    deviceTier,
    isMobileDevice,
    recordPlaybackSample,
  };

  // Direct imperative frame renderer (syncs media elements, renders canvas, updates timecode & telemetry)
  const renderAtTime = useCallback((time: number, playing: boolean) => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const deps = renderDepsRef.current;
    const {
      project: curProject,
      trackMap: curTrackMap,
      anySolo: curAnySolo,
      assetMap: curAssetMap,
      selectedClipIds: curSelectedIds,
      compareBeforeAfter: curCompare,
      compareSplitX: curSplitX,
      showTransformHandles: curShowHandles,
      mediaVersion: curMediaVer,
      activeResolution: curActiveRes,
      recordPlaybackSample: curRecordSample,
    } = deps;

    // Update timecode readout directly in DOM without triggering React reconciliation
    if (timecodeElRef.current) {
      const tc = secondsToTimecode(time, curProject.fps);
      if (tc !== lastTimecodeTextRef.current) {
        lastTimecodeTextRef.current = tc;
        timecodeElRef.current.textContent = tc;
      }
    }

    const previewDims = getPreviewDimensionsForResolution(
      curProject.width,
      curProject.height,
      curActiveRes
    );
    const targetW = previewDims.width;
    const targetH = previewDims.height;

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      frameCacheRef.current.clear();
    }

    const selectedPrimary = curSelectedIds[0] ?? null;
    const invalidateSig = `${curProject.updatedAt}:${targetW}x${targetH}:${curCompare ? curSplitX : 'off'}:${curShowHandles ? selectedPrimary || '' : 'nohandles'}:${curMediaVer}`;
    if (lastCacheInvalidateRef.current !== invalidateSig) {
      frameCacheRef.current.clear();
      lastCacheInvalidateRef.current = invalidateSig;
    }

    const usedVideoIds = new Set<string>();
    const usedAudioIds = new Set<string>();
    let proxyActiveNow = false;

    for (let i = 0; i < curProject.clips.length; i++) {
      const clip = curProject.clips[i];
      if (!clip.mediaId) continue;
      if (time < clip.startTime || time >= clip.startTime + clip.duration) continue;

      const track = curTrackMap.get(clip.trackId);
      if (!track) continue;

      const localTime = time - clip.startTime;
      const normProg = localTime / Math.max(0.05, clip.duration);
      const rampMul = computeSpeedRampMultiplier(clip.speed.rampPreset, normProg);
      const effectiveRate = Math.max(0.25, Math.min(4.0, (clip.speed.rate || 1) * rampMul));

      let mediaTime =
        clip.speed.freezeFrameAt !== null
          ? clip.sourceIn + clip.speed.freezeFrameAt * (clip.speed.rate || 1)
          : clip.speed.reverse
            ? Math.max(clip.sourceIn, clip.sourceOut - localTime * effectiveRate)
            : clip.sourceIn + localTime * effectiveRate;

      const evalState = evaluateClipAtLocalTime(clip, localTime);
      const trackAudible = !track.muted && (!curAnySolo || track.solo);
      let gain = trackAudible && !clip.audio.muted ? Math.min(1, evalState.volume) : 0;

      if (clip.audio.fadeIn > 0.05 && localTime < clip.audio.fadeIn) {
        gain *= localTime / clip.audio.fadeIn;
      }
      const rem = clip.duration - localTime;
      if (clip.audio.fadeOut > 0.05 && rem < clip.audio.fadeOut) {
        gain *= Math.max(0, rem / clip.audio.fadeOut);
      }

      if (clip.kind === 'video') {
        const asset = curAssetMap.get(clip.mediaId);
        if (asset?.proxyObjectUrl || asset?.proxyUrl) {
          proxyActiveNow = true;
        }
        const el = mediaElementsRef.current.get(clip.mediaId);
        if (el instanceof HTMLVideoElement) {
          usedVideoIds.add(clip.mediaId);
          const maxDur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : mediaTime + 1;
          mediaTime = Math.max(0, Math.min(maxDur - 0.02, mediaTime));
          const clampedVol = Math.max(0, Math.min(1, gain));
          if (Math.abs(el.volume - clampedVol) > 0.005) el.volume = clampedVol;
          const shouldMute = gain <= 0.001 || !playing;
          if (el.muted !== shouldMute) el.muted = shouldMute;

          if (playing && !clip.speed.reverse && clip.speed.freezeFrameAt === null) {
            const clampedRate = Math.max(0.25, Math.min(4, effectiveRate));
            if (Math.abs(el.playbackRate - clampedRate) > 0.01) {
              el.playbackRate = clampedRate;
            }
            if (!el.seeking && Math.abs(el.currentTime - mediaTime) > 0.28) {
              el.currentTime = mediaTime;
            }
            if (el.paused && el.readyState >= 2) {
              void el.play().catch(() => {});
            }
          } else {
            if (!el.paused) el.pause();
            if (!el.seeking && Math.abs(el.currentTime - mediaTime) > 0.05) {
              el.currentTime = mediaTime;
            }
          }
        }
      } else if (clip.kind === 'audio') {
        const aud = audioElementsRef.current.get(clip.mediaId);
        if (aud) {
          usedAudioIds.add(clip.mediaId);
          const clampedVol = Math.max(0, Math.min(1, gain));
          if (Math.abs(aud.volume - clampedVol) > 0.005) aud.volume = clampedVol;
          const shouldMute = gain <= 0.001 || !playing;
          if (aud.muted !== shouldMute) aud.muted = shouldMute;
          if (playing) {
            const clampedRate = Math.max(0.25, Math.min(4, effectiveRate));
            if (Math.abs(aud.playbackRate - clampedRate) > 0.01) {
              aud.playbackRate = clampedRate;
            }
            if (Math.abs(aud.currentTime - mediaTime) > 0.25) {
              aud.currentTime = mediaTime;
            }
            if (aud.paused) {
              void aud.play().catch(() => {});
            }
          } else if (!aud.paused) {
            aud.pause();
          }
        }
      }
    }

    if (proxyActiveNow !== usingProxyRef.current) {
      usingProxyRef.current = proxyActiveNow;
      setUsingProxyAtPlayhead(proxyActiveNow);
    }

    for (const [id, el] of mediaElementsRef.current.entries()) {
      if (!usedVideoIds.has(id) && el instanceof HTMLVideoElement && !el.paused) {
        el.pause();
      }
    }
    for (const [id, aud] of audioElementsRef.current.entries()) {
      if (!usedAudioIds.has(id) && !aud.paused) {
        aud.pause();
      }
    }

    // Check bounded LRU frame cache when paused/scrubbing
    const frameIndex = Math.round(time * Math.max(1, curProject.fps));
    const cacheKey = buildPreviewFrameCacheKey(
      curProject.updatedAt,
      frameIndex,
      targetW,
      targetH,
      `${usedVideoIds.size}:${selectedPrimary ?? ''}`
    );

    if (!playing && usedVideoIds.size === 0) {
      const cachedFrame = frameCacheRef.current.get(cacheKey);
      if (cachedFrame) {
        const ctx = canvas.getContext('2d', { alpha: false });
        if (ctx) {
          ctx.drawImage(cachedFrame, 0, 0, targetW, targetH);
          if (scopesOpenRef.current) {
            setScopeFrameRevision((v) => v + 1);
          }
          return;
        }
      }
    }

    const renderStartMs = performance.now();
    renderFrameToCanvas(canvas, curProject, time, {
      compareBeforeAfter: curCompare,
      compareSplitX: curSplitX,
      selectedClipId: selectedPrimary,
      showTransformHandles: curShowHandles,
      mediaElements: mediaElementsRef.current,
      mediaAssets: curAssetMap,
    });
    const renderDurationMs = performance.now() - renderStartMs;

    // Notify Video Scopes only when open (throttled during playback so 60fps canvas never stalls)
    if (scopesOpenRef.current) {
      const nowBump = performance.now();
      if (!playing || nowBump - lastScopeBumpMsRef.current >= 80) {
        lastScopeBumpMsRef.current = nowBump;
        setScopeFrameRevision((v) => v + 1);
      }
    }

    // Cache paused composited frames asynchronously without blocking interaction
    if (!playing && usedVideoIds.size === 0 && typeof createImageBitmap === 'function') {
      void createImageBitmap(canvas)
        .then((bmp) => {
          frameCacheRef.current.set(cacheKey, bmp);
        })
        .catch(() => {});
    }

    // Collect real playback performance telemetry every ~1000ms during playback
    if (playing) {
      const tel = telemetryRef.current;
      const now = performance.now();
      if (tel.windowStartMs === 0) tel.windowStartMs = now;
      tel.renderedFrames += 1;
      tel.totalRenderMs += renderDurationMs;

      const elapsedMs = now - tel.windowStartMs;
      if (elapsedMs >= 1000 && tel.renderedFrames >= 4) {
        const actualFps = Number(((tel.renderedFrames * 1000) / elapsedMs).toFixed(1));
        const avgLatencyMs = Number((tel.totalRenderMs / tel.renderedFrames).toFixed(2));

        let droppedFramesDelta = 0;
        let totalFramesDelta = 0;

        for (const vidId of usedVideoIds) {
          const el = mediaElementsRef.current.get(vidId);
          if (el instanceof HTMLVideoElement && typeof el.getVideoPlaybackQuality === 'function') {
            const q = el.getVideoPlaybackQuality();
            const prev = tel.prevVideoQuality.get(vidId);
            if (prev) {
              droppedFramesDelta += Math.max(0, q.droppedVideoFrames - prev.dropped);
              totalFramesDelta += Math.max(0, q.totalVideoFrames - prev.total);
            }
            tel.prevVideoQuality.set(vidId, {
              dropped: q.droppedVideoFrames,
              total: q.totalVideoFrames,
            });
          }
        }

        const decoderDroppedRatio =
          totalFramesDelta > 0 ? Math.min(1, droppedFramesDelta / totalFramesDelta) : 0;

        curRecordSample({
          actualFps,
          targetFps: curProject.fps || 30,
          frameLatencyMs: avgLatencyMs,
          droppedFramesDelta,
          totalFramesDelta,
          decoderDroppedRatio,
          sampledAt: Date.now(),
        });

        tel.windowStartMs = now;
        tel.renderedFrames = 0;
        tel.totalRenderMs = 0;
      }
    }
  }, []);

  // Re-render when paused and project / media / handles / resolution change
  useEffect(() => {
    renderAtTime(useEditorStore.getState().playheadTime, isPlaying);
  }, [
    project,
    mediaAssets,
    isPlaying,
    selectedClipIds,
    compareBeforeAfter,
    compareSplitX,
    showTransformHandles,
    mediaVersion,
    activeResolution,
    renderAtTime,
  ]);

  // Direct RAF-coalesced subscription to playheadTime changes while paused (prevents mobile scrub stutter)
  useEffect(() => {
    let lastSeen = useEditorStore.getState().playheadTime;
    let scrubRafId = 0;
    const unsub = useEditorStore.subscribe((state) => {
      if (state.isPlaying) {
        lastSeen = state.playheadTime;
        return;
      }
      if (state.playheadTime !== lastSeen) {
        lastSeen = state.playheadTime;
        if (!scrubRafId) {
          scrubRafId = requestAnimationFrame(() => {
            scrubRafId = 0;
            const latest = useEditorStore.getState();
            if (!latest.isPlaying) {
              renderAtTime(latest.playheadTime, false);
            }
          });
        }
      }
    });
    return () => {
      if (scrubRafId) cancelAnimationFrame(scrubRafId);
      unsub();
    };
  }, [renderAtTime]);

  // Direct zero-React-rerender RAF playback loop with adaptive frame pacing for mobile & LOW-tier devices
  useEffect(() => {
    if (!isPlaying) {
      telemetryRef.current.windowStartMs = 0;
      telemetryRef.current.renderedFrames = 0;
      telemetryRef.current.totalRenderMs = 0;
      telemetryRef.current.prevVideoQuality.clear();

      for (const el of mediaElementsRef.current.values()) {
        if (el instanceof HTMLVideoElement && !el.paused) el.pause();
      }
      for (const aud of audioElementsRef.current.values()) {
        if (!aud.paused) aud.pause();
      }
      return;
    }

    telemetryRef.current.windowStartMs = performance.now();
    telemetryRef.current.renderedFrames = 0;
    telemetryRef.current.totalRenderMs = 0;
    telemetryRef.current.prevVideoQuality.clear();

    let rafId = 0;
    let lastTs = performance.now();
    let lastDrawTs = 0;

    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;
      const state = useEditorStore.getState();
      if (!state.isPlaying) return;

      const deps = renderDepsRef.current;
      const dur = deps.totalDuration;
      const nextTime = state.playheadTime + dt;
      if (dur > 0 && nextTime >= dur) {
        setPlayheadTime(dur);
        renderAtTime(dur, false);
        setIsPlaying(false);
        return;
      }
      setPlayheadTime(nextTime);

      // Pace canvas compositing to target project/device FPS so 60–120Hz screens do not double-draw
      const minFrameIntervalMs = computePreviewFrameIntervalMs(
        deps.project.fps,
        deps.deviceTier,
        deps.isMobileDevice
      );
      if (lastDrawTs === 0 || now - lastDrawTs >= minFrameIntervalMs) {
        lastDrawTs = now;
        renderAtTime(nextTime, true);
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, setIsPlaying, setPlayheadTime, renderAtTime]);

  // Direct canvas drag for transform repositioning (RAF-coalesced to prevent store flooding)
  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!showTransformHandles || selectedClipIds.length === 0) return;
    const curPlayhead = useEditorStore.getState().playheadTime;
    const sel = project.clips.find(
      (c) =>
        c.id === selectedClipIds[0] &&
        c.kind !== 'audio' &&
        c.kind !== 'effect' &&
        curPlayhead >= c.startTime &&
        curPlayhead <= c.startTime + c.duration
    );
    const canvas = canvasRef.current;
    if (!sel || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      clipId: sel.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: sel.transform.x,
      origY: sel.transform.y,
      scaleX: project.width / Math.max(1, rect.width),
      scaleY: project.height / Math.max(1, rect.height),
    };
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = Math.round((e.clientX - drag.startClientX) * drag.scaleX);
    const dy = Math.round((e.clientY - drag.startClientY) * drag.scaleY);
    pendingDragPosRef.current = {
      clipId: drag.clipId,
      x: drag.origX + dx,
      y: drag.origY + dy,
    };
    if (!dragRafRef.current) {
      dragRafRef.current = requestAnimationFrame(() => {
        dragRafRef.current = 0;
        const pos = pendingDragPosRef.current;
        if (pos) {
          updateClipTransform(pos.clipId, { x: pos.x, y: pos.y });
        }
      });
    }
  };

  const handleCanvasPointerUp = () => {
    dragRef.current = null;
    pendingDragPosRef.current = null;
  };

  const handleFullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void el.requestFullscreen?.();
    }
  };

  // Capture downsampled RGBA ImageData for Broadcast Video Scopes (Processed vs Original bypass)
  const captureScopeFrameData = useCallback(
    (sourceMode: ScopeSourceMode, maxW: number, maxH: number): ImageData | null => {
      const mainCanvas = canvasRef.current;
      if (!mainCanvas || mainCanvas.width === 0 || mainCanvas.height === 0) return null;

      let scratch = scopeScratchCanvasRef.current;
      if (!scratch) {
        scratch = document.createElement('canvas');
        scopeScratchCanvasRef.current = scratch;
      }
      const aspect = mainCanvas.width / Math.max(1, mainCanvas.height);
      let sw = maxW;
      let sh = Math.round(maxW / aspect);
      if (sh > maxH) {
        sh = maxH;
        sw = Math.round(maxH * aspect);
      }
      sw = Math.max(32, sw);
      sh = Math.max(24, sh);

      if (scratch.width !== sw || scratch.height !== sh) {
        scratch.width = sw;
        scratch.height = sh;
      }

      const sctx = scratch.getContext('2d', { willReadFrequently: true });
      if (!sctx) return null;

      if (sourceMode === 'original') {
        const deps = renderDepsRef.current;
        renderFrameToCanvas(scratch, deps.project, useEditorStore.getState().playheadTime, {
          compareBeforeAfter: false,
          compareSplitX: 0.5,
          selectedClipId: null,
          showTransformHandles: false,
          bypassColorAndEffects: true,
          mediaElements: mediaElementsRef.current,
          mediaAssets: deps.assetMap,
        });
      } else {
        sctx.drawImage(mainCanvas, 0, 0, sw, sh);
      }

      try {
        return sctx.getImageData(0, 0, sw, sh);
      } catch {
        return null;
      }
    },
    []
  );

  // Trigger an immediate scope measurement the instant the user opens the panel
  useEffect(() => {
    if (scopesPanelOpen) {
      setScopeFrameRevision((v) => v + 1);
    }
  }, [scopesPanelOpen]);

  const normalizedSetting = normalizePreviewQuality(project.previewQuality);

  return (
    <section
      ref={stageRef}
      aria-label="Video preview viewport"
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-[#080A0D]"
    >
      {/* Top viewport utility strip */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[#1D222D] bg-[#0D1015] px-3 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <label className="flex items-center gap-1.5 text-[11px] text-[#94A3B8]">
            <span className="hidden lg:inline">Aspect</span>
            <select
              aria-label="Aspect ratio"
              value={project.aspectRatio}
              onChange={(e) => setProjectSettings({ aspectRatio: e.target.value as AspectRatioKey })}
              className="rounded border border-[#252C38] bg-[#141821] px-1.5 py-0.5 text-[11px] text-white outline-none"
            >
              <option value="16:9">16:9</option>
              <option value="9:16">9:16</option>
              <option value="1:1">1:1</option>
              <option value="4:5">4:5</option>
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-[11px] text-[#94A3B8]">
            <span className="hidden lg:inline">Preview</span>
            <select
              aria-label="Preview quality"
              value={normalizedSetting}
              onChange={(e) => setPreviewQualitySetting(e.target.value as AdaptivePreviewSetting)}
              className="rounded border border-[#252C38] bg-[#141821] px-1.5 py-0.5 text-[11px] text-white outline-none"
            >
              <option value="adaptive">Adaptive ({activeResolution})</option>
              <option value="720p">720p HD</option>
              <option value="540p">540p</option>
              <option value="480p">480p</option>
              <option value="360p">360p Fast</option>
            </select>
          </label>

          {usingProxyAtPlayhead && (
            <span
              title="Playing cached editing proxy; final export always uses original full-resolution media"
              className="hidden rounded border border-sky-500/35 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] text-sky-300 sm:inline-block"
            >
              Proxy
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowTransformHandles(!showTransformHandles)}
            title="Toggle interactive transform handles"
            aria-label="Toggle transform handles"
            className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors ${
              showTransformHandles
                ? 'bg-[#1D2430] text-amber-400'
                : 'text-[#8692A6] hover:bg-[#171C25] hover:text-white'
            }`}
          >
            <Move className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">Handles</span>
          </button>

          <button
            type="button"
            onClick={() => setCompareBeforeAfter(!compareBeforeAfter)}
            title="Toggle Before/After colour comparison split"
            aria-label="Toggle Before After comparison"
            className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors ${
              compareBeforeAfter
                ? 'bg-amber-500/20 text-amber-300'
                : 'text-[#8692A6] hover:bg-[#171C25] hover:text-white'
            }`}
          >
            <SplitSquareHorizontal className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">Before/After</span>
          </button>

          <button
            type="button"
            data-testid="toggle-video-scopes-btn"
            onClick={() => setScopesPanelOpen(!scopesPanelOpen)}
            title="Toggle Broadcast Video Scopes (Waveform, RGB Parade, Vectorscope, Histogram)"
            aria-label="Toggle Video Scopes"
            aria-pressed={scopesPanelOpen}
            className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors ${
              scopesPanelOpen
                ? 'bg-emerald-500/20 text-emerald-300'
                : 'text-[#8692A6] hover:bg-[#171C25] hover:text-white'
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Scopes</span>
          </button>

          <button
            type="button"
            onClick={handleFullscreen}
            aria-label="Toggle fullscreen preview"
            title="Fullscreen preview"
            className="rounded p-1 text-[#8692A6] hover:bg-[#171C25] hover:text-white"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Main Canvas Stage */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3 sm:p-5">
        <div
          className="relative flex max-h-full max-w-full items-center justify-center border border-[#222834] bg-black shadow-2xl"
          style={{
            aspectRatio: `${project.width} / ${project.height}`,
            height: project.height >= project.width ? '100%' : 'auto',
            width: project.width > project.height ? '100%' : 'auto',
            maxHeight: '100%',
            maxWidth: '100%',
          }}
        >
          <canvas
            ref={canvasRef}
            data-testid="viewport-canvas"
            data-clips={project.clips.length}
            data-playing={isPlaying ? 'true' : 'false'}
            data-preview-resolution={activeResolution}
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onPointerUp={handleCanvasPointerUp}
            className="h-full w-full cursor-move object-contain"
          />

          {project.clips.length === 0 && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-4 text-center">
              <p className="text-sm font-semibold text-[#E2E8F0]">Canvas Ready</p>
              <p className="mt-1 max-w-xs text-xs text-[#7C8798]">
                Import media or generate a sample MP4 from the Media Bin to preview and edit in real time.
              </p>
            </div>
          )}

          {compareBeforeAfter && (
            <div className="absolute bottom-2 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded bg-black/80 px-2.5 py-1 text-[10px] text-[#CBD5E1]">
              <span>Split</span>
              <input
                type="range"
                aria-label="Before after split position"
                min={0.1}
                max={0.9}
                step={0.01}
                value={compareSplitX}
                onChange={(e) => setCompareSplitX(Number(e.target.value))}
                className="studio-slider w-24"
              />
            </div>
          )}
        </div>
      </div>

      {/* Professional Broadcast Video Scopes Dock (real-pixel Rec.709 analysis) */}
      {scopesPanelOpen && (
        <Suspense fallback={null}>
          <VideoScopesPanel
            captureFrameData={captureScopeFrameData}
            frameRevision={scopeFrameRevision}
            deviceTier={deviceTier}
            isMobile={isMobileDevice || (typeof window !== 'undefined' && window.innerWidth < 768)}
            onClose={() => setScopesPanelOpen(false)}
          />
        </Suspense>
      )}

      {/* Transport Controls Bar */}
      <div className="flex h-11 shrink-0 items-center justify-between border-t border-[#1D222D] bg-[#0D1015] px-4">
        <div ref={timecodeElRef} className="font-mono text-xs font-medium text-amber-400 tabular-nums">
          {secondsToTimecode(useEditorStore.getState().playheadTime, project.fps)}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              setPlayheadTime(0);
            }}
            aria-label="Jump to start"
            title="Start (Home)"
            className="flex h-8 w-8 items-center justify-center rounded text-[#CBD5E1] hover:bg-[#1B212C] hover:text-white"
          >
            <SkipBack className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => stepFrames(-1)}
            aria-label="Step back 1 frame"
            title="Previous frame (Left Arrow)"
            className="flex h-8 w-8 items-center justify-center rounded text-[#CBD5E1] hover:bg-[#1B212C] hover:text-white"
          >
            <StepBack className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={togglePlay}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            title="Play / Pause (Space)"
            className="flex h-8 w-10 items-center justify-center rounded bg-amber-500 text-[#0B0D10] hover:bg-amber-400"
          >
            {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 ml-0.5" />}
          </button>
          <button
            type="button"
            onClick={() => stepFrames(1)}
            aria-label="Step forward 1 frame"
            title="Next frame (Right Arrow)"
            className="flex h-8 w-8 items-center justify-center rounded text-[#CBD5E1] hover:bg-[#1B212C] hover:text-white"
          >
            <StepForward className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              setPlayheadTime(totalDuration);
            }}
            aria-label="Jump to end"
            title="End"
            className="flex h-8 w-8 items-center justify-center rounded text-[#CBD5E1] hover:bg-[#1B212C] hover:text-white"
          >
            <SkipForward className="h-4 w-4" />
          </button>
        </div>

        <div className="font-mono text-xs text-[#7C8798] tabular-nums">
          {secondsToTimecode(totalDuration, project.fps)}
        </div>
      </div>
    </section>
  );
});
ViewportPreview.displayName = 'ViewportPreview';
