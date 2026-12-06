/// <reference lib="webworker" />

/**
 * Dedicated non-blocking media worker for FrameForge Studio.
 * Handles MEDIUM-weight tasks off the main UI thread:
 *  - Audio PCM waveform peak extraction & onset beat detection
 *  - OffscreenCanvas thumbnail scaling & JPEG compression
 */

interface AnalyzePcmRequest {
  id: number;
  type: 'analyze_pcm';
  channelData: Float32Array;
  sampleRate: number;
  peakCount: number;
}

interface RenderThumbnailRequest {
  id: number;
  type: 'render_thumbnail';
  bitmap: ImageBitmap;
  targetWidth: number;
  targetHeight: number;
  quality: number;
}

type WorkerRequest = AnalyzePcmRequest | RenderThumbnailRequest;

function computeWaveformAndBeats(
  channelData: Float32Array,
  sampleRate: number,
  peakCount: number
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

  // Spectral-energy onset beat detection (~45ms window)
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

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'analyze_pcm') {
      const result = computeWaveformAndBeats(msg.channelData, msg.sampleRate, msg.peakCount);
      self.postMessage({ id: msg.id, ok: true, result });
      return;
    }

    if (msg.type === 'render_thumbnail') {
      try {
        if (typeof OffscreenCanvas === 'undefined') {
          throw new Error('OffscreenCanvas unavailable in worker');
        }
        const canvas = new OffscreenCanvas(msg.targetWidth, msg.targetHeight);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Could not acquire 2D context on OffscreenCanvas');
        ctx.drawImage(msg.bitmap, 0, 0, msg.targetWidth, msg.targetHeight);
        const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: msg.quality });
        const buffer = await blob.arrayBuffer();
        const dataUrl = `data:image/jpeg;base64,${arrayBufferToBase64(buffer)}`;
        self.postMessage({ id: msg.id, ok: true, result: { dataUrl } });
      } finally {
        msg.bitmap.close();
      }
    }
  } catch (err) {
    self.postMessage({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : 'Worker processing failed',
    });
  }
};
