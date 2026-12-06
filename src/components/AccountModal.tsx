import React, { useEffect, useRef, useState } from 'react';
import {
  Cloud,
  CloudUpload,
  Download,
  FolderPlus,
  HardDrive,
  Loader2,
  LogIn,
  LogOut,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { useEditorStore } from '../store/editorStore';
import {
  deleteCloudProject,
  listCloudProjects,
  saveProjectToCloud,
  signInWithGoogle,
  signOutUser,
  type CloudProjectSummary,
} from '../storage/firebase';

interface AccountModalProps {
  open: boolean;
  onClose: () => void;
  user: User | null;
}

export const AccountModal: React.FC<AccountModalProps> = ({ open, onClose, user }) => {
  const project = useEditorStore((s) => s.project);
  const savedProjects = useEditorStore((s) => s.savedProjects);
  const createNewProject = useEditorStore((s) => s.createNewProject);
  const loadProjectById = useEditorStore((s) => s.loadProjectById);
  const loadCloudProjectData = useEditorStore((s) => s.loadCloudProjectData);
  const deleteSavedProject = useEditorStore((s) => s.deleteSavedProject);
  const exportProjectBackupJson = useEditorStore((s) => s.exportProjectBackupJson);
  const importProjectBackupJson = useEditorStore((s) => s.importProjectBackupJson);
  const showToast = useEditorStore((s) => s.showToast);

  const backupInputRef = useRef<HTMLInputElement>(null);
  const [newProjectTitle, setNewProjectTitle] = useState('');
  const [cloudProjects, setCloudProjects] = useState<CloudProjectSummary[]>([]);
  const [busy, setBusy] = useState(false);

  const refreshCloud = async () => {
    if (!user) {
      setCloudProjects([]);
      return;
    }
    setBusy(true);
    try {
      const list = await listCloudProjects();
      setCloudProjects(list);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to load cloud projects.');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (open && user) {
      void refreshCloud();
    }
  }, [open, user]);

  if (!open) return null;

  const handleSignIn = async () => {
    setBusy(true);
    try {
      await signInWithGoogle();
      showToast('success', 'Signed in with Google');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Google Sign-In cancelled or failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSyncToCloud = async () => {
    setBusy(true);
    try {
      await saveProjectToCloud(project);
      await refreshCloud();
      showToast('success', `Synced "${project.name}" to Firebase Cloud (Mumbai asia-south1)`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Cloud sync failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="account-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div className="flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-[#252C38] bg-[#11151D] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#222834] px-5 py-3.5">
          <h2 id="account-modal-title" className="text-sm font-semibold text-white">
            Projects & Cloud Account
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close projects modal"
            className="rounded p-1 text-[#94A3B8] hover:bg-[#1B212C] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5 text-xs">
          {/* Create New Project */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void createNewProject(newProjectTitle.trim() || undefined);
              setNewProjectTitle('');
              onClose();
            }}
            className="flex items-center gap-2"
          >
            <input
              type="text"
              aria-label="New project name"
              value={newProjectTitle}
              onChange={(e) => setNewProjectTitle(e.target.value)}
              placeholder="New project name..."
              className="min-w-0 flex-1 rounded border border-[#252C38] bg-[#161B25] px-3 py-2 text-xs text-white placeholder-[#64748B] outline-none focus:border-amber-500"
            />
            <button
              type="submit"
              className="flex shrink-0 items-center gap-1.5 rounded bg-amber-500 px-3 py-2 text-xs font-semibold text-[#0B0D10] hover:bg-amber-400"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              <span>New Project</span>
            </button>
          </form>

          {/* Local IndexedDB Projects + Portable Backup/Restore */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[#94A3B8]">
              <span className="flex items-center gap-1.5 font-semibold text-white">
                <HardDrive className="h-3.5 w-3.5 text-amber-400" />
                Local Projects ({savedProjects.length})
              </span>
              <div className="flex items-center gap-1.5">
                <input
                  ref={backupInputRef}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    const text = await file.text();
                    const res = await importProjectBackupJson(text);
                    if (res.ok) onClose();
                  }}
                />
                <button
                  type="button"
                  onClick={() => {
                    const json = exportProjectBackupJson();
                    const blob = new Blob([json], { type: 'application/json' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    const slug = (project.name || 'frameforge_project')
                      .replace(/[^a-zA-Z0-9_-]/g, '_')
                      .slice(0, 48);
                    a.href = url;
                    a.download = `${slug}.frameforge.json`;
                    a.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                    showToast('success', `Exported backup "${slug}.frameforge.json"`);
                  }}
                  className="flex items-center gap-1 rounded border border-[#2B3342] bg-[#161B25] px-2 py-1 text-[11px] text-[#CBD5E1] hover:border-amber-500/60 hover:text-white"
                >
                  <Download className="h-3 w-3 text-amber-400" />
                  <span>Backup</span>
                </button>
                <button
                  type="button"
                  onClick={() => backupInputRef.current?.click()}
                  className="flex items-center gap-1 rounded border border-[#2B3342] bg-[#161B25] px-2 py-1 text-[11px] text-[#CBD5E1] hover:border-amber-500/60 hover:text-white"
                >
                  <Upload className="h-3 w-3 text-amber-400" />
                  <span>Restore</span>
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              {savedProjects.map((p) => {
                const isCurrent = p.id === project.id;
                return (
                  <div
                    key={p.id}
                    className={`flex items-center justify-between gap-2 rounded border px-3 py-2 ${
                      isCurrent ? 'border-amber-500/60 bg-amber-500/10' : 'border-[#222834] bg-[#151A23]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        void loadProjectById(p.id);
                        onClose();
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="truncate font-medium text-white">{p.name}</div>
                      <div className="font-mono text-[10px] text-[#7C8798] tabular-nums">
                        {p.aspectRatio} · {p.fps}fps · {p.clips.length} clips
                      </div>
                    </button>
                    {!isCurrent && (
                      <button
                        type="button"
                        onClick={() => void deleteSavedProject(p.id)}
                        aria-label={`Delete local project ${p.name}`}
                        className="rounded p-1 text-[#7C8798] hover:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Optional Firebase Cloud Sync (Mumbai asia-south1) */}
          <div className="space-y-3 border-t border-[#222834] pt-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 font-semibold text-white">
                <Cloud className="h-3.5 w-3.5 text-amber-400" />
                <span>Cloud Projects (Firebase · asia-south1)</span>
              </div>
              {user && (
                <button
                  type="button"
                  onClick={() => void signOutUser()}
                  className="flex items-center gap-1 text-[11px] text-[#94A3B8] hover:text-white"
                >
                  <LogOut className="h-3 w-3" />
                  <span>Sign Out</span>
                </button>
              )}
            </div>

            {!user ? (
              <div className="rounded border border-[#222834] bg-[#0D1016] p-3.5 space-y-2.5">
                <p className="text-[11px] leading-relaxed text-[#94A3B8]">
                  Basic editing and IndexedDB saving work fully offline. Sign in with Google to back up project timelines to Firebase Cloud.
                </p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSignIn()}
                  className="flex items-center gap-2 rounded bg-white px-3.5 py-2 text-xs font-semibold text-[#0B0D10] hover:bg-[#E2E8F0] disabled:opacity-50"
                >
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LogIn className="h-3.5 w-3.5" />}
                  <span>Sign in with Google</span>
                </button>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between rounded border border-[#222834] bg-[#0D1016] px-3 py-2">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-white">{user.displayName}</div>
                    <div className="truncate text-[10px] text-[#7C8798]">{user.email}</div>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSyncToCloud()}
                    className="flex shrink-0 items-center gap-1.5 rounded bg-amber-500 px-3 py-1.5 text-[11px] font-semibold text-[#0B0D10] hover:bg-amber-400 disabled:opacity-50"
                  >
                    {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <CloudUpload className="h-3.5 w-3.5" />}
                    <span>Sync Current</span>
                  </button>
                </div>

                {cloudProjects.length === 0 ? (
                  <p className="text-[11px] text-[#7C8798]">No cloud projects synced yet.</p>
                ) : (
                  <div className="space-y-1.5">
                    {cloudProjects.map((cp) => (
                      <div
                        key={cp.id}
                        className="flex items-center justify-between rounded border border-[#222834] bg-[#151A23] px-3 py-2"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            void loadCloudProjectData(cp.timeline);
                            onClose();
                          }}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="truncate font-medium text-white">{cp.name}</div>
                          <div className="font-mono text-[10px] text-[#7C8798] tabular-nums">
                            {cp.aspectRatio} · {cp.fps}fps · {cp.clipCount} clips · {cp.durationSec}s
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await deleteCloudProject(cp.id);
                            await refreshCloud();
                          }}
                          aria-label={`Delete cloud project ${cp.name}`}
                          className="rounded p-1 text-[#7C8798] hover:text-red-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
