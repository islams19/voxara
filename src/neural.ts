/**
 * Main-thread client for the neural TTS worker.
 * Keeps the UI responsive while Kokoro synthesises in the background.
 */

export interface NeuralProgress {
  percent: number;
  loaded: number;
  total: number;
}

export interface NeuralResult {
  wav: ArrayBuffer;
  envelope: Float32Array;
  duration: number;
  sampleRate: number;
}

export type NeuralPhase = 'init' | 'generate';

export class NeuralError extends Error {
  readonly phase: NeuralPhase;

  constructor(phase: NeuralPhase, message: string) {
    super(message);
    this.name = 'NeuralError';
    this.phase = phase;
  }
}

interface PendingRequest {
  resolve: (result: NeuralResult) => void;
  reject: (error: Error) => void;
}

type WorkerResponse =
  | { type: 'progress'; percent: number; loaded: number; total: number }
  | { type: 'status'; status: string; id: number }
  | { type: 'result'; id: number; wav: ArrayBuffer; envelope: Float32Array; duration: number; sampleRate: number }
  | { type: 'error'; phase: NeuralPhase; id: number; message: string };

function abortError(): Error {
  const error = new Error('Generation cancelled');
  error.name = 'AbortError';
  return error;
}

export function isAbortError(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError';
}

export class NeuralClient {
  private worker: Worker | null = null;
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private disposed = false;
  private readonly baseUrl: string;

  onProgress: ((progress: NeuralProgress) => void) | null = null;
  onSynthesizing: (() => void) | null = null;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  private spawn(): Worker {
    if (this.disposed) throw new Error('Neural client has been disposed.');
    if (this.worker) return this.worker;

    const worker = new Worker(new URL('./tts.worker.ts', import.meta.url), {
      type: 'module',
      name: 'voxara-tts',
    });
    this.worker = worker;

    worker.onmessage = (event: MessageEvent) => {
      if (this.worker !== worker) return;
      const message = event.data as WorkerResponse | null;
      if (!message || typeof message !== 'object') return;

      switch (message.type) {
        case 'progress':
          this.onProgress?.({ percent: message.percent, loaded: message.loaded, total: message.total });
          break;
        case 'status':
          if (message.status === 'synthesizing') this.onSynthesizing?.();
          break;
        case 'result': {
          const request = this.pending.get(message.id);
          if (!request) return;
          this.pending.delete(message.id);
          request.resolve({
            wav: message.wav,
            envelope: message.envelope,
            duration: message.duration,
            sampleRate: message.sampleRate,
          });
          break;
        }
        case 'error': {
          const request = this.pending.get(message.id);
          if (!request) return;
          this.pending.delete(message.id);
          request.reject(new NeuralError(message.phase, message.message));
          break;
        }
        default:
          break;
      }
    };

    worker.onerror = (event: ErrorEvent) => {
      if (this.worker !== worker) return;
      event.preventDefault?.();
      const message = event.message || 'The neural voice worker crashed.';
      this.resetWorker(new NeuralError('init', message), worker);
    };

    worker.onmessageerror = () => {
      if (this.worker !== worker) return;
      this.resetWorker(new NeuralError('generate', 'The neural voice worker sent an unreadable message.'), worker);
    };

    worker.postMessage({ type: 'init', baseUrl: this.baseUrl });
    return worker;
  }

  private resetWorker(error: Error, worker?: Worker): void {
    const target = worker ?? this.worker;
    if (this.worker === target) this.worker = null;
    try {
      target?.terminate();
    } catch {
      /* already gone */
    }
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
  }

  /** Lazily starts the worker + model download. Resolves when the worker is spawned. */
  warmUp(): void {
    this.spawn();
  }

  generate(text: string, voice: string): Promise<NeuralResult> {
    let worker: Worker;
    try {
      worker = this.spawn();
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const id = this.nextId++;
    return new Promise<NeuralResult>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ type: 'generate', id, text, voice });
    });
  }

  /** Cancels one or all pending generations. In-flight ONNX work finishes but its result is dropped. */
  cancelPending(): void {
    if (this.pending.size === 0) return;
    for (const [id, request] of this.pending) {
      try {
        this.worker?.postMessage({ type: 'cancel', id });
      } catch {
        /* worker already gone */
      }
      request.reject(abortError());
    }
    this.pending.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.resetWorker(abortError());
    this.onProgress = null;
    this.onSynthesizing = null;
  }
}
