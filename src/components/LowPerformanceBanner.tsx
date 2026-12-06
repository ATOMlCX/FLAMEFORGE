import React from 'react';
import { AlertTriangle, Cloud, Sliders } from 'lucide-react';
import { useCloudBoostStore } from '../store/cloudBoostStore';
import { useEditorStore } from '../store/editorStore';

/**
 * Non-intrusive Low-Performance CloudBoost Recommendation Banner (Spec Section 2).
 * Appears only when persistent performance strain is detected and respects
 * "Not now" (24h snooze) and "Don't show this warning again".
 */
export const LowPerformanceBanner: React.FC = () => {
  const prompt = useCloudBoostStore((s) => s.lowPerfPrompt);
  const openWizard = useCloudBoostStore((s) => s.openWizard);
  const snoozeLowPerfPrompt = useCloudBoostStore((s) => s.snoozeLowPerfPrompt);
  const dismissLowPerfPromptForever = useCloudBoostStore((s) => s.dismissLowPerfPromptForever);
  const setPreviewQualitySetting = useEditorStore((s) => s.setPreviewQualitySetting);
  const showToast = useEditorStore((s) => s.showToast);

  if (!prompt.visible) return null;

  const handleOptimizeLocalPreview = () => {
    setPreviewQualitySetting('480p');
    snoozeLowPerfPrompt();
    showToast('info', 'Switched preview to 480p smooth mode. Original media and final export quality remain unchanged.');
  };

  return (
    <div
      role="status"
      data-testid="low-performance-banner"
      className="flex flex-col gap-2 border-b border-amber-500/35 bg-[#17130C] px-3 py-2 text-xs text-amber-100 sm:flex-row sm:items-center sm:justify-between sm:px-4"
    >
      <div className="flex items-start gap-2 min-w-0">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
        <div className="min-w-0">
          <p className="font-medium text-white">
            Your device may struggle with this project. Would you like to configure CloudBoost to use another processing resource?
          </p>
          {prompt.reason && (
            <p className="mt-0.5 text-[11px] text-amber-200/80">{prompt.reason}</p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => {
            snoozeLowPerfPrompt();
            openWizard(1);
          }}
          className="inline-flex min-h-[36px] items-center gap-1.5 rounded bg-amber-500 px-3 py-1.5 text-xs font-semibold text-[#0B0D10] transition-colors hover:bg-amber-400 whitespace-nowrap"
        >
          <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Configure CloudBoost</span>
        </button>

        <button
          type="button"
          onClick={handleOptimizeLocalPreview}
          className="inline-flex min-h-[36px] items-center gap-1.5 rounded border border-[#323B4B] bg-[#161B24] px-2.5 py-1.5 text-xs font-medium text-[#E2E8F0] transition-colors hover:border-amber-500/50 hover:text-white whitespace-nowrap"
        >
          <Sliders className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Optimize local preview</span>
        </button>

        <button
          type="button"
          onClick={snoozeLowPerfPrompt}
          className="min-h-[36px] rounded px-2.5 py-1.5 text-xs text-[#CBD5E1] transition-colors hover:bg-[#222834] hover:text-white whitespace-nowrap"
        >
          Not now
        </button>

        <button
          type="button"
          onClick={() => void dismissLowPerfPromptForever()}
          className="min-h-[36px] rounded px-2.5 py-1.5 text-[11px] text-[#94A3B8] underline decoration-[#475569] underline-offset-2 transition-colors hover:text-white whitespace-nowrap"
        >
          Don&apos;t show this warning again
        </button>
      </div>
    </div>
  );
};
