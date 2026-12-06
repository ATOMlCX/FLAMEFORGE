import React, { useState } from 'react';
import {
  Check,
  Cloud,
  Cpu,
  Download,
  Loader2,
  Redo2,
  Save,
  Settings,
  Undo2,
  User as UserIcon,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { useEditorStore } from '../store/editorStore';
import { useCloudBoostStore } from '../store/cloudBoostStore';
import { PWAInstallButton } from './PWAInstallButton';

interface TopBarProps {
  user: User | null;
  onOpenSettings: () => void;
  onOpenCloudBoost: () => void;
  onOpenExport: () => void;
  onOpenAccount: () => void;
}

export const TopBar: React.FC<TopBarProps> = React.memo(({
  user,
  onOpenSettings,
  onOpenCloudBoost,
  onOpenExport,
  onOpenAccount,
}) => {
  const projectName = useEditorStore((s) => s.project.name);
  const projectWidth = useEditorStore((s) => s.project.width);
  const projectHeight = useEditorStore((s) => s.project.height);
  const projectFps = useEditorStore((s) => s.project.fps);
  const saveStatus = useEditorStore((s) => s.saveStatus);
  const canUndo = useEditorStore((s) => s.historyPast.length > 0);
  const canRedo = useEditorStore((s) => s.historyFuture.length > 0);
  const setProjectName = useEditorStore((s) => s.setProjectName);
  const saveProjectNow = useEditorStore((s) => s.saveProjectNow);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const activeMode = useEditorStore((s) => s.hybridResolution?.activeMode ?? 'local');
  const hybridSummary = useEditorStore((s) => s.hybridResolution?.summary ?? 'Processing Settings');
  const isQuotaFallbackLocal = useEditorStore((s) => Boolean(s.hybridResolution?.isQuotaFallbackLocal));
  const processingPreference = useEditorStore((s) => s.processingPreference);
  const isCloudQuotaExhausted = useEditorStore((s) => s.cloudQuota?.status === 'exhausted');
  const deviceTier = useEditorStore((s) => s.deviceCapabilities?.deviceTier ?? 'MEDIUM');
  const activePreviewRes = useEditorStore((s) => s.adaptivePreview.activeResolution);
  const connectedCloudBoost = useCloudBoostStore((s) => s.connectedProvider);

  const isQuotaCapped = isQuotaFallbackLocal || isCloudQuotaExhausted;
  const hasRemoteCloudBoost = Boolean(
    connectedCloudBoost && connectedCloudBoost.providerId !== 'local_device'
  );

  const [editingTitle, setEditingTitle] = useState(false);

  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[#222834] bg-[#0F1217] px-3 sm:gap-4 sm:px-4">
      {/* Left: Brand Logo + Project Title + Save Indicator */}
      <div className="flex min-w-0 items-center gap-2 sm:gap-3">
        <div className="flex shrink-0 items-center gap-2">
          <svg className="h-6 w-6 shrink-0" viewBox="0 0 32 32" fill="none" aria-hidden="true">
            <rect width="32" height="32" rx="7" fill="#181D26" stroke="#2D3545" strokeWidth="1.5" />
            <path d="M8 8H24V12H12.5V15H21V19H12.5V24H8V8Z" fill="#F59E0B" />
            <rect x="17.5" y="20.5" width="6.5" height="3.5" rx="1" fill="#E6E9EF" />
          </svg>
          <span className="hidden text-sm font-bold tracking-tight text-white whitespace-nowrap sm:inline">
            FrameForge Studio
          </span>
        </div>

        <span className="hidden text-[#334155] sm:inline" aria-hidden="true">/</span>

        {editingTitle ? (
          <input
            type="text"
            aria-label="Project title"
            value={projectName}
            autoFocus
            onChange={(e) => setProjectName(e.target.value)}
            onBlur={() => setEditingTitle(false)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === 'Escape') setEditingTitle(false);
            }}
            className="w-36 rounded border border-amber-500/60 bg-[#171C24] px-2 py-1 text-xs font-medium text-white outline-none sm:w-52"
          />
        ) : (
          <button
            type="button"
            onClick={() => setEditingTitle(true)}
            title="Rename project"
            className="min-w-[76px] max-w-[130px] truncate rounded px-2 py-1 text-left text-xs font-medium text-[#E2E8F0] transition-colors hover:bg-[#191F2A] sm:max-w-[200px]"
          >
            {projectName}
          </button>
        )}

        <button
          type="button"
          onClick={() => void saveProjectNow()}
          title="Save project to local IndexedDB"
          className="hidden items-center gap-1.5 rounded px-2 py-1 text-xs text-[#94A3B8] transition-colors hover:bg-[#191F2A] hover:text-white lg:flex whitespace-nowrap shrink-0"
        >
          {saveStatus === 'saving' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
          ) : saveStatus === 'saved' ? (
            <Check className="h-3.5 w-3.5 text-emerald-400" />
          ) : (
            <Save className="h-3.5 w-3.5 text-amber-400" />
          )}
          <span>{saveStatus === 'saving' ? 'Saving' : saveStatus === 'saved' ? 'Saved' : 'Save'}</span>
        </button>
      </div>

      {/* Center: Undo / Redo + Project Specs */}
      <div className="flex items-center gap-1 sm:gap-1.5">
        <button
          type="button"
          onClick={undo}
          disabled={!canUndo}
          aria-label="Undo"
          title="Undo (Ctrl+Z)"
          className="flex h-8 w-8 items-center justify-center rounded text-[#CBD5E1] transition-colors hover:bg-[#1B212C] disabled:opacity-35"
        >
          <Undo2 className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={redo}
          disabled={!canRedo}
          aria-label="Redo"
          title="Redo (Ctrl+Shift+Z)"
          className="flex h-8 w-8 items-center justify-center rounded text-[#CBD5E1] transition-colors hover:bg-[#1B212C] disabled:opacity-35"
        >
          <Redo2 className="h-4 w-4" />
        </button>

        <div className="ml-2 hidden items-center gap-2 text-xs text-[#7C8798] lg:flex font-mono tabular-nums whitespace-nowrap">
          <span>{projectWidth}×{projectHeight}</span>
          <span aria-hidden="true">·</span>
          <span>{projectFps} fps</span>
          <span aria-hidden="true">·</span>
          <span>{activePreviewRes} preview</span>
        </div>
      </div>

      {/* Right: Active Processing Mode, Settings, Account, Primary Export CTA */}
      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          onClick={onOpenCloudBoost}
          aria-label="Configure CloudBoost and processing mode"
          title={
            hasRemoteCloudBoost
              ? `CloudBoost active: ${connectedCloudBoost?.providerName} · Preview: ${activePreviewRes}`
              : `${hybridSummary} · Click to configure optional CloudBoost · Device Tier: ${deviceTier}`
          }
          className={`flex h-8 items-center gap-1.5 rounded border px-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 sm:px-2.5 ${
            hasRemoteCloudBoost
              ? 'border-sky-500/45 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'
              : isQuotaCapped
                ? 'border-amber-500/45 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                : activeMode === 'cloud'
                  ? 'border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20'
                  : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
          }`}
        >
          {hasRemoteCloudBoost || activeMode === 'cloud' ? (
            <Cloud className="h-3.5 w-3.5" />
          ) : (
            <Cpu className="h-3.5 w-3.5" />
          )}
          <span className="hidden sm:inline">
            {hasRemoteCloudBoost
              ? 'CloudBoost'
              : isQuotaCapped
                ? `Local · ${deviceTier}`
                : `${activeMode === 'cloud' ? 'Free Cloud' : 'Local'}${processingPreference === 'auto' ? ` · ${deviceTier}` : ''}`}
          </span>
        </button>

        <PWAInstallButton />

        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Project Settings"
          title="Project & App Settings"
          className="flex h-8 items-center gap-1.5 rounded px-2.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:bg-[#1B212C] hover:text-white whitespace-nowrap shrink-0"
        >
          <Settings className="h-3.5 w-3.5" />
          <span className="hidden lg:inline">Settings</span>
        </button>

        <button
          type="button"
          onClick={onOpenAccount}
          aria-label="Projects and Account"
          title="Projects, Cloud Sync & Account"
          className="flex h-8 items-center gap-1.5 rounded border border-[#252C38] bg-[#141820] px-2.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#374151] hover:text-white whitespace-nowrap shrink-0"
        >
          <UserIcon className="h-3.5 w-3.5 text-amber-400" />
          <span className="hidden max-w-[96px] truncate sm:inline">
            {user ? user.displayName || 'Account' : 'Projects'}
          </span>
        </button>

        <button
          type="button"
          onClick={onOpenExport}
          className="flex h-8 items-center gap-1.5 rounded bg-amber-500 px-3.5 text-xs font-semibold text-[#0B0D10] transition-colors hover:bg-amber-400 whitespace-nowrap shrink-0"
        >
          <Download className="h-3.5 w-3.5" />
          <span>Export</span>
        </button>
      </div>
    </header>
  );
});
TopBar.displayName = 'TopBar';
