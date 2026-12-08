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

interface PendingScopeRequest {
  resolve: (result: FrameScopeAnalysis) => void;
  fallback: () => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Resilient Video Scopes analyzer client:
 * Offloads pixel histogram/waveform/parade/vectorscope math onto a dedicated Web Worker
 * using zero-copy ArrayBuffer transfer when supported, with seamless main-thread fallback
 * and deterministic cleanup of pending timers/promises on dispose.
 */
export class ScopeAnalysisRunner {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingScopeRequest>();
  private inFlight = false;
  private disposed = false;

  constructor() {
    if (typeof window !== 'undefined' && typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(new URL('./scopesWorker.ts', import.meta.url), {
          type: 'module',
        });
        this.worker.onmessage = (ev: MessageEvent<ScopeWorkerResponse>) => {
          const entry = this.pending.get(ev.data.id);
          if (!entry) return;
          clearTimeout(entry.timer);
          this.pending.delete(ev.data.id);
          this.inFlight = this.pending.size > 0;
          entry.resolve(ev.data.analysis);
        };
        this.worker.onerror = () => {
          this.disposeWorkerAndSettlePending();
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
    if (this.disposed || !this.worker) {
      return analyzeFrameForScopes(imageData.data, imageData.width, imageData.height, options);
    }

    const id = this.nextId++;
    this.inFlight = true;
    // Copy into transferable buffer so the caller's ImageData remains intact
    const copy = new Uint8ClampedArray(imageData.data);
    const buffer = copy.buffer;

    return await new Promise<FrameScopeAnalysis>((resolve) => {
      const fallback = () => {
        resolve(analyzeFrameForScopes(imageData.data, imageData.width, imageData.height, options));
      };

      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          this.inFlight = this.pending.size > 0;
          fallback();
        }
      }, 350);

      this.pending.set(id, { resolve, fallback, timer });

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
        clearTimeout(timer);
        this.pending.delete(id);
        this.inFlight = this.pending.size > 0;
        fallback();
      }
    });
  }

  private disposeWorkerAndSettlePending() {
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore termination error
      }
      this.worker = null;
    }
    const entries = Array.from(this.pending.values());
    this.pending.clear();
    this.inFlight = false;
    for (const entry of entries) {
      clearTimeout(entry.timer);
      entry.fallback();
    }
  }

  dispose() {
    this.disposed = true;
    this.disposeWorkerAndSettlePending();
  }
}
