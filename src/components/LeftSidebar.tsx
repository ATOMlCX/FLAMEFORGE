import React, { useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  Captions,
  Cloud,
  Download,
  Eye,
  Film,
  FolderOpen,
  LayoutTemplate,
  Link2,
  Loader2,
  Mic,
  Music,
  Palette,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Square,
  Sticker,
  Trash2,
  Type as TypeIcon,
  Upload,
  Wand2,
} from 'lucide-react';
import { useEditorStore, type LeftSidebarTab } from '../store/editorStore';
import {
  COLOR_PRESETS,
  EFFECT_CATALOG,
  PROJECT_TEMPLATES,
  STICKER_PRESETS,
  TEXT_PRESETS,
  TRANSITION_CATALOG,
} from '../engine/presets';
import { formatDurationShort } from '../engine/timebase';
import { VoiceoverRecorder } from '../engine/audio';
import { generateSRT } from '../engine/srt';
import { AIStudioPanel } from './AIStudioPanel';
import { findMissingMediaAssets } from '../engine/projectBackup';
import { buildApiAuthHeaders, resolveApiUrl } from '../platform/platformAdapter';
import { getFirebaseIdToken } from '../storage/firebase';
import type { CaptionSegment } from '../types/project';

const NAV_TABS: Array<{ id: LeftSidebarTab; label: string; icon: React.FC<{ className?: string }> }> = [
  { id: 'media', label: 'Media', icon: FolderOpen },
  { id: 'audio', label: 'Audio', icon: Music },
  { id: 'text', label: 'Text', icon: TypeIcon },
  { id: 'captions', label: 'Captions', icon: Captions },
  { id: 'stickers', label: 'Stickers', icon: Sticker },
  { id: 'effects', label: 'Effects', icon: Wand2 },
  { id: 'transitions', label: 'Transitions', icon: ArrowRightLeft },
  { id: 'filters', label: 'Filters', icon: Palette },
  { id: 'templates', label: 'Templates', icon: LayoutTemplate },
  { id: 'ai', label: 'AI Studio', icon: Sparkles },
];

interface LeftSidebarProps {
  hideRail?: boolean;
  fullWidth?: boolean;
}

export const LeftSidebar: React.FC<LeftSidebarProps> = React.memo(({ hideRail = false, fullWidth = false }) => {
  const activeTab = useEditorStore((s) => s.activeLeftTab);
  const setActiveTab = useEditorStore((s) => s.setActiveLeftTab);
  const mediaAssets = useEditorStore((s) => s.mediaAssets);
  const project = useEditorStore((s) => s.project);
  const selectedClipIds = useEditorStore((s) => s.selectedClipIds);
  const isImporting = useEditorStore((s) => s.isImporting);

  const mediaBlobs = useEditorStore((s) => s.mediaBlobs);
  const importMediaFiles = useEditorStore((s) => s.importMediaFiles);
  const relinkMediaAsset = useEditorStore((s) => s.relinkMediaAsset);
  const importRecordedAudioBlob = useEditorStore((s) => s.importRecordedAudioBlob);
  const generateSampleMedia = useEditorStore((s) => s.generateSampleMedia);
  const renameMediaAsset = useEditorStore((s) => s.renameMediaAsset);
  const deleteMediaAsset = useEditorStore((s) => s.deleteMediaAsset);
  const detectBeatsForMedia = useEditorStore((s) => s.detectBeatsForMedia);
  const generateProxyForAsset = useEditorStore((s) => s.generateProxyForAsset);
  const proxyStatuses = useEditorStore((s) => s.proxyStatuses);
  const activeProcessingMode = useEditorStore((s) => s.hybridResolution?.activeMode ?? 'local');
  const addMediaToTimeline = useEditorStore((s) => s.addMediaToTimeline);
  const addTextPresetToTimeline = useEditorStore((s) => s.addTextPresetToTimeline);
  const addStickerPresetToTimeline = useEditorStore((s) => s.addStickerPresetToTimeline);
  const addEffectToSelectionOrTrack = useEditorStore((s) => s.addEffectToSelectionOrTrack);
  const setClipTransition = useEditorStore((s) => s.setClipTransition);
  const applyColorPresetToClip = useEditorStore((s) => s.applyColorPresetToClip);
  const applyProjectTemplate = useEditorStore((s) => s.applyProjectTemplate);
  const extractAudioFromSelectedClip = useEditorStore((s) => s.extractAudioFromSelectedClip);
  const addCaption = useEditorStore((s) => s.addCaption);
  const updateCaption = useEditorStore((s) => s.updateCaption);
  const deleteCaption = useEditorStore((s) => s.deleteCaption);
  const importSRTCaptions = useEditorStore((s) => s.importSRTCaptions);
  const updateCaptionStyle = useEditorStore((s) => s.updateCaptionStyle);
  const setCaptionsFromTranscription = useEditorStore((s) => s.setCaptionsFromTranscription);
  const toggleTrackProp = useEditorStore((s) => s.toggleTrackProp);
  const openEffectPreview = useEditorStore((s) => s.openEffectPreview);
  const showToast = useEditorStore((s) => s.showToast);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const relinkInputRef = useRef<HTMLInputElement>(null);
  const relinkTargetIdRef = useRef<string | null>(null);
  const srtInputRef = useRef<HTMLInputElement>(null);
  const recorderRef = useRef<VoiceoverRecorder | null>(null);

  const [mediaQuery, setMediaQuery] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [isDragOver, setIsDragOver] = useState(false);
  const [effectCategory, setEffectCategory] = useState<'All' | 'Cinematic' | 'Motion' | 'Stylised' | 'Lighting'>('All');
  const [transitionEdge, setTransitionEdge] = useState<'in' | 'out'>('in');
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);

  const selectedClip = useMemo(
    () => project.clips.find((c) => selectedClipIds.includes(c.id)) ?? project.clips[0],
    [project.clips, selectedClipIds]
  );

  const filteredMedia = useMemo(() => {
    const q = mediaQuery.trim().toLowerCase();
    if (!q) return mediaAssets;
    return mediaAssets.filter((m) => m.name.toLowerCase().includes(q));
  }, [mediaAssets, mediaQuery]);

  const missingMedia = useMemo(
    () => findMissingMediaAssets(project, mediaAssets, mediaBlobs),
    [project, mediaAssets, mediaBlobs]
  );

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void importMediaFiles(e.dataTransfer.files);
    }
  };

  const handleToggleVoiceover = async () => {
    if (isRecording) {
      try {
        const blob = await recorderRef.current?.stop();
        setIsRecording(false);
        if (blob) {
          const recordedAsset = await importRecordedAudioBlob(blob);
          if (recordedAsset) {
            showToast('success', 'Voiceover recorded and placed on audio track');
          }
        }
      } catch (err) {
        setIsRecording(false);
        showToast('error', err instanceof Error ? err.message : 'Recording stopped with error.');
      }
      return;
    }

    try {
      const rec = new VoiceoverRecorder();
      await rec.start();
      recorderRef.current = rec;
      setIsRecording(true);
      showToast('info', 'Recording voiceover from microphone...');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Microphone permission denied or unavailable.');
    }
  };

  const handleAutoTranscribe = async () => {
    const mediaWithAudio =
      (selectedClip?.mediaId ? mediaAssets.find((m) => m.id === selectedClip.mediaId) : undefined) ||
      mediaAssets.find((m) => m.type === 'audio' || m.type === 'video');

    if (!mediaWithAudio?.serverMediaId) {
      showToast('error', 'Import a video or audio clip first to transcribe speech.');
      return;
    }

    setIsTranscribing(true);
    try {
      const headers = await buildApiAuthHeaders({ 'Content-Type': 'application/json' }, getFirebaseIdToken);
      const resp = await fetch(resolveApiUrl('/api/ai/transcribe'), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          serverMediaId: mediaWithAudio.serverMediaId,
          durationHint: mediaWithAudio.duration,
        }),
      });
      const data = (await resp.json()) as { segments?: CaptionSegment[]; notice?: string; error?: string };
      if (!resp.ok) {
        throw new Error(data.error || 'Transcription failed.');
      }
      if (data.segments && data.segments.length > 0) {
        setCaptionsFromTranscription(data.segments);
        showToast('success', `Generated ${data.segments.length} timed subtitles`);
      } else {
        showToast('info', data.notice || 'No spoken dialogue detected in this clip.');
      }
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Speech transcription failed.');
    } finally {
      setIsTranscribing(false);
    }
  };

  const handleExportSRT = () => {
    if (project.captions.length === 0) {
      showToast('info', 'Add at least one subtitle before exporting SRT.');
      return;
    }
    const content = generateSRT(project.captions);
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project.name.replace(/[^a-zA-Z0-9_-]/g, '_') || 'subtitles'}.srt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <aside
      className={`flex h-full w-full min-h-0 shrink-0 bg-[#0F1217] ${
        fullWidth ? '' : 'border-r border-[#222834] md:w-auto'
      }`}
    >
      {/* Narrow vertical icon rail (hidden in mobile bottom sheet where the hybrid bottom toolbar selects categories) */}
      {!hideRail && (
        <nav
          aria-label="Editing tools"
          className="flex w-[68px] shrink-0 flex-col items-center gap-0.5 overflow-y-auto border-r border-[#1E2430] bg-[#0C0F14] py-2"
        >
          {NAV_TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                aria-label={tab.label}
                aria-current={isActive ? 'page' : undefined}
                className={`flex w-[60px] flex-col items-center justify-center gap-0.5 rounded py-1.5 text-[9.5px] font-medium transition-colors ${
                  isActive
                    ? 'bg-[#1A202C] text-amber-400'
                    : 'text-[#8692A6] hover:bg-[#141820] hover:text-[#E2E8F0]'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span className="whitespace-nowrap">{tab.label}</span>
              </button>
            );
          })}
        </nav>
      )}

      {/* Active Tool Drawer */}
      <div
        className={`flex min-w-0 flex-1 min-h-0 flex-col overflow-hidden bg-[#10141B] ${
          fullWidth ? '' : 'md:w-[272px] md:flex-none'
        }`}
      >
        {activeTab === 'ai' && <AIStudioPanel />}

        {activeTab === 'media' && (
          <div
            className="flex h-full flex-col"
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragOver(true);
            }}
            onDragLeave={() => setIsDragOver(false)}
            onDrop={handleDrop}
          >
            <div className="border-b border-[#222834] p-3">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-white">Media Bin</h2>
                <span className="text-[11px] text-[#7C8798] font-mono tabular-nums">
                  {mediaAssets.length} items
                </span>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="video/*,audio/*,image/*,.mp4,.mov,.webm,.mp3,.wav,.aac,.png,.jpg,.jpeg,.webp"
                onChange={(e) => {
                  if (e.target.files) void importMediaFiles(e.target.files);
                  e.target.value = '';
                }}
                className="hidden"
              />

              <div
                className={`mt-2.5 flex flex-col gap-1.5 rounded-md border border-dashed p-2.5 transition-colors ${
                  isDragOver
                    ? 'border-amber-400 bg-amber-500/10'
                    : 'border-[#2B3342] bg-[#141922]'
                }`}
              >
                <button
                  type="button"
                  disabled={isImporting}
                  onClick={() => fileInputRef.current?.click()}
                  className="flex w-full items-center justify-center gap-1.5 rounded bg-amber-500 px-3 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-amber-400 disabled:opacity-50"
                >
                  {isImporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                  <span>Import Media Files</span>
                </button>
                <button
                  type="button"
                  disabled={isImporting}
                  onClick={() => void generateSampleMedia('cinematic')}
                  className="flex w-full items-center justify-center gap-1.5 rounded border border-[#2B3342] bg-[#181E29] px-2.5 py-1.5 text-[11px] font-medium text-[#CBD5E1] hover:border-amber-500/50 hover:text-white disabled:opacity-50"
                >
                  <Film className="h-3.5 w-3.5 text-amber-400" />
                  <span>Generate Sample MP4</span>
                </button>
                <p className="text-center text-[10px] text-[#7C8798]">
                  Drop MP4, MOV, WEBM, MP3, WAV, PNG, JPG
                </p>
              </div>

              <div className="relative mt-2.5">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#64748B]" />
                <input
                  type="search"
                  aria-label="Search media"
                  value={mediaQuery}
                  onChange={(e) => setMediaQuery(e.target.value)}
                  placeholder="Search media..."
                  className="w-full rounded border border-[#222834] bg-[#141820] py-1.5 pl-8 pr-2.5 text-xs text-white placeholder-[#64748B] outline-none focus:border-amber-500/60"
                />
              </div>
            </div>

            <div className="flex-1 space-y-2 overflow-y-auto p-2.5">
              <input
                ref={relinkInputRef}
                type="file"
                accept="video/*,audio/*,image/*,.mp4,.mov,.webm,.mkv,.mp3,.wav,.aac,.m4a,.ogg,.png,.jpg,.jpeg,.webp"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  const targetId = relinkTargetIdRef.current;
                  e.target.value = '';
                  relinkTargetIdRef.current = null;
                  if (file && targetId) {
                    void relinkMediaAsset(targetId, file);
                  }
                }}
              />

              {missingMedia.length > 0 && (
                <div className="space-y-1.5 rounded border border-amber-500/45 bg-amber-500/10 p-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-300">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>Missing Media ({missingMedia.length})</span>
                  </div>
                  {missingMedia.map((item) => (
                    <div
                      key={item.mediaId}
                      className="flex items-center justify-between gap-2 rounded bg-[#0D1016]/80 px-2 py-1.5 text-[11px]"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium text-white" title={item.expectedName}>
                          {item.expectedName}
                        </div>
                        <div className="text-[10px] text-[#94A3B8]">
                          {item.expectedKind} · used in {item.clipCount} clip{item.clipCount > 1 ? 's' : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          relinkTargetIdRef.current = item.mediaId;
                          relinkInputRef.current?.click();
                        }}
                        className="flex shrink-0 items-center gap-1 rounded bg-amber-500 px-2 py-1 text-[10px] font-semibold text-[#0B0D10] hover:bg-amber-400"
                      >
                        <Link2 className="h-3 w-3" />
                        <span>Relink</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {filteredMedia.length === 0 ? (
                <div className="rounded border border-[#1E2430] bg-[#12161E] p-4 text-center">
                  <p className="text-xs font-medium text-[#CBD5E1]">No media imported yet</p>
                  <p className="mt-1 text-[11px] text-[#7C8798]">
                    Import local footage or generate a real sample MP4 to start editing immediately.
                  </p>
                </div>
              ) : (
                filteredMedia.map((asset) => (
                  <div
                    key={asset.id}
                    className="group rounded border border-[#222834] bg-[#141821] p-2 transition-colors hover:border-[#334155]"
                  >
                    <div className="flex gap-2.5">
                      <button
                        type="button"
                        onClick={() => addMediaToTimeline(asset.id)}
                        title={`Add "${asset.name}" to timeline`}
                        className="relative h-14 w-20 shrink-0 overflow-hidden rounded bg-[#0B0D10]"
                      >
                        {asset.thumbnailUrl ? (
                          <img
                            src={asset.thumbnailUrl}
                            alt={asset.name}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-[#64748B]">
                            {asset.type === 'audio' ? <Music className="h-5 w-5 text-amber-400" /> : <Film className="h-5 w-5" />}
                          </div>
                        )}
                        <span className="absolute bottom-0.5 right-0.5 rounded bg-black/80 px-1 py-0.5 font-mono text-[9px] text-white tabular-nums">
                          {formatDurationShort(asset.duration)}
                        </span>
                      </button>

                      <div className="flex min-w-0 flex-1 flex-col justify-between">
                        {renamingId === asset.id ? (
                          <input
                            type="text"
                            aria-label="Rename media asset"
                            value={renameValue}
                            autoFocus
                            onChange={(e) => setRenameValue(e.target.value)}
                            onBlur={() => {
                              void renameMediaAsset(asset.id, renameValue);
                              setRenamingId(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                void renameMediaAsset(asset.id, renameValue);
                                setRenamingId(null);
                              }
                            }}
                            className="w-full rounded border border-amber-500 bg-[#0B0D10] px-1.5 py-0.5 text-xs text-white outline-none"
                          />
                        ) : (
                          <div className="truncate text-xs font-medium text-[#E6E9EF]" title={asset.name}>
                            {asset.name}
                          </div>
                        )}

                        <div className="flex items-center gap-1.5 text-[10px] text-[#7C8798] font-mono tabular-nums">
                          <span>{asset.type}</span>
                          {asset.width > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{asset.width}×{asset.height}</span>
                            </>
                          )}
                          {asset.type === 'video' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{Math.round(asset.fps)}fps</span>
                            </>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-1 pt-0.5">
                          <button
                            type="button"
                            onClick={() => addMediaToTimeline(asset.id)}
                            aria-label={`Add ${asset.name} to timeline`}
                            className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded bg-[#1E2533] px-2 py-0.5 text-[10px] font-medium text-amber-400 hover:bg-amber-500 hover:text-[#0B0D10]"
                          >
                            <Plus className="h-3 w-3" />
                            <span>Timeline</span>
                          </button>
                          {asset.type === 'video' && (() => {
                            const pStatus = proxyStatuses[asset.id];
                            if (asset.proxyObjectUrl || asset.proxyUrl || pStatus?.state === 'ready') {
                              return (
                                <span
                                  title={pStatus?.reason || 'Cached editing proxy active for playback (original used for final export)'}
                                  className="shrink-0 whitespace-nowrap rounded border border-sky-500/35 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[9px] font-medium text-sky-300"
                                >
                                  Proxy {asset.proxyResolution || pStatus?.resolution || '480p'}
                                </span>
                              );
                            }
                            if (pStatus?.state === 'generating' || pStatus?.state === 'queued') {
                              return (
                                <span
                                  title={pStatus.reason || 'Generating editing proxy in background'}
                                  className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[9px] font-medium text-amber-300"
                                >
                                  <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                  <span>{pStatus.state === 'queued' ? 'Queued' : `${pStatus.progress}%`}</span>
                                </span>
                              );
                            }
                            return (
                              <button
                                type="button"
                                onClick={() => void generateProxyForAsset(asset.id)}
                                title={
                                  activeProcessingMode === 'cloud'
                                    ? 'Generate cached editing proxy (free cloud or local IndexedDB)'
                                    : 'Generate cached local editing proxy in IndexedDB (original preserved for export)'
                                }
                                aria-label={`Generate proxy for ${asset.name}`}
                                className="flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded border border-[#252C38] px-1.5 py-0.5 text-[9px] font-medium text-[#94A3B8] hover:border-sky-500/50 hover:text-sky-300"
                              >
                                <Cloud className="h-2.5 w-2.5" />
                                <span>Proxy</span>
                              </button>
                            );
                          })()}
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingId(asset.id);
                              setRenameValue(asset.name);
                            }}
                            aria-label={`Rename ${asset.name}`}
                            className="rounded p-1 text-[#7C8798] hover:bg-[#1E2533] hover:text-white"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void deleteMediaAsset(asset.id)}
                            aria-label={`Delete ${asset.name}`}
                            className="rounded p-1 text-[#7C8798] hover:bg-red-500/20 hover:text-red-400"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {activeTab === 'audio' && (
          <div className="flex h-full flex-col overflow-y-auto p-3 space-y-4">
            <div>
              <h2 className="text-xs font-semibold text-white">Audio Studio</h2>
              <p className="mt-1 text-[11px] text-[#94A3B8]">
                Record voiceover, extract video audio, or analyze beats for Beat Sync.
              </p>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={() => void handleToggleVoiceover()}
                className={`flex w-full items-center justify-center gap-2 rounded px-3 py-2 text-xs font-semibold transition-colors ${
                  isRecording
                    ? 'bg-red-600 text-white hover:bg-red-500'
                    : 'bg-amber-500 text-[#0B0D10] hover:bg-amber-400'
                }`}
              >
                {isRecording ? <Square className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                <span>{isRecording ? 'Stop Voiceover Recording' : 'Record Voiceover'}</span>
              </button>

              <button
                type="button"
                onClick={extractAudioFromSelectedClip}
                className="flex w-full items-center justify-center gap-2 rounded border border-[#252C38] bg-[#141821] px-3 py-2 text-xs font-medium text-[#CBD5E1] hover:border-[#374151] hover:text-white"
              >
                <Music className="h-3.5 w-3.5 text-amber-400" />
                <span>Extract Audio from Selected Video</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const candidate =
                    mediaAssets.find((m) => m.id === selectedClip?.mediaId) ||
                    mediaAssets.find((m) => m.type === 'audio' || m.type === 'video');
                  if (candidate) void detectBeatsForMedia(candidate.id);
                  else showToast('info', 'Import a video or audio clip first.');
                }}
                className="flex w-full items-center justify-center gap-2 rounded border border-[#252C38] bg-[#141821] px-3 py-2 text-xs font-medium text-[#CBD5E1] hover:border-amber-500/50 hover:text-white"
              >
                <Activity className="h-3.5 w-3.5 text-amber-400" />
                <span>Detect Beat Markers ({project.beatMarkers.length})</span>
              </button>
            </div>

            <div className="border-t border-[#222834] pt-3">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[11px] font-medium text-[#94A3B8]">Audio DSP Effects (Preview)</span>
                <span className="text-[10px] text-[#64748B]">Web Audio</span>
              </div>
              <div className="space-y-1.5">
                {[
                  { id: 'studio_voice', label: 'Studio Voice Clarity', desc: 'Vocal presence EQ & dynamics' },
                  { id: 'cinema_reverb', label: 'Cinema Hall Reverb', desc: 'Spatial convolution tail' },
                  { id: 'radio', label: 'Broadcast Radio', desc: 'Band-limited retro filter' },
                  { id: 'bass_boost', label: 'Sub Bass Boost', desc: 'Punchy low-shelf boost' },
                ].map((afx) => (
                  <button
                    key={afx.id}
                    type="button"
                    data-testid={`preview-audio-${afx.id}`}
                    onClick={() => openEffectPreview(`audio:${afx.id}`)}
                    className="flex w-full items-center justify-between gap-2 rounded border border-[#222834] bg-[#141821] px-2.5 py-2 text-left transition-colors hover:border-amber-500/60"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-white">{afx.label}</div>
                      <div className="truncate text-[10px] text-[#7C8798]">{afx.desc}</div>
                    </div>
                    <Eye className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                  </button>
                ))}
              </div>
            </div>

            <div className="border-t border-[#222834] pt-3">
              <div className="mb-2 text-[11px] font-medium text-[#94A3B8]">Track Mixer</div>
              <div className="space-y-2">
                {project.tracks
                  .filter((t) => t.type === 'audio' || t.type === 'video')
                  .map((track) => (
                    <div
                      key={track.id}
                      className="flex items-center justify-between rounded border border-[#222834] bg-[#141821] px-2.5 py-2"
                    >
                      <span className="text-xs font-medium text-[#E2E8F0]">{track.name}</span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => toggleTrackProp(track.id, 'muted')}
                          className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                            track.muted ? 'bg-red-500/20 text-red-400' : 'bg-[#1D2430] text-[#94A3B8] hover:text-white'
                          }`}
                        >
                          M
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleTrackProp(track.id, 'solo')}
                          className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                            track.solo ? 'bg-amber-500/25 text-amber-300' : 'bg-[#1D2430] text-[#94A3B8] hover:text-white'
                          }`}
                        >
                          S
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'text' && (
          <div className="flex h-full flex-col overflow-y-auto p-3 space-y-2.5">
            <div>
              <h2 className="text-xs font-semibold text-white">Typography & Motion Titles</h2>
              <p className="mt-1 text-[11px] text-[#94A3B8]">
                Click any title to preview live fonts, animation, and styling before inserting, or press + to add directly.
              </p>
            </div>

            <div className="space-y-2">
              {TEXT_PRESETS.map((preset) => (
                <div
                  key={preset.id}
                  className="flex w-full flex-col gap-1.5 rounded border border-[#222834] bg-[#141821] p-2.5 transition-colors hover:border-amber-500/60"
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <button
                      type="button"
                      data-testid={`preview-text-${preset.id}`}
                      onClick={() => openEffectPreview(`text:${preset.id}`)}
                      className="flex min-w-0 flex-1 items-center justify-between text-left"
                    >
                      <span className="truncate text-xs font-semibold text-white">{preset.name}</span>
                      <span className="text-[10px] text-[#7C8798] ml-2">{preset.category}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => addTextPresetToTimeline(preset.id)}
                      title={`Insert ${preset.name} directly`}
                      aria-label={`Insert ${preset.name}`}
                      className="rounded border border-[#252C38] bg-[#1A202B] p-1 text-amber-400 hover:bg-amber-500 hover:text-[#0B0D10]"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => openEffectPreview(`text:${preset.id}`)}
                    className="w-full truncate rounded bg-[#0B0D10] px-2.5 py-2 text-center text-xs font-bold hover:ring-1 hover:ring-amber-500/40"
                    style={{ color: preset.color, fontFamily: preset.fontFamily }}
                  >
                    {preset.sampleText.split('\n')[0]}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'captions' && (
          <div className="flex h-full flex-col">
            <div className="border-b border-[#222834] p-3 space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-white">Captions & SRT</h2>
                <span className="text-[11px] text-[#7C8798] font-mono tabular-nums">
                  {project.captions.length} lines
                </span>
              </div>

              <button
                type="button"
                disabled={isTranscribing}
                onClick={() => void handleAutoTranscribe()}
                className="flex w-full items-center justify-center gap-1.5 rounded bg-amber-500 px-3 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-amber-400 disabled:opacity-50"
              >
                {isTranscribing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                <span>Auto-Transcribe Speech</span>
              </button>

              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => addCaption()}
                  className="flex items-center justify-center gap-1 rounded border border-[#252C38] bg-[#141821] py-1.5 text-[11px] font-medium text-[#CBD5E1] hover:text-white"
                >
                  <Plus className="h-3 w-3" />
                  <span>Add</span>
                </button>
                <button
                  type="button"
                  onClick={() => srtInputRef.current?.click()}
                  className="flex items-center justify-center gap-1 rounded border border-[#252C38] bg-[#141821] py-1.5 text-[11px] font-medium text-[#CBD5E1] hover:text-white"
                >
                  <Upload className="h-3 w-3" />
                  <span>SRT In</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportSRT}
                  className="flex items-center justify-center gap-1 rounded border border-[#252C38] bg-[#141821] py-1.5 text-[11px] font-medium text-[#CBD5E1] hover:text-white"
                >
                  <Download className="h-3 w-3" />
                  <span>SRT Out</span>
                </button>
              </div>
              <input
                ref={srtInputRef}
                type="file"
                accept=".srt,.txt"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    const text = await file.text();
                    importSRTCaptions(text);
                  }
                  e.target.value = '';
                }}
                className="hidden"
              />

              {/* Caption Style Controls */}
              <div className="grid grid-cols-2 gap-2 pt-1 text-[11px]">
                <label className="flex flex-col gap-1 text-[#94A3B8]">
                  <span>Size ({project.captionStyle.fontSize}px)</span>
                  <input
                    type="range"
                    min={20}
                    max={80}
                    value={project.captionStyle.fontSize}
                    onChange={(e) => updateCaptionStyle({ fontSize: Number(e.target.value) })}
                    className="studio-slider"
                  />
                </label>
                <label className="flex flex-col gap-1 text-[#94A3B8]">
                  <span>Style</span>
                  <select
                    value={project.captionStyle.animation}
                    onChange={(e) =>
                      updateCaptionStyle({
                        animation: e.target.value as 'none' | 'pop' | 'karaoke' | 'fade',
                      })
                    }
                    className="rounded border border-[#252C38] bg-[#141821] px-1.5 py-1 text-[11px] text-white outline-none"
                  >
                    <option value="karaoke">Word Highlight</option>
                    <option value="pop">Pop</option>
                    <option value="fade">Fade</option>
                    <option value="none">Static</option>
                  </select>
                </label>
              </div>
            </div>

            <div className="flex-1 space-y-2 overflow-y-auto p-2.5">
              {project.captions.length === 0 ? (
                <p className="py-4 text-center text-[11px] text-[#7C8798]">
                  No subtitles yet. Auto-transcribe, import an .srt file, or add lines manually.
                </p>
              ) : (
                project.captions.map((cap) => (
                  <div key={cap.id} className="rounded border border-[#222834] bg-[#141821] p-2 space-y-1.5">
                    <div className="flex items-center justify-between gap-1 text-[10px] font-mono tabular-nums">
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          step="0.1"
                          min="0"
                          aria-label="Caption start time"
                          value={cap.startTime}
                          onChange={(e) => updateCaption(cap.id, { startTime: Math.max(0, Number(e.target.value)) })}
                          className="w-14 rounded border border-[#252C38] bg-[#0B0D10] px-1 py-0.5 text-white"
                        />
                        <span className="text-[#64748B]">→</span>
                        <input
                          type="number"
                          step="0.1"
                          min="0.1"
                          aria-label="Caption end time"
                          value={cap.endTime}
                          onChange={(e) =>
                            updateCaption(cap.id, { endTime: Math.max(cap.startTime + 0.1, Number(e.target.value)) })
                          }
                          className="w-14 rounded border border-[#252C38] bg-[#0B0D10] px-1 py-0.5 text-white"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => deleteCaption(cap.id)}
                        aria-label="Delete subtitle"
                        className="rounded p-1 text-[#7C8798] hover:text-red-400"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                    <textarea
                      rows={2}
                      aria-label="Subtitle text"
                      value={cap.text}
                      onChange={(e) => updateCaption(cap.id, { text: e.target.value })}
                      className="w-full resize-none rounded border border-[#252C38] bg-[#0B0D10] p-1.5 text-xs text-white outline-none focus:border-amber-500/60"
                    />
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {activeTab === 'stickers' && (
          <div className="flex h-full flex-col overflow-y-auto p-3 space-y-2.5">
            <div>
              <h2 className="text-xs font-semibold text-white">Graphic Overlays & Motion Shapes</h2>
              <p className="mt-1 text-[11px] text-[#94A3B8]">
                Click to preview vector HUDs, frames, and arrows live, or press + to insert directly.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {STICKER_PRESETS.map((st) => (
                <div
                  key={st.id}
                  className="flex flex-col gap-1.5 rounded border border-[#222834] bg-[#141821] p-2 transition-colors hover:border-amber-500/60"
                >
                  <button
                    type="button"
                    data-testid={`preview-overlay-${st.id}`}
                    onClick={() => openEffectPreview(`overlay:${st.id}`)}
                    className="flex h-10 w-full items-center justify-center rounded bg-[#0B0D10] text-[10px] font-bold tracking-wider hover:ring-1 hover:ring-amber-500/40"
                    style={{ color: st.primaryColor }}
                  >
                    {st.label || st.shape.replace('_', ' ').toUpperCase()}
                  </button>
                  <div className="flex items-center justify-between gap-1">
                    <button
                      type="button"
                      onClick={() => openEffectPreview(`overlay:${st.id}`)}
                      className="truncate text-[11px] font-medium text-[#E2E8F0] hover:text-amber-300 text-left"
                    >
                      {st.name}
                    </button>
                    <button
                      type="button"
                      onClick={() => addStickerPresetToTimeline(st.id)}
                      title={`Insert ${st.name} directly`}
                      aria-label={`Insert ${st.name}`}
                      className="rounded p-0.5 text-amber-400 hover:bg-amber-500 hover:text-[#0B0D10]"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'effects' && (
          <div className="flex h-full flex-col">
            <div className="border-b border-[#222834] p-3 space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-white">Effects Library</h2>
                <span className="text-[10px] text-[#7C8798]">Click to preview</span>
              </div>
              <div className="flex flex-wrap gap-1">
                {(['All', 'Cinematic', 'Motion', 'Stylised', 'Lighting'] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setEffectCategory(cat)}
                    className={`rounded px-2 py-1 text-[10px] font-medium transition-colors ${
                      effectCategory === cat
                        ? 'bg-amber-500 text-[#0B0D10]'
                        : 'bg-[#171C26] text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex-1 space-y-1.5 overflow-y-auto p-2.5">
              {EFFECT_CATALOG.filter((e) => effectCategory === 'All' || e.category === effectCategory).map((fx) => (
                <div
                  key={fx.type}
                  className="flex w-full items-center justify-between gap-1.5 rounded border border-[#222834] bg-[#141821] px-2.5 py-2 transition-colors hover:border-amber-500/60"
                >
                  <button
                    type="button"
                    data-testid={`preview-effect-${fx.type}`}
                    onClick={() => openEffectPreview(`effect:${fx.type}`)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="truncate text-xs font-medium text-white">{fx.label}</div>
                    <div className="truncate text-[10px] text-[#7C8798]">{fx.description}</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => openEffectPreview(`effect:${fx.type}`)}
                    title={`Preview ${fx.label}`}
                    aria-label={`Preview ${fx.label}`}
                    className="rounded p-1 text-[#94A3B8] hover:bg-[#1E2533] hover:text-amber-300"
                  >
                    <Eye className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => addEffectToSelectionOrTrack(fx.type)}
                    title={`Quick apply ${fx.label}`}
                    aria-label={`Apply ${fx.label}`}
                    className="rounded p-1 text-amber-400 hover:bg-amber-500 hover:text-[#0B0D10]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'transitions' && (
          <div className="flex h-full flex-col">
            <div className="border-b border-[#222834] p-3 space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-white">Transitions</h2>
                <span className="text-[10px] text-[#7C8798]">Click to preview</span>
              </div>
              <div className="grid grid-cols-2 gap-1 rounded bg-[#141821] p-1">
                <button
                  type="button"
                  onClick={() => setTransitionEdge('in')}
                  className={`rounded py-1 text-[11px] font-medium ${
                    transitionEdge === 'in' ? 'bg-amber-500 text-[#0B0D10]' : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  Transition In
                </button>
                <button
                  type="button"
                  onClick={() => setTransitionEdge('out')}
                  className={`rounded py-1 text-[11px] font-medium ${
                    transitionEdge === 'out' ? 'bg-amber-500 text-[#0B0D10]' : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  Transition Out
                </button>
              </div>
              <p className="text-[10px] text-[#7C8798]">
                Target: {selectedClip ? selectedClip.name : 'Select a clip on the timeline'}
              </p>
            </div>
            <div className="flex-1 space-y-1.5 overflow-y-auto p-2.5">
              {TRANSITION_CATALOG.map((tr) => (
                <div
                  key={tr.type}
                  className="flex w-full items-center justify-between gap-1.5 rounded border border-[#222834] bg-[#141821] px-2.5 py-2 hover:border-amber-500/60"
                >
                  <button
                    type="button"
                    data-testid={`preview-transition-${tr.type}`}
                    onClick={() => openEffectPreview(`transition:${tr.type}`)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="text-xs font-medium text-white">{tr.label}</div>
                    <div className="truncate text-[10px] text-[#7C8798]">{tr.description}</div>
                  </button>
                  <span className="font-mono text-[10px] text-[#7C8798] tabular-nums">{tr.defaultDuration}s</span>
                  <button
                    type="button"
                    onClick={() => {
                      if (!selectedClip) {
                        showToast('info', 'Add and select a clip on the timeline first.');
                        return;
                      }
                      setClipTransition(selectedClip.id, transitionEdge, {
                        type: tr.type,
                        duration: tr.defaultDuration,
                        intensity: 80,
                      });
                      showToast('success', `Applied ${tr.label} (${transitionEdge.toUpperCase()})`);
                    }}
                    title={`Quick apply ${tr.label}`}
                    aria-label={`Apply ${tr.label}`}
                    className="rounded p-1 text-amber-400 hover:bg-amber-500 hover:text-[#0B0D10]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'filters' && (
          <div className="flex h-full flex-col overflow-y-auto p-3 space-y-2.5">
            <div>
              <h2 className="text-xs font-semibold text-white">Colour Grading & Looks</h2>
              <p className="mt-1 text-[11px] text-[#94A3B8]">
                Click any look to preview with live before/after split & sliders before applying.
              </p>
            </div>
            <button
              type="button"
              data-testid="open-color-grading-lab-btn"
              onClick={() => openEffectPreview('color_adjust:manual_grade')}
              className="flex w-full items-center justify-center gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/20"
            >
              <Palette className="h-3.5 w-3.5" />
              <span>Open Colour Grading Lab Preview</span>
            </button>
            <div className="space-y-2">
              {COLOR_PRESETS.map((preset) => (
                <div
                  key={preset.id}
                  className="flex w-full items-center justify-between gap-2 rounded border border-[#222834] bg-[#141821] p-2.5 transition-colors hover:border-amber-500/60"
                >
                  <button
                    type="button"
                    data-testid={`preview-filter-${preset.id}`}
                    onClick={() => openEffectPreview(`filter:${preset.id}`)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="text-xs font-medium text-white">{preset.name}</div>
                    <div className="text-[10px] text-[#7C8798]">{preset.category}</div>
                  </button>
                  <div className="flex items-center gap-1">
                    {preset.swatch.map((hex) => (
                      <span
                        key={hex}
                        className="h-4 w-4 rounded-sm border border-black/40"
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (!selectedClip) {
                        showToast('info', 'Select a video or image clip on the timeline first.');
                        return;
                      }
                      applyColorPresetToClip(selectedClip.id, preset.id);
                      showToast('success', `Applied "${preset.name}" colour grade`);
                    }}
                    title={`Quick apply ${preset.name}`}
                    aria-label={`Apply ${preset.name}`}
                    className="rounded p-1 text-amber-400 hover:bg-amber-500 hover:text-[#0B0D10]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'templates' && (
          <div className="flex h-full flex-col overflow-y-auto p-3 space-y-2.5">
            <div>
              <h2 className="text-xs font-semibold text-white">Project Templates</h2>
              <p className="mt-1 text-[11px] text-[#94A3B8]">
                Apply complete aspect ratio, frame rate, grade, transitions, and animated titles.
              </p>
            </div>
            <div className="space-y-2">
              {PROJECT_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => applyProjectTemplate(tpl.id)}
                  className="flex w-full flex-col gap-1 rounded border border-[#222834] bg-[#141821] p-3 text-left transition-colors hover:border-amber-500/60"
                >
                  <div className="flex w-full items-center justify-between">
                    <span className="text-xs font-semibold text-white">{tpl.name}</span>
                    <span className="font-mono text-[10px] text-amber-400 tabular-nums">
                      {tpl.aspectRatio} · {tpl.fps}fps
                    </span>
                  </div>
                  <p className="text-[11px] leading-relaxed text-[#94A3B8]">{tpl.description}</p>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
});
LeftSidebar.displayName = 'LeftSidebar';
