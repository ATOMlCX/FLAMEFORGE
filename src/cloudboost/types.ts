/**
 * FrameForge CloudBoost — Core Types & Provider-Independent Contracts
 *
 * Strictly privacy-first: no credential fields are ever included in persisted
 * configuration objects, Firestore metadata, or project export payloads.
 */

import type { GpuAccelerationState } from './hardwareDetection';

export type CloudBoostDevicePerformanceLabel =
  | 'High performance'
  | 'Medium performance'
  | 'Low performance'
  | 'Unknown capability';

/**
 * Explicit 7-state availability model separating static documentation
 * from real live provider verification.
 */
export type ProviderAvailabilityLabel =
  | 'Available and verified'
  | 'Documentation verified, availability unknown'
  | 'Requires manual configuration'
  | 'Requires payment method'
  | 'Paid'
  | 'Temporarily unavailable'
  | 'Unsupported';

export type TriState = 'Yes' | 'No' | 'Unknown';

/**
 * 6-category provider billing classification (A–F).
 */
export type ProviderBillingCategory = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export const PROVIDER_BILLING_CATEGORY_LABELS: Record<ProviderBillingCategory, string> = {
  A: 'Genuinely free within documented limits',
  B: 'Free but requires a payment method',
  C: 'Promotional credits or temporary trial',
  D: 'Paid service',
  E: 'User-owned hardware with no provider compute charges',
  F: 'Unknown or unverified',
};

export interface ProviderBillingTransparency {
  category: ProviderBillingCategory;
  categoryLabel: string;
  freeProcessingAvailable: TriState;
  freeGpuAvailable: TriState;
  freeCpuAvailable: TriState;
  paymentMethodRequired: TriState;
  billingAccountRequired: TriState;
  trialOrPromoCredits: 'Yes' | 'No';
  automaticBillingRisk: string;
  usageQuotas: string;
  storageLimitations: string;
  bandwidthLimitations: string;
  suspensionAndAvailabilityConditions: string;
  officialDocsUrl: string;
  lastVerifiedDate: string; // YYYY-MM-DD
}

export interface ProviderLiveAvailabilitySnapshot {
  providerId: CloudBoostProviderId;
  status: ProviderAvailabilityLabel;
  verifiedAt: number | null;
  verifiedCapabilities: CloudBoostTaskCategory[];
  detail: string;
  requiresOfficialDashboardCheck: boolean;
}

export type ProviderConnectionCategory =
  | 'user_owned_cloud'
  | 'self_hosted'
  | 'third_party'
  | 'shared_service'
  | 'local_only';

export type CloudBoostProcessingMode =
  | 'automatic'
  | 'local'
  | 'user_owned_cloud'
  | 'self_hosted'
  | 'cached_proxy';

export type CloudBoostTaskCategory =
  | 'proxy_generation'
  | 'video_decoding'
  | 'effects_processing'
  | 'transitions'
  | 'color_grading'
  | 'motion_blur'
  | 'glow_vfx'
  | 'text_animations'
  | 'multi_layer_compositing'
  | 'audio_processing'
  | 'waveform_generation'
  | 'thumbnail_generation'
  | 'ai_assisted_editing'
  | 'final_rendering';

export const ALL_CLOUDBOOST_TASK_CATEGORIES: readonly CloudBoostTaskCategory[] = [
  'proxy_generation',
  'video_decoding',
  'effects_processing',
  'transitions',
  'color_grading',
  'motion_blur',
  'glow_vfx',
  'text_animations',
  'multi_layer_compositing',
  'audio_processing',
  'waveform_generation',
  'thumbnail_generation',
  'ai_assisted_editing',
  'final_rendering',
] as const;

export type CloudBoostProviderId =
  | 'local_device'
  | 'self_hosted_frameforge'
  | 'user_cloud_vps'
  | 'cloudflare_coordinator'
  | 'cloudflare_r2_storage'
  | 'custom_gpu_provider';

export type CloudBoostSetupMethod =
  | 'automatic_guided'
  | 'connect_existing_server'
  | 'configure_cloud_provider'
  | 'self_hosted_setup'
  | 'local_only';

export interface NetworkConditionSummary {
  online: boolean;
  effectiveType: '4g' | '3g' | '2g' | 'slow-2g' | 'unknown';
  downlinkMbps: number | null;
  rttMs: number | null;
  saveData: boolean;
  isSlowOrUnstable: boolean;
}

export interface MemoryPressureSummary {
  usedHeapMB: number | null;
  heapLimitMB: number | null;
  usageRatio: number | null; // 0..1
  underPressure: boolean;
}

export interface DeviceAssessmentSummary {
  label: CloudBoostDevicePerformanceLabel;
  suitabilityScore: number | null;
  shouldRecommendCloudBoost: boolean;
  reasons: string[];
  network: NetworkConditionSummary;
  memoryPressure: MemoryPressureSummary;
  timelineResponsivenessMs: number | null;
  projectComplexityScore: number;
  simultaneousVideoTracks: number;
  simultaneousAudioTracks: number;
  activeEffectsAndTransitions: number;
  evaluatedAt: number;
}

export interface GuidedActionStep {
  id: string;
  title: string;
  what: string;
  where: string;
  why: string;
  copyLabel?: string;
  copyContent?: string;
  pasteTarget?: string;
  howToVerify: string;
  officialUrl?: string;
  officialUrlLabel?: string;
}

export interface ProviderConfigTemplates {
  envTemplate: string;
  deployCommands: string;
  configJson: string;
  selfHostedGuide: string;
  connectionSummary: string;
}

export interface ProviderCatalogEntry {
  id: CloudBoostProviderId;
  name: string;
  category: ProviderConnectionCategory;
  /** Documented baseline availability — live verification status is tracked separately */
  availability: ProviderAvailabilityLabel;
  liveVerificationSupported: boolean;
  requiresOfficialDashboardCheck: boolean;
  dashboardCheckNotice: string;
  lastVerifiedDate: string; // YYYY-MM-DD
  officialWebsite: string;
  docsUrl: string;
  summary: string;
  supportedWorkloads: CloudBoostTaskCategory[];
  supportsVideoRendering: boolean;
  gpuAvailability: string;
  cpuAvailability: string;
  freeTierEligibility: string;
  quotasAndRestrictions: string;
  billingRequirement: string;
  isPaidOrOptInBilling: boolean;
  billing: ProviderBillingTransparency;
  authenticationRequirement: string;
  dataRetentionPolicy: string;
  supportsMobileSetup: boolean;
  isConnectableCompute: boolean;
  roleNote: string;
}

/**
 * Secret-free metadata about the currently connected CloudBoost provider.
 * Safe to display in UI and persist locally without exposing credentials.
 */
export interface ConnectedProviderConfig {
  providerId: CloudBoostProviderId;
  providerName: string;
  category: ProviderConnectionCategory;
  endpointUrl: string;
  authMode: 'none' | 'bearer_token' | 'firebase_id_token' | 'session';
  connectedAt: number;
  verifiedAt: number | null;
  verifiedCapabilities: CloudBoostTaskCategory[];
  isSameOrigin: boolean;
  isPaidOptIn: boolean;
  /** Must be explicitly approved by the user before any paid/billing-required provider is used */
  explicitPaidApproval?: boolean;
  billingCategory?: ProviderBillingCategory;
  dataRetentionSummary: string;
}

export interface ProviderResourceInfo {
  cpuAvailable: boolean;
  gpuAvailable: boolean;
  gpuAccelerationState?: GpuAccelerationState;
  gpuLabel: string;
  webCodecsAvailable?: boolean;
  videoDecoderSupported?: boolean;
  ffmpegAvailable: boolean;
  maxConcurrentJobs: number;
  tempFileTtlHours: number | null;
}

export interface ProviderQuotaInfo {
  verifiable: boolean;
  dailyJobsUsed: number | null;
  dailyJobsLimit: number | null;
  remainingJobsToday: number | null;
  storageUsedBytes: number | null;
  storageCapBytes: number | null;
  exhausted: boolean;
  summary: string;
}

export interface VerificationCheckItem {
  id:
    | 'endpoint_reachable'
    | 'authentication'
    | 'capabilities'
    | 'resources'
    | 'quota'
    | 'job_submission'
    | 'job_progress'
    | 'output_retrieval'
    | 'cleanup';
  label: string;
  status: 'pending' | 'passed' | 'failed' | 'skipped';
  detail: string;
}

export interface ProviderVerificationResult {
  ok: boolean;
  providerId: CloudBoostProviderId;
  endpointUrl: string;
  latencyMs: number;
  liveAvailability?: ProviderAvailabilityLabel;
  checks: VerificationCheckItem[];
  capabilities: CloudBoostTaskCategory[];
  resources: ProviderResourceInfo;
  quota: ProviderQuotaInfo;
  errorMessage?: string;
  troubleshootingHint?: string;
  verifiedAt: number;
}

export interface ProviderHealthReport {
  status: 'healthy' | 'degraded' | 'offline' | 'unconfigured';
  latencyMs: number | null;
  lastCheckedAt: number;
  message: string;
  resources?: ProviderResourceInfo;
  quota?: ProviderQuotaInfo;
}

export interface CloudBoostJobSubmission {
  jobId: string;
  taskCategory: CloudBoostTaskCategory;
  providerId: CloudBoostProviderId;
  payloadSummary: string;
}

export interface CloudBoostJobRecord {
  jobId: string;
  remoteJobId?: string;
  providerId: CloudBoostProviderId;
  taskCategory: CloudBoostTaskCategory;
  status: 'queued' | 'uploading' | 'processing' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  stage: string;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  outputUrl?: string;
  error?: string;
}

export interface CloudBoostAdapterAuthInput {
  endpointUrl: string;
  bearerToken?: string;
  firebaseIdToken?: string | null;
}

/**
 * Common provider-independent adapter contract.
 * Any future compute provider can implement this interface without changing the editor engine.
 */
export interface CloudBoostProviderAdapter {
  readonly id: CloudBoostProviderId;
  readonly name: string;
  readonly category: ProviderConnectionCategory;
  readonly availability: ProviderAvailabilityLabel;

  testConnection(auth: CloudBoostAdapterAuthInput): Promise<ProviderVerificationResult>;
  discoverCapabilities(auth: CloudBoostAdapterAuthInput): Promise<CloudBoostTaskCategory[]>;
  getResources(auth: CloudBoostAdapterAuthInput): Promise<ProviderResourceInfo>;
  getQuota(auth: CloudBoostAdapterAuthInput): Promise<ProviderQuotaInfo>;
  submitJob(
    auth: CloudBoostAdapterAuthInput,
    submission: CloudBoostJobSubmission
  ): Promise<{ accepted: boolean; remoteJobId?: string; error?: string }>;
  getJobStatus(
    auth: CloudBoostAdapterAuthInput,
    remoteJobId: string
  ): Promise<{ status: CloudBoostJobRecord['status']; progress: number; stage: string; outputUrl?: string; error?: string }>;
  cancelJob(auth: CloudBoostAdapterAuthInput, remoteJobId: string): Promise<boolean>;
  retrieveOutput(auth: CloudBoostAdapterAuthInput, outputUrl: string): Promise<Blob | null>;
  cleanupTempFiles(auth: CloudBoostAdapterAuthInput): Promise<{ ok: boolean; removedItems: number; detail: string }>;
  disconnect(): Promise<void>;
}

export interface MediaUploadConsentState {
  /** Whether the user has explicitly approved uploading local media for the current session */
  approvedForSession: boolean;
  /** Provider ID that consent was granted for (invalidated automatically when provider changes) */
  approvedProviderId: CloudBoostProviderId | null;
  approvedAt: number | null;
  /** If true, prompt before every upload even within the same session */
  askBeforeEveryUpload: boolean;
}

export interface UploadedMediaAuditEntry {
  id: string;
  assetName: string;
  sizeBytes: number;
  providerId: CloudBoostProviderId;
  providerName: string;
  uploadedAt: number;
  retentionPolicy: string;
}

export interface CloudBoostWizardDraft {
  step: number; // 1..8
  setupMethod: CloudBoostSetupMethod;
  selectedProviderId: CloudBoostProviderId;
  endpointUrl: string;
  authMode: ConnectedProviderConfig['authMode'];
  explicitPaidApproval?: boolean;
  pausedAt: number | null;
}

export interface LowPerformancePromptState {
  visible: boolean;
  dismissedForever: boolean;
  snoozedUntil: number;
  reason: string;
  triggerCount: number;
}

export interface CloudBoostScheduleInput {
  taskCategory: CloudBoostTaskCategory;
  mode: CloudBoostProcessingMode;
  assessment: DeviceAssessmentSummary;
  connectedProvider: ConnectedProviderConfig | null;
  providerHealth: ProviderHealthReport | null;
  providerQuota: ProviderQuotaInfo | null;
  hasUploadConsent: boolean;
  /** Explicit user approval to use a paid / billing-required resource (Categories B/C/D) */
  explicitPaidApproval?: boolean;
  hasCachedProxy: boolean;
  requiresLowLatencyInteractive: boolean;
}

export interface CloudBoostScheduleDecision {
  target: 'local' | 'cached_proxy' | 'self_hosted' | 'user_owned_cloud';
  providerId: CloudBoostProviderId;
  requiresMediaUpload: boolean;
  requiresExplicitConsent: boolean;
  fallbackUsed: boolean;
  paidFallbackBlocked: boolean;
  reason: string;
}
