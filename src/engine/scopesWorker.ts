import { analyzeFrameForScopes, type FrameScopeAnalysis, type ScopeAnalyzeOptions } from './videoScopes';

interface ScopeWorkerRequest {
  id: number;
  buffer: ArrayBuffer;
  width: number;
  height: number;
  options?: ScopeAnalyzeOptions;
}

interface ScopeWorkerResponse {
  id: number;
  analysis: FrameScopeAnalysis;
}

// Worker runtime handler when loaded via `new Worker(new URL('./scopesWorker.ts', import.meta.url), { type: 'module' })`
const workerSelf = globalThis as unknown as {
  onmessage?: ((ev: MessageEvent<ScopeWorkerRequest>) => void) | null;
  postMessage?: (message: ScopeWorkerResponse, transfer?: Transferable[]) => void;
  document?: unknown;
};

if (typeof workerSelf.document === 'undefined' && typeof workerSelf.postMessage === 'function') {
  workerSelf.onmessage = (ev: MessageEvent<ScopeWorkerRequest>) => {
    const { id, buffer, width, height, options } = ev.data;
    const rgba = new Uint8ClampedArray(buffer);
    const analysis = analyzeFrameForScopes(rgba, width, height, options);
    const transfer: Transferable[] = [
      analysis.waveformGrid.buffer,
      analysis.paradeR.buffer,
      analysis.paradeG.buffer,
      analysis.paradeB.buffer,
      analysis.vectorGrid.buffer,
      analysis.histR.buffer,
      analysis.histG.buffer,
      analysis.histB.buffer,
      analysis.histLuma.buffer,
    ];
    workerSelf.postMessage?.({ id, analysis }, transfer);
  };
}

/**
 * Resilient Video Scopes analyzer client:
 * Offloads pixel histogram/waveform/parade/vectorscope math onto a dedicated Web Worker
 * using zero-copy ArrayBuffer transfer when supported, with seamless main-thread fallback.
 */
export class ScopeAnalysisRunner {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, (result: FrameScopeAnalysis) => void>();
  private inFlight = false;

  constructor() {
    if (typeof window !== 'undefined' && typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(new URL('./scopesWorker.ts', import.meta.url), {
          type: 'module',
        });
        this.worker.onmessage = (ev: MessageEvent<ScopeWorkerResponse>) => {
          const resolve = this.pending.get(ev.data.id);
          this.pending.delete(ev.data.id);
          this.inFlight = this.pending.size > 0;
          resolve?.(ev.data.analysis);
        };
        this.worker.onerror = () => {
          this.disposeWorker();
        };
      } catch {
        this.worker = null;
      }
    }
  }

  get isBusy(): boolean {
    return this.inFlight;
  }

  async analyze(
    imageData: ImageData,
    options?: ScopeAnalyzeOptions
  ): Promise<FrameScopeAnalysis> {
    if (!this.worker) {
      return analyzeFrameForScopes(imageData.data, imageData.width, imageData.height, options);
    }

    const id = this.nextId++;
    this.inFlight = true;
    // Copy into transferable buffer so the caller's ImageData remains intact
    const copy = new Uint8ClampedArray(imageData.data);
    const buffer = copy.buffer;

    return await new Promise<FrameScopeAnalysis>((resolve) => {
      const safetyTimer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          this.inFlight = this.pending.size > 0;
          resolve(analyzeFrameForScopes(imageData.data, imageData.width, imageData.height, options));
        }
      }, 350);

      this.pending.set(id, (result) => {
        clearTimeout(safetyTimer);
        resolve(result);
      });

      try {
        this.worker?.postMessage(
          {
            id,
            buffer,
            width: imageData.width,
            height: imageData.height,
            options,
          } satisfies ScopeWorkerRequest,
          [buffer]
        );
      } catch {
        clearTimeout(safetyTimer);
        this.pending.delete(id);
        this.inFlight = this.pending.size > 0;
        resolve(analyzeFrameForScopes(imageData.data, imageData.width, imageData.height, options));
      }
    });
  }

  private disposeWorker() {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.inFlight = false;
  }

  dispose() {
    this.disposeWorker();
    this.pending.clear();
  }
}
