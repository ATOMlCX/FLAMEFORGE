export type ScopeType = 'waveform' | 'parade' | 'vectorscope' | 'histogram';
export type ScopeLayoutMode = ScopeType | 'dual' | 'quad';
export type ScopeScaleMode = 'ire' | '8bit';
export type ScopeSourceMode = 'processed' | 'original';

export interface FrameScopeAnalysis {
  width: number;
  height: number;
  sampledPixels: number;
  waveformCols: number;
  waveformRows: number;
  waveformGrid: Uint32Array;
  waveformMaxCell: number;

  paradeCols: number;
  paradeRows: number;
  paradeR: Uint32Array;
  paradeG: Uint32Array;
  paradeB: Uint32Array;
  paradeMaxCell: number;

  vectorSize: number;
  vectorGrid: Uint32Array;
  vectorMaxCell: number;
  meanCb: number; // -0.5 .. +0.5
  meanCr: number; // -0.5 .. +0.5
  avgSaturationPct: number; // 0 .. 100

  histR: Uint32Array;
  histG: Uint32Array;
  histB: Uint32Array;
  histLuma: Uint32Array;
  histMaxBin: number;

  avgLuma: number; // 0..255
  avgIre: number; // 0..100
  avgR: number;
  avgG: number;
  avgB: number;
  shadowsPct: number;
  midtonesPct: number;
  highlightsPct: number;
  clipHighPct: number;
  clipLowPct: number;
  clipHighR: number;
  clipHighG: number;
  clipHighB: number;
}

export interface ScopeAnalyzeOptions {
  waveformCols?: number;
  waveformRows?: number;
  paradeCols?: number;
  vectorSize?: number;
  /** Pixel stride for ultra-fast mobile sampling (1 = every pixel, 2 = 1/4 pixels) */
  stride?: number;
}

/**
 * Pure Rec.709 pixel-analysis engine for broadcast Video Scopes.
 * Operates directly on real RGBA ImageData buffers — never simulated or decorative.
 * Works identically on the main thread, inside a Web Worker, and in Node.js unit tests.
 */
export function analyzeFrameForScopes(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options?: ScopeAnalyzeOptions
): FrameScopeAnalysis {
  const waveformCols = Math.max(32, Math.min(256, options?.waveformCols ?? 128));
  const waveformRows = Math.max(32, Math.min(128, options?.waveformRows ?? 64));
  const paradeCols = Math.max(24, Math.min(128, options?.paradeCols ?? 64));
  const paradeRows = waveformRows;
  const vectorSize = Math.max(48, Math.min(160, options?.vectorSize ?? 96));
  const stride = Math.max(1, Math.min(4, options?.stride ?? 1));

  const waveformGrid = new Uint32Array(waveformCols * waveformRows);
  const paradeR = new Uint32Array(paradeCols * paradeRows);
  const paradeG = new Uint32Array(paradeCols * paradeRows);
  const paradeB = new Uint32Array(paradeCols * paradeRows);
  const vectorGrid = new Uint32Array(vectorSize * vectorSize);

  const histR = new Uint32Array(256);
  const histG = new Uint32Array(256);
  const histB = new Uint32Array(256);
  const histLuma = new Uint32Array(256);

  let sampledPixels = 0;
  let sumLuma = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumCb = 0;
  let sumCr = 0;
  let sumSat = 0;

  let shadowsCount = 0;
  let midtonesCount = 0;
  let highlightsCount = 0;
  let clipHighCount = 0;
  let clipLowCount = 0;
  let clipHighRCount = 0;
  let clipHighGCount = 0;
  let clipHighBCount = 0;

  let waveformMaxCell = 1;
  let paradeMaxCell = 1;
  let vectorMaxCell = 1;

  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const maxRowIdx = waveformRows - 1;
  const vecHalf = (vectorSize - 1) / 2;

  for (let y = 0; y < safeH; y += stride) {
    const rowOffset = y * safeW * 4;
    for (let x = 0; x < safeW; x += stride) {
      const idx = rowOffset + x * 4;
      if (idx + 2 >= rgba.length) break;

      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];

      // Rec.709 Luma (0..255)
      const yVal = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const yInt = yVal < 0 ? 0 : yVal > 255 ? 255 : Math.round(yVal);

      // Rec.709 normalized Cb / Cr (-0.5 .. +0.5)
      const rn = r / 255;
      const gn = g / 255;
      const bn = b / 255;
      const cb = -0.114572 * rn - 0.385428 * gn + 0.5 * bn;
      const cr = 0.5 * rn - 0.454153 * gn - 0.045847 * bn;

      sampledPixels += 1;
      sumLuma += yVal;
      sumR += r;
      sumG += g;
      sumB += b;
      sumCb += cb;
      sumCr += cr;
      sumSat += Math.min(1, Math.hypot(cb, cr) * 2.0);

      // Histogram bins
      histR[r] += 1;
      histG[g] += 1;
      histB[b] += 1;
      histLuma[yInt] += 1;

      // Tonal distribution & broadcast clipping
      if (yInt < 64) shadowsCount += 1;
      else if (yInt <= 191) midtonesCount += 1;
      else highlightsCount += 1;

      if (r >= 253) clipHighRCount += 1;
      if (g >= 253) clipHighGCount += 1;
      if (b >= 253) clipHighBCount += 1;
      if (yInt >= 253 || r >= 254 || g >= 254 || b >= 254) clipHighCount += 1;
      if (yInt <= 2 && r <= 3 && g <= 3 && b <= 3) clipLowCount += 1;

      // Waveform bin (X corresponds to horizontal frame position, Y corresponds to Luma)
      const wfX = Math.min(waveformCols - 1, Math.floor((x / safeW) * waveformCols));
      const wfY = Math.min(maxRowIdx, Math.floor((yInt / 255) * maxRowIdx));
      const wfCell = wfY * waveformCols + wfX;
      const wfVal = (waveformGrid[wfCell] += 1);
      if (wfVal > waveformMaxCell) waveformMaxCell = wfVal;

      // RGB Parade bins
      const pX = Math.min(paradeCols - 1, Math.floor((x / safeW) * paradeCols));
      const rRow = Math.min(maxRowIdx, Math.floor((r / 255) * maxRowIdx));
      const gRow = Math.min(maxRowIdx, Math.floor((g / 255) * maxRowIdx));
      const bRow = Math.min(maxRowIdx, Math.floor((b / 255) * maxRowIdx));
      const prVal = (paradeR[rRow * paradeCols + pX] += 1);
      const pgVal = (paradeG[gRow * paradeCols + pX] += 1);
      const pbVal = (paradeB[bRow * paradeCols + pX] += 1);
      if (prVal > paradeMaxCell) paradeMaxCell = prVal;
      if (pgVal > paradeMaxCell) paradeMaxCell = pgVal;
      if (pbVal > paradeMaxCell) paradeMaxCell = pbVal;

      // Vectorscope (Cb horizontal, Cr vertical inverted so +Cr is up)
      const vx = Math.max(0, Math.min(vectorSize - 1, Math.round(vecHalf + cb * (vectorSize - 2))));
      const vy = Math.max(0, Math.min(vectorSize - 1, Math.round(vecHalf - cr * (vectorSize - 2))));
      const vCell = vy * vectorSize + vx;
      const vVal = (vectorGrid[vCell] += 1);
      if (vVal > vectorMaxCell) vectorMaxCell = vVal;
    }
  }

  let histMaxBin = 1;
  for (let i = 0; i < 256; i++) {
    if (histR[i] > histMaxBin) histMaxBin = histR[i];
    if (histG[i] > histMaxBin) histMaxBin = histG[i];
    if (histB[i] > histMaxBin) histMaxBin = histB[i];
    if (histLuma[i] > histMaxBin) histMaxBin = histLuma[i];
  }

  const denom = Math.max(1, sampledPixels);
  const avgLuma = Number((sumLuma / denom).toFixed(1));

  return {
    width: safeW,
    height: safeH,
    sampledPixels,
    waveformCols,
    waveformRows,
    waveformGrid,
    waveformMaxCell,
    paradeCols,
    paradeRows,
    paradeR,
    paradeG,
    paradeB,
    paradeMaxCell,
    vectorSize,
    vectorGrid,
    vectorMaxCell,
    meanCb: Number((sumCb / denom).toFixed(4)),
    meanCr: Number((sumCr / denom).toFixed(4)),
    avgSaturationPct: Number(((sumSat / denom) * 100).toFixed(1)),
    histR,
    histG,
    histB,
    histLuma,
    histMaxBin,
    avgLuma,
    avgIre: Number(((avgLuma / 255) * 100).toFixed(1)),
    avgR: Number((sumR / denom).toFixed(1)),
    avgG: Number((sumG / denom).toFixed(1)),
    avgB: Number((sumB / denom).toFixed(1)),
    shadowsPct: Number(((shadowsCount / denom) * 100).toFixed(1)),
    midtonesPct: Number(((midtonesCount / denom) * 100).toFixed(1)),
    highlightsPct: Number(((highlightsCount / denom) * 100).toFixed(1)),
    clipHighPct: Number(((clipHighCount / denom) * 100).toFixed(2)),
    clipLowPct: Number(((clipLowCount / denom) * 100).toFixed(2)),
    clipHighR: Number(((clipHighRCount / denom) * 100).toFixed(2)),
    clipHighG: Number(((clipHighGCount / denom) * 100).toFixed(2)),
    clipHighB: Number(((clipHighBCount / denom) * 100).toFixed(2)),
  };
}

function drawGraticuleBackground(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  scaleMode: ScopeScaleMode,
  padLeft = 28,
  padRight = 8,
  padTop = 10,
  padBottom = 12
) {
  ctx.fillStyle = '#090b10';
  ctx.fillRect(0, 0, w, h);

  const plotW = w - padLeft - padRight;
  const plotH = h - padTop - padBottom;

  const ticks =
    scaleMode === 'ire'
      ? [
          { frac: 1.0, label: '100', warn: true },
          { frac: 0.75, label: '75', warn: false },
          { frac: 0.5, label: '50', warn: false },
          { frac: 0.25, label: '25', warn: false },
          { frac: 0.0, label: '0', warn: false },
        ]
      : [
          { frac: 1.0, label: '255', warn: true },
          { frac: 0.75, label: '192', warn: false },
          { frac: 0.5, label: '128', warn: false },
          { frac: 0.25, label: '64', warn: false },
          { frac: 0.0, label: '0', warn: false },
        ];

  ctx.font = '500 9px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';

  for (const t of ticks) {
    const y = padTop + (1 - t.frac) * plotH;
    ctx.strokeStyle = t.warn ? 'rgba(244, 63, 94, 0.35)' : 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padLeft, Math.round(y) + 0.5);
    ctx.lineTo(padLeft + plotW, Math.round(y) + 0.5);
    ctx.stroke();

    ctx.fillStyle = t.warn ? 'rgba(251, 113, 133, 0.85)' : 'rgba(148, 163, 184, 0.65)';
    ctx.fillText(t.label, padLeft - 4, y);
  }

  return { padLeft, padTop, plotW, plotH };
}

/**
 * Renders Rec.709 Luma Waveform trace onto a target canvas.
 */
export function renderWaveformToCanvas(
  canvas: HTMLCanvasElement,
  analysis: FrameScopeAnalysis,
  scaleMode: ScopeScaleMode = 'ire'
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const { padLeft, padTop, plotW, plotH } = drawGraticuleBackground(ctx, w, h, scaleMode);

  const cols = analysis.waveformCols;
  const rows = analysis.waveformRows;
  const cellW = Math.max(1, plotW / cols);
  const cellH = Math.max(1, plotH / rows);
  const logMax = Math.log1p(analysis.waveformMaxCell);

  for (let row = 0; row < rows; row++) {
    const yPos = padTop + plotH - ((row + 1) / rows) * plotH;
    const isHighlightClip = row >= rows - 2;
    for (let col = 0; col < cols; col++) {
      const count = analysis.waveformGrid[row * cols + col];
      if (count === 0) continue;
      const intensity = Math.min(1, Math.log1p(count * 3.5) / Math.max(0.5, logMax));
      if (isHighlightClip) {
        ctx.fillStyle = `rgba(251, 113, 133, ${(0.28 + intensity * 0.72).toFixed(2)})`;
      } else {
        ctx.fillStyle = `rgba(52, 211, 153, ${(0.18 + intensity * 0.82).toFixed(2)})`;
      }
      ctx.fillRect(padLeft + col * cellW, yPos, Math.ceil(cellW), Math.ceil(cellH));
    }
  }
}

/**
 * Renders separated Red, Green, and Blue Parade traces onto a target canvas.
 */
export function renderRgbParadeToCanvas(
  canvas: HTMLCanvasElement,
  analysis: FrameScopeAnalysis,
  scaleMode: ScopeScaleMode = 'ire'
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const { padLeft, padTop, plotW, plotH } = drawGraticuleBackground(ctx, w, h, scaleMode);

  const gap = 4;
  const segW = (plotW - gap * 2) / 3;
  const cols = analysis.paradeCols;
  const rows = analysis.paradeRows;
  const cellW = Math.max(1, segW / cols);
  const cellH = Math.max(1, plotH / rows);
  const logMax = Math.log1p(analysis.paradeMaxCell);

  const channels: Array<{
    grid: Uint32Array;
    offsetX: number;
    rgb: [number, number, number];
    label: string;
  }> = [
    { grid: analysis.paradeR, offsetX: padLeft, rgb: [248, 113, 113], label: 'R' },
    { grid: analysis.paradeG, offsetX: padLeft + segW + gap, rgb: [74, 222, 128], label: 'G' },
    { grid: analysis.paradeB, offsetX: padLeft + (segW + gap) * 2, rgb: [96, 165, 250], label: 'B' },
  ];

  // Subtle vertical separators between R / G / B lanes
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 3; i++) {
    const sx = padLeft + i * segW + (i - 0.5) * gap;
    ctx.beginPath();
    ctx.moveTo(Math.round(sx) + 0.5, padTop);
    ctx.lineTo(Math.round(sx) + 0.5, padTop + plotH);
    ctx.stroke();
  }

  for (const ch of channels) {
    const [cr, cg, cb] = ch.rgb;
    for (let row = 0; row < rows; row++) {
      const yPos = padTop + plotH - ((row + 1) / rows) * plotH;
      for (let col = 0; col < cols; col++) {
        const count = ch.grid[row * cols + col];
        if (count === 0) continue;
        const intensity = Math.min(1, Math.log1p(count * 3.5) / Math.max(0.5, logMax));
        ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${(0.2 + intensity * 0.8).toFixed(2)})`;
        ctx.fillRect(ch.offsetX + col * cellW, yPos, Math.ceil(cellW), Math.ceil(cellH));
      }
    }
    ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, 0.85)`;
    ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.fillText(ch.label, ch.offsetX + 3, padTop + 8);
  }
}

/**
 * Exact Rec.709 75% chrominance target coordinates (Cb, Cr) for primary/secondary colour bars.
 */
const REC709_VECTOR_TARGETS: Array<{ label: string; cb: number; cr: number; color: string }> = [
  { label: 'R', cb: -0.086, cr: 0.375, color: '#f87171' },
  { label: 'Mg', cb: 0.289, cr: 0.341, color: '#e879f9' },
  { label: 'B', cb: 0.375, cr: -0.034, color: '#60a5fa' },
  { label: 'Cy', cb: 0.086, cr: -0.375, color: '#22d3ee' },
  { label: 'G', cb: -0.289, cr: -0.341, color: '#4ade80' },
  { label: 'Yl', cb: -0.375, cr: 0.034, color: '#facc15' },
];

/**
 * Renders Rec.709 Chrominance Vectorscope with skin-tone I-line and 75% broadcast colour targets.
 */
export function renderVectorscopeToCanvas(
  canvas: HTMLCanvasElement,
  analysis: FrameScopeAnalysis
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;

  ctx.fillStyle = '#090b10';
  ctx.fillRect(0, 0, w, h);

  const cx = w / 2;
  const cy = h / 2;
  const radius = Math.max(24, Math.min(w, h) * 0.44);

  // Concentric graticule rings (25%, 50%, 75%, 100%)
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 1;
  for (const frac of [0.25, 0.5, 0.75, 1.0]) {
    ctx.beginPath();
    ctx.arc(cx, cy, radius * frac, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Crosshair axes (Cb horizontal, Cr vertical)
  ctx.beginPath();
  ctx.moveTo(cx - radius, cy);
  ctx.lineTo(cx + radius, cy);
  ctx.moveTo(cx, cy - radius);
  ctx.lineTo(cx, cy + radius);
  ctx.stroke();

  // Skin-tone I-line (standard broadcast flesh-tone axis ~123 deg in Cb/Cr plane)
  const skinRad = (123 * Math.PI) / 180;
  ctx.save();
  ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)';
  ctx.setLineDash([3, 3]);
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(skinRad) * radius, cy - Math.sin(skinRad) * radius);
  ctx.stroke();
  ctx.restore();

  // 75% Rec.709 colour target boxes
  ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const t of REC709_VECTOR_TARGETS) {
    const tx = cx + t.cb * 2 * radius;
    const ty = cy - t.cr * 2 * radius;
    ctx.strokeStyle = t.color;
    ctx.lineWidth = 1;
    ctx.strokeRect(tx - 4, ty - 4, 8, 8);
    ctx.fillStyle = t.color;
    ctx.fillText(t.label, tx + (t.cb >= 0 ? 11 : -11), ty);
  }

  // Plot actual Cb/Cr chrominance cloud colored by each cell's true YCbCr->RGB chromaticity
  const size = analysis.vectorSize;
  const half = (size - 1) / 2;
  const logMax = Math.log1p(analysis.vectorMaxCell);
  const dotSize = Math.max(1.5, (radius * 2) / size);

  for (let vy = 0; vy < size; vy++) {
    for (let vx = 0; vx < size; vx++) {
      const count = analysis.vectorGrid[vy * size + vx];
      if (count === 0) continue;
      const cb = (vx - half) / (size - 2);
      const cr = (half - vy) / (size - 2);
      const px = cx + cb * 2 * radius;
      const py = cy - cr * 2 * radius;

      // Convert chromaticity (fixed mid-luma 0.65) back to RGB so trace matches true colour
      const rr = Math.max(0, Math.min(255, Math.round((0.65 + 1.5748 * cr) * 255)));
      const gg = Math.max(0, Math.min(255, Math.round((0.65 - 0.1873 * cb - 0.4681 * cr) * 255)));
      const bb = Math.max(0, Math.min(255, Math.round((0.65 + 1.8556 * cb) * 255)));

      const intensity = Math.min(1, Math.log1p(count * 4) / Math.max(0.5, logMax));
      ctx.fillStyle = `rgba(${rr}, ${gg}, ${bb}, ${(0.25 + intensity * 0.75).toFixed(2)})`;
      ctx.fillRect(px - dotSize / 2, py - dotSize / 2, Math.ceil(dotSize), Math.ceil(dotSize));
    }
  }
}

/**
 * Renders RGB + Luma Histogram with Shadows/Midtones/Highlights zone dividers and clipping indicators.
 */
export function renderHistogramToCanvas(
  canvas: HTMLCanvasElement,
  analysis: FrameScopeAnalysis
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const padX = 8;
  const padTop = 10;
  const padBottom = 16;
  const plotW = w - padX * 2;
  const plotH = h - padTop - padBottom;

  ctx.fillStyle = '#090b10';
  ctx.fillRect(0, 0, w, h);

  // Tonal zone dividers (Shadows | Midtones | Highlights at 64 and 192)
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 1;
  for (const frac of [0.25, 0.5, 0.75]) {
    const x = Math.round(padX + frac * plotW) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, padTop);
    ctx.lineTo(x, padTop + plotH);
    ctx.stroke();
  }

  // Soft-log normalization prevents single huge black/white spikes from flattening midtones
  const logMax = Math.log1p(analysis.histMaxBin);
  const drawChannelFill = (bins: Uint32Array, fill: string, stroke: string) => {
    ctx.beginPath();
    ctx.moveTo(padX, padTop + plotH);
    for (let i = 0; i < 256; i++) {
      const x = padX + (i / 255) * plotW;
      const norm = Math.log1p(bins[i]) / Math.max(0.5, logMax);
      const y = padTop + plotH - norm * plotH;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(padX + plotW, padTop + plotH);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  };

  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  drawChannelFill(analysis.histR, 'rgba(239, 68, 68, 0.32)', 'rgba(248, 113, 113, 0.75)');
  drawChannelFill(analysis.histG, 'rgba(34, 197, 94, 0.30)', 'rgba(74, 222, 128, 0.75)');
  drawChannelFill(analysis.histB, 'rgba(59, 130, 246, 0.32)', 'rgba(96, 165, 250, 0.75)');
  ctx.restore();

  // Crisp Rec.709 Luma outline on top
  ctx.beginPath();
  for (let i = 0; i < 256; i++) {
    const x = padX + (i / 255) * plotW;
    const norm = Math.log1p(analysis.histLuma[i]) / Math.max(0.5, logMax);
    const y = padTop + plotH - norm * plotH;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = 'rgba(248, 250, 252, 0.85)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Clipping warning bars on far left (crushed blacks) and far right (clipped whites)
  if (analysis.clipLowPct > 0.5) {
    ctx.fillStyle = 'rgba(56, 189, 248, 0.85)';
    ctx.fillRect(padX, padTop, 2.5, plotH);
  }
  if (analysis.clipHighPct > 0.5) {
    ctx.fillStyle = 'rgba(244, 63, 94, 0.9)';
    ctx.fillRect(padX + plotW - 2.5, padTop, 2.5, plotH);
  }

  // Bottom labels
  ctx.font = '500 9px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.7)';
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'left';
  ctx.fillText(`SHD ${analysis.shadowsPct.toFixed(0)}%`, padX, h - 2);
  ctx.textAlign = 'center';
  ctx.fillText(`MID ${analysis.midtonesPct.toFixed(0)}%`, w / 2, h - 2);
  ctx.textAlign = 'right';
  ctx.fillText(`HI ${analysis.highlightsPct.toFixed(0)}%`, w - padX, h - 2);
}
