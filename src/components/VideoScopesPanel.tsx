import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Maximize2,
  Minimize2,
  X,
} from 'lucide-react';
import {
  renderHistogramToCanvas,
  renderRgbParadeToCanvas,
  renderVectorscopeToCanvas,
  renderWaveformToCanvas,
  type FrameScopeAnalysis,
  type ScopeLayoutMode,
  type ScopeScaleMode,
  type ScopeSourceMode,
  type ScopeType,
} from '../engine/videoScopes';
import { ScopeAnalysisRunner } from '../engine/scopesWorker';
import type { DeviceTier } from '../types/hybrid';

interface VideoScopesPanelProps {
  /** Returns a downsampled RGBA ImageData of the current viewport frame in Processed or Original mode */
  captureFrameData: (sourceMode: ScopeSourceMode, maxWidth: number, maxHeight: number) => ImageData | null;
  /** Incrementing frame revision counter updated whenever the viewport draws a new frame */
  frameRevision: number;
  deviceTier: DeviceTier;
  isMobile: boolean;
  onClose: () => void;
}

type ScopeSizePreset = 'compact' | 'standard' | 'tall';

const SCOPE_LABELS: Array<{ id: ScopeLayoutMode; label: string; short: string; desktopOnly?: boolean }> = [
  { id: 'waveform', label: 'Waveform', short: 'WFM' },
  { id: 'parade', label: 'RGB Parade', short: 'RGB' },
  { id: 'vectorscope', label: 'Vectorscope', short: 'VEC' },
  { id: 'histogram', label: 'Histogram', short: 'HIST' },
  { id: 'dual', label: '2-Up', short: '2-UP', desktopOnly: true },
  { id: 'quad', label: 'Quad', short: 'QUAD', desktopOnly: true },
];

export const VideoScopesPanel: React.FC<VideoScopesPanelProps> = ({
  captureFrameData,
  frameRevision,
  deviceTier,
  isMobile,
  onClose,
}) => {
  const [layout, setLayout] = useState<ScopeLayoutMode>(isMobile ? 'waveform' : 'dual');
  const [scaleMode, setScaleMode] = useState<ScopeScaleMode>('ire');
  const [sourceMode, setSourceMode] = useState<ScopeSourceMode>('processed');
  const [sizePreset, setSizePreset] = useState<ScopeSizePreset>(isMobile ? 'compact' : 'standard');
  const [enabled, setEnabled] = useState(true);
  const [collapsed, setCollapsed] = useState(false);
  const [analysis, setAnalysis] = useState<FrameScopeAnalysis | null>(null);

  const runnerRef = useRef<ScopeAnalysisRunner | null>(null);
  const lastRunTimeRef = useRef<number>(0);
  const lastAnalyzedSignatureRef = useRef<string>('');
  const pendingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const wfCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const paradeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const vecCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const histCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // If switching to mobile viewport, fall back from desktop-only multi-scope views
  useEffect(() => {
    if (isMobile && (layout === 'dual' || layout === 'quad')) {
      setLayout('waveform');
    }
  }, [isMobile, layout]);

  useEffect(() => {
    const runner = new ScopeAnalysisRunner();
    runnerRef.current = runner;
    return () => {
      if (pendingTimerRef.current) clearTimeout(pendingTimerRef.current);
      runner.dispose();
      runnerRef.current = null;
    };
  }, []);

  const runAnalysis = useCallback(async () => {
    if (!enabled || collapsed) return;
    const runner = runnerRef.current;
    if (!runner || runner.isBusy) return;

    const sampleW = isMobile || deviceTier === 'LOW' ? 160 : 240;
    const sampleH = isMobile || deviceTier === 'LOW' ? 90 : 135;
    const imgData = captureFrameData(sourceMode, sampleW, sampleH);
    if (!imgData) return;

    lastRunTimeRef.current = performance.now();
    const res = await runner.analyze(imgData, {
      waveformCols: isMobile || deviceTier === 'LOW' ? 96 : 128,
      waveformRows: 64,
      paradeCols: isMobile || deviceTier === 'LOW' ? 48 : 64,
      vectorSize: isMobile || deviceTier === 'LOW' ? 72 : 96,
      stride: deviceTier === 'LOW' ? 2 : 1,
    });
    setAnalysis(res);
  }, [captureFrameData, collapsed, deviceTier, enabled, isMobile, sourceMode]);

  // Throttled frame-revision trigger so scopes track scrubbing, playback, and colour grading smoothly
  useEffect(() => {
    if (!enabled || collapsed) return;
    const sig = `${frameRevision}:${sourceMode}:${layout}`;
    if (sig === lastAnalyzedSignatureRef.current) return;
    lastAnalyzedSignatureRef.current = sig;

    const minIntervalMs = deviceTier === 'LOW' || isMobile ? 110 : 50;
    const elapsed = performance.now() - lastRunTimeRef.current;
    if (pendingTimerRef.current) {
      clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }

    if (elapsed >= minIntervalMs) {
      void runAnalysis();
    } else {
      pendingTimerRef.current = setTimeout(() => {
        pendingTimerRef.current = null;
        void runAnalysis();
      }, minIntervalMs - elapsed);
    }
  }, [collapsed, deviceTier, enabled, frameRevision, isMobile, layout, runAnalysis, sourceMode]);

  // Paint active canvases whenever analysis or scale/layout changes
  useEffect(() => {
    if (!analysis || collapsed) return;
    if (wfCanvasRef.current) {
      renderWaveformToCanvas(wfCanvasRef.current, analysis, scaleMode);
    }
    if (paradeCanvasRef.current) {
      renderRgbParadeToCanvas(paradeCanvasRef.current, analysis, scaleMode);
    }
    if (vecCanvasRef.current) {
      renderVectorscopeToCanvas(vecCanvasRef.current, analysis);
    }
    if (histCanvasRef.current) {
      renderHistogramToCanvas(histCanvasRef.current, analysis);
    }
  }, [analysis, collapsed, layout, scaleMode, sizePreset]);

  const canvasHeight =
    sizePreset === 'compact' ? 112 : sizePreset === 'tall' ? 204 : 148;

  const activeScopes: ScopeType[] =
    layout === 'dual'
      ? ['waveform', 'vectorscope']
      : layout === 'quad'
        ? ['waveform', 'parade', 'vectorscope', 'histogram']
        : [layout];

  const cycleSize = () => {
    setSizePreset((prev) =>
      prev === 'compact' ? 'standard' : prev === 'standard' ? 'tall' : 'compact'
    );
  };

  return (
    <section
      aria-label="Video Scopes"
      data-testid="video-scopes-panel"
      className="w-full shrink-0 border-t border-white/10 bg-[#0d1017] text-zinc-100 select-none"
    >
      {/* Compact Broadcast Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 border-b border-white/[0.06] bg-[#11151f]">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="flex items-center gap-1 text-[11px] font-semibold text-zinc-200 hover:text-white transition-colors"
            title={collapsed ? 'Expand Video Scopes' : 'Collapse Video Scopes'}
          >
            <Activity className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>Scopes</span>
            {collapsed ? <ChevronUp className="w-3 h-3 text-zinc-400" /> : <ChevronDown className="w-3 h-3 text-zinc-400" />}
          </button>

          {!collapsed && (
            <div className="flex items-center border border-white/10 rounded overflow-hidden ml-1">
              {SCOPE_LABELS.filter((item) => !isMobile || !item.desktopOnly).map((item) => {
                const active = layout === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`scope-tab-${item.id}`}
                    onClick={() => setLayout(item.id)}
                    className={`px-2 py-0.5 text-[10px] font-medium transition-colors ${
                      active
                        ? 'bg-emerald-500/20 text-emerald-200'
                        : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]'
                    }`}
                  >
                    {isMobile ? item.short : item.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {!collapsed && (
            <>
              {/* Processed vs Original View */}
              <div className="flex items-center border border-white/10 rounded overflow-hidden">
                <button
                  type="button"
                  data-testid="scope-source-processed"
                  onClick={() => setSourceMode('processed')}
                  className={`px-1.5 py-0.5 text-[10px] transition-colors ${
                    sourceMode === 'processed'
                      ? 'bg-sky-500/20 text-sky-200'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                  title="Analyze final graded & effected frame"
                >
                  Graded
                </button>
                <button
                  type="button"
                  data-testid="scope-source-original"
                  onClick={() => setSourceMode('original')}
                  className={`px-1.5 py-0.5 text-[10px] transition-colors ${
                    sourceMode === 'original'
                      ? 'bg-amber-500/20 text-amber-200'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                  title="Analyze ungraded original source frame"
                >
                  Original
                </button>
              </div>

              {/* Scale Mode (IRE vs 0-255) */}
              {(activeScopes.includes('waveform') || activeScopes.includes('parade')) && (
                <button
                  type="button"
                  onClick={() => setScaleMode((m) => (m === 'ire' ? '8bit' : 'ire'))}
                  className="px-1.5 py-0.5 text-[10px] font-mono text-zinc-300 border border-white/10 rounded hover:bg-white/[0.06]"
                  title="Toggle 0-100 IRE vs 0-255 8-bit scale"
                >
                  {scaleMode === 'ire' ? 'IRE' : '0-255'}
                </button>
              )}

              {/* Size selector */}
              <button
                type="button"
                onClick={cycleSize}
                className="p-1 text-zinc-400 hover:text-white border border-white/10 rounded hover:bg-white/[0.06]"
                title={`Scope height: ${sizePreset} (click to resize)`}
              >
                {sizePreset === 'tall' ? (
                  <Minimize2 className="w-3 h-3" />
                ) : (
                  <Maximize2 className="w-3 h-3" />
                )}
              </button>

              {/* Live Enable/Disable */}
              <button
                type="button"
                onClick={() => setEnabled((v) => !v)}
                className={`p-1 border rounded transition-colors ${
                  enabled
                    ? 'border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/10'
                    : 'border-white/10 text-zinc-500 hover:text-zinc-300'
                }`}
                title={enabled ? 'Pause live scope updates' : 'Resume live scope updates'}
              >
                {enabled ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
              </button>
            </>
          )}

          <button
            type="button"
            onClick={onClose}
            className="p-1 text-zinc-400 hover:text-white rounded hover:bg-white/[0.06]"
            title="Close Video Scopes"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Scope Canvases + Broadcast Numeric Telemetry */}
      {!collapsed && (
        <div className="px-2.5 py-2 space-y-1.5">
          <div
            className={`grid gap-2 ${
              layout === 'quad'
                ? 'grid-cols-2 lg:grid-cols-4'
                : layout === 'dual'
                  ? 'grid-cols-2'
                  : 'grid-cols-1'
            }`}
          >
            {activeScopes.map((scope) => (
              <div
                key={scope}
                className="relative rounded border border-white/10 bg-[#090b10] overflow-hidden"
              >
                <div className="flex items-center justify-between gap-1.5 px-2 py-1 border-b border-white/[0.06] bg-white/[0.02] text-[10px]">
                  <span className="font-medium text-zinc-300 uppercase tracking-wider truncate">
                    {layout === 'quad'
                      ? scope === 'waveform'
                        ? 'Waveform'
                        : scope === 'parade'
                          ? 'RGB Parade'
                          : scope === 'vectorscope'
                            ? 'Vectorscope'
                            : 'Histogram'
                      : scope === 'waveform'
                        ? 'Luma Waveform (Rec.709)'
                        : scope === 'parade'
                          ? 'RGB Parade'
                          : scope === 'vectorscope'
                            ? 'Vectorscope (Cb/Cr)'
                            : 'RGB / Luma Histogram'}
                  </span>
                  {scope === 'parade' && analysis && (
                    <span className="font-mono tabular-nums text-[9px] text-zinc-400 whitespace-nowrap shrink-0">
                      <span className="text-red-400">{Math.round(analysis.avgR)}</span> /{' '}
                      <span className="text-emerald-400">{Math.round(analysis.avgG)}</span> /{' '}
                      <span className="text-blue-400">{Math.round(analysis.avgB)}</span>
                    </span>
                  )}
                  {scope === 'vectorscope' && analysis && (
                    <span className="font-mono tabular-nums text-[9px] text-amber-300 whitespace-nowrap shrink-0">
                      Sat {analysis.avgSaturationPct.toFixed(0)}%
                    </span>
                  )}
                  {scope === 'waveform' && analysis && (
                    <span className="font-mono tabular-nums text-[9px] text-emerald-300 whitespace-nowrap shrink-0">
                      Avg {scaleMode === 'ire' ? `${analysis.avgIre.toFixed(1)} IRE` : `${Math.round(analysis.avgLuma)}`}
                    </span>
                  )}
                  {scope === 'histogram' && analysis && (
                    <span className="font-mono tabular-nums text-[9px] text-zinc-400 whitespace-nowrap shrink-0">
                      Clip {analysis.clipHighPct.toFixed(1)}%
                    </span>
                  )}
                </div>

                <div className="w-full flex items-center justify-center bg-[#090b10]">
                  {scope === 'waveform' && (
                    <canvas
                      ref={wfCanvasRef}
                      width={340}
                      height={canvasHeight}
                      data-testid="scope-canvas-waveform"
                      className="w-full block"
                      style={{ height: `${canvasHeight}px` }}
                    />
                  )}
                  {scope === 'parade' && (
                    <canvas
                      ref={paradeCanvasRef}
                      width={340}
                      height={canvasHeight}
                      data-testid="scope-canvas-parade"
                      className="w-full block"
                      style={{ height: `${canvasHeight}px` }}
                    />
                  )}
                  {scope === 'vectorscope' && (
                    <canvas
                      ref={vecCanvasRef}
                      width={canvasHeight + 48}
                      height={canvasHeight}
                      data-testid="scope-canvas-vectorscope"
                      className="block mx-auto"
                      style={{ height: `${canvasHeight}px`, width: `${canvasHeight + 48}px` }}
                    />
                  )}
                  {scope === 'histogram' && (
                    <canvas
                      ref={histCanvasRef}
                      width={340}
                      height={canvasHeight}
                      data-testid="scope-canvas-histogram"
                      className="w-full block"
                      style={{ height: `${canvasHeight}px` }}
                    />
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Numeric Broadcast Readout Strip */}
          {analysis && (
            <div
              data-testid="scopes-metrics-strip"
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[10px] font-mono tabular-nums text-zinc-400 pt-0.5"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                <span>
                  LUMA <strong className="text-zinc-200">{analysis.avgIre.toFixed(1)} IRE</strong>
                </span>
                <span>
                  SAT <strong className="text-zinc-200">{analysis.avgSaturationPct.toFixed(1)}%</strong>
                </span>
                <span>
                  SHD/MID/HI{' '}
                  <strong className="text-zinc-200">
                    {analysis.shadowsPct.toFixed(0)}/{analysis.midtonesPct.toFixed(0)}/{analysis.highlightsPct.toFixed(0)}%
                  </strong>
                </span>
              </div>
              <div className="flex items-center gap-3">
                <span className={analysis.clipHighPct > 1 ? 'text-rose-400 font-semibold' : 'text-zinc-400'}>
                  HI-CLIP {analysis.clipHighPct.toFixed(1)}%
                </span>
                <span className={analysis.clipLowPct > 5 ? 'text-sky-400 font-semibold' : 'text-zinc-400'}>
                  LO-CLIP {analysis.clipLowPct.toFixed(1)}%
                </span>
                <span className="text-zinc-500">
                  {sourceMode === 'original' ? 'ORIG' : 'GRADED'} · {analysis.width}×{analysis.height}
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
