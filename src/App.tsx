import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { FolderOpen, PanelLeftClose, SlidersHorizontal, WifiOff } from 'lucide-react';
import type { User } from 'firebase/auth';
import { useEditorStore } from './store/editorStore';
import { useCloudBoostStore } from './store/cloudBoostStore';
import { cloudBoostCredentialManager } from './cloudboost/credentialManager';
import { saveProjectToCloud, subscribeToAuth } from './storage/firebase';
import { useOnlineStatus } from './hooks/usePWA';
import { usePlatformLayout } from './platform/platformAdapter';
import { ErrorBoundary } from './components/ErrorBoundary';
import { TopBar } from './components/TopBar';
import { LeftSidebar } from './components/LeftSidebar';
import { ViewportPreview } from './components/ViewportPreview';
import { RightInspector } from './components/RightInspector';
import { TimelinePanel } from './components/TimelinePanel';
import { LowPerformanceBanner } from './components/LowPerformanceBanner';
import { MobileHybridToolbar, type MobileSheetTarget } from './components/MobileHybridToolbar';
import { disposeMediaWorker } from './engine/mediaWorkerClient';
import { proxyMediaManager } from './engine/proxyManager';

const ExportModal = React.lazy(() =>
  import('./components/ExportModal').then((m) => ({ default: m.ExportModal }))
);
const SettingsModal = React.lazy(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);
const AccountModal = React.lazy(() =>
  import('./components/AccountModal').then((m) => ({ default: m.AccountModal }))
);
const CloudBoostWizardModal = React.lazy(() =>
  import('./components/CloudBoostWizardModal').then((m) => ({ default: m.CloudBoostWizardModal }))
);
const EffectPreviewPanel = React.lazy(() =>
  import('./components/EffectPreviewPanel').then((m) => ({ default: m.EffectPreviewPanel }))
);

type TabletDrawerMode = 'closed' | 'tools' | 'inspector';

function Workstation() {
  const hydrateFromStorage = useEditorStore((s) => s.hydrateFromStorage);
  const initHybridProcessing = useEditorStore((s) => s.initHybridProcessing);
  const reevaluateHybridState = useEditorStore((s) => s.reevaluateHybridState);
  const togglePlay = useEditorStore((s) => s.togglePlay);
  const splitSelectedAtPlayhead = useEditorStore((s) => s.splitSelectedAtPlayhead);
  const deleteSelectedClips = useEditorStore((s) => s.deleteSelectedClips);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const copySelectedClips = useEditorStore((s) => s.copySelectedClips);
  const pasteClipsAtPlayhead = useEditorStore((s) => s.pasteClipsAtPlayhead);
  const duplicateSelectedClips = useEditorStore((s) => s.duplicateSelectedClips);
  const stepFrames = useEditorStore((s) => s.stepFrames);
  const showToast = useEditorStore((s) => s.showToast);
  const toast = useEditorStore((s) => s.toast);
  const clearToast = useEditorStore((s) => s.clearToast);
  const pendingRecovery = useEditorStore((s) => s.pendingRecovery);
  const flushRecoverySnapshot = useEditorStore((s) => s.flushRecoverySnapshot);
  const restoreRecoverySnapshot = useEditorStore((s) => s.restoreRecoverySnapshot);
  const dismissRecoverySnapshot = useEditorStore((s) => s.dismissRecoverySnapshot);

  const deviceCapabilities = useEditorStore((s) => s.deviceCapabilities);
  const workloadProfile = useEditorStore((s) => s.workloadProfile);
  const project = useEditorStore((s) => s.project);
  const activeEffectPreviewId = useEditorStore((s) => s.activeEffectPreviewId);
  const openEffectPreview = useEditorStore((s) => s.openEffectPreview);
  const closeEffectPreview = useEditorStore((s) => s.closeEffectPreview);
  const applyEffectRegistryAction = useEditorStore((s) => s.applyEffectRegistryAction);
  const hydrateCloudBoost = useCloudBoostStore((s) => s.hydrateCloudBoost);
  const refreshDeviceAssessment = useCloudBoostStore((s) => s.refreshDeviceAssessment);
  const openCloudBoostWizard = useCloudBoostStore((s) => s.openWizard);
  const cloudBoostWizardOpen = useCloudBoostStore((s) => s.wizardOpen);

  const isOnline = useOnlineStatus();
  const layout = usePlatformLayout();
  const wasOnlineRef = useRef(isOnline);

  const [user, setUser] = useState<User | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [mobileSheet, setMobileSheet] = useState<MobileSheetTarget>(null);
  const [tabletDrawer, setTabletDrawer] = useState<TabletDrawerMode>('tools');

  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const openCloudBoost = useCallback(() => openCloudBoostWizard(), [openCloudBoostWizard]);
  const openExport = useCallback(() => setExportOpen(true), []);
  const closeExport = useCallback(() => setExportOpen(false), []);
  const openAccount = useCallback(() => setAccountOpen(true), []);
  const closeAccount = useCallback(() => setAccountOpen(false), []);

  useEffect(() => {
    void hydrateFromStorage();
    void hydrateCloudBoost();
    void initHybridProcessing();
    const unsub = subscribeToAuth(setUser);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushRecoverySnapshot();
      }
    };
    const onBeforeUnload = () => {
      flushRecoverySnapshot();
      cloudBoostCredentialManager.revokeAll();
      proxyMediaManager.cancelAll();
      proxyMediaManager.revokeAllProxyUrls();
      disposeMediaWorker();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', flushRecoverySnapshot);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', flushRecoverySnapshot);
      window.removeEventListener('beforeunload', onBeforeUnload);
      unsub();
    };
  }, [hydrateFromStorage, hydrateCloudBoost, initHybridProcessing, flushRecoverySnapshot]);

  // Keep CloudBoost smart device performance assessment updated as hardware telemetry & project load evolve
  useEffect(() => {
    if (!deviceCapabilities) return;
    refreshDeviceAssessment({
      capabilities: deviceCapabilities,
      workload: workloadProfile,
      project,
      sustainedPlaybackDrops: Boolean(deviceCapabilities.playbackTelemetry?.sustainedDropDetected),
    });
  }, [deviceCapabilities, workloadProfile, project, refreshDeviceAssessment]);

  useEffect(() => {
    reevaluateHybridState(isOnline);

    // Automatically synchronize local IndexedDB edits to Firestore when connectivity returns
    if (!wasOnlineRef.current && isOnline && user) {
      const currentProject = useEditorStore.getState().project;
      void saveProjectToCloud(currentProject)
        .then(() => {
          showToast('success', 'Back online — synced project changes to cloud.');
        })
        .catch(() => {
          // Local IndexedDB copy remains safely saved; avoid disruptive error popup
        });
    }
    wasOnlineRef.current = isOnline;
  }, [isOnline, reevaluateHybridState, user, showToast]);

  // Global NLE keyboard shortcuts (ignored while typing inside inputs/textareas)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (mod && e.key.toLowerCase() === 'z' && e.shiftKey) {
        e.preventDefault();
        redo();
      } else if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undo();
      } else if (mod && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        copySelectedClips();
      } else if (mod && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        pasteClipsAtPlayhead();
      } else if (mod && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        duplicateSelectedClips();
      } else if (!mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        splitSelectedAtPlayhead();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteSelectedClips();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepFrames(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepFrames(1);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    togglePlay,
    undo,
    redo,
    copySelectedClips,
    pasteClipsAtPlayhead,
    duplicateSelectedClips,
    splitSelectedAtPlayhead,
    deleteSelectedClips,
    stepFrames,
  ]);

  const isMobile = layout.breakpoint === 'mobile';
  const isTablet = layout.breakpoint === 'tablet';

  return (
    <div
      data-platform-target={layout.target}
      data-layout-breakpoint={layout.breakpoint}
      className="flex h-[100dvh] w-screen flex-col overflow-hidden bg-[#0B0D10] text-[#E6E9EF]"
    >
      <TopBar
        user={user}
        onOpenSettings={openSettings}
        onOpenCloudBoost={openCloudBoost}
        onOpenExport={openExport}
        onOpenAccount={openAccount}
      />

      <LowPerformanceBanner />

      {pendingRecovery && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-100"
        >
          <span>
            Unsaved edits for <strong className="font-semibold text-white">{pendingRecovery.project.name}</strong>{' '}
            were recovered from {new Date(pendingRecovery.savedAt).toLocaleTimeString()}.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void restoreRecoverySnapshot()}
              className="rounded bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-[#0B0D10] hover:bg-amber-400"
            >
              Restore Unsaved Work
            </button>
            <button
              type="button"
              onClick={() => void dismissRecoverySnapshot()}
              className="rounded border border-[#334155] px-2 py-1 text-[11px] text-[#CBD5E1] hover:bg-[#1B212C]"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Responsive Workspace Shell around One Shared Editing Engine */}
      {isMobile ? (
        <>
          {/* Mobile: Video preview + timeline always accessible together, CapCut-style hybrid bottom toolbar */}
          <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex min-h-0 min-w-0 flex-1">
              <ViewportPreview />
            </div>
          </main>

          <TimelinePanel />

          <MobileHybridToolbar activeSheet={mobileSheet} onSelectSheet={setMobileSheet} />
        </>
      ) : isTablet ? (
        <>
          {/* Tablet: Adaptive docked rail + collapsible panel so preview and timeline remain spacious */}
          <main className="flex min-h-0 flex-1 overflow-hidden">
            <nav
              aria-label="Tablet workspace switcher"
              data-testid="tablet-dock-rail"
              className="flex w-13 shrink-0 flex-col items-center gap-1.5 border-r border-[#222834] bg-[#0B0E13] py-2.5"
            >
              <button
                type="button"
                onClick={() => setTabletDrawer((prev) => (prev === 'tools' ? 'closed' : 'tools'))}
                aria-label="Toggle Tools & AI Drawer"
                aria-pressed={tabletDrawer === 'tools'}
                className={`flex min-h-[44px] w-11 flex-col items-center justify-center gap-0.5 rounded-md text-[9.5px] font-medium transition-colors ${
                  tabletDrawer === 'tools'
                    ? 'bg-amber-500/15 text-amber-400'
                    : 'text-[#8692A6] hover:bg-[#141820] hover:text-white'
                }`}
              >
                <FolderOpen className="h-4 w-4" />
                <span>Tools</span>
              </button>
              <button
                type="button"
                onClick={() => setTabletDrawer((prev) => (prev === 'inspector' ? 'closed' : 'inspector'))}
                aria-label="Toggle Inspector Drawer"
                aria-pressed={tabletDrawer === 'inspector'}
                className={`flex min-h-[44px] w-11 flex-col items-center justify-center gap-0.5 rounded-md text-[9.5px] font-medium transition-colors ${
                  tabletDrawer === 'inspector'
                    ? 'bg-amber-500/15 text-amber-400'
                    : 'text-[#8692A6] hover:bg-[#141820] hover:text-white'
                }`}
              >
                <SlidersHorizontal className="h-4 w-4" />
                <span>Inspect</span>
              </button>
              {tabletDrawer !== 'closed' && (
                <button
                  type="button"
                  onClick={() => setTabletDrawer('closed')}
                  aria-label="Collapse side drawer"
                  title="Maximize Preview"
                  className="mt-auto flex min-h-[44px] w-11 items-center justify-center rounded-md text-[#8692A6] hover:bg-[#141820] hover:text-white"
                >
                  <PanelLeftClose className="h-4 w-4" />
                </button>
              )}
            </nav>

            {tabletDrawer === 'tools' && (
              <div className="flex min-h-0 w-[332px] shrink-0 overflow-hidden border-r border-[#222834]">
                <LeftSidebar />
              </div>
            )}

            {tabletDrawer === 'inspector' && (
              <div className="flex min-h-0 w-[320px] shrink-0 overflow-hidden border-r border-[#222834]">
                <RightInspector fullWidth />
              </div>
            )}

            <div className="flex min-h-0 min-w-0 flex-1">
              <ViewportPreview />
            </div>
          </main>

          <TimelinePanel />
        </>
      ) : (
        <>
          {/* Desktop (>= 1024px): Preserved full 3-column professional workstation */}
          <main className="flex min-h-0 flex-1 overflow-hidden">
            <div className="flex min-h-0">
              <LeftSidebar />
            </div>

            <div className="flex min-h-0 min-w-0 flex-1">
              <ViewportPreview />
            </div>

            <div className="flex min-h-0">
              <RightInspector />
            </div>
          </main>

          <TimelinePanel />
        </>
      )}

      {/* Modals (lazy-loaded & mounted only when open to reduce initial bundle and selector overhead) */}
      <Suspense fallback={null}>
        {exportOpen && <ExportModal open={exportOpen} onClose={closeExport} />}
        {settingsOpen && <SettingsModal open={settingsOpen} onClose={closeSettings} />}
        {accountOpen && <AccountModal open={accountOpen} onClose={closeAccount} user={user} />}
        {activeEffectPreviewId && (
          <EffectPreviewPanel
            effectId={activeEffectPreviewId}
            deviceTier={deviceCapabilities?.deviceTier ?? 'MEDIUM'}
            isMobile={isMobile}
            onSelectEffectId={openEffectPreview}
            onApply={(action, entry) => {
              applyEffectRegistryAction(action, entry.name);
              closeEffectPreview();
            }}
            onClose={closeEffectPreview}
          />
        )}
        {cloudBoostWizardOpen && <CloudBoostWizardModal />}
      </Suspense>

      {/* Offline Mode Indicator */}
      {!isOnline && (
        <div
          className={`fixed left-4 z-50 flex items-center gap-2 rounded border border-amber-500/50 bg-[#1A150B] px-3 py-1.5 text-xs font-medium text-amber-300 shadow-lg ${
            isMobile ? 'bottom-16' : 'bottom-4'
          }`}
        >
          <WifiOff className="h-3.5 w-3.5" />
          <span>Offline Mode — Editing locally with IndexedDB</span>
        </div>
      )}

      {/* Toast Feedback */}
      {toast && (
        <div
          role="status"
          onClick={clearToast}
          className={`fixed right-4 z-50 max-w-sm cursor-pointer rounded border px-3.5 py-2 text-xs font-medium shadow-xl ${
            isMobile ? 'bottom-16' : 'bottom-4'
          } ${
            toast.type === 'error'
              ? 'border-red-500/60 bg-[#221014] text-red-200'
              : toast.type === 'success'
                ? 'border-emerald-500/50 bg-[#0F2118] text-emerald-200'
                : 'border-[#2D3545] bg-[#161B25] text-[#E6E9EF]'
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <Workstation />
    </ErrorBoundary>
  );
}
