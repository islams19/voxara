/**
 * Research paper reader UI controller.
 *
 * Owns the #reader section: choosing/dropping a PDF, password prompts, the
 * page viewer with sentence highlighting and auto-follow, the playback
 * controls (delegated to ReaderPlayer), the outline/transcript panels and
 * lightweight position persistence. It never uploads anything: PDF bytes stay
 * in memory in this tab, and only a small position record is saved locally
 * via store.ts.
 */
import { VOICES, getVoice, type EngineKind } from '../data';
import type { NeuralProgress } from '../neural';
import type { ReadingUnit, ReaderPaper } from './paper';
import {
  ReaderPdfError,
  loadReaderPdf,
  readPdfFile,
  type LoadedPdf,
  type PageRenderHandle,
} from './pdf';
import {
  ReaderPlayer,
  type ReaderHost,
  type ReaderPlaybackError,
  type ReaderPlaybackState,
  type UnitChangeReason,
} from './player';
import { loadReaderState, saveReaderState } from './store';

export interface ReaderDeviceVoiceOption {
  key: string;
  label: string;
}

export interface ReaderUiHost extends ReaderHost {
  getDeviceVoices(): ReaderDeviceVoiceOption[];
  getDeviceVoiceKey(): string;
  setEngine(engine: EngineKind): void;
  setVoice(id: string): void;
  setDeviceVoice(key: string): void;
  showToast(message: string, kind?: 'success' | 'info' | 'error'): void;
}

export interface ReaderController {
  notifyNeuralProgress(progress: NeuralProgress): void;
  notifyNeuralSynthesizing(): void;
  /** Refresh engine/voice controls after the studio changed settings. */
  syncFromStudio(): void;
  /** Called after the studio switched voice engine; stops reader playback if busy. */
  onStudioEngineChanged(): void;
  /** Called after the studio (or reader) selected another neural voice. */
  onStudioVoiceChanged(): void;
  onStudioVolumeChanged(): void;
  /** Called by the studio right before it starts playing, to keep only one voice active. */
  stopForStudio(): void;
  /** Handles Esc while the reader is active. Returns true when it stopped something. */
  handleEscape(): boolean;
  /** Ctrl/⌘+Enter while focus is inside the reader or the reader is active. */
  toggleKeyboardPlayback(): void;
  isActive(): boolean;
  containsNode(node: Node | null): boolean;
  dispose(): void;
}

type Panel = 'drop' | 'loading' | 'lock' | 'error' | 'workspace';

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 3;
const ZOOM_STEP = 0.1;

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Voxara reader: missing required element #${id}`);
  return node as T;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundToStep(value: number, step: number): number {
  return Math.round(value / step) * step;
}

function formatSpeed(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `${Number.isInteger(rounded * 10) ? rounded.toFixed(1) : String(rounded)}×`;
}

function basename(name: string): string {
  const parts = name.split(/[\\/]/);
  return parts[parts.length - 1] || name;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function errorDetail(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return '';
}

export function initReader(host: ReaderUiHost): ReaderController {
  /* ------------------------------------------------------------------ */
  /* DOM                                                                 */
  /* ------------------------------------------------------------------ */

  const section = byId('reader');
  const shell = byId('readerShell');
  const dropPanel = byId('readerDrop');
  const loadingPanel = byId('readerLoading');
  const loadingTitle = byId('readerLoadingTitle');
  const loadingText = byId('readerLoadingText');
  const lockPanel = byId('readerLock');
  const passwordForm = byId<HTMLFormElement>('readerPasswordForm');
  const passwordInput = byId<HTMLInputElement>('readerPasswordInput');
  const passwordError = byId('readerPasswordError');
  const lockCancelBtn = byId<HTMLButtonElement>('readerLockCancel');
  const errorPanel = byId('readerError');
  const errorTitle = byId('readerErrorTitle');
  const errorDetailEl = byId('readerErrorDetail');
  const errorChooseBtn = byId<HTMLButtonElement>('readerErrorChoose');
  const workspace = byId('readerWorkspace');
  const fileInput = byId<HTMLInputElement>('readerFile');
  const chooseBtn = byId<HTMLButtonElement>('readerChooseBtn');
  const sampleButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-reader-sample]'));

  const fileNameEl = byId('readerFileName');
  const fileMetaEl = byId('readerFileMeta');
  const statusText = byId('readerStatusText');
  const changePdfBtn = byId<HTMLButtonElement>('readerChangePdf');
  const noticeEl = byId('readerNotice');

  const playbackErrorPanel = byId('readerPlaybackError');
  const playbackErrorTitle = byId('readerPlaybackErrorTitle');
  const playbackErrorDetail = byId('readerPlaybackErrorDetail');
  const playbackRetryBtn = byId<HTMLButtonElement>('readerPlaybackRetry');

  const playBtn = byId<HTMLButtonElement>('readerPlay');
  const pauseBtn = byId<HTMLButtonElement>('readerPause');
  const resumeBtn = byId<HTMLButtonElement>('readerResume');
  const stopBtn = byId<HTMLButtonElement>('readerStop');
  const restartBtn = byId<HTMLButtonElement>('readerRestart');
  const prevParagraphBtn = byId<HTMLButtonElement>('readerPrevParagraph');
  const prevSentenceBtn = byId<HTMLButtonElement>('readerPrevSentence');
  const nextSentenceBtn = byId<HTMLButtonElement>('readerNextSentence');
  const nextParagraphBtn = byId<HTMLButtonElement>('readerNextParagraph');

  const speedRange = byId<HTMLInputElement>('readerSpeed');
  const speedValue = byId<HTMLOutputElement>('readerSpeedValue');
  const engineSelect = byId<HTMLSelectElement>('readerEngine');
  const voiceSelect = byId<HTMLSelectElement>('readerVoice');
  const voiceHint = byId('readerVoiceHint');

  const progressTrack = byId('readerProgressTrack');
  const progressFill = byId('readerProgressFill');
  const progressText = byId('readerProgressText');
  const progressPercent = byId('readerProgressPercent');

  const prevPageBtn = byId<HTMLButtonElement>('readerPrevPage');
  const nextPageBtn = byId<HTMLButtonElement>('readerNextPage');
  const pageLabel = byId('readerPageLabel');
  const zoomOutBtn = byId<HTMLButtonElement>('readerZoomOut');
  const zoomInBtn = byId<HTMLButtonElement>('readerZoomIn');
  const zoomResetBtn = byId<HTMLButtonElement>('readerZoomReset');
  const zoomLabel = byId('readerZoomLabel');
  const followCheck = byId<HTMLInputElement>('readerFollow');
  const readPageBtn = byId<HTMLButtonElement>('readerReadPage');
  const readPageLabel = byId('readerReadPageLabel');
  const viewport = byId('readerViewport');
  const pageWrap = byId('readerPageWrap');
  const canvas = byId<HTMLCanvasElement>('readerCanvas');
  const overlay = byId('readerOverlay');
  const pageNote = byId('readerPageNote');

  const outlineEl = byId('readerOutline');
  const sectionCountEl = byId('readerSectionCount');
  const transcriptEl = byId('readerTranscript');
  const unitCountEl = byId('readerUnitCount');

  /* ------------------------------------------------------------------ */
  /* State                                                               */
  /* ------------------------------------------------------------------ */

  let loaded: LoadedPdf | null = null;
  let plan: ReaderPaper | null = null;
  let units: ReadingUnit[] = [];
  let currentUnit = 0;
  let page = 0;
  let zoom = 1;
  let speed = 1;
  let follow = true;
  let finished = false;
  let playbackState: ReaderPlaybackState = 'idle';
  let modelPercent: number | null = null;

  let renderedPage = -1;
  let renderedWidth = -1;
  let renderedZoom = -1;
  let renderToken = 0;
  let activeRender: PageRenderHandle | null = null;
  let pageRenderError = '';

  let pendingBytes: Uint8Array | null = null;
  let pendingName = '';
  let loadToken = 0;
  let suppressUnitEffects = false;

  let sectionBtns: HTMLButtonElement[] = [];
  let unitBtns: HTMLButtonElement[] = [];

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  /* ------------------------------------------------------------------ */
  /* Player                                                              */
  /* ------------------------------------------------------------------ */

  const player = new ReaderPlayer(host, {
    onStateChange: (state) => handleStateChange(state),
    onUnitChange: (index, reason) => handleUnitChange(index, reason),
    onUnitStarted: () => updateStatus(),
    onModelProgress: (progress) => {
      modelPercent = Math.round(progress.percent);
      updateStatus();
    },
    onTimeUpdate: () => {
      /* Overall progress is sentence-based; per-sentence audio progress needs no UI update. */
    },
    onFinish: () => handleFinish(),
    onError: (error) => showPlaybackError(error),
  });

  /* ------------------------------------------------------------------ */
  /* Panels & loading                                                    */
  /* ------------------------------------------------------------------ */

  function showPanel(panel: Panel): void {
    shell.dataset.state = panel === 'drop' ? 'empty' : panel;
    dropPanel.hidden = panel !== 'drop';
    loadingPanel.hidden = panel !== 'loading';
    lockPanel.hidden = panel !== 'lock';
    errorPanel.hidden = panel !== 'error';
    workspace.hidden = panel !== 'workspace';
  }

  function showNotice(text: string): void {
    noticeEl.textContent = text;
    noticeEl.hidden = false;
  }

  function hideNotice(): void {
    noticeEl.hidden = true;
    noticeEl.textContent = '';
  }

  function showLoadError(title: string, detail: string): void {
    errorTitle.textContent = title;
    errorDetailEl.textContent = detail;
    pendingBytes = null;
    pendingName = '';
    showPanel('error');
    errorChooseBtn.focus();
  }

  function showPlaybackError(error: ReaderPlaybackError): void {
    playbackErrorTitle.textContent = error.title;
    playbackErrorDetail.textContent = error.detail;
    playbackErrorPanel.hidden = false;
    updateStatus();
    updateTransport();
  }

  function hidePlaybackError(): void {
    playbackErrorPanel.hidden = true;
    playbackErrorTitle.textContent = 'Playback stopped';
    playbackErrorDetail.textContent = '';
  }

  function unloadDocument(): void {
    const previous = loaded;
    renderToken += 1;
    activeRender?.cancel();
    activeRender = null;
    renderedPage = -1;
    renderedWidth = -1;
    renderedZoom = -1;
    pageRenderError = '';
    suppressUnitEffects = true;
    units = [];
    plan = null;
    loaded = null;
    currentUnit = 0;
    page = 0;
    zoom = 1;
    finished = false;
    modelPercent = null;
    try {
      player.load([], 0, speed);
    } finally {
      suppressUnitEffects = false;
    }
    playbackState = player.getState();
    hidePlaybackError();
    hideNotice();
    overlay.replaceChildren();
    overlay.hidden = true;
    pageNote.hidden = true;
    pageNote.textContent = '';
    outlineEl.replaceChildren();
    transcriptEl.replaceChildren();
    sectionBtns = [];
    unitBtns = [];
    canvas.width = 1;
    canvas.height = 1;
    shell.dataset.page = '0';
    shell.dataset.unitIndex = '0';
    if (previous) void previous.destroy();
    updateStatus();
    updateTransport();
    updateProgress();
  }

  function resetToChooser(): void {
    loadToken += 1;
    pendingBytes = null;
    pendingName = '';
    passwordInput.value = '';
    passwordError.hidden = true;
    passwordError.textContent = '';
    unloadDocument();
    showPanel('drop');
    chooseBtn.focus();
  }

  async function attemptLoad(bytes: Uint8Array, rawName: string, password?: string): Promise<void> {
    const token = ++loadToken;
    const fileName = basename(rawName);
    unloadDocument();
    showPanel('loading');
    loadingTitle.textContent = password ? 'Unlocking your paper…' : 'Opening your paper…';
    loadingText.textContent = `Reading “${truncate(fileName, 42)}” on this device…`;

    try {
      const doc = await loadReaderPdf(bytes, fileName, {
        password,
        onProgress: (done, total) => {
          if (token !== loadToken) return;
          loadingText.textContent = `Reading the text layer… page ${done} of ${total}`;
        },
      });
      if (token !== loadToken) {
        await doc.destroy();
        return;
      }
      adoptLoaded(doc);
    } catch (error) {
      if (token !== loadToken) return;
      if (error instanceof ReaderPdfError) {
        if (error.code === 'password-required' || error.code === 'password-incorrect') {
          pendingBytes = bytes;
          pendingName = fileName;
          passwordInput.value = '';
          const wrong = error.code === 'password-incorrect';
          passwordError.textContent = wrong
            ? 'That password didn’t unlock the PDF. Check it and try again.'
            : '';
          passwordError.hidden = !wrong;
          showPanel('lock');
          window.setTimeout(() => passwordInput.focus(), 0);
          return;
        }
        showLoadError(
          error.code === 'scanned'
            ? 'No readable text in this PDF'
            : error.code === 'not-pdf'
              ? 'That file isn’t a PDF'
              : error.code === 'empty'
                ? 'That file is empty'
                : 'That PDF couldn’t be opened',
          error.message,
        );
        return;
      }
      showLoadError(
        'That PDF couldn’t be opened',
        `${errorDetail(error) || 'Something went wrong while reading the file.'} It may be damaged or incomplete. Your file stays on this device.`,
      );
    }
  }

  async function openFile(file: File): Promise<void> {
    try {
      const bytes = await readPdfFile(file);
      await attemptLoad(bytes, file.name);
    } catch (error) {
      if (error instanceof ReaderPdfError) {
        showLoadError(error.code === 'empty' ? 'That file is empty' : 'That file couldn’t be read', error.message);
        return;
      }
      showLoadError('That file couldn’t be read', errorDetail(error) || 'Try choosing it again.');
    }
  }

  async function openSample(kind: string): Promise<void> {
    const fileName = `voxara-sample-${kind}.pdf`;
    const name = kind === 'two-column' ? 'Voxara sample — two-column paper.pdf' : 'Voxara sample — single-column paper.pdf';
    const token = ++loadToken;
    unloadDocument();
    showPanel('loading');
    loadingTitle.textContent = 'Fetching the sample paper…';
    loadingText.textContent = 'Downloading the small demo PDF from this site.';
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}samples/sample-${kind}.pdf`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buffer = await response.arrayBuffer();
      if (token !== loadToken) return;
      await attemptLoad(new Uint8Array(buffer), name);
    } catch (error) {
      if (token !== loadToken) return;
      showLoadError(
        'The sample paper couldn’t be loaded',
        `${errorDetail(error) || 'The download failed.'} Check your connection and try again, or choose a PDF from your device. (${fileName})`,
      );
    }
  }

  function adoptLoaded(doc: LoadedPdf): void {
    loaded = doc;
    plan = doc.plan;
    units = plan.units;
    const saved = loadReaderState();
    const same = saved !== null && saved.fingerprint === doc.fingerprint;
    const total = units.length;
    const startUnit = same ? clamp(saved.unitIndex, 0, total - 1) : 0;
    const startSpeed = same ? clamp(saved.speed, 0.5, 3) : speed;
    speed = startSpeed;
    zoom = same ? clamp(saved.zoom, ZOOM_MIN, ZOOM_MAX) : 1;
    page = same ? clamp(saved.page, 0, doc.numPages - 1) : 0;
    currentUnit = startUnit;
    finished = false;
    playbackState = 'idle';
    modelPercent = null;
    pageRenderError = '';
    renderedPage = -1;
    renderedWidth = -1;
    renderedZoom = -1;
    hidePlaybackError();
    hideNotice();

    const layoutLabel = plan.layout === 'two-column' ? 'two-column' : plan.layout === 'single' ? 'single-column' : 'mixed columns';
    fileNameEl.textContent = doc.fileName;
    fileMetaEl.textContent = `${doc.numPages} page${doc.numPages === 1 ? '' : 's'} · ${layoutLabel} · ${units.length} sentence${units.length === 1 ? '' : 's'} · ${plan.totalWords} words`;

    renderOutline();
    renderTranscript();
    renderSpeed();

    suppressUnitEffects = true;
    try {
      player.load(units, startUnit, speed);
    } finally {
      suppressUnitEffects = false;
    }
    playbackState = player.getState();
    currentUnit = player.getIndex();

    showPanel('workspace');
    shell.dataset.page = String(page);
    renderActiveUnit();
    showPage(page);
    updateStatus();
    updateTransport();
    updateProgress();

    if (same) {
      showNotice(
        `Resumed where you left off — page ${page + 1}, sentence ${startUnit + 1} of ${total}, at ${formatSpeed(speed)}.`,
      );
    }
    persist();
  }

  /* ------------------------------------------------------------------ */
  /* Outline & transcript                                                */
  /* ------------------------------------------------------------------ */

  function renderOutline(): void {
    const currentPlan = plan;
    outlineEl.replaceChildren();
    sectionBtns = [];
    if (!currentPlan) {
      sectionCountEl.textContent = 'Sections';
      return;
    }
    const fragment = document.createDocumentFragment();
    for (const paperSection of currentPlan.sections) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'reader-section';
      btn.dataset.section = String(paperSection.index);
      const num = document.createElement('span');
      num.className = 'reader-section-num';
      num.textContent = String(paperSection.index + 1).padStart(2, '0');
      const body = document.createElement('span');
      body.className = 'reader-section-text';
      const title = document.createElement('strong');
      title.textContent = paperSection.title || `Section ${paperSection.index + 1}`;
      const meta = document.createElement('small');
      meta.textContent = `Page ${paperSection.page + 1} · ${paperSection.unitCount} sentence${paperSection.unitCount === 1 ? '' : 's'}`;
      body.append(title, meta);
      btn.append(num, body);
      btn.addEventListener('click', () => {
        startFromUnit(paperSection.firstUnit);
      });
      fragment.append(btn);
      sectionBtns.push(btn);
    }
    outlineEl.append(fragment);
    sectionCountEl.textContent = `${currentPlan.sections.length} section${currentPlan.sections.length === 1 ? '' : 's'}`;
  }

  function kindBadge(unit: ReadingUnit): string {
    if (unit.kind === 'title') return 'title';
    if (unit.kind === 'heading') return 'heading';
    if (unit.kind === 'table') return 'table';
    if (unit.kind === 'equation') return 'equation';
    if (unit.kind === 'footnote') return 'note';
    if (unit.kind === 'authors') return 'authors';
    return '';
  }

  function renderTranscript(): void {
    const currentPlan = plan;
    transcriptEl.replaceChildren();
    unitBtns = [];
    if (!currentPlan) {
      unitCountEl.textContent = 'Sentences';
      return;
    }
    const fragment = document.createDocumentFragment();
    let lastSection = -1;
    let lastBlock = -1;
    for (const unit of units) {
      if (unit.sectionIndex !== lastSection) {
        lastSection = unit.sectionIndex;
        const heading = document.createElement('p');
        heading.className = 'reader-transcript-heading';
        heading.textContent = currentPlan.sections[unit.sectionIndex]?.title || 'Paper';
        fragment.append(heading);
        lastBlock = -1;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'reader-unit';
      btn.dataset.unit = String(unit.index);
      btn.dataset.page = String(unit.pageStart);
      if (unit.blockIndex !== lastBlock) {
        btn.classList.add('is-block-start');
        lastBlock = unit.blockIndex;
      }
      const meta = document.createElement('span');
      meta.className = 'reader-unit-meta';
      const badge = kindBadge(unit);
      meta.textContent = `${unit.index + 1} · p.${unit.pageStart + 1}${badge ? ` · ${badge}` : ''}`;
      const text = document.createElement('span');
      text.className = 'reader-unit-text';
      text.textContent = unit.text;
      btn.append(meta, text);
      btn.addEventListener('click', () => {
        startFromUnit(unit.index);
      });
      fragment.append(btn);
      unitBtns.push(btn);
    }
    transcriptEl.append(fragment);
    unitCountEl.textContent = `${units.length} sentence${units.length === 1 ? '' : 's'}`;
  }

  /* ------------------------------------------------------------------ */
  /* Playback UI                                                         */
  /* ------------------------------------------------------------------ */

  function hasNextParagraph(): boolean {
    const current = units[currentUnit];
    if (!current) return false;
    let cursor = currentUnit + 1;
    while (cursor < units.length && units[cursor]?.blockIndex === current.blockIndex) cursor += 1;
    return cursor < units.length;
  }

  function updateTransport(): void {
    const ready = loaded !== null;
    const s = playbackState;
    const playing = s === 'playing';
    const paused = s === 'paused';
    const busy = playing || paused || s === 'loading' || s === 'generating';
    playBtn.disabled = !ready || !(s === 'idle' || s === 'error');
    pauseBtn.disabled = !ready || !playing;
    resumeBtn.disabled = !ready || !paused;
    stopBtn.disabled = !ready || !busy;
    restartBtn.disabled = !ready;
    const total = units.length;
    prevSentenceBtn.disabled = !ready || currentUnit <= 0;
    nextSentenceBtn.disabled = !ready || currentUnit >= total - 1;
    prevParagraphBtn.disabled = !ready || currentUnit <= 0;
    nextParagraphBtn.disabled = !ready || !hasNextParagraph();
  }

  function updateStatus(): void {
    const total = units.length;
    const s = playbackState;
    let text = 'Ready';
    if (loaded) {
      if (s === 'loading') {
        text = modelPercent === null ? 'Loading neural voice…' : `Loading neural voice — ${modelPercent}%`;
      } else if (s === 'generating') {
        text = `Preparing sentence ${currentUnit + 1} of ${total}…`;
      } else if (s === 'playing') {
        text = `Reading sentence ${currentUnit + 1} of ${total}`;
      } else if (s === 'paused') {
        text = `Paused at sentence ${currentUnit + 1} of ${total}`;
      } else if (s === 'error') {
        text = 'Stopped — see the message above';
      } else {
        text = finished ? 'Finished' : 'Ready';
      }
    }
    statusText.textContent = text;
    shell.dataset.playback = s;
  }

  function progressValue(): number {
    if (units.length === 0) return 0;
    if (finished) return 100;
    return Math.round((currentUnit / units.length) * 100);
  }

  function updateProgress(): void {
    const total = units.length;
    const pct = progressValue();
    progressFill.style.width = `${pct}%`;
    progressTrack.setAttribute('aria-valuenow', String(pct));
    progressPercent.textContent = `${pct}%`;
    if (total === 0) {
      progressText.textContent = 'No sentences yet';
    } else if (finished) {
      progressText.textContent = `Finished · ${total} of ${total} sentences`;
    } else {
      progressText.textContent = `Sentence ${currentUnit + 1} of ${total}`;
    }
  }

  function renderActiveUnit(): void {
    const unit = units[currentUnit];
    shell.dataset.unitIndex = String(currentUnit);
    unitBtns.forEach((btn, index) => {
      const active = index === currentUnit;
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'true');
      else btn.removeAttribute('aria-current');
    });
    const activeBtn = unitBtns[currentUnit];
    if (activeBtn) {
      const top = activeBtn.offsetTop - transcriptEl.clientHeight / 2 + activeBtn.offsetHeight / 2;
      transcriptEl.scrollTop = Math.max(0, top);
    }
    const activeSection = unit?.sectionIndex ?? -1;
    sectionBtns.forEach((btn, index) => {
      const active = index === activeSection;
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'true');
      else btn.removeAttribute('aria-current');
    });
    updateStatus();
    updateTransport();
    updateProgress();
    updateOverlay();
    updateViewerControls();
  }

  function handleStateChange(state: ReaderPlaybackState): void {
    const previous = playbackState;
    playbackState = state;
    if (state !== 'loading') modelPercent = null;
    if (state === 'idle' || state === 'loading' || state === 'generating' || state === 'playing') {
      hidePlaybackError();
    }
    if (state === 'generating' && previous === 'idle' && finished) finished = false;
    updateStatus();
    updateTransport();
  }

  function handleUnitChange(index: number, reason: UnitChangeReason): void {
    currentUnit = index;
    if (reason !== 'load') finished = false;
    if (reason === 'seek' || reason === 'load' || reason === 'stop') hidePlaybackError();
    renderActiveUnit();
    if (suppressUnitEffects) return;
    if (reason !== 'stop') {
      const unit = units[index];
      if (unit) {
        if (follow) {
          const target = pageForUnit(unit);
          if (target !== page) {
            showPage(target, { scrollToUnit: true, smoothScroll: reason === 'advance' || reason === 'seek' });
          } else {
            scrollUnitIntoView(reason === 'advance' || reason === 'seek');
          }
        } else {
          updateOverlay();
        }
      }
    }
    persist();
  }

  function handleFinish(): void {
    finished = true;
    hidePlaybackError();
    updateStatus();
    updateProgress();
    updateTransport();
    host.showToast(`Finished reading “${truncate(loaded?.fileName ?? 'the paper', 38)}”. Press Play to hear it again.`, 'info');
  }

  function pageForUnit(unit: ReadingUnit): number {
    if (unit.rects.some((rect) => rect.page === page)) return page;
    return unit.rects[0]?.page ?? unit.pageStart;
  }

  function firstUnitOnPage(pageIndex: number): number | null {
    let fallback: number | null = null;
    for (const unit of units) {
      if (!unit.rects.some((rect) => rect.page === pageIndex)) {
        if (unit.pageStart === pageIndex && fallback === null) fallback = unit.index;
        continue;
      }
      if (unit.pageStart === pageIndex) return unit.index;
      if (fallback === null) fallback = unit.index;
    }
    return fallback;
  }

  /* ------------------------------------------------------------------ */
  /* Viewer                                                              */
  /* ------------------------------------------------------------------ */

  function updateViewerControls(): void {
    if (!loaded || !plan) return;
    pageLabel.textContent = `Page ${page + 1} of ${loaded.numPages}`;
    prevPageBtn.disabled = page <= 0;
    nextPageBtn.disabled = page >= loaded.numPages - 1;
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    zoomOutBtn.disabled = zoom <= ZOOM_MIN + 0.001;
    zoomInBtn.disabled = zoom >= ZOOM_MAX - 0.001;
    zoomResetBtn.disabled = Math.abs(zoom - 1) < 0.001;
    const first = firstUnitOnPage(page);
    readPageBtn.disabled = first === null;
    readPageBtn.title = first === null ? 'This page has no text to read' : `Start reading from page ${page + 1}`;
    readPageLabel.textContent = first === null ? `No text on page ${page + 1}` : `Read from page ${page + 1}`;
    shell.dataset.page = String(page);
  }

  function syncPageNote(): void {
    const info = plan?.pages[page];
    let note = '';
    if (pageRenderError) {
      note = pageRenderError;
    } else if (info && !info.hasText) {
      note = `Page ${page + 1} has no text layer (image-only), so there is nothing to read on it.`;
    }
    if (note) {
      pageNote.textContent = note;
      pageNote.hidden = false;
    } else {
      pageNote.hidden = true;
      pageNote.textContent = '';
    }
  }

  function updateOverlay(): void {
    const currentPlan = plan;
    overlay.replaceChildren();
    if (!currentPlan) {
      overlay.hidden = true;
      syncPageNote();
      return;
    }
    const info = currentPlan.pages[page];
    if (!info) {
      overlay.hidden = true;
      syncPageNote();
      return;
    }
    const unit = units[currentUnit];
    const rects = unit ? unit.rects.filter((rect) => rect.page === page) : [];
    if (rects.length > 0) {
      const fragment = document.createDocumentFragment();
      rects.forEach((rect, index) => {
        const hl = document.createElement('span');
        hl.className = index === 0 ? 'reader-hl is-first' : 'reader-hl';
        hl.style.left = `${clamp((rect.x / info.width) * 100, 0, 100)}%`;
        hl.style.top = `${clamp((rect.y / info.height) * 100, 0, 100)}%`;
        hl.style.width = `${clamp((rect.width / info.width) * 100, 0, 100)}%`;
        hl.style.height = `${clamp((rect.height / info.height) * 100, 0, 100)}%`;
        fragment.append(hl);
      });
      overlay.append(fragment);
      overlay.hidden = false;
    } else {
      overlay.hidden = true;
    }
    syncPageNote();
  }

  function showPage(index: number, options: { scrollToUnit?: boolean; smoothScroll?: boolean } = {}): void {
    if (!loaded || !plan) return;
    const total = loaded.numPages;
    const next = clamp(Math.round(index), 0, total - 1);
    const changedPage = next !== page;
    page = next;
    if (changedPage) pageRenderError = '';
    const info = plan.pages[page];
    const pageWidth = info?.width ?? 612;
    const pageHeight = info?.height ?? 792;
    const viewportWidth = viewport.clientWidth || 680;
    const fitWidth = clamp(viewportWidth - 48, 200, 860);
    const cssWidth = Math.max(120, Math.round(fitWidth * zoom));
    pageWrap.style.width = `${cssWidth}px`;
    pageWrap.style.aspectRatio = `${pageWidth} / ${pageHeight}`;
    shell.dataset.page = String(page);

    const needsRender = renderedPage !== page || renderedWidth !== cssWidth || renderedZoom !== zoom;
    updateViewerControls();
    updateOverlay();
    if (needsRender) {
      renderedPage = page;
      renderedWidth = cssWidth;
      renderedZoom = zoom;
      renderCanvas(page, cssWidth);
    }
    if (options.scrollToUnit) scrollUnitIntoView(options.smoothScroll === true);
    persist();
  }

  function renderCanvas(pageIndex: number, cssWidth: number): void {
    const doc = loaded;
    if (!doc) return;
    const token = ++renderToken;
    activeRender?.cancel();
    activeRender = null;
    shell.dataset.pageRendering = 'true';
    const temporary = document.createElement('canvas');
    const run = async (): Promise<void> => {
      if (token !== renderToken || loaded !== doc) return;
      const handle = doc.renderPage(pageIndex, temporary, cssWidth, window.devicePixelRatio || 1);
      activeRender = handle;
      try {
        await handle.promise;
      } catch (error) {
        if (token !== renderToken) return;
        activeRender = null;
        shell.dataset.pageRendering = 'false';
        if (error instanceof ReaderPdfError && error.code === 'destroyed') return;
        pageRenderError = `Page ${pageIndex + 1} couldn’t be drawn${errorDetail(error) ? `: ${errorDetail(error)}` : '.'}`;
        syncPageNote();
        return;
      }
      if (token !== renderToken || loaded !== doc) return;
      activeRender = null;
      shell.dataset.pageRendering = 'false';
      if (canvas.width !== temporary.width) canvas.width = temporary.width;
      if (canvas.height !== temporary.height) canvas.height = temporary.height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(temporary, 0, 0);
      }
      syncPageNote();
    };
    void run();
  }

  function scrollUnitIntoView(smooth: boolean): void {
    const currentPlan = plan;
    const unit = units[currentUnit];
    if (!currentPlan || !unit) return;
    const info = currentPlan.pages[page];
    if (!info) return;
    const rect = unit.rects.find((item) => item.page === page);
    if (!rect) return;
    const wrapHeight = pageWrap.clientHeight;
    if (wrapHeight <= 0) return;
    const top = pageWrap.offsetTop + (rect.y / info.height) * wrapHeight;
    const bottom = top + Math.max(8, (rect.height / info.height) * wrapHeight);
    const viewTop = viewport.scrollTop;
    const viewHeight = viewport.clientHeight;
    const margin = 24;
    if (top < viewTop + margin || bottom > viewTop + viewHeight - margin) {
      const target = Math.max(0, top - Math.max(margin, viewHeight * 0.28));
      const behavior: ScrollBehavior = smooth && !reducedMotionQuery.matches ? 'smooth' : 'auto';
      try {
        viewport.scrollTo({ top: target, behavior });
      } catch {
        viewport.scrollTop = target;
      }
    }
  }

  function setZoom(next: number): void {
    const clamped = clamp(Math.round(next * 100) / 100, ZOOM_MIN, ZOOM_MAX);
    if (Math.abs(clamped - zoom) < 0.001) return;
    zoom = clamped;
    showPage(page);
    // After zooming, keep the current sentence in view.
    scrollUnitIntoView(false);
  }

  function hitTest(pageIndex: number, ptX: number, ptY: number): number | null {
    let best: { index: number; distance: number } | null = null;
    for (const unit of units) {
      for (const rect of unit.rects) {
        if (rect.page !== pageIndex) continue;
        const dx = ptX < rect.x ? rect.x - ptX : ptX > rect.x + rect.width ? ptX - (rect.x + rect.width) : 0;
        const dy = ptY < rect.y ? rect.y - ptY : ptY > rect.y + rect.height ? ptY - (rect.y + rect.height) : 0;
        const distance = dx === 0 && dy === 0 ? 0 : Math.hypot(dx, dy);
        if (!best || distance < best.distance) best = { index: unit.index, distance };
      }
    }
    if (!best) return null;
    return best.distance <= 36 ? best.index : null;
  }

  /* ------------------------------------------------------------------ */
  /* Actions                                                             */
  /* ------------------------------------------------------------------ */

  function persist(): void {
    const doc = loaded;
    if (!doc) return;
    saveReaderState({
      fileName: doc.fileName.slice(0, 140),
      fingerprint: doc.fingerprint,
      unitIndex: currentUnit,
      page,
      zoom,
      speed,
      totalPages: doc.numPages,
      totalUnits: units.length,
    });
  }

  function startFromUnit(index: number): void {
    if (!loaded || units.length === 0) return;
    finished = false;
    hidePlaybackError();
    player.seek(index, true, 'seek');
  }

  function playFromCurrent(): void {
    if (!loaded || units.length === 0) return;
    hidePlaybackError();
    if (finished) {
      finished = false;
      startFromUnit(0);
      return;
    }
    player.play();
  }

  function restartFromTop(): void {
    if (!loaded || units.length === 0) return;
    finished = false;
    hidePlaybackError();
    player.restart();
  }

  function skipSentence(delta: number): void {
    if (!loaded || units.length === 0) return;
    hidePlaybackError();
    player.skipUnit(delta);
  }

  function skipParagraph(direction: -1 | 1): void {
    if (!loaded || units.length === 0) return;
    hidePlaybackError();
    player.skipParagraph(direction);
  }

  function renderSpeed(): void {
    speedValue.textContent = formatSpeed(speed);
    speedRange.value = String(speed);
    const fill = ((speed - 0.5) / (3 - 0.5)) * 100;
    speedRange.style.setProperty('--fill', `${clamp(fill, 0, 100).toFixed(1)}%`);
    speedRange.setAttribute('aria-valuetext', `${formatSpeed(speed).replace('×', '')} times speed`);
  }

  function applySpeed(next: number, persistNow: boolean): void {
    speed = clamp(roundToStep(next, 0.05), 0.5, 3);
    player.setSpeed(speed);
    renderSpeed();
    if (persistNow) persist();
  }

  function syncFromStudio(): void {
    const engine = host.getEngine();
    engineSelect.value = engine;
    voiceSelect.replaceChildren();
    if (engine === 'neural') {
      for (const voice of VOICES) {
        voiceSelect.add(new Option(`${voice.name} — ${voice.accentLabel}, ${voice.vibe}`, voice.id));
      }
      voiceSelect.disabled = false;
      voiceSelect.value = getVoice(host.getVoiceId()).id;
      voiceHint.textContent = 'Neural voices and volume are shared with the studio above. Reader speed goes up to 3×.';
    } else {
      const list = host.getDeviceVoices();
      if (list.length === 0) {
        const option = new Option('No device voices available', '');
        option.disabled = true;
        option.selected = true;
        voiceSelect.add(option);
        voiceSelect.disabled = true;
      } else {
        for (const item of list) voiceSelect.add(new Option(item.label, item.key));
        voiceSelect.disabled = false;
        const key = host.getDeviceVoiceKey();
        if (key) voiceSelect.value = key;
      }
      voiceHint.textContent =
        'Device voices come from your browser and operating system. Reader speed goes up to 3×.';
    }
  }

  /* ------------------------------------------------------------------ */
  /* Events                                                              */
  /* ------------------------------------------------------------------ */

  chooseBtn.addEventListener('click', () => fileInput.click());
  errorChooseBtn.addEventListener('click', () => fileInput.click());
  lockCancelBtn.addEventListener('click', () => resetToChooser());
  changePdfBtn.addEventListener('click', () => {
    resetToChooser();
    fileInput.click();
  });
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) void openFile(file);
  });
  for (const button of sampleButtons) {
    button.addEventListener('click', () => {
      void openSample(button.dataset.readerSample ?? 'two-column');
    });
  }

  passwordForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const password = passwordInput.value;
    if (!password) {
      passwordError.textContent = 'Enter the PDF password to unlock it.';
      passwordError.hidden = false;
      passwordInput.focus();
      return;
    }
    if (!pendingBytes) {
      resetToChooser();
      return;
    }
    passwordError.hidden = true;
    void attemptLoad(pendingBytes, pendingName, password);
  });

  // Drag & drop anywhere on the reader card
  let dragDepth = 0;
  const hasFiles = (event: DragEvent): boolean =>
    Array.from(event.dataTransfer?.types ?? []).includes('Files');
  shell.addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    shell.classList.add('is-dragover');
  });
  shell.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });
  shell.addEventListener('dragleave', (event) => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) shell.classList.remove('is-dragover');
  });
  shell.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    shell.classList.remove('is-dragover');
    const file = event.dataTransfer?.files?.[0];
    if (file) void openFile(file);
  });

  playBtn.addEventListener('click', () => playFromCurrent());
  pauseBtn.addEventListener('click', () => player.pause());
  resumeBtn.addEventListener('click', () => {
    void player.resume();
  });
  stopBtn.addEventListener('click', () => {
    player.stop('stop');
  });
  restartBtn.addEventListener('click', () => restartFromTop());
  prevSentenceBtn.addEventListener('click', () => skipSentence(-1));
  nextSentenceBtn.addEventListener('click', () => skipSentence(1));
  prevParagraphBtn.addEventListener('click', () => skipParagraph(-1));
  nextParagraphBtn.addEventListener('click', () => skipParagraph(1));
  playbackRetryBtn.addEventListener('click', () => startFromUnit(currentUnit));

  speedRange.addEventListener('input', () => {
    const raw = Number.parseFloat(speedRange.value);
    applySpeed(Number.isFinite(raw) ? raw : 1, true);
  });

  engineSelect.addEventListener('change', () => {
    const next: EngineKind = engineSelect.value === 'device' ? 'device' : 'neural';
    host.setEngine(next);
    syncFromStudio();
  });

  voiceSelect.addEventListener('change', () => {
    if (host.getEngine() === 'device') host.setDeviceVoice(voiceSelect.value);
    else host.setVoice(voiceSelect.value);
    syncFromStudio();
  });

  prevPageBtn.addEventListener('click', () => showPage(page - 1));
  nextPageBtn.addEventListener('click', () => showPage(page + 1));
  zoomOutBtn.addEventListener('click', () => setZoom(zoom - ZOOM_STEP));
  zoomInBtn.addEventListener('click', () => setZoom(zoom + ZOOM_STEP));
  zoomResetBtn.addEventListener('click', () => {
    if (Math.abs(zoom - 1) < 0.001) return;
    zoom = 1;
    showPage(page);
    scrollUnitIntoView(false);
  });
  followCheck.addEventListener('change', () => {
    follow = followCheck.checked;
    if (follow) scrollUnitIntoView(true);
  });
  readPageBtn.addEventListener('click', () => {
    const first = firstUnitOnPage(page);
    if (first !== null) startFromUnit(first);
  });

  canvas.addEventListener('click', (event) => {
    if (!loaded || !plan) return;
    const info = plan.pages[page];
    if (!info) return;
    const bounds = canvas.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const fx = (event.clientX - bounds.left) / bounds.width;
    const fy = (event.clientY - bounds.top) / bounds.height;
    if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return;
    const hit = hitTest(page, fx * info.width, fy * info.height);
    if (hit !== null) startFromUnit(hit);
  });

  // Keyboard viewport navigation: arrow keys flip pages when the viewer is focused.
  viewport.addEventListener('keydown', (event) => {
    if (!loaded) return;
    if (event.key === 'PageDown' || event.key === 'ArrowRight' && event.shiftKey) {
      event.preventDefault();
      showPage(page + 1);
    } else if (event.key === 'PageUp' || event.key === 'ArrowLeft' && event.shiftKey) {
      event.preventDefault();
      showPage(page - 1);
    }
  });

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (!loaded || workspace.hidden) return;
      // Re-fit the page to the new column width; size image from current zoom.
      showPage(page);
      scrollUnitIntoView(false);
    }, 140);
  });

  /* ------------------------------------------------------------------ */
  /* Controller surface                                                  */
  /* ------------------------------------------------------------------ */

  function dispose(): void {
    loadToken += 1;
    renderToken += 1;
    activeRender?.cancel();
    activeRender = null;
    const doc = loaded;
    loaded = null;
    player.dispose();
    if (doc) void doc.destroy();
  }

  syncFromStudio();
  updateTransport();
  updateStatus();
  renderSpeed();

  return {
    notifyNeuralProgress(progress) {
      player.onNeuralProgress(progress);
    },
    notifyNeuralSynthesizing() {
      player.onNeuralSynthesizing();
    },
    syncFromStudio,
    onStudioEngineChanged() {
      const wasBusy = player.onEngineChanged();
      playbackState = player.getState();
      syncFromStudio();
      if (wasBusy) {
        host.showToast('Voice engine switched — the reader stopped. Press Play to continue.', 'info');
      }
      updateStatus();
      updateTransport();
    },
    onStudioVoiceChanged() {
      syncFromStudio();
      const effect = player.onVoiceChanged();
      const name = getVoice(host.getVoiceId()).name;
      if (effect === 'next') host.showToast(`${name} takes over from the next sentence.`, 'info');
      else if (effect === 'restart') host.showToast(`${name} will read this sentence.`, 'info');
    },
    onStudioVolumeChanged() {
      player.onVolumeChanged();
    },
    stopForStudio() {
      if (player.getState() !== 'idle') {
        player.stop('stop');
        hidePlaybackError();
      }
    },
    handleEscape() {
      if (player.getState() !== 'idle') {
        player.stop('stop');
        hidePlaybackError();
        return true;
      }
      return false;
    },
    toggleKeyboardPlayback() {
      const s = player.getState();
      if (s === 'playing') player.pause();
      else if (s === 'paused') void player.resume();
      else playFromCurrent();
    },
    isActive() {
      return player.getState() !== 'idle';
    },
    containsNode(node) {
      return node !== null && section.contains(node);
    },
    dispose,
  };
}
