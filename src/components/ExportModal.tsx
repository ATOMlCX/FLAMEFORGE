import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Cpu,
  Download,
  Film,
  Gauge,
  Loader2,
  RotateCcw,
  UploadCloud,
  X,
  XCircle,
} from 'lucide-react';
import { useEditorStore } from '../store/editorStore';
import { useCloudBoostStore } from '../store/cloudBoostStore';
import { cloudBoostCredentialManager } from '../cloudboost/credentialManager';
import { canUploadToProvider } from '../cloudboost/providerManager';
import { evaluateProjectWorkload, resolveHybridProcessingMode } from '../engine/hybridDecision';
import { processingOrchestrator, type RunningJobHandle } from '../engine/processingOrchestrator';
import { runExportBenchmark, type LocalExportPipelinePreference } from '../engine/localRenderEngine';
import {
  evaluateLongExportAdvisory,
  type ExportBenchmarkComparison,
} from '../engine/webCodecsExport';
import type { AspectRatioKey, ExportSettings } from '../types/project';
import type { OrchestratedJob, ResolvedProcessingMode } from '../types/hybrid';

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({ open, onClose }) => {
  const project = useEditorStore((s) => s.project);
  const mediaAssets = useEditorStore((s) => s.mediaAssets);
  const mediaBlobs = useEditorStore((s) => s.mediaBlobs);
  const processingPreference = useEditorStore((s) => s.processingPreference);
  const deviceCapabilities = useEditorStore((s) => s.deviceCapabilities);
  const hybridResolution = useEditorStore((s) => s.hybridResolution);
  const cloudQuota = useEditorStore((s) => s.cloudQuota);
  const fetchCloudQuota = useEditorStore((s) => s.fetchCloudQuota);
  const setCloudQuota = useEditorStore((s) => s.setCloudQuota);
  const updateAssetServerSync = useEditorStore((s) => s.updateAssetServerSync);
  const showToast = useEditorStore((s) => s.showToast);

  const connectedProvider = useCloudBoostStore((s) => s.connectedProvider);
  const uploadConsent = useCloudBoostStore((s) => s.uploadConsent);
  const grantUploadConsent = useCloudBoostStore((s) => s.grantUploadConsent);
  const recordUploadedAsset = useCloudBoostStore((s) => s.recordUploadedAsset);

  const [settings, setSettings] = useState<ExportSettings>({
    resolution: '720p',
    fps: (project.fps === 24 || project.fps === 25 || project.fps === 30 || project.fps === 50 || project.fps === 60
      ? project.fps
      : 30) as ExportSettings['fps'],
    aspectRatio: project.aspectRatio,
    customWidth: project.width,
    customHeight: project.height,
    bitrateMbps: 8,
    videoCodec: 'h264',
    audioCodec: 'aac',
    audioBitrateKbps: 192,
    format: 'mp4',
    quality: 'standard',
  });

  const [exportEngineOverride, setExportEngineOverride] = useState<'auto' | ResolvedProcessingMode>('auto');
  const [localPipelineOverride, setLocalPipelineOverride] = useState<LocalExportPipelinePreference>('auto');
  const [job, setJob] = useState<OrchestratedJob | null>(null);
  const [explicitUploadApproved, setExplicitUploadApproved] = useState(false);
  const [rememberUploadForSession, setRememberUploadForSession] = useState(false);
  const [benchmarkRunning, setBenchmarkRunning] = useState(false);
  const [benchmarkStatus, setBenchmarkStatus] = useState('');
  const [benchmarkResult, setBenchmarkResult] = useState<ExportBenchmarkComparison | null>(null);
  const activeHandleRef = useRef<RunningJobHandle | null>(null);
  const benchmarkAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open) {
      setSettings((prev) => ({
        ...prev,
        aspectRatio: project.aspectRatio,
      }));
      setExportEngineOverride('auto');
      setExplicitUploadApproved(false);
      void fetchCloudQuota();
    }
  }, [open, project.aspectRatio, fetchCloudQuota]);

  const timelineDurationSec = useMemo(() => {
    let dur = 0;
    for (const c of project.clips) dur = Math.max(dur, c.startTime + c.duration);
    for (const cap of project.captions) dur = Math.max(dur, cap.endTime);
    return dur;
  }, [project.clips, project.captions]);

  // Evaluate export-specific workload, ₹0 quota limits, & routing dynamically as settings change
  const exportRoute = useMemo(() => {
    if (!deviceCapabilities || !hybridResolution) return null;
    const exportWorkload = evaluateProjectWorkload(project, settings);
    const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
    const effectiveResolution = resolveHybridProcessingMode(
      deviceCapabilities,
      exportWorkload,
      processingPreference,
      isOnline,
      cloudQuota
    );
    return processingOrchestrator.resolveExportRoute(
      effectiveResolution,
      deviceCapabilities,
      settings,
      exportEngineOverride === 'auto' ? undefined : exportEngineOverride,
      cloudQuota,
      timelineDurationSec
    );
  }, [
    deviceCapabilities,
    hybridResolution,
    project,
    settings,
    processingPreference,
    exportEngineOverride,
    cloudQuota,
    timelineDurationSec,
  ]);

  // Count local-only assets that would need upload if Cloud Export runs
  const unuploadedMediaCount = useMemo(() => {
    const needed = new Set(project.clips.map((c) => c.mediaId).filter((id): id is string => Boolean(id)));
    let count = 0;
    for (const id of needed) {
      const asset = mediaAssets.find((m) => m.id === id);
      if (asset && !asset.serverMediaId && mediaBlobs[id]) count++;
    }
    return count;
  }, [project.clips, mediaAssets, mediaBlobs]);

  const longExportAdvisory = useMemo(
    () =>
      evaluateLongExportAdvisory(
        timelineDurationSec,
        settings,
        deviceCapabilities?.deviceTier ?? 'MEDIUM'
      ),
    [timelineDurationSec, settings, deviceCapabilities?.deviceTier]
  );

  if (!open) return null;

  const isRendering = Boolean(
    job && (job.status === 'queued' || job.status === 'uploading' || job.status === 'processing' || job.status === 'verifying')
  );

  const activeTarget: ResolvedProcessingMode = exportRoute?.target ?? 'local';
  const activeRemoteProviderId =
    connectedProvider && connectedProvider.providerId !== 'local_device'
      ? connectedProvider.providerId
      : 'self_hosted_frameforge';
  const hasSessionConsent = canUploadToProvider(uploadConsent, activeRemoteProviderId);
  const needsExplicitUploadConsent =
    activeTarget === 'cloud' && unuploadedMediaCount > 0 && !hasSessionConsent && !explicitUploadApproved;

  const launchExport = (overrideTarget?: ResolvedProcessingMode, retryCount = 0) => {
    if (!deviceCapabilities || !hybridResolution) {
      showToast('error', 'Hardware capabilities are still initializing. Please try again in a moment.');
      return;
    }

    const effectiveTarget = overrideTarget ?? activeTarget;
    if (
      effectiveTarget === 'cloud' &&
      unuploadedMediaCount > 0 &&
      !hasSessionConsent &&
      !explicitUploadApproved
    ) {
      showToast('info', 'Please approve temporary media upload before starting a remote render.');
      return;
    }

    if (effectiveTarget === 'cloud' && rememberUploadForSession) {
      grantUploadConsent(activeRemoteProviderId, true);
    }

    const exportWorkload = evaluateProjectWorkload(project, settings);
    const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
    const effectiveResolution = resolveHybridProcessingMode(
      deviceCapabilities,
      exportWorkload,
      processingPreference,
      isOnline,
      cloudQuota
    );

    const targetOverride =
      overrideTarget ?? (exportEngineOverride === 'auto' ? undefined : exportEngineOverride);

    const cloudBoostTarget =
      connectedProvider &&
      connectedProvider.providerId !== 'local_device' &&
      connectedProvider.endpointUrl.startsWith('http')
        ? {
            baseUrl: connectedProvider.endpointUrl,
            bearerToken: cloudBoostCredentialManager.getCredential(connectedProvider.providerId),
          }
        : undefined;

    const handle = processingOrchestrator.startExport({
      project,
      settings,
      mediaAssets,
      mediaBlobs,
      resolution: effectiveResolution,
      capabilities: deviceCapabilities,
      quota: cloudQuota,
      explicitTargetOverride: targetOverride,
      localPipelineOverride,
      cloudBoostTarget,
      retryCount,
      onJobUpdate: (nextJob) => setJob(nextJob),
      onQuotaUpdate: (nextQuota) => setCloudQuota(nextQuota),
      onAssetServerSynced: (localId, serverMediaId, serverUrl) => {
        updateAssetServerSync(localId, serverMediaId, serverUrl);
      },
      onAssetUploadedAudit: (assetName, sizeBytes) => {
        recordUploadedAsset({
          assetName,
          sizeBytes,
          providerId: activeRemoteProviderId,
          providerName: connectedProvider?.providerName || 'FrameForge Compute Server',
          retentionPolicy: connectedProvider?.dataRetentionSummary || 'Temporary workspace TTL auto-delete',
        });
      },
    });
    activeHandleRef.current = handle;
    void handle.promise.then((finalJob) => {
      void fetchCloudQuota();
      if (finalJob.status === 'failed' && finalJob.error) {
        showToast('error', finalJob.error);
      } else if (finalJob.status === 'completed') {
        showToast(
          'success',
          finalJob.quotaFallbackTriggered
            ? 'Free cloud cap reached — completed via Local Device Fallback (₹0 cost)'
            : finalJob.target === 'local'
              ? finalJob.exportPipeline === 'webcodecs-mp4'
                ? 'WebCodecs MP4 container structure verified and ready to download'
                : 'Local export verified and ready to download'
              : 'Limited-Free-Cloud FFmpeg export verified with ffprobe'
        );
      }
    });
  };

  const handleCancelRender = async () => {
    if (activeHandleRef.current) {
      await activeHandleRef.current.cancel();
    }
  };

  const handleRunBenchmark = async () => {
    if (benchmarkRunning || isRendering) return;
    const ctrl = new AbortController();
    benchmarkAbortRef.current = ctrl;
    setBenchmarkRunning(true);
    setBenchmarkStatus('Initializing side-by-side export benchmark...');
    setBenchmarkResult(null);
    try {
      const result = await runExportBenchmark({
        project,
        settings,
        mediaAssets,
        mediaBlobs,
        deviceTier: deviceCapabilities?.deviceTier ?? 'MEDIUM',
        deviceSummary: deviceCapabilities?.userAgentSummary || navigator.userAgent,
        signal: ctrl.signal,
        onStatus: setBenchmarkStatus,
      });
      setBenchmarkResult(result);
      setBenchmarkStatus('Benchmark complete.');
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        showToast('error', err instanceof Error ? err.message : 'Export benchmark failed.');
      }
      setBenchmarkStatus('');
    } finally {
      setBenchmarkRunning(false);
      benchmarkAbortRef.current = null;
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-[#252C38] bg-[#11151D] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#222834] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Film className="h-4 w-4 text-amber-400" />
            <h2 id="export-modal-title" className="text-sm font-semibold text-white">
              Export Video — Hybrid Processing Engine
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close export modal"
            className="rounded p-1 text-[#94A3B8] hover:bg-[#1B212C] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Hybrid Processing Route Card */}
          <div className="rounded-md border border-[#252C38] bg-[#0D1016] p-3 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {activeTarget === 'cloud' ? (
                  <Cloud className="h-4 w-4 text-sky-400" />
                ) : (
                  <Cpu className="h-4 w-4 text-emerald-400" />
                )}
                <span className="font-semibold text-white">
                  {activeTarget === 'cloud'
                    ? 'Limited Free Cloud FFmpeg (₹0 Capped)'
                    : 'Local On-Device Render (₹0 Unlimited)'}
                </span>
              </div>

              <div className="flex items-center rounded border border-[#222834] bg-[#141923] p-0.5 text-[10px]">
                {(['auto', 'local', 'cloud'] as const).map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    disabled={isRendering}
                    onClick={() => setExportEngineOverride(opt)}
                    className={`rounded px-2 py-0.5 font-medium capitalize transition-colors ${
                      exportEngineOverride === opt
                        ? 'bg-amber-500 text-[#0B0D10]'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    {opt === 'auto' ? 'Auto' : opt === 'local' ? 'Local PC' : 'Free Cloud'}
                  </button>
                ))}
              </div>
            </div>

            {cloudQuota && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#1E2430] bg-[#111620] px-2.5 py-1.5 text-[10px] font-mono text-[#94A3B8]">
                <span>
                  Free Cloud Quota:{' '}
                  <strong className={cloudQuota.jobs.exhausted ? 'text-amber-300' : 'text-[#E2E8F0]'}>
                    {cloudQuota.jobs.remainingToday}/{cloudQuota.jobs.dailyLimit} jobs left today
                  </strong>
                </span>
                <span>
                  Storage:{' '}
                  <strong className={cloudQuota.storage.exhausted ? 'text-amber-300' : 'text-[#E2E8F0]'}>
                    {(cloudQuota.storage.usedBytes / (1024 * 1024)).toFixed(1)} /{' '}
                    {Math.round(cloudQuota.storage.capBytes / (1024 * 1024))} MB
                  </strong>{' '}
                  · No Paid Fallback
                </span>
              </div>
            )}

            {exportRoute && (
              <div className="space-y-1">
                <p className="text-[11px] leading-relaxed text-[#94A3B8]">{exportRoute.reason}</p>
                <p className="text-[10px] text-[#7C8798]">
                  Final export always uses original full-resolution source media (never cached editing proxies).
                </p>
              </div>
            )}

            {activeTarget === 'local' && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1E2430] pt-2 text-[11px]">
                <span className="text-[#94A3B8]">Local Encoder Pipeline</span>
                <div className="flex items-center rounded border border-[#222834] bg-[#141923] p-0.5 text-[10px]">
                  {(
                    [
                      { id: 'auto', label: 'Auto (WebCodecs MP4)' },
                      { id: 'webcodecs', label: 'WebCodecs' },
                      { id: 'mediarecorder', label: 'MediaRecorder' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={isRendering || benchmarkRunning}
                      onClick={() => setLocalPipelineOverride(opt.id)}
                      className={`rounded px-2 py-0.5 font-medium transition-colors ${
                        localPipelineOverride === opt.id
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'text-[#94A3B8] hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {activeTarget === 'local' && longExportAdvisory.shouldWarn && longExportAdvisory.message && (
              <div
                data-testid="long-export-advisory"
                className="flex items-start gap-2 rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-200"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>{longExportAdvisory.message}</span>
              </div>
            )}

            {exportRoute?.quotaFallbackTriggered && (
              <div className="flex items-start gap-2 rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-200">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>
                  Free cloud capacity is exhausted or exceeds free limits — automatically exporting locally on your device. Paid cloud services are disabled (₹0 budget).
                </span>
              </div>
            )}

            {activeTarget === 'cloud' && unuploadedMediaCount > 0 && (
              <div className="space-y-2 rounded border border-sky-500/35 bg-sky-500/10 px-3 py-2.5 text-[11px] text-sky-100">
                <div className="flex items-start gap-2">
                  <UploadCloud className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
                  <span>
                    Remote rendering via{' '}
                    <strong className="text-white">
                      {connectedProvider?.providerName || 'FrameForge Compute Server'}
                    </strong>{' '}
                    requires temporarily uploading {unuploadedMediaCount} local media file
                    {unuploadedMediaCount > 1 ? 's' : ''}. Files auto-expire and can be deleted anytime in Settings → Privacy &amp; CloudBoost.
                  </span>
                </div>

                {!hasSessionConsent && (
                  <div className="space-y-1.5 border-t border-sky-400/20 pt-2">
                    <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-white">
                      <input
                        type="checkbox"
                        checked={explicitUploadApproved}
                        onChange={(e) => setExplicitUploadApproved(e.target.checked)}
                        className="h-4 w-4 accent-amber-500"
                      />
                      <span>I approve uploading these {unuploadedMediaCount} local asset(s) for this render</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-[11px] text-sky-200/90">
                      <input
                        type="checkbox"
                        checked={rememberUploadForSession}
                        onChange={(e) => setRememberUploadForSession(e.target.checked)}
                        className="h-3.5 w-3.5 accent-amber-500"
                      />
                      <span>Remember my upload approval for this provider during this session</span>
                    </label>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Export Format & Quality Grid */}
          <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
            <label className="space-y-1 text-[#94A3B8]">
              <span>Resolution</span>
              <select
                value={settings.resolution}
                disabled={isRendering}
                onChange={(e) => setSettings({ ...settings, resolution: e.target.value as ExportSettings['resolution'] })}
                className="w-full rounded border border-[#252C38] bg-[#161B25] px-2.5 py-1.5 text-white"
              >
                <option value="480p">480p SD</option>
                <option value="720p">720p HD</option>
                <option value="1080p">1080p Full HD</option>
                <option value="1440p">1440p QHD</option>
                <option value="4K">4K UHD (2160p)</option>
              </select>
            </label>

            <label className="space-y-1 text-[#94A3B8]">
              <span>Frame Rate</span>
              <select
                value={settings.fps}
                disabled={isRendering}
                onChange={(e) => setSettings({ ...settings, fps: Number(e.target.value) as ExportSettings['fps'] })}
                className="w-full rounded border border-[#252C38] bg-[#161B25] px-2.5 py-1.5 text-white font-mono"
              >
                <option value={24}>24 FPS</option>
                <option value={25}>25 FPS</option>
                <option value={30}>30 FPS</option>
                <option value={50}>50 FPS</option>
                <option value={60}>60 FPS</option>
              </select>
            </label>

            <label className="space-y-1 text-[#94A3B8]">
              <span>Aspect Ratio</span>
              <select
                value={settings.aspectRatio}
                disabled={isRendering}
                onChange={(e) => setSettings({ ...settings, aspectRatio: e.target.value as AspectRatioKey })}
                className="w-full rounded border border-[#252C38] bg-[#161B25] px-2.5 py-1.5 text-white"
              >
                <option value="16:9">16:9 Landscape</option>
                <option value="9:16">9:16 Reels / Shorts</option>
                <option value="1:1">1:1 Square</option>
                <option value="4:5">4:5 Portrait</option>
                <option value="custom">Custom</option>
              </select>
            </label>

            <label className="space-y-1 text-[#94A3B8]">
              <span>Output Format</span>
              <select
                value={settings.format}
                disabled={isRendering}
                onChange={(e) => setSettings({ ...settings, format: e.target.value as ExportSettings['format'] })}
                className="w-full rounded border border-[#252C38] bg-[#161B25] px-2.5 py-1.5 text-white uppercase"
              >
                <option value="mp4">MP4</option>
                <option value="mov">MOV</option>
                <option value="webm">WEBM</option>
              </select>
            </label>

            <label className="space-y-1 text-[#94A3B8]">
              <span>Video Codec</span>
              <select
                value={settings.videoCodec}
                disabled={isRendering}
                onChange={(e) => setSettings({ ...settings, videoCodec: e.target.value as ExportSettings['videoCodec'] })}
                className="w-full rounded border border-[#252C38] bg-[#161B25] px-2.5 py-1.5 text-white"
              >
                <option value="h264">H.264 (AVC)</option>
                <option value="h265">H.265 (HEVC — Cloud)</option>
                <option value="vp9">VP9</option>
              </select>
            </label>

            <label className="space-y-1 text-[#94A3B8]">
              <span>Quality</span>
              <select
                value={settings.quality}
                disabled={isRendering}
                onChange={(e) => setSettings({ ...settings, quality: e.target.value as ExportSettings['quality'] })}
                className="w-full rounded border border-[#252C38] bg-[#161B25] px-2.5 py-1.5 text-white"
              >
                <option value="draft">Draft (Fast)</option>
                <option value="standard">Standard (CRF 22)</option>
                <option value="high">High (CRF 18)</option>
                <option value="master">Master (CRF 14)</option>
              </select>
            </label>

            <label className="space-y-1 text-[#94A3B8]">
              <span>Audio Codec</span>
              <select
                value={settings.audioCodec}
                disabled={isRendering}
                onChange={(e) => setSettings({ ...settings, audioCodec: e.target.value as ExportSettings['audioCodec'] })}
                className="w-full rounded border border-[#252C38] bg-[#161B25] px-2.5 py-1.5 text-white uppercase"
              >
                <option value="aac">AAC</option>
                <option value="opus">Opus</option>
                <option value="mp3">MP3</option>
              </select>
            </label>

            <label className="space-y-1 text-[#94A3B8]">
              <span>Audio Bitrate</span>
              <select
                value={settings.audioBitrateKbps}
                disabled={isRendering}
                onChange={(e) =>
                  setSettings({ ...settings, audioBitrateKbps: Number(e.target.value) as ExportSettings['audioBitrateKbps'] })
                }
                className="w-full rounded border border-[#252C38] bg-[#161B25] px-2.5 py-1.5 text-white font-mono"
              >
                <option value={128}>128 kbps</option>
                <option value={192}>192 kbps</option>
                <option value={256}>256 kbps</option>
                <option value={320}>320 kbps</option>
              </select>
            </label>

            <label className="space-y-1 text-[#94A3B8]">
              <span>Bitrate Cap ({settings.bitrateMbps} Mbps)</span>
              <input
                type="range"
                min={2}
                max={45}
                value={settings.bitrateMbps}
                disabled={isRendering}
                onChange={(e) => setSettings({ ...settings, bitrateMbps: Number(e.target.value) })}
                className="studio-slider mt-2 w-full"
              />
            </label>
          </div>

          {settings.aspectRatio === 'custom' && (
            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="space-y-1 text-[#94A3B8]">
                <span>Custom Width (px)</span>
                <input
                  type="number"
                  min={256}
                  max={3840}
                  step={2}
                  value={settings.customWidth || 1280}
                  onChange={(e) => setSettings({ ...settings, customWidth: Number(e.target.value) })}
                  className="w-full rounded border border-[#252C38] bg-[#161B25] px-2.5 py-1.5 text-white font-mono"
                />
              </label>
              <label className="space-y-1 text-[#94A3B8]">
                <span>Custom Height (px)</span>
                <input
                  type="number"
                  min={256}
                  max={2160}
                  step={2}
                  value={settings.customHeight || 720}
                  onChange={(e) => setSettings({ ...settings, customHeight: Number(e.target.value) })}
                  className="w-full rounded border border-[#252C38] bg-[#161B25] px-2.5 py-1.5 text-white font-mono"
                />
              </label>
            </div>
          )}

          {/* Real Orchestrated Job Progress, Verification & Recovery */}
          {job && (
            <div className="rounded-md border border-[#252C38] bg-[#0B0E14] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                      job.target === 'cloud'
                        ? 'bg-sky-500/20 text-sky-300'
                        : 'bg-emerald-500/20 text-emerald-300'
                    }`}
                  >
                    {job.target}
                  </span>
                  <span className="truncate font-medium text-white">{job.stage}</span>
                </div>
                <span className="font-mono text-amber-400 tabular-nums shrink-0">{job.progress}%</span>
              </div>

              <div className="h-2 w-full overflow-hidden rounded bg-[#1E2430]">
                <div
                  className={`h-full transition-all duration-200 ${
                    job.status === 'failed'
                      ? 'bg-red-500'
                      : job.status === 'completed'
                        ? 'bg-emerald-500'
                        : job.target === 'cloud'
                          ? 'bg-sky-400'
                          : 'bg-amber-500'
                  }`}
                  style={{ width: `${job.progress}%` }}
                />
              </div>

              {job.status === 'uploading' && job.uploadBytesTotal && job.uploadBytesTotal > 0 && (
                <div className="text-[11px] font-mono text-[#94A3B8] tabular-nums">
                  Uploaded {((job.uploadBytesSent || 0) / (1024 * 1024)).toFixed(2)} MB /{' '}
                  {(job.uploadBytesTotal / (1024 * 1024)).toFixed(2)} MB (resumable)
                </div>
              )}

              {job.notice && (
                <div className="flex items-start gap-1.5 rounded border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-amber-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <span>{job.notice}</span>
                </div>
              )}

              {(job.status === 'failed' || job.status === 'cancelled') && (
                <div className="space-y-2">
                  {job.error && (
                    <div className="flex items-start gap-2 rounded border border-red-500/40 bg-red-500/10 p-2 text-xs text-red-300">
                      <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{job.error}</span>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => launchExport(job.target, job.retryCount + 1)}
                      className="flex items-center gap-1.5 rounded bg-amber-500 px-3 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-amber-400"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Retry {job.target === 'cloud' ? 'Cloud Render' : 'Local Render'}</span>
                    </button>
                    {(!cloudQuota || cloudQuota.canAcceptCloudRender || job.target === 'cloud') && (
                      <button
                        type="button"
                        onClick={() => launchExport(job.target === 'local' ? 'cloud' : 'local', 0)}
                        className="rounded border border-[#2B3342] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] hover:border-amber-500/50 hover:text-white"
                      >
                        Fallback to {job.target === 'local' ? 'Limited Free Cloud' : 'Local Device'}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {job.status === 'processing' && (job.measuredFps !== undefined || job.etaSeconds !== undefined) && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-[#94A3B8] tabular-nums">
                  <span>
                    Pipeline:{' '}
                    <strong className="text-zinc-200">
                      {job.exportPipeline === 'webcodecs-mp4'
                        ? 'WebCodecs + mp4-muxer (Offline)'
                        : job.exportPipeline === 'mediarecorder'
                          ? 'MediaRecorder (Fallback)'
                          : 'Cloud FFmpeg'}
                    </strong>
                  </span>
                  <span>
                    {job.measuredFps !== undefined ? `${job.measuredFps} fps` : ''}
                    {job.etaSeconds !== undefined ? ` · ETA ${job.etaSeconds}s` : ''}
                  </span>
                </div>
              )}

              {job.status === 'completed' && job.verifiedMeta && (
                <div className="space-y-2 rounded border border-emerald-500/30 bg-emerald-500/10 p-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                    <CheckCircle2 className="h-4 w-4" />
                    <span>
                      {job.verifiedMeta.verificationMethod === 'ffprobe'
                        ? 'Cloud Export Verified with ffprobe'
                        : job.exportPipeline === 'webcodecs-mp4'
                          ? 'Offline WebCodecs MP4 Container Structure Verified'
                          : 'Local Export Verified on Device'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[#CBD5E1] tabular-nums">
                    <span>
                      {job.verifiedMeta.width}×{job.verifiedMeta.height}
                    </span>
                    <span>·</span>
                    <span>{job.verifiedMeta.fps} fps</span>
                    <span>·</span>
                    <span>{job.verifiedMeta.duration}s</span>
                    <span>·</span>
                    <span>{job.verifiedMeta.videoCodec}</span>
                    {job.fileSizeBytes && (
                      <>
                        <span>·</span>
                        <span>{(job.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB</span>
                      </>
                    )}
                  </div>
                  {job.exportMetrics && (
                    <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] text-emerald-200/85 tabular-nums">
                      <span>Time: {(job.exportMetrics.totalTimeMs / 1000).toFixed(2)}s</span>
                      <span>Avg: {job.exportMetrics.avgRenderFps} fps</span>
                      <span>Speed: {job.exportMetrics.encodeSpeedMultiplier}× realtime</span>
                      {job.exportMetrics.peakHeapMB !== null && (
                        <span>Peak Heap: {job.exportMetrics.peakHeapMB} MB</span>
                      )}
                    </div>
                  )}
                  {job.downloadUrl && (
                    <a
                      href={job.downloadUrl}
                      download={job.fileName}
                      className="mt-2 inline-flex items-center gap-1.5 rounded bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-[#0B0D10] hover:bg-emerald-400"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Download {job.fileName}</span>
                    </a>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Genuine Side-by-Side Export Benchmark (WebCodecs Offline MP4 vs MediaRecorder) */}
          <div className="rounded-md border border-[#222834] bg-[#0D1016] p-3 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Gauge className="h-3.5 w-3.5 text-amber-400" />
                <span className="font-semibold text-white">Local Export Benchmark</span>
                <span className="text-[10px] text-[#7C8798]">(Measured on this device)</span>
              </div>
              <div className="flex items-center gap-1.5">
                {benchmarkRunning ? (
                  <button
                    type="button"
                    onClick={() => benchmarkAbortRef.current?.abort()}
                    className="rounded border border-red-500/40 bg-red-500/10 px-2.5 py-1 text-[11px] font-medium text-red-300 hover:bg-red-500/20"
                  >
                    Stop Benchmark
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="run-export-benchmark-btn"
                    disabled={isRendering}
                    onClick={() => void handleRunBenchmark()}
                    className="rounded border border-[#2B3342] bg-[#161B25] px-2.5 py-1 text-[11px] font-medium text-amber-300 hover:border-amber-500/50 hover:text-amber-200 disabled:opacity-50"
                  >
                    Compare WebCodecs vs MediaRecorder
                  </button>
                )}
              </div>
            </div>

            {benchmarkRunning && (
              <div className="flex items-center gap-2 text-[11px] text-[#94A3B8]">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400 shrink-0" />
                <span className="truncate">{benchmarkStatus}</span>
              </div>
            )}

            {benchmarkResult && (
              <div data-testid="export-benchmark-results" className="space-y-2 pt-1">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] font-mono tabular-nums">
                  {[benchmarkResult.webCodecs, benchmarkResult.mediaRecorder].map((m) => (
                    <div
                      key={m.pipeline}
                      className="rounded border border-[#1E2430] bg-[#121620] p-2.5 space-y-1"
                    >
                      <div className="font-sans text-[11px] font-semibold text-white">{m.label}</div>
                      {m.supported ? (
                        <>
                          <div className="text-emerald-300">
                            {(m.totalTimeMs / 1000).toFixed(2)}s · {m.avgRenderFps} fps ({m.encodeSpeedMultiplier}×)
                          </div>
                          <div className="text-[10px] text-[#94A3B8]">
                            {m.renderedFrames} frames · {(m.outputBytes / 1024).toFixed(0)} KB · {m.codecLabel}
                          </div>
                          {m.peakHeapMB !== null && (
                            <div className="text-[10px] text-[#7C8798]">Peak JS Heap: {m.peakHeapMB} MB</div>
                          )}
                        </>
                      ) : (
                        <div className="font-sans text-[10px] text-amber-300">{m.error || 'Not supported'}</div>
                      )}
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-[#94A3B8]">
                  <span>
                    Project: {benchmarkResult.resolution} @ {benchmarkResult.fps}fps · {benchmarkResult.durationSec}s · Tier {benchmarkResult.deviceTier}
                  </span>
                  {benchmarkResult.speedupRatio !== null && (
                    <span className="font-mono font-semibold text-emerald-300 tabular-nums">
                      WebCodecs Speedup: {benchmarkResult.speedupRatio}× vs MediaRecorder
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[#222834] px-5 py-3">
          {isRendering ? (
            <button
              type="button"
              onClick={() => void handleCancelRender()}
              className="rounded border border-red-500/50 bg-red-500/10 px-4 py-2 text-xs font-semibold text-red-300 hover:bg-red-500/20"
            >
              Cancel Render
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onClose}
                className="rounded border border-[#252C38] px-4 py-2 text-xs font-medium text-[#CBD5E1] hover:bg-[#1B212C]"
              >
                Close
              </button>
              <button
                type="button"
                disabled={isRendering || needsExplicitUploadConsent}
                onClick={() => launchExport()}
                className="flex items-center gap-1.5 rounded bg-amber-500 px-4 py-2 text-xs font-semibold text-[#0B0D10] hover:bg-amber-400 disabled:opacity-50"
              >
                {isRendering ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : activeTarget === 'cloud' ? (
                  <Cloud className="h-3.5 w-3.5" />
                ) : (
                  <Cpu className="h-3.5 w-3.5" />
                )}
                <span>
                  {activeTarget === 'cloud' ? 'Start Cloud FFmpeg Render' : 'Start Local Device Render'}
                </span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
