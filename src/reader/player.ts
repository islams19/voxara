/**
 * Playback engine for the paper reader.
 *
 * Mirrors the studio's sentence-by-sentence behaviour while staying independent:
 * it reuses the studio's single NeuralClient (one worker, one model, one
 * model download), the shared DevicePlayer and the user's voice/volume
 * settings, but owns its own hidden audio element and its own 0.5–3× speed.
 * The reader and the studio never play at the same time: starting either one
 * stops the other through the host bridge.
 */
import type { EngineKind } from '../data';
import type { DevicePlayer } from '../device';
import { NeuralError, isAbortError, type NeuralProgress, type NeuralResult } from '../neural';
import type { ReadingUnit } from './paper';

export type ReaderPlaybackState = 'idle' | 'loading' | 'generating' | 'playing' | 'paused' | 'error';
export type UnitChangeReason = 'load' | 'seek' | 'advance' | 'stop';

export interface ReaderHost {
  getEngine(): EngineKind;
  getVoiceId(): string;
  /** 0..1 */
  getVolume(): number;
  getDeviceVoice(): SpeechSynthesisVoice | null;
  isDeviceSpeechSupported(): boolean;
  isModelReady(): boolean;
  generateNeural(text: string, voice: string): Promise<NeuralResult>;
  cancelNeural(): void;
  /** Stops any studio playback synchronously (called inside the user gesture). */
  stopStudio(): void;
  readonly devicePlayer: DevicePlayer;
}

export interface ReaderPlaybackError {
  title: string;
  detail: string;
  code: string;
}

export interface ReaderPlayerCallbacks {
  onStateChange: (state: ReaderPlaybackState) => void;
  onUnitChange: (index: number, reason: UnitChangeReason) => void;
  onUnitStarted: (index: number) => void;
  onModelProgress: (progress: NeuralProgress) => void;
  onTimeUpdate: () => void;
  onFinish: () => void;
  onError: (error: ReaderPlaybackError) => void;
}

interface UnitAudio {
  url: string;
  duration: number;
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

function makeAbortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function mapAudioPlayError(error: unknown): Error {
  const name = error && typeof error === 'object' ? (error as { name?: string }).name : '';
  if (name === 'NotAllowedError') {
    const blocked = new Error('Your browser blocked audio playback.');
    blocked.name = 'NotAllowedError';
    return blocked;
  }
  if (name === 'NotSupportedError') {
    const unsupported = new Error('This browser could not decode the generated audio.');
    unsupported.name = 'NotSupportedError';
    return unsupported;
  }
  if (name === 'AbortError') return makeAbortError();
  return new Error('Audio playback could not be started.');
}

const DEVICE_MESSAGES: Record<string, string> = {
  'not-allowed': 'Your browser blocked speech playback. Check this site’s sound permissions and press Play again.',
  'language-unavailable': 'The selected device voice is unavailable for this text. Pick another voice or switch to Neural AI.',
  'voice-unavailable': 'The selected device voice is unavailable. Pick another voice or switch to Neural AI.',
  network: 'This device voice needs a network connection that isn’t available right now. Pick another voice or reconnect.',
  'audio-busy': 'Audio output is busy. Close other apps using sound, then press Play again.',
  'synthesis-unavailable': 'Your browser’s speech engine couldn’t synthesize audio for this voice. Try another voice or switch to Neural AI.',
  'synthesis-failed': 'Your browser’s speech engine couldn’t synthesize audio for this voice. Try another voice or switch to Neural AI.',
  unsupported: 'This browser doesn’t support device voices. Switch to Neural AI, which runs on-device with WebAssembly.',
  'no-voices': 'No device voices were found in this browser. Switch to Neural AI, or try another browser.',
};

export function describeReaderError(
  error: unknown,
  unitNumber: number,
  engine: EngineKind,
): ReaderPlaybackError {
  const name = error && typeof error === 'object' ? String((error as { name?: unknown }).name ?? '') : '';
  const code = error && typeof error === 'object' ? String((error as { code?: unknown }).code ?? name) : name;

  if (name === 'NotAllowedError') {
    return {
      title: 'Playback was blocked',
      detail:
        'Your browser paused the audio before it could start. Press Play again and allow sound for this page.',
      code: 'not-allowed',
    };
  }
  if (engine === 'neural' && error instanceof NeuralError) {
    if (error.phase === 'init') {
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      return {
        title: 'Voice engine couldn’t start',
        detail: offline
          ? 'You appear to be offline, so the neural voice couldn’t be downloaded. Reconnect and press Play again, or switch to Device voices.'
          : 'The neural voice couldn’t be loaded. Check your connection and press Play again, or switch to Device voices.',
        code: 'neural-init',
      };
    }
    return {
      title: 'The voice stumbled mid-paper',
      detail: `Sentence ${Math.max(1, unitNumber)} couldn’t be synthesized. Press Play to try again from this sentence, pick another voice, or switch to Device voices.`,
      code: 'neural-generate',
    };
  }
  if (name === 'DeviceSpeechError') {
    return {
      title: 'Device voice couldn’t speak',
      detail: DEVICE_MESSAGES[code] ?? `Device speech failed (${code || 'unknown error'}). Try another voice or switch to Neural AI.`,
      code,
    };
  }
  const rawMessage = error instanceof Error ? error.message : '';
  return {
    title: 'Audio couldn’t play',
    detail: rawMessage
      ? `Something interrupted playback: ${rawMessage} Press Play to try again from this sentence.`
      : 'Something interrupted playback. Press Play to try again from this sentence.',
    code: 'audio',
  };
}

export class ReaderPlayer {
  private readonly host: ReaderHost;
  private readonly callbacks: ReaderPlayerCallbacks;
  private readonly audio: HTMLAudioElement;
  private units: ReadingUnit[] = [];
  private index = 0;
  private state: ReaderPlaybackState = 'idle';
  private engine: EngineKind = 'neural';
  private speed = 1;
  private voice = '';
  private run = 0;
  private activeRun = false;
  private audioClaimed = false;
  private deviceNeedsDelay = false;
  private cache = new Map<number, UnitAudio>();
  private pending = new Map<number, Promise<UnitAudio>>();
  private audioInterrupt: (() => void) | null = null;
  private deviceInterrupt: (() => void) | null = null;
  private silentWav = '';

  constructor(host: ReaderHost, callbacks: ReaderPlayerCallbacks) {
    this.host = host;
    this.callbacks = callbacks;
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.audio.hidden = true;
    this.audio.id = 'voxaraReaderAudio';
    const pitchy = this.audio as HTMLAudioElement & {
      preservesPitch?: boolean;
      mozPreservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    pitchy.preservesPitch = true;
    pitchy.mozPreservesPitch = true;
    pitchy.webkitPreservesPitch = true;
    this.audio.addEventListener('timeupdate', () => {
      if (this.state === 'playing') this.callbacks.onTimeUpdate();
    });
    document.body.appendChild(this.audio);
  }

  /* ------------------------------------------------------------------ */
  /* Queries                                                             */
  /* ------------------------------------------------------------------ */

  getState(): ReaderPlaybackState {
    return this.state;
  }

  getIndex(): number {
    return this.index;
  }

  getSpeed(): number {
    return this.speed;
  }

  isActive(): boolean {
    return this.activeRun;
  }

  /** Progress through the current sentence, 0..1 (neural audio only). */
  getUnitFraction(): number {
    if (this.engine !== 'neural') return 0;
    if (this.state !== 'playing' && this.state !== 'paused') return 0;
    const duration = this.audio.duration;
    if (!Number.isFinite(duration) || duration <= 0) return 0;
    const current = Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
    return clamp(current / duration, 0, 1);
  }

  /* ------------------------------------------------------------------ */
  /* Loading & settings                                                  */
  /* ------------------------------------------------------------------ */

  load(units: ReadingUnit[], startIndex = 0, startSpeed = 1): void {
    this.haltRun();
    this.state = 'idle';
    this.units = units;
    this.index = clamp(Math.round(startIndex), 0, Math.max(0, units.length - 1));
    this.setSpeed(startSpeed);
    this.callbacks.onUnitChange(this.index, 'load');
    this.emitState();
  }

  setSpeed(speed: number): void {
    const next = clamp(Math.round(speed * 100) / 100, 0.5, 3);
    this.speed = next;
    this.applyAudioSettings();
  }

  onVolumeChanged(): void {
    this.applyAudioSettings();
  }

  /* ------------------------------------------------------------------ */
  /* Transport                                                           */
  /* ------------------------------------------------------------------ */

  play(): void {
    if (this.state === 'paused') {
      void this.resume();
      return;
    }
    if (this.state === 'playing' || this.state === 'generating' || this.state === 'loading') return;
    if (this.units.length === 0) return;
    this.seek(this.index, true, 'seek');
  }

  pause(): void {
    if (this.state !== 'playing') return;
    if (this.engine === 'neural') {
      try {
        this.audio.pause();
      } catch {
        /* ignore */
      }
    } else {
      this.host.devicePlayer.pause();
    }
    this.state = 'paused';
    this.emitState();
  }

  async resume(): Promise<void> {
    if (this.state !== 'paused') return;
    if (this.engine === 'neural') {
      try {
        this.applyAudioSettings();
        await this.audio.play();
      } catch (error) {
        if (this.state !== 'paused') return;
        const mapped = mapAudioPlayError(error);
        if (mapped.name === 'AbortError') return;
        this.fail(mapped);
        return;
      }
      if (this.state !== 'paused') return;
      this.state = 'playing';
      this.emitState();
    } else {
      this.host.devicePlayer.resume();
      this.state = 'playing';
      this.emitState();
    }
  }

  /** Stops playback and rewinds the audio, keeping the current sentence selected. */
  stop(reason: UnitChangeReason = 'stop'): void {
    const busy = this.activeRun || this.state !== 'idle';
    if (!busy) return;
    this.haltRun();
    this.state = 'idle';
    this.emitState();
    this.callbacks.onUnitChange(this.index, reason);
  }

  restart(): void {
    if (this.units.length === 0) return;
    this.seek(0, true, 'seek');
  }

  /** Plays from `index`; with `play = false` it only moves the reading cursor. */
  seek(index: number, play: boolean, reason: UnitChangeReason = 'seek'): void {
    if (this.units.length === 0) return;
    const target = clamp(Math.round(index), 0, this.units.length - 1);
    if (play) this.beginPlaybackGesture();
    const wasActive = this.activeRun;
    this.haltRun();
    this.setIndex(target, reason);
    if (play) {
      this.startRun(target);
    } else {
      const changed = this.state !== 'idle';
      this.state = 'idle';
      if (changed) this.emitState();
      void wasActive;
    }
  }

  skipUnit(delta: number): void {
    if (this.units.length === 0) return;
    this.jump(clamp(this.index + Math.round(delta), 0, this.units.length - 1));
  }

  skipParagraph(direction: -1 | 1): void {
    if (this.units.length === 0) return;
    const current = this.units[this.index];
    if (!current) return;
    let target = this.index;
    if (direction < 0) {
      let start = this.index;
      while (start > 0 && this.units[start - 1]?.blockIndex === current.blockIndex) start--;
      if (start < this.index) {
        target = start;
      } else if (start > 0) {
        const previousBlock = this.units[start - 1]?.blockIndex;
        let cursor = start - 1;
        while (cursor > 0 && this.units[cursor - 1]?.blockIndex === previousBlock) cursor--;
        target = cursor;
      } else {
        target = 0;
      }
    } else {
      let next = this.index + 1;
      while (next < this.units.length && this.units[next]?.blockIndex === current.blockIndex) next++;
      if (next >= this.units.length) return;
      target = next;
    }
    this.jump(target);
  }

  private jump(target: number): void {
    const continuing =
      this.state === 'playing' || this.state === 'generating' || this.state === 'loading';
    if (continuing) {
      this.seek(target, true, 'seek');
    } else {
      this.seek(target, false, 'seek');
    }
  }

  /* ------------------------------------------------------------------ */
  /* Host notifications                                                  */
  /* ------------------------------------------------------------------ */

  onNeuralProgress(progress: NeuralProgress): void {
    if (this.state === 'loading') this.callbacks.onModelProgress(progress);
  }

  onNeuralSynthesizing(): void {
    if (this.state === 'loading') this.setState('generating');
  }

  /**
   * Applies a newly selected voice. Returns how the change took effect so the
   * host can show a matching toast.
   */
  onVoiceChanged(): 'none' | 'next' | 'restart' {
    const engine = this.host.getEngine();
    const next = this.host.getVoiceId();
    if (engine !== 'neural' || this.state === 'idle' || this.state === 'error') {
      this.voice = next;
      return 'none';
    }
    if (this.voice === next) return 'none';
    this.voice = next;
    if (this.state === 'playing' || this.state === 'paused') {
      // The sentence already playing finishes in the old voice; later
      // sentences are regenerated (or played from cache) in the new one.
      this.host.cancelNeural();
      this.pending.clear();
      for (const [index, data] of [...this.cache]) {
        if (index > this.index) {
          URL.revokeObjectURL(data.url);
          this.cache.delete(index);
        }
      }
      if (this.state === 'playing') this.prefetch(this.index + 1, this.run);
      return 'next';
    }
    // Loading or generating: nothing is audible yet, so restart this sentence
    // with the new voice.
    this.seek(this.index, true, 'seek');
    return 'restart';
  }

  /** Stops any active reader playback because the engine changed. */
  onEngineChanged(): boolean {
    const busy = this.state !== 'idle';
    if (busy) this.stop('stop');
    this.voice = this.host.getVoiceId();
    return busy;
  }

  dispose(): void {
    this.haltRun();
    this.units = [];
    this.state = 'idle';
    try {
      this.audio.remove();
    } catch {
      /* ignore */
    }
  }

  /* ------------------------------------------------------------------ */
  /* Playback internals                                                  */
  /* ------------------------------------------------------------------ */

  private setState(next: ReaderPlaybackState): void {
    if (this.state === next) return;
    this.state = next;
    this.emitState();
  }

  private emitState(): void {
    this.callbacks.onStateChange(this.state);
  }

  private setIndex(next: number, reason: UnitChangeReason): void {
    this.index = next;
    this.callbacks.onUnitChange(next, reason);
  }

  private beginPlaybackGesture(): void {
    // Both calls must run synchronously inside the click/keypress handler:
    // stop the studio first, then unlock our own audio element with silence.
    this.host.stopStudio();
    if (this.host.getEngine() === 'neural') this.unlockAudio();
  }

  private applyAudioSettings(): void {
    try {
      this.audio.playbackRate = this.speed;
      const pitchy = this.audio as HTMLAudioElement & {
        preservesPitch?: boolean;
        mozPreservesPitch?: boolean;
        webkitPreservesPitch?: boolean;
      };
      pitchy.preservesPitch = true;
      pitchy.mozPreservesPitch = true;
      pitchy.webkitPreservesPitch = true;
      this.audio.volume = clamp(this.host.getVolume(), 0, 1);
    } catch {
      /* best effort */
    }
  }

  private getSilentWavUrl(): string {
    if (this.silentWav) return this.silentWav;
    const sampleRate = 8000;
    const samples = 320; // 40 ms
    const buffer = new ArrayBuffer(44 + samples * 2);
    const view = new DataView(buffer);
    const write = (offset: number, text: string): void => {
      for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    };
    write(0, 'RIFF');
    view.setUint32(4, 36 + samples * 2, true);
    write(8, 'WAVE');
    write(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    write(36, 'data');
    view.setUint32(40, samples * 2, true);
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    this.silentWav = `data:audio/wav;base64,${btoa(binary)}`;
    return this.silentWav;
  }

  private unlockAudio(): void {
    this.audioClaimed = false;
    try {
      this.audio.pause();
      this.audio.src = this.getSilentWavUrl();
      this.audio.volume = 0;
      const release = (): void => {
        if (this.audioClaimed) return;
        try {
          this.audio.pause();
          this.audio.removeAttribute('src');
          this.audio.load();
        } catch {
          /* ignore */
        }
        this.applyAudioSettings();
      };
      const attempt = this.audio.play();
      if (attempt && typeof attempt.then === 'function') {
        attempt.then(release).catch(release);
      } else {
        release();
      }
    } catch {
      try {
        this.audio.removeAttribute('src');
      } catch {
        /* ignore */
      }
      this.applyAudioSettings();
    }
  }

  private resetAudio(): void {
    try {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
    } catch {
      /* ignore */
    }
    this.applyAudioSettings();
  }

  private revokeCache(): void {
    for (const data of this.cache.values()) {
      try {
        URL.revokeObjectURL(data.url);
      } catch {
        /* ignore */
      }
    }
    this.cache.clear();
  }

  private evictBefore(keepFrom: number): void {
    for (const [index, data] of [...this.cache]) {
      if (index < keepFrom) {
        URL.revokeObjectURL(data.url);
        this.cache.delete(index);
      }
    }
  }

  /** Abandons the current run and releases all per-run resources. */
  private haltRun(): void {
    const wasActive = this.activeRun;
    this.run += 1;
    this.activeRun = false;
    const audioInterrupt = this.audioInterrupt;
    this.audioInterrupt = null;
    audioInterrupt?.();
    const deviceInterrupt = this.deviceInterrupt;
    this.deviceInterrupt = null;
    deviceInterrupt?.();
    if (wasActive) {
      this.host.cancelNeural();
      this.host.devicePlayer.cancel();
    }
    this.pending.clear();
    this.revokeCache();
    this.resetAudio();
    this.audioClaimed = false;
    this.deviceNeedsDelay = false;
  }

  private startRun(from: number): void {
    const engine = this.host.getEngine();
    this.engine = engine;
    this.voice = this.host.getVoiceId();
    this.run += 1;
    const run = this.run;
    this.activeRun = true;
    this.deviceNeedsDelay = false;
    const needsModel = engine === 'neural' && !this.host.isModelReady() && !this.cache.has(from);
    this.state = needsModel ? 'loading' : 'generating';
    this.emitState();
    void this.runLoop(from, run, engine);
  }

  private ensureAudio(index: number, run: number): Promise<UnitAudio> {
    const cached = this.cache.get(index);
    if (cached) return Promise.resolve(cached);
    const inFlight = this.pending.get(index);
    if (inFlight) return inFlight;

    const unit = this.units[index];
    if (!unit) return Promise.reject(new Error('Missing reading unit.'));
    const requestVoice = this.voice;
    let request!: Promise<UnitAudio>;
    request = this.host
      .generateNeural(unit.speech, requestVoice)
      .then((result) => {
        if (this.pending.get(index) === request) this.pending.delete(index);
        if (this.run !== run) throw makeAbortError();
        const url = URL.createObjectURL(new Blob([result.wav], { type: 'audio/wav' }));
        const data: UnitAudio = { url, duration: result.duration };
        this.cache.set(index, data);
        return data;
      })
      .catch((error: unknown) => {
        if (this.pending.get(index) === request) this.pending.delete(index);
        throw error;
      });
    this.pending.set(index, request);
    return request;
  }

  private prefetch(index: number, run: number): void {
    if (index < 0 || index >= this.units.length) return;
    if (this.cache.has(index) || this.pending.has(index)) return;
    // Prefetch errors surface only when playback actually reaches that unit.
    this.ensureAudio(index, run).catch(() => {
      /* handled later */
    });
  }

  private playAudio(index: number, data: UnitAudio, run: number): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      let settled = false;
      const isStale = (): boolean => this.run !== run;
      const cleanup = (): void => {
        this.audio.removeEventListener('ended', onEnded);
        this.audio.removeEventListener('error', onError);
        if (this.audioInterrupt === interrupt) this.audioInterrupt = null;
      };
      const settle = (completed: boolean): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(completed);
      };
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const onEnded = (): void => {
        if (isStale()) {
          settle(false);
          return;
        }
        settle(true);
      };
      const onError = (): void => {
        if (isStale()) {
          settle(false);
          return;
        }
        fail(new Error('The generated audio could not be played.'));
      };
      const interrupt = (): void => settle(false);
      this.audioInterrupt = interrupt;

      this.audioClaimed = true;
      try {
        this.audio.pause();
      } catch {
        /* ignore */
      }
      this.audio.src = data.url;
      this.applyAudioSettings();
      try {
        this.audio.currentTime = 0;
      } catch {
        /* ignore */
      }
      this.audio.addEventListener('ended', onEnded);
      this.audio.addEventListener('error', onError);

      let attempt: Promise<void> | undefined;
      try {
        attempt = this.audio.play();
      } catch (error) {
        fail(mapAudioPlayError(error));
        return;
      }

      const started = (): void => {
        if (settled || isStale()) return;
        if (this.state !== 'playing') this.setState('playing');
        this.callbacks.onUnitStarted(index);
      };

      if (attempt && typeof attempt.then === 'function') {
        attempt.then(started).catch((error: unknown) => {
          if (settled) return;
          if (isStale()) {
            settle(false);
            return;
          }
          const mapped = mapAudioPlayError(error);
          if (mapped.name === 'AbortError') {
            settle(false);
            return;
          }
          fail(mapped);
        });
      } else {
        started();
      }
    });
  }

  private speakDevice(index: number, run: number): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      const unit = this.units[index];
      if (!unit) {
        reject(new Error('Missing reading unit.'));
        return;
      }
      if (!this.host.isDeviceSpeechSupported()) {
        const error = new Error('unsupported');
        error.name = 'DeviceSpeechError';
        (error as Error & { code?: string }).code = 'unsupported';
        reject(error);
        return;
      }
      if (!this.host.getDeviceVoice()) {
        const error = new Error('no-voices');
        error.name = 'DeviceSpeechError';
        (error as Error & { code?: string }).code = 'no-voices';
        reject(error);
        return;
      }
      let settled = false;
      const cleanup = (): void => {
        if (this.deviceInterrupt === interrupt) this.deviceInterrupt = null;
      };
      const settle = (completed: boolean): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(completed);
      };
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const interrupt = (): void => settle(false);
      this.deviceInterrupt = interrupt;

      this.host.devicePlayer.speak(
        unit.deviceText,
        {
          voice: this.host.getDeviceVoice(),
          rate: this.speed,
          volume: this.host.getVolume(),
          maxRate: 3,
        },
        {
          onStart: () => {
            if (settled || this.run !== run) return;
            if (this.state !== 'playing') this.setState('playing');
            this.callbacks.onUnitStarted(index);
          },
          onBoundary: () => {
            if (settled || this.run !== run || this.state !== 'playing') return;
            this.callbacks.onTimeUpdate();
          },
          onEnd: () => {
            if (this.run !== run) {
              settle(false);
              return;
            }
            settle(true);
          },
          onError: (code) => {
            if (this.run !== run) {
              settle(false);
              return;
            }
            const error = new Error(code);
            error.name = 'DeviceSpeechError';
            (error as Error & { code?: string }).code = code;
            fail(error);
          },
        },
      );
    });
  }

  private async runLoop(from: number, run: number, engine: EngineKind): Promise<void> {
    const isStale = (): boolean => this.run !== run;
    try {
      for (let i = from; i < this.units.length; i++) {
        if (isStale()) return;
        if (this.index !== i) this.setIndex(i, 'advance');

        if (engine === 'neural') {
          const cached = this.cache.get(i);
          if (!cached && this.state !== 'loading' && this.state !== 'generating') {
            this.setState('generating');
          }
          const data = await this.ensureAudio(i, run);
          if (isStale()) return;
          // Synthesize the next sentence while this one is playing.
          this.prefetch(i + 1, run);
          const completed = await this.playAudio(i, data, run);
          if (isStale() || !completed) return;
          this.evictBefore(i - 2);
        } else {
          if (this.state !== 'generating') this.setState('generating');
          if (this.deviceNeedsDelay) {
            this.deviceNeedsDelay = false;
            await sleep(90);
            if (isStale()) return;
          }
          const completed = await this.speakDevice(i, run);
          if (isStale() || !completed) return;
        }
        this.callbacks.onTimeUpdate();
      }
      if (isStale()) return;
      this.finish();
    } catch (error) {
      if (isStale()) return;
      if (isAbortError(error)) return;
      if (this.run !== run) return;
      this.fail(error);
    }
  }

  private finish(): void {
    const last = Math.max(0, this.units.length - 1);
    this.haltRun();
    if (this.index !== last) this.setIndex(last, 'advance');
    this.state = 'idle';
    this.emitState();
    this.callbacks.onFinish();
  }

  private fail(error: unknown): void {
    const info = describeReaderError(error, this.index + 1, this.engine);
    this.haltRun();
    this.state = 'error';
    this.emitState();
    this.callbacks.onError(info);
  }
}
