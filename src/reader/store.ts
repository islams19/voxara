/**
 * Lightweight reading-position persistence for the paper reader.
 *
 * Only a few numbers and the document fingerprint/name are stored — never the
 * PDF itself, its extracted text, or any audio. The key is separate from the
 * studio's `voxara.prefs.v1` so the studio's eight preferences stay untouched,
 * and nothing is written until the reader actually opens a paper.
 */

export const READER_STORE_KEY = 'voxara.reader.v1';

export interface ReaderSavedState {
  version: 1;
  fileName: string;
  fingerprint: string;
  /** Zero-based sentence/unit index in the reading order. */
  unitIndex: number;
  /** Zero-based page the viewer was showing. */
  page: number;
  /** Viewer zoom multiplier (1 = fit width). */
  zoom: number;
  /** Reader speaking speed (0.5–3×). */
  speed: number;
  totalPages: number;
  totalUnits: number;
  updatedAt: number;
}

export type ReaderStateInput = Omit<ReaderSavedState, 'version' | 'updatedAt'>;

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Reads the saved state, returning null for missing, corrupt or outdated data. */
export function loadReaderState(): ReaderSavedState | null {
  try {
    const raw = localStorage.getItem(READER_STORE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const p = parsed as Record<string, unknown>;
    if (p.version !== 1) return null;
    if (typeof p.fingerprint !== 'string' || p.fingerprint.length === 0) return null;
    const unitIndex = Math.max(0, Math.floor(finiteNumber(p.unitIndex, 0)));
    const page = Math.max(0, Math.floor(finiteNumber(p.page, 0)));
    const zoom = clamp(finiteNumber(p.zoom, 1), 0.5, 3);
    const speed = clamp(finiteNumber(p.speed, 1), 0.5, 3);
    const totalPages = Math.max(1, Math.floor(finiteNumber(p.totalPages, 1)));
    const totalUnits = Math.max(1, Math.floor(finiteNumber(p.totalUnits, 1)));
    return {
      version: 1,
      fileName: typeof p.fileName === 'string' ? p.fileName : '',
      fingerprint: p.fingerprint,
      unitIndex: Math.min(unitIndex, totalUnits - 1),
      page: Math.min(page, totalPages - 1),
      zoom,
      speed,
      totalPages,
      totalUnits,
      updatedAt: Math.floor(finiteNumber(p.updatedAt, 0)),
    };
  } catch {
    return null;
  }
}

/** Persists only lightweight position metadata; failures (private mode) are ignored. */
export function saveReaderState(state: ReaderStateInput): void {
  try {
    const payload: ReaderSavedState = {
      version: 1,
      fileName: state.fileName,
      fingerprint: state.fingerprint,
      unitIndex: Math.max(0, Math.floor(state.unitIndex)),
      page: Math.max(0, Math.floor(state.page)),
      zoom: clamp(state.zoom, 0.5, 3),
      speed: clamp(state.speed, 0.5, 3),
      totalPages: Math.max(1, Math.floor(state.totalPages)),
      totalUnits: Math.max(1, Math.floor(state.totalUnits)),
      updatedAt: Date.now(),
    };
    localStorage.setItem(READER_STORE_KEY, JSON.stringify(payload));
  } catch {
    /* Storage can be unavailable in private mode; the reader still works. */
  }
}

export function clearReaderState(): void {
  try {
    localStorage.removeItem(READER_STORE_KEY);
  } catch {
    /* ignore */
  }
}
