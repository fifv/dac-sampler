import type { SweepSettings } from './responseRunner';
import type { MultitonePlan, MultitoneResult } from './multitoneDsp';

export interface MultitoneProcessor {
  prepare(settings: SweepSettings, playbackRate: number, captureRate: number): Promise<MultitonePlan>;
  analyze(samples: Float32Array): Promise<MultitoneResult>;
  dispose(): void;
}

/** Heavy waveform generation and fitting never block USB handling or Stop. */
export class MultitoneWorkerClient implements MultitoneProcessor {
  private worker = new Worker(new URL('./multitone.worker.ts', import.meta.url), { type: 'module' });
  private nextId = 0;
  private closed = false;
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  constructor() {
    this.worker.onmessage = ({ data }) => {
      const request = this.pending.get(data.id);
      if (!request) return;
      this.pending.delete(data.id);
      if (data.error) request.reject(new Error(data.error)); else request.resolve(data.value);
    };
    this.worker.onerror = event => this.abort(new Error(event.message || 'Multitone processing failed'));
    this.worker.onmessageerror = () => this.abort(new Error('Could not read multitone worker result'));
  }
  private request<T>(message: object, transfer: Transferable[] = []): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Multitone processing stopped'));
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      this.pending.set(id, { resolve: value => resolve(value as T), reject });
      try { this.worker.postMessage({ ...message, id }, transfer); }
      catch (error) { this.pending.delete(id); reject(error); }
    });
  }
  prepare(settings: SweepSettings, playbackRate: number, captureRate: number): Promise<MultitonePlan> {
    return this.request({ type: 'prepare', settings, playbackRate, captureRate });
  }
  analyze(samples: Float32Array): Promise<MultitoneResult> {
    return this.request({ type: 'analyze', samples }, [samples.buffer as ArrayBuffer]);
  }
  private abort(error: Error) {
    if (this.closed) return;
    this.closed = true; this.worker.terminate();
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
  }
  dispose() { this.abort(new Error('Multitone processing stopped')); }
}
