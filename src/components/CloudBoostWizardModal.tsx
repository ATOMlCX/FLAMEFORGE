import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  Cpu,
  ExternalLink,
  HardDrive,
  Loader2,
  Lock,
  PauseCircle,
  RefreshCw,
  RotateCcw,
  Server,
  Shield,
  Unplug,
  X,
  XCircle,
} from 'lucide-react';
import { useCloudBoostStore } from '../store/cloudBoostStore';
import { useEditorStore } from '../store/editorStore';
import {
  buildGuidedSetupSteps,
  CLOUDBOOST_PROVIDER_CATALOG,
  generateProviderConfigTemplates,
  getProviderCatalogEntry,
  TASK_CATEGORY_LABELS,
} from '../cloudboost/providerCatalog';
import { cloudBoostCredentialManager } from '../cloudboost/credentialManager';
import type {
  CloudBoostProcessingMode,
  CloudBoostProviderId,
  CloudBoostSetupMethod,
  ConnectedProviderConfig,
} from '../cloudboost/types';

const WIZARD_STEPS = [
  { num: 1, title: 'Introduction' },
  { num: 2, title: 'Device Assessment' },
  { num: 3, title: 'Provider Discovery' },
  { num: 4, title: 'Setup Method' },
  { num: 5, title: 'Guided Setup' },
  { num: 6, title: 'Configuration' },
  { num: 7, title: 'Verification' },
  { num: 8, title: 'Completion' },
] as const;

const SETUP_METHODS: Array<{
  id: CloudBoostSetupMethod;
  title: string;
  description: string;
  defaultProvider: CloudBoostProviderId;
  nextStep: number;
}> = [
  {
    id: 'automatic_guided',
    title: 'Automatic guided setup',
    description: 'Walk step-by-step through connecting a free self-hosted FrameForge compute server.',
    defaultProvider: 'self_hosted_frameforge',
    nextStep: 5,
  },
  {
    id: 'connect_existing_server',
    title: 'Connect an existing server',
    description: 'Already running a FrameForge compute server? Jump straight to entering its URL and verifying it.',
    defaultProvider: 'self_hosted_frameforge',
    nextStep: 7,
  },
  {
    id: 'configure_cloud_provider',
    title: 'Configure a paid cloud VPS (BYOC)',
    description: 'Deploy FrameForge Compute on your own rented Linux cloud VPS (Hetzner, DigitalOcean, AWS, GCP, etc.) behind HTTPS. Paid cloud account required.',
    defaultProvider: 'user_cloud_vps',
    nextStep: 5,
  },
  {
    id: 'self_hosted_setup',
    title: 'Self-hosted setup',
    description: 'Use a stronger desktop PC or home server on your own hardware at ₹0 software cost.',
    defaultProvider: 'self_hosted_frameforge',
    nextStep: 5,
  },
  {
    id: 'local_only',
    title: 'Local processing only',
    description: 'Skip cloud setup completely. Keep all editing, proxies, and exports on this device.',
    defaultProvider: 'local_device',
    nextStep: 7,
  },
];

export const CloudBoostWizardModal: React.FC = () => {
  const open = useCloudBoostStore((s) => s.wizardOpen);
  const draft = useCloudBoostStore((s) => s.wizardDraft);
  const closeWizard = useCloudBoostStore((s) => s.closeWizard);
  const updateWizardDraft = useCloudBoostStore((s) => s.updateWizardDraft);
  const resetWizardDraft = useCloudBoostStore((s) => s.resetWizardDraft);
  const deviceAssessment = useCloudBoostStore((s) => s.deviceAssessment);
  const refreshDeviceAssessment = useCloudBoostStore((s) => s.refreshDeviceAssessment);
  const connectedProvider = useCloudBoostStore((s) => s.connectedProvider);
  const providerHealth = useCloudBoostStore((s) => s.providerHealth);
  const liveAvailabilityByProvider = useCloudBoostStore((s) => s.liveAvailabilityByProvider);
  const lastVerification = useCloudBoostStore((s) => s.lastVerification);
  const isVerifying = useCloudBoostStore((s) => s.isVerifying);
  const mode = useCloudBoostStore((s) => s.mode);
  const setMode = useCloudBoostStore((s) => s.setMode);
  const verifyAndConnectProvider = useCloudBoostStore((s) => s.verifyAndConnectProvider);
  const disconnectProvider = useCloudBoostStore((s) => s.disconnectProvider);

  const project = useEditorStore((s) => s.project);
  const deviceCapabilities = useEditorStore((s) => s.deviceCapabilities);
  const workloadProfile = useEditorStore((s) => s.workloadProfile);
  const isEvaluatingHardware = useEditorStore((s) => s.isEvaluatingHardware);
  const initHybridProcessing = useEditorStore((s) => s.initHybridProcessing);
  const showToast = useEditorStore((s) => s.showToast);

  // Strictly volatile component state for optional Bearer token — NEVER persisted to draft/IndexedDB/localStorage/Firestore
  const [volatileToken, setVolatileToken] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [activeTemplateTab, setActiveTemplateTab] = useState<
    'env' | 'commands' | 'json' | 'guide'
  >('env');

  useEffect(() => {
    if (!open) return;
    refreshDeviceAssessment({
      capabilities: deviceCapabilities,
      workload: workloadProfile,
      project,
    });
  }, [open, deviceCapabilities, workloadProfile, project, refreshDeviceAssessment]);

  const selectedEntry = useMemo(
    () => getProviderCatalogEntry(draft.selectedProviderId),
    [draft.selectedProviderId]
  );

  const guidedSteps = useMemo(
    () =>
      buildGuidedSetupSteps(
        draft.selectedProviderId,
        draft.endpointUrl || 'https://compute.yourdomain.com'
      ),
    [draft.selectedProviderId, draft.endpointUrl]
  );

  const templates = useMemo(
    () => generateProviderConfigTemplates(draft.selectedProviderId, draft.endpointUrl),
    [draft.selectedProviderId, draft.endpointUrl]
  );

  if (!open) return null;

  const step = draft.step;

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      showToast('error', 'Clipboard access was blocked by the browser. Select and copy manually.');
    }
  };

  const handleUseCurrentServer = () => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
    updateWizardDraft({
      selectedProviderId: 'self_hosted_frameforge',
      endpointUrl: origin,
      authMode: 'session',
    });
  };

  const handleRunVerification = async () => {
    const endpointToTest =
      draft.selectedProviderId === 'local_device'
        ? 'local://device'
        : draft.endpointUrl.trim();

    const result = await verifyAndConnectProvider({
      providerId: draft.selectedProviderId,
      endpointUrl: endpointToTest,
      rawToken: draft.authMode === 'bearer_token' ? volatileToken : undefined,
      authMode: draft.selectedProviderId === 'local_device' ? 'none' : draft.authMode,
      explicitPaidApproval: selectedEntry.isPaidOrOptInBilling
        ? Boolean(draft.explicitPaidApproval)
        : false,
    });

    if (result.ok) {
      // Clear local input field once safely stored in volatile credential manager
      setVolatileToken('');
      showToast('success', `CloudBoost verified: ${selectedEntry.name}`);
      updateWizardDraft({ step: 8, pausedAt: null });
    } else {
      showToast('error', result.errorMessage || 'Connection verification failed. Check troubleshooting details.');
    }
  };

  const goNext = () => {
    if (step === 4) {
      const methodDef = SETUP_METHODS.find((m) => m.id === draft.setupMethod);
      if (methodDef) {
        updateWizardDraft({
          selectedProviderId: methodDef.defaultProvider,
          explicitPaidApproval: false,
          step: methodDef.nextStep,
        });
        return;
      }
    }
    if (step === 7 && (!lastVerification || !lastVerification.ok)) {
      // Do not mark Step 7 complete without actual verification!
      showToast('info', 'Run and pass Connection Verification before completing setup.');
      return;
    }
    updateWizardDraft({ step: Math.min(8, step + 1) });
  };

  const goBack = () => {
    updateWizardDraft({ step: Math.max(1, step - 1) });
  };

  const credSummary = cloudBoostCredentialManager.getStatusSummary(connectedProvider?.providerId);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cloudboost-wizard-title"
      data-testid="cloudboost-wizard-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-2 sm:p-4"
    >
      <div className="flex max-h-[94vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[#252C38] bg-[#11151D] text-[#E6E9EF] shadow-2xl">
        {/* Sticky Header */}
        <div className="flex items-center justify-between gap-2 border-b border-[#222834] px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <Cloud className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
            <div className="min-w-0">
              <h2 id="cloudboost-wizard-title" className="truncate text-sm font-semibold text-white">
                FrameForge CloudBoost Setup
              </h2>
              <p className="truncate text-[11px] text-[#8692A6]">
                Step {step} of 8 · {WIZARD_STEPS[step - 1]?.title}
                {draft.pausedAt ? ' · Resumed draft' : ''}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                closeWizard(true);
                showToast('info', `CloudBoost setup paused at Step ${step}. Resume anytime from Settings.`);
              }}
              className="inline-flex min-h-[36px] items-center gap-1 rounded border border-[#2A3242] px-2.5 py-1 text-[11px] font-medium text-[#CBD5E1] transition-colors hover:border-amber-500/50 hover:text-white whitespace-nowrap"
            >
              <PauseCircle className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Pause &amp; Resume Later</span>
              <span className="sm:hidden">Pause</span>
            </button>

            <button
              type="button"
              onClick={() => closeWizard(true)}
              aria-label="Close CloudBoost wizard"
              className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded text-[#94A3B8] hover:bg-[#1B212C] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Step Progress Strip */}
        <nav
          aria-label="CloudBoost setup steps"
          className="flex flex-nowrap items-center gap-1 overflow-x-auto border-b border-[#1D232E] bg-[#0D1016] px-4 py-2 sm:flex-wrap sm:overflow-visible sm:px-5"
        >
          {WIZARD_STEPS.map((s) => {
            const isCurrent = s.num === step;
            const isCompleted = s.num < step;
            const canJump = s.num <= step || (s.num <= 7 && step >= 4);
            return (
              <button
                key={s.num}
                type="button"
                disabled={!canJump}
                aria-current={isCurrent ? 'step' : undefined}
                onClick={() => canJump && updateWizardDraft({ step: s.num })}
                className={`flex min-h-[30px] shrink-0 items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  isCurrent
                    ? 'bg-amber-500/15 text-amber-300'
                    : isCompleted
                      ? 'text-emerald-300 hover:bg-[#171D28]'
                      : 'text-[#64748B] hover:text-[#CBD5E1] disabled:opacity-45'
                }`}
              >
                <span className="font-mono tabular-nums">{s.num}.</span>
                <span>{s.title}</span>
              </button>
            );
          })}
        </nav>

        {/* Scrollable Step Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs sm:p-6">
          {/* STEP 1: INTRODUCTION */}
          {step === 1 && (
            <div className="space-y-4">
              <div>
                <h3 className="text-base font-semibold text-white">
                  Your editor. Your compute. Your privacy.
                </h3>
                <p className="mt-1.5 leading-relaxed text-[#CBD5E1]">
                  CloudBoost lets you connect your own stronger PC, self-hosted server, or personal cloud VM to handle demanding video rendering and proxy generation — without ever depending on a single shared server or mandatory paid subscription.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-[#222834] bg-[#0D1016] p-3.5 space-y-1.5">
                  <div className="font-semibold text-white">How CloudBoost helps</div>
                  <p className="leading-relaxed text-[#94A3B8]">
                    Heavy tasks like 1080p/4K FFmpeg rendering or generating editing proxies can be offloaded to your connected server, while timeline scrubbing and quick cuts stay responsive locally.
                  </p>
                </div>

                <div className="rounded-lg border border-[#222834] bg-[#0D1016] p-3.5 space-y-1.5">
                  <div className="font-semibold text-white">What leaves your device</div>
                  <p className="leading-relaxed text-[#94A3B8]">
                    Nothing is uploaded automatically. Original media stays on your device by default and is only sent to your chosen server after you explicitly approve an upload.
                  </p>
                </div>
              </div>

              <div className="rounded-lg border border-[#222834] bg-[#0D1016] p-3.5 space-y-2">
                <div className="flex items-center gap-2 font-semibold text-white">
                  <Shield className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                  <span>100% Optional &amp; Zero-Budget Policy</span>
                </div>
                <p className="leading-relaxed text-[#94A3B8]">
                  FrameForge works completely offline and locally at ₹0 cost. You never need a cloud account or credit card to edit and export videos, and FrameForge will never activate billing or silently route jobs to paid infrastructure.
                </p>
              </div>
            </div>
          )}

          {/* STEP 2: DEVICE ASSESSMENT */}
          {step === 2 && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-semibold text-white">Smart Device Performance Assessment</h3>
                  <p className="mt-0.5 text-[#94A3B8]">
                    Evaluates hardware threads, memory, GPU, WebCodecs, live preview FPS, network conditions, and current project load.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={isEvaluatingHardware}
                  onClick={async () => {
                    await initHybridProcessing(true);
                    refreshDeviceAssessment({
                      capabilities: useEditorStore.getState().deviceCapabilities,
                      workload: useEditorStore.getState().workloadProfile,
                      project: useEditorStore.getState().project,
                    });
                  }}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded border border-[#2B3342] bg-[#161B25] px-3 py-1.5 text-xs font-medium text-[#E2E8F0] hover:border-amber-500/50 hover:text-white disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isEvaluatingHardware ? 'animate-spin' : ''}`} />
                  <span>Re-evaluate Device</span>
                </button>
              </div>

              {deviceAssessment ? (
                <>
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    <div className="rounded-lg border border-[#222834] bg-[#0D1016] p-3">
                      <div className="text-[11px] text-[#7C8798]">Device Classification</div>
                      <div className="mt-1 font-semibold text-white" data-testid="assessment-label">
                        {deviceAssessment.label}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] tabular-nums text-[#94A3B8]">
                        {deviceAssessment.suitabilityScore !== null
                          ? `Score ${deviceAssessment.suitabilityScore}/100`
                          : 'Probing'}
                      </div>
                    </div>

                    <div className="rounded-lg border border-[#222834] bg-[#0D1016] p-3">
                      <div className="text-[11px] text-[#7C8798]">Project Complexity</div>
                      <div className="mt-1 font-mono font-semibold tabular-nums text-white">
                        {deviceAssessment.projectComplexityScore}/100
                      </div>
                      <div className="mt-0.5 text-[11px] text-[#94A3B8]">
                        {deviceAssessment.simultaneousVideoTracks} video · {deviceAssessment.simultaneousAudioTracks} audio · {deviceAssessment.activeEffectsAndTransitions} fx
                      </div>
                    </div>

                    <div className="rounded-lg border border-[#222834] bg-[#0D1016] p-3">
                      <div className="text-[11px] text-[#7C8798]">Network Conditions</div>
                      <div className="mt-1 font-semibold text-white">
                        {!deviceAssessment.network.online
                          ? 'Offline'
                          : deviceAssessment.network.isSlowOrUnstable
                            ? 'Slow / Metered'
                            : 'Stable Online'}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] tabular-nums text-[#94A3B8]">
                        {deviceAssessment.network.effectiveType !== 'unknown'
                          ? `${deviceAssessment.network.effectiveType}${deviceAssessment.network.downlinkMbps !== null ? ` · ${deviceAssessment.network.downlinkMbps} Mbps` : ''}`
                          : 'Browser hides speed'}
                      </div>
                    </div>

                    <div className="rounded-lg border border-[#222834] bg-[#0D1016] p-3">
                      <div className="text-[11px] text-[#7C8798]">Memory Pressure</div>
                      <div className="mt-1 font-semibold text-white">
                        {deviceAssessment.memoryPressure.underPressure
                          ? 'High pressure'
                          : deviceAssessment.memoryPressure.usageRatio !== null
                            ? 'Nominal'
                            : 'Not reported'}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] tabular-nums text-[#94A3B8]">
                        {deviceAssessment.memoryPressure.usedHeapMB !== null &&
                        deviceAssessment.memoryPressure.heapLimitMB !== null
                          ? `${deviceAssessment.memoryPressure.usedHeapMB}/${deviceAssessment.memoryPressure.heapLimitMB} MB`
                          : deviceCapabilities?.deviceMemoryGB
                            ? `${deviceCapabilities.deviceMemoryGB} GB RAM`
                            : 'Browser private'}
                      </div>
                    </div>
                  </div>

                  {/* Explicit GPU, WebGPU, WebGL, WebCodecs & VideoDecoder Probe Breakdown */}
                  {deviceCapabilities && (
                    <div className="rounded-lg border border-[#222834] bg-[#0D1016] p-3.5 space-y-2" data-testid="hardware-probe-details">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-white">GPU &amp; Video Codec Probe</span>
                        <span className="font-mono text-[11px] text-amber-300" data-testid="gpu-acceleration-label">
                          {deviceCapabilities.gpu.accelerationLabel ||
                            (deviceCapabilities.gpu.webgpuAvailable
                              ? 'WebGPU available'
                              : deviceCapabilities.gpu.webgl2 && !deviceCapabilities.gpu.isSoftwareRenderer
                                ? 'WebGL available'
                                : deviceCapabilities.gpu.isSoftwareRenderer
                                  ? 'Hardware acceleration unavailable'
                                  : 'Hardware acceleration unknown')}
                        </span>
                      </div>
                      <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 text-[11px] sm:grid-cols-2">
                        <div>
                          <dt className="text-[#7C8798]">WebGPU Adapter</dt>
                          <dd className="text-[#E2E8F0]">
                            {deviceCapabilities.gpu.webgpuAvailable
                              ? `Available (${deviceCapabilities.gpu.webgpuAdapterDescription || 'verified adapter'})`
                              : 'Not detected (requires navigator.gpu + usable adapter)'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[#7C8798]">WebGL Context</dt>
                          <dd className="text-[#E2E8F0]">
                            {deviceCapabilities.gpu.webgl2
                              ? `WebGL2 (${deviceCapabilities.gpu.isRendererMasked ? 'renderer masked — hardware unverified' : deviceCapabilities.gpu.renderer || 'context created'})`
                              : deviceCapabilities.gpu.webglAvailable
                                ? `WebGL1 (${deviceCapabilities.gpu.renderer || 'context created'})`
                                : 'Unavailable'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[#7C8798]">WebCodecs API</dt>
                          <dd className="text-[#E2E8F0]">
                            {deviceCapabilities.webCodecs.supported
                              ? `Available (H.264 enc: ${deviceCapabilities.webCodecs.h264Encode ? 'Yes' : 'No'}, HW enc: ${deviceCapabilities.webCodecs.h264HardwareEncode ? 'Yes' : 'No'})`
                              : 'Unavailable on this browser'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[#7C8798]">VideoDecoder Support</dt>
                          <dd className="text-[#E2E8F0]">
                            {deviceCapabilities.webCodecs.h264Decode || deviceCapabilities.webCodecs.vp9Decode
                              ? `Supported (H.264: ${deviceCapabilities.webCodecs.h264Decode ? 'Yes' : 'No'}, VP9: ${deviceCapabilities.webCodecs.vp9Decode ? 'Yes' : 'No'}, HW decode: ${deviceCapabilities.webCodecs.hardwareDecode ? 'Yes' : 'Unknown/No'})`
                              : 'Not exposed (falls back to HTML5 video decoder)'}
                          </dd>
                        </div>
                      </dl>
                      {deviceCapabilities.gpu.caveatNote && (
                        <p className="border-t border-[#1D232E] pt-1.5 text-[11px] text-[#94A3B8]">
                          {deviceCapabilities.gpu.caveatNote}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="rounded-lg border border-[#222834] bg-[#0D1016] p-3.5 space-y-2">
                    <div className="font-semibold text-white">
                      Recommendation:{' '}
                      <span className={deviceAssessment.shouldRecommendCloudBoost ? 'text-amber-300' : 'text-emerald-300'}>
                        {deviceAssessment.shouldRecommendCloudBoost
                          ? 'CloudBoost or Cached Proxies recommended for heavy renders'
                          : 'Your device handles local editing well — CloudBoost is optional'}
                      </span>
                    </div>
                    <ul className="space-y-1 text-[11px] text-[#94A3B8]">
                      {deviceAssessment.reasons.map((r, i) => (
                        <li key={i}>• {r}</li>
                      ))}
                    </ul>
                  </div>
                </>
              ) : (
                <div className="flex items-center gap-2 rounded-lg border border-[#222834] bg-[#0D1016] p-4 text-[#94A3B8]">
                  <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
                  <span>Evaluating device capabilities...</span>
                </div>
              )}
            </div>
          )}

          {/* STEP 3: PROVIDER DISCOVERY */}
          {step === 3 && (
            <div className="space-y-3">
              <div>
                <h3 className="text-base font-semibold text-white">Provider Discovery &amp; Billing Transparency</h3>
                <p className="mt-0.5 text-[#94A3B8]">
                  Static documentation is separated from live verification. Every provider discloses free-tier limits, GPU availability, payment-method requirements, billing risk, and last verification date.
                </p>
              </div>

              <div className="space-y-3">
                {CLOUDBOOST_PROVIDER_CATALOG.map((provider) => {
                  const isSelected = draft.selectedProviderId === provider.id;
                  const liveSnap = liveAvailabilityByProvider[provider.id];
                  const liveStatus = liveSnap?.status || provider.availability;
                  const availabilityColor =
                    liveStatus === 'Available and verified'
                      ? 'text-emerald-300'
                      : liveStatus === 'Requires manual configuration' ||
                          liveStatus === 'Documentation verified, availability unknown'
                        ? 'text-amber-300'
                        : liveStatus === 'Paid' || liveStatus === 'Requires payment method'
                          ? 'text-orange-300'
                          : 'text-[#94A3B8]';
                  const b = provider.billing;
                  return (
                    <div
                      key={provider.id}
                      data-testid={`provider-card-${provider.id}`}
                      className={`rounded-lg border p-3.5 transition-colors ${
                        isSelected
                          ? 'border-amber-500/70 bg-[#151A24]'
                          : 'border-[#222834] bg-[#0D1016]'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-white">{provider.name}</span>
                            <span className="rounded border border-[#2B3342] bg-[#161B25] px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                              Cat {b.category} · {b.categoryLabel}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#94A3B8]">
                            <span>
                              <strong className="text-[#CBD5E1]">Live:</strong>{' '}
                              <span className={`font-medium ${availabilityColor}`}>{liveStatus}</span>
                              {liveSnap?.verifiedAt
                                ? ` (checked ${new Date(liveSnap.verifiedAt).toLocaleTimeString()})`
                                : ''}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              <strong className="text-[#CBD5E1]">Docs:</strong> {provider.availability} (verified {provider.lastVerifiedDate})
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{provider.supportsVideoRendering ? 'Video rendering supported' : 'Not a video renderer'}</span>
                            <span aria-hidden="true">·</span>
                            <a
                              href={b.officialDocsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-sky-300 hover:underline"
                            >
                              <span>Official docs</span>
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </a>
                          </div>
                        </div>

                        {provider.isConnectableCompute && (
                          <button
                            type="button"
                            onClick={() =>
                              updateWizardDraft({
                                selectedProviderId: provider.id,
                                explicitPaidApproval: false,
                              })
                            }
                            className={`min-h-[36px] rounded px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                              isSelected
                                ? 'bg-amber-500 text-[#0B0D10]'
                                : 'border border-[#2C3545] bg-[#161B25] text-[#E2E8F0] hover:border-amber-500/50'
                            }`}
                          >
                            {isSelected ? 'Selected' : 'Select Provider'}
                          </button>
                        )}
                      </div>

                      <p className="mt-2 leading-relaxed text-[#CBD5E1]">{provider.summary}</p>

                      {provider.requiresOfficialDashboardCheck && (
                        <div className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-100">
                          <strong>Check official dashboard:</strong> {provider.dashboardCheckNotice}
                        </div>
                      )}

                      <dl className="mt-2.5 grid grid-cols-1 gap-x-4 gap-y-1.5 border-t border-[#1D232E] pt-2.5 text-[11px] sm:grid-cols-2 lg:grid-cols-3">
                        <div>
                          <dt className="text-[#7C8798]">Free Processing / CPU / GPU</dt>
                          <dd className="text-[#E2E8F0]">
                            Processing: <strong>{b.freeProcessingAvailable}</strong> · CPU: <strong>{b.freeCpuAvailable}</strong> · GPU: <strong>{b.freeGpuAvailable}</strong>
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[#7C8798]">Payment Method &amp; Billing Account</dt>
                          <dd className="text-[#E2E8F0]">
                            Payment method: <strong>{b.paymentMethodRequired}</strong> · Billing acct: <strong>{b.billingAccountRequired}</strong> · Trial/credits: <strong>{b.trialOrPromoCredits}</strong>
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[#7C8798]">Automatic Billing Risk</dt>
                          <dd className="text-[#E2E8F0]">{b.automaticBillingRisk}</dd>
                        </div>
                        <div>
                          <dt className="text-[#7C8798]">Usage Quotas</dt>
                          <dd className="text-[#E2E8F0]">{b.usageQuotas}</dd>
                        </div>
                        <div>
                          <dt className="text-[#7C8798]">Storage &amp; Bandwidth Limits</dt>
                          <dd className="text-[#E2E8F0]">
                            {b.storageLimitations} · {b.bandwidthLimitations}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[#7C8798]">Availability &amp; Retention</dt>
                          <dd className="text-[#E2E8F0]">
                            {b.suspensionAndAvailabilityConditions} · {provider.dataRetentionPolicy}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* STEP 4: CHOOSE SETUP METHOD */}
          {step === 4 && (
            <div className="space-y-3">
              <div>
                <h3 className="text-base font-semibold text-white">Choose Your Setup Method</h3>
                <p className="mt-0.5 text-[#94A3B8]">
                  Pick the approach that fits your hardware and comfort level. You can switch or disconnect anytime.
                </p>
              </div>

              <div className="space-y-2" role="radiogroup" aria-label="CloudBoost setup method">
                {SETUP_METHODS.map((m) => {
                  const active = draft.setupMethod === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() =>
                        updateWizardDraft({
                          setupMethod: m.id,
                          selectedProviderId: m.defaultProvider,
                        })
                      }
                      className={`flex min-h-[56px] w-full items-start justify-between gap-3 rounded-lg border p-3.5 text-left transition-colors ${
                        active
                          ? 'border-amber-500 bg-amber-500/10 text-white'
                          : 'border-[#222834] bg-[#0D1016] text-[#CBD5E1] hover:border-[#343F52]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-white">{m.title}</div>
                        <div className="mt-0.5 text-[11px] text-[#94A3B8]">{m.description}</div>
                      </div>
                      <span
                        className={`mt-0.5 h-4 w-4 shrink-0 rounded-full border ${
                          active ? 'border-amber-400 bg-amber-400' : 'border-[#475569]'
                        }`}
                        aria-hidden="true"
                      />
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* STEP 5: GUIDED PROVIDER SETUP (WHAT / WHERE / WHY / COPY / PASTE / VERIFY) */}
          {step === 5 && (
            <div className="space-y-3.5">
              <div>
                <h3 className="text-base font-semibold text-white">
                  Guided Setup: {selectedEntry.name}
                </h3>
                <p className="mt-0.5 text-[#94A3B8]">
                  FrameForge cannot create accounts or deploy servers for you automatically. Follow each clear step below — every command has a 1-click Copy button.
                </p>
              </div>

              {guidedSteps.map((gs) => (
                <div
                  key={gs.id}
                  className="space-y-2.5 rounded-lg border border-[#222834] bg-[#0D1016] p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-sm font-semibold text-white">{gs.title}</h4>
                    {gs.officialUrl && (
                      <a
                        href={gs.officialUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-300 hover:underline"
                      >
                        <span>{gs.officialUrlLabel || 'Official Docs'}</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>

                  <dl className="grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-3">
                    <div>
                      <dt className="font-semibold text-amber-300">What to do</dt>
                      <dd className="mt-0.5 text-[#CBD5E1]">{gs.what}</dd>
                    </div>
                    <div>
                      <dt className="font-semibold text-amber-300">Where to do it</dt>
                      <dd className="mt-0.5 text-[#CBD5E1]">{gs.where}</dd>
                    </div>
                    <div>
                      <dt className="font-semibold text-amber-300">Why it is needed</dt>
                      <dd className="mt-0.5 text-[#CBD5E1]">{gs.why}</dd>
                    </div>
                  </dl>

                  {gs.copyContent && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-[#94A3B8]">
                          {gs.copyLabel || 'Command / Template'}
                        </span>
                        <button
                          type="button"
                          onClick={() => void copyText(gs.id, gs.copyContent!)}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded border border-[#2B3342] bg-[#161B25] px-2.5 py-1 text-[11px] font-medium text-[#E2E8F0] hover:border-amber-500/50 hover:text-white"
                        >
                          {copiedId === gs.id ? (
                            <>
                              <Check className="h-3.5 w-3.5 text-emerald-400" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                      <pre className="overflow-x-auto rounded border border-[#1E2430] bg-[#080A0E] p-2.5 font-mono text-[11px] leading-relaxed text-[#E2E8F0]">
                        {gs.copyContent}
                      </pre>
                      {gs.pasteTarget && (
                        <p className="text-[11px] text-[#94A3B8]">
                          <strong className="text-[#E2E8F0]">Where to paste:</strong> {gs.pasteTarget}
                        </p>
                      )}
                    </div>
                  )}

                  <p className="border-t border-[#1D232E] pt-2 text-[11px] text-[#94A3B8]">
                    <strong className="text-emerald-300">How to check it worked:</strong> {gs.howToVerify}
                  </p>
                </div>
              ))}
            </div>
          )}

          {/* STEP 6: CONFIGURATION GENERATOR */}
          {step === 6 && (
            <div className="space-y-3.5">
              <div>
                <h3 className="text-base font-semibold text-white">Generated Configuration Templates</h3>
                <p className="mt-0.5 text-[#94A3B8]">
                  Copy these templates to configure your server. All secrets use safe placeholders — never paste private tokens into public chats or Git commits.
                </p>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-[#CBD5E1]">
                  Target Server URL (used to populate templates)
                </span>
                <input
                  type="url"
                  value={draft.endpointUrl}
                  onChange={(e) => updateWizardDraft({ endpointUrl: e.target.value })}
                  placeholder="https://compute.yourdomain.com"
                  className="min-h-[42px] w-full rounded border border-[#2B3342] bg-[#0D1016] px-3 py-2 font-mono text-xs text-white outline-none focus:border-amber-500"
                />
              </label>

              <div className="flex flex-wrap items-center gap-1 rounded-lg border border-[#222834] bg-[#0D1016] p-1">
                {(
                  [
                    { id: 'env', label: '.env Template' },
                    { id: 'commands', label: 'Deploy Commands' },
                    { id: 'json', label: 'Connection Config' },
                    { id: 'guide', label: 'Self-Hosted Reference' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTemplateTab(tab.id)}
                    className={`min-h-[36px] flex-1 rounded px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                      activeTemplateTab === tab.id
                        ? 'bg-[#1D2432] text-white'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {(() => {
                const content =
                  activeTemplateTab === 'env'
                    ? templates.envTemplate
                    : activeTemplateTab === 'commands'
                      ? templates.deployCommands
                      : activeTemplateTab === 'json'
                        ? templates.configJson
                        : templates.selfHostedGuide;
                return (
                  <div className="space-y-2 rounded-lg border border-[#222834] bg-[#0D1016] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-[#94A3B8]">{templates.connectionSummary}</span>
                      <button
                        type="button"
                        onClick={() => void copyText(`tpl_${activeTemplateTab}`, content)}
                        className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded bg-amber-500 px-3 py-1 text-xs font-semibold text-[#0B0D10] hover:bg-amber-400"
                      >
                        {copiedId === `tpl_${activeTemplateTab}` ? (
                          <>
                            <Check className="h-3.5 w-3.5" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            <span>Copy Template</span>
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="max-h-60 overflow-auto rounded border border-[#1E2430] bg-[#080A0E] p-3 font-mono text-[11px] leading-relaxed text-[#E2E8F0]">
                      {content}
                    </pre>
                  </div>
                );
              })()}
            </div>
          )}

          {/* STEP 7: LIVE CONNECTION VERIFICATION */}
          {step === 7 && (
            <div className="space-y-4">
              <div>
                <h3 className="text-base font-semibold text-white">Verify &amp; Connect Compute Resource</h3>
                <p className="mt-0.5 text-[#94A3B8]">
                  FrameForge tests real reachability, authentication, capabilities, quota, job lifecycle, and temporary-file cleanup before marking setup complete.
                </p>
              </div>

              {draft.selectedProviderId !== 'local_device' ? (
                <div className="space-y-3 rounded-lg border border-[#222834] bg-[#0D1016] p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="cloudboost-endpoint-input" className="text-xs font-semibold text-white">
                      Compute Server Endpoint URL
                    </label>
                    <button
                      type="button"
                      onClick={handleUseCurrentServer}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded border border-[#2B3342] bg-[#161B25] px-2.5 py-1 text-[11px] font-medium text-amber-300 hover:border-amber-500/60"
                    >
                      <Server className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Use This Running Self-Hosted Server</span>
                    </button>
                  </div>

                  <input
                    id="cloudboost-endpoint-input"
                    type="url"
                    value={draft.endpointUrl}
                    onChange={(e) => updateWizardDraft({ endpointUrl: e.target.value })}
                    placeholder="https://compute.yourdomain.com"
                    className="min-h-[44px] w-full rounded border border-[#2B3342] bg-[#131822] px-3 py-2 font-mono text-xs text-white outline-none focus:border-amber-500"
                  />

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="space-y-1">
                      <span className="text-[11px] font-medium text-[#CBD5E1]">Authentication Method</span>
                      <select
                        value={draft.authMode}
                        onChange={(e) =>
                          updateWizardDraft({
                            authMode: e.target.value as ConnectedProviderConfig['authMode'],
                          })
                        }
                        className="min-h-[44px] w-full rounded border border-[#2B3342] bg-[#131822] px-3 py-2 text-xs text-white"
                      >
                        <option value="session">Isolated Session / Signed-in Firebase</option>
                        <option value="bearer_token">Server Access Bearer Token</option>
                        <option value="firebase_id_token">Firebase ID Token (Google Sign-In)</option>
                      </select>
                    </label>

                    {draft.authMode === 'bearer_token' && (
                      <label className="space-y-1">
                        <span className="flex items-center gap-1 text-[11px] font-medium text-[#CBD5E1]">
                          <Lock className="h-3 w-3 text-amber-400" aria-hidden="true" />
                          <span>Access Token (volatile memory only)</span>
                        </span>
                        <input
                          type="password"
                          autoComplete="off"
                          value={volatileToken}
                          onChange={(e) => setVolatileToken(e.target.value)}
                          placeholder="Paste your server token..."
                          className="min-h-[44px] w-full rounded border border-[#2B3342] bg-[#131822] px-3 py-2 font-mono text-xs text-white outline-none focus:border-amber-500"
                        />
                      </label>
                    )}
                  </div>

                  {selectedEntry.isPaidOrOptInBilling && (
                    <label className="flex items-start gap-2.5 rounded border border-orange-500/40 bg-orange-500/10 p-3 text-[11px] text-orange-100">
                      <input
                        type="checkbox"
                        checked={Boolean(draft.explicitPaidApproval)}
                        onChange={(e) =>
                          updateWizardDraft({ explicitPaidApproval: e.target.checked })
                        }
                        className="mt-0.5 h-4 w-4 shrink-0 accent-amber-500"
                      />
                      <span>
                        <strong className="text-white">
                          Explicit Paid Resource Approval (Category {selectedEntry.billing.category}):
                        </strong>{' '}
                        I understand that <strong>{selectedEntry.name}</strong> is a paid or payment-method-required external service billed directly by my provider ({selectedEntry.billing.automaticBillingRisk}) and I explicitly approve connecting to it.
                      </span>
                    </label>
                  )}

                  <p className="text-[11px] text-[#94A3B8]">
                    Security guarantee: Access tokens are held strictly in browser RAM for this session — never saved to Firestore, localStorage, IndexedDB, or project backups. Never paste credentials into public chats.
                  </p>
                </div>
              ) : (
                <div className="rounded-lg border border-[#222834] bg-[#0D1016] p-3.5 text-[#CBD5E1]">
                  <div className="flex items-center gap-2 font-semibold text-white">
                    <Cpu className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                    <span>Local Device Processing Only</span>
                  </div>
                  <p className="mt-1 text-[11px] text-[#94A3B8]">
                    No remote endpoint or credentials required. Run verification to probe real browser WebGPU/WebGL, WebCodecs, and MediaRecorder capabilities.
                  </p>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={
                    isVerifying ||
                    (selectedEntry.isPaidOrOptInBilling && !draft.explicitPaidApproval)
                  }
                  onClick={() => void handleRunVerification()}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded bg-amber-500 px-4 py-2 text-xs font-semibold text-[#0B0D10] hover:bg-amber-400 disabled:opacity-50"
                >
                  {isVerifying ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4" />
                  )}
                  <span>{isVerifying ? 'Verifying Connection...' : 'Run Connection Verification'}</span>
                </button>

                {lastVerification && !lastVerification.ok && (
                  <button
                    type="button"
                    disabled={isVerifying}
                    onClick={() => void handleRunVerification()}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded border border-[#2B3342] px-3.5 py-2 text-xs font-medium text-[#E2E8F0] hover:border-amber-500/50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Retry</span>
                  </button>
                )}
              </div>

              {lastVerification && (
                <div className="space-y-3 rounded-lg border border-[#222834] bg-[#0D1016] p-3.5">
                  {!lastVerification.ok && lastVerification.errorMessage && (
                    <div
                      role="alert"
                      className="space-y-1 rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200"
                    >
                      <div className="flex items-center gap-1.5 font-semibold text-red-100">
                        <XCircle className="h-4 w-4 shrink-0 text-red-400" />
                        <span>Verification failed</span>
                      </div>
                      <p>{lastVerification.errorMessage}</p>
                      {lastVerification.troubleshootingHint && (
                        <p className="text-[11px] text-red-200/85">
                          <strong>How to fix:</strong> {lastVerification.troubleshootingHint}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="space-y-1.5">
                    {lastVerification.checks.map((c) => (
                      <div
                        key={c.id}
                        className="flex items-start justify-between gap-3 border-b border-[#1A202B] py-1.5 last:border-b-0"
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          {c.status === 'passed' ? (
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                          ) : c.status === 'failed' ? (
                            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
                          ) : (
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                          )}
                          <div className="min-w-0">
                            <div className="font-medium text-white">{c.label}</div>
                            <div className="text-[11px] text-[#94A3B8]">{c.detail}</div>
                          </div>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] uppercase text-[#94A3B8]">
                          {c.status}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* STEP 8: COMPLETION */}
          {step === 8 && (
            <div className="space-y-4">
              <div className="flex items-start gap-3 rounded-lg border border-emerald-500/35 bg-emerald-500/10 p-4">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
                <div>
                  <h3 className="text-sm font-semibold text-white">
                    CloudBoost Connected &amp; Verified
                  </h3>
                  <p className="mt-0.5 text-xs text-emerald-100/90">
                    {connectedProvider
                      ? `${connectedProvider.providerName} is verified and ready. Local editing and proxy fallback remain active at all times.`
                      : 'Local Device Processing is active with zero external dependencies.'}
                  </p>
                </div>
              </div>

              {connectedProvider && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="rounded-lg border border-[#222834] bg-[#0D1016] p-3.5 space-y-1.5">
                    <div className="text-[11px] text-[#7C8798]">Connected Provider</div>
                    <div className="font-semibold text-white">{connectedProvider.providerName}</div>
                    <div className="truncate font-mono text-[11px] text-[#94A3B8]">
                      {connectedProvider.endpointUrl}
                    </div>
                    <div className="text-[11px] text-emerald-300">
                      Health: {providerHealth?.status || 'healthy'}
                      {providerHealth?.latencyMs ? ` · ${providerHealth.latencyMs} ms` : ''}
                    </div>
                  </div>

                  <div className="rounded-lg border border-[#222834] bg-[#0D1016] p-3.5 space-y-1.5">
                    <div className="text-[11px] text-[#7C8798]">Quota &amp; Credentials</div>
                    <div className="text-xs text-[#E2E8F0]">
                      {providerHealth?.quota?.summary || 'Verified operational'}
                    </div>
                    <div className="text-[11px] text-[#94A3B8]">
                      Credentials: {credSummary.hasStoredCredential ? 'Volatile memory only (never in Firestore/localStorage)' : 'Session / Firebase Auth'}
                    </div>
                  </div>
                </div>
              )}

              {connectedProvider && connectedProvider.verifiedCapabilities.length > 0 && (
                <div className="rounded-lg border border-[#222834] bg-[#0D1016] p-3.5 space-y-1.5">
                  <div className="font-semibold text-white">Verified Processing Capabilities</div>
                  <p className="text-[11px] leading-relaxed text-[#CBD5E1]">
                    {connectedProvider.verifiedCapabilities
                      .map((cap) => TASK_CATEGORY_LABELS[cap])
                      .join(' · ')}
                  </p>
                </div>
              )}

              <div className="rounded-lg border border-[#222834] bg-[#0D1016] p-3.5 space-y-2">
                <label htmlFor="wizard-mode-select" className="block font-semibold text-white">
                  Active Processing Mode
                </label>
                <select
                  id="wizard-mode-select"
                  value={mode}
                  onChange={(e) => void setMode(e.target.value as CloudBoostProcessingMode)}
                  className="min-h-[42px] w-full rounded border border-[#2B3342] bg-[#131822] px-3 py-2 text-xs text-white"
                >
                  <option value="automatic">Automatic (Smart routing with local &amp; proxy fallback)</option>
                  <option value="self_hosted">Self-Hosted Server</option>
                  <option value="user_owned_cloud">User-Owned Cloud VPS</option>
                  <option value="cached_proxy">Cached Proxy Preview First</option>
                  <option value="local">Local Device Only (₹0)</option>
                </select>
                <p className="text-[11px] text-[#94A3B8]">
                  Privacy reminder: Original media stays on your device until you explicitly approve an upload during export or proxy generation.
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                {connectedProvider && connectedProvider.providerId !== 'local_device' && (
                  <button
                    type="button"
                    onClick={async () => {
                      await disconnectProvider();
                      resetWizardDraft();
                      showToast('info', 'Disconnected CloudBoost provider and cleared in-memory credentials.');
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded border border-red-500/40 bg-red-500/10 px-3.5 py-2 text-xs font-medium text-red-200 hover:bg-red-500/20"
                  >
                    <Unplug className="h-3.5 w-3.5" />
                    <span>Disconnect Provider</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    closeWizard(false);
                  }}
                  className="ml-auto inline-flex min-h-[40px] items-center gap-1.5 rounded bg-amber-500 px-4 py-2 text-xs font-semibold text-[#0B0D10] hover:bg-amber-400"
                >
                  <HardDrive className="h-3.5 w-3.5" />
                  <span>Return to Editor</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Sticky Footer Navigation */}
        {step < 8 && (
          <div className="flex items-center justify-between gap-2 border-t border-[#222834] bg-[#0D1016] px-4 py-3 sm:px-5">
            <button
              type="button"
              disabled={step === 1}
              onClick={goBack}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded border border-[#2B3342] px-3.5 py-2 text-xs font-medium text-[#CBD5E1] transition-colors hover:bg-[#1A202C] hover:text-white disabled:opacity-40"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void setMode('local');
                  closeWizard(false);
                  showToast('info', 'Continuing in Local Device Mode (₹0, no cloud required).');
                }}
                className="min-h-[42px] rounded px-3 py-2 text-xs text-[#94A3B8] hover:text-white"
              >
                Skip (Use Local Only)
              </button>

              <button
                type="button"
                onClick={goNext}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded bg-amber-500 px-4 py-2 text-xs font-semibold text-[#0B0D10] hover:bg-amber-400"
              >
                <span>{step === 7 ? 'Finish' : 'Continue'}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
