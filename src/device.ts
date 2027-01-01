/**
 * Fallback TTS via the Web Speech API (speechSynthesis).
 * Voices are supplied by the browser / operating system, so quality and
 * availability vary by device. Some platforms use network-backed voices;
 * when present those are marked "network" in the picker.
 */

export function isSpeechSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

export function deviceVoiceKey(voice: SpeechSynthesisVoice): string {
  return `${voice.voiceURI || voice.name}||${voice.name}||${voice.lang}`;
}

export function readDeviceVoices(): SpeechSynthesisVoice[] {
  if (!isSpeechSupported()) return [];
  try {
    const voices = window.speechSynthesis.getVoices();
    return voices ? Array.from(voices) : [];
  } catch {
    return [];
  }
}

/** English voices first, then alphabetical by name/language. */
export function sortDeviceVoices(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice[] {
  const score = (voice: SpeechSynthesisVoice): number => (voice.lang || '').toLowerCase().startsWith('en') ? 0 : 1;
  return [...voices].sort((a, b) => {
    const byEnglish = score(a) - score(b);
    if (byEnglish !== 0) return byEnglish;
    const byLang = (a.lang || '').localeCompare(b.lang || '');
    if (byLang !== 0) return byLang;
    const byLocal = Number(Boolean(b.localService)) - Number(Boolean(a.localService));
    if (byLocal !== 0) return byLocal;
    return (a.name || '').localeCompare(b.name || '');
  });
}

export function deviceVoiceLabel(voice: SpeechSynthesisVoice): string {
  const name = voice.name || 'Unnamed voice';
  const lang = voice.lang ? ` (${voice.lang})` : '';
  const network = voice.localService === false ? ' · network' : '';
  return `${name}${lang}${network}`;
}

/**
 * Resolves with the voices currently known to the browser. Voice lists often
 * load asynchronously, so we listen for `voiceschanged` and poll briefly.
 */
export function waitForDeviceVoices(timeoutMs = 1600): Promise<SpeechSynthesisVoice[]> {
  if (!isSpeechSupported()) return Promise.resolve([]);

  return new Promise((resolve) => {
    let done = false;
    let poll: number | undefined;
    let timer: number | undefined;

    const finish = (voices: SpeechSynthesisVoice[]): void => {
      if (done) return;
      done = true;
      window.speechSynthesis.removeEventListener('voiceschanged', onChanged);
      if (poll !== undefined) window.clearInterval(poll);
      if (timer !== undefined) window.clearTimeout(timer);
      resolve(voices);
    };

    const check = (): void => {
      const voices = sortDeviceVoices(readDeviceVoices());
      if (voices.length > 0) finish(voices);
    };

    const onChanged = (): void => check();

    const immediate = sortDeviceVoices(readDeviceVoices());
    if (immediate.length > 0) {
      resolve(immediate);
      return;
    }

    window.speechSynthesis.addEventListener('voiceschanged', onChanged);
    poll = window.setInterval(check, 180);
    timer = window.setTimeout(() => finish(sortDeviceVoices(readDeviceVoices())), timeoutMs);
  });
}

export interface DeviceSpeakOptions {
  voice: SpeechSynthesisVoice | null;
  rate: number;
  volume: number;
  /**
   * Upper clamp for the utterance rate. The studio keeps the default (2×),
   * while the paper reader offers up to 3×. Engines may clamp further.
   */
  maxRate?: number;
}

export interface DeviceSpeakCallbacks {
  onStart?: () => void;
  /** Character offset of a word boundary within the utterance text. */
  onBoundary?: (charIndex: number) => void;
  onEnd?: () => void;
  onError?: (code: string) => void;
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

export class DevicePlayer {
  private readonly synth: SpeechSynthesis | null = isSpeechSupported() ? window.speechSynthesis : null;
  private utter: SpeechSynthesisUtterance | null = null;
  private token = 0;
  private active = false;

  get isActive(): boolean {
    return this.active;
  }

  speak(text: string, options: DeviceSpeakOptions, callbacks: DeviceSpeakCallbacks): void {
    if (!this.synth || typeof SpeechSynthesisUtterance === 'undefined') {
      callbacks.onError?.('unsupported');
      return;
    }

    const token = ++this.token;
    let utterance: SpeechSynthesisUtterance;
    try {
      utterance = new SpeechSynthesisUtterance(text);
    } catch {
      callbacks.onError?.('synthesis-failed');
      return;
    }

    if (options.voice) {
      utterance.voice = options.voice;
      utterance.lang = options.voice.lang || 'en-US';
    }
    utterance.rate = clamp(options.rate, 0.5, Math.max(0.5, options.maxRate ?? 2));
    utterance.volume = clamp(options.volume, 0, 1);
    utterance.pitch = 1;

    this.utter = utterance;
    this.active = true;

    utterance.onstart = () => {
      if (token !== this.token) return;
      callbacks.onStart?.();
    };
    utterance.onboundary = (event: SpeechSynthesisEvent) => {
      if (token !== this.token) return;
      // Prefer word boundaries; sentence boundaries are ignored.
      if (event.name && event.name !== 'word' && event.name !== 'sentence') return;
      callbacks.onBoundary?.(typeof event.charIndex === 'number' ? event.charIndex : 0);
    };
    utterance.onend = () => {
      if (token !== this.token) return;
      this.active = false;
      this.utter = null;
      callbacks.onEnd?.();
    };
    utterance.onerror = (event: SpeechSynthesisErrorEvent) => {
      if (token !== this.token) return;
      const code = event.error || 'synthesis-failed';
      if (code === 'canceled' || code === 'interrupted') return;
      this.active = false;
      this.utter = null;
      callbacks.onError?.(code);
    };

    try {
      // A previous pause may still be in effect if another caller cancelled
      // while the engine was paused; make sure the new utterance can start.
      if (this.synth.paused) this.synth.resume();
      this.synth.speak(utterance);
    } catch {
      if (token === this.token) {
        this.active = false;
        this.utter = null;
      }
      callbacks.onError?.('synthesis-failed');
    }
  }

  /** Volume tweaks apply immediately when the browser allows it. */
  setVolume(volume: number): void {
    if (!this.utter) return;
    try {
      this.utter.volume = clamp(volume, 0, 1);
    } catch {
      /* ignore */
    }
  }

  pause(): void {
    if (!this.synth || !this.active) return;
    try {
      this.synth.pause();
    } catch {
      /* ignore */
    }
  }

  resume(): void {
    if (!this.synth || !this.active) return;
    try {
      this.synth.resume();
    } catch {
      /* ignore */
    }
  }

  cancel(): void {
    this.token++;
    this.active = false;
    this.utter = null;
    if (!this.synth) return;
    try {
      this.synth.cancel();
      // Some engines stay paused after cancel(); leave the synthesiser ready
      // for the next Play instead of letting it start in a paused state.
      if (this.synth.paused) this.synth.resume();
    } catch {
      /* ignore */
    }
  }
}
