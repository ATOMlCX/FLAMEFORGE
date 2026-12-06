/**
 * Managed Web Worker client for non-blocking MEDIUM media tasks
 * (audio waveform/beat extraction and OffscreenCanvas thumbnail encoding).
 * Gracefully falls back to main-thread async execution if Worker or OffscreenCanvas
 * is unsupported, and cleans up idle workers cleanly.
 */

interface PendingTask {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

let workerInstance: Worker | null = null;
let nextRequestId = 1;
const pending = new Map<number, PendingTask>();

function getOrCreateWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (workerInstance) return workerInstance;
  try {
    workerInstance = new Worker(new URL('./mediaWorker.ts', import.meta.url), { type: 'module' });
    workerInstance.onmessage = (event: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
      const { id, ok, result, error } = event.data;
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      clearTimeout(entry.timer);
      if (ok) {
        entry.resolve(result);
      } else {
        entry.reject(new Error(error || 'Media worker task failed'));
      }
    };
    workerInstance.onerror = () => {
      disposeMediaWorker();
    };
    return workerInstance;
  } catch {
    workerInstance = null;
    return null;
  }
}

export function disposeMediaWorker(): void {
  if (workerInstance) {
    try {
      workerInstance.terminate();
    } catch {
      // Ignore termination errors
    }
    workerInstance = null;
  }
  for (const [, entry] of pending) {
    clearTimeout(entry.timer);
    entry.reject(new Error('Media worker terminated'));
  }
  pending.clear();
}

export function computeWaveformAndBeatsSync(
  channelData: Float32Array,
  sampleRate: number,
  peakCount = 160
): { waveform: number[]; beatMarkers: number[] } {
  const safePeakCount = Math.max(16, Math.min(512, peakCount));
  const samplesPerPeak = Math.max(1, Math.floor(channelData.length / safePeakCount));
  const waveform: number[] = [];
  let maxPeak = 0.0001;

  for (let i = 0; i < safePeakCount; i++) {
    const start = i * samplesPerPeak;
    const end = Math.min(channelData.length, start + samplesPerPeak);
    let peak = 0;
    for (let j = start; j < end; j += 4) {
      const abs = Math.abs(channelData[j]);
      if (abs > peak) peak = abs;
    }
    waveform.push(peak);
    if (peak > maxPeak) maxPeak = peak;
  }
  const normalizedWaveform = waveform.map((v) => Number((v / maxPeak).toFixed(3)));

  const hopSize = Math.max(256, Math.floor(sampleRate * 0.045));
  const energies: number[] = [];
  for (let i = 0; i + hopSize < channelData.length; i += hopSize) {
    let sumSq = 0;
    for (let j = 0; j < hopSize; j += 2) {
      const s = channelData[i + j];
      sumSq += s * s;
    }
    energies.push(Math.sqrt(sumSq / (hopSize / 2)));
  }

  const beatMarkers: number[] = [];
  const localWindow = 12;
  const minBeatGapSec = 0.34;
  let lastBeatTime = -1;

  for (let i = 1; i < energies.length - 1; i++) {
    const start = Math.max(0, i - localWindow);
    const end = Math.min(energies.length, i + localWindow);
    let avg = 0;
    for (let k = start; k < end; k++) avg += energies[k];
    avg /= Math.max(1, end - start);

    const current = energies[i];
    const isLocalMax = current > energies[i - 1] && current >= energies[i + 1];
    const timeSec = (i * hopSize) / sampleRate;

    if (
      isLocalMax &&
      current > avg * 1.38 &&
      current > 0.05 &&
      timeSec - lastBeatTime >= minBeatGapSec
    ) {
      beatMarkers.push(Number(timeSec.toFixed(3)));
      lastBeatTime = timeSec;
    }
  }

  return { waveform: normalizedWaveform, beatMarkers };
}

export async function analyzePcmOffMainThread(
  channelData: Float32Array,
  sampleRate: number,
  peakCount = 160
): Promise<{ waveform: number[]; beatMarkers: number[]; ranInWorker: boolean }> {
  const worker = getOrCreateWorker();
  if (!worker) {
    const res = computeWaveformAndBeatsSync(channelData, sampleRate, peakCount);
    return { ...res, ranInWorker: false };
  }

  // Copy slice so transferring the underlying buffer never detaches an AudioBuffer channel
  const copy = new Float32Array(channelData.length);
  copy.set(channelData);

  const id = nextRequestId++;
  try {
    const result = (await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Audio worker timed out'));
      }, 15_000);
      pending.set(id, { resolve, reject, timer });
      worker.postMessage(
        {
          id,
          type: 'analyze_pcm',
          channelData: copy,
          sampleRate,
          peakCount,
        },
        [copy.buffer]
      );
    })) as { waveform: number[]; beatMarkers: number[] };

    return { ...result, ranInWorker: true };
  } catch {
    const fallback = computeWaveformAndBeatsSync(channelData, sampleRate, peakCount);
    return { ...fallback, ranInWorker: false };
  }
}

export async function renderThumbnailOffMainThread(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  targetWidth = 240,
  targetHeight = 136,
  quality = 0.72
): Promise<{ dataUrl: string; ranInWorker: boolean }> {
  const worker = getOrCreateWorker();
  if (
    worker &&
    typeof OffscreenCanvas !== 'undefined' &&
    typeof createImageBitmap === 'function'
  ) {
    try {
      const bitmap = await createImageBitmap(source);
      const id = nextRequestId++;
      const res = (await new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('Thumbnail worker timed out'));
        }, 8_000);
        pending.set(id, { resolve, reject, timer });
        worker.postMessage(
          {
            id,
            type: 'render_thumbnail',
            bitmap,
            targetWidth,
            targetHeight,
            quality,
          },
          [bitmap]
        );
      })) as { dataUrl: string };
      return { dataUrl: res.dataUrl, ranInWorker: true };
    } catch {
      // Fallback below
    }
  }

  // Main-thread fallback
  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  ctx?.drawImage(source, 0, 0, targetWidth, targetHeight);
  return {
    dataUrl: canvas.toDataURL('image/jpeg', quality),
    ranInWorker: false,
  };
}
