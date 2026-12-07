/**
 * FrameForge CloudBoost — Dedicated Zustand Store
 *
 * Strictly separates secret-free CloudBoost preferences (persisted in IndexedDB)
 * from credentials (held strictly in volatile JS memory via cloudBoostCredentialManager).
 * Never writes provider credentials to Firestore, localStorage, or project backups.
 */

import { create } from 'zustand';
import { loadLocalSetting, saveLocalSetting } from '../storage/localDb';
import { cloudBoostCredentialManager } from '../cloudboost/credentialManager';
import { assessDeviceForCloudBoost, shouldTriggerLowPerformanceWarning } from '../cloudboost/deviceAssessor';
import { validateCloudBoostEndpointUrl } from '../cloudboost/endpointSecurity';
import { getProviderCatalogEntry } from '../cloudboost/providerCatalog';
import { cloudBoostProviderManager } from '../cloudboost/providerManager';
import type {
  CloudBoostProcessingMode,
  CloudBoostProviderId,
  CloudBoostWizardDraft,
  ConnectedProviderConfig,
  DeviceAssessmentSummary,
  LowPerformancePromptState,
  MediaUploadConsentState,
  ProviderHealthReport,
  ProviderLiveAvailabilitySnapshot,
  ProviderVerificationResult,
  UploadedMediaAuditEntry,
} from '../cloudboost/types';
import type { DeviceCapabilitiesReport, ProjectWorkloadProfile } from '../types/hybrid';
import type { ProjectData } from '../types/project';

const KEY_MODE = 'cloudboost_mode_v1';
const KEY_PROVIDER = 'cloudboost_provider_v1';
const KEY_LOW_PERF_DISMISSED = 'cloudboost_low_perf_dismissed_v1';
const KEY_WIZARD_DRAFT = 'cloudboost_wizard_draft_v1';
const KEY_UPLOAD_AUDIT = 'cloudboost_upload_audit_v1';

const DEFAULT_WIZARD_DRAFT: CloudBoostWizardDraft = {
  step: 1,
  setupMethod: 'automatic_guided',
  selectedProviderId: 'self_hosted_frameforge',
  endpointUrl: '',
  authMode: 'session',
  pausedAt: null,
};

const DEFAULT_UPLOAD_CONSENT: MediaUploadConsentState = {
  approvedForSession: false,
  approvedProviderId: null,
  approvedAt: null,
  askBeforeEveryUpload: true,
};

interface CloudBoostStoreState {
  hydrated: boolean;
  mode: CloudBoostProcessingMode;
  connectedProvider: ConnectedProviderConfig | null;
  providerHealth: ProviderHealthReport | null;
  liveAvailabilityByProvider: Record<CloudBoostProviderId, ProviderLiveAvailabilitySnapshot>;
  lastVerification: ProviderVerificationResult | null;
  isVerifying: boolean;
  deviceAssessment: DeviceAssessmentSummary | null;
  uploadConsent: MediaUploadConsentState;
  uploadedMediaAudit: UploadedMediaAuditEntry[];
  lowPerfPrompt: LowPerformancePromptState;
  wizardOpen: boolean;
  wizardDraft: CloudBoostWizardDraft;

  hydrateCloudBoost: () => Promise<void>;
  setMode: (mode: CloudBoostProcessingMode) => Promise<void>;
  refreshDeviceAssessment: (input: {
    capabilities: DeviceCapabilitiesReport | null;
    workload: ProjectWorkloadProfile;
    project: ProjectData;
    sustainedPlaybackDrops?: boolean;
    timelineResponsivenessMs?: number | null;
  }) => DeviceAssessmentSummary;
  triggerLowPerformancePromptForTest: (reason?: string) => void;
  snoozeLowPerfPrompt: () => void;
  dismissLowPerfPromptForever: () => Promise<void>;
  openWizard: (stepOverride?: number) => void;
  closeWizard: (savePauseState?: boolean) => void;
  updateWizardDraft: (patch: Partial<CloudBoostWizardDraft>) => void;
  resetWizardDraft: () => void;
  verifyAndConnectProvider: (input: {
    providerId: CloudBoostProviderId;
    endpointUrl: string;
    rawToken?: string;
    authMode: ConnectedProviderConfig['authMode'];
    explicitPaidApproval?: boolean;
  }) => Promise<ProviderVerificationResult>;
  refreshProviderHealth: () => Promise<void>;
  disconnectProvider: () => Promise<void>;
  revokeAllCredentials: () => void;
  grantUploadConsent: (providerId: CloudBoostProviderId, rememberForSession: boolean) => void;
  revokeUploadConsent: () => void;
  setAskBeforeEveryUpload: (ask: boolean) => void;
  recordUploadedAsset: (entry: Omit<UploadedMediaAuditEntry, 'id' | 'uploadedAt'>) => void;
  clearUploadAuditList: () => Promise<void>;
  cleanupConnectedProviderTempFiles: () => Promise<{ ok: boolean; removedItems: number; detail: string }>;
}

export const useCloudBoostStore = create<CloudBoostStoreState>((set, get) => ({
  hydrated: false,
  mode: 'automatic',
  connectedProvider: null,
  providerHealth: null,
  liveAvailabilityByProvider: cloudBoostProviderManager.getAllLiveAvailability(),
  lastVerification: null,
  isVerifying: false,
  deviceAssessment: null,
  uploadConsent: DEFAULT_UPLOAD_CONSENT,
  uploadedMediaAudit: [],
  lowPerfPrompt: {
    visible: false,
    dismissedForever: false,
    snoozedUntil: 0,
    reason: '',
    triggerCount: 0,
  },
  wizardOpen: false,
  wizardDraft: DEFAULT_WIZARD_DRAFT,

  hydrateCloudBoost: async () => {
    try {
      const [rawMode, rawProvider, rawDismissed, rawDraft, rawAudit] = await Promise.all([
        loadLocalSetting(KEY_MODE),
        loadLocalSetting(KEY_PROVIDER),
        loadLocalSetting(KEY_LOW_PERF_DISMISSED),
        loadLocalSetting(KEY_WIZARD_DRAFT),
        loadLocalSetting(KEY_UPLOAD_AUDIT),
      ]);

      const validModes: CloudBoostProcessingMode[] = [
        'automatic',
        'local',
        'user_owned_cloud',
        'self_hosted',
        'cached_proxy',
      ];
      const mode: CloudBoostProcessingMode =
        rawMode && validModes.includes(rawMode as CloudBoostProcessingMode)
          ? (rawMode as CloudBoostProcessingMode)
          : 'automatic';

      let connectedProvider: ConnectedProviderConfig | null = null;
      if (rawProvider) {
        try {
          const parsed = JSON.parse(rawProvider) as ConnectedProviderConfig;
          if (parsed?.providerId && parsed?.endpointUrl) {
            connectedProvider = parsed;
          }
        } catch {
          connectedProvider = null;
        }
      }

      let wizardDraft: CloudBoostWizardDraft = DEFAULT_WIZARD_DRAFT;
      if (rawDraft) {
        try {
          const parsed = JSON.parse(rawDraft) as Partial<CloudBoostWizardDraft>;
          wizardDraft = {
            ...DEFAULT_WIZARD_DRAFT,
            ...parsed,
            step: Math.max(1, Math.min(8, Number(parsed.step) || 1)),
          };
        } catch {
          wizardDraft = DEFAULT_WIZARD_DRAFT;
        }
      }

      let uploadedMediaAudit: UploadedMediaAuditEntry[] = [];
      if (rawAudit) {
        try {
          const parsed = JSON.parse(rawAudit) as UploadedMediaAuditEntry[];
          if (Array.isArray(parsed)) uploadedMediaAudit = parsed.slice(0, 30);
        } catch {
          uploadedMediaAudit = [];
        }
      }

      set({
        hydrated: true,
        mode,
        connectedProvider,
        wizardDraft,
        uploadedMediaAudit,
        lowPerfPrompt: {
          ...get().lowPerfPrompt,
          dismissedForever: rawDismissed === 'true',
        },
      });

      if (connectedProvider) {
        void get().refreshProviderHealth();
      }
    } catch {
      set({ hydrated: true });
    }
  },

  setMode: async (mode) => {
    set({ mode });
    await saveLocalSetting(KEY_MODE, mode).catch(() => {});
  },

  refreshDeviceAssessment: ({
    capabilities,
    workload,
    project,
    sustainedPlaybackDrops = false,
    timelineResponsivenessMs = null,
  }) => {
    const assessment = assessDeviceForCloudBoost({
      capabilities,
      workload,
      project,
      timelineResponsivenessMs,
    });

    const state = get();
    const warning = shouldTriggerLowPerformanceWarning({
      assessment,
      hasConnectedCloudBoost: Boolean(
        state.connectedProvider && state.connectedProvider.providerId !== 'local_device'
      ),
      dismissedForever: state.lowPerfPrompt.dismissedForever,
      snoozedUntil: state.lowPerfPrompt.snoozedUntil,
      sustainedPlaybackDrops,
    });

    set((prev) => ({
      deviceAssessment: assessment,
      lowPerfPrompt:
        warning.trigger && !prev.lowPerfPrompt.visible
          ? {
              ...prev.lowPerfPrompt,
              visible: true,
              reason: warning.reason,
              triggerCount: prev.lowPerfPrompt.triggerCount + 1,
            }
          : prev.lowPerfPrompt,
    }));

    return assessment;
  },

  triggerLowPerformancePromptForTest: (reason) => {
    set((prev) => {
      if (prev.lowPerfPrompt.dismissedForever) return prev;
      return {
        lowPerfPrompt: {
          ...prev.lowPerfPrompt,
          visible: true,
          reason: reason || 'Sustained frame drops detected on this project.',
          triggerCount: prev.lowPerfPrompt.triggerCount + 1,
        },
      };
    });
  },

  snoozeLowPerfPrompt: () => {
    set((prev) => ({
      lowPerfPrompt: {
        ...prev.lowPerfPrompt,
        visible: false,
        snoozedUntil: Date.now() + 24 * 60 * 60 * 1000, // 24h non-intrusive cooldown
      },
    }));
  },

  dismissLowPerfPromptForever: async () => {
    set((prev) => ({
      lowPerfPrompt: {
        ...prev.lowPerfPrompt,
        visible: false,
        dismissedForever: true,
      },
    }));
    await saveLocalSetting(KEY_LOW_PERF_DISMISSED, 'true').catch(() => {});
  },

  openWizard: (stepOverride) => {
    set((prev) => ({
      wizardOpen: true,
      wizardDraft:
        typeof stepOverride === 'number'
          ? { ...prev.wizardDraft, step: Math.max(1, Math.min(8, stepOverride)) }
          : prev.wizardDraft,
    }));
  },

  closeWizard: (savePauseState = true) => {
    const currentDraft = get().wizardDraft;
    const nextDraft: CloudBoostWizardDraft = savePauseState
      ? { ...currentDraft, pausedAt: Date.now() }
      : currentDraft;
    set({ wizardOpen: false, wizardDraft: nextDraft });
    if (savePauseState) {
      // Strictly secret-free pause state (step, method, providerId, endpointUrl, authMode only)
      void saveLocalSetting(KEY_WIZARD_DRAFT, JSON.stringify(nextDraft)).catch(() => {});
    }
  },

  updateWizardDraft: (patch) => {
    const nextDraft: CloudBoostWizardDraft = {
      ...get().wizardDraft,
      ...patch,
    };
    set({ wizardDraft: nextDraft });
    void saveLocalSetting(KEY_WIZARD_DRAFT, JSON.stringify(nextDraft)).catch(() => {});
  },

  resetWizardDraft: () => {
    set({ wizardDraft: DEFAULT_WIZARD_DRAFT, lastVerification: null });
    void saveLocalSetting(KEY_WIZARD_DRAFT, JSON.stringify(DEFAULT_WIZARD_DRAFT)).catch(() => {});
  },

  verifyAndConnectProvider: async ({
    providerId,
    endpointUrl,
    rawToken,
    authMode,
    explicitPaidApproval = false,
  }) => {
    const catalog = getProviderCatalogEntry(providerId);
    if (catalog.isPaidOrOptInBilling && !explicitPaidApproval) {
      const blockedResult: ProviderVerificationResult = {
        ok: false,
        providerId,
        endpointUrl,
        latencyMs: 0,
        liveAvailability: catalog.availability,
        checks: [
          {
            id: 'authentication',
            label: 'Explicit Paid Resource Approval',
            status: 'failed',
            detail:
              'This provider requires a paid account or payment method. Confirm explicit paid-resource approval before connecting.',
          },
        ],
        capabilities: [],
        resources: {
          cpuAvailable: false,
          gpuAvailable: false,
          gpuLabel: 'Not connected',
          ffmpegAvailable: false,
          maxConcurrentJobs: 0,
          tempFileTtlHours: null,
        },
        quota: {
          verifiable: false,
          dailyJobsUsed: null,
          dailyJobsLimit: null,
          remainingJobsToday: null,
          storageUsedBytes: null,
          storageCapBytes: null,
          exhausted: false,
          summary: 'Explicit paid-provider approval required.',
        },
        errorMessage:
          'Explicit user approval is required before connecting to any paid or payment-method-required provider.',
        troubleshootingHint:
          'Review the billing disclosure and check the explicit paid-resource approval box, or switch to Local Device / Self-Hosted on your own PC.',
        verifiedAt: Date.now(),
      };
      set({ lastVerification: blockedResult });
      return blockedResult;
    }

    set({ isVerifying: true });
    try {
      const result = await cloudBoostProviderManager.verifyProviderConnection(
        providerId,
        endpointUrl,
        rawToken
      );

      if (!result.ok) {
        set({
          isVerifying: false,
          lastVerification: result,
          liveAvailabilityByProvider: cloudBoostProviderManager.getAllLiveAvailability(),
          providerHealth: {
            status: 'offline',
            latencyMs: result.latencyMs,
            lastCheckedAt: result.verifiedAt,
            message: result.errorMessage || 'Verification failed.',
            resources: result.resources,
            quota: result.quota,
          },
        });
        return result;
      }

      const currentOrigin = typeof window !== 'undefined' ? window.location.origin : undefined;
      const endpointCheck = validateCloudBoostEndpointUrl(result.endpointUrl, {
        allowSameOriginOrLoopback: true,
        currentOrigin,
      });

      const connected: ConnectedProviderConfig = {
        providerId,
        providerName: catalog.name,
        category: catalog.category,
        endpointUrl: result.endpointUrl,
        authMode,
        connectedAt: Date.now(),
        verifiedAt: result.verifiedAt,
        verifiedCapabilities: result.capabilities,
        isSameOrigin: Boolean(endpointCheck.isSameOrigin),
        isPaidOptIn: catalog.isPaidOrOptInBilling,
        explicitPaidApproval: catalog.isPaidOrOptInBilling ? Boolean(explicitPaidApproval) : false,
        billingCategory: catalog.billing.category,
        dataRetentionSummary: catalog.dataRetentionPolicy,
      };

      // Secret-free metadata only!
      await saveLocalSetting(KEY_PROVIDER, JSON.stringify(connected)).catch(() => {});

      const nextMode: CloudBoostProcessingMode =
        providerId === 'local_device'
          ? 'local'
          : catalog.category === 'self_hosted'
            ? 'self_hosted'
            : catalog.category === 'user_owned_cloud'
              ? 'user_owned_cloud'
              : 'automatic';

      await saveLocalSetting(KEY_MODE, nextMode).catch(() => {});

      set((prev) => ({
        isVerifying: false,
        connectedProvider: connected,
        mode: nextMode,
        lastVerification: result,
        liveAvailabilityByProvider: cloudBoostProviderManager.getAllLiveAvailability(),
        providerHealth: {
          status: result.quota.exhausted ? 'degraded' : 'healthy',
          latencyMs: result.latencyMs,
          lastCheckedAt: result.verifiedAt,
          message: result.quota.exhausted
            ? `Connected, but quota is currently exhausted (${result.quota.summary}).`
            : `Connected & verified (${result.latencyMs} ms).`,
          resources: result.resources,
          quota: result.quota,
        },
        // Invalidate previous upload consent whenever provider changes
        uploadConsent:
          prev.uploadConsent.approvedProviderId === providerId
            ? prev.uploadConsent
            : DEFAULT_UPLOAD_CONSENT,
        lowPerfPrompt: {
          ...prev.lowPerfPrompt,
          visible: false,
        },
      }));

      return result;
    } finally {
      set({ isVerifying: false });
    }
  },

  refreshProviderHealth: async () => {
    const provider = get().connectedProvider;
    if (!provider) {
      set({
        providerHealth: {
          status: 'unconfigured',
          latencyMs: null,
          lastCheckedAt: Date.now(),
          message: 'No external CloudBoost provider connected (Local Device active).',
        },
      });
      return;
    }
    const adapter = cloudBoostProviderManager.getAdapter(provider.providerId);
    if (!adapter) return;
    const token = cloudBoostCredentialManager.getCredential(provider.providerId);
    const start = Date.now();
    try {
      const quota = await adapter.getQuota({
        endpointUrl: provider.endpointUrl,
        bearerToken: token,
      });
      const latencyMs = Math.max(1, Date.now() - start);
      set({
        providerHealth: {
          status: quota.exhausted ? 'degraded' : 'healthy',
          latencyMs,
          lastCheckedAt: Date.now(),
          message: quota.summary,
          quota,
        },
      });
    } catch {
      set({
        providerHealth: {
          status: 'offline',
          latencyMs: null,
          lastCheckedAt: Date.now(),
          message: `Unable to reach ${provider.providerName} — continuing in Local/Proxy Mode.`,
        },
      });
    }
  },

  disconnectProvider: async () => {
    const current = get().connectedProvider;
    if (current) {
      await cloudBoostProviderManager.disconnectProvider(current.providerId);
    } else {
      cloudBoostCredentialManager.revokeAll();
    }
    await saveLocalSetting(KEY_PROVIDER, '').catch(() => {});
    await saveLocalSetting(KEY_MODE, 'local').catch(() => {});
    set({
      connectedProvider: null,
      mode: 'local',
      providerHealth: {
        status: 'unconfigured',
        latencyMs: null,
        lastCheckedAt: Date.now(),
        message: 'Disconnected. Running 100% locally on your device.',
      },
      lastVerification: null,
      uploadConsent: DEFAULT_UPLOAD_CONSENT,
    });
  },

  revokeAllCredentials: () => {
    cloudBoostCredentialManager.revokeAll();
    set({
      uploadConsent: DEFAULT_UPLOAD_CONSENT,
    });
  },

  grantUploadConsent: (providerId, rememberForSession) => {
    set({
      uploadConsent: {
        approvedForSession: rememberForSession,
        approvedProviderId: providerId,
        approvedAt: Date.now(),
        askBeforeEveryUpload: !rememberForSession,
      },
    });
  },

  revokeUploadConsent: () => {
    set({ uploadConsent: DEFAULT_UPLOAD_CONSENT });
  },

  setAskBeforeEveryUpload: (ask) => {
    set((prev) => ({
      uploadConsent: {
        ...prev.uploadConsent,
        askBeforeEveryUpload: ask,
        approvedForSession: ask ? false : prev.uploadConsent.approvedForSession,
      },
    }));
  },

  recordUploadedAsset: (entry) => {
    const nextItem: UploadedMediaAuditEntry = {
      ...entry,
      id: `up_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      uploadedAt: Date.now(),
    };
    const nextList = [nextItem, ...get().uploadedMediaAudit].slice(0, 30);
    set({ uploadedMediaAudit: nextList });
    void saveLocalSetting(KEY_UPLOAD_AUDIT, JSON.stringify(nextList)).catch(() => {});
  },

  clearUploadAuditList: async () => {
    set({ uploadedMediaAudit: [] });
    await saveLocalSetting(KEY_UPLOAD_AUDIT, '[]').catch(() => {});
  },

  cleanupConnectedProviderTempFiles: async () => {
    const provider = get().connectedProvider;
    if (!provider || provider.providerId === 'local_device') {
      return { ok: true, removedItems: 0, detail: 'No remote provider connected.' };
    }
    const res = await cloudBoostProviderManager.cleanupProviderTempFiles(provider);
    if (res.ok) {
      await get().clearUploadAuditList();
      void get().refreshProviderHealth();
    }
    return res;
  },
}));
