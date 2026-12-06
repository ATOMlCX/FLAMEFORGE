import React, { useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWA';
import { detectPlatformTarget } from '../platform/platformAdapter';

export const PWAInstallButton: React.FC = React.memo(() => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  // Never show browser install prompt when already installed or inside Tauri desktop app
  if (isInstalled || detectPlatformTarget() === 'desktop-tauri') {
    return null;
  }

  if (!isInstallable && !isIOS) {
    return null;
  }

  const handleClick = () => {
    if (isInstallable) {
      void install();
    } else if (isIOS) {
      setShowIOSGuide(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        aria-label="Install FrameForge Studio app"
        title="Install FrameForge Studio for offline editing"
        className="flex h-8 items-center gap-1.5 rounded border border-amber-500/35 bg-amber-500/10 px-2.5 text-xs font-medium text-amber-300 transition-colors hover:bg-amber-500/20 whitespace-nowrap shrink-0"
      >
        <Download className="h-3.5 w-3.5" />
        <span className="hidden lg:inline">Install App</span>
      </button>

      {showIOSGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={() => setShowIOSGuide(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="ios-install-title"
            className="w-full max-w-sm rounded-lg border border-[#2B3342] bg-[#11151C] p-5 text-[#E6E9EF] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <h3 id="ios-install-title" className="text-sm font-semibold text-white">
                Install FrameForge Studio
              </h3>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                aria-label="Close install guide"
                className="rounded p-1 text-[#94A3B8] hover:bg-[#1B212C] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mb-4 text-xs leading-relaxed text-[#94A3B8]">
              Add FrameForge Studio to your Home Screen for full-screen editing and offline IndexedDB project access.
            </p>
            <ol className="space-y-2.5 text-xs text-[#CBD5E1]">
              <li className="flex items-start gap-2">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-500/15 font-mono text-[11px] font-semibold text-amber-400">
                  1
                </span>
                <span>
                  Tap the <Share className="mx-0.5 inline h-3.5 w-3.5 text-amber-400" /> <strong>Share</strong> button in Safari&apos;s toolbar.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-500/15 font-mono text-[11px] font-semibold text-amber-400">
                  2
                </span>
                <span>
                  Scroll down and select <strong>Add to Home Screen</strong>.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-500/15 font-mono text-[11px] font-semibold text-amber-400">
                  3
                </span>
                <span>
                  Tap <strong>Add</strong> to launch FrameForge like a native app.
                </span>
              </li>
            </ol>
          </div>
        </div>
      )}
    </>
  );
});
PWAInstallButton.displayName = 'PWAInstallButton';
