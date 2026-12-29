import { LIMITS } from './data';

export interface WordSpan {
  text: string;
  /** Offsets within the full original script. */
  start: number;
  end: number;
  /** Offset within the chunk's raw text. */
  localStart: number;
  /** Estimated playback timing in source-audio seconds (speed = 1). */
  startTime: number;
  endTime: number;
  weight: number;
}

export interface Chunk {
  index: number;
  /** Offsets within the full original script (trimmed of surrounding whitespace). */
  start: number;
  end: number;
  /** Original text for this chunk. */
  text: string;
  /** Sanitised text sent to the neural TTS engine. */
  speech: string;
  /** Original text with invisible control characters neutralised (same length, for device voices). */
  deviceText: string;
  words: WordSpan[];
  duration: number;
}

export interface ValidationResult {
  ok: boolean;
  error?: string;
  warning?: string;
}

export interface PreparedScript {
  chunks: Chunk[];
  totalChars: number;
  estimatedDuration: number;
  warning?: string;
}

const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g;

/** Turns any user text into something safe and pronounceable for an English neural voice. */
export function cleanForSpeech(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(INVISIBLE, ' ')
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2013\u2014]/g, ', ')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/%/g, ' percent ')
    .replace(/\+/g, ' plus ')
    .replace(/=/g, ' equals ')
    .replace(/@/g, ' at ')
    .replace(/#/g, ' number ')
    .replace(/[\u2022\u00B7|/\\<>{}[\]^_`~*]/g, ' ')
    .replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\uFE0F\u200D]/gu, ' ')
    .replace(/[^\p{L}\p{M}\p{N}\s.,!?;:'"()\-$\u20AC\u00A3]/gu, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .replace(/\n/g, ' ')
    .replace(/ {2,}/g, ' ')
    .replace(/^[\s,;:]+/, '')
    .trim();
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/u).length;
}

export function validateScript(raw: string): ValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Your script is empty. Type or paste some words first.' };
  }
  const cleaned = cleanForSpeech(trimmed);
  const words = cleaned.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0) {
    return {
      ok: false,
      error: 'No speakable words found. Add some letters or numbers — emojis and symbols can’t be read aloud.',
    };
  }
  const latin = (cleaned.match(/[A-Za-z]/g) ?? []).length;
  const other = (cleaned.match(/[^\x00-\x7F]/g) ?? []).length;
  let warning: string | undefined;
  if (latin === 0 && other > 0) {
    warning =
      'This script doesn’t appear to use Latin letters. Neural voices here speak English — try Device voices with a matching language for better pronunciation.';
  }
  return { ok: true, warning };
}

interface RawSpan {
  start: number;
  end: number;
}

function trimSpan(raw: string, start: number, end: number): RawSpan | null {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(raw[s])) s++;
  while (e > s && /\s/.test(raw[e - 1])) e--;
  if (e <= s) return null;
  return { start: s, end: e };
}

function segmentSentences(raw: string): RawSpan[] {
  const spans: RawSpan[] = [];
  const SegmenterCtor = (Intl as unknown as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (SegmenterCtor) {
    try {
      const segmenter = new SegmenterCtor('en', { granularity: 'sentence' });
      for (const seg of segmenter.segment(raw)) {
        const span = trimSpan(raw, seg.index, seg.index + seg.segment.length);
        if (span) spans.push(span);
      }
      if (spans.length > 0) return spans;
    } catch {
      /* fall through to regex splitter */
    }
  }
  const re = /[^.!?\n]+(?:[.!?]+["')\]]*|$)\s*/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    if (match[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    const span = trimSpan(raw, match.index, match.index + match[0].length);
    if (span) spans.push(span);
  }
  if (spans.length === 0 && raw.trim()) {
    const span = trimSpan(raw, 0, raw.length);
    if (span) spans.push(span);
  }
  return spans;
}

function isSpeakable(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

/** Splits an over-long sentence at natural clause or word boundaries. */
function splitOversized(raw: string, span: RawSpan, max: number, depth = 0): RawSpan[] {
  const length = span.end - span.start;
  if (length <= max || depth > 10) return [span];
  const text = raw.slice(span.start, span.end);
  const window = text.slice(0, max + 1);
  const minCut = Math.floor(max * 0.4);
  let cut = -1;

  // Prefer clause punctuation followed by whitespace.
  for (let i = Math.min(window.length - 1, max); i >= minCut; i--) {
    const ch = window[i];
    const next = text[i + 1] ?? ' ';
    if (/[,;:\u2014\u2013]/.test(ch) && /\s/.test(next)) {
      cut = i + 1;
      break;
    }
  }
  // Otherwise use the last whitespace within the limit.
  if (cut < 0) {
    for (let i = Math.min(max, text.length - 1); i >= minCut; i--) {
      if (/\s/.test(text[i])) {
        cut = i;
        break;
      }
    }
  }
  // Last resort: hard cut, avoiding a split surrogate pair.
  if (cut < 0) {
    cut = max;
    const code = text.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut--;
  }
  if (cut <= 0 || cut >= length) return [span];

  const left = trimSpan(raw, span.start, span.start + cut);
  const right = trimSpan(raw, span.start + cut, span.end);
  const out: RawSpan[] = [];
  if (left) out.push(...splitOversized(raw, left, max, depth + 1));
  if (right) out.push(...splitOversized(raw, right, max, depth + 1));
  return out;
}

function wordWeight(word: string): number {
  const letters = (word.match(/[\p{L}\p{N}]/gu) ?? []).length;
  let weight = Math.max(2.2, letters + 1.6);
  if (letters <= 1) weight += 0.6;
  if (/[,;:\u2014\u2013-]$/.test(word)) weight += 1.5;
  if (/[.!?…]["')\]]*$/.test(word) && !/\b(?:Mr|Mrs|Ms|Dr|St|vs|etc)\.$/i.test(word)) weight += 2.2;
  return weight;
}

function buildChunk(raw: string, index: number, span: RawSpan): Chunk | null {
  const text = raw.slice(span.start, span.end);
  const speech = cleanForSpeech(text);
  if (!isSpeakable(speech)) return null;
  const words: WordSpan[] = [];
  const re = /\S+/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    words.push({
      text: m[0],
      start: span.start + m.index,
      end: span.start + m.index + m[0].length,
      localStart: m.index,
      startTime: 0,
      endTime: 0,
      weight: wordWeight(m[0]),
    });
  }
  // Keep character offsets identical to the raw chunk so Web Speech boundary
  // events map straight onto our highlighted word spans.
  const deviceText = text
    .replace(INVISIBLE, ' ')
    .replace(/[\r\n]/g, ' ');
  return { index, start: span.start, end: span.end, text, speech, deviceText, words, duration: 0 };
}

/**
 * Splits a script into TTS-sized chunks (sentences, or clauses for very long
 * sentences) and maps every chunk back to exact character offsets in the
 * original text so highlighting stays perfectly aligned.
 */
export function prepareScript(raw: string): PreparedScript {
  const base: RawSpan[] = [];
  for (const sentence of segmentSentences(raw)) {
    base.push(...splitOversized(raw, sentence, LIMITS.maxChunkChars));
  }

  // Merge tiny fragments (e.g. "Oh!" or "Wait…") with a neighbour when it reads naturally.
  const merged: RawSpan[] = [];
  for (const span of base) {
    const prev = merged[merged.length - 1];
    if (prev) {
      const gap = raw.slice(prev.end, span.start);
      const prevLen = prev.end - prev.start;
      const spanLen = span.end - span.start;
      const combined = span.end - prev.start;
      const crossesParagraph = /\n\s*\n/.test(gap);
      const tinyPrev = prevLen < LIMITS.minChunkChars;
      const tinySpan = spanLen < LIMITS.minChunkChars;
      if (!crossesParagraph && combined <= LIMITS.maxChunkChars && (tinyPrev || tinySpan)) {
        prev.end = span.end;
        continue;
      }
    }
    merged.push({ ...span });
  }

  const chunks: Chunk[] = [];
  for (const span of merged) {
    const chunk = buildChunk(raw, chunks.length, span);
    if (chunk) chunks.push(chunk);
  }

  let totalChars = 0;
  let estimatedDuration = 0;
  for (const chunk of chunks) {
    totalChars += chunk.end - chunk.start;
    estimatedDuration += estimateChunkDuration(chunk);
  }
  const validation = validateScript(raw);
  return { chunks, totalChars: Math.max(1, totalChars), estimatedDuration, warning: validation.warning };
}

/** Distributes the real audio duration across a chunk's words using length + punctuation weights. */
export function assignTimings(chunk: Chunk, duration: number): void {
  if (chunk.words.length === 0) return;
  chunk.duration = duration;
  const lead = Math.min(0.12, duration * 0.045);
  const tail = Math.min(0.16, duration * 0.05);
  const usable = Math.max(0.05, duration - lead - tail);
  const total = chunk.words.reduce((sum, w) => sum + w.weight, 0);
  let acc = 0;
  for (const word of chunk.words) {
    word.startTime = lead + (acc / total) * usable;
    acc += word.weight;
    word.endTime = lead + (acc / total) * usable;
  }
}

export function findWordAt(words: WordSpan[], time: number): number {
  if (words.length === 0) return -1;
  // Linear scan is fastest for the small arrays (typically 5–50 words) and exact.
  for (let i = words.length - 1; i >= 0; i--) {
    if (time >= words[i].startTime) return i;
  }
  return 0;
}

/** Weight-based duration guess used before the real audio arrives. */
export function estimateChunkDuration(chunk: Pick<Chunk, 'words'>): number {
  const total = chunk.words.reduce((sum, w) => sum + w.weight, 0);
  return Math.max(0.9, total * 0.0625);
}

/** Rough listen-time estimate for the whole script at a given speed. */
export function estimateListenSeconds(text: string, speed = 1): number {
  const words = text.trim().match(/\S+/gu) ?? [];
  if (words.length === 0) return 0;
  const sentences = (text.match(/[.!?]+(?:\s|$)/g) ?? []).length;
  const seconds = words.length / 2.65 + sentences * 0.22;
  return seconds / Math.max(0.1, speed);
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds + 1e-6);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}
