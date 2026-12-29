/**
 * Deterministic stand-in for the Web Speech API used by automated tests.
 * Headless browsers expose speechSynthesis but usually report zero voices and
 * never fire utterance events, so device-voice playback cannot be exercised
 * without this test double. It behaves like a real engine: start, word
 * boundary and end events over a virtual clock that honours pause/resume/cancel.
 */

export interface FakeVoice {
  voiceURI: string;
  name: string;
  lang: string;
  localService: boolean;
  default: boolean;
}

export const FAKE_VOICES: FakeVoice[] = [
  { voiceURI: 'Fake English US', name: 'Fake English US', lang: 'en-US', localService: true, default: true },
  { voiceURI: 'Fake English UK', name: 'Fake English UK', lang: 'en-GB', localService: true, default: false },
  { voiceURI: 'Fake Hindi', name: 'Fake Hindi', lang: 'hi-IN', localService: true, default: false },
  { voiceURI: 'Cloud English', name: 'Cloud English', lang: 'en-US', localService: false, default: false },
];

export interface FakeSpeechOptions {
  voices?: FakeVoice[];
  /** Virtual milliseconds per character (controls utterance duration). */
  charMs?: number;
}

export interface FakeSpeechController {
  spoken: Array<{ text: string; voiceName: string | null; lang: string; rate: number; volume: number }>;
  cancels: number;
  paused: boolean;
  playing: boolean;
  failNext: string | null;
  spokenTexts(): string[];
  reset(): void;
}

export function installFakeSpeech(options: FakeSpeechOptions = {}): void {
  const charMs = options.charMs ?? 3;
  const listeners: Record<string, Array<() => void>> = {};

  interface Entry {
    utterance: SpeechSynthesisUtterance;
    events: Array<{ t: number; run: () => void }>;
    next: number;
  }

  const state = {
    spoken: [] as Array<{ text: string; voiceName: string | null; lang: string; rate: number; volume: number }>,
    cancels: 0,
    paused: false,
    playing: false,
    failNext: null as string | null,
    voices: (options.voices ?? []).slice() as SpeechSynthesisVoice[],
  };

  let queue: SpeechSynthesisUtterance[] = [];
  let active: Entry | null = null;
  let virtualTime = 0;
  let ticker: number | undefined;

  const stopTicker = (): void => {
    if (ticker !== undefined) {
      window.clearInterval(ticker);
      ticker = undefined;
    }
  };

  const buildEvents = (u: SpeechSynthesisUtterance): Entry['events'] => {
    const events: Entry['events'] = [];
    events.push({
      t: 20,
      run: () => {
        if (typeof u.onstart === 'function') u.onstart(new Event('start') as SpeechSynthesisEvent);
      },
    });
    const re = /\S+/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(u.text)) !== null) {
      const index = match.index;
      const length = match[0].length;
      events.push({
        t: 30 + index * charMs,
        run: () => {
          if (typeof u.onboundary === 'function') {
            const event = { name: 'word', charIndex: index, charLength: length, elapsedTime: virtualTime / 1000 };
            u.onboundary(event as SpeechSynthesisEvent);
          }
        },
      });
    }
    const endTime = 60 + Math.max(220, u.text.length * charMs);
    events.push({
      t: endTime,
      run: () => {
        state.playing = false;
        active = null;
        queue.shift();
        if (typeof u.onend === 'function') u.onend(new Event('end') as SpeechSynthesisEvent);
        startNext();
      },
    });
    events.sort((a, b) => a.t - b.t);
    return events;
  };

  const tick = (): void => {
    if (!active) return;
    if (state.paused) return;
    virtualTime += 12;
    while (active && active.next < active.events.length && active.events[active.next].t <= virtualTime) {
      const event = active.events[active.next];
      active.next += 1;
      event.run();
      if (!active) break;
    }
  };

  const startNext = (): void => {
    if (active) return;
    const u = queue[0];
    if (!u) {
      state.playing = false;
      stopTicker();
      return;
    }
    active = { utterance: u, events: buildEvents(u), next: 0 };
    virtualTime = 0;
    state.playing = true;
    stopTicker();
    ticker = window.setInterval(tick, 12);
  };

  const synth = {
    get speaking(): boolean {
      return state.playing;
    },
    get pending(): boolean {
      return queue.length > 1;
    },
    get paused(): boolean {
      return state.paused;
    },
    getVoices(): SpeechSynthesisVoice[] {
      return state.voices.slice();
    },
    speak(utterance: SpeechSynthesisUtterance): void {
      state.spoken.push({
        text: utterance.text,
        voiceName: utterance.voice ? utterance.voice.name : null,
        lang: utterance.lang,
        rate: utterance.rate,
        volume: utterance.volume,
      });
      if (state.failNext) {
        const code = state.failNext;
        state.failNext = null;
        window.setTimeout(() => {
          if (typeof utterance.onerror === 'function') {
            utterance.onerror({ error: code } as SpeechSynthesisErrorEvent);
          }
        }, 20);
        return;
      }
      queue.push(utterance);
      startNext();
    },
    cancel(): void {
      state.cancels += 1;
      const previous = active?.utterance ?? null;
      queue = [];
      active = null;
      state.playing = false;
      stopTicker();
      if (previous && typeof previous.onerror === 'function') {
        previous.onerror({ error: 'canceled' } as SpeechSynthesisErrorEvent);
      }
    },
    pause(): void {
      if (active) state.paused = true;
    },
    resume(): void {
      state.paused = false;
    },
    addEventListener(type: string, listener: () => void): void {
      (listeners[type] ??= []).push(listener);
    },
    removeEventListener(type: string, listener: () => void): void {
      listeners[type] = (listeners[type] ?? []).filter((fn) => fn !== listener);
    },
  };

  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    get: () => synth,
  });

  // Always replace the native utterance class. Chromium ships a real one whose
  // `voice` setter only accepts native SpeechSynthesisVoice objects and throws
  // for our plain test doubles, which would mask the behaviour under test.
  class FakeUtterance {
    text: string;
    lang = '';
    rate = 1;
    volume = 1;
    pitch = 1;
    voice: SpeechSynthesisVoice | null = null;
    onstart: ((ev: SpeechSynthesisEvent) => void) | null = null;
    onboundary: ((ev: SpeechSynthesisEvent) => void) | null = null;
    onend: ((ev: SpeechSynthesisEvent) => void) | null = null;
    onerror: ((ev: SpeechSynthesisErrorEvent) => void) | null = null;
    constructor(text = '') {
      this.text = text;
    }
  }
  Object.defineProperty(window, 'SpeechSynthesisUtterance', {
    configurable: true,
    writable: true,
    value: FakeUtterance as unknown as typeof SpeechSynthesisUtterance,
  });

  const controller = state as unknown as FakeSpeechController;
  controller.spokenTexts = () => state.spoken.map((entry) => entry.text);
  controller.reset = () => {
    state.spoken.length = 0;
    state.cancels = 0;
    state.paused = false;
    state.playing = false;
    state.failNext = null;
    queue = [];
    active = null;
    stopTicker();
  };
  (window as unknown as { __fakeSpeech: FakeSpeechController }).__fakeSpeech = controller;
}
