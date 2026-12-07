import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Cloud,
  Cpu,
  Download,
  Film,
  HardDrive,
  Info,
  Monitor,
  RefreshCw,
  Settings,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useEditorStore } from '../store/editorStore';
import { usePWAInstall } from '../hooks/usePWA';
import { classifyDeviceTier } from '../engine/hybridDecision';
import {
  buildRoutingMatrix,
  enginePerformanceMonitor,
  type EngineModePreference,
  type HybridWorkloadKind,
} from '../engine/dualEngine';
import { checkProjectEffectCompatibility } from '../engine/effectRegistry';
import { normalizePreviewQuality, type AspectRatioKey } from '../types/project';
import type { AdaptivePreviewSetting, ProcessingPreference } from '../types/hybrid';
import { PrivacyCloudBoostPanel } from './PrivacyCloudBoostPanel';

const ENGINE_MODE_OPTIONS: Array<{
  id: EngineModePreference;
  label: string;
  subtitle: string;
}> = [
  {
    id: 'automatic',
    label: 'Automatic',
    subtitle: 'Default · Best verified engine per workload',
  },
  {
    id: 'pro',
    label: 'Pro (TS)',
    subtitle: 'Maximum TypeScript capabilities',
  },
  {
    id: 'lite',
    label: 'Lite (Low-Memory)',
    subtitle: 'Tighter RAM/cache caps; uses Rust bridge only if verified',
  },
];

const WORKLOAD_LABELS: Record<HybridWorkloadKind, string> = {
  ui_interaction: 'UI & Controls',
  timeline_math: 'Timeline Math',
  keyframe_eval: 'Keyframe Eval',
  preview_compositing: 'Preview Compositor',
  effect_processing: 'Effects Pipeline',
  video_scopes: 'Video Scopes',
  browser_media_api: 'Media APIs',
  audio_processing: 'Audio DSP',
  export_pipeline: 'Video Export',
};

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  initialTab?: 'processing' | 'privacy_cloudboost';
}

const PROCESSING_OPTIONS: Array<{
  id: ProcessingPreference;
  label: string;
  subtitle: string;
  icon: React.FC<{ className?: string }>;
}> = [
  {
    id: 'auto',
    label: 'AUTO',
    subtitle: 'Smart routing per device & load',
    icon: Sparkles,
  },
  {
    id: 'local',
    label: 'LOCAL',
    subtitle: 'Always prefer device hardware',
    icon: Cpu,
  },
  {
    id: 'cloud',
    label: 'CLOUD',
    subtitle: 'Free cloud when available (₹0)',
    icon: Cloud,
  },
];

const PREVIEW_QUALITY_OPTIONS: Array<{
  id: AdaptivePreviewSetting;
  label: string;
  hint: string;
}> = [
  { id: 'adaptive', label: 'ADAPTIVE', hint: 'Auto (720p target)' },
  { id: '360p', label: '360p', hint: 'Fastest' },
  { id: '480p', label: '480p', hint: 'Smooth' },
  { id: '540p', label: '540p', hint: 'Balanced' },
  { id: '720p', label: '720p', hint: 'Sharp HD' },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  onClose,
  initialTab = 'processing',
}) => {
  const project = useEditorStore((s) => s.project);
  const setProjectSettings = useEditorStore((s) => s.setProjectSettings);
  const processingPreference = useEditorStore((s) => s.processingPreference);
  const setProcessingPreference = useEditorStore((s) => s.setProcessingPreference);
  const setPreviewQualitySetting = useEditorStore((s) => s.setPreviewQualitySetting);
  const deviceCapabilities = useEditorStore((s) => s.deviceCapabilities);
  const workloadProfile = useEditorStore((s) => s.workloadProfile);
  const hybridResolution = useEditorStore((s) => s.hybridResolution);
  const isEvaluatingHardware = useEditorStore((s) => s.isEvaluatingHardware);
  const initHybridProcessing = useEditorStore((s) => s.initHybridProcessing);
  const cloudQuota = useEditorStore((s) => s.cloudQuota);
  const isRefreshingQuota = useEditorStore((s) => s.isRefreshingQuota);
  const fetchCloudQuota = useEditorStore((s) => s.fetchCloudQuota);
  const clearCloudWorkspaceStorage = useEditorStore((s) => s.clearCloudWorkspaceStorage);
  const clearCachedProxies = useEditorStore((s) => s.clearCachedProxies);
  const adaptivePreview = useEditorStore((s) => s.adaptivePreview);
  const proxyStatuses = useEditorStore((s) => s.proxyStatuses);
  const backgroundTasks = useEditorStore((s) => s.backgroundTasks);
  const engineModePreference = useEditorStore((s) => s.engineModePreference);
  const setEngineModePreference = useEditorStore((s) => s.setEngineModePreference);
  const rustBridgeStatus = useEditorStore((s) => s.rustBridgeStatus);
  const resourceSnapshot = useEditorStore((s) => s.resourceSnapshot);
  const lastEngineBenchmark = useEditorStore((s) => s.lastEngineBenchmark);
  const isRunningEngineBenchmark = useEditorStore((s) => s.isRunningEngineBenchmark);
  const runLocalEngineBenchmark = useEditorStore((s) => s.runLocalEngineBenchmark);
  const releaseUnusedCaches = useEditorStore((s) => s.releaseUnusedCaches);

  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [activeTab, setActiveTab] = useState<'processing' | 'privacy_cloudboost'>(initialTab);
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [isClearingStorage, setIsClearingStorage] = useState(false);
  const [isClearingProxies, setIsClearingProxies] = useState(false);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
      void fetchCloudQuota();
    }
  }, [open, initialTab, fetchCloudQuota]);

  if (!open) return null;

  const activeMode = hybridResolution?.activeMode ?? 'local';
  const deviceTier = deviceCapabilities
    ? deviceCapabilities.deviceTier ?? classifyDeviceTier(deviceCapabilities)
    : 'MEDIUM';
  const normalizedPreviewSetting = normalizePreviewQuality(project.previewQuality);

  const proxyList = Object.values(proxyStatuses);
  const readyProxyCount = proxyList.filter((p) => p.state === 'ready').length;
  const activeProxyJobs = proxyList.filter((p) => p.state === 'generating' || p.state === 'queued');
  const cachedProxyBytes = proxyList.reduce((acc, p) => acc + (p.state === 'ready' ? p.sizeBytes || 0 : 0), 0);
  const activeBgTasks = backgroundTasks.filter((t) => t.status === 'running');

  const tierBadgeStyle =
    deviceTier === 'HIGH'
      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
      : deviceTier === 'MEDIUM'
        ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
        : 'border-rose-500/40 bg-rose-500/15 text-rose-300';

  const routingMatrix = buildRoutingMatrix({
    preference: engineModePreference,
    rustStatus: rustBridgeStatus,
    capabilities: deviceCapabilities,
    memoryPressure: resourceSnapshot.assessment.level,
    clipCount: project.clips.length,
    measuredMetrics: enginePerformanceMonitor.getRecords(),
  });
  const effectCompatReport = checkProjectEffectCompatibility(
    project,
    rustBridgeStatus.available && rustBridgeStatus.target ? rustBridgeStatus.target : 'ts-pro'
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-2.5 sm:p-4"
    >
      <div className="flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-[#252C38] bg-[#11151D] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#222834] px-4 py-3 sm:px-5 sm:py-3.5">
          <div className="flex items-center gap-2 min-w-0">
            <Settings className="h-4 w-4 shrink-0 text-amber-400" />
            <h2 id="settings-modal-title" className="truncate text-sm font-semibold text-white">
              Processing & Project Settings
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings modal"
            className="rounded p-1.5 text-[#94A3B8] hover:bg-[#1B212C] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="border-b border-[#1E2430] bg-[#0D1016] px-4 py-2 sm:px-5">
          <div className="flex items-center gap-1 rounded-md border border-[#222834] bg-[#131822] p-1" role="tablist" aria-label="Settings sections">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'processing'}
              onClick={() => setActiveTab('processing')}
              className={`min-h-[36px] flex-1 rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                activeTab === 'processing'
                  ? 'bg-[#222938] text-white'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              Processing &amp; Project
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'privacy_cloudboost'}
              onClick={() => setActiveTab('privacy_cloudboost')}
              className={`min-h-[36px] flex-1 rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                activeTab === 'privacy_cloudboost'
                  ? 'bg-[#222938] text-white'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              Privacy &amp; CloudBoost
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-3.5 text-xs sm:p-5">
          {activeTab === 'privacy_cloudboost' ? (
            <PrivacyCloudBoostPanel onCloseSettings={onClose} />
          ) : (
            <>
          {/* Live Status Summary Grid */}
          <section
            aria-label="Live hybrid processing status"
            className="grid grid-cols-2 gap-2 sm:grid-cols-4"
          >
            <div className="rounded border border-[#222834] bg-[#0D1016] p-2.5">
              <div className="text-[10px] text-[#7C8798]">Processing Location</div>
              <div className="mt-1 font-semibold text-white">
                {activeMode === 'cloud' ? 'Free Cloud' : 'Local Device'}
              </div>
              <div className="text-[10px] text-[#64748B]">₹0 Budget</div>
            </div>

            <div className="rounded border border-[#222834] bg-[#0D1016] p-2.5">
              <div className="text-[10px] text-[#7C8798]">Preview Resolution</div>
              <div className="mt-1 font-mono font-semibold text-amber-300">
                {adaptivePreview.isAdaptive
                  ? `Auto · ${adaptivePreview.activeResolution}`
                  : adaptivePreview.activeResolution}
              </div>
              <div className="text-[10px] text-[#64748B]">
                {adaptivePreview.lastSample
                  ? `${adaptivePreview.lastSample.actualFps.toFixed(0)} fps · ${adaptivePreview.lastSample.frameLatencyMs.toFixed(0)}ms`
                  : 'Originals intact'}
              </div>
            </div>

            <div className="rounded border border-[#222834] bg-[#0D1016] p-2.5">
              <div className="text-[10px] text-[#7C8798]">Device Tier</div>
              <div className="mt-1 flex items-center gap-1.5">
                <span
                  data-testid="device-tier-badge"
                  className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${tierBadgeStyle}`}
                >
                  {deviceTier}
                </span>
                <span className="font-mono text-[10px] text-[#94A3B8]">
                  {deviceCapabilities ? `${deviceCapabilities.suitabilityScore}/100` : '...'}
                </span>
              </div>
              <div className="mt-0.5 text-[10px] capitalize text-[#64748B]">
                {deviceCapabilities?.deviceClass ?? 'Probing...'}
              </div>
            </div>

            <div className="rounded border border-[#222834] bg-[#0D1016] p-2.5">
              <div className="text-[10px] text-[#7C8798]">Proxy Cache</div>
              <div className="mt-1 font-semibold text-[#E2E8F0]">
                {activeProxyJobs.length > 0
                  ? `Encoding (${activeProxyJobs[0].progress}%)`
                  : `${readyProxyCount} Ready`}
              </div>
              <div className="text-[10px] text-[#64748B]">
                {cachedProxyBytes > 0
                  ? `${(cachedProxyBytes / (1024 * 1024)).toFixed(1)} MB IndexedDB`
                  : 'Auto when needed'}
              </div>
            </div>
          </section>

          {/* Dual-Engine Architecture & Shared Adaptive Resource Control */}
          <section
            data-testid="dual-engine-settings-section"
            className="space-y-3 rounded-md border border-[#252C38] bg-[#0D1016] p-3.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-white">Dual-Engine Mode (Pro TS + Lite Rust)</h3>
                <p className="mt-0.5 text-[11px] text-[#8692A6]">
                  TypeScript Pro handles advanced capabilities. Rust Lite activates only where verified on this platform.
                </p>
              </div>
              <span
                data-testid="rust-bridge-status-badge"
                className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                  rustBridgeStatus.available && rustBridgeStatus.verifiedSelfTest
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : engineModePreference === 'lite'
                      ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                      : 'border-[#2E3748] bg-[#141A24] text-[#94A3B8]'
                }`}
              >
                {rustBridgeStatus.available && rustBridgeStatus.verifiedSelfTest
                  ? rustBridgeStatus.executedRustOps > 0
                    ? `Rust Executed (${rustBridgeStatus.target}: ${rustBridgeStatus.executedRustOps} ops)`
                    : `Bridge Verified (${rustBridgeStatus.target}) · Live: TS Pro`
                  : engineModePreference === 'lite'
                    ? 'TS Pro Fallback (Rust Unavailable)'
                    : 'TS Pro Only (Rust Unavailable)'}
              </span>
            </div>

            <div
              className="grid grid-cols-1 gap-2 sm:grid-cols-3"
              role="radiogroup"
              aria-label="Dual engine mode preference"
            >
              {ENGINE_MODE_OPTIONS.map((opt) => {
                const selected = engineModePreference === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-testid={`engine-mode-${opt.id}`}
                    onClick={() => void setEngineModePreference(opt.id)}
                    className={`flex min-h-[52px] flex-col items-start justify-center gap-0.5 rounded border px-3 py-2 text-left transition-colors ${
                      selected
                        ? 'border-amber-500 bg-amber-500/10 text-white'
                        : 'border-[#222834] bg-[#131822] text-[#94A3B8] hover:border-[#343F52] hover:text-white'
                    }`}
                  >
                    <span className="font-semibold text-xs">{opt.label}</span>
                    <span className="text-[10px] leading-snug text-[#7C8798]">{opt.subtitle}</span>
                  </button>
                );
              })}
            </div>

            <div className="rounded border border-[#1E2430] bg-[#111620] px-2.5 py-2 text-[10px] text-[#94A3B8]">
              <div className="font-medium text-[#CBD5E1]">{rustBridgeStatus.reason}</div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[#7C8798]">
                <span>Effects preserved non-destructively: {effectCompatReport.totalEffects} checked</span>
                <span>·</span>
                <span>
                  Pressure:{' '}
                  <strong className="font-mono uppercase text-[#E2E8F0]">
                    {resourceSnapshot.assessment.level}
                  </strong>
                </span>
                <span>·</span>
                <span>
                  Frame Cache Cap: <strong className="font-mono text-[#E2E8F0]">{resourceSnapshot.budget.maxFrameCacheEntries}</strong>
                </span>
                <span>·</span>
                <span>
                  Max Tasks: <strong className="font-mono text-[#E2E8F0]">{resourceSnapshot.budget.maxConcurrentTasks}</strong>
                </span>
              </div>
            </div>

            {/* Compact Workload Routing Breakdown (All 9 Workloads) */}
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3" data-testid="dual-engine-routing-grid">
              {routingMatrix.map((row) => (
                <div
                  key={row.workload}
                  className="flex items-center justify-between gap-1.5 rounded border border-[#1E2430] bg-[#0B0E14] px-2 py-1 text-[10px]"
                  title={row.reason}
                >
                  <span className="truncate text-[#94A3B8]">{WORKLOAD_LABELS[row.workload]}</span>
                  <span
                    className={`shrink-0 font-mono text-[9px] font-semibold ${
                      row.selectedEngine === 'ts-pro' ? 'text-amber-300' : 'text-emerald-300'
                    }`}
                  >
                    {row.selectedEngine === 'ts-pro'
                      ? row.usedFallbackBecauseUnavailable
                        ? 'TS Fallback'
                        : 'TS Pro'
                      : row.selectedEngine === 'rust-native'
                        ? 'Rust Bridge'
                        : 'WASM Bridge'}
                  </span>
                </div>
              ))}
            </div>

            {/* Adaptive Resource Controls & Local Engine Benchmark */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1E2430] pt-2.5">
              <div className="text-[10px] text-[#7C8798]">
                Local-only benchmark &amp; cache controls (never uploads project or media).
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="release-caches-btn"
                  onClick={() => releaseUnusedCaches()}
                  className="rounded border border-[#2B3342] px-2 py-1 text-[10px] font-medium text-[#CBD5E1] hover:border-amber-500/50 hover:text-white"
                >
                  Release Caches ({resourceSnapshot.cachedFrameEntries})
                </button>
                <button
                  type="button"
                  data-testid="run-engine-benchmark-btn"
                  disabled={isRunningEngineBenchmark}
                  onClick={() => void runLocalEngineBenchmark()}
                  className="rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[10px] font-semibold text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
                >
                  {isRunningEngineBenchmark ? 'Benchmarking...' : 'Run Engine Benchmark'}
                </button>
              </div>
            </div>

            {lastEngineBenchmark && (
              <div
                data-testid="engine-benchmark-results"
                className="space-y-1.5 rounded border border-[#222834] bg-[#0B0E14] p-2.5 font-mono text-[10px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-1 text-[#CBD5E1]">
                  <span>Measured Local Engine Benchmark</span>
                  <span className="text-[9px] text-[#7C8798]">{lastEngineBenchmark.hardwareSummary}</span>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div>
                    <div className="text-[9px] text-[#64748B]">Timeline ({lastEngineBenchmark.measurements.timelineOpsCount} ops)</div>
                    <div className="text-amber-300">TS: {lastEngineBenchmark.measurements.timelineOpsTsMs}ms</div>
                    {lastEngineBenchmark.measurements.timelineOpsRustMs !== null && (
                      <div className="text-emerald-300">Rust: {lastEngineBenchmark.measurements.timelineOpsRustMs}ms</div>
                    )}
                  </div>
                  <div>
                    <div className="text-[9px] text-[#64748B]">Keyframes ({lastEngineBenchmark.measurements.keyframeSamples})</div>
                    <div className="text-amber-300">TS: {lastEngineBenchmark.measurements.keyframeEvalTsMs}ms</div>
                    {lastEngineBenchmark.measurements.keyframeEvalRustMs !== null && (
                      <div className="text-emerald-300">Rust (40 ops): {lastEngineBenchmark.measurements.keyframeEvalRustMs}ms</div>
                    )}
                  </div>
                  <div>
                    <div className="text-[9px] text-[#64748B]">Rec.709 Scopes</div>
                    <div className="text-sky-300">{lastEngineBenchmark.measurements.scopeRec709TsMs}ms / frame</div>
                  </div>
                  <div>
                    <div className="text-[9px] text-[#64748B]">Cache Eviction</div>
                    <div className="text-emerald-300">
                      {lastEngineBenchmark.measurements.cacheEvictionMs}ms ({lastEngineBenchmark.measurements.evictedEntries} freed)
                    </div>
                  </div>
                </div>
                {lastEngineBenchmark.notes.map((note, idx) => (
                  <div key={idx} className="font-sans text-[10px] text-[#7C8798]">
                    {note}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Processing Settings Section */}
          <section className="space-y-3.5 rounded-md border border-[#252C38] bg-[#0D1016] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-white">Processing Mode</h3>
                <p className="mt-0.5 text-[11px] text-[#8692A6]">
                  LIGHT edits always run locally. HEAVY tasks route intelligently with safe local fallback.
                </p>
              </div>
              <span
                className={`rounded border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                  activeMode === 'cloud'
                    ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
                    : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                }`}
              >
                Active: {activeMode}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Processing mode preference">
              {PROCESSING_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const selected = processingPreference === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => void setProcessingPreference(opt.id)}
                    className={`flex min-h-[54px] flex-col items-start justify-center gap-0.5 rounded border px-3 py-2 text-left transition-colors ${
                      selected
                        ? 'border-amber-500 bg-amber-500/10 text-white'
                        : 'border-[#222834] bg-[#131822] text-[#94A3B8] hover:border-[#343F52] hover:text-white'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-semibold">
                      <Icon className={`h-3.5 w-3.5 ${selected ? 'text-amber-400' : 'text-[#8692A6]'}`} />
                      <span>{opt.label}</span>
                    </div>
                    <span className="text-[10px] leading-snug text-[#7C8798]">{opt.subtitle}</span>
                  </button>
                );
              })}
            </div>

            {/* Adaptive Preview Quality Selector */}
            <div className="space-y-2 border-t border-[#1E2430] pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Monitor className="h-3.5 w-3.5 text-amber-400" />
                  <h3 className="text-xs font-semibold text-white">Adaptive Preview Quality</h3>
                </div>
                <span className="font-mono text-[10px] text-amber-300">
                  Live: {adaptivePreview.activeResolution}
                </span>
              </div>

              <div
                className="grid grid-cols-3 gap-1.5 sm:grid-cols-5"
                role="radiogroup"
                aria-label="Adaptive preview quality"
              >
                {PREVIEW_QUALITY_OPTIONS.map((opt) => {
                  const selected = normalizedPreviewSetting === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setPreviewQualitySetting(opt.id)}
                      className={`flex min-h-[46px] flex-col items-center justify-center rounded border px-2 py-1.5 text-center transition-colors ${
                        selected
                          ? 'border-amber-500 bg-amber-500/15 text-white'
                          : 'border-[#222834] bg-[#131822] text-[#94A3B8] hover:border-[#343F52] hover:text-white'
                      }`}
                    >
                      <span className="font-mono text-[11px] font-semibold">{opt.label}</span>
                      <span className="text-[9px] text-[#7C8798]">{opt.hint}</span>
                    </button>
                  );
                })}
              </div>

              <p className="text-[10px] leading-relaxed text-[#8692A6]">
                {adaptivePreview.lastReason} Preview quality never alters original media or final export resolution.
              </p>
            </div>

            {/* Active Background Processing & Proxy Progress */}
            {(activeBgTasks.length > 0 || proxyList.length > 0) && (
              <div className="space-y-2 border-t border-[#1E2430] pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Film className="h-3.5 w-3.5 text-sky-400" />
                    <span className="text-[11px] font-semibold text-[#E2E8F0]">
                      Proxy Media & Background Tasks
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={isClearingProxies || (readyProxyCount === 0 && activeProxyJobs.length === 0)}
                    onClick={async () => {
                      setIsClearingProxies(true);
                      await clearCachedProxies();
                      setIsClearingProxies(false);
                    }}
                    className="flex items-center gap-1 rounded border border-[#2B3342] px-2 py-1 text-[10px] font-medium text-[#CBD5E1] hover:border-amber-500/50 hover:text-white disabled:opacity-40"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>Clear Cached Proxies</span>
                  </button>
                </div>

                {activeBgTasks.map((task) => (
                  <div key={task.id} className="space-y-1 rounded border border-[#202634] bg-[#111620] p-2">
                    <div className="flex items-center justify-between gap-2 text-[10px]">
                      <span className="truncate text-[#E2E8F0]">{task.label}</span>
                      <span className="font-mono text-amber-300 shrink-0">{task.progress}%</span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded bg-[#1E2430]">
                      <div
                        className="h-full bg-amber-400 transition-all"
                        style={{ width: `${task.progress}%` }}
                      />
                    </div>
                  </div>
                ))}

                {proxyList.length > 0 && activeBgTasks.length === 0 && (
                  <div className="rounded border border-[#1E2430] bg-[#111620] px-2.5 py-2 text-[10px] text-[#94A3B8]">
                    {readyProxyCount} cached proxy clip{readyProxyCount === 1 ? '' : 's'} ready in IndexedDB (
                    {(cachedProxyBytes / (1024 * 1024)).toFixed(2)} MB). Original full-resolution footage is preserved separately for final export.
                  </div>
                )}
              </div>
            )}

            {hybridResolution && (
              <div className="space-y-1.5 rounded border border-[#222834] bg-[#111620] p-2.5">
                <div className="font-medium text-[#E2E8F0]">{hybridResolution.summary}</div>
                <div className="flex items-start gap-1.5 text-[11px] text-[#94A3B8]">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <span>
                    {activeMode === 'cloud'
                      ? 'Limited Free Cloud uploads media via resumable upload within strict ₹0 caps. Timeline editing and playback stay local.'
                      : 'Local processing keeps original media in IndexedDB and renders exports on your device with ₹0 cloud cost.'}
                  </span>
                </div>
                {hybridResolution.isQuotaFallbackLocal && hybridResolution.quotaNotice && (
                  <div className="flex items-start gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] text-amber-200">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                    <span>{hybridResolution.quotaNotice}</span>
                  </div>
                )}
              </div>
            )}

            {/* Limited-Free-Cloud Availability & Quota Monitor (₹0 Budget) */}
            <div className="space-y-2.5 border-t border-[#1E2430] pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="text-[11px] font-semibold text-[#E2E8F0]">
                    Cloud Availability & ₹0 Quota Monitor
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={isRefreshingQuota}
                    onClick={() => void fetchCloudQuota()}
                    className="flex items-center gap-1 rounded border border-[#2B3342] px-2 py-1 text-[10px] font-medium text-[#CBD5E1] hover:border-amber-500/50 hover:text-white disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${isRefreshingQuota ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                  <button
                    type="button"
                    disabled={isClearingStorage || !cloudQuota || cloudQuota.storage.usedBytes === 0}
                    onClick={async () => {
                      setIsClearingStorage(true);
                      await clearCloudWorkspaceStorage();
                      setIsClearingStorage(false);
                    }}
                    className="flex items-center gap-1 rounded border border-[#2B3342] px-2 py-1 text-[10px] font-medium text-[#CBD5E1] hover:border-amber-500/50 hover:text-white disabled:opacity-40"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>Free Space</span>
                  </button>
                </div>
              </div>

              {cloudQuota ? (
                <div className="space-y-2.5">
                  {(cloudQuota.exhaustedReasons.length > 0 || cloudQuota.warningReasons.length > 0) && (
                    <div
                      className={`space-y-1 rounded border p-2 text-[11px] ${
                        cloudQuota.exhaustedReasons.length > 0
                          ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                          : 'border-sky-500/35 bg-sky-500/10 text-sky-200'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 font-semibold">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                        <span>
                          {cloudQuota.exhaustedReasons.length > 0
                            ? 'Free Cloud Capacity Exhausted — Automatic Local Fallback Active'
                            : 'Approaching Free-Tier Safety Limit'}
                        </span>
                      </div>
                      {(cloudQuota.exhaustedReasons.length > 0
                        ? cloudQuota.exhaustedReasons
                        : cloudQuota.warningReasons
                      ).map((msg, idx) => (
                        <p key={idx} className="leading-snug">
                          {msg}
                        </p>
                      ))}
                    </div>
                  )}

                  {/* Quota Meters */}
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <div className="space-y-1 rounded border border-[#202634] bg-[#111620] p-2">
                      <div className="flex items-center justify-between text-[10px] text-[#94A3B8]">
                        <span>Daily Cloud Jobs</span>
                        <span className="font-mono text-[#E2E8F0]">
                          {cloudQuota.jobs.dailyUsed}/{cloudQuota.jobs.dailyLimit}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded bg-[#1E2430]">
                        <div
                          className={`h-full transition-all ${
                            cloudQuota.jobs.exhausted
                              ? 'bg-red-500'
                              : cloudQuota.jobs.percentUsed >= 80
                                ? 'bg-amber-400'
                                : 'bg-emerald-500'
                          }`}
                          style={{ width: `${cloudQuota.jobs.percentUsed}%` }}
                        />
                      </div>
                      <div className="text-[10px] text-[#64748B]">
                        {cloudQuota.jobs.remainingToday} left · max {cloudQuota.jobs.maxJobDurationSec}s
                      </div>
                    </div>

                    <div className="space-y-1 rounded border border-[#202634] bg-[#111620] p-2">
                      <div className="flex items-center justify-between gap-1 text-[10px] text-[#94A3B8]">
                        <span className="flex items-center gap-1 whitespace-nowrap">
                          <HardDrive className="h-3 w-3 shrink-0" />
                          <span>Storage</span>
                        </span>
                        <span className="whitespace-nowrap font-mono text-[#E2E8F0]">
                          {(cloudQuota.storage.usedBytes / (1024 * 1024)).toFixed(1)}/{Math.round(cloudQuota.storage.capBytes / (1024 * 1024))} MB
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded bg-[#1E2430]">
                        <div
                          className={`h-full transition-all ${
                            cloudQuota.storage.exhausted
                              ? 'bg-red-500'
                              : cloudQuota.storage.percentUsed >= 80
                                ? 'bg-amber-400'
                                : 'bg-sky-400'
                          }`}
                          style={{ width: `${cloudQuota.storage.percentUsed}%` }}
                        />
                      </div>
                      <div className="text-[10px] text-[#64748B]">
                        {cloudQuota.storage.fileCount} file(s) · R2 ref 10 GB
                      </div>
                    </div>

                    <div className="space-y-1 rounded border border-[#202634] bg-[#111620] p-2">
                      <div className="flex items-center justify-between text-[10px] text-[#94A3B8]">
                        <span>Coord Requests</span>
                        <span className="font-mono text-[#E2E8F0]">
                          {cloudQuota.operations.coordRequestsToday}/{cloudQuota.operations.coordRequestsDailyCap}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded bg-[#1E2430]">
                        <div
                          className={`h-full transition-all ${
                            cloudQuota.operations.exhausted
                              ? 'bg-red-500'
                              : cloudQuota.operations.coordPercentUsed >= 80
                                ? 'bg-amber-400'
                                : 'bg-indigo-400'
                          }`}
                          style={{ width: `${cloudQuota.operations.coordPercentUsed}%` }}
                        />
                      </div>
                      <div className="text-[10px] text-[#64748B]">
                        Class A: {cloudQuota.operations.classAOpsMonth} · B: {cloudQuota.operations.classBOpsMonth}
                      </div>
                    </div>
                  </div>

                  {/* Honest Optional Infrastructure Adapters Breakdown */}
                  <div className="space-y-1.5 rounded border border-[#1E2430] bg-[#0B0E14] p-2.5 text-[10px] text-[#94A3B8]">
                    <div className="font-semibold text-[#CBD5E1]">
                      Cloud Providers Status (Zero Paid Fallback)
                    </div>
                    <div className="flex items-start justify-between gap-2">
                      <span className="shrink-0 text-[#CBD5E1]">Coordinator:</span>
                      <span className="text-right">
                        {cloudQuota.adapters.coordinator.configured
                          ? 'Cloudflare Workers Free (active — metadata/KV only, never runs FFmpeg)'
                          : 'Built-in Local Coordinator (Cloudflare Workers Free ready · metadata only)'}
                      </span>
                    </div>
                    <div className="flex items-start justify-between gap-2">
                      <span className="shrink-0 text-[#CBD5E1]">Storage:</span>
                      <span className="text-right">
                        {cloudQuota.adapters.storage.configured
                          ? 'Cloudflare R2 Free Allowance (storage only, no rendering)'
                          : 'Local Workspace Storage (₹0, no card required)'}
                      </span>
                    </div>
                    <div className="flex items-start justify-between gap-2">
                      <span className="shrink-0 text-[#CBD5E1]">Compute:</span>
                      <span className="text-right">
                        {cloudQuota.adapters.renderWorker.provider === 'external-free-adapter'
                          ? 'External Free Render Adapter (quota-capped · local fallback)'
                          : cloudQuota.adapters.renderWorker.provider === 'local-ffmpeg-capped'
                            ? 'Local Device default + Capped Workspace FFmpeg (future free-compute adapter ready)'
                            : 'Local Browser Hardware Only (no external free compute worker configured)'}
                      </span>
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-[#7C8798]">Loading ₹0 free-tier quota status...</p>
              )}
            </div>

            {/* Real Detected Device Capabilities & Playback Telemetry */}
            <div className="space-y-2 border-t border-[#1E2430] pt-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Activity className="h-3.5 w-3.5 text-amber-400" />
                  <span className="text-[11px] font-medium text-[#CBD5E1]">
                    Device Capability & Live Playback Telemetry
                  </span>
                </div>
                <button
                  type="button"
                  disabled={isEvaluatingHardware}
                  onClick={() => void initHybridProcessing(true)}
                  className="flex items-center gap-1 rounded border border-[#2B3342] px-2 py-1 text-[10px] font-medium text-[#CBD5E1] hover:border-amber-500/50 hover:text-white disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${isEvaluatingHardware ? 'animate-spin' : ''}`} />
                  <span>Re-evaluate</span>
                </button>
              </div>

              {deviceCapabilities ? (
                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px] sm:grid-cols-3">
                  <div>
                    <div className="text-[10px] text-[#64748B]">Capability Tier</div>
                    <div className="font-mono font-semibold text-[#E2E8F0]">
                      {deviceTier} ({deviceCapabilities.suitabilityScore}/100)
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#64748B]">CPU / RAM</div>
                    <div className="font-mono text-[#E2E8F0]">
                      {deviceCapabilities.hardwareConcurrency ?? '?'}c ·{' '}
                      {deviceCapabilities.deviceMemoryGB !== null ? `${deviceCapabilities.deviceMemoryGB}GB` : 'N/A'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#64748B]">Canvas / Decode</div>
                    <div className="font-mono text-[#E2E8F0]">
                      {deviceCapabilities.benchmark.canvasFrameMs}ms / {deviceCapabilities.benchmark.videoDecodeMs ?? '—'}ms
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#64748B]">Video Codecs</div>
                    <div className="font-mono text-[#E2E8F0]">
                      {deviceCapabilities.webCodecs.h264HardwareEncode
                        ? 'H.264 HW'
                        : deviceCapabilities.webCodecs.supported
                          ? 'WebCodecs'
                          : 'MediaRecorder'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#64748B]">Playback Drops</div>
                    <div className="font-mono text-[#E2E8F0]">
                      {deviceCapabilities.playbackTelemetry && deviceCapabilities.playbackTelemetry.sampleCount > 0
                        ? `${Math.round(deviceCapabilities.playbackTelemetry.droppedFrameRatio * 100)}% (${deviceCapabilities.playbackTelemetry.avgFps} fps)`
                        : 'No playback yet'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#64748B]">Timeline Load</div>
                    <div className="font-mono text-[#E2E8F0]">{workloadProfile.complexityScore}/100</div>
                  </div>
                  {deviceCapabilities.gpu.renderer && (
                    <div className="col-span-2 sm:col-span-3">
                      <div className="text-[10px] text-[#64748B]">GPU Renderer</div>
                      <div className="truncate font-mono text-[10px] text-[#CBD5E1]" title={deviceCapabilities.gpu.renderer}>
                        {deviceCapabilities.gpu.renderer}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-[11px] text-[#7C8798]">Running lightweight hardware capability probe...</p>
              )}
            </div>
          </section>

          {/* Project Timeline Settings */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-[#94A3B8]">
              <span>Timeline Frame Rate</span>
              <select
                value={project.fps}
                onChange={(e) => setProjectSettings({ fps: Number(e.target.value) })}
                className="w-full rounded border border-[#252C38] bg-[#161B25] px-2.5 py-2 font-mono text-white"
              >
                <option value={24}>24 fps (Cinema)</option>
                <option value={25}>25 fps (PAL)</option>
                <option value={30}>30 fps (Standard)</option>
                <option value={50}>50 fps</option>
                <option value={60}>60 fps (High Motion)</option>
              </select>
            </label>

            <label className="space-y-1 text-[#94A3B8]">
              <span>Canvas Aspect Ratio</span>
              <select
                value={project.aspectRatio}
                onChange={(e) => setProjectSettings({ aspectRatio: e.target.value as AspectRatioKey })}
                className="w-full rounded border border-[#252C38] bg-[#161B25] px-2.5 py-2 text-white"
              >
                <option value="16:9">16:9 (1920×1080)</option>
                <option value="9:16">9:16 (608×1080)</option>
                <option value="1:1">1:1 (1080×1080)</option>
                <option value="4:5">4:5 (864×1080)</option>
              </select>
            </label>

            <label className="space-y-1 text-[#94A3B8]">
              <span>Canvas Background</span>
              <input
                type="color"
                value={project.backgroundColor}
                onChange={(e) => setProjectSettings({ backgroundColor: e.target.value })}
                className="h-9 w-full rounded border border-[#252C38] bg-[#161B25] p-0.5"
              />
            </label>

            <div className="flex flex-col justify-end rounded border border-[#222834] bg-[#0D1016] p-2.5 text-[10px] text-[#8692A6]">
              <span className="font-semibold text-[#CBD5E1]">Cross-Device Portability</span>
              <span className="mt-0.5">
                Timeline data is stored independently from local proxy caches so projects open cleanly across desktop and mobile.
              </span>
            </div>
          </div>

          {/* Progressive Web App Installation */}
          {!isInstalled && (
            <div className="space-y-2 rounded border border-[#222834] bg-[#0D1016] p-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 font-medium text-white">
                  <Smartphone className="h-3.5 w-3.5 text-amber-400" />
                  <span>Install FrameForge Studio App</span>
                </div>
              </div>
              <p className="text-[11px] text-[#94A3B8]">
                Install as a standalone Progressive Web App for offline IndexedDB editing.
              </p>
              {isInstallable ? (
                <button
                  type="button"
                  onClick={() => void install()}
                  className="flex items-center gap-1.5 rounded bg-amber-500 px-3 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-amber-400"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Install App</span>
                </button>
              ) : isIOS ? (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowIOSGuide(!showIOSGuide)}
                    className="rounded border border-[#2B3342] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] hover:text-white"
                  >
                    Install on iOS
                  </button>
                  {showIOSGuide && (
                    <p className="mt-2 text-[11px] text-[#CBD5E1]">
                      Tap the Share icon in Safari, then choose Add to Home Screen.
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-[11px] text-[#7C8798]">
                  Use your browser address bar menu to install FrameForge Studio when supported.
                </p>
              )}
            </div>
          )}

          {/* Keyboard Shortcuts Reference */}
          <div className="rounded border border-[#222834] bg-[#0D1016] p-3">
            <div className="mb-2 font-medium text-white">Keyboard Shortcuts</div>
            <div className="grid grid-cols-2 gap-y-1 text-[11px] text-[#94A3B8]">
              <span>Play / Pause</span>
              <span className="text-right font-mono text-[#E2E8F0]">Space</span>
              <span>Split at Playhead</span>
              <span className="text-right font-mono text-[#E2E8F0]">S</span>
              <span>Step Frame</span>
              <span className="text-right font-mono text-[#E2E8F0]">← / →</span>
              <span>Undo / Redo</span>
              <span className="text-right font-mono text-[#E2E8F0]">Ctrl+Z / Ctrl+Shift+Z</span>
              <span>Copy / Paste / Dup</span>
              <span className="text-right font-mono text-[#E2E8F0]">Ctrl+C / V / D</span>
              <span>Delete Selected</span>
              <span className="text-right font-mono text-[#E2E8F0]">Delete / Backspace</span>
            </div>
          </div>
            </>
          )}
        </div>

        <div className="flex justify-end border-t border-[#222834] px-4 py-3 sm:px-5">
          <button
            type="button"
            onClick={onClose}
            className="rounded bg-amber-500 px-4 py-2 text-xs font-semibold text-[#0B0D10] hover:bg-amber-400"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
