/**
 * Voxara neural TTS worker.
 *
 * Runs Kokoro-82M (q8 ONNX, ~88 MB) completely inside the browser with
 * ONNX Runtime Web (WASM). Every runtime asset — model, tokenizer, voice
 * embeddings and the ORT WASM runtime — is fetched from this same website.
 * No API keys, no backend, and no third-party requests.
 */
import { KokoroTTS } from 'kokoro-js';
import { env } from '@huggingface/transformers';

interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent) => void) | null;
  fetch: typeof fetch;
  location: Location;
}

const scope = self as unknown as WorkerScope;

type IncomingMessage =
  | { type: 'init'; baseUrl: string }
  | { type: 'generate'; id: number; text: string; voice: string }
  | { type: 'cancel'; id: number };

interface ProgressEvent {
  status?: string;
  name?: string;
  file?: string;
  loaded?: number;
  total?: number;
  progress?: number;
}

const HF_PREFIX = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/';

const SAMPLE_RATE_FALLBACK = 24_000;
const TARGET_FPS = 50;

/**
 * Exact byte sizes of the self-hosted model files. Static hosts usually serve
 * large files with gzip/chunked transfer and no Content-Length header, which
 * makes Transformers.js report a growing `total` equal to `loaded` (always
 * "100%"). Using the known manifest sizes keeps the progress ring honest.
 */
const EXPECTED_FILE_BYTES: Record<string, number> = {
  'config.json': 44,
  'tokenizer.json': 3_497,
  'tokenizer_config.json': 113,
  'onnx/model_quantized.onnx': 92_361_116,
};
for (const voice of [
  'af_bella', 'af_heart', 'af_nicole', 'af_sarah', 'af_sky', 'am_fenrir',
  'am_michael', 'am_onyx', 'am_puck', 'bf_emma', 'bf_isabella', 'bm_george',
]) {
  EXPECTED_FILE_BYTES[`voices/${voice}.bin`] = 522_240;
}

function expectedBytes(file: string): number {
  if (EXPECTED_FILE_BYTES[file]) return EXPECTED_FILE_BYTES[file];
  const tail = file.split('/').pop() ?? '';
  return EXPECTED_FILE_BYTES[tail] ?? 0;
}

let configured = false;
let localOrigin = '';
let modelRoot = '';

let ttsPromise: Promise<KokoroTTS> | null = null;
const fileProgress = new Map<string, { loaded: number; total: number }>();
let lastPercent = -1;

const cancelled = new Set<number>();
let queue: Promise<void> = Promise.resolve();

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object') {
    const maybe = error as { message?: unknown; reason?: unknown };
    if (typeof maybe.message === 'string') return maybe.message;
    if (typeof maybe.reason === 'string') return maybe.reason;
    try {
      return JSON.stringify(error);
    } catch {
      /* ignore */
    }
  }
  return 'Unknown neural engine error';
}

function configure(baseUrl: string): void {
  if (configured) return;
  configured = true;

  const base = new URL(baseUrl, scope.location.href);
  localOrigin = base.origin;
  modelRoot = new URL('models/kokoro/', base).href;
  const modelsRoot = new URL('models/', base).href;
  const ortRoot = new URL('ort/', base).href;

  // --- Transformers.js / ONNX Runtime Web: strictly local assets -----------
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = modelsRoot;
  env.useBrowserCache = true;

  const onnx = env.backends.onnx as unknown as {
    wasm?: { wasmPaths?: string; numThreads?: number; proxy?: boolean };
  };
  if (onnx.wasm) {
    onnx.wasm.wasmPaths = ortRoot;
    // Single-threaded WASM works on normal static hosting without COOP/COEP.
    onnx.wasm.numThreads = 1;
    onnx.wasm.proxy = false;
  }

  // --- Network guard + voice redirection ------------------------------------
  // kokoro-js hardcodes Hugging Face URLs for voice embeddings. We transparently
  // rewrite those to our own /models/kokoro/voices/ files and refuse any other
  // cross-origin request, making the "100% local" promise structural.
  const originalFetch = scope.fetch.bind(scope);
  scope.fetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    let url: string;
    if (typeof input === 'string') url = input;
    else if (input instanceof URL) url = input.href;
    else url = input.url;

    if (url.startsWith(HF_PREFIX)) {
      return originalFetch(modelRoot + url.slice(HF_PREFIX.length), init);
    }

    if (/^https?:\/\//i.test(url)) {
      let origin = '';
      try {
        origin = new URL(url).origin;
      } catch {
        origin = '';
      }
      if (origin !== localOrigin) {
        return Promise.reject(new Error('Cross-origin requests are disabled in Voxara.'));
      }
    }
    return originalFetch(input as RequestInfo, init);
  }) as typeof fetch;
}

function resetProgress(): void {
  fileProgress.clear();
  lastPercent = -1;
}

/** Model + tokenizer + configs: the files fetched before the engine is ready. */
const EXPECTED_INIT_BYTES =
  EXPECTED_FILE_BYTES['onnx/model_quantized.onnx'] +
  EXPECTED_FILE_BYTES['config.json'] +
  EXPECTED_FILE_BYTES['tokenizer.json'] +
  EXPECTED_FILE_BYTES['tokenizer_config.json'];

function totals(): { loaded: number; total: number } {
  let loaded = 0;
  let total = 0;
  for (const entry of fileProgress.values()) {
    loaded += entry.loaded;
    total += entry.total;
  }
  // The denominator is fixed so finishing a small file first can never make
  // the ring read 100% while the 88 MB model is still on its way.
  total = Math.max(total, EXPECTED_INIT_BYTES);
  return { loaded, total };
}

function reportProgress(event: ProgressEvent): void {
  if (!event || typeof event !== 'object') return;
  const file = event.file || event.name || 'model';
  const status = event.status || '';
  const prev = fileProgress.get(file) ?? { loaded: 0, total: 0 };
  const expected = expectedBytes(file);

  if (status === 'initiate') {
    fileProgress.set(file, {
      loaded: 0,
      total: expected || Number(event.total) || prev.total || 0,
    });
    return;
  }
  if (status === 'progress' || status === 'download') {
    const rawLoaded = Math.max(0, Number(event.loaded) || 0);
    const rawTotal = Math.max(0, Number(event.total) || 0);
    const total = expected || Math.max(prev.total, rawTotal);
    const loaded = expected ? Math.min(rawLoaded, expected) : rawLoaded;
    fileProgress.set(file, { loaded, total });
  } else if (status === 'done') {
    const total = expected || prev.total || prev.loaded || 0;
    fileProgress.set(file, { loaded: total, total });
  } else {
    return;
  }

  const sum = totals();
  if (sum.total <= 0) return;
  // 100% is reserved for the moment the engine has actually finished loading.
  const percent = Math.min(99, Math.max(0, Math.floor((sum.loaded / sum.total) * 100)));
  if (percent < lastPercent) return;
  if (percent === lastPercent) return;
  lastPercent = percent;
  scope.postMessage({ type: 'progress', percent, loaded: sum.loaded, total: sum.total });
}

function finishProgress(): void {
  const sum = totals();
  const total = sum.total || sum.loaded;
  lastPercent = 100;
  scope.postMessage({ type: 'progress', percent: 100, loaded: total, total });
}

function getModel(): Promise<KokoroTTS> {
  if (!ttsPromise) {
    resetProgress();
    ttsPromise = KokoroTTS.from_pretrained('kokoro', {
      dtype: 'q8',
      device: 'wasm',
      progress_callback: reportProgress,
    } as Parameters<typeof KokoroTTS.from_pretrained>[1])
      .then((tts) => {
        finishProgress();
        return tts;
      })
      .catch((error: unknown) => {
        // Allow a later retry (e.g. after the connection comes back).
        ttsPromise = null;
        throw error;
      });
  }
  return ttsPromise;
}

/* --------------------------------------------------------------------------
 * WAV encoding + lip-sync envelope
 * ------------------------------------------------------------------------ */

function encodeWav16(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const bytesPerSample = 2;
  const dataSize = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset: number, value: string): void => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true); // bits per sample
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    let s = samples[i];
    if (!Number.isFinite(s)) s = 0;
    s = Math.max(-1, Math.min(1, s));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return buffer;
}

/**
 * Builds a 50 fps loudness envelope (0..1) for lip-sync from the real audio.
 * RMS energy is normalised per sentence so every voice opens the mouth fully.
 */
function buildEnvelope(samples: Float32Array, sampleRate: number): Float32Array {
  const frameSize = Math.max(1, Math.round(sampleRate / TARGET_FPS));
  const frameCount = Math.max(1, Math.ceil(samples.length / frameSize));
  const raw = new Float32Array(frameCount);
  let peak = 0;

  for (let f = 0; f < frameCount; f++) {
    const start = f * frameSize;
    const end = Math.min(samples.length, start + frameSize);
    let sum = 0;
    for (let i = start; i < end; i++) {
      const s = samples[i];
      sum += s * s;
    }
    const rms = end > start ? Math.sqrt(sum / (end - start)) : 0;
    raw[f] = rms;
    if (rms > peak) peak = rms;
  }

  const envelope = new Float32Array(frameCount);
  if (peak < 1e-4) return envelope;

  // Normalise against the 92nd percentile so a single plosive doesn't flatten
  // the rest of the sentence, but keep enough headroom for natural dynamics.
  const sorted = Array.from(raw).sort((a, b) => a - b);
  const reference = Math.max(0.008, sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.92))]);
  for (let f = 0; f < frameCount; f++) {
    const normalised = Math.min(1, raw[f] / (reference * 1.12));
    envelope[f] = Math.pow(normalised, 0.72);
  }
  return envelope;
}

async function runGenerate(message: Extract<IncomingMessage, { type: 'generate' }>): Promise<void> {
  const { id, text, voice } = message;
  if (cancelled.delete(id)) return;

  let tts: KokoroTTS;
  try {
    tts = await getModel();
  } catch (error) {
    scope.postMessage({ type: 'error', phase: 'init', id, message: messageOf(error) });
    return;
  }

  if (cancelled.delete(id)) return;
  scope.postMessage({ type: 'status', status: 'synthesizing', id });

  try {
    // Speed is always synthesised at 1.0 and adjusted live via playbackRate,
    // which preserves pitch and makes speed changes instant.
    // `voice` is validated against our bundled 12-voice list on the main thread.
    const audio = await tts.generate(text, { voice: voice as never, speed: 1 });
    if (cancelled.delete(id)) return;

    const samples = audio.audio as Float32Array;
    if (!samples || samples.length < 64) {
      throw new Error('The neural voice returned no audio for this sentence.');
    }
    const sampleRate = audio.sampling_rate || SAMPLE_RATE_FALLBACK;
    const duration = samples.length / sampleRate;
    const wav = encodeWav16(samples, sampleRate);
    const envelope = buildEnvelope(samples, sampleRate);

    scope.postMessage(
      { type: 'result', id, wav, envelope, duration, sampleRate },
      [wav, envelope.buffer],
    );
  } catch (error) {
    if (cancelled.delete(id)) return;
    scope.postMessage({ type: 'error', phase: 'generate', id, message: messageOf(error) });
  }
}

scope.onmessage = (event: MessageEvent) => {
  const message = event.data as IncomingMessage | null;
  if (!message || typeof message !== 'object') return;

  switch (message.type) {
    case 'init':
      try {
        configure(message.baseUrl);
      } catch (error) {
        scope.postMessage({ type: 'error', phase: 'init', id: 0, message: messageOf(error) });
      }
      break;
    case 'generate':
      if (!configured) {
        scope.postMessage({ type: 'error', phase: 'init', id: message.id, message: 'Worker was not initialised.' });
        break;
      }
      queue = queue.then(
        () => runGenerate(message),
        () => runGenerate(message),
      );
      break;
    case 'cancel':
      cancelled.add(message.id);
      break;
    default:
      break;
  }
};
