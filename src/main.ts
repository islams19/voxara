import './styles.css';

import { AVATARS, getAvatar, renderAvatarSvg, type AvatarId } from './avatars';
import {
  LIMITS,
  VOICES,
  getSample,
  getVoice,
  loadPreferences,
  savePreferences,
  type EngineKind,
  type Preferences,
} from './data';
import {
  assignTimings,
  countWords,
  estimateChunkDuration,
  estimateListenSeconds,
  findWordAt,
  formatTime,
  prepareScript,
  validateScript,
  type Chunk,
} from './text';
import { HighlightController } from './highlight';
import { NeuralClient, NeuralError, isAbortError } from './neural';
import {
  DevicePlayer,
  deviceVoiceKey,
  deviceVoiceLabel,
  isSpeechSupported,
  readDeviceVoices,
  sortDeviceVoices,
  waitForDeviceVoices,
} from './device';
import { StageVisualizer } from './visualizer';
import { AvatarRig } from './rig';
import { initReader, type ReaderController } from './reader/ui';

/* ==========================================================================
 * Small helpers
 * ========================================================================== */

function byId<T extends Element = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Voxara: missing required element #${id}`);
  return node as unknown as T;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundToStep(value: number, step: number): number {
  return Math.round(value / step) * step;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text;
}

function makeAbortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

function setUseIcon(useEl: Element | null, iconId: string): void {
  useEl?.setAttribute('href', `#${iconId}`);
}

function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function createIcon(iconId: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#${iconId}`);
  svg.appendChild(use);
  return svg;
}

/* ==========================================================================
 * DOM references
 * ========================================================================== */

const stageCard = byId('stageCard');
const stage = byId('stage');
const statusText = byId('statusText');
const engineBadge = byId('engineBadge');
const engineBadgeText = byId('engineBadgeText');
const waveCanvas = byId<HTMLCanvasElement>('waveCanvas');
const avatarMount = byId('avatarMount');
const stageCaption = byId('stageCaption');
const avatarName = byId('avatarName');
const avatarRole = byId('avatarRole');
const voiceNameBadge = byId('voiceNameBadge');

const pluginBadgeUse = engineBadge.querySelector('use');

const stageLoader = byId('stageLoader');
const loaderProgress = byId<SVGCircleElement>('loaderProgress');
const loaderPercent = byId('loaderPercent');
const loaderDetail = byId('loaderDetail');
const loaderBar = byId('loaderBar');
const loaderBarFill = byId('loaderBarFill');

const stageError = byId('stageError');
const stageErrorTitle = stageError.querySelector('h2') ?? stageError;
const stageErrorDetail = byId('stageErrorDetail');
const retryBtn = byId<HTMLButtonElement>('retryBtn');
const fallbackBtn = byId<HTMLButtonElement>('fallbackBtn');

const restartBtn = byId<HTMLButtonElement>('restartBtn');
const playBtn = byId<HTMLButtonElement>('playBtn');
const pauseBtn = byId<HTMLButtonElement>('pauseBtn');
const resumeBtn = byId<HTMLButtonElement>('resumeBtn');
const stopBtn = byId<HTMLButtonElement>('stopBtn');

const progressTrack = byId('progressTrack');
const progressFill = byId('progressFill');
const timeElapsed = byId('timeElapsed');
const chunkStatus = byId('chunkStatus');
const timeTotal = byId('timeTotal');

const speedRange = byId<HTMLInputElement>('speedRange');
const speedValue = byId<HTMLOutputElement>('speedValue');
const volumeRange = byId<HTMLInputElement>('volumeRange');
const volumeValue = byId<HTMLOutputElement>('volumeValue');
const volumeIcon = byId('volumeIcon');
const volumeIconUse = volumeIcon.querySelector('use');

const editorShell = byId('editorShell');
const highlightLayer = byId('highlightLayer');
const scriptInput = byId<HTMLTextAreaElement>('scriptInput');
const fieldAlert = byId('fieldAlert');
const fieldAlertText = byId('fieldAlertText');
const wordCount = byId('wordCount');
const charCount = byId('charCount');
const estTime = byId('estTime');
const clearBtn = byId<HTMLButtonElement>('clearBtn');

const avatarPicker = byId('avatarPicker');
const voicePanelNote = byId('voicePanelNote');
const voiceFilters = byId('voiceFilters');
const voiceGrid = byId('voiceGrid');
const devicePanel = byId('devicePanel');
const deviceVoiceSelect = byId<HTMLSelectElement>('deviceVoiceSelect');
const deviceEmpty = byId('deviceEmpty');

const themeToggle = byId<HTMLButtonElement>('themeToggle');
const toast = byId('toast');
const toastIcon = byId('toastIcon');
const toastIconUse = toastIcon.querySelector('use');
const toastText = byId('toastText');
const year = byId('year');

const sampleChips = Array.from(document.querySelectorAll<HTMLButtonElement>('.chip[data-sample]'));
const filterChips = Array.from(document.querySelectorAll<HTMLButtonElement>('.filter-chip'));
const engineRadios = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="engine"]'));

/* ==========================================================================
 * Application state
 * ========================================================================== */

type UiState = 'idle' | 'loading' | 'generating' | 'playing' | 'paused' | 'error';
type ToastKind = 'success' | 'error' | 'info';

interface ChunkAudio {
  url: string;
  duration: number;
  envelope: Float32Array;
}

interface Session {
  id: number;
  engine: EngineKind;
  raw: string;
  chunks: Chunk[];
  /** Neural voice used for requests that haven't started generating yet. */
  voice: string;
  /** Chunk currently highlighted / being prepared / playing. */
  index: number;
  /** Incremented whenever the current playback run must be abandoned. */
  run: number;
  cache: Map<number, ChunkAudio>;
  pending: Map<number, Promise<ChunkAudio>>;
  audioInterrupt: (() => void) | null;
  deviceInterrupt: (() => void) | null;
  started: boolean;
  anyPlayed: boolean;
  baseSource: number;
  devicePlayedSec: number;
  deviceBoundarySeen: boolean;
  deviceNeedsDelay: boolean;
}

const SPEED_MIN = LIMITS.speedMin;
const SPEED_MAX = LIMITS.speedMax;
const SPEED_STEP = LIMITS.speedStep;
const ENVELOPE_FPS = 50;
const RING_CIRCUMFERENCE = 326.73;
const BASE_URL = import.meta.env.BASE_URL;

const loaded = loadPreferences();

let state: UiState = 'idle';
let theme: 'dark' | 'light' =
  document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
let avatarId: AvatarId = getAvatar(loaded.avatar ?? LIMITS.defaultAvatar).id;
let voiceId: string = getVoice(loaded.voice ?? LIMITS.defaultVoice).id;
let engine: EngineKind = loaded.engine === 'device' ? 'device' : 'neural';
let speed: number = clamp(
  roundToStep(loaded.speed ?? LIMITS.defaultSpeed, SPEED_STEP),
  SPEED_MIN,
  SPEED_MAX,
);
let volume: number = clamp(Math.round(loaded.volume ?? LIMITS.defaultVolume), 0, 100);
let filter: Preferences['filter'] = loaded.filter ?? 'all';
let savedDeviceVoiceKey = loaded.deviceVoice ?? '';

let active: Session | null = null;
let activeId = 0;
let sessionSeq = 0;

let deviceVoices: SpeechSynthesisVoice[] = [];
let deviceVoiceSel: SpeechSynthesisVoice | null = null;
let waitingForVoices = false;

let level = 0;
let lastFrameAt = 0;
let audioClaimed = false;
/** True once the worker has the Kokoro model in memory, so later plays skip the loader. */
let modelReady = false;
let toastTimer = 0;
let loaderSlowTimer = 0;
let loaderPercentShown = 0;

let lastProgressPct = -1;
let lastElapsedText = '';
let lastTotalText = '';

const neural = new NeuralClient(BASE_URL);
const devicePlayer = new DevicePlayer();
let reader: ReaderController | null = null;
const highlights = new HighlightController(scriptInput, highlightLayer);
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const visualizer = new StageVisualizer(waveCanvas, stage, reducedMotion);
const rig = new AvatarRig(avatarMount, reducedMotion);

const audio = new Audio();
audio.preload = 'auto';
audio.hidden = true;
audio.id = 'voxaraAudio';
document.body.appendChild(audio);
{
  const pitchy = audio as HTMLAudioElement & {
    preservesPitch?: boolean;
    mozPreservesPitch?: boolean;
    webkitPreservesPitch?: boolean;
  };
  pitchy.preservesPitch = true;
  pitchy.mozPreservesPitch = true;
  pitchy.webkitPreservesPitch = true;
}

/* ==========================================================================
 * Preferences, theme & toasts
 * ========================================================================== */

function savePrefs(): void {
  savePreferences({
    theme,
    avatar: avatarId,
    voice: voiceId,
    engine,
    speed,
    volume,
    filter,
    deviceVoice: savedDeviceVoiceKey,
  });
}

function showToast(message: string, kind: ToastKind = 'success'): void {
  toastText.textContent = message;
  toast.classList.toggle('is-error', kind === 'error');
  toast.classList.toggle('is-info', kind === 'info');
  setUseIcon(toastIconUse, kind === 'error' ? 'i-alert' : kind === 'info' ? 'i-info' : 'i-check');
  toast.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(
    () => {
      toast.hidden = true;
    },
    kind === 'error' ? 6500 : kind === 'info' ? 6200 : 4200,
  );
}

function applyTheme(next: 'dark' | 'light', persist = true): void {
  theme = next;
  document.documentElement.dataset.theme = next;
  const label = next === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  themeToggle.setAttribute('aria-label', label);
  themeToggle.title = label;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', next === 'dark' ? '#080b16' : '#f6f2ea');
  if (persist) savePrefs();
}

/* ==========================================================================
 * Hidden audio element helpers (neural playback)
 * ========================================================================== */

let silentWavCache = '';

function getSilentWavUrl(): string {
  if (silentWavCache) return silentWavCache;
  const sampleRate = 8000;
  const samples = 320; // 40 ms of silence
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
  silentWavCache = `data:audio/wav;base64,${btoa(binary)}`;
  return silentWavCache;
}

function applyAudioSettings(): void {
  try {
    audio.playbackRate = speed;
    const pitchy = audio as HTMLAudioElement & {
      preservesPitch?: boolean;
      mozPreservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    pitchy.preservesPitch = true;
    pitchy.mozPreservesPitch = true;
    pitchy.webkitPreservesPitch = true;
    audio.volume = clamp(volume / 100, 0, 1);
  } catch {
    /* Audio settings are best-effort. */
  }
}

/**
 * Called synchronously inside the Play click. Browsers only allow an audio
 * element that started inside a user gesture to keep playing later — and
 * neural generation takes a few seconds, so we "unlock" it with 40 ms of
 * silence now and reuse the same element for the generated speech.
 */
function unlockAudio(): void {
  audioClaimed = false;
  try {
    audio.pause();
    audio.src = getSilentWavUrl();
    audio.volume = 0;
    const release = (): void => {
      if (audioClaimed) return;
      try {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      } catch {
        /* ignore */
      }
      applyAudioSettings();
    };
    const attempt = audio.play();
    if (attempt && typeof attempt.then === 'function') {
      attempt.then(release).catch(release);
    } else {
      release();
    }
  } catch {
    try {
      audio.removeAttribute('src');
    } catch {
      /* ignore */
    }
    applyAudioSettings();
  }
}

function resetAudioElement(): void {
  try {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  } catch {
    /* ignore */
  }
  applyAudioSettings();
}

function mapAudioPlayError(error: unknown): Error {
  const name = error && typeof error === 'object' ? (error as { name?: string }).name : '';
  if (name === 'NotAllowedError') {
    const blocked = new Error('Your browser blocked audio playback.');
    blocked.name = 'NotAllowedError';
    return blocked;
  }
  if (name === 'NotSupportedError') {
    return new Error('This browser could not decode the generated audio.');
  }
  if (name === 'AbortError') {
    return makeAbortError();
  }
  return new Error('Audio playback could not be started.');
}

/* ==========================================================================
 * Overlays & progress UI
 * ========================================================================== */

function setLoaderProgress(percent: number): void {
  const p = clamp(Math.round(percent), 0, 100);
  loaderPercentShown = Math.max(loaderPercentShown, p);
  loaderProgress.style.strokeDashoffset = String(
    RING_CIRCUMFERENCE * (1 - loaderPercentShown / 100),
  );
  loaderPercent.textContent = `${loaderPercentShown}%`;
  loaderBarFill.style.width = `${loaderPercentShown}%`;
  loaderBar.setAttribute('aria-valuenow', String(loaderPercentShown));
  loaderBar.setAttribute('aria-valuetext', `${loaderPercentShown} percent`);
}

function showLoaderOverlay(): void {
  loaderPercentShown = 0;
  setLoaderProgress(0);
  loaderDetail.textContent =
    'One-time ~110 MB download (voice model + speech runtime) from this site. Cached for next time.';
  stageLoader.classList.remove('is-slow');
  stageLoader.hidden = false;
  window.clearTimeout(loaderSlowTimer);
  loaderSlowTimer = window.setTimeout(() => {
    if (state !== 'loading' || stageLoader.hidden) return;
    stageLoader.classList.add('is-slow');
    if (loaderPercentShown < 5) {
      loaderDetail.textContent =
        'Still waking the voice engine — first launch is the slowest. Press Stop to cancel.';
    }
  }, 7000);
}

function hideLoader(): void {
  window.clearTimeout(loaderSlowTimer);
  stageLoader.hidden = true;
  stageLoader.classList.remove('is-slow');
}

function showErrorOverlay(title: string, detail: string, engineKind: EngineKind): void {
  stageErrorTitle.textContent = title;
  stageErrorDetail.textContent = detail;
  fallbackBtn.hidden = engineKind !== 'neural';
  stageLoader.hidden = true;
  stageError.hidden = false;
}

function hideErrorOverlay(): void {
  stageError.hidden = true;
}

function updateProgressUi(percent: number, elapsedSec: number, totalSec: number): void {
  const pct = clamp(percent, 0, 100);
  const pctRounded = Math.round(pct * 10) / 10;
  if (pctRounded !== lastProgressPct) {
    lastProgressPct = pctRounded;
    progressFill.style.width = `${pct.toFixed(1)}%`;
    progressTrack.setAttribute('aria-valuenow', String(Math.round(pct)));
  }
  const elapsedLabel = formatTime(elapsedSec);
  if (elapsedLabel !== lastElapsedText) {
    lastElapsedText = elapsedLabel;
    timeElapsed.textContent = elapsedLabel;
  }
  const totalLabel = formatTime(totalSec);
  if (totalLabel !== lastTotalText) {
    lastTotalText = totalLabel;
    timeTotal.textContent = totalLabel;
  }
}

function forceProgressUi(percent: number, elapsedSec: number, totalSec: number): void {
  lastProgressPct = -1;
  lastElapsedText = '';
  lastTotalText = '';
  updateProgressUi(percent, elapsedSec, totalSec);
}

function defaultCaption(): string {
  return `Press play and ${getAvatar(avatarId).name} will bring your words to life.`;
}

function setCaption(text: string): void {
  stageCaption.textContent = text;
}

/* ==========================================================================
 * State machine → UI sync
 * ========================================================================== */

function chunkEffectiveDuration(chunk: Chunk): number {
  return chunk.duration > 0 ? chunk.duration : estimateChunkDuration(chunk);
}

function updateChunkStatus(): void {
  const s = active;
  if (state === 'loading') {
    chunkStatus.textContent = 'Fetching voice model (one-time download)';
    return;
  }
  if (!s || s.index < 0) return;
  const total = s.chunks.length;
  const n = Math.min(total, s.index + 1);
  if (state === 'playing') {
    chunkStatus.textContent = `Sentence ${n} of ${total}`;
  } else if (state === 'paused') {
    chunkStatus.textContent = `Paused · sentence ${n} of ${total}`;
  } else if (state === 'generating') {
    chunkStatus.textContent = `Composing sentence ${n} of ${total}…`;
  }
}

function setState(next: UiState): void {
  state = next;
  stageCard.dataset.state = next;

  const activeEngine = active?.engine ?? engine;
  statusText.textContent =
    next === 'idle'
      ? 'Ready'
      : next === 'loading'
        ? 'Loading voice'
        : next === 'generating'
          ? 'Composing'
          : next === 'playing'
            ? activeEngine === 'device'
              ? 'Speaking · device'
              : 'Speaking'
            : next === 'paused'
              ? 'Paused'
              : 'Needs attention';

  const idle = next === 'idle';
  playBtn.disabled = !idle;
  playBtn.classList.toggle('is-dim', !idle);
  pauseBtn.disabled = next !== 'playing';
  resumeBtn.disabled = next !== 'paused';
  stopBtn.disabled = idle;
  restartBtn.disabled = !(next === 'playing' || next === 'paused');
  pauseBtn.classList.toggle('is-primary', next === 'playing');
  resumeBtn.classList.toggle('is-primary', next === 'paused');
  stage.dataset.speaking = next === 'playing' ? 'true' : 'false';

  if (next !== 'loading') hideLoader();

  if (next === 'error') {
    chunkStatus.textContent = 'Playback interrupted';
  } else if (next !== 'idle') {
    updateChunkStatus();
  }
}

function resetPlaybackUi(finished = false): void {
  setCaption(defaultCaption());
  chunkStatus.textContent = finished
    ? 'Finished — press Play to hear it again'
    : 'Ready when you are';
  const est = estimateListenSeconds(scriptInput.value, Math.max(0.1, speed));
  forceProgressUi(0, 0, est);
}

/* ==========================================================================
 * Avatar & voice pickers
 * ========================================================================== */

function renderAvatarPicker(): void {
  avatarPicker.replaceChildren();
  for (const avatar of AVATARS) {
    const label = createEl('label', `avatar-option avatar-tone-${avatar.id}`);
    const input = createEl('input');
    input.type = 'radio';
    input.name = 'avatar';
    input.value = avatar.id;
    input.checked = avatar.id === avatarId;

    const inner = createEl('span', 'avatar-option-inner');
    const thumb = createEl('span', 'avatar-thumb');
    // Trusted, locally generated SVG from our own avatar definitions.
    thumb.innerHTML = renderAvatarSvg(avatar.id, { thumb: true });

    const text = createEl('span', 'avatar-option-text');
    text.append(
      createEl('strong', undefined, avatar.name),
      createEl('span', 'avatar-option-role', avatar.role),
      createEl('span', 'avatar-option-voice', `Pairs with ${getVoice(avatar.recommendedVoice).name}`),
    );
    const check = createEl('span', 'avatar-option-check');
    check.appendChild(createIcon('i-check'));

    inner.append(thumb, text, check);
    label.append(input, inner);
    input.addEventListener('change', () => {
      if (input.checked) selectAvatar(avatar.id);
    });
    avatarPicker.appendChild(label);
  }
}

function syncAvatarPicker(): void {
  const inputs = avatarPicker.querySelectorAll<HTMLInputElement>('input[name="avatar"]');
  inputs.forEach((input) => {
    input.checked = input.value === avatarId;
  });
}

function selectAvatar(id: string, persist = true): void {
  const next = getAvatar(id);
  if (next.id === avatarId && rig.avatarId === next.id) {
    syncAvatarPicker();
    return;
  }
  avatarId = next.id;
  rig.mountAvatar(next.id, { enter: true });
  stage.style.setProperty('--avatar-a', next.accentA);
  stage.style.setProperty('--avatar-b', next.accentB);
  visualizer.setAccent(next.accentA, next.accentB);
  avatarName.textContent = next.name;
  avatarRole.textContent = next.role;
  syncAvatarPicker();
  if (state === 'idle') setCaption(defaultCaption());
  if (persist) savePrefs();
}

function renderVoicePicker(): void {
  voiceGrid.replaceChildren();
  const visible = VOICES.filter((voice) => filter === 'all' || voice.accent === filter.toUpperCase());

  for (const voice of visible) {
    const label = createEl('label', 'voice-card');
    const input = createEl('input');
    input.type = 'radio';
    input.name = 'voice';
    input.value = voice.id;
    input.checked = voice.id === voiceId;

    const inner = createEl('span', 'voice-card-inner');
    const sigil = createEl('span', `voice-sigil sigil-${voice.sigil}`);
    sigil.appendChild(createIcon('i-wave'));

    const text = createEl('span', 'voice-text');
    const name = createEl('span', 'voice-name', voice.name);
    const meta = createEl('span', 'voice-meta', `${voice.accentLabel} · ${voice.gender} · ${voice.vibe}`);
    meta.title = `${voice.accentLabel} ${voice.gender} voice — ${voice.vibe}`;
    text.append(name, meta);

    const check = createEl('span', 'voice-check');
    check.appendChild(createIcon('i-check'));

    inner.append(sigil, text, check);
    label.append(input, inner);
    label.title = `${voice.name} — ${voice.vibe}`;
    input.addEventListener('change', () => {
      if (input.checked) selectVoice(voice.id);
    });
    voiceGrid.appendChild(label);
  }
}

function syncVoicePicker(): void {
  const inputs = voiceGrid.querySelectorAll<HTMLInputElement>('input[name="voice"]');
  inputs.forEach((input) => {
    input.checked = input.value === voiceId;
  });
}

function syncFilterChips(): void {
  for (const chip of filterChips) {
    const isActive = chip.dataset.filter === filter;
    chip.classList.toggle('is-active', isActive);
    chip.setAttribute('aria-pressed', String(isActive));
  }
}

function updateVoiceBadge(): void {
  if (engine === 'neural') {
    const voice = getVoice(voiceId);
    voiceNameBadge.textContent = `${voice.name} · ${voice.accent}`;
    return;
  }
  const voice = currentDeviceVoice();
  voiceNameBadge.textContent = voice ? truncate(voice.name || 'Device voice', 26) : 'No device voices';
}

function selectVoice(id: string): void {
  const voice = getVoice(id);
  if (voice.id === voiceId) {
    syncVoicePicker();
    return;
  }
  voiceId = voice.id;
  savePrefs();
  syncVoicePicker();
  updateVoiceBadge();

  if (active && active.engine === 'neural') {
    if (state === 'playing' || state === 'paused') {
      applyNeuralVoiceChange(active);
      showToast(`${voice.name} takes over from the next sentence.`, 'info');
    } else if (state === 'loading' || state === 'generating') {
      applyNeuralVoiceChange(active);
    }
  }
  // The reader shares the voice/Voice library with the studio.
  reader?.onStudioVoiceChanged();
}

function setFilter(next: Preferences['filter']): void {
  if (filter === next) return;
  filter = next;
  savePrefs();
  syncFilterChips();
  renderVoicePicker();

  if (filter !== 'all') {
    const accent = filter.toUpperCase();
    if (getVoice(voiceId).accent !== accent) {
      const replacement = VOICES.find((voice) => voice.accent === accent);
      if (replacement) selectVoice(replacement.id);
    }
  }
}

function syncEngineRadios(): void {
  for (const radio of engineRadios) radio.checked = radio.value === engine;
}

function applyEngineUi(): void {
  const isNeural = engine === 'neural';
  setUseIcon(pluginBadgeUse, isNeural ? 'i-cpu' : 'i-headphones');
  engineBadgeText.textContent = isNeural ? 'Neural AI · on-device' : 'Device voices · system';
  voiceFilters.hidden = !isNeural;
  voiceGrid.hidden = !isNeural;
  devicePanel.hidden = isNeural;
  voicePanelNote.textContent = isNeural
    ? 'Kokoro-82M neural voices. Pick a voice — it applies from the very next sentence.'
    : 'Voices supplied by your browser and operating system. They start instantly with no model download, and each sentence uses your current pick.';
  updateVoiceBadge();
  if (state === 'idle') setCaption(defaultCaption());
}

function setEngine(next: EngineKind): void {
  if (engine === next) {
    syncEngineRadios();
    return;
  }
  // Switching engines always ends the current performance cleanly. This also
  // clears the error overlay when switching away from a failed neural load.
  if (state !== 'idle') stopPlayback();
  engine = next;
  savePrefs();
  syncEngineRadios();
  applyEngineUi();
  reader?.onStudioEngineChanged();
  if (engine === 'device') void refreshDeviceVoices();
}

/* ==========================================================================
 * Device (Web Speech API) voices
 * ========================================================================== */

function currentDeviceVoice(): SpeechSynthesisVoice | null {
  if (deviceVoiceSel) return deviceVoiceSel;
  return deviceVoices[0] ?? null;
}

function chooseDeviceVoice(): void {
  if (deviceVoices.length === 0) {
    deviceVoiceSel = null;
    return;
  }
  const byKey = savedDeviceVoiceKey
    ? deviceVoices.find((voice) => deviceVoiceKey(voice) === savedDeviceVoiceKey)
    : null;
  const stillThere = deviceVoiceSel
    ? deviceVoices.find((voice) => deviceVoiceKey(voice) === deviceVoiceKey(deviceVoiceSel as SpeechSynthesisVoice))
    : null;
  deviceVoiceSel = byKey ?? stillThere ?? deviceVoices[0];
  savedDeviceVoiceKey = deviceVoiceKey(deviceVoiceSel);
}

function renderDeviceVoices(): void {
  deviceVoiceSelect.replaceChildren();
  if (deviceVoices.length === 0) {
    const placeholder = new Option('No voices available', '');
    placeholder.disabled = true;
    placeholder.selected = true;
    deviceVoiceSelect.add(placeholder);
    deviceVoiceSelect.disabled = true;
    deviceEmpty.hidden = false;
  } else {
    for (const voice of deviceVoices) {
      deviceVoiceSelect.add(new Option(deviceVoiceLabel(voice), deviceVoiceKey(voice)));
    }
    deviceVoiceSelect.disabled = false;
    deviceEmpty.hidden = true;
    if (deviceVoiceSel) deviceVoiceSelect.value = deviceVoiceKey(deviceVoiceSel);
  }
  updateVoiceBadge();
  reader?.syncFromStudio();
}

function onVoicesChanged(): void {
  if (!isSpeechSupported()) return;
  const next = sortDeviceVoices(readDeviceVoices());
  if (next.length === 0) return;
  deviceVoices = next;
  chooseDeviceVoice();
  renderDeviceVoices();
}

async function refreshDeviceVoices(): Promise<void> {
  if (!isSpeechSupported()) {
    deviceVoices = [];
    deviceVoiceSel = null;
    renderDeviceVoices();
    return;
  }
  deviceVoices = sortDeviceVoices(readDeviceVoices());
  chooseDeviceVoice();
  renderDeviceVoices();
  if (deviceVoices.length > 0) return;

  const waited = await waitForDeviceVoices(2200);
  if (waited.length > 0) {
    deviceVoices = sortDeviceVoices(waited);
    chooseDeviceVoice();
    renderDeviceVoices();
  }
}

function onDeviceVoiceSelect(): void {
  const key = deviceVoiceSelect.value;
  const match = deviceVoices.find((voice) => deviceVoiceKey(voice) === key) ?? null;
  if (!match) return;
  deviceVoiceSel = match;
  savedDeviceVoiceKey = deviceVoiceKey(match);
  savePrefs();
  updateVoiceBadge();
  reader?.syncFromStudio();
}

/* ==========================================================================
 * Script editor
 * ========================================================================== */

function clearFieldError(): void {
  fieldAlert.hidden = true;
  fieldAlertText.textContent = '';
  editorShell.classList.remove('is-invalid');
  scriptInput.removeAttribute('aria-invalid');
}

function showFieldError(message: string): void {
  fieldAlertText.textContent = message;
  fieldAlert.hidden = false;
  scriptInput.setAttribute('aria-invalid', 'true');
  editorShell.classList.remove('is-invalid');
  // Force a reflow so the shake animation replays on repeated invalid attempts.
  void editorShell.offsetWidth;
  editorShell.classList.add('is-invalid');
  scriptInput.focus();
}

function syncSampleChips(): void {
  const value = scriptInput.value;
  for (const chip of sampleChips) {
    const sample = getSample(chip.dataset.sample ?? '');
    chip.classList.toggle('is-active', sample.text === value);
  }
}

function refreshEstimateText(): void {
  const text = scriptInput.value;
  const est = estimateListenSeconds(text, Math.max(0.1, speed));
  estTime.textContent = text.trim() ? `≈ ${formatTime(est)} listen` : '≈ 0:00 listen';
}

function updateEditorMeta(): void {
  const text = scriptInput.value;
  wordCount.textContent = String(countWords(text));
  charCount.textContent = text.length.toLocaleString('en-US');
  refreshEstimateText();
  if (state === 'idle') {
    updateProgressUi(0, 0, estimateListenSeconds(text, Math.max(0.1, speed)));
  }
}

function onScriptInput(): void {
  clearFieldError();
  if (state !== 'idle') {
    stopPlayback();
  }
  syncSampleChips();
  updateEditorMeta();
}

function loadSample(id: string): void {
  const sample = getSample(id);
  if (state !== 'idle') stopPlayback();
  scriptInput.value = sample.text;
  clearFieldError();
  syncSampleChips();
  updateEditorMeta();
  scriptInput.focus();
  scriptInput.setSelectionRange(sample.text.length, sample.text.length);
  scriptInput.scrollTop = 0;
  highlightLayer.scrollTop = 0;
}

function clearScript(): void {
  if (state !== 'idle') stopPlayback();
  scriptInput.value = '';
  clearFieldError();
  syncSampleChips();
  updateEditorMeta();
  highlightLayer.scrollTop = 0;
  scriptInput.focus();
}

/* ==========================================================================
 * Speed & volume controls
 * ========================================================================== */

function formatSpeed(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded * 10) ? `${rounded.toFixed(1)}×` : `${rounded}×`;
}

function renderSpeed(): void {
  speedValue.textContent = formatSpeed(speed);
  speedRange.value = String(speed);
  const fill = ((speed - SPEED_MIN) / (SPEED_MAX - SPEED_MIN)) * 100;
  speedRange.style.setProperty('--fill', `${clamp(fill, 0, 100).toFixed(1)}%`);
  speedRange.setAttribute('aria-valuetext', `${formatSpeed(speed).replace('×', '')} times speed`);
}

function onSpeedInput(): void {
  const raw = Number.parseFloat(speedRange.value);
  speed = clamp(
    roundToStep(Number.isFinite(raw) ? raw : LIMITS.defaultSpeed, SPEED_STEP),
    SPEED_MIN,
    SPEED_MAX,
  );
  renderSpeed();
  savePrefs();
  // Neural playback lives on an audio element, so speed changes are instant
  // and pitch-preserving. Device voices pick up the new rate next sentence.
  if (active?.engine === 'neural') applyAudioSettings();
  refreshEstimateText();
  if (state === 'idle') {
    updateProgressUi(0, 0, estimateListenSeconds(scriptInput.value, Math.max(0.1, speed)));
  } else if (state === 'paused' && active) {
    syncProgress(active);
  }
}

function renderVolume(): void {
  volumeValue.textContent = `${volume}%`;
  volumeRange.value = String(volume);
  volumeRange.style.setProperty('--fill', `${volume}%`);
  volumeRange.setAttribute('aria-valuetext', `${volume} percent`);
  setUseIcon(volumeIconUse, volume === 0 ? 'i-volume-x' : 'i-volume');
}

function onVolumeInput(): void {
  const raw = Number.parseInt(volumeRange.value, 10);
  volume = clamp(Number.isFinite(raw) ? raw : LIMITS.defaultVolume, 0, 100);
  renderVolume();
  savePrefs();
  applyAudioSettings();
  devicePlayer.setVolume(volume / 100);
  reader?.onStudioVolumeChanged();
}

/* ==========================================================================
 * Neural chunk cache
 * ========================================================================== */

function ensureNeuralChunk(session: Session, index: number): Promise<ChunkAudio> {
  const cached = session.cache.get(index);
  if (cached) return Promise.resolve(cached);
  const pendingRequest = session.pending.get(index);
  if (pendingRequest) return pendingRequest;

  const chunk = session.chunks[index];
  const requestVoice = session.voice;
  let request!: Promise<ChunkAudio>;
  request = neural
    .generate(chunk.speech, requestVoice)
    .then((result) => {
      if (session.pending.get(index) === request) session.pending.delete(index);
      if (active !== session || session.id !== activeId || session.engine !== 'neural') {
        throw makeAbortError();
      }
      const url = URL.createObjectURL(new Blob([result.wav], { type: 'audio/wav' }));
      const data: ChunkAudio = { url, duration: result.duration, envelope: result.envelope };
      session.cache.set(index, data);
      assignTimings(chunk, result.duration);
      return data;
    })
    .catch((error: unknown) => {
      if (session.pending.get(index) === request) session.pending.delete(index);
      throw error;
    });
  session.pending.set(index, request);
  return request;
}

function prefetchChunk(session: Session, index: number): void {
  if (index < 0 || index >= session.chunks.length) return;
  if (session.cache.has(index) || session.pending.has(index)) return;
  // Errors are surfaced when playback actually reaches this sentence; the
  // prefetch itself only warms the cache while the current sentence plays.
  ensureNeuralChunk(session, index).catch(() => {
    /* handled later */
  });
}

function dropCacheFrom(session: Session, fromIndex: number): void {
  for (const [index, data] of [...session.cache]) {
    if (index >= fromIndex) {
      URL.revokeObjectURL(data.url);
      session.cache.delete(index);
    }
  }
}

function dropFutureCache(session: Session, afterIndex: number): void {
  for (const [index, data] of [...session.cache]) {
    if (index > afterIndex) {
      URL.revokeObjectURL(data.url);
      session.cache.delete(index);
    }
  }
}

/** Keeps memory bounded on very long scripts by releasing audio from earlier sentences. */
function evictBefore(session: Session, keepFrom: number): void {
  for (const [index, data] of [...session.cache]) {
    if (index < keepFrom) {
      URL.revokeObjectURL(data.url);
      session.cache.delete(index);
    }
  }
}

function disposeSession(session: Session): void {
  session.run += 1;
  if (session.audioInterrupt) {
    const interrupt = session.audioInterrupt;
    session.audioInterrupt = null;
    interrupt();
  }
  if (session.deviceInterrupt) {
    const interrupt = session.deviceInterrupt;
    session.deviceInterrupt = null;
    interrupt();
  }
  if (session.engine === 'neural') neural.cancelPending();
  session.pending.clear();
  for (const data of session.cache.values()) URL.revokeObjectURL(data.url);
  session.cache.clear();
}

/* ==========================================================================
 * Failure reporting
 * ========================================================================== */

function describeFailure(error: unknown, session: Session): { title: string; detail: string } {
  if (error instanceof Error && error.name === 'NotAllowedError') {
    return {
      title: 'Playback was blocked',
      detail:
        'Your browser paused the generated audio before it could start. Press “Try again” and allow sound for this page.',
    };
  }
  const rawMessage = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const technical = rawMessage ? truncate(collapseWhitespace(rawMessage), 150) : '';
  const suffix = technical ? ` (${technical})` : '';

  if (session.engine === 'neural' && error instanceof NeuralError) {
    if (error.phase === 'init') {
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      return {
        title: 'Voice engine couldn’t start',
        detail: offline
          ? `You appear to be offline, so the neural voice couldn’t be downloaded. Reconnect and try again, or switch to Device voices — they work without a download.${suffix}`
          : `The neural voice couldn’t be loaded. Check your connection and try again, or switch to Device voices for instant speech.${suffix}`,
      };
    }
    return {
      title: 'The voice stumbled mid-script',
      detail: `Sentence ${Math.max(1, session.index + 1)} couldn’t be synthesized. Try again from the start, choose another voice, or switch to Device voices.${suffix}`,
    };
  }
  if (technical) {
    return {
      title: 'Audio couldn’t play',
      detail: `Something interrupted playback. Press “Try again” to restart. (${technical})`,
    };
  }
  return {
    title: 'Audio couldn’t play',
    detail: 'Something interrupted playback. Press “Try again” to restart.',
  };
}

function handleSessionError(session: Session, error: unknown): void {
  active = null;
  activeId = 0;
  const engineKind = session.engine;
  // A worker crash or failed model init leaves no usable model in memory.
  if (error instanceof NeuralError && error.phase === 'init') modelReady = false;
  disposeSession(session);
  if (engineKind === 'neural') {
    neural.cancelPending();
    resetAudioElement();
  } else {
    devicePlayer.cancel();
  }
  audioClaimed = false;
  hideLoader();
  highlights.clear();
  resetPlaybackUi();
  const info = describeFailure(error, session);
  showErrorOverlay(info.title, info.detail, engineKind);
  setState('error');
}

function deviceErrorMessage(code: string): string {
  switch (code) {
    case 'not-allowed':
      return 'Your browser blocked speech playback. Check this site’s sound permissions and press “Try again”.';
    case 'language-unavailable':
    case 'voice-unavailable':
      return 'The selected device voice is unavailable. Pick another voice in the Voice library, or switch to Neural AI.';
    case 'network':
      return 'This device voice needs a network connection that isn’t available right now. Pick another voice or reconnect.';
    case 'audio-busy':
      return 'Audio output is busy. Close other apps using sound, then press “Try again”.';
    case 'synthesis-unavailable':
    case 'synthesis-failed':
      return 'Your browser’s speech engine couldn’t synthesize audio for this voice. Try another voice or switch to Neural AI.';
    default:
      return `Device speech failed (${code || 'unknown error'}). Try another voice or switch to Neural AI.`;
  }
}

function handleDeviceFailure(error: unknown): void {
  const session = active;
  active = null;
  activeId = 0;
  if (session) {
    session.run += 1;
    disposeSession(session);
  }
  devicePlayer.cancel();
  audioClaimed = false;
  hideLoader();
  highlights.clear();
  resetPlaybackUi();
  const code =
    (error as { code?: string } | null)?.code ??
    (error instanceof Error ? error.message : '') ??
    'synthesis-failed';
  showErrorOverlay('Device voice couldn’t speak', deviceErrorMessage(code), 'device');
  setState('error');
}

/* ==========================================================================
 * Neural playback loop
 * ========================================================================== */

function beginPlayingChunk(session: Session, index: number): void {
  session.index = index;
  session.started = true;
  session.anyPlayed = true;
  const chunk = session.chunks[index];
  setCaption(chunk ? collapseWhitespace(chunk.text) : '');
  if (state !== 'playing') {
    setState('playing');
  } else {
    updateChunkStatus();
  }
}

function playNeuralChunk(session: Session, index: number, data: ChunkAudio, run: number): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    let settled = false;
    const isStale = (): boolean => active !== session || session.run !== run;
    const cleanup = (): void => {
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
      if (session.audioInterrupt === interrupt) session.audioInterrupt = null;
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
      session.started = false;
      settle(true);
    };
    const onError = (): void => {
      fail(new Error('The generated audio could not be played.'));
    };
    const interrupt = (): void => settle(false);
    session.audioInterrupt = interrupt;

    audioClaimed = true;
    try {
      audio.pause();
    } catch {
      /* ignore */
    }
    audio.src = data.url;
    applyAudioSettings();
    try {
      audio.currentTime = 0;
    } catch {
      /* ignore */
    }
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);

    let attempt: Promise<void> | undefined;
    try {
      attempt = audio.play();
    } catch (error) {
      fail(mapAudioPlayError(error));
      return;
    }

    const started = (): void => {
      if (settled || isStale()) return;
      beginPlayingChunk(session, index);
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

async function runNeural(session: Session, fromIndex: number, run: number): Promise<void> {
  const isStale = (): boolean => active !== session || session.run !== run;
  try {
    for (let i = fromIndex; i < session.chunks.length; i++) {
      if (isStale()) return;
      session.index = i;
      session.started = false;
      session.devicePlayedSec = 0;
      highlights.setActiveChunk(i);
      highlights.clearActiveWord();

      const cached = session.cache.get(i);
      if (!cached && state !== 'loading') {
        setState('generating');
        if (!session.anyPlayed) setCaption('Composing your words into speech…');
      } else {
        updateChunkStatus();
      }

      const data = await ensureNeuralChunk(session, i);
      if (isStale()) return;

      // Synthesize the next sentence while this one is playing.
      prefetchChunk(session, i + 1);

      const completed = await playNeuralChunk(session, i, data, run);
      if (isStale()) return;
      if (!completed) return;

      session.started = false;
      session.baseSource += chunkEffectiveDuration(session.chunks[i]);
      highlights.clearActiveWord();
      evictBefore(session, i - 2);
    }
    if (isStale()) return;
    finishPlayback(session);
  } catch (error) {
    if (isStale()) return;
    if (isAbortError(error)) return;
    handleSessionError(session, error);
  }
}

function applyNeuralVoiceChange(session: Session): void {
  if (session.engine !== 'neural') return;
  const nextVoice = voiceId;
  if (session.voice === nextVoice) return;
  session.voice = nextVoice;

  if (state === 'loading' || state === 'generating') {
    const index = state === 'loading' ? 0 : Math.max(0, session.index);
    dropCacheFrom(session, index);
    restartNeuralFrom(session, index);
    return;
  }
  if (state === 'playing' || state === 'paused') {
    neural.cancelPending();
    session.pending.clear();
    dropFutureCache(session, session.index);
    if (state === 'playing') prefetchChunk(session, session.index + 1);
  }
}

function restartNeuralFrom(session: Session, index: number): void {
  const wasLoading = state === 'loading';
  session.run += 1;
  neural.cancelPending();
  session.pending.clear();
  if (session.audioInterrupt) {
    const interrupt = session.audioInterrupt;
    session.audioInterrupt = null;
    interrupt();
  }
  try {
    audio.pause();
  } catch {
    /* ignore */
  }
  session.started = false;
  session.devicePlayedSec = 0;
  session.baseSource = 0;
  for (let k = 0; k < index && k < session.chunks.length; k++) {
    session.baseSource += chunkEffectiveDuration(session.chunks[k]);
  }
  session.index = clamp(index, 0, Math.max(0, session.chunks.length - 1));
  highlights.clearActiveWord();
  if (!wasLoading) {
    setState('generating');
    updateChunkStatus();
  }
  void runNeural(session, index, session.run);
}

/* ==========================================================================
 * Device (Web Speech API) playback loop
 * ========================================================================== */

function findWordByCharIndex(chunk: Chunk, charIndex: number): number {
  if (chunk.words.length === 0) return -1;
  let found = 0;
  for (let i = 0; i < chunk.words.length; i++) {
    if (chunk.words[i].localStart <= charIndex + 1) found = i;
    else break;
  }
  return found;
}

function speakDeviceChunk(session: Session, index: number, run: number): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    const chunk = session.chunks[index];
    let settled = false;
    const settle = (completed: boolean): void => {
      if (settled) return;
      settled = true;
      if (session.deviceInterrupt === interrupt) session.deviceInterrupt = null;
      resolve(completed);
    };
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      if (session.deviceInterrupt === interrupt) session.deviceInterrupt = null;
      reject(error);
    };
    const interrupt = (): void => settle(false);
    session.deviceInterrupt = interrupt;
    session.deviceBoundarySeen = false;
    session.devicePlayedSec = 0;

    devicePlayer.speak(
      chunk.deviceText,
      { voice: currentDeviceVoice(), rate: speed, volume: volume / 100 },
      {
        onStart: () => {
          if (settled || active !== session || session.run !== run) return;
          session.devicePlayedSec = 0;
          beginPlayingChunk(session, index);
        },
        onBoundary: (charIndex) => {
          if (settled || active !== session || session.run !== run) return;
          session.deviceBoundarySeen = true;
          const wordIndex = findWordByCharIndex(chunk, charIndex);
          if (wordIndex >= 0) highlights.setActiveWord(index, wordIndex);
        },
        onEnd: () => {
          if (active !== session || session.run !== run) {
            settle(false);
            return;
          }
          session.started = false;
          settle(true);
        },
        onError: (code) => {
          if (active !== session || session.run !== run) {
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

async function runDevice(session: Session, fromIndex: number, run: number): Promise<void> {
  const isStale = (): boolean => active !== session || session.run !== run;
  for (let i = fromIndex; i < session.chunks.length; i++) {
    if (isStale()) return;
    session.index = i;
    session.started = false;
    session.devicePlayedSec = 0;
    highlights.setActiveChunk(i);
    highlights.clearActiveWord();

    if (state !== 'generating') setState('generating');
    else updateChunkStatus();
    if (!session.anyPlayed) setCaption('Preparing the device voice…');
    else setCaption(`Composing sentence ${i + 1} of ${session.chunks.length}…`);

    // Chrome can drop an utterance queued in the same tick as cancel(); give
    // restarts a short moment before speaking again.
    if (session.deviceNeedsDelay) {
      session.deviceNeedsDelay = false;
      await sleep(90);
      if (isStale()) return;
    }

    let completed = false;
    try {
      completed = await speakDeviceChunk(session, i, run);
    } catch (error) {
      if (isStale()) return;
      if (isAbortError(error)) return;
      handleDeviceFailure(error);
      return;
    }
    if (isStale()) return;
    if (!completed) return;

    session.started = false;
    session.baseSource += estimateChunkDuration(session.chunks[i]);
    session.devicePlayedSec = 0;
    highlights.clearActiveWord();
  }
  if (isStale()) return;
  finishPlayback(session);
}

/* ==========================================================================
 * Progress calculation
 * ========================================================================== */

function syncProgress(session: Session): void {
  if (session.index < 0) return;
  let total = 0;
  for (const chunk of session.chunks) total += chunkEffectiveDuration(chunk);

  let elapsed = session.baseSource;
  const current = session.chunks[session.index];
  if (current && session.started) {
    if (session.engine === 'neural') {
      const currentTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      elapsed += clamp(currentTime, 0, chunkEffectiveDuration(current));
    } else {
      elapsed += session.devicePlayedSec;
    }
  }
  elapsed = clamp(elapsed, 0, total);

  const shownSpeed = Math.max(0.1, speed);
  const percent = total > 0 ? (elapsed / total) * 100 : 0;
  updateProgressUi(percent, elapsed / shownSpeed, total / shownSpeed);
}

/* ==========================================================================
 * Transport controls
 * ========================================================================== */

function startPlayback(): void {
  if (state !== 'idle' && state !== 'error') return;
  if (state === 'error') {
    hideErrorOverlay();
    setState('idle');
    resetPlaybackUi();
  }
  clearFieldError();

  const raw = scriptInput.value;
  const validation = validateScript(raw);
  if (!validation.ok) {
    showFieldError(validation.error ?? 'Add some text to read aloud first.');
    return;
  }

  if (engine === 'device') {
    if (!isSpeechSupported()) {
      highlights.clear();
      resetPlaybackUi();
      showErrorOverlay(
        'Device voices aren’t supported',
        'This browser doesn’t expose the Web Speech API. Switch to Neural AI in the Voice library — it runs fully on-device with WebAssembly.',
        'device',
      );
      setState('error');
      return;
    }
    if (deviceVoices.length === 0) {
      deviceVoices = sortDeviceVoices(readDeviceVoices());
      if (deviceVoices.length > 0) {
        chooseDeviceVoice();
        renderDeviceVoices();
      }
    }
    if (deviceVoices.length === 0) {
      // Some browsers populate their voice list asynchronously. Give them a
      // moment instead of failing on an over-eager Play click.
      if (waitingForVoices) return;
      waitingForVoices = true;
      setState('generating');
      setCaption('Looking for device voices…');
      chunkStatus.textContent = 'Waiting for device voices…';
      void waitForDeviceVoices(1800).then((voices) => {
        waitingForVoices = false;
        if (active || state !== 'generating') return;
        if (voices.length > 0) {
          deviceVoices = sortDeviceVoices(voices);
          chooseDeviceVoice();
          renderDeviceVoices();
          setState('idle');
          resetPlaybackUi();
          startPlayback();
          return;
        }
        highlights.clear();
        resetPlaybackUi();
        showErrorOverlay(
          'No device voices found',
          'This browser didn’t report any installed voices. Switch back to Neural AI in the Voice library, or try a different browser.',
          'device',
        );
        setState('error');
      });
      return;
    }
  }

  const plan = prepareScript(raw);
  if (plan.chunks.length === 0) {
    showFieldError('No speakable words found. Add some letters or numbers to read aloud.');
    return;
  }

  // Only one voice can speak at a time: the studio takes over from the reader.
  reader?.stopForStudio();
  if (active) stopPlayback();
  audioClaimed = false;

  const session: Session = {
    id: ++sessionSeq,
    engine,
    raw,
    chunks: plan.chunks,
    voice: voiceId,
    index: -1,
    run: 1,
    cache: new Map(),
    pending: new Map(),
    audioInterrupt: null,
    deviceInterrupt: null,
    started: false,
    anyPlayed: false,
    baseSource: 0,
    devicePlayedSec: 0,
    deviceBoundarySeen: false,
    deviceNeedsDelay: false,
  };
  active = session;
  activeId = session.id;

  hideErrorOverlay();
  highlights.mount(raw, session.chunks);
  forceProgressUi(0, 0, plan.estimatedDuration / Math.max(0.1, speed));

  if (validation.warning) showToast(validation.warning, 'info');

  if (engine === 'neural') {
    unlockAudio(); // Must happen synchronously, inside the click gesture.
    if (modelReady) {
      hideLoader();
      setState('generating');
      setCaption('Composing your words into speech…');
    } else {
      showLoaderOverlay();
      setState('loading');
      setCaption('Waking up the neural voice…');
    }
    void runNeural(session, 0, session.run);
  } else {
    devicePlayer.cancel();
    setState('generating');
    void runDevice(session, 0, session.run);
  }
}

function pausePlayback(): void {
  const session = active;
  if (!session || state !== 'playing') return;
  if (session.engine === 'neural') {
    try {
      audio.pause();
    } catch {
      /* ignore */
    }
  } else {
    devicePlayer.pause();
  }
  setState('paused');
}

async function resumePlayback(): Promise<void> {
  const session = active;
  if (!session || state !== 'paused') return;
  if (session.engine === 'neural') {
    try {
      applyAudioSettings();
      await audio.play();
    } catch (error) {
      if (active !== session || state !== 'paused') return;
      const mapped = mapAudioPlayError(error);
      if (mapped.name === 'AbortError') return;
      handleSessionError(session, mapped);
      return;
    }
    if (active !== session || state !== 'paused') return;
    setState('playing');
  } else {
    devicePlayer.resume();
    setState('playing');
  }
}

function stopPlayback(): void {
  const session = active;
  active = null;
  activeId = 0;
  if (session) {
    disposeSession(session);
    if (session.engine === 'neural') resetAudioElement();
    else devicePlayer.cancel();
  } else {
    neural.cancelPending();
    if (audioClaimed) resetAudioElement();
    devicePlayer.cancel();
  }
  audioClaimed = false;
  hideLoader();
  hideErrorOverlay();
  highlights.clear();
  setState('idle');
  resetPlaybackUi();
}

function restartPlayback(): void {
  const session = active;
  if (!session || (state !== 'playing' && state !== 'paused')) return;
  highlights.clearActiveWord();

  if (session.engine === 'neural') {
    session.baseSource = 0;
    session.devicePlayedSec = 0;
    setCaption('Starting over from the beginning…');
    restartNeuralFrom(session, 0);
    return;
  }

  session.run += 1;
  devicePlayer.cancel();
  if (session.deviceInterrupt) {
    const interrupt = session.deviceInterrupt;
    session.deviceInterrupt = null;
    interrupt();
  }
  session.started = false;
  session.baseSource = 0;
  session.devicePlayedSec = 0;
  session.deviceNeedsDelay = true;
  setState('generating');
  setCaption('Starting over from the beginning…');
  void runDevice(session, 0, session.run);
}

function finishPlayback(session: Session): void {
  if (active !== session) return;
  active = null;
  activeId = 0;
  const engineKind = session.engine;
  disposeSession(session);
  if (engineKind === 'neural') resetAudioElement();
  else devicePlayer.cancel();
  audioClaimed = false;
  hideLoader();
  hideErrorOverlay();
  highlights.clear();
  setState('idle');
  resetPlaybackUi(true);
}

/* ==========================================================================
 * Neural worker callbacks
 * ========================================================================== */

neural.onProgress = (progress) => {
  reader?.notifyNeuralProgress(progress);
  if (state !== 'loading' || !active || active.engine !== 'neural') return;
  setLoaderProgress(progress.percent);
  if (progress.total > 0) {
    const loadedMb = Math.round(progress.loaded / 1048576);
    const totalMb = Math.max(1, Math.round(progress.total / 1048576));
    loaderDetail.textContent =
      progress.percent >= 100
        ? 'Starting the voice engine…'
        : `Downloading ${loadedMb} of ${totalMb} MB — one-time, then cached by your browser.`;
  }
};

neural.onSynthesizing = () => {
  // The model is loaded whenever synthesis starts, even if the reader asked for it.
  modelReady = true;
  reader?.notifyNeuralSynthesizing();
  const session = active;
  if (!session || session.engine !== 'neural') return;
  if (state === 'loading') {
    hideLoader();
    setState('generating');
    if (session.index <= 0 && !session.anyPlayed) {
      setCaption('Composing your words into speech…');
    }
  } else if (state === 'generating') {
    updateChunkStatus();
  }
};

/* ==========================================================================
 * Animation loop: level smoothing, lip-sync, highlights, progress
 * ========================================================================== */

function syntheticSpeechLevel(t: number): number {
  // Device voices expose no audio samples, so we drive the mouth with a
  // speech-like rhythm: fast syllables shaped into slower phrases.
  const syllable = Math.max(0, Math.sin(t * 10.7) * 0.55 + Math.sin(t * 6.9 + 1.3) * 0.3 + 0.35);
  const phrase = 0.55 + 0.45 * Math.max(0, Math.sin(t * 2.3 + 0.6) + 0.35);
  return clamp(syllable * phrase * 0.95 + 0.05, 0, 1);
}

function frame(now: number): void {
  window.requestAnimationFrame(frame);
  const dt = lastFrameAt > 0 ? Math.min(0.12, Math.max(0, (now - lastFrameAt) / 1000)) : 0;
  lastFrameAt = now;

  let target = 0;
  const session = active;
  if (session && state === 'playing') {
    if (session.engine === 'neural') {
      const chunk = session.chunks[session.index];
      if (chunk && session.started) {
        const envelope = session.cache.get(session.index)?.envelope;
        if (envelope && envelope.length > 0) {
          const currentTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
          const frameIndex = clamp(Math.floor(currentTime * ENVELOPE_FPS), 0, envelope.length - 1);
          target = envelope[frameIndex] ?? 0;
        }
      }
    } else {
      target = syntheticSpeechLevel(now / 1000);
    }
  }

  const factor = target > level ? 0.55 : 0.24;
  level += (target - level) * factor;
  if (level < 0.004 && target === 0) level = 0;
  level = clamp(level, 0, 1);

  if (session) {
    if (session.engine === 'device' && state === 'playing' && session.started) {
      const chunk = session.chunks[session.index];
      if (chunk) {
        const est = estimateChunkDuration(chunk);
        session.devicePlayedSec = Math.min(est, session.devicePlayedSec + dt * speed);
        if (!session.deviceBoundarySeen) {
          const wordIndex = findWordAt(chunk.words, session.devicePlayedSec);
          if (wordIndex >= 0) highlights.setActiveWord(session.index, wordIndex);
        }
      }
    } else if (session.engine === 'neural' && state === 'playing' && session.started) {
      const chunk = session.chunks[session.index];
      if (chunk) {
        const currentTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
        const wordIndex = findWordAt(chunk.words, currentTime);
        if (wordIndex >= 0) highlights.setActiveWord(session.index, wordIndex);
      }
    }

    if (state === 'playing' || state === 'paused' || state === 'generating') {
      syncProgress(session);
    }
  }

  rig.tick(now);
  rig.pose(now, level, state === 'playing');
  visualizer.render(now, level, state === 'playing');
}

/* ==========================================================================
 * Event wiring
 * ========================================================================== */

function onRetry(): void {
  if (state !== 'error') return;
  hideErrorOverlay();
  startPlayback();
}

function onFallback(): void {
  if (state !== 'error') return;
  setEngine('device');
  showToast('Switched to Device voices — press Play to continue.', 'info');
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'Escape') {
    if (reader?.handleEscape()) {
      event.preventDefault();
    } else if (state !== 'idle') {
      event.preventDefault();
      stopPlayback();
    } else if (!toast.hidden) {
      toast.hidden = true;
    }
    return;
  }
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === 'Enter') {
    event.preventDefault();
    // Keyboard focus decides which player the shortcut controls.
    const target = event.target instanceof Node ? event.target : null;
    if (reader && (reader.containsNode(target) || reader.isActive())) {
      reader.toggleKeyboardPlayback();
      return;
    }
    if (state === 'idle' || state === 'error') startPlayback();
    else if (state === 'playing') pausePlayback();
    else if (state === 'paused') void resumePlayback();
  }
}

function wireEvents(): void {
  playBtn.addEventListener('click', startPlayback);
  pauseBtn.addEventListener('click', pausePlayback);
  resumeBtn.addEventListener('click', () => {
    void resumePlayback();
  });
  stopBtn.addEventListener('click', stopPlayback);
  restartBtn.addEventListener('click', restartPlayback);
  retryBtn.addEventListener('click', onRetry);
  fallbackBtn.addEventListener('click', onFallback);
  clearBtn.addEventListener('click', clearScript);

  themeToggle.addEventListener('click', () => {
    applyTheme(theme === 'dark' ? 'light' : 'dark');
  });

  speedRange.addEventListener('input', onSpeedInput);
  volumeRange.addEventListener('input', onVolumeInput);
  scriptInput.addEventListener('input', onScriptInput);
  deviceVoiceSelect.addEventListener('change', onDeviceVoiceSelect);

  for (const chip of sampleChips) {
    chip.addEventListener('click', () => loadSample(chip.dataset.sample ?? 'welcome'));
  }
  for (const chip of filterChips) {
    chip.addEventListener('click', () => {
      const next = chip.dataset.filter;
      setFilter(next === 'us' || next === 'uk' ? next : 'all');
    });
  }
  for (const radio of engineRadios) {
    radio.addEventListener('change', () => {
      if (radio.checked) setEngine(radio.value === 'device' ? 'device' : 'neural');
    });
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('pagehide', () => {
    reader?.dispose();
    neural.dispose();
    devicePlayer.cancel();
  });
  if (isSpeechSupported()) {
    window.speechSynthesis.addEventListener('voiceschanged', onVoicesChanged);
  }
}

/* ==========================================================================
 * Initialisation
 * ========================================================================== */

function init(): void {
  year.textContent = String(new Date().getFullYear());
  applyTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark', false);

  renderAvatarPicker();
  renderVoicePicker();
  syncFilterChips();
  syncEngineRadios();
  renderSpeed();
  renderVolume();
  wireEvents();

  selectAvatar(avatarId, false);
  applyEngineUi();

  scriptInput.value = getSample('welcome').text;
  syncSampleChips();
  setState('idle');
  resetPlaybackUi();
  updateEditorMeta();
  forceProgressUi(0, 0, estimateListenSeconds(scriptInput.value, speed));

  reader = initReader({
    getEngine: () => engine,
    getVoiceId: () => voiceId,
    getVolume: () => volume / 100,
    getDeviceVoice: () => currentDeviceVoice(),
    isDeviceSpeechSupported: () => isSpeechSupported(),
    isModelReady: () => modelReady,
    generateNeural: (text, voice) => neural.generate(text, voice),
    cancelNeural: () => neural.cancelPending(),
    stopStudio: () => {
      if (state !== 'idle' || active) stopPlayback();
    },
    devicePlayer,
    getDeviceVoices: () =>
      deviceVoices.map((voice) => ({ key: deviceVoiceKey(voice), label: deviceVoiceLabel(voice) })),
    getDeviceVoiceKey: () => {
      const selected = currentDeviceVoice();
      return selected ? deviceVoiceKey(selected) : '';
    },
    setEngine: (next) => setEngine(next),
    setVoice: (id) => selectVoice(id),
    setDeviceVoice: (key) => {
      const match = deviceVoices.find((voice) => deviceVoiceKey(voice) === key) ?? null;
      if (!match) return;
      deviceVoiceSel = match;
      savedDeviceVoiceKey = deviceVoiceKey(match);
      savePrefs();
      updateVoiceBadge();
      for (const option of Array.from(deviceVoiceSelect.options)) {
        if (option.value === key) deviceVoiceSelect.value = key;
      }
    },
    showToast: (message, kind) => showToast(message, kind ?? 'success'),
  });

  if (engine === 'device') void refreshDeviceVoices();

  lastFrameAt = performance.now();
  window.requestAnimationFrame(frame);
}

init();
