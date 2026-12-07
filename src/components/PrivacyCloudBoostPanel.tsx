import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Database,
  KeyRound,
  RefreshCw,
  Server,
  Shield,
  Trash2,
  Unplug,
  UploadCloud,
} from 'lucide-react';
import { useCloudBoostStore } from '../store/cloudBoostStore';
import { useEditorStore } from '../store/editorStore';
import { cloudBoostCredentialManager } from '../cloudboost/credentialManager';
import { TASK_CATEGORY_LABELS } from '../cloudboost/providerCatalog';
import { buildApiAuthHeaders, resolveApiUrl } from '../platform/platformAdapter';
import { getFirebaseIdToken } from '../storage/firebase';
import type { CloudBoostProcessingMode } from '../cloudboost/types';

interface ServerPrivacyAudit {
  ownerScope: string;
  tempFileTtlHours: number;
  storedCredentialsOnServer: boolean;
  mediaFiles: Array<{
    id: string;
    originalName: string;
    size: number;
    createdAt: number;
    hasProxy: boolean;
  }>;
  totalMediaBytes: number;
  jobCount: number;
  activeJobCount: number;
  adapters: {
    coordinator: { provider: string; configured: boolean; storesMedia: boolean };
    storage: { provider: string; configured: boolean; supportsRendering: boolean };
  };
}

interface PrivacyCloudBoostPanelProps {
  onCloseSettings: () => void;
}

const MODE_OPTIONS: Array<{ id: CloudBoostProcessingMode; label: string; hint: string }> = [
  { id: 'automatic', label: 'Automatic', hint: 'Smart device + network routing' },
  { id: 'local', label: 'Local Only', hint: '100% on-device (₹0)' },
  { id: 'self_hosted', label: 'Self-Hosted', hint: 'Your PC / home server' },
  { id: 'user_owned_cloud', label: 'User Cloud', hint: 'Your HTTPS cloud VPS' },
  { id: 'cached_proxy', label: 'Cached Proxy', hint: 'Instant local proxies first' },
];

export const PrivacyCloudBoostPanel: React.FC<PrivacyCloudBoostPanelProps> = ({
  onCloseSettings,
}) => {
  const mode = useCloudBoostStore((s) => s.mode);
  const setMode = useCloudBoostStore((s) => s.setMode);
  const connectedProvider = useCloudBoostStore((s) => s.connectedProvider);
  const providerHealth = useCloudBoostStore((s) => s.providerHealth);
  const uploadConsent = useCloudBoostStore((s) => s.uploadConsent);
  const uploadedMediaAudit = useCloudBoostStore((s) => s.uploadedMediaAudit);
  const openWizard = useCloudBoostStore((s) => s.openWizard);
  const refreshProviderHealth = useCloudBoostStore((s) => s.refreshProviderHealth);
  const disconnectProvider = useCloudBoostStore((s) => s.disconnectProvider);
  const revokeAllCredentials = useCloudBoostStore((s) => s.revokeAllCredentials);
  const revokeUploadConsent = useCloudBoostStore((s) => s.revokeUploadConsent);
  const setAskBeforeEveryUpload = useCloudBoostStore((s) => s.setAskBeforeEveryUpload);
  const cleanupConnectedProviderTempFiles = useCloudBoostStore(
    (s) => s.cleanupConnectedProviderTempFiles
  );

  const clearCachedProxies = useEditorStore((s) => s.clearCachedProxies);
  const clearCloudWorkspaceStorage = useEditorStore((s) => s.clearCloudWorkspaceStorage);
  const showToast = useEditorStore((s) => s.showToast);

  const [serverAudit, setServerAudit] = useState<ServerPrivacyAudit | null>(null);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [cleaningServer, setCleaningServer] = useState(false);
  const [cleaningProxies, setCleaningProxies] = useState(false);

  const fetchPrivacyAudit = async () => {
    setLoadingAudit(true);
    try {
      const headers = await buildApiAuthHeaders(undefined, getFirebaseIdToken);
      const resp = await fetch(resolveApiUrl('/api/cloudboost/privacy-audit'), { headers });
      if (resp.ok) {
        const data = (await resp.json()) as ServerPrivacyAudit;
        setServerAudit(data);
      }
    } catch {
      // Offline or local-only mode — keep existing UI clean
    } finally {
      setLoadingAudit(false);
    }
  };

  useEffect(() => {
    void fetchPrivacyAudit();
  }, []);

  const credSummary = cloudBoostCredentialManager.getStatusSummary(connectedProvider?.providerId);

  return (
    <div className="space-y-4" data-testid="privacy-cloudboost-panel">
      {/* Connected CloudBoost Compute Provider */}
      <section className="space-y-3 rounded-md border border-[#252C38] bg-[#0D1016] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cloud className="h-4 w-4 text-amber-400" aria-hidden="true" />
            <h3 className="text-xs font-semibold text-white">CloudBoost Compute Provider (BYOC)</h3>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                onCloseSettings();
                openWizard();
              }}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded bg-amber-500 px-3 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-amber-400"
            >
              <Server className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{connectedProvider ? 'Configure / Change Provider' : 'Open CloudBoost Setup Wizard'}</span>
            </button>
          </div>
        </div>

        {connectedProvider ? (
          <div className="space-y-2.5 rounded border border-[#1E2430] bg-[#111620] p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-semibold text-white">{connectedProvider.providerName}</div>
                <div className="truncate font-mono text-[11px] text-[#94A3B8]">
                  {connectedProvider.endpointUrl}
                </div>
                <div className="mt-1 text-[11px] text-[#CBD5E1]">
                  Status: {providerHealth?.status || 'connected'}
                  {providerHealth?.latencyMs ? ` · ${providerHealth.latencyMs} ms` : ''}
                  {connectedProvider.billingCategory ? ` · Billing Cat ${connectedProvider.billingCategory}` : ''}
                  {connectedProvider.isPaidOptIn
                    ? connectedProvider.explicitPaidApproval
                      ? ' · Paid resource explicitly approved'
                      : ' · Paid resource blocked (approval required)'
                    : ' · User-owned / no provider compute charges'}
                  {providerHealth?.quota?.summary ? ` · ${providerHealth.quota.summary}` : ''}
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => void refreshProviderHealth()}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded border border-[#2B3342] px-2.5 py-1 text-[11px] text-[#CBD5E1] hover:border-amber-500/50 hover:text-white"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>Check</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await disconnectProvider();
                    showToast('info', 'CloudBoost provider disconnected and credentials revoked.');
                  }}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded border border-red-500/40 bg-red-500/10 px-2.5 py-1 text-[11px] font-medium text-red-200 hover:bg-red-500/20"
                >
                  <Unplug className="h-3 w-3" />
                  <span>Disconnect</span>
                </button>
              </div>
            </div>

            {connectedProvider.verifiedCapabilities.length > 0 && (
              <div className="border-t border-[#1E2430] pt-2 text-[11px] text-[#94A3B8]">
                <span className="font-medium text-[#CBD5E1]">Verified operations: </span>
                {connectedProvider.verifiedCapabilities
                  .map((c) => TASK_CATEGORY_LABELS[c])
                  .join(' · ')}
              </div>
            )}
          </div>
        ) : (
          <div className="rounded border border-[#1E2430] bg-[#111620] p-3 text-[11px] text-[#94A3B8]">
            No external compute provider connected. FrameForge is running locally on your device at ₹0 cost. Use the guided CloudBoost Setup Wizard anytime to connect your own PC, home server, or cloud VPS.
          </div>
        )}

        {/* 5-Mode CloudBoost Processing Scheduler */}
        <div className="space-y-2 border-t border-[#1E2430] pt-3">
          <div className="text-[11px] font-semibold text-[#E2E8F0]">
            CloudBoost Scheduler Mode
          </div>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5" role="radiogroup" aria-label="CloudBoost processing mode">
            {MODE_OPTIONS.map((opt) => {
              const selected = mode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => void setMode(opt.id)}
                  className={`flex min-h-[48px] flex-col items-start justify-center rounded border px-2.5 py-1.5 text-left transition-colors ${
                    selected
                      ? 'border-amber-500 bg-amber-500/10 text-white'
                      : 'border-[#222834] bg-[#131822] text-[#94A3B8] hover:border-[#343F52] hover:text-white'
                  }`}
                >
                  <span className="text-[11px] font-semibold">{opt.label}</span>
                  <span className="text-[9.5px] leading-tight text-[#7C8798]">{opt.hint}</span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Media Upload Permissions & Retention */}
      <section className="space-y-3 rounded-md border border-[#252C38] bg-[#0D1016] p-3.5">
        <div className="flex items-center gap-2">
          <UploadCloud className="h-4 w-4 text-sky-400" aria-hidden="true" />
          <h3 className="text-xs font-semibold text-white">Media Upload Permissions &amp; Retention</h3>
        </div>

        <label className="flex min-h-[40px] cursor-pointer items-center justify-between gap-3 rounded border border-[#1E2430] bg-[#111620] px-3 py-2">
          <div>
            <div className="font-medium text-[#E2E8F0]">Always ask before uploading local media</div>
            <div className="text-[11px] text-[#94A3B8]">
              Original footage stays on your device unless you explicitly confirm an upload for a task.
            </div>
          </div>
          <input
            type="checkbox"
            checked={uploadConsent.askBeforeEveryUpload}
            onChange={(e) => setAskBeforeEveryUpload(e.target.checked)}
            className="h-4 w-4 accent-amber-500"
          />
        </label>

        {uploadConsent.approvedForSession && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200">
            <span>
              Session upload consent active for provider: <strong>{uploadConsent.approvedProviderId}</strong>
            </span>
            <button
              type="button"
              onClick={() => {
                revokeUploadConsent();
                showToast('info', 'Revoked session media upload permission.');
              }}
              className="rounded border border-emerald-400/40 px-2 py-1 text-[11px] font-medium text-emerald-100 hover:bg-emerald-500/20"
            >
              Revoke Permission
            </button>
          </div>
        )}

        <div className="text-[11px] text-[#94A3B8]">
          Temporary server retention: Uploaded files and rendered outputs expire automatically after{' '}
          <span className="font-mono text-[#E2E8F0]">
            {serverAudit?.tempFileTtlHours ?? 6} hours
          </span>{' '}
          and can be deleted immediately below.
        </div>
      </section>

      {/* Transparent Data Inventory */}
      <section className="space-y-3 rounded-md border border-[#252C38] bg-[#0D1016] p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            <h3 className="text-xs font-semibold text-white">What FrameForge Stores &amp; Where</h3>
          </div>
          <button
            type="button"
            disabled={loadingAudit}
            onClick={() => void fetchPrivacyAudit()}
            className="inline-flex min-h-[32px] items-center gap-1 rounded border border-[#2B3342] px-2 py-1 text-[10px] text-[#CBD5E1] hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loadingAudit ? 'animate-spin' : ''}`} />
            <span>Refresh Audit</span>
          </button>
        </div>

        <div className="divide-y divide-[#1C222D] rounded border border-[#1E2430] bg-[#111620] text-[11px]">
          <div className="flex flex-col gap-0.5 p-2.5 sm:flex-row sm:justify-between">
            <span className="font-medium text-white">Original media &amp; editing proxies</span>
            <span className="text-[#94A3B8]">Local browser IndexedDB (stays on device by default)</span>
          </div>
          <div className="flex flex-col gap-0.5 p-2.5 sm:flex-row sm:justify-between">
            <span className="font-medium text-white">Optional synced projects &amp; profile</span>
            <span className="text-[#94A3B8]">Firebase Firestore (metadata &amp; timeline JSON only — never media or credentials)</span>
          </div>
          <div className="flex flex-col gap-0.5 p-2.5 sm:flex-row sm:justify-between">
            <span className="font-medium text-white">Active processing destination</span>
            <span className="text-[#94A3B8]">
              {connectedProvider ? `${connectedProvider.providerName} (${connectedProvider.endpointUrl})` : 'Local Device Only'}
            </span>
          </div>
          <div className="flex flex-col gap-0.5 p-2.5 sm:flex-row sm:justify-between">
            <span className="font-medium text-white">Operational records</span>
            <span className="text-[#94A3B8]">
              Temporary job status ({serverAudit?.jobCount ?? 0} session jobs) &amp; Cloudflare Worker KV metadata if configured (no media bytes)
            </span>
          </div>
        </div>

        {/* Uploaded Assets Inventory */}
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-[#CBD5E1]">
            Temporary Server &amp; Uploaded Media ({serverAudit?.mediaFiles.length ?? 0} active on server · {uploadedMediaAudit.length} recent session records)
          </div>
          {(serverAudit?.mediaFiles.length || 0) > 0 || uploadedMediaAudit.length > 0 ? (
            <div className="max-h-32 space-y-1 overflow-y-auto rounded border border-[#1E2430] bg-[#111620] p-2 text-[11px]">
              {serverAudit?.mediaFiles.map((f) => (
                <div key={f.id} className="flex items-center justify-between gap-2 text-[#CBD5E1]">
                  <span className="truncate">{f.originalName}</span>
                  <span className="shrink-0 font-mono text-[10px] tabular-nums text-[#94A3B8]">
                    {(f.size / (1024 * 1024)).toFixed(2)} MB · Server temp
                  </span>
                </div>
              ))}
              {uploadedMediaAudit.map((u) => (
                <div key={u.id} className="flex items-center justify-between gap-2 text-[#94A3B8]">
                  <span className="truncate">{u.assetName} → {u.providerName}</span>
                  <span className="shrink-0 font-mono text-[10px] tabular-nums">
                    {(u.sizeBytes / (1024 * 1024)).toFixed(2)} MB
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-[#7C8798]">
              No media assets have been uploaded to any external compute server in this session.
            </p>
          )}
        </div>
      </section>

      {/* Credential Status & Delete Controls */}
      <section className="space-y-3 rounded-md border border-[#252C38] bg-[#0D1016] p-3.5">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-amber-400" aria-hidden="true" />
          <h3 className="text-xs font-semibold text-white">Credential Protection &amp; Data Deletion</h3>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#1E2430] bg-[#111620] p-2.5 text-[11px]">
          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5 font-medium text-white">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              <span>
                {credSummary.hasStoredCredential
                  ? `Active token (${credSummary.maskedPreview}) held in volatile memory only`
                  : 'No external provider credentials currently held in memory'}
              </span>
            </div>
            <div className="text-[#94A3B8]">
              Never stored in Firestore documents, localStorage, IndexedDB, or exported project JSON.
            </div>
          </div>

          {credSummary.hasStoredCredential && (
            <button
              type="button"
              onClick={() => {
                revokeAllCredentials();
                showToast('info', 'Revoked all in-memory CloudBoost credentials.');
              }}
              className="min-h-[34px] rounded border border-red-500/40 bg-red-500/10 px-2.5 py-1 text-[11px] font-medium text-red-200 hover:bg-red-500/20"
            >
              Revoke Credentials
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={cleaningServer}
            onClick={async () => {
              setCleaningServer(true);
              if (connectedProvider && connectedProvider.providerId !== 'local_device') {
                const res = await cleanupConnectedProviderTempFiles();
                showToast(res.ok ? 'success' : 'error', res.detail);
              } else {
                await clearCloudWorkspaceStorage();
              }
              await fetchPrivacyAudit();
              setCleaningServer(false);
            }}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded border border-[#2B3342] bg-[#161B25] px-3 py-1.5 text-xs font-medium text-[#E2E8F0] hover:border-amber-500/50 hover:text-white disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Delete Temporary Server Files</span>
          </button>

          <button
            type="button"
            disabled={cleaningProxies}
            onClick={async () => {
              setCleaningProxies(true);
              await clearCachedProxies();
              setCleaningProxies(false);
            }}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded border border-[#2B3342] bg-[#161B25] px-3 py-1.5 text-xs font-medium text-[#E2E8F0] hover:border-amber-500/50 hover:text-white disabled:opacity-50"
          >
            <Shield className="h-3.5 w-3.5" />
            <span>Clear Local Cached Proxies</span>
          </button>
        </div>
      </section>
    </div>
  );
};
