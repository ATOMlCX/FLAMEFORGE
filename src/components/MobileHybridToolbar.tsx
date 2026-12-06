import React from 'react';
import {
  ArrowRightLeft,
  Captions,
  ChevronDown,
  FolderOpen,
  LayoutTemplate,
  Music,
  Palette,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Sticker,
  Trash2,
  Type as TypeIcon,
  Wand2,
} from 'lucide-react';
import { useEditorStore, type LeftSidebarTab } from '../store/editorStore';
import { LeftSidebar } from './LeftSidebar';
import { RightInspector } from './RightInspector';

export type MobileSheetTarget =
  | { kind: 'tool'; tab: LeftSidebarTab; label: string }
  | { kind: 'inspector'; label: string }
  | null;

interface MobileHybridToolbarProps {
  activeSheet: MobileSheetTarget;
  onSelectSheet: (sheet: MobileSheetTarget) => void;
}

const MOBILE_CATEGORIES: Array<{
  id: LeftSidebarTab | 'inspector';
  label: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'media', label: 'Media', icon: FolderOpen },
  { id: 'audio', label: 'Audio', icon: Music },
  { id: 'text', label: 'Text', icon: TypeIcon },
  { id: 'captions', label: 'Captions', icon: Captions },
  { id: 'effects', label: 'Effects', icon: Wand2 },
  { id: 'filters', label: 'Filters', icon: Palette },
  { id: 'transitions', label: 'Transitions', icon: ArrowRightLeft },
  { id: 'stickers', label: 'Stickers', icon: Sticker },
  { id: 'templates', label: 'Templates', icon: LayoutTemplate },
  { id: 'ai', label: 'AI Studio', icon: Sparkles },
  { id: 'inspector', label: 'Inspect', icon: SlidersHorizontal },
];

export const MobileHybridToolbar: React.FC<MobileHybridToolbarProps> = React.memo(
  ({ activeSheet, onSelectSheet }) => {
    const setActiveLeftTab = useEditorStore((s) => s.setActiveLeftTab);
    const hasSelection = useEditorStore((s) => s.selectedClipIds.length > 0);
    const splitSelectedAtPlayhead = useEditorStore((s) => s.splitSelectedAtPlayhead);
    const deleteSelectedClips = useEditorStore((s) => s.deleteSelectedClips);

    const handleCategoryTap = (id: LeftSidebarTab | 'inspector', label: string) => {
      if (id === 'inspector') {
        if (activeSheet?.kind === 'inspector') {
          onSelectSheet(null);
        } else {
          onSelectSheet({ kind: 'inspector', label: 'Inspector' });
        }
        return;
      }

      if (activeSheet?.kind === 'tool' && activeSheet.tab === id) {
        onSelectSheet(null);
        return;
      }

      setActiveLeftTab(id);
      onSelectSheet({ kind: 'tool', tab: id, label });
    };

    return (
      <>
        {/* Expandable Contextual Tool Sheet anchored above the hybrid bottom bar, keeping preview visible */}
        {activeSheet && (
          <div
            data-testid="mobile-contextual-sheet"
            role="region"
            aria-label={`${activeSheet.label} tool drawer`}
            className="fixed inset-x-0 bottom-14 z-40 flex h-[50vh] max-h-[440px] min-h-[280px] flex-col overflow-hidden rounded-t-2xl border-t border-[#2B3342] bg-[#10141B] shadow-[0_-12px_36px_rgba(0,0,0,0.65)]"
          >
            {/* Sheet Header & Drag Indicator */}
            <div className="flex h-11 shrink-0 items-center justify-between border-b border-[#1E2430] bg-[#0D1016] px-3.5">
              <div className="flex items-center gap-2">
                <span className="h-1 w-7 rounded-full bg-[#334155]" aria-hidden="true" />
                <span className="text-xs font-semibold text-white">{activeSheet.label}</span>
              </div>
              <button
                type="button"
                onClick={() => onSelectSheet(null)}
                aria-label="Close tool panel"
                className="flex h-11 min-w-[44px] items-center justify-center gap-1 rounded px-2 text-xs font-medium text-[#94A3B8] hover:bg-[#191F2A] hover:text-white"
              >
                <span>Done</span>
                <ChevronDown className="h-4 w-4" />
              </button>
            </div>

            {/* Reused Shared Editor Panel */}
            <div className="min-h-0 flex-1 overflow-hidden">
              {activeSheet.kind === 'inspector' ? (
                <RightInspector fullWidth />
              ) : (
                <LeftSidebar hideRail fullWidth />
              )}
            </div>
          </div>
        )}

        {/* CapCut-Inspired Hybrid Bottom Toolbar (56px height, >=44x44px touch targets) */}
        <nav
          data-testid="mobile-hybrid-toolbar"
          aria-label="Mobile editing toolbar"
          className="relative z-40 flex h-14 shrink-0 items-center gap-1 overflow-x-auto border-t border-[#222834] bg-[#0D1016] px-2 pb-[env(safe-area-inset-bottom)]"
        >
          {/* Contextual clip quick actions when a timeline clip is selected */}
          {hasSelection && (
            <>
              <button
                type="button"
                onClick={splitSelectedAtPlayhead}
                aria-label="Split selected clip"
                className="flex min-h-[44px] min-w-[54px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-md bg-amber-500/15 px-2 text-[10px] font-medium text-amber-300 active:bg-amber-500/25"
              >
                <Scissors className="h-4 w-4" />
                <span>Split</span>
              </button>
              <button
                type="button"
                onClick={deleteSelectedClips}
                aria-label="Delete selected clip"
                className="flex min-h-[44px] min-w-[54px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-md bg-red-500/12 px-2 text-[10px] font-medium text-red-300 active:bg-red-500/25"
              >
                <Trash2 className="h-4 w-4" />
                <span>Delete</span>
              </button>
              <div className="mx-1 h-7 w-px shrink-0 bg-[#232A37]" aria-hidden="true" />
            </>
          )}

          {/* Horizontally scrolling editing categories */}
          {MOBILE_CATEGORIES.map((cat) => {
            const Icon = cat.icon;
            const isActive =
              (cat.id === 'inspector' && activeSheet?.kind === 'inspector') ||
              (activeSheet?.kind === 'tool' && activeSheet.tab === cat.id);
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => handleCategoryTap(cat.id, cat.label)}
                aria-label={cat.label}
                aria-pressed={isActive}
                className={`flex min-h-[44px] min-w-[58px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-md px-2 text-[10px] font-medium transition-colors ${
                  isActive
                    ? 'bg-amber-500/15 text-amber-400'
                    : 'text-[#94A3B8] hover:bg-[#171C26] hover:text-white active:bg-[#1C2330]'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span className="whitespace-nowrap">{cat.label}</span>
              </button>
            );
          })}
        </nav>
      </>
    );
  }
);
MobileHybridToolbar.displayName = 'MobileHybridToolbar';
