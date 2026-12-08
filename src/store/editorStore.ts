import { create } from 'zustand';
import {
  createDefaultAudio,
  createDefaultColorGrade,
  createDefaultSpeed,
  createDefaultText,
  createDefaultTransform,
  createInitialProject,
  getDimensionsForAspectRatio,
  normalizePreviewQuality,
  type AIAutomationMode,
  type AIEditPlan,
  type AIMessage,
  type AspectRatioKey,
  type CaptionSegment,
  type CaptionStyle,
  type ClipEffect,
  type ClipTransition,
  type ColorGrade,
  type EasingType,
  type EffectType,
  type Keyframe,
  type KeyframeProperty,
  type MediaAsset,
  type PreviewQuality,
  type ProjectData,
  type StickerProps,
  type TextProps,
  type TimelineClip,
  type TimelineTrack,
  type TrackType,
  type TransformProps,
  type TransitionType,
} from '../types/project';
import {
  computeProjectDuration,
  insertClipWithRipple,
  MIN_CLIP_DURATION,
  overwriteClipOnTrack,
  rippleDeleteClips,
  snapToFrame,
  splitClipAtTime,
  trimClipBounds,
} from '../engine/timebase';
import { COLOR_PRESETS, EFFECT_CATALOG, PROJECT_TEMPLATES, STICKER_PRESETS, TEXT_PRESETS } from '../engine/presets';
import { buildApiAuthHeaders, resolveApiUrl } from '../platform/platformAdapter';
import { getFirebaseIdToken } from '../storage/firebase';
import { analyzeAudioBlob } from '../engine/audio';
import { applyAIEditPlan } from '../engine/aiOperations';
import { parseSRT } from '../engine/srt';
import type { EffectApplyAction } from '../engine/effectRegistry';
import {
  clearProjectProxyBlobs,
  clearRecoverySnapshot,
  deleteLocalMediaBlob,
  deleteLocalProject,
  loadAllLocalProjects,
  loadLastLocalProject,
  loadLocalSetting,
  loadProjectMediaBlobs,
  loadRecoverySnapshot,
  saveLocalMediaBlob,
  saveLocalProject,
  saveLocalSetting,
  saveRecoverySnapshot,
} from '../storage/localDb';
import {
  createProjectBackupPayload,
  findMissingMediaAssets,
  parseAndValidateProjectBackup,
} from '../engine/projectBackup';
import {
  checkImportedMediaCompatibility,
  probeBrowserCodecSupport,
} from '../engine/mediaCodecSupport';
import { deviceCapabilityManager } from '../engine/deviceCapabilityManager';
import { classifyDeviceTier, evaluateProjectWorkload, resolveHybridProcessingMode } from '../engine/hybridDecision';
import {
  AdaptivePreviewController,
  createInitialAdaptivePreviewState,
} from '../engine/adaptivePreview';
import {
  computeMediaFingerprint,
  proxyMediaManager,
  shouldGenerateProxyForAsset,
} from '../engine/proxyManager';
import { renderThumbnailOffMainThread } from '../engine/mediaWorkerClient';
import {
  CloudQuotaExceededError,
  requestCloudPreviewProxy,
  resumableUploadMediaBlob,
} from '../engine/processingOrchestrator';
import type {
  AdaptivePreviewSetting,
  AdaptivePreviewState,
  BackgroundTaskProgress,
  DeviceCapabilitiesReport,
  FreeCloudQuotaSnapshot,
  HybridModeResolution,
  PlaybackPerformanceSample,
  ProcessingPreference,
  ProjectWorkloadProfile,
  ProxyAssetStatus,
} from '../types/hybrid';
import {
  type DualEngineBenchmarkSuiteResult,
  type EngineModePreference,
  runDualEngineBenchmark,
} from '../engine/dualEngine';
import {
  type ResourceManagerSnapshot,
  sharedResourceManager,
} from '../engine/resourceManager';
import {
  type RustBridgeStatus,
  rustEngineBridge,
} from '../engine/rustBridge';
import {
  insertRippleHybrid,
  overwriteClipHybrid,
  rippleDeleteHybrid,
  shouldUseRustForTimelineOp,
  splitClipHybrid,
  trimClipHybrid,
} from '../engine/hybridTimelineOps';

export type LeftSidebarTab =
  | 'media'
  | 'audio'
  | 'text'
  | 'captions'
  | 'stickers'
  | 'effects'
  | 'transitions'
  | 'filters'
  | 'templates'
  | 'ai';

export type InspectorTab = 'transform' | 'speed' | 'animation' | 'color' | 'audio' | 'effects';

export interface ToastNotice {
  id: number;
  type: 'info' | 'success' | 'error';
  message: string;
}

interface EditorState {
  project: ProjectData;
  savedProjects: ProjectData[];
  mediaAssets: MediaAsset[];
  mediaBlobs: Record<string, Blob>;
  selectedClipIds: string[];
  selectedTrackId: string | null;
  playheadTime: number;
  isPlaying: boolean;
  zoomPxPerSec: number;
  snappingEnabled: boolean;
  rippleMode: boolean;
  editMode: 'select' | 'insert' | 'overwrite';
  compareBeforeAfter: boolean;
  compareSplitX: number;
  showTransformHandles: boolean;
  activeLeftTab: LeftSidebarTab;
  activeInspectorTab: InspectorTab;
  clipboard: TimelineClip[];
  historyPast: ProjectData[];
  historyFuture: ProjectData[];
  saveStatus: 'saved' | 'saving' | 'unsaved';
  pendingRecovery: { project: ProjectData; savedAt: number } | null;
  isHydrated: boolean;
  isImporting: boolean;
  aiMessages: AIMessage[];
  isAIBusy: boolean;
  toast: ToastNotice | null;

  // Intelligent Hybrid Processing Engine & Limited-Free-Cloud Quota state
  processingPreference: ProcessingPreference;
  deviceCapabilities: DeviceCapabilitiesReport | null;
  workloadProfile: ProjectWorkloadProfile;
  hybridResolution: HybridModeResolution | null;
  isEvaluatingHardware: boolean;
  cloudQuota: FreeCloudQuotaSnapshot | null;
  isRefreshingQuota: boolean;
  adaptivePreview: AdaptivePreviewState;
  proxyStatuses: Record<string, ProxyAssetStatus>;
  backgroundTasks: BackgroundTaskProgress[];

  // Frame capture callback registered by ViewportPreview for Gemini multimodal input
  frameCaptureFn: (() => string | null) | null;
  registerFrameCapture: (fn: (() => string | null) | null) => void;

  // Effect Preview Lab & Broadcast Video Scopes UI state
  scopesPanelOpen: boolean;
  setScopesPanelOpen: (open: boolean) => void;
  activeEffectPreviewId: string | null;
  openEffectPreview: (effectId: string) => void;
  closeEffectPreview: () => void;
  applyEffectRegistryAction: (action: EffectApplyAction, label?: string) => void;

  // Dual-Engine Hybrid Coordinator & Shared Adaptive Resource Manager state
  engineModePreference: EngineModePreference;
  rustBridgeStatus: RustBridgeStatus;
  resourceSnapshot: ResourceManagerSnapshot;
  lastEngineBenchmark: DualEngineBenchmarkSuiteResult | null;
  isRunningEngineBenchmark: boolean;

  // Hybrid processing, adaptive preview, proxy & free-tier quota controls
  initHybridProcessing: (forceRefresh?: boolean) => Promise<void>;
  setProcessingPreference: (pref: ProcessingPreference) => Promise<void>;
  setEngineModePreference: (mode: EngineModePreference) => Promise<void>;
  runLocalEngineBenchmark: () => Promise<DualEngineBenchmarkSuiteResult>;
  releaseUnusedCaches: () => number;
  setPreviewQualitySetting: (setting: AdaptivePreviewSetting) => void;
  recordPlaybackSample: (sample: PlaybackPerformanceSample) => void;
  reevaluateHybridState: (isOnlineOverride?: boolean) => void;
  fetchCloudQuota: () => Promise<FreeCloudQuotaSnapshot | null>;
  setCloudQuota: (quota: FreeCloudQuotaSnapshot) => void;
  clearCloudWorkspaceStorage: () => Promise<void>;
  clearCachedProxies: () => Promise<void>;
  generateProxyForAsset: (mediaId: string) => Promise<void>;
  updateAssetServerSync: (localMediaId: string, serverMediaId: string, serverUrl: string) => void;

  // Lifecycle, crash recovery, backup & persistence
  hydrateFromStorage: () => Promise<void>;
  saveProjectNow: () => Promise<void>;
  flushRecoverySnapshot: () => void;
  restoreRecoverySnapshot: () => Promise<void>;
  dismissRecoverySnapshot: () => Promise<void>;
  exportProjectBackupJson: () => string;
  importProjectBackupJson: (rawJson: string) => Promise<{ ok: boolean; error?: string; missingMediaCount?: number }>;
  createNewProject: (name?: string) => Promise<void>;
  loadProjectById: (projectId: string) => Promise<void>;
  loadCloudProjectData: (projectData: ProjectData) => Promise<void>;
  deleteSavedProject: (projectId: string) => Promise<void>;
  setProjectName: (name: string) => void;
  setProjectSettings: (patch: { fps?: number; aspectRatio?: AspectRatioKey; previewQuality?: PreviewQuality; backgroundColor?: string; customWidth?: number; customHeight?: number }) => void;

  // UI state
  setActiveLeftTab: (tab: LeftSidebarTab) => void;
  setActiveInspectorTab: (tab: InspectorTab) => void;
  setPlayheadTime: (time: number) => void;
  stepFrames: (deltaFrames: number) => void;
  setIsPlaying: (playing: boolean) => void;
  togglePlay: () => void;
  setZoomPxPerSec: (zoom: number) => void;
  setSnappingEnabled: (enabled: boolean) => void;
  setRippleMode: (enabled: boolean) => void;
  setEditMode: (mode: 'select' | 'insert' | 'overwrite') => void;
  setCompareBeforeAfter: (enabled: boolean) => void;
  setCompareSplitX: (x: number) => void;
  setShowTransformHandles: (show: boolean) => void;
  selectClips: (ids: string[], append?: boolean) => void;
  selectTrack: (trackId: string | null) => void;
  showToast: (type: ToastNotice['type'], message: string) => void;
  clearToast: () => void;

  // History
  undo: () => void;
  redo: () => void;

  // Media management
  importMediaFiles: (files: FileList | File[]) => Promise<void>;
  relinkMediaAsset: (missingMediaId: string, file: File) => Promise<void>;
  importRecordedAudioBlob: (blob: Blob, name?: string) => Promise<void>;
  generateSampleMedia: (variant?: 'cinematic' | 'neon_action' | 'studio_beat') => Promise<MediaAsset | null>;
  renameMediaAsset: (mediaId: string, newName: string) => Promise<void>;
  deleteMediaAsset: (mediaId: string) => Promise<void>;
  detectBeatsForMedia: (mediaId: string) => Promise<void>;

  // Timeline operations
  addMediaToTimeline: (mediaId: string, startTime?: number, trackId?: string) => void;
  addTextPresetToTimeline: (presetId?: string) => void;
  addStickerPresetToTimeline: (presetId: string) => void;
  addEffectToSelectionOrTrack: (effectType: EffectType) => void;
  moveClip: (clipId: string, newStartTime: number, newTrackId?: string) => void;
  trimClip: (clipId: string, edge: 'left' | 'right', newTime: number) => void;
  splitSelectedAtPlayhead: () => void;
  deleteSelectedClips: () => void;
  duplicateSelectedClips: () => void;
  copySelectedClips: () => void;
  pasteClipsAtPlayhead: () => void;
  groupSelectedClips: () => void;
  ungroupSelectedClips: () => void;
  extractAudioFromSelectedClip: () => void;

  // Track controls
  addTrack: (type: TrackType) => void;
  reorderTrack: (trackId: string, direction: 'up' | 'down') => void;
  toggleTrackProp: (trackId: string, prop: 'locked' | 'visible' | 'muted' | 'solo') => void;

  // Clip property editors
  updateClipTransform: (clipId: string, patch: Partial<TransformProps>) => void;
  updateClipColor: (clipId: string, patch: Partial<ColorGrade>) => void;
  applyColorPresetToClip: (clipId: string, presetId: string) => void;
  updateClipSpeed: (clipId: string, patch: Partial<TimelineClip['speed']>) => void;
  freezeFrameAtPlayhead: (clipId: string) => void;
  updateClipAudio: (clipId: string, patch: Partial<TimelineClip['audio']>) => void;
  updateClipText: (clipId: string, patch: Partial<TextProps>) => void;
  updateClipSticker: (clipId: string, patch: Partial<StickerProps>) => void;
  updateClipEffect: (clipId: string, effectId: string, patch: Partial<ClipEffect>) => void;
  removeClipEffect: (clipId: string, effectId: string) => void;
  setClipTransition: (clipId: string, edge: 'in' | 'out', transition: ClipTransition | null) => void;

  // Keyframes
  upsertKeyframe: (clipId: string, property: KeyframeProperty, localTime: number, value: number, easing?: EasingType, bezier?: [number, number, number, number]) => void;
  updateKeyframe: (clipId: string, keyframeId: string, patch: Partial<Keyframe>) => void;
  removeKeyframe: (clipId: string, keyframeId: string) => void;

  // Captions
  addCaption: (text?: string) => void;
  updateCaption: (captionId: string, patch: Partial<CaptionSegment>) => void;
  deleteCaption: (captionId: string) => void;
  importSRTCaptions: (srtContent: string) => void;
  updateCaptionStyle: (patch: Partial<CaptionStyle>) => void;
  setCaptionsFromTranscription: (segments: CaptionSegment[]) => void;

  // Templates & AI Studio
  applyProjectTemplate: (templateId: string) => void;
  sendAIInstruction: (instruction: string, mode?: AIAutomationMode, includeFrame?: boolean) => Promise<void>;
  applyProposedAIPlan: (messageId: string) => void;
}

const SUPPORTED_EXTENSIONS = new Set([
  'mp4', 'mov', 'webm', 'mkv', 'mp3', 'wav', 'aac', 'm4a', 'ogg', 'png', 'jpg', 'jpeg', 'webp',
]);

const EMERGENCY_RECOVERY_KEY = 'frameforge_emergency_recovery_v1';

let autosaveTimer: ReturnType<typeof setTimeout> | null = null;

function writeEmergencyRecoverySync(project: ProjectData) {
  if (typeof window === 'undefined') return;
  try {
    const serialized = JSON.stringify({ project, savedAt: Date.now() });
    if (serialized.length < 2 * 1024 * 1024) {
      window.localStorage.setItem(EMERGENCY_RECOVERY_KEY, serialized);
    }
  } catch {
    // Ignore localStorage quota/privacy errors; IndexedDB recovery remains active
  }
}

function readEmergencyRecoverySync(): { project: ProjectData; savedAt: number } | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(EMERGENCY_RECOVERY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { project?: ProjectData; savedAt?: number };
    if (parsed?.project?.id && typeof parsed.savedAt === 'number') {
      return { project: parsed.project, savedAt: parsed.savedAt };
    }
    return null;
  } catch {
    return null;
  }
}

function clearEmergencyRecoverySync() {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(EMERGENCY_RECOVERY_KEY);
  } catch {
    // ignore
  }
}

function scheduleAutosave(getState: () => EditorState) {
  // Immediately snapshot unsaved work so sudden tab crash/reload never loses recent edits
  const currentProject = getState().project;
  writeEmergencyRecoverySync(currentProject);
  void saveRecoverySnapshot(currentProject).catch(() => {});

  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    void getState().saveProjectNow();
  }, 850);
}

async function generateThumbnailForFile(_file: Blob, type: 'video' | 'audio' | 'image', objectUrl: string): Promise<{
  thumbnailUrl?: string;
  width: number;
  height: number;
  duration: number;
}> {
  if (type === 'image') {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 240 / Math.max(img.naturalWidth || 1, 1));
        const w = Math.max(32, Math.round(img.naturalWidth * scale));
        const h = Math.max(32, Math.round(img.naturalHeight * scale));
        void renderThumbnailOffMainThread(img, w, h, 0.72)
          .then(({ dataUrl }) =>
            resolve({
              thumbnailUrl: dataUrl,
              width: img.naturalWidth || 1280,
              height: img.naturalHeight || 720,
              duration: 5,
            })
          )
          .catch(() =>
            resolve({
              width: img.naturalWidth || 1280,
              height: img.naturalHeight || 720,
              duration: 5,
            })
          );
      };
      img.onerror = () => resolve({ width: 1280, height: 720, duration: 5 });
      img.src = objectUrl;
    });
  }

  if (type === 'video') {
    return new Promise((resolve) => {
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.muted = true;
      video.playsInline = true;
      let done = false;

      const finish = (thumb?: string) => {
        if (done) return;
        done = true;
        const w = video.videoWidth || 1280;
        const h = video.videoHeight || 720;
        const d = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 5;
        video.removeAttribute('src');
        video.load();
        resolve({ thumbnailUrl: thumb, width: w, height: h, duration: d });
      };

      video.onloadeddata = () => {
        video.currentTime = Math.min(0.4, (video.duration || 1) * 0.15);
      };
      video.onseeked = () => {
        const vw = video.videoWidth || 320;
        const vh = video.videoHeight || 180;
        const scale = Math.min(1, 240 / vw);
        const tw = Math.max(32, Math.round(vw * scale));
        const th = Math.max(32, Math.round(vh * scale));
        void renderThumbnailOffMainThread(video, tw, th, 0.72)
          .then(({ dataUrl }) => finish(dataUrl))
          .catch(() => finish(undefined));
      };
      video.onerror = () => finish(undefined);
      setTimeout(() => finish(undefined), 3500);
      video.src = objectUrl;
    });
  }

  // Audio duration via HTMLAudioElement
  return new Promise((resolve) => {
    const audio = new Audio();
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => {
      resolve({
        width: 0,
        height: 0,
        duration: Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 5,
      });
    };
    audio.onerror = () => resolve({ width: 0, height: 0, duration: 5 });
    setTimeout(() => resolve({ width: 0, height: 0, duration: 5 }), 2500);
    audio.src = objectUrl;
  });
}

function classifyMediaType(fileName: string, mimeType: string): 'video' | 'audio' | 'image' | null {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  if (!SUPPORTED_EXTENSIONS.has(ext) && !mimeType.startsWith('video/') && !mimeType.startsWith('audio/') && !mimeType.startsWith('image/')) {
    return null;
  }
  if (mimeType.startsWith('video/') || ['mp4', 'mov', 'webm', 'mkv'].includes(ext)) return 'video';
  if (mimeType.startsWith('audio/') || ['mp3', 'wav', 'aac', 'm4a', 'ogg'].includes(ext)) return 'audio';
  if (mimeType.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp'].includes(ext)) return 'image';
  return null;
}

export const useEditorStore = create<EditorState>((set, get) => {
  const initialProject = createInitialProject('FrameForge Cut 01');

  let lastCoalesceKey: string | null = null;
  let lastCoalesceTs = 0;
  let trimRequestSeq = 0;

  const commitProject = (
    updater: (prev: ProjectData) => ProjectData,
    recordHistory = true,
    coalesceKey?: string
  ) => {
    set((state) => {
      const now = Date.now();
      const nextProject = { ...updater(state.project), updatedAt: now };

      // Coalesce rapid continuous slider/drag edits (within 350ms) so history isn't flooded and memory stays lean
      const shouldPushHistory =
        recordHistory &&
        !(coalesceKey && coalesceKey === lastCoalesceKey && now - lastCoalesceTs < 350);
      if (recordHistory) {
        lastCoalesceKey = coalesceKey ?? null;
        lastCoalesceTs = now;
      }

      const historyPast = shouldPushHistory
        ? [...state.historyPast.slice(-59), state.project]
        : state.historyPast;

      // Skip redundant workload/hybrid recalculations during continuous transform/color/audio drags
      let workloadProfile = state.workloadProfile;
      let hybridResolution = state.hybridResolution;
      if (!coalesceKey) {
        const computedWorkload = evaluateProjectWorkload(nextProject);
        const workloadChanged =
          computedWorkload.complexityScore !== state.workloadProfile.complexityScore ||
          computedWorkload.exceedsWeakDesktopThreshold !== state.workloadProfile.exceedsWeakDesktopThreshold ||
          computedWorkload.clipCount !== state.workloadProfile.clipCount ||
          computedWorkload.totalTrackCount !== state.workloadProfile.totalTrackCount ||
          computedWorkload.activeEffectCount !== state.workloadProfile.activeEffectCount;
        if (workloadChanged) {
          workloadProfile = computedWorkload;
          if (state.deviceCapabilities) {
            const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
            const computedRes = resolveHybridProcessingMode(
              state.deviceCapabilities,
              workloadProfile,
              state.processingPreference,
              isOnline,
              state.cloudQuota
            );
            if (
              !state.hybridResolution ||
              computedRes.activeMode !== state.hybridResolution.activeMode ||
              computedRes.summary !== state.hybridResolution.summary ||
              computedRes.isQuotaFallbackLocal !== state.hybridResolution.isQuotaFallbackLocal
            ) {
              hybridResolution = computedRes;
            }
          }
        }
      }

      return {
        project: nextProject,
        historyPast,
        historyFuture: shouldPushHistory ? [] : state.historyFuture,
        saveStatus: 'unsaved',
        workloadProfile,
        hybridResolution,
      };
    });
    scheduleAutosave(get);
  };

  const adaptiveController = new AdaptivePreviewController('adaptive');

  const upsertBackgroundTask = (task: BackgroundTaskProgress) => {
    set((state) => {
      const filtered = state.backgroundTasks.filter((t) => t.id !== task.id);
      const next = [task, ...filtered].slice(0, 6);
      return { backgroundTasks: next };
    });
  };

  const enqueueProxyForAssetInternal = (
    asset: MediaAsset,
    blob: Blob,
    force = false
  ) => {
    if (asset.type !== 'video') return;
    const state = get();
    const caps = state.deviceCapabilities;
    const tier = caps ? caps.deviceTier ?? classifyDeviceTier(caps) : 'MEDIUM';
    const deviceClass = caps?.deviceClass ?? 'desktop';
    const rec = shouldGenerateProxyForAsset(asset, tier, deviceClass);
    const fingerprint = asset.sourceFingerprint || computeMediaFingerprint(asset);

    if (!force && !rec.needed) {
      set((s) => ({
        proxyStatuses: {
          ...s.proxyStatuses,
          [asset.id]: {
            mediaId: asset.id,
            state: 'skipped',
            progress: 100,
            resolution: rec.targetResolution,
            sourceFingerprint: fingerprint,
            reason: rec.reason,
            updatedAt: Date.now(),
          },
        },
      }));
      return;
    }

    const preferCloudProxy = Boolean(
      state.hybridResolution?.activeMode === 'cloud' &&
        asset.serverMediaId &&
        (!state.cloudQuota || state.cloudQuota.canAcceptCloudProxy)
    );

    proxyMediaManager.enqueue({
      projectId: state.project.id,
      asset: { ...asset, sourceFingerprint: fingerprint },
      sourceBlob: blob,
      targetResolution: rec.targetResolution,
      preferCloudProxy,
      onStatus: (status) => {
        set((s) => ({
          proxyStatuses: { ...s.proxyStatuses, [asset.id]: status },
        }));
        if (status.state === 'generating' || status.state === 'queued') {
          upsertBackgroundTask({
            id: `proxy_${asset.id}`,
            label: `Proxy (${status.resolution || rec.targetResolution}): ${asset.name}`,
            taskType: 'proxy_generation',
            location: status.source === 'free-cloud-ffmpeg' ? 'free-cloud' : 'local-main',
            progress: status.progress,
            status: 'running',
            updatedAt: Date.now(),
          });
        } else {
          upsertBackgroundTask({
            id: `proxy_${asset.id}`,
            label: `Proxy (${status.resolution || rec.targetResolution}): ${asset.name}`,
            taskType: 'proxy_generation',
            location: status.source === 'free-cloud-ffmpeg' ? 'free-cloud' : 'local-main',
            progress: status.state === 'ready' ? 100 : status.progress,
            status: status.state === 'error' ? 'failed' : 'completed',
            updatedAt: Date.now(),
          });
        }
      },
      onReady: (proxyObjectUrl, resolution, fp) => {
        set((s) => ({
          mediaAssets: s.mediaAssets.map((a) =>
            a.id === asset.id
              ? { ...a, proxyObjectUrl, proxyResolution: resolution, sourceFingerprint: fp }
              : a
          ),
        }));
      },
    });
  };

  const revokeMediaAssetsUrls = (assets: MediaAsset[]) => {
    for (const a of assets) {
      if (a.objectUrl) URL.revokeObjectURL(a.objectUrl);
      if (a.proxyObjectUrl) URL.revokeObjectURL(a.proxyObjectUrl);
    }
    proxyMediaManager.revokeAllProxyUrls();
  };

  return {
    project: initialProject,
    savedProjects: [],
    mediaAssets: [],
    mediaBlobs: {},
    selectedClipIds: [],
    selectedTrackId: 'trk_vid_1',
    playheadTime: 0,
    isPlaying: false,
    zoomPxPerSec: 84,
    snappingEnabled: true,
    rippleMode: false,
    editMode: 'select',
    compareBeforeAfter: false,
    compareSplitX: 0.5,
    showTransformHandles: true,
    activeLeftTab: 'media',
    activeInspectorTab: 'transform',
    clipboard: [],
    historyPast: [],
    historyFuture: [],
    saveStatus: 'saved',
    pendingRecovery: null,
    isHydrated: false,
    isImporting: false,
    aiMessages: [],
    isAIBusy: false,
    toast: null,
    processingPreference: 'auto',
    deviceCapabilities: null,
    workloadProfile: evaluateProjectWorkload(initialProject),
    hybridResolution: null,
    isEvaluatingHardware: false,
    cloudQuota: null,
    isRefreshingQuota: false,
    adaptivePreview: createInitialAdaptivePreviewState('adaptive'),
    proxyStatuses: {},
    backgroundTasks: [],
    frameCaptureFn: null,
    scopesPanelOpen: false,
    activeEffectPreviewId: null,
    engineModePreference: 'automatic',
    rustBridgeStatus: rustEngineBridge.getStatus(),
    resourceSnapshot: sharedResourceManager.getSnapshot(),
    lastEngineBenchmark: null,
    isRunningEngineBenchmark: false,

    registerFrameCapture: (fn) => set({ frameCaptureFn: fn }),
    setScopesPanelOpen: (open) => set({ scopesPanelOpen: open }),
    openEffectPreview: (effectId) => set({ activeEffectPreviewId: effectId }),
    closeEffectPreview: () => set({ activeEffectPreviewId: null }),

    applyEffectRegistryAction: (action, label) => {
      const state = get();
      const targetClip =
        state.project.clips.find((c) => state.selectedClipIds.includes(c.id)) ??
        state.project.clips.find((c) => c.kind === 'video' || c.kind === 'image') ??
        state.project.clips[0] ??
        null;

      if (action.kind === 'add_effect') {
        const fxMeta = EFFECT_CATALOG.find((e) => e.type === action.effectType);
        const fxName = label || fxMeta?.label || action.effectType;
        if (targetClip && targetClip.kind !== 'audio') {
          commitProject((p) => ({
            ...p,
            clips: p.clips.map((c) => {
              if (c.id !== targetClip.id) return c;
              const existing = c.effects.find((e) => e.type === action.effectType);
              if (existing) {
                return {
                  ...c,
                  effects: c.effects.map((e) =>
                    e.id === existing.id ? { ...e, enabled: true, intensity: action.intensity } : e
                  ),
                };
              }
              return {
                ...c,
                effects: [
                  ...c.effects,
                  {
                    id: `fx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
                    type: action.effectType,
                    label: fxName,
                    intensity: action.intensity,
                    enabled: true,
                  },
                ],
              };
            }),
          }));
          get().showToast('success', `Applied ${fxName} (${action.intensity}%) to ${targetClip.name}`);
        } else {
          // Place an adjustment effect clip on the effect track when no clip is selected
          get().addEffectToSelectionOrTrack(action.effectType);
          const latest = get();
          const newest = latest.project.clips[latest.project.clips.length - 1];
          if (newest && newest.effects.length > 0) {
            const firstFx = newest.effects[newest.effects.length - 1];
            get().updateClipEffect(newest.id, firstFx.id, { intensity: action.intensity });
          }
        }
        return;
      }

      if (action.kind === 'set_transition') {
        if (!targetClip) {
          get().showToast('info', 'Add and select a clip on the timeline to apply a transition.');
          return;
        }
        get().setClipTransition(targetClip.id, action.edge, {
          type: action.transitionType,
          duration: action.duration,
          intensity: action.intensity,
        });
        get().showToast(
          'success',
          `Applied ${label || action.transitionType} (${action.edge.toUpperCase()} · ${action.duration}s) to ${targetClip.name}`
        );
        return;
      }

      if (action.kind === 'apply_color_grade') {
        if (!targetClip) {
          get().showToast('info', 'Add a video or image clip to the timeline before applying colour grading.');
          return;
        }
        if (action.presetId) {
          get().applyColorPresetToClip(targetClip.id, action.presetId);
        }
        if (Object.keys(action.patch).length > 0) {
          get().updateClipColor(targetClip.id, action.patch);
        }
        get().showToast('success', `Applied ${label || 'Colour Grade'} to ${targetClip.name}`);
        return;
      }

      if (action.kind === 'add_text') {
        get().addTextPresetToTimeline(action.presetId);
        const latest = get();
        const createdId = latest.selectedClipIds[0];
        if (createdId && Object.keys(action.textPatch).length > 0) {
          get().updateClipText(createdId, action.textPatch);
        }
        get().showToast('success', `Inserted ${label || 'Text Title'} at playhead`);
        return;
      }

      if (action.kind === 'add_sticker') {
        get().addStickerPresetToTimeline(action.presetId);
        const latest = get();
        const createdId = latest.selectedClipIds[0];
        if (createdId && Object.keys(action.stickerPatch).length > 0) {
          get().updateClipSticker(createdId, action.stickerPatch);
        }
        get().showToast('success', `Inserted ${label || 'Graphic Overlay'} at playhead`);
        return;
      }

      if (action.kind === 'update_audio') {
        const audioTarget =
          state.project.clips.find(
            (c) => state.selectedClipIds.includes(c.id) && (c.kind === 'audio' || c.kind === 'video')
          ) ??
          state.project.clips.find((c) => c.kind === 'audio' || c.kind === 'video') ??
          null;
        if (!audioTarget) {
          get().showToast('info', 'Add a video or audio clip to the timeline to apply audio effects.');
          return;
        }
        get().updateClipAudio(audioTarget.id, action.audioPatch);
        get().showToast('success', `Applied ${label || 'Audio Effect'} to ${audioTarget.name}`);
      }
    },

    setCloudQuota: (quota) => {
      set((state) => {
        const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
        const hybridResolution = state.deviceCapabilities
          ? resolveHybridProcessingMode(
              state.deviceCapabilities,
              state.workloadProfile,
              state.processingPreference,
              isOnline,
              quota
            )
          : state.hybridResolution;
        return { cloudQuota: quota, hybridResolution };
      });
    },

    fetchCloudQuota: async () => {
      set({ isRefreshingQuota: true });
      try {
        const headers = await buildApiAuthHeaders(undefined, getFirebaseIdToken);
        const resp = await fetch(resolveApiUrl('/api/cloud/quota'), { headers });
        if (!resp.ok) {
          set({ isRefreshingQuota: false });
          return null;
        }
        const data = (await resp.json()) as { quota?: FreeCloudQuotaSnapshot };
        if (data.quota) {
          get().setCloudQuota(data.quota);
        }
        set({ isRefreshingQuota: false });
        return data.quota ?? null;
      } catch {
        set({ isRefreshingQuota: false });
        return null;
      }
    },

    clearCloudWorkspaceStorage: async () => {
      try {
        const headers = await buildApiAuthHeaders(undefined, getFirebaseIdToken);
        const resp = await fetch(resolveApiUrl('/api/cloud/storage/cleanup'), {
          method: 'POST',
          headers,
        });
        const data = (await resp.json()) as {
          ok?: boolean;
          removedItems?: number;
          quota?: FreeCloudQuotaSnapshot;
          error?: string;
        };
        if (data.quota) get().setCloudQuota(data.quota);
        if (!resp.ok) {
          get().showToast('error', data.error || 'Could not clear temporary cloud workspace.');
          return;
        }
        // Reset server references on media assets since temporary cloud copies were removed (local IndexedDB copies stay intact!)
        set((state) => ({
          mediaAssets: state.mediaAssets.map((a) => ({
            ...a,
            serverMediaId: undefined,
            serverUrl: undefined,
            proxyUrl: undefined,
          })),
        }));
        get().showToast(
          'success',
          `Cleared ${data.removedItems ?? 0} temporary cloud file(s). Local IndexedDB media remains intact.`
        );
      } catch {
        get().showToast('error', 'Failed to clear cloud workspace storage.');
      }
    },

    initHybridProcessing: async (forceRefresh = false) => {
      set({ isEvaluatingHardware: true });
      try {
        const [savedPref, savedPreviewSetting, savedEngineMode] = await Promise.all([
          loadLocalSetting('processingModePreference'),
          loadLocalSetting('previewQualitySetting'),
          loadLocalSetting('engineModePreference'),
        ]);
        const preference: ProcessingPreference =
          savedPref === 'local' || savedPref === 'cloud' || savedPref === 'auto'
            ? savedPref
            : get().processingPreference;
        const engineMode: EngineModePreference =
          savedEngineMode === 'automatic' || savedEngineMode === 'pro' || savedEngineMode === 'lite'
            ? savedEngineMode
            : get().engineModePreference;

        const normalizedPreview = normalizePreviewQuality(
          savedPreviewSetting || get().project.previewQuality
        );
        const nextAdaptive = adaptiveController.setSetting(normalizedPreview);

        const [capabilities, quota, rustStatus] = await Promise.all([
          deviceCapabilityManager.inspect(forceRefresh),
          get().fetchCloudQuota(),
          rustEngineBridge.probe(forceRefresh),
        ]);
        sharedResourceManager.setLiteMode(engineMode === 'lite');
        const resourceSnapshot = sharedResourceManager.updateTelemetry({
          deviceMemoryGBHint: capabilities.deviceMemoryGB,
          playbackTelemetry: capabilities.playbackTelemetry ?? null,
          activeClipCount: get().project.clips.length,
        });

        const workload = evaluateProjectWorkload(get().project);
        const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
        const resolution = resolveHybridProcessingMode(
          capabilities,
          workload,
          preference,
          isOnline,
          quota ?? get().cloudQuota
        );

        set((s) => ({
          processingPreference: preference,
          engineModePreference: engineMode,
          rustBridgeStatus: rustStatus,
          resourceSnapshot,
          deviceCapabilities: capabilities,
          workloadProfile: workload,
          hybridResolution: resolution,
          adaptivePreview: nextAdaptive,
          project: { ...s.project, previewQuality: normalizedPreview },
          isEvaluatingHardware: false,
        }));
      } catch {
        set({ isEvaluatingHardware: false });
      }
    },

    setEngineModePreference: async (mode) => {
      await saveLocalSetting('engineModePreference', mode).catch(() => {});
      const rustStatus = await rustEngineBridge.probe();
      sharedResourceManager.setLiteMode(mode === 'lite');
      const caps = get().deviceCapabilities;
      const resourceSnapshot = sharedResourceManager.updateTelemetry({
        deviceMemoryGBHint: caps?.deviceMemoryGB ?? null,
        playbackTelemetry: caps?.playbackTelemetry ?? null,
        activeClipCount: get().project.clips.length,
      });

      // Never mutate or strip project content when switching engine modes
      set({
        engineModePreference: mode,
        rustBridgeStatus: rustStatus,
        resourceSnapshot,
      });

      if (mode === 'lite') {
        get().showToast(
          'info',
          rustStatus.available && rustStatus.verifiedSelfTest
            ? `Lite Low-Memory Mode active (tighter RAM caps; ${rustStatus.target} active for timeline math, compositing & effects remain TypeScript Pro).`
            : 'Lite Low-Memory Mode active — Rust unavailable, using TypeScript Pro fallback with tighter cache & concurrency limits.'
        );
      } else if (mode === 'pro') {
        get().showToast('info', 'Pro Mode active — prioritizing FrameForge Pro (TypeScript) capabilities.');
      } else {
        get().showToast('info', 'Automatic Dual-Engine Mode active — using TypeScript Pro default with verified Rust bridge when selected.');
      }
    },

    runLocalEngineBenchmark: async () => {
      set({ isRunningEngineBenchmark: true });
      try {
        const result = await runDualEngineBenchmark(get().project);
        const rustStatus = rustEngineBridge.getStatus();
        const resourceSnapshot = sharedResourceManager.updateTelemetry({
          deviceMemoryGBHint: get().deviceCapabilities?.deviceMemoryGB ?? null,
          playbackTelemetry: get().deviceCapabilities?.playbackTelemetry ?? null,
          activeClipCount: get().project.clips.length,
        });
        set({
          lastEngineBenchmark: result,
          rustBridgeStatus: rustStatus,
          resourceSnapshot,
          isRunningEngineBenchmark: false,
        });
        return result;
      } catch (err) {
        set({ isRunningEngineBenchmark: false });
        throw err;
      }
    },

    releaseUnusedCaches: () => {
      const evicted = sharedResourceManager.releaseAllCaches();
      const resourceSnapshot = sharedResourceManager.getSnapshot();
      set({ resourceSnapshot });
      get().showToast('info', `Released ${evicted} cached preview frame(s) from memory.`);
      return evicted;
    },

    setProcessingPreference: async (pref) => {
      await saveLocalSetting('processingModePreference', pref).catch(() => {});
      const state = get();
      const workload = evaluateProjectWorkload(state.project);
      const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
      const resolution = state.deviceCapabilities
        ? resolveHybridProcessingMode(state.deviceCapabilities, workload, pref, isOnline, state.cloudQuota)
        : null;
      set({
        processingPreference: pref,
        workloadProfile: workload,
        hybridResolution: resolution,
      });
      if (resolution?.isQuotaFallbackLocal && resolution.quotaNotice) {
        get().showToast('info', resolution.quotaNotice);
        return;
      }
      const label =
        pref === 'auto'
          ? `Auto Hybrid Mode (${resolution?.activeMode === 'cloud' ? 'Limited Free Cloud' : 'Local'} active)`
          : pref === 'local'
            ? 'Local Device Mode active (₹0 on-device hardware)'
            : 'Limited Free Cloud active (₹0 capped · no paid fallback)';
      get().showToast('info', label);
    },

    setPreviewQualitySetting: (setting) => {
      const normalized = normalizePreviewQuality(setting);
      const nextAdaptive = adaptiveController.setSetting(normalized);
      void saveLocalSetting('previewQualitySetting', normalized).catch(() => {});
      set({ adaptivePreview: nextAdaptive });
      commitProject((p) => ({ ...p, previewQuality: normalized }), false);
    },

    recordPlaybackSample: (sample) => {
      const prevAdaptive = get().adaptivePreview;
      const nextAdaptive = adaptiveController.recordSample(sample);
      const updatedCaps = deviceCapabilityManager.recordPlaybackSample(sample);
      const resourceSnapshot = sharedResourceManager.updateTelemetry({
        deviceMemoryGBHint: updatedCaps?.deviceMemoryGB ?? get().deviceCapabilities?.deviceMemoryGB ?? null,
        playbackTelemetry: updatedCaps?.playbackTelemetry ?? null,
        activeClipCount: get().project.clips.length,
      });

      const resolutionChanged = nextAdaptive.activeResolution !== prevAdaptive.activeResolution;
      const tierChanged = Boolean(
        updatedCaps &&
          get().deviceCapabilities &&
          updatedCaps.deviceTier !== get().deviceCapabilities?.deviceTier
      );

      if (updatedCaps && (tierChanged || updatedCaps !== get().deviceCapabilities)) {
        const state = get();
        const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
        const nextResolution = resolveHybridProcessingMode(
          updatedCaps,
          state.workloadProfile,
          state.processingPreference,
          isOnline,
          state.cloudQuota
        );
        set({
          adaptivePreview: nextAdaptive,
          deviceCapabilities: updatedCaps,
          hybridResolution: nextResolution,
          resourceSnapshot,
        });
      } else {
        set({ adaptivePreview: nextAdaptive, resourceSnapshot });
      }

      if (resolutionChanged) {
        get().showToast('info', nextAdaptive.lastReason);
      }
    },

    reevaluateHybridState: (isOnlineOverride) => {
      const state = get();
      if (!state.deviceCapabilities) return;
      const workload = evaluateProjectWorkload(state.project);
      const isOnline = isOnlineOverride ?? (typeof navigator !== 'undefined' ? navigator.onLine : true);
      const resolution = resolveHybridProcessingMode(
        state.deviceCapabilities,
        workload,
        state.processingPreference,
        isOnline,
        state.cloudQuota
      );
      set({ workloadProfile: workload, hybridResolution: resolution });
    },

    clearCachedProxies: async () => {
      const projectId = get().project.id;
      proxyMediaManager.cancelAll();
      await clearProjectProxyBlobs(projectId);
      set((state) => {
        for (const a of state.mediaAssets) {
          if (a.proxyObjectUrl) URL.revokeObjectURL(a.proxyObjectUrl);
        }
        proxyMediaManager.revokeAllProxyUrls();
        return {
          mediaAssets: state.mediaAssets.map((a) => ({
            ...a,
            proxyObjectUrl: undefined,
            proxyResolution: undefined,
          })),
          proxyStatuses: {},
        };
      });
      get().showToast('success', 'Cleared cached editing proxies. Original media files remain untouched.');
    },

    updateAssetServerSync: (localMediaId, serverMediaId, serverUrl) => {
      set((state) => ({
        mediaAssets: state.mediaAssets.map((a) =>
          a.id === localMediaId ? { ...a, serverMediaId, serverUrl } : a
        ),
      }));
      const asset = get().mediaAssets.find((a) => a.id === localMediaId);
      const blob = get().mediaBlobs[localMediaId];
      if (asset && blob) {
        void saveLocalMediaBlob(get().project.id, asset, blob).catch(() => {});
      }
    },

    generateProxyForAsset: async (mediaId) => {
      const asset = get().mediaAssets.find((m) => m.id === mediaId);
      const blob = get().mediaBlobs[mediaId];
      if (!asset || asset.type !== 'video' || !blob) return;

      const activeMode = get().hybridResolution?.activeMode ?? 'local';
      const quota = activeMode === 'cloud' ? (await get().fetchCloudQuota()) ?? get().cloudQuota : get().cloudQuota;
      const canUseCloudProxy = Boolean(activeMode === 'cloud' && (!quota || quota.canAcceptCloudProxy));

      // If in Cloud Mode and quota permits, upload original first if needed so cloud proxy can run
      if (canUseCloudProxy && !asset.serverMediaId) {
        try {
          const uploaded = await resumableUploadMediaBlob(asset.id, blob, asset.name, asset.mimeType);
          if (uploaded.quota) get().setCloudQuota(uploaded.quota);
          get().updateAssetServerSync(asset.id, uploaded.serverMediaId, uploaded.serverUrl);
        } catch (err) {
          if (err instanceof CloudQuotaExceededError && err.quota) {
            get().setCloudQuota(err.quota);
          }
          // Fall through cleanly to local IndexedDB proxy generation
        }
      }

      const refreshedAsset = get().mediaAssets.find((m) => m.id === mediaId) ?? asset;
      enqueueProxyForAssetInternal(refreshedAsset, blob, true);
      get().showToast('info', `Queued background editing proxy for "${refreshedAsset.name}" (original preserved for export).`);
    },

    showToast: (type, message) => {
      const id = Date.now();
      set({ toast: { id, type, message } });
      setTimeout(() => {
        if (get().toast?.id === id) set({ toast: null });
      }, 4200);
    },
    clearToast: () => set({ toast: null }),

    hydrateFromStorage: async () => {
      try {
        const all = await loadAllLocalProjects();
        const last = await loadLastLocalProject();
        const activeProjectRaw = last ?? get().project;
        const normalizedPreview = normalizePreviewQuality(activeProjectRaw.previewQuality);
        const activeProject: ProjectData = {
          ...activeProjectRaw,
          previewQuality: normalizedPreview,
        };
        if (!last) {
          await saveLocalProject(activeProject);
        }

        const storedMedia = await loadProjectMediaBlobs(activeProject.id);
        const assets: MediaAsset[] = [];
        const blobs: Record<string, Blob> = {};
        const restoredProxyStatuses: Record<string, ProxyAssetStatus> = {};

        for (const item of storedMedia) {
          const objectUrl = URL.createObjectURL(item.blob);
          const fp = item.asset.sourceFingerprint || computeMediaFingerprint(item.asset);
          let proxyObjectUrl: string | undefined;
          let proxyResolution = item.asset.proxyResolution;
          if (item.asset.type === 'video') {
            const cachedProxy = await proxyMediaManager.restoreCachedProxy({
              ...item.asset,
              sourceFingerprint: fp,
            });
            if (cachedProxy) {
              proxyObjectUrl = cachedProxy.proxyObjectUrl;
              proxyResolution = cachedProxy.status.resolution;
              restoredProxyStatuses[item.asset.id] = cachedProxy.status;
            }
          }
          assets.push({
            ...item.asset,
            sourceFingerprint: fp,
            objectUrl,
            proxyObjectUrl,
            proxyResolution,
          });
          blobs[item.asset.id] = item.blob;
        }

        // Detect unsaved crash-recovery snapshot newer than last clean IndexedDB save
        let pendingRecovery: { project: ProjectData; savedAt: number } | null = null;
        try {
          const idbRecovery = await loadRecoverySnapshot(activeProject.id);
          const syncRecovery = readEmergencyRecoverySync();
          const candidate =
            syncRecovery &&
            syncRecovery.project.id === activeProject.id &&
            (!idbRecovery || syncRecovery.savedAt >= idbRecovery.savedAt)
              ? syncRecovery
              : idbRecovery
                ? { project: idbRecovery.project, savedAt: idbRecovery.savedAt }
                : null;
          if (candidate && candidate.savedAt > (activeProject.updatedAt || 0) + 1200) {
            pendingRecovery = candidate;
          } else {
            clearEmergencyRecoverySync();
            void clearRecoverySnapshot(activeProject.id).catch(() => {});
          }
        } catch {
          // ignore recovery probe errors
        }

        const nextAdaptive = adaptiveController.setSetting(normalizedPreview);
        set({
          project: activeProject,
          savedProjects: all.length > 0 ? all : [activeProject],
          mediaAssets: assets,
          mediaBlobs: blobs,
          proxyStatuses: restoredProxyStatuses,
          adaptivePreview: nextAdaptive,
          pendingRecovery,
          isHydrated: true,
          saveStatus: 'saved',
        });

        const missing = findMissingMediaAssets(activeProject, assets, blobs);
        if (missing.length > 0) {
          get().showToast(
            'info',
            `${missing.length} media file(s) need relinking in the Media bin.`
          );
        }
      } catch {
        set({ isHydrated: true });
      }
    },

    saveProjectNow: async () => {
      set({ saveStatus: 'saving' });
      try {
        const proj = get().project;
        await saveLocalProject(proj);
        clearEmergencyRecoverySync();
        await clearRecoverySnapshot(proj.id).catch(() => {});
        const all = await loadAllLocalProjects();
        set({ saveStatus: 'saved', savedProjects: all });
      } catch {
        set({ saveStatus: 'unsaved' });
      }
    },

    flushRecoverySnapshot: () => {
      const state = get();
      if (state.saveStatus !== 'saved') {
        writeEmergencyRecoverySync(state.project);
        void saveRecoverySnapshot(state.project).catch(() => {});
      }
    },

    restoreRecoverySnapshot: async () => {
      const pending = get().pendingRecovery;
      if (!pending) return;
      const recovered: ProjectData = {
        ...pending.project,
        previewQuality: normalizePreviewQuality(pending.project.previewQuality),
        updatedAt: Date.now(),
      };
      await saveLocalProject(recovered);
      clearEmergencyRecoverySync();
      await clearRecoverySnapshot(recovered.id).catch(() => {});
      const all = await loadAllLocalProjects();
      set({
        project: recovered,
        savedProjects: all,
        pendingRecovery: null,
        saveStatus: 'saved',
      });
      get().showToast('success', `Recovered unsaved session for "${recovered.name}".`);
    },

    dismissRecoverySnapshot: async () => {
      const pending = get().pendingRecovery;
      clearEmergencyRecoverySync();
      if (pending) {
        await clearRecoverySnapshot(pending.project.id).catch(() => {});
      }
      set({ pendingRecovery: null });
    },

    exportProjectBackupJson: () => {
      const state = get();
      const payload = createProjectBackupPayload(state.project, state.mediaAssets);
      return JSON.stringify(payload, null, 2);
    },

    importProjectBackupJson: async (rawJson) => {
      const parsed = parseAndValidateProjectBackup(rawJson);
      if (!parsed.ok) {
        get().showToast('error', parsed.error);
        return { ok: false, error: parsed.error };
      }

      proxyMediaManager.cancelAll();
      revokeMediaAssetsUrls(get().mediaAssets);

      const restoredProject = parsed.project;
      await saveLocalProject(restoredProject);
      const all = await loadAllLocalProjects();
      const storedMedia = await loadProjectMediaBlobs(restoredProject.id);
      const assets: MediaAsset[] = [];
      const blobs: Record<string, Blob> = {};
      const restoredProxyStatuses: Record<string, ProxyAssetStatus> = {};

      for (const item of storedMedia) {
        const fp = item.asset.sourceFingerprint || computeMediaFingerprint(item.asset);
        const cachedProxy =
          item.asset.type === 'video'
            ? await proxyMediaManager.restoreCachedProxy({ ...item.asset, sourceFingerprint: fp })
            : null;
        if (cachedProxy) restoredProxyStatuses[item.asset.id] = cachedProxy.status;
        assets.push({
          ...item.asset,
          sourceFingerprint: fp,
          objectUrl: URL.createObjectURL(item.blob),
          proxyObjectUrl: cachedProxy?.proxyObjectUrl,
          proxyResolution: cachedProxy?.status.resolution,
        });
        blobs[item.asset.id] = item.blob;
      }

      const nextAdaptive = adaptiveController.setSetting(
        normalizePreviewQuality(restoredProject.previewQuality)
      );
      set({
        project: restoredProject,
        savedProjects: all,
        mediaAssets: assets,
        mediaBlobs: blobs,
        proxyStatuses: restoredProxyStatuses,
        adaptivePreview: nextAdaptive,
        pendingRecovery: null,
        selectedClipIds: [],
        playheadTime: 0,
        isPlaying: false,
        historyPast: [],
        historyFuture: [],
        saveStatus: 'saved',
      });

      const missing = findMissingMediaAssets(restoredProject, assets, blobs);
      if (missing.length > 0) {
        get().showToast(
          'info',
          `Restored "${restoredProject.name}". Relink ${missing.length} local media file(s) in the Media bin.`
        );
      } else {
        get().showToast('success', `Restored backup "${restoredProject.name}"`);
      }
      return { ok: true, missingMediaCount: missing.length };
    },

    createNewProject: async (name) => {
      proxyMediaManager.cancelAll();
      revokeMediaAssetsUrls(get().mediaAssets);
      const fresh = createInitialProject(name || `Untitled Project ${get().savedProjects.length + 1}`);
      await saveLocalProject(fresh);
      const all = await loadAllLocalProjects();
      const nextAdaptive = adaptiveController.setSetting('adaptive');
      set({
        project: fresh,
        savedProjects: all,
        mediaAssets: [],
        mediaBlobs: {},
        proxyStatuses: {},
        adaptivePreview: nextAdaptive,
        selectedClipIds: [],
        playheadTime: 0,
        isPlaying: false,
        historyPast: [],
        historyFuture: [],
        aiMessages: [],
        saveStatus: 'saved',
      });
      get().showToast('success', `Created project "${fresh.name}"`);
    },

    loadProjectById: async (projectId) => {
      const all = await loadAllLocalProjects();
      const targetRaw = all.find((p) => p.id === projectId);
      if (!targetRaw) return;
      proxyMediaManager.cancelAll();
      revokeMediaAssetsUrls(get().mediaAssets);
      const normalizedPreview = normalizePreviewQuality(targetRaw.previewQuality);
      const target: ProjectData = { ...targetRaw, previewQuality: normalizedPreview };
      await saveLocalProject(target);
      const storedMedia = await loadProjectMediaBlobs(target.id);
      const assets: MediaAsset[] = [];
      const blobs: Record<string, Blob> = {};
      const restoredProxyStatuses: Record<string, ProxyAssetStatus> = {};
      for (const item of storedMedia) {
        const fp = item.asset.sourceFingerprint || computeMediaFingerprint(item.asset);
        const cachedProxy =
          item.asset.type === 'video'
            ? await proxyMediaManager.restoreCachedProxy({ ...item.asset, sourceFingerprint: fp })
            : null;
        if (cachedProxy) restoredProxyStatuses[item.asset.id] = cachedProxy.status;
        assets.push({
          ...item.asset,
          sourceFingerprint: fp,
          objectUrl: URL.createObjectURL(item.blob),
          proxyObjectUrl: cachedProxy?.proxyObjectUrl,
          proxyResolution: cachedProxy?.status.resolution,
        });
        blobs[item.asset.id] = item.blob;
      }
      const nextAdaptive = adaptiveController.setSetting(normalizedPreview);
      set({
        project: target,
        savedProjects: all,
        mediaAssets: assets,
        mediaBlobs: blobs,
        proxyStatuses: restoredProxyStatuses,
        adaptivePreview: nextAdaptive,
        selectedClipIds: [],
        playheadTime: 0,
        isPlaying: false,
        historyPast: [],
        historyFuture: [],
        saveStatus: 'saved',
      });
      get().showToast('info', `Loaded "${target.name}"`);
    },

    loadCloudProjectData: async (projectData) => {
      proxyMediaManager.cancelAll();
      revokeMediaAssetsUrls(get().mediaAssets);
      const normalizedPreview = normalizePreviewQuality(projectData.previewQuality);
      const merged: ProjectData = {
        ...createInitialProject(projectData.name),
        ...projectData,
        previewQuality: normalizedPreview,
        updatedAt: Date.now(),
      };
      await saveLocalProject(merged);
      const all = await loadAllLocalProjects();
      const storedMedia = await loadProjectMediaBlobs(merged.id);
      const assets: MediaAsset[] = [];
      const blobs: Record<string, Blob> = {};
      const restoredProxyStatuses: Record<string, ProxyAssetStatus> = {};
      for (const item of storedMedia) {
        const fp = item.asset.sourceFingerprint || computeMediaFingerprint(item.asset);
        const cachedProxy =
          item.asset.type === 'video'
            ? await proxyMediaManager.restoreCachedProxy({ ...item.asset, sourceFingerprint: fp })
            : null;
        if (cachedProxy) restoredProxyStatuses[item.asset.id] = cachedProxy.status;
        assets.push({
          ...item.asset,
          sourceFingerprint: fp,
          objectUrl: URL.createObjectURL(item.blob),
          proxyObjectUrl: cachedProxy?.proxyObjectUrl,
          proxyResolution: cachedProxy?.status.resolution,
        });
        blobs[item.asset.id] = item.blob;
      }
      const nextAdaptive = adaptiveController.setSetting(normalizedPreview);
      set({
        project: merged,
        savedProjects: all,
        mediaAssets: assets,
        mediaBlobs: blobs,
        proxyStatuses: restoredProxyStatuses,
        adaptivePreview: nextAdaptive,
        selectedClipIds: [],
        playheadTime: 0,
        isPlaying: false,
        historyPast: [],
        historyFuture: [],
        saveStatus: 'saved',
      });
      get().showToast('success', `Loaded cloud project "${merged.name}"`);
    },

    deleteSavedProject: async (projectId) => {
      await deleteLocalProject(projectId);
      const all = await loadAllLocalProjects();
      if (get().project.id === projectId) {
        if (all.length > 0) {
          await get().loadProjectById(all[0].id);
        } else {
          await get().createNewProject('FrameForge Cut 01');
        }
      } else {
        set({ savedProjects: all });
      }
    },

    setProjectName: (name) => {
      commitProject((p) => ({ ...p, name: name.slice(0, 120) }), false);
    },

    setProjectSettings: (patch) => {
      if (patch.previewQuality !== undefined) {
        const normalized = normalizePreviewQuality(patch.previewQuality);
        const nextAdaptive = adaptiveController.setSetting(normalized);
        void saveLocalSetting('previewQualitySetting', normalized).catch(() => {});
        set({ adaptivePreview: nextAdaptive });
      }
      commitProject((p) => {
        const nextAspect = patch.aspectRatio ?? p.aspectRatio;
        const dims = getDimensionsForAspectRatio(nextAspect, 1080, patch.customWidth, patch.customHeight);
        return {
          ...p,
          fps: patch.fps ?? p.fps,
          aspectRatio: nextAspect,
          width: dims.width,
          height: dims.height,
          previewQuality: patch.previewQuality ? normalizePreviewQuality(patch.previewQuality) : p.previewQuality,
          backgroundColor: patch.backgroundColor ?? p.backgroundColor,
        };
      });
    },

    setActiveLeftTab: (tab) => set({ activeLeftTab: tab }),
    setActiveInspectorTab: (tab) => set({ activeInspectorTab: tab }),
    setPlayheadTime: (time) => set({ playheadTime: Math.max(0, time) }),
    stepFrames: (deltaFrames) => {
      const { playheadTime, project } = get();
      const next = Math.max(0, playheadTime + deltaFrames / Math.max(1, project.fps));
      set({ playheadTime: snapToFrame(next, project.fps), isPlaying: false });
    },
    setIsPlaying: (playing) => set({ isPlaying: playing }),
    togglePlay: () => {
      const { isPlaying, playheadTime, project } = get();
      const total = computeProjectDuration(project.clips, project.captions.map((c) => c.endTime));
      if (!isPlaying && total > 0 && playheadTime >= total - 0.05) {
        set({ playheadTime: 0, isPlaying: true });
      } else {
        set({ isPlaying: !isPlaying });
      }
    },
    setZoomPxPerSec: (zoom) => set({ zoomPxPerSec: Math.max(20, Math.min(320, zoom)) }),
    setSnappingEnabled: (enabled) => set({ snappingEnabled: enabled }),
    setRippleMode: (enabled) => set({ rippleMode: enabled }),
    setEditMode: (mode) => set({ editMode: mode }),
    setCompareBeforeAfter: (enabled) => set({ compareBeforeAfter: enabled }),
    setCompareSplitX: (x) => set({ compareSplitX: Math.max(0.05, Math.min(0.95, x)) }),
    setShowTransformHandles: (show) => set({ showTransformHandles: show }),

    selectClips: (ids, append = false) => {
      set((state) => {
        if (!append) return { selectedClipIds: ids };
        const merged = new Set(state.selectedClipIds);
        for (const id of ids) {
          if (merged.has(id)) merged.delete(id);
          else merged.add(id);
        }
        return { selectedClipIds: Array.from(merged) };
      });
    },
    selectTrack: (trackId) => set({ selectedTrackId: trackId }),

    undo: () => {
      set((state) => {
        if (state.historyPast.length === 0) return state;
        const previous = state.historyPast[state.historyPast.length - 1];
        return {
          project: previous,
          historyPast: state.historyPast.slice(0, -1),
          historyFuture: [state.project, ...state.historyFuture.slice(0, 59)],
          saveStatus: 'unsaved',
        };
      });
      scheduleAutosave(get);
    },

    redo: () => {
      set((state) => {
        if (state.historyFuture.length === 0) return state;
        const next = state.historyFuture[0];
        return {
          project: next,
          historyPast: [...state.historyPast.slice(-59), state.project],
          historyFuture: state.historyFuture.slice(1),
          saveStatus: 'unsaved',
        };
      });
      scheduleAutosave(get);
    },

    importMediaFiles: async (fileList) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;
      set({ isImporting: true });

      const importedAssets: MediaAsset[] = [];
      const newBlobs: Record<string, Blob> = {};
      const errors: string[] = [];

      const codecSupport = probeBrowserCodecSupport();
      for (const file of files) {
        const compat = checkImportedMediaCompatibility(file.name, file.type, codecSupport);
        if (!compat.supported) {
          errors.push(compat.error || `"${file.name}" is not a supported format.`);
          continue;
        }
        if (compat.warning) {
          get().showToast('info', compat.warning);
        }
        const kind = classifyMediaType(file.name, file.type);
        if (!kind) {
          errors.push(`"${file.name}" is not a supported format (use MP4, MOV, WEBM, MP3, WAV, AAC, PNG, JPG, WEBP).`);
          continue;
        }

        const mediaId = `med_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const objectUrl = URL.createObjectURL(file);

        const localMeta = await generateThumbnailForFile(file, kind, objectUrl);
        let waveform: number[] | undefined;
        let beatMarkers: number[] | undefined;

        if (kind === 'audio' || kind === 'video') {
          const analysis = await analyzeAudioBlob(file, 140);
          if (analysis.waveform.length > 0) waveform = analysis.waveform;
          if (analysis.beatMarkers.length > 0) beatMarkers = analysis.beatMarkers;
        }

        // Hybrid Media Upload Policy:
        // - LOCAL MODE: Keep footage 100% local in IndexedDB with zero silent cloud uploads!
        // - CLOUD MODE (Mobile / Weak PC / Cloud Override): Use resumable chunked upload + generate 480p proxy for videos.
        let serverMediaId: string | undefined;
        let serverUrl: string | undefined;
        let proxyUrl: string | undefined;
        let fps = 30;
        let duration = localMeta.duration;
        let width = localMeta.width;
        let height = localMeta.height;

        const activeMode = get().hybridResolution?.activeMode ?? 'local';
        const quota = get().cloudQuota;
        const canUploadToFreeCloud = !quota || quota.canAcceptCloudUpload;
        const shouldUploadNow =
          activeMode === 'cloud' &&
          canUploadToFreeCloud &&
          (typeof navigator === 'undefined' || navigator.onLine);

        if (shouldUploadNow) {
          try {
            const uploaded = await resumableUploadMediaBlob(mediaId, file, file.name, file.type);
            serverMediaId = uploaded.serverMediaId;
            serverUrl = uploaded.serverUrl;
            if (uploaded.quota) get().setCloudQuota(uploaded.quota);
            if (uploaded.duration > 0) duration = uploaded.duration;
            if (uploaded.width > 0) width = uploaded.width;
            if (uploaded.height > 0) height = uploaded.height;
            if (uploaded.fps > 0) fps = uploaded.fps;

            if (kind === 'video' && serverMediaId && (!uploaded.quota || uploaded.quota.canAcceptCloudProxy)) {
              try {
                const proxy = await requestCloudPreviewProxy(serverMediaId);
                proxyUrl = proxy.proxyUrl;
                if (proxy.quota) get().setCloudQuota(proxy.quota);
              } catch (proxyErr) {
                if (proxyErr instanceof CloudQuotaExceededError && proxyErr.quota) {
                  get().setCloudQuota(proxyErr.quota);
                }
              }
            }
          } catch (uploadErr) {
            if (uploadErr instanceof CloudQuotaExceededError) {
              if (uploadErr.quota) get().setCloudQuota(uploadErr.quota);
              get().showToast('info', `${uploadErr.message} Saved locally in IndexedDB.`);
            }
            // Keep working locally in IndexedDB if network upload or free quota cap hit
          }
        } else if (activeMode === 'cloud' && !canUploadToFreeCloud) {
          get().showToast(
            'info',
            'Free cloud storage cap reached — media kept locally in IndexedDB (no paid fallback).'
          );
        }

        const assetBase: MediaAsset = {
          id: mediaId,
          name: file.name,
          type: kind,
          mimeType: file.type || (kind === 'video' ? 'video/mp4' : kind === 'audio' ? 'audio/mpeg' : 'image/png'),
          size: file.size,
          duration: Math.max(0.5, Number(duration.toFixed(3))),
          width,
          height,
          fps,
          serverMediaId,
          serverUrl,
          proxyUrl,
          objectUrl,
          thumbnailUrl: localMeta.thumbnailUrl,
          waveform,
          beatMarkers,
          createdAt: Date.now(),
        };
        const asset: MediaAsset = {
          ...assetBase,
          sourceFingerprint: computeMediaFingerprint(assetBase),
        };

        importedAssets.push(asset);
        newBlobs[mediaId] = file;
        await saveLocalMediaBlob(get().project.id, asset, file);
      }

      set((state) => ({
        mediaAssets: [...importedAssets, ...state.mediaAssets],
        mediaBlobs: { ...state.mediaBlobs, ...newBlobs },
        isImporting: false,
      }));

      // Automatically schedule non-blocking background editing proxies when beneficial for this device
      for (const asset of importedAssets) {
        const blob = newBlobs[asset.id];
        if (asset.type === 'video' && blob) {
          enqueueProxyForAssetInternal(asset, blob, false);
        }
      }

      if (errors.length > 0) {
        get().showToast('error', errors[0]);
      } else if (importedAssets.length > 0) {
        get().showToast('success', `Imported ${importedAssets.length} media file${importedAssets.length > 1 ? 's' : ''}`);
      }
    },

    relinkMediaAsset: async (missingMediaId, file) => {
      const mediaType = classifyMediaType(file.name, file.type);
      if (!mediaType) {
        get().showToast('error', `Unsupported media format for "${file.name}".`);
        return;
      }
      set({ isImporting: true });
      try {
        const objectUrl = URL.createObjectURL(file);
        const localMeta = await generateThumbnailForFile(file, mediaType, objectUrl);
        let waveform: number[] | undefined;
        let beatMarkers: number[] | undefined;
        if (mediaType === 'audio' || mediaType === 'video') {
          const analysis = await analyzeAudioBlob(file, 140);
          waveform = analysis.waveform;
          beatMarkers = analysis.beatMarkers;
        }

        const assetBase: MediaAsset = {
          id: missingMediaId,
          name: file.name,
          type: mediaType,
          mimeType: file.type || (mediaType === 'video' ? 'video/mp4' : mediaType === 'audio' ? 'audio/mpeg' : 'image/png'),
          size: file.size,
          duration: localMeta.duration,
          width: localMeta.width,
          height: localMeta.height,
          fps: 30,
          objectUrl,
          thumbnailUrl: localMeta.thumbnailUrl,
          waveform,
          beatMarkers,
          createdAt: Date.now(),
        };
        const asset: MediaAsset = {
          ...assetBase,
          sourceFingerprint: computeMediaFingerprint(assetBase),
        };

        await saveLocalMediaBlob(get().project.id, asset, file);

        set((state) => {
          const existing = state.mediaAssets.find((a) => a.id === missingMediaId);
          if (existing?.objectUrl) URL.revokeObjectURL(existing.objectUrl);
          if (existing?.proxyObjectUrl) URL.revokeObjectURL(existing.proxyObjectUrl);
          const remaining = state.mediaAssets.filter((a) => a.id !== missingMediaId);
          return {
            mediaAssets: [asset, ...remaining],
            mediaBlobs: { ...state.mediaBlobs, [missingMediaId]: file },
            isImporting: false,
          };
        });

        if (mediaType === 'video') {
          enqueueProxyForAssetInternal(asset, file, false);
        }
        get().showToast('success', `Relinked "${file.name}" — all timeline cuts and effects preserved.`);
      } catch (err) {
        set({ isImporting: false });
        get().showToast('error', err instanceof Error ? err.message : 'Failed to relink media file.');
      }
    },

    importRecordedAudioBlob: async (blob, name) => {
      const file = new File([blob], name || `Voiceover_${new Date().toLocaleTimeString().replace(/[:\s]/g, '_')}.webm`, {
        type: blob.type || 'audio/webm',
      });
      await get().importMediaFiles([file]);
      const newest = get().mediaAssets[0];
      if (newest) {
        get().addMediaToTimeline(newest.id, get().playheadTime);
      }
    },

    generateSampleMedia: async (variant = 'cinematic') => {
      set({ isImporting: true });
      try {
        const jsonHeaders = await buildApiAuthHeaders({ 'Content-Type': 'application/json' }, getFirebaseIdToken);
        const resp = await fetch(resolveApiUrl('/api/media/generate-sample'), {
          method: 'POST',
          headers: jsonHeaders,
          body: JSON.stringify({ variant }),
        });
        if (!resp.ok) {
          const err = (await resp.json().catch(() => ({}))) as { error?: string };
          throw new Error(err.error || 'Could not generate sample video.');
        }
        const meta = (await resp.json()) as {
          serverMediaId: string;
          serverUrl: string;
          name: string;
          mimeType: string;
          size: number;
          duration: number;
          width: number;
          height: number;
          fps: number;
        };

        const mediaHeaders = await buildApiAuthHeaders(undefined, getFirebaseIdToken);
        const mediaResp = await fetch(resolveApiUrl(meta.serverUrl), { headers: mediaHeaders });
        if (!mediaResp.ok) {
          throw new Error('Could not download generated sample footage from server.');
        }
        const blob = await mediaResp.blob();
        const objectUrl = URL.createObjectURL(blob);
        const localMeta = await generateThumbnailForFile(blob, 'video', objectUrl);
        const analysis = await analyzeAudioBlob(blob, 140);

        const assetBase: MediaAsset = {
          id: meta.serverMediaId,
          name: meta.name,
          type: 'video',
          mimeType: meta.mimeType,
          size: meta.size,
          duration: meta.duration || localMeta.duration,
          width: meta.width || localMeta.width,
          height: meta.height || localMeta.height,
          fps: meta.fps || 30,
          serverMediaId: meta.serverMediaId,
          serverUrl: meta.serverUrl,
          objectUrl,
          thumbnailUrl: localMeta.thumbnailUrl,
          waveform: analysis.waveform,
          beatMarkers: analysis.beatMarkers,
          createdAt: Date.now(),
        };
        const asset: MediaAsset = {
          ...assetBase,
          sourceFingerprint: computeMediaFingerprint(assetBase),
        };

        await saveLocalMediaBlob(get().project.id, asset, blob);
        set((state) => ({
          mediaAssets: [asset, ...state.mediaAssets],
          mediaBlobs: { ...state.mediaBlobs, [asset.id]: blob },
          isImporting: false,
        }));
        enqueueProxyForAssetInternal(asset, blob, false);
        get().showToast('success', `Generated real MP4 sample "${asset.name}"`);
        return asset;
      } catch (err) {
        set({ isImporting: false });
        get().showToast('error', err instanceof Error ? err.message : 'Failed to generate sample clip.');
        return null;
      }
    },

    renameMediaAsset: async (mediaId, newName) => {
      const clean = newName.trim().slice(0, 100);
      if (!clean) return;
      const blob = get().mediaBlobs[mediaId];
      let updatedAsset: MediaAsset | undefined;
      set((state) => ({
        mediaAssets: state.mediaAssets.map((a) => {
          if (a.id === mediaId) {
            updatedAsset = { ...a, name: clean };
            return updatedAsset;
          }
          return a;
        }),
      }));
      if (updatedAsset && blob) {
        await saveLocalMediaBlob(get().project.id, updatedAsset, blob);
      }
    },

    deleteMediaAsset: async (mediaId) => {
      const asset = get().mediaAssets.find((a) => a.id === mediaId);
      proxyMediaManager.cancelMedia(mediaId);
      if (asset?.objectUrl) URL.revokeObjectURL(asset.objectUrl);
      if (asset?.proxyObjectUrl) URL.revokeObjectURL(asset.proxyObjectUrl);
      await deleteLocalMediaBlob(mediaId);
      set((state) => {
        const nextBlobs = { ...state.mediaBlobs };
        delete nextBlobs[mediaId];
        const nextProxies = { ...state.proxyStatuses };
        delete nextProxies[mediaId];
        return {
          mediaAssets: state.mediaAssets.filter((a) => a.id !== mediaId),
          mediaBlobs: nextBlobs,
          proxyStatuses: nextProxies,
        };
      });
      commitProject((p) => ({
        ...p,
        clips: p.clips.filter((c) => c.mediaId !== mediaId),
      }));
    },

    detectBeatsForMedia: async (mediaId) => {
      const blob = get().mediaBlobs[mediaId];
      const asset = get().mediaAssets.find((a) => a.id === mediaId);
      if (!blob || !asset) {
        get().showToast('error', 'Select an imported audio or video clip first.');
        return;
      }
      const analysis = await analyzeAudioBlob(blob, 160);
      const beats = analysis.beatMarkers.length > 0 ? analysis.beatMarkers : [0.5, 1.25, 2.0, 2.75, 3.5, 4.25, 5.0];
      set((state) => ({
        mediaAssets: state.mediaAssets.map((a) =>
          a.id === mediaId ? { ...a, waveform: analysis.waveform, beatMarkers: beats } : a
        ),
      }));
      commitProject((p) => ({
        ...p,
        beatMarkers: beats,
      }));
      get().showToast('success', `Detected ${beats.length} beat markers on timeline`);
    },

    addMediaToTimeline: (mediaId, startTime, explicitTrackId) => {
      const asset = get().mediaAssets.find((a) => a.id === mediaId);
      if (!asset) return;

      const { project, editMode } = get();
      const targetTrack =
        project.tracks.find((t) => t.id === explicitTrackId && !t.locked) ||
        project.tracks.find((t) => {
          if (t.locked) return false;
          if (asset.type === 'audio') return t.type === 'audio';
          if (asset.type === 'image') return t.type === 'overlay' || t.type === 'video';
          return t.type === 'video';
        }) ||
        project.tracks[0];

      if (!targetTrack) return;

      // Default append after last clip on that track if startTime not specified
      const trackClips = project.clips.filter((c) => c.trackId === targetTrack.id);
      const defaultStart = trackClips.reduce((max, c) => Math.max(max, c.startTime + c.duration), 0);
      const clipStart = snapToFrame(startTime ?? defaultStart, project.fps);
      const duration = Math.max(MIN_CLIP_DURATION, snapToFrame(asset.duration || 5, project.fps));

      const newClip: TimelineClip = {
        id: `clip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        mediaId: asset.id,
        kind: asset.type,
        name: asset.name,
        trackId: targetTrack.id,
        startTime: clipStart,
        duration,
        sourceIn: 0,
        sourceOut: duration,
        transform: createDefaultTransform(),
        speed: createDefaultSpeed(),
        color: createDefaultColorGrade(),
        effects: [],
        transitionIn: null,
        transitionOut: null,
        keyframes: [],
        audio: createDefaultAudio(),
      };

      const hybridCtx = {
        preference: get().engineModePreference,
        capabilities: get().deviceCapabilities,
        clipCount: project.clips.length,
      };

      if ((editMode === 'insert' || editMode === 'overwrite') && shouldUseRustForTimelineOp(hybridCtx)) {
        const snapshotClips = project.clips;
        const snapshotFps = project.fps;
        const opPromise =
          editMode === 'insert'
            ? insertRippleHybrid(snapshotClips, newClip, snapshotFps, hybridCtx)
            : overwriteClipHybrid(snapshotClips, newClip, snapshotFps, hybridCtx);
        void opPromise.then((exec) => {
          commitProject((p) => {
            const nextBeats =
              p.beatMarkers.length === 0 && asset.beatMarkers && asset.beatMarkers.length > 0
                ? asset.beatMarkers.map((b) => Number((b + clipStart).toFixed(3)))
                : p.beatMarkers;
            return { ...p, clips: exec.result, beatMarkers: nextBeats };
          });
          set({ selectedClipIds: [newClip.id], rustBridgeStatus: rustEngineBridge.getStatus() });
        });
        return;
      }

      commitProject((p) => {
        let nextClips: TimelineClip[];
        if (editMode === 'insert') {
          nextClips = insertClipWithRipple(p.clips, newClip, p.fps);
        } else if (editMode === 'overwrite') {
          nextClips = overwriteClipOnTrack(p.clips, newClip, p.fps);
        } else {
          nextClips = [...p.clips, newClip];
        }
        const nextBeats =
          p.beatMarkers.length === 0 && asset.beatMarkers && asset.beatMarkers.length > 0
            ? asset.beatMarkers.map((b) => Number((b + clipStart).toFixed(3)))
            : p.beatMarkers;
        return { ...p, clips: nextClips, beatMarkers: nextBeats };
      });

      set({ selectedClipIds: [newClip.id] });
    },

    addTextPresetToTimeline: (presetId) => {
      const { project, playheadTime } = get();
      const preset = TEXT_PRESETS.find((p) => p.id === presetId) ?? TEXT_PRESETS[0];
      const textTrack = project.tracks.find((t) => t.type === 'text' && !t.locked) ?? project.tracks[0];
      if (!textTrack) return;

      const textProps = createDefaultText(preset.sampleText);
      textProps.fontFamily = preset.fontFamily;
      textProps.fontSize = preset.fontSize;
      textProps.fontWeight = preset.fontWeight;
      textProps.color = preset.color;
      textProps.strokeColor = preset.strokeColor;
      textProps.strokeWidth = preset.strokeWidth;
      textProps.backgroundColor = preset.backgroundColor;
      textProps.backgroundOpacity = preset.backgroundOpacity;
      textProps.letterSpacing = preset.letterSpacing;
      textProps.animation = preset.animation;
      textProps.presetId = preset.id;

      const transform = createDefaultTransform();
      transform.y = preset.yOffset;

      const newClip: TimelineClip = {
        id: `clip_txt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'text',
        name: preset.name,
        trackId: textTrack.id,
        startTime: snapToFrame(playheadTime, project.fps),
        duration: 4,
        sourceIn: 0,
        sourceOut: 4,
        transform,
        speed: createDefaultSpeed(),
        color: createDefaultColorGrade(),
        effects: [],
        transitionIn: { type: 'fade', duration: 0.3, intensity: 80 },
        transitionOut: { type: 'fade', duration: 0.3, intensity: 80 },
        keyframes: [],
        audio: createDefaultAudio(),
        text: textProps,
      };

      commitProject((p) => ({ ...p, clips: [...p.clips, newClip] }));
      set({ selectedClipIds: [newClip.id], activeInspectorTab: 'effects' });
    },

    addStickerPresetToTimeline: (presetId) => {
      const { project, playheadTime } = get();
      const preset = STICKER_PRESETS.find((s) => s.id === presetId) ?? STICKER_PRESETS[0];
      const overlayTrack =
        project.tracks.find((t) => (t.type === 'overlay' || t.type === 'text') && !t.locked) ?? project.tracks[0];
      if (!overlayTrack) return;

      const newClip: TimelineClip = {
        id: `clip_stk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'sticker',
        name: preset.name,
        trackId: overlayTrack.id,
        startTime: snapToFrame(playheadTime, project.fps),
        duration: 4,
        sourceIn: 0,
        sourceOut: 4,
        transform: createDefaultTransform(),
        speed: createDefaultSpeed(),
        color: createDefaultColorGrade(),
        effects: [],
        transitionIn: null,
        transitionOut: null,
        keyframes: [],
        audio: createDefaultAudio(),
        sticker: {
          shape: preset.shape,
          primaryColor: preset.primaryColor,
          secondaryColor: preset.secondaryColor,
          label: preset.label,
          animated: true,
        },
      };

      commitProject((p) => ({ ...p, clips: [...p.clips, newClip] }));
      set({ selectedClipIds: [newClip.id] });
    },

    addEffectToSelectionOrTrack: (effectType) => {
      const catalog = EFFECT_CATALOG.find((e) => e.type === effectType);
      if (!catalog) return;
      const { selectedClipIds, project, playheadTime } = get();
      const targetClip = project.clips.find(
        (c) => selectedClipIds.includes(c.id) && (c.kind === 'video' || c.kind === 'image' || c.kind === 'effect')
      );

      if (targetClip) {
        commitProject((p) => ({
          ...p,
          clips: p.clips.map((c) => {
            if (c.id !== targetClip.id) return c;
            const existing = c.effects.find((e) => e.type === effectType);
            if (existing) {
              return {
                ...c,
                effects: c.effects.map((e) => (e.id === existing.id ? { ...e, enabled: true } : e)),
              };
            }
            return {
              ...c,
              effects: [
                ...c.effects,
                {
                  id: `fx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
                  type: effectType,
                  label: catalog.label,
                  intensity: catalog.defaultIntensity,
                  enabled: true,
                },
              ],
            };
          }),
        }));
        set({ activeInspectorTab: 'effects' });
        get().showToast('success', `Applied ${catalog.label} to "${targetClip.name}"`);
        return;
      }

      // Otherwise add an Adjustment Effect clip on FX track
      const fxTrack = project.tracks.find((t) => t.type === 'effect' && !t.locked) ?? project.tracks[0];
      if (!fxTrack) return;
      const newFxClip: TimelineClip = {
        id: `clip_fx_${Date.now().toString(36)}`,
        kind: 'effect',
        name: catalog.label,
        trackId: fxTrack.id,
        startTime: snapToFrame(playheadTime, project.fps),
        duration: 4,
        sourceIn: 0,
        sourceOut: 4,
        transform: createDefaultTransform(),
        speed: createDefaultSpeed(),
        color: createDefaultColorGrade(),
        effects: [
          {
            id: `fx_${Date.now().toString(36)}`,
            type: effectType,
            label: catalog.label,
            intensity: catalog.defaultIntensity,
            enabled: true,
          },
        ],
        transitionIn: null,
        transitionOut: null,
        keyframes: [],
        audio: createDefaultAudio(),
      };
      commitProject((p) => ({ ...p, clips: [...p.clips, newFxClip] }));
      set({ selectedClipIds: [newFxClip.id], activeInspectorTab: 'effects' });
    },

    moveClip: (clipId, newStartTime, newTrackId) => {
      const { project } = get();
      const moving = project.clips.find((c) => c.id === clipId);
      if (!moving) return;
      const destTrack = project.tracks.find((t) => t.id === (newTrackId ?? moving.trackId));
      if (!destTrack || destTrack.locked) return;

      const delta = snapToFrame(Math.max(0, newStartTime), project.fps) - moving.startTime;

      commitProject(
        (p) => ({
          ...p,
          clips: p.clips.map((c) => {
            if (c.id === clipId) {
              return {
                ...c,
                startTime: Math.max(0, snapToFrame(c.startTime + delta, p.fps)),
                trackId: destTrack.id,
              };
            }
            if (moving.groupId && c.groupId === moving.groupId) {
              return {
                ...c,
                startTime: Math.max(0, snapToFrame(c.startTime + delta, p.fps)),
              };
            }
            return c;
          }),
        }),
        true,
        `move:${clipId}`
      );
    },

    trimClip: (clipId, edge, newTime) => {
      const { project, mediaAssets, engineModePreference, deviceCapabilities } = get();
      const clip = project.clips.find((c) => c.id === clipId);
      if (!clip) return;
      const track = project.tracks.find((t) => t.id === clip.trackId);
      if (track?.locked) return;

      const media = clip.mediaId ? mediaAssets.find((m) => m.id === clip.mediaId) : undefined;
      const hybridCtx = {
        preference: engineModePreference,
        capabilities: deviceCapabilities,
        clipCount: project.clips.length,
      };

      if (shouldUseRustForTimelineOp(hybridCtx)) {
        const reqSeq = ++trimRequestSeq;
        void trimClipHybrid(clip, edge, newTime, project.fps, media?.duration, hybridCtx).then((exec) => {
          if (reqSeq !== trimRequestSeq) return;
          commitProject(
            (p) => ({
              ...p,
              clips: p.clips.map((c) => (c.id === clipId ? exec.result : c)),
            }),
            true,
            `trim:${clipId}:${edge}`
          );
          set({ rustBridgeStatus: rustEngineBridge.getStatus() });
        });
        return;
      }

      const trimmed = trimClipBounds(clip, edge, newTime, project.fps, media?.duration);

      commitProject(
        (p) => ({
          ...p,
          clips: p.clips.map((c) => (c.id === clipId ? trimmed : c)),
        }),
        true,
        `trim:${clipId}:${edge}`
      );
    },

    splitSelectedAtPlayhead: () => {
      const { project, selectedClipIds, playheadTime, engineModePreference, deviceCapabilities } = get();
      const candidates =
        selectedClipIds.length > 0
          ? project.clips.filter((c) => selectedClipIds.includes(c.id))
          : project.clips.filter((c) => playheadTime > c.startTime + 0.1 && playheadTime < c.startTime + c.duration - 0.1);

      const hybridCtx = {
        preference: engineModePreference,
        capabilities: deviceCapabilities,
        clipCount: project.clips.length,
      };

      if (shouldUseRustForTimelineOp(hybridCtx)) {
        const snapshotClips = project.clips;
        const snapshotTracks = project.tracks;
        const snapshotFps = project.fps;
        void (async () => {
          let didSplit = false;
          const newSelection: string[] = [];
          const nextClips: TimelineClip[] = [];

          for (const clip of snapshotClips) {
            const track = snapshotTracks.find((t) => t.id === clip.trackId);
            if (candidates.some((cand) => cand.id === clip.id) && !track?.locked) {
              const newId = `clip_sp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
              const exec = await splitClipHybrid(clip, playheadTime, snapshotFps, newId, hybridCtx);
              if (exec.result) {
                nextClips.push(exec.result[0], exec.result[1]);
                newSelection.push(exec.result[1].id);
                didSplit = true;
                continue;
              }
            }
            nextClips.push(clip);
          }

          if (didSplit) {
            commitProject((p) => ({ ...p, clips: nextClips }));
            set({ selectedClipIds: newSelection, rustBridgeStatus: rustEngineBridge.getStatus() });
            get().showToast('info', 'Split clip at playhead');
          } else {
            set({ rustBridgeStatus: rustEngineBridge.getStatus() });
            get().showToast('info', 'Move the playhead inside a clip to split it');
          }
        })();
        return;
      }

      let didSplit = false;
      const newSelection: string[] = [];

      commitProject((p) => {
        const nextClips: TimelineClip[] = [];
        for (const clip of p.clips) {
          const track = p.tracks.find((t) => t.id === clip.trackId);
          if (candidates.some((cand) => cand.id === clip.id) && !track?.locked) {
            const newId = `clip_sp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
            const parts = splitClipAtTime(clip, playheadTime, p.fps, newId);
            if (parts) {
              nextClips.push(parts[0], parts[1]);
              newSelection.push(parts[1].id);
              didSplit = true;
              continue;
            }
          }
          nextClips.push(clip);
        }
        return { ...p, clips: nextClips };
      });

      if (didSplit) {
        set({ selectedClipIds: newSelection });
        get().showToast('info', 'Split clip at playhead');
      } else {
        get().showToast('info', 'Move the playhead inside a clip to split it');
      }
    },

    deleteSelectedClips: () => {
      const { selectedClipIds, rippleMode, project, engineModePreference, deviceCapabilities } = get();
      if (selectedClipIds.length === 0) return;

      const unlockedIds = selectedClipIds.filter((id) => {
        const clip = project.clips.find((c) => c.id === id);
        if (!clip) return false;
        const track = project.tracks.find((t) => t.id === clip.trackId);
        return !track?.locked;
      });
      if (unlockedIds.length === 0) return;

      const hybridCtx = {
        preference: engineModePreference,
        capabilities: deviceCapabilities,
        clipCount: project.clips.length,
      };

      if (rippleMode && shouldUseRustForTimelineOp(hybridCtx)) {
        const snapshotClips = project.clips;
        const snapshotFps = project.fps;
        void rippleDeleteHybrid(snapshotClips, unlockedIds, snapshotFps, hybridCtx).then((exec) => {
          commitProject((p) => ({
            ...p,
            clips: exec.result,
          }));
          set({ selectedClipIds: [], rustBridgeStatus: rustEngineBridge.getStatus() });
        });
        return;
      }

      commitProject((p) => ({
        ...p,
        clips: rippleMode
          ? rippleDeleteClips(p.clips, unlockedIds, p.fps)
          : p.clips.filter((c) => !unlockedIds.includes(c.id)),
      }));
      set({ selectedClipIds: [] });
    },

    duplicateSelectedClips: () => {
      const { selectedClipIds, project } = get();
      if (selectedClipIds.length === 0) return;
      const clones: TimelineClip[] = [];
      for (const id of selectedClipIds) {
        const orig = project.clips.find((c) => c.id === id);
        if (!orig) continue;
        clones.push({
          ...JSON.parse(JSON.stringify(orig)),
          id: `clip_dup_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
          startTime: snapToFrame(orig.startTime + orig.duration, project.fps),
          groupId: undefined,
        });
      }
      if (clones.length === 0) return;
      commitProject((p) => ({ ...p, clips: [...p.clips, ...clones] }));
      set({ selectedClipIds: clones.map((c) => c.id) });
    },

    copySelectedClips: () => {
      const { selectedClipIds, project } = get();
      const copied = project.clips
        .filter((c) => selectedClipIds.includes(c.id))
        .map((c) => JSON.parse(JSON.stringify(c)) as TimelineClip);
      if (copied.length > 0) {
        set({ clipboard: copied });
        get().showToast('info', `Copied ${copied.length} clip${copied.length > 1 ? 's' : ''}`);
      }
    },

    pasteClipsAtPlayhead: () => {
      const { clipboard, playheadTime, project } = get();
      if (clipboard.length === 0) return;
      const minStart = Math.min(...clipboard.map((c) => c.startTime));
      const pasted = clipboard.map((c, idx) => ({
        ...(JSON.parse(JSON.stringify(c)) as TimelineClip),
        id: `clip_pst_${Date.now().toString(36)}_${idx}`,
        startTime: snapToFrame(playheadTime + (c.startTime - minStart), project.fps),
        groupId: undefined,
      }));
      commitProject((p) => ({ ...p, clips: [...p.clips, ...pasted] }));
      set({ selectedClipIds: pasted.map((c) => c.id) });
    },

    groupSelectedClips: () => {
      const { selectedClipIds } = get();
      if (selectedClipIds.length < 2) {
        get().showToast('info', 'Select 2 or more clips (Shift+Click) to group');
        return;
      }
      const groupId = `grp_${Date.now().toString(36)}`;
      commitProject((p) => ({
        ...p,
        clips: p.clips.map((c) => (selectedClipIds.includes(c.id) ? { ...c, groupId } : c)),
      }));
      get().showToast('success', `Grouped ${selectedClipIds.length} clips`);
    },

    ungroupSelectedClips: () => {
      const { selectedClipIds } = get();
      if (selectedClipIds.length === 0) return;
      commitProject((p) => ({
        ...p,
        clips: p.clips.map((c) => (selectedClipIds.includes(c.id) ? { ...c, groupId: undefined } : c)),
      }));
    },

    extractAudioFromSelectedClip: () => {
      const { selectedClipIds, project } = get();
      const vid = project.clips.find((c) => selectedClipIds.includes(c.id) && c.kind === 'video' && c.mediaId);
      if (!vid) {
        get().showToast('info', 'Select a video clip to extract its audio track');
        return;
      }
      const audioTrack = project.tracks.find((t) => t.type === 'audio' && !t.locked);
      if (!audioTrack) return;

      const audioClip: TimelineClip = {
        ...JSON.parse(JSON.stringify(vid)),
        id: `clip_aud_${Date.now().toString(36)}`,
        kind: 'audio',
        name: `${vid.name} (Audio)`,
        trackId: audioTrack.id,
        audio: { ...vid.audio, muted: false },
      };

      commitProject((p) => ({
        ...p,
        clips: [
          ...p.clips.map((c) => (c.id === vid.id ? { ...c, audio: { ...c.audio, muted: true } } : c)),
          audioClip,
        ],
      }));
      set({ selectedClipIds: [audioClip.id] });
      get().showToast('success', 'Extracted audio onto audio track');
    },

    addTrack: (type) => {
      commitProject((p) => {
        const count = p.tracks.filter((t) => t.type === type).length + 1;
        const prefix =
          type === 'video' ? 'V' : type === 'audio' ? 'A' : type === 'text' ? 'T' : type === 'effect' ? 'FX' : 'OVL';
        const newTrack: TimelineTrack = {
          id: `trk_${type}_${Date.now().toString(36)}`,
          name: `${prefix}${count}`,
          type,
          locked: false,
          visible: true,
          muted: false,
          solo: false,
          height: type === 'video' ? 60 : 48,
          order: type === 'audio' ? p.tracks.length : 0,
        };
        const list = type === 'audio' ? [...p.tracks, newTrack] : [newTrack, ...p.tracks];
        return {
          ...p,
          tracks: list.map((t, idx) => ({ ...t, order: idx })),
        };
      });
    },

    reorderTrack: (trackId, direction) => {
      commitProject((p) => {
        const sorted = [...p.tracks].sort((a, b) => a.order - b.order);
        const idx = sorted.findIndex((t) => t.id === trackId);
        if (idx === -1) return p;
        const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
        if (swapIdx < 0 || swapIdx >= sorted.length) return p;
        [sorted[idx], sorted[swapIdx]] = [sorted[swapIdx], sorted[idx]];
        return {
          ...p,
          tracks: sorted.map((t, order) => ({ ...t, order })),
        };
      });
    },

    toggleTrackProp: (trackId, prop) => {
      commitProject((p) => ({
        ...p,
        tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, [prop]: !t[prop] } : t)),
      }));
    },

    updateClipTransform: (clipId, patch) => {
      commitProject(
        (p) => ({
          ...p,
          clips: p.clips.map((c) => (c.id === clipId ? { ...c, transform: { ...c.transform, ...patch } } : c)),
        }),
        true,
        `transform:${clipId}`
      );
    },

    updateClipColor: (clipId, patch) => {
      commitProject(
        (p) => ({
          ...p,
          clips: p.clips.map((c) => (c.id === clipId ? { ...c, color: { ...c.color, ...patch } } : c)),
        }),
        true,
        `color:${clipId}`
      );
    },

    applyColorPresetToClip: (clipId, presetId) => {
      const preset = COLOR_PRESETS.find((p) => p.id === presetId);
      if (!preset) return;
      commitProject((p) => ({
        ...p,
        clips: p.clips.map((c) =>
          c.id === clipId
            ? { ...c, color: { ...createDefaultColorGrade(), ...preset.grade, presetId: preset.id } }
            : c
        ),
      }));
    },

    updateClipSpeed: (clipId, patch) => {
      commitProject((p) => ({
        ...p,
        clips: p.clips.map((c) => {
          if (c.id !== clipId) return c;
          const nextSpeed = { ...c.speed, ...patch };
          const sourceSpan = Math.max(MIN_CLIP_DURATION, c.sourceOut - c.sourceIn);
          const nextDuration =
            patch.rate !== undefined
              ? Math.max(MIN_CLIP_DURATION, snapToFrame(sourceSpan / Math.max(0.25, nextSpeed.rate), p.fps))
              : c.duration;
          return { ...c, speed: nextSpeed, duration: nextDuration };
        }),
      }));
    },

    freezeFrameAtPlayhead: (clipId) => {
      const { playheadTime, project } = get();
      const clip = project.clips.find((c) => c.id === clipId);
      if (!clip) return;
      const local = Math.max(0, Math.min(clip.duration, playheadTime - clip.startTime));
      commitProject((p) => ({
        ...p,
        clips: p.clips.map((c) =>
          c.id === clipId
            ? { ...c, speed: { ...c.speed, freezeFrameAt: c.speed.freezeFrameAt !== null ? null : local } }
            : c
        ),
      }));
    },

    updateClipAudio: (clipId, patch) => {
      commitProject(
        (p) => ({
          ...p,
          clips: p.clips.map((c) => (c.id === clipId ? { ...c, audio: { ...c.audio, ...patch } } : c)),
        }),
        true,
        `audio:${clipId}`
      );
    },

    updateClipText: (clipId, patch) => {
      commitProject(
        (p) => ({
          ...p,
          clips: p.clips.map((c) =>
            c.id === clipId && c.text
              ? {
                  ...c,
                  name: patch.content ? patch.content.slice(0, 26) : c.name,
                  text: { ...c.text, ...patch },
                }
              : c
          ),
        }),
        true,
        `text:${clipId}`
      );
    },

    updateClipSticker: (clipId, patch) => {
      commitProject((p) => ({
        ...p,
        clips: p.clips.map((c) =>
          c.id === clipId && c.sticker ? { ...c, sticker: { ...c.sticker, ...patch } } : c
        ),
      }));
    },

    updateClipEffect: (clipId, effectId, patch) => {
      commitProject((p) => ({
        ...p,
        clips: p.clips.map((c) =>
          c.id === clipId
            ? { ...c, effects: c.effects.map((e) => (e.id === effectId ? { ...e, ...patch } : e)) }
            : c
        ),
      }));
    },

    removeClipEffect: (clipId, effectId) => {
      commitProject((p) => ({
        ...p,
        clips: p.clips.map((c) =>
          c.id === clipId ? { ...c, effects: c.effects.filter((e) => e.id !== effectId) } : c
        ),
      }));
    },

    setClipTransition: (clipId, edge, transition) => {
      commitProject((p) => ({
        ...p,
        clips: p.clips.map((c) =>
          c.id === clipId
            ? edge === 'in'
              ? { ...c, transitionIn: transition }
              : { ...c, transitionOut: transition }
            : c
        ),
      }));
    },

    upsertKeyframe: (clipId, property, localTime, value, easing = 'easeInOut', bezier) => {
      commitProject((p) => ({
        ...p,
        clips: p.clips.map((c) => {
          if (c.id !== clipId) return c;
          const t = snapToFrame(Math.max(0, Math.min(c.duration, localTime)), p.fps);
          const existing = c.keyframes.find((k) => k.property === property && Math.abs(k.time - t) < 0.04);
          if (existing) {
            return {
              ...c,
              keyframes: c.keyframes.map((k) =>
                k.id === existing.id ? { ...k, value, easing, bezier: bezier ?? k.bezier } : k
              ),
            };
          }
          return {
            ...c,
            keyframes: [
              ...c.keyframes,
              {
                id: `kf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
                time: t,
                property,
                value,
                easing,
                bezier: bezier ?? [0.25, 0.1, 0.25, 1],
              },
            ],
          };
        }),
      }));
    },

    updateKeyframe: (clipId, keyframeId, patch) => {
      commitProject((p) => ({
        ...p,
        clips: p.clips.map((c) =>
          c.id === clipId
            ? { ...c, keyframes: c.keyframes.map((k) => (k.id === keyframeId ? { ...k, ...patch } : k)) }
            : c
        ),
      }));
    },

    removeKeyframe: (clipId, keyframeId) => {
      commitProject((p) => ({
        ...p,
        clips: p.clips.map((c) =>
          c.id === clipId ? { ...c, keyframes: c.keyframes.filter((k) => k.id !== keyframeId) } : c
        ),
      }));
    },

    addCaption: (text = 'New subtitle caption') => {
      const start = snapToFrame(get().playheadTime, get().project.fps);
      const end = Number((start + 2.5).toFixed(2));
      const words = text.split(/\s+/).filter(Boolean);
      const wDur = words.length > 0 ? (end - start) / words.length : 0;
      const seg: CaptionSegment = {
        id: `cap_${Date.now().toString(36)}`,
        startTime: start,
        endTime: end,
        text,
        words: words.map((word, idx) => ({
          word,
          start: Number((start + idx * wDur).toFixed(3)),
          end: Number((start + (idx + 1) * wDur).toFixed(3)),
        })),
      };
      commitProject((p) => ({ ...p, captions: [...p.captions, seg].sort((a, b) => a.startTime - b.startTime) }));
    },

    updateCaption: (captionId, patch) => {
      commitProject((p) => ({
        ...p,
        captions: p.captions.map((cap) => {
          if (cap.id !== captionId) return cap;
          const next = { ...cap, ...patch };
          const words = next.text.split(/\s+/).filter(Boolean);
          const wDur = words.length > 0 ? Math.max(0.1, next.endTime - next.startTime) / words.length : 0;
          return {
            ...next,
            words: words.map((word, idx) => ({
              word,
              start: Number((next.startTime + idx * wDur).toFixed(3)),
              end: Number((next.startTime + (idx + 1) * wDur).toFixed(3)),
            })),
          };
        }),
      }));
    },

    deleteCaption: (captionId) => {
      commitProject((p) => ({ ...p, captions: p.captions.filter((c) => c.id !== captionId) }));
    },

    importSRTCaptions: (srtContent) => {
      const parsed = parseSRT(srtContent);
      if (parsed.length === 0) {
        get().showToast('error', 'No valid SRT subtitle blocks found.');
        return;
      }
      commitProject((p) => ({ ...p, captions: parsed }));
      get().showToast('success', `Imported ${parsed.length} subtitles from SRT`);
    },

    updateCaptionStyle: (patch) => {
      commitProject((p) => ({ ...p, captionStyle: { ...p.captionStyle, ...patch } }));
    },

    setCaptionsFromTranscription: (segments) => {
      commitProject((p) => ({ ...p, captions: segments }));
    },

    applyProjectTemplate: (templateId) => {
      const tpl = PROJECT_TEMPLATES.find((t) => t.id === templateId);
      if (!tpl) return;
      const preset = COLOR_PRESETS.find((c) => c.id === tpl.colorPresetId);
      const dims = getDimensionsForAspectRatio(tpl.aspectRatio, 1080);

      commitProject((p) => {
        const updatedClips = p.clips.map((c) => {
          if (c.kind !== 'video' && c.kind !== 'image') return c;
          const nextEffects = [...c.effects];
          if (tpl.effectType && !nextEffects.some((e) => e.type === tpl.effectType)) {
            const cat = EFFECT_CATALOG.find((e) => e.type === tpl.effectType);
            if (cat) {
              nextEffects.push({
                id: `fx_tpl_${Date.now().toString(36)}`,
                type: cat.type,
                label: cat.label,
                intensity: cat.defaultIntensity,
                enabled: true,
              });
            }
          }
          return {
            ...c,
            transform: { ...c.transform, fitMode: (tpl.aspectRatio === '9:16' ? 'cover' : 'contain') as 'cover' | 'contain' },
            color: preset ? { ...createDefaultColorGrade(), ...preset.grade, presetId: preset.id } : c.color,
            effects: nextEffects,
            transitionIn: { type: tpl.transitionType, duration: 0.45, intensity: 80 },
          };
        });

        const textTrack = p.tracks.find((t) => t.type === 'text');
        const textPreset = TEXT_PRESETS.find((t) => t.id === tpl.titlePresetId) ?? TEXT_PRESETS[0];
        if (textTrack) {
          const tProps = createDefaultText(tpl.titleText);
          tProps.fontFamily = textPreset.fontFamily;
          tProps.fontSize = textPreset.fontSize;
          tProps.color = textPreset.color;
          tProps.backgroundColor = textPreset.backgroundColor;
          tProps.backgroundOpacity = textPreset.backgroundOpacity;
          tProps.animation = textPreset.animation;
          updatedClips.push({
            id: `clip_tpl_txt_${Date.now().toString(36)}`,
            kind: 'text',
            name: tpl.name,
            trackId: textTrack.id,
            startTime: 0,
            duration: 3.5,
            sourceIn: 0,
            sourceOut: 3.5,
            transform: { ...createDefaultTransform(), y: textPreset.yOffset },
            speed: createDefaultSpeed(),
            color: createDefaultColorGrade(),
            effects: [],
            transitionIn: { type: 'fade', duration: 0.3, intensity: 80 },
            transitionOut: { type: 'fade', duration: 0.3, intensity: 80 },
            keyframes: [],
            audio: createDefaultAudio(),
            text: tProps,
          });
        }

        return {
          ...p,
          aspectRatio: tpl.aspectRatio,
          fps: tpl.fps,
          width: dims.width,
          height: dims.height,
          clips: updatedClips,
        };
      });
      get().showToast('success', `Applied "${tpl.name}" template`);
    },

    sendAIInstruction: async (instruction, mode = 'custom', includeFrame = true) => {
      const trimmed = instruction.trim();
      if (!trimmed) return;

      const userMsg: AIMessage = {
        id: `msg_u_${Date.now().toString(36)}`,
        role: 'user',
        content: trimmed,
        timestamp: Date.now(),
      };

      const history = get().aiMessages.map((m) => ({ role: m.role, content: m.content }));
      set((state) => ({
        aiMessages: [...state.aiMessages, userMsg],
        isAIBusy: true,
      }));

      try {
        const previewFrameBase64 = includeFrame ? get().frameCaptureFn?.() ?? undefined : undefined;
        const headers = await buildApiAuthHeaders({ 'Content-Type': 'application/json' }, getFirebaseIdToken);
        const resp = await fetch(resolveApiUrl('/api/ai/edit'), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            instruction: trimmed,
            mode,
            project: get().project,
            history,
            previewFrameBase64,
          }),
        });

        const data = (await resp.json()) as { plan?: AIEditPlan; error?: string };
        if (!resp.ok || !data.plan) {
          throw new Error(data.error || 'Gemini AI could not generate an editing plan.');
        }

        const assistantMsg: AIMessage = {
          id: `msg_a_${Date.now().toString(36)}`,
          role: 'assistant',
          content: data.plan.summary,
          timestamp: Date.now(),
          plan: data.plan,
        };

        set((state) => ({
          aiMessages: [...state.aiMessages, assistantMsg],
          isAIBusy: false,
        }));
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'AI request failed.';
        const assistantErr: AIMessage = {
          id: `msg_e_${Date.now().toString(36)}`,
          role: 'assistant',
          content: 'Unable to generate editing plan.',
          error: errMsg,
          timestamp: Date.now(),
        };
        set((state) => ({
          aiMessages: [...state.aiMessages, assistantErr],
          isAIBusy: false,
        }));
      }
    },

    applyProposedAIPlan: (messageId) => {
      const msg = get().aiMessages.find((m) => m.id === messageId);
      if (!msg?.plan) return;
      const plan = msg.plan;

      commitProject((prev) => applyAIEditPlan(prev, plan));

      set((state) => ({
        aiMessages: state.aiMessages.map((m) =>
          m.id === messageId && m.plan ? { ...m, plan: { ...m.plan, applied: true } } : m
        ),
      }));
      get().showToast('success', `Applied ${plan.operations.length} AI edits (Undo anytime with Ctrl+Z)`);
    },
  };
});
