/**
 * Research-paper layout analysis and reading-order reconstruction.
 *
 * PDF text items only know where glyphs sit on a page — not how a human reads
 * them. This module turns those positioned fragments into lines, detects a
 * two-column gutter, restores human reading order (header → left column →
 * right column → footer), groups lines into semantic blocks (title, authors,
 * headings, paragraphs, equations, tables, footnotes), re-joins paragraphs
 * that continue across columns or pages, and finally emits sentence-sized
 * reading units. Every unit keeps character-level provenance so the viewer can
 * highlight the exact rectangles of the sentence being spoken.
 *
 * The analysis is deliberately pure (no DOM, no PDF.js): it is deterministic,
 * easy to reason about, and runs fully in the browser on-device.
 */
import { LIMITS } from '../data';
import { cleanForSpeech } from '../text';

export type BlockKind = 'title' | 'authors' | 'heading' | 'paragraph' | 'equation' | 'table' | 'footnote';
export type PageLayout = 'single' | 'two-column';
export type ColumnKind = 'single' | 'left' | 'right' | 'span';

export interface RawFragment {
  text: string;
  /** Viewport coordinates at scale 1, y measured from the top of the page. */
  x: number;
  xEnd: number;
  baselineY: number;
  fontSize: number;
}

export interface RawPageInput {
  pageIndex: number;
  width: number;
  height: number;
  fragments: RawFragment[];
}

export interface PaperRect {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RawLine {
  page: number;
  text: string;
  x0: number;
  x1: number;
  baselineY: number;
  top: number;
  bottom: number;
  fontSize: number;
  column: ColumnKind;
  streamKey: string;
  streamLeft: number;
  streamRight: number;
  wideGaps: number;
  order: number;
  /** The source row is a full-width header (title/authors) or a spanning line. */
  spanning: boolean;
}

export type TextPart = {
  text: string;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  lineOrder: number;
};

export interface PaperBlock {
  index: number;
  kind: BlockKind;
  text: string;
  sectionIndex: number;
  pageStart: number;
  pageEnd: number;
  parts: TextPart[];
  fontSize: number;
}

export interface PaperSection {
  index: number;
  title: string;
  page: number;
  blockIndex: number;
  firstUnit: number;
  unitCount: number;
}

export interface ReadingUnit {
  index: number;
  blockIndex: number;
  sectionIndex: number;
  kind: BlockKind;
  text: string;
  /** Sanitised English text sent to the speech engine. */
  speech: string;
  /** Same length as `text`, with invisible controls neutralised for Web Speech. */
  deviceText: string;
  pageStart: number;
  pageEnd: number;
  rects: PaperRect[];
  words: number;
}

export interface PageInfo {
  index: number;
  width: number;
  height: number;
  layout: PageLayout;
  gutter: number | null;
  lineCount: number;
  hasText: boolean;
}

export interface ReaderPaper {
  pages: PageInfo[];
  pageCount: number;
  layout: 'single' | 'two-column' | 'mixed';
  bodyFontSize: number;
  blocks: PaperBlock[];
  sections: PaperSection[];
  units: ReadingUnit[];
  totalWords: number;
  pagesWithoutText: number[];
  fullText: string;
}

interface RowFragment extends RawFragment {
  cy: number;
  text: string;
}

interface Row {
  cy: number;
  baselineY: number;
  fontSize: number;
  fragments: RowFragment[];
  textLength: number;
}

const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Normalises PDF text: odd spaces, control characters, and collapsed whitespace. */
export function normalizeText(text: string): string {
  return text
    .replace(/\u00A0|\u2000-\u200A|\u202F|\u205F|\u3000/g, ' ')
    .replace(INVISIBLE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripControlsKeepLayout(text: string): string {
  return text.replace(INVISIBLE, ' ').replace(/[\r\n\t]+/g, ' ');
}

function weightedQuantile(values: Array<{ value: number; weight: number }>, q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a.value - b.value);
  const total = sorted.reduce((sum, entry) => sum + entry.weight, 0);
  if (total <= 0) return sorted[Math.floor((sorted.length - 1) * q)].value;
  const threshold = total * q;
  let acc = 0;
  for (const entry of sorted) {
    acc += entry.weight;
    if (acc >= threshold) return entry.value;
  }
  return sorted[sorted.length - 1].value;
}

function weightedMedian(values: Array<{ value: number; weight: number }>): number {
  return weightedQuantile(values, 0.5);
}

/* ==========================================================================
 * Step 1 — positioned text fragments → visual rows
 * ========================================================================== */

function buildRows(fragments: RawFragment[]): Row[] {
  const prepared: RowFragment[] = [];
  for (const fragment of fragments) {
    const text = normalizeText(fragment.text);
    if (!text) continue;
    const x = Math.min(fragment.x, fragment.xEnd);
    const xEnd = Math.max(fragment.x, fragment.xEnd);
    const fontSize = clamp(fragment.fontSize || 10, 1, 500);
    if (xEnd - x <= 0.01) {
      // Zero-width fragments still carry text in rare fonts; give them a small box.
      prepared.push({ ...fragment, text, x, xEnd: x + Math.max(1, fontSize * 0.3), fontSize, cy: fragment.baselineY - fontSize * 0.3 });
    } else {
      prepared.push({ ...fragment, text, x, xEnd, fontSize, cy: fragment.baselineY - fontSize * 0.3 });
    }
  }
  prepared.sort((a, b) => a.cy - b.cy || a.x - b.x);

  const rows: Array<{ fragments: RowFragment[]; fontSize: number }> = [];
  for (const fragment of prepared) {
    let best: { row: (typeof rows)[number]; distance: number } | null = null;
    // Only the most recent rows can share a baseline, so a short scan is enough.
    for (let i = rows.length - 1; i >= Math.max(0, rows.length - 12); i--) {
      const row = rows[i];
      const tolerance = Math.max(1.8, 0.46 * Math.max(row.fontSize, fragment.fontSize));
      const distance = Math.abs(fragment.cy - row.fragments[0].cy);
      if (distance <= tolerance && (!best || distance < best.distance)) {
        best = { row, distance };
      }
    }
    if (best) {
      best.row.fragments.push(fragment);
      if (fragment.fontSize > best.row.fontSize) best.row.fontSize = fragment.fontSize;
    } else {
      rows.push({ fragments: [fragment], fontSize: fragment.fontSize });
    }
  }

  const out: Row[] = [];
  for (const raw of rows) {
    const fragments = raw.fragments.sort((a, b) => a.x - b.x);
    const weighted = fragments.map((f) => ({ value: f.fontSize, weight: Math.max(1, f.text.length) }));
    const fontSize = weightedMedian(weighted);
    const baselineY = weightedMedian(fragments.map((f) => ({ value: f.baselineY, weight: Math.max(1, f.text.length) })));
    out.push({
      cy: baselineY - fontSize * 0.3,
      baselineY,
      fontSize,
      fragments,
      textLength: fragments.reduce((sum, f) => sum + f.text.length, 0),
    });
  }
  return out.sort((a, b) => a.cy - b.cy);
}

/** Estimates the dominant body font size across the whole document. */
function estimateBodyFontSize(rowsByPage: Row[][]): number {
  const buckets = new Map<number, number>();
  let total = 0;
  for (const rows of rowsByPage) {
    for (const row of rows) {
      if (row.textLength < 22) continue;
      const bucket = Math.round(row.fontSize * 2) / 2;
      buckets.set(bucket, (buckets.get(bucket) ?? 0) + row.textLength);
      total += row.textLength;
    }
  }
  if (total === 0) {
    const all: Array<{ value: number; weight: number }> = [];
    for (const rows of rowsByPage) {
      for (const row of rows) {
        for (const fragment of row.fragments) all.push({ value: fragment.fontSize, weight: fragment.text.length });
      }
    }
    return weightedMedian(all) || 10;
  }
  let best = 10;
  let bestWeight = -1;
  for (const [size, weight] of buckets) {
    if (weight > bestWeight) {
      best = size;
      bestWeight = weight;
    }
  }
  return best;
}

/* ==========================================================================
 * Step 2 — gutter detection + reading order
 * ========================================================================== */

interface GutterInfo {
  gutter: number;
  columnTop: number;
}

function rowSides(row: Row, x: number): { left: RowFragment[]; right: RowFragment[]; crosses: boolean } {
  const left: RowFragment[] = [];
  const right: RowFragment[] = [];
  let crosses = false;
  for (const fragment of row.fragments) {
    if (fragment.x < x - 1 && fragment.xEnd > x + 1) {
      crosses = true;
    } else if (fragment.xEnd <= x + 0.5) {
      left.push(fragment);
    } else if (fragment.x >= x - 0.5) {
      right.push(fragment);
    } else {
      crosses = true;
    }
  }
  return { left, right, crosses };
}

function rowWideGaps(row: Row): number {
  let gaps = 0;
  for (let i = 1; i < row.fragments.length; i++) {
    const gap = row.fragments[i].x - row.fragments[i - 1].xEnd;
    if (gap > 1.6 * row.fontSize) gaps++;
  }
  return gaps;
}

function detectGutter(rows: Row[], pageWidth: number, bodySize: number): GutterInfo | null {
  if (rows.length < 4) return null;
  const bodyRows = rows.filter(
    (row) =>
      row.fontSize <= bodySize * 1.22 &&
      row.fontSize >= bodySize * 0.7 &&
      row.textLength >= 4 &&
      // Multi-column table rows have several wide internal gaps and say
      // nothing reliable about page columns. A row with one wide gap is either
      // a table row or a baseline shared by both page columns.
      rowWideGaps(row) < 2,
  );
  if (bodyRows.length < 4) return null;

  const minSideRows = 2;
  const start = Math.ceil(pageWidth * 0.32);
  const end = Math.floor(pageWidth * 0.68);
  if (end <= start) return null;

  interface Candidate {
    x: number;
    score: number;
    leftRows: number;
    rightRows: number;
    crossingRows: number;
  }
  const candidates: Candidate[] = [];
  let bestScore = -Infinity;
  for (let x = start; x <= end; x++) {
    let leftRows = 0;
    let rightRows = 0;
    let crossingRows = 0;
    for (const row of bodyRows) {
      const { left, right, crosses } = rowSides(row, x);
      if (crosses) crossingRows++;
      else if (left.length > 0 && right.length > 0) {
        // Fragments sit on both sides of x inside one row without touching the
        // cut: this row itself is laid out in two columns.
        leftRows++;
        rightRows++;
      } else if (left.length > 0) {
        leftRows++;
      } else if (right.length > 0) {
        rightRows++;
      }
    }
    // Two columns need a real stack of rows wholly on the left *and* wholly on
    // the right. Spanning lines (title, authors, abstract, wide footers) cross
    // the cut and are tolerated in smaller numbers.
    const score = Math.min(leftRows, rightRows) - 0.6 * crossingRows;
    if (score > bestScore) bestScore = score;
    candidates.push({ x, score, leftRows, rightRows, crossingRows });
  }
  if (bestScore <= 0) return null;

  const plateau = candidates.filter((c) => c.score === bestScore);
  const best = plateau[Math.floor(plateau.length / 2)];
  if (best.leftRows < minSideRows || best.rightRows < minSideRows) return null;
  if (best.leftRows + best.rightRows < 5) return null;
  if (Math.min(best.leftRows, best.rightRows) < best.crossingRows) return null;
  const gutter = (plateau[0].x + plateau[plateau.length - 1].x) / 2;

  // The first body row that has text on both sides of the gutter (either a row
  // laid out in two columns, or the first pair of left/right rows at nearly the
  // same height) marks where the columns begin.
  let columnTop = Infinity;
  let leftTop = Infinity;
  let rightTop = Infinity;
  for (const row of bodyRows) {
    const { left, right, crosses } = rowSides(row, gutter);
    if (crosses) continue;
    if (left.length > 0 && right.length > 0) {
      columnTop = Math.min(columnTop, row.cy);
    } else if (left.length > 0) {
      leftTop = Math.min(leftTop, row.cy);
    } else if (right.length > 0) {
      rightTop = Math.min(rightTop, row.cy);
    }
  }
  if (!Number.isFinite(columnTop) && Number.isFinite(leftTop) && Number.isFinite(rightTop)) {
    columnTop = Math.max(leftTop, rightTop);
  }
  if (!Number.isFinite(columnTop)) columnTop = 0;
  return { gutter, columnTop };
}

function mergeFragmentsToLine(
  fragments: RowFragment[],
  fontSize: number,
  column: ColumnKind,
  spanning: boolean,
): { text: string; x0: number; x1: number; wideGaps: number } {
  const sorted = [...fragments].sort((a, b) => a.x - b.x);
  let text = '';
  let prevEnd = 0;
  let wideGaps = 0;
  let x0 = sorted[0].x;
  let x1 = sorted[0].xEnd;
  for (let i = 0; i < sorted.length; i++) {
    const fragment = sorted[i];
    const piece = fragment.text;
    if (!piece) continue;
    if (text.length > 0) {
      const gap = fragment.x - prevEnd;
      if (gap > 1.6 * fontSize) wideGaps++;
      // A visual gap wider than a hair space means the PDF stored separate words.
      if (gap > Math.max(0.8, 0.13 * fontSize) && !/\s$/.test(text) && !/^\s/.test(piece)) {
        text += ' ';
      }
    }
    text += piece;
    prevEnd = fragment.xEnd;
    x0 = Math.min(x0, fragment.x);
    x1 = Math.max(x1, fragment.xEnd);
  }
  void column;
  void spanning;
  return { text: normalizeText(text), x0, x1, wideGaps };
}

function buildPageLines(
  page: RawPageInput,
  rows: Row[],
  bodySize: number,
): { lines: RawLine[]; layout: PageLayout; gutter: number | null } {
  const gutterInfo = detectGutter(rows, page.width, bodySize);
  const gutter = gutterInfo?.gutter ?? null;
  const layout: PageLayout = gutter === null ? 'single' : 'two-column';
  const candidates: Array<Omit<RawLine, 'order' | 'streamKey' | 'streamLeft' | 'streamRight'>> = [];

  for (const row of rows) {
    const rowGroups: Array<{ fragments: RowFragment[]; column: ColumnKind; spanning: boolean }> = [];
    if (gutter === null) {
      rowGroups.push({ fragments: row.fragments, column: 'single', spanning: true });
    } else {
      const { left, right, crosses } = rowSides(row, gutter);
      const bothSides = left.length > 0 && right.length > 0;
      const bigHeader = row.fontSize > bodySize * 1.22 && bothSides;
      const topHeader = gutterInfo !== null && row.cy < gutterInfo.columnTop - 1 && bothSides;
      const wideTableRow = bothSides && rowWideGaps(row) >= 2;
      if (crosses || wideTableRow || (bothSides && (bigHeader || topHeader))) {
        rowGroups.push({ fragments: row.fragments, column: 'span', spanning: true });
      } else {
        if (left.length > 0) rowGroups.push({ fragments: left, column: 'left', spanning: false });
        if (right.length > 0) rowGroups.push({ fragments: right, column: 'right', spanning: false });
      }
    }

    for (const group of rowGroups) {
      const merged = mergeFragmentsToLine(group.fragments, row.fontSize, group.column, group.spanning);
      if (!merged.text) continue;
      const fontSize = weightedMedian(
        group.fragments.map((f) => ({ value: f.fontSize, weight: Math.max(1, f.text.length) })),
      );
      const baselineY = weightedMedian(
        group.fragments.map((f) => ({ value: f.baselineY, weight: Math.max(1, f.text.length) })),
      );
      candidates.push({
        page: page.pageIndex,
        text: merged.text,
        x0: merged.x0,
        x1: merged.x1,
        baselineY,
        top: baselineY - fontSize * 0.82,
        bottom: baselineY + fontSize * 0.28,
        fontSize,
        column: group.column,
        wideGaps: merged.wideGaps,
        spanning: group.spanning,
      });
    }
  }

  // Deduplicate fake-bold / double-layer text: identical words at (almost)
  // exactly the same place are one visual line, not two sentences to read.
  const lines: typeof candidates = [];
  for (const candidate of [...candidates].sort((a, b) => a.top - b.top || a.x0 - b.x0)) {
    const duplicate = lines.some(
      (existing) =>
        existing.text === candidate.text &&
        existing.column === candidate.column &&
        Math.abs((existing.top + existing.bottom) / 2 - (candidate.top + candidate.bottom) / 2) <
          Math.max(1.5, existing.fontSize * 0.45) &&
        Math.min(existing.x1, candidate.x1) - Math.max(existing.x0, candidate.x0) >
          0.5 * Math.min(existing.x1 - existing.x0, candidate.x1 - candidate.x0),
    );
    if (!duplicate) lines.push(candidate);
  }

  // Restore human reading order: spanning separators split the page into bands;
  // inside each band the entire left column is read before the right column.
  const ordered: Array<Omit<RawLine, 'streamKey' | 'streamLeft' | 'streamRight' | 'order'> & { streamKey: string }> = [];
  const centerY = (line: { top: number; bottom: number }): number => (line.top + line.bottom) / 2;
  if (layout === 'single' || gutter === null) {
    for (const line of [...lines].sort((a, b) => a.top - b.top || a.x0 - b.x0)) {
      ordered.push({ ...line, streamKey: `p${page.pageIndex}-single` });
    }
  } else {
    const spans = lines.filter((l) => l.column === 'span').sort((a, b) => a.top - b.top || a.x0 - b.x0);
    let remaining = lines.filter((l) => l.column !== 'span').sort((a, b) => a.top - b.top || a.x0 - b.x0);
    let bandId = 0;
    const emitBand = (band: typeof remaining): void => {
      if (band.length === 0) return;
      const sorted = (list: typeof band): typeof band =>
        [...list].sort((a, b) => a.top - b.top || a.x0 - b.x0);
      const left = sorted(band.filter((l) => l.column === 'left'));
      const right = sorted(band.filter((l) => l.column === 'right'));
      // Small-font footnotes at the bottom of a column are deferred until after
      // both columns of the band, so a sentence that wraps from the left
      // column to the right column is never interrupted by a footnote.
      const isFootnoteLine = (l: (typeof band)[number]): boolean => l.fontSize <= bodySize * 0.87;
      const leftMain = left.filter((l) => !isFootnoteLine(l));
      const leftFoot = left.filter(isFootnoteLine);
      const rightMain = right.filter((l) => !isFootnoteLine(l));
      const rightFoot = right.filter(isFootnoteLine);
      if (left.length > 0 && right.length > 0) {
        for (const line of leftMain) ordered.push({ ...line, streamKey: `p${page.pageIndex}-b${bandId}-L` });
        for (const line of rightMain) ordered.push({ ...line, streamKey: `p${page.pageIndex}-b${bandId}-R` });
        for (const line of [...leftFoot, ...rightFoot]) {
          ordered.push({
            ...line,
            streamKey: `p${page.pageIndex}-b${bandId}-${line.column === 'right' ? 'R' : 'L'}`,
          });
        }
        bandId++;
      } else {
        const only = sorted(band);
        for (const line of only) {
          const side = line.column === 'right' ? 'R' : 'L';
          ordered.push({ ...line, streamKey: `p${page.pageIndex}-b${bandId}-${side}` });
        }
        bandId++;
      }
    };
    for (const span of spans) {
      const threshold = centerY(span) - 1;
      const band = remaining.filter((l) => centerY(l) < threshold);
      remaining = remaining.filter((l) => centerY(l) >= threshold);
      emitBand(band);
      // Consecutive spanning lines (titles, author lists, full-width abstracts)
      // form one stream so paragraphs above and below the columns are grouped
      // line by line instead of being split and stitched back together.
      const previousLine = ordered[ordered.length - 1];
      const spanKey =
        previousLine && previousLine.column === 'span'
          ? previousLine.streamKey
          : `p${page.pageIndex}-s${ordered.length}`;
      ordered.push({ ...span, streamKey: spanKey });
    }
    emitBand(remaining);
  }

  const byStream = new Map<string, typeof ordered>();
  for (const line of ordered) {
    if (line.column === 'span') continue;
    const list = byStream.get(line.streamKey) ?? [];
    list.push(line);
    byStream.set(line.streamKey, list);
  }
  const streamBounds = new Map<string, { left: number; right: number }>();
  for (const [key, list] of byStream) {
    if (layout === 'two-column') {
      // A column has one consistent left edge and one right edge.
      streamBounds.set(key, {
        left: Math.min(...list.map((l) => l.x0)),
        right: Math.max(...list.map((l) => l.x1)),
      });
      continue;
    }
    // Single-column pages mix the body column with wider/narrower elements
    // (abstract, displayed equations, footnotes). Use the body weight to find
    // the dominant margins instead of the raw extremes.
    const streamBody = weightedMedian(
      list.map((l) => ({ value: Math.round(l.fontSize * 2) / 2, weight: Math.max(1, l.text.length) })),
    );
    const body = list.filter(
      (l) => Math.abs(l.fontSize - streamBody) <= streamBody * 0.12 && l.text.length >= 8,
    );
    const source = body.length >= 2 ? body : list;
    const left = weightedQuantile(
      source.map((l) => ({ value: l.x0, weight: Math.max(1, l.text.length) })),
      0.2,
    );
    const right = weightedQuantile(
      source.map((l) => ({ value: l.x1, weight: Math.max(1, l.text.length) })),
      0.85,
    );
    streamBounds.set(key, { left, right });
  }

  return {
    layout,
    gutter,
    lines: ordered.map((line, index) => {
      const bounds = streamBounds.get(line.streamKey) ?? { left: line.x0, right: line.x1 };
      return {
        ...line,
        streamLeft: bounds.left,
        streamRight: bounds.right,
        order: index,
      };
    }),
  };
}

/* ==========================================================================
 * Step 3 — line classification & block grouping
 * ========================================================================== */

const INLINE_HEADING = /^(abstract|index terms)\b\s*(?:[—–\-:.]\s*|\s+)(.+)$/i;

const KNOWN_HEADINGS =
  /^(?:abstract|index terms|introduction|related work|background|literature review|methodology|methods?|materials and methods|approach|experimental setup|experiments?|results?(?:\s+and\s+discussion)?|discussion|conclusions?|concluding remarks|references|bibliography|acknowledg(?:e)?ments?|appendix|limitations|future work|ethics statement)$/i;

const ROMAN_OR_DECIMAL_HEADING = /^(?:[IVXLC]{1,6}|\d{1,2}(?:\.\d{1,2})*)\.?\s+[A-Z0-9]/;
const LETTER_HEADING = /^[A-Z]\.\s+[A-Z][A-Za-z-]*(?:\s+(?:[A-Z][A-Za-z-]*|of|and|for|the|to|in|on|with)){0,6}$/;
function isTableCaption(text: string): boolean {
  if (text.length > 130) return false;
  const match = /^(?:table|tab\.)\s+(?:[IVXLC]{1,6}|\d{1,2})\b(.*)$/i.exec(text);
  if (!match) return false;
  const rest = (match[1] ?? '').trim();
  if (!rest) return true;
  if (/^[.:\-—–]/.test(rest)) return true;
  return rest === rest.toUpperCase() && /[A-Z]{2,}/.test(rest);
}

type LineRole = 'artifact' | 'inline-heading' | 'heading' | 'equation' | 'table-caption' | 'table-row' | 'footnote' | 'text';

interface InlineHeadingMatch {
  label: string;
  rest: string;
  prefixLength: number;
}

function canonicalLabel(label: string): string {
  const lower = label.toLowerCase();
  if (lower === 'abstract') return 'Abstract';
  if (lower === 'index terms') return 'Index Terms';
  return label;
}

function matchInlineHeading(line: RawLine): InlineHeadingMatch | null {
  const match = INLINE_HEADING.exec(line.text.trim());
  if (!match) return null;
  const rawRest = match[2] ?? '';
  const rest = rawRest.trim();
  if (!rest) return null;
  // Inline only when a real separator was used (Abstract—This…, Index Terms—…).
  const label = match[1];
  const afterLabel = line.text.trim().slice(label.length);
  if (!/^[—–\-:.]/.test(afterLabel) && !/^\s+(?:this|we|in|the|a|an)\b/i.test(afterLabel)) return null;
  const text = line.text.trim();
  const found = text.indexOf(rest, label.length);
  const prefixLength = found >= 0 ? found : label.length;
  return { label: canonicalLabel(label), rest, prefixLength: Math.max(label.length, prefixLength) };
}

function isPageArtifact(line: RawLine, pageHeight: number, bodySize: number): boolean {
  const text = line.text.trim();
  if (!text) return true;
  const cy = (line.top + line.bottom) / 2;
  const extreme = cy < pageHeight * 0.048 || cy > pageHeight * 0.952;
  const tinyAtEdge = cy > pageHeight * 0.9 && line.fontSize <= bodySize * 0.9;
  if (/^(?:page\s*)?\d{1,4}(?:\s*(?:of|\/)\s*\d{1,4})?$/i.test(text) && (extreme || cy > pageHeight * 0.86 || cy < pageHeight * 0.12)) {
    return true;
  }
  if (extreme && text.length <= 4 && /^(?:\d+|[ivxlcdm]+)$/i.test(text)) return true;
  if ((extreme || (tinyAtEdge && line.column === 'span')) && /©|copyright|all rights reserved|doi:|https?:\/\/|www\.|preprint|arxiv/i.test(text)) {
    return true;
  }
  if (cy > pageHeight * 0.965 || cy < pageHeight * 0.035) return true;
  return false;
}

function isStandaloneHeading(line: RawLine, bodySize: number, pageHeight: number): boolean {
  const text = line.text.trim();
  if (text.length < 2 || text.length > 88) return false;
  // Headings do not end with sentence punctuation (allow a trailing colon).
  if (/[.!?…]["')\]]?$/.test(text)) return false;
  if (KNOWN_HEADINGS.test(text.replace(/[:.]$/, '').trim())) return true;
  // Large text near the top of page 1 is the paper's title and author block,
  // not a section heading. That block is classified separately.
  const frontMatterZone = line.page === 0 && line.top < pageHeight * 0.34 && line.fontSize >= bodySize * 1.18;
  if (frontMatterZone) return false;
  const noPunct = text.replace(/[^A-Za-z]/g, '');
  const allCaps = noPunct.length >= 3 && text === text.toUpperCase() && /[A-Z]/.test(text);
  if (allCaps && text.length <= 72) return true;
  const larger = line.fontSize >= bodySize * 1.12;
  if (larger && text.length <= 72) return true;
  if (ROMAN_OR_DECIMAL_HEADING.test(text) && text.length <= 72) return true;
  if (LETTER_HEADING.test(text) && text.length <= 72) return true;
  return false;
}

function isEquationLine(line: RawLine): boolean {
  const text = line.text.trim();
  if (!text || text.length > 130) return false;
  const body = text.replace(/\(\d+(?:\.\d+)?[a-z]?\)\s*$/i, '').trim();
  if (!body) return false;
  const operators = (body.match(/[=+×÷∑∫√∞≈≠≤≥±∓−^_]/g) ?? []).length;
  const greek = (body.match(/[\u0370-\u03FF]/g) ?? []).length;
  const digits = (body.match(/\d/g) ?? []).length;
  const proseWords = body.split(/\s+/).filter((word) => /^[A-Za-z]{3,}[.,;:!?]?$/.test(word));
  if (operators === 0) return false;
  if (proseWords.length > 2) return false;
  if (body.length > 90 && proseWords.length > 0) return false;
  // Needs a clear maths signal beyond a stray hyphen in a title.
  return digits > 0 || greek > 0 || /[=+×÷∑∫√≈≠≤≥±]/.test(body) || operators >= 2;
}

function isTableRow(line: RawLine): boolean {
  if (line.wideGaps >= 2) return true;
  if (line.wideGaps >= 1) {
    const numbers = line.text.match(/\b\d+(?:\.\d+)?%?\b/g) ?? [];
    if (numbers.length >= 2) return true;
  }
  return false;
}

function classifyLine(line: RawLine, pageHeight: number, bodySize: number): LineRole {
  if (isPageArtifact(line, pageHeight, bodySize)) return 'artifact';
  // Captions are checked before headings: "TABLE I. ACCURACY…" is all-caps
  // and would otherwise look like a section heading.
  if (isTableCaption(line.text.trim())) return 'table-caption';
  if (matchInlineHeading(line)) return 'inline-heading';
  if (isStandaloneHeading(line, bodySize, pageHeight)) return 'heading';
  if (isEquationLine(line)) return 'equation';
  const small = line.fontSize <= bodySize * 0.87;
  const cy = (line.top + line.bottom) / 2;
  if (small && (cy > pageHeight * 0.55 || /^(?:[*†‡§¶]|\d{1,2}\s*[.)]|[a-z]\s*[.)])\s+/.test(line.text.trim()))) {
    return 'footnote';
  }
  return 'text';
}

function makePart(line: RawLine, text: string, offsetFraction = 0, fraction = 1): TextPart {
  const width = Math.max(1, line.x1 - line.x0) * fraction;
  return {
    text,
    page: line.page,
    x: line.x0 + Math.max(0, line.x1 - line.x0) * offsetFraction,
    y: line.top,
    width,
    height: Math.max(1, line.bottom - line.top),
    fontSize: line.fontSize,
    lineOrder: line.order,
  };
}

/**
 * Joins line parts into block text while recording the character range each
 * line occupies. A hyphen at a line/column/page break before a lowercase word
 * is treated as a soft line-break hyphen and removed.
 */
function composeParts(parts: TextPart[]): { text: string; ranges: Array<{ start: number; end: number; part: TextPart; display: string }> } {
  let text = '';
  const ranges: Array<{ start: number; end: number; part: TextPart; display: string }> = [];
  for (const part of parts) {
    let piece = part.text;
    if (!piece) continue;
    if (text.length > 0) {
      if (text.endsWith('-') && /^[a-z]/.test(piece)) {
        // Soft hyphen at a break: remove it from the previous line and join.
        text = text.slice(0, -1);
        const previous = ranges[ranges.length - 1];
        if (previous) {
          previous.end -= 1;
          previous.display = previous.display.slice(0, -1);
          if (previous.display.length === 0) ranges.pop();
        }
      } else {
        text += ' ';
      }
    }
    const start = text.length;
    text += piece;
    ranges.push({ start, end: text.length, part, display: piece });
  }
  return { text, ranges };
}

interface BlockBuilder {
  kind: BlockKind;
  parts: TextPart[];
  streamKey: string;
  inlineHeading?: boolean;
}

function finalizeBlock(builder: BlockBuilder, index: number, sectionIndex: number): PaperBlock {
  const composed = composeParts(builder.parts);
  const pageStart = Math.min(...builder.parts.map((p) => p.page));
  const pageEnd = Math.max(...builder.parts.map((p) => p.page));
  const fontSize = Math.max(...builder.parts.map((p) => p.fontSize));
  return {
    index,
    kind: builder.kind,
    text: composed.text,
    sectionIndex,
    pageStart,
    pageEnd,
    parts: builder.parts.map((part) => ({ ...part })),
    fontSize,
  };
}

function isCenteredLine(
  line: { x0: number; x1: number; fontSize: number },
  streamLeft: number,
  streamRight: number,
  pageWidth: number,
): boolean {
  const leftMargin = line.x0 - streamLeft;
  const rightMargin = streamRight - line.x1;
  return (
    leftMargin > 0.6 * line.fontSize &&
    rightMargin > 0.6 * line.fontSize &&
    Math.abs(leftMargin - rightMargin) <= Math.max(6, pageWidth * 0.06)
  );
}

const TRAILING_ABBREVIATION =
  /\b(?:eq|eqs|fig|figs|ref|refs|sec|secs|tab|al|e\.g|i\.e|etc|vs|no|vol|pp|dr|mr|mrs|ms|prof|approx|cf|resp|st)\.$/i;

/** True when the text ends with sentence-final punctuation rather than an abbreviation. */
function endsWithSentence(text: string): boolean {
  const trimmed = text.trimEnd();
  if (!/[.!?…]["')\]]*$/.test(trimmed)) return false;
  return !TRAILING_ABBREVIATION.test(trimmed);
}

function shouldBreakParagraph(
  prevText: string,
  prevLine: { x0: number; x1: number; bottom: number; fontSize: number; page: number },
  line: RawLine,
  streamLeft: number,
  streamRight: number,
  pageWidth: number,
): boolean {
  const gap = line.top - prevLine.bottom;
  const ref = Math.max(line.fontSize, prevLine.fontSize);
  if (gap > 0.62 * ref) return true;
  const similarFont = Math.abs(line.fontSize - prevLine.fontSize) <= 0.2 * ref;
  if (!similarFont) return true;
  // Centred lines (titles, author lists, centred captions) share a block even
  // though each line's left edge sits far inside the column.
  const prevCentered = isCenteredLine(prevLine, streamLeft, streamRight, pageWidth);
  const lineCentered = isCenteredLine(line, streamLeft, streamRight, pageWidth);
  if (prevCentered && lineCentered) return false;
  // First-line indent: the new line starts noticeably to the right of the
  // previous (flush-left) line of the same paragraph.
  void streamLeft;
  void streamRight;
  if (line.x0 > prevLine.x0 + 0.65 * line.fontSize) return true;
  const terminal = endsWithSentence(prevText);
  const prevShort = prevLine.x1 < streamRight - 1.3 * ref;
  // Short terminal line followed by a flush-left capitalised line = new paragraph
  // in block-style papers that don't indent.
  if (terminal && prevShort && /^[A-Z0-9"“']/.test(line.text.trim())) return true;
  return false;
}

function buildBlocks(
  lines: RawLine[],
  pageHeights: Map<number, number>,
  pageWidths: Map<number, number>,
  bodySize: number,
): BlockBuilder[] {
  const blocks: BlockBuilder[] = [];
  let current: BlockBuilder | null = null;
  let currentPrev: { x0: number; x1: number; bottom: number; fontSize: number; page: number; text: string } | null = null;
  let streamKey = '';

  const flush = (): void => {
    if (current && current.parts.length > 0) blocks.push(current);
    current = null;
    currentPrev = null;
  };

  for (const line of lines) {
    if (line.streamKey !== streamKey) {
      flush();
      streamKey = line.streamKey;
    }
    const pageHeight = pageHeights.get(line.page) ?? 792;
    const role = classifyLine(line, pageHeight, bodySize);

    if (role === 'artifact') {
      flush();
      continue;
    }

    if (role === 'inline-heading') {
      const inline = matchInlineHeading(line);
      if (inline) {
        flush();
        const headingPart = makePart(line, inline.label, 0, Math.min(1, inline.label.length / Math.max(1, line.text.trim().length)));
        blocks.push({ kind: 'heading', parts: [headingPart], streamKey: line.streamKey, inlineHeading: true });
        const startFraction = Math.min(1, inline.prefixLength / Math.max(1, line.text.trim().length));
        const restPart = makePart(line, inline.rest, startFraction, Math.max(0.05, 1 - startFraction));
        current = { kind: 'paragraph', parts: [restPart], streamKey: line.streamKey };
        currentPrev = {
          x0: restPart.x,
          x1: restPart.x + restPart.width,
          bottom: restPart.y + restPart.height,
          fontSize: line.fontSize,
          page: line.page,
          text: inline.rest,
        };
        continue;
      }
    }

    if (role === 'heading') {
      flush();
      blocks.push({ kind: 'heading', parts: [makePart(line, line.text.trim())], streamKey: line.streamKey });
      continue;
    }

    if (role === 'equation') {
      if (current && current.kind === 'equation') {
        current.parts.push(makePart(line, line.text.trim()));
        currentPrev = {
          x0: line.x0,
          x1: line.x1,
          bottom: line.bottom,
          fontSize: line.fontSize,
          page: line.page,
          text: line.text.trim(),
        };
        continue;
      }
      flush();
      current = { kind: 'equation', parts: [makePart(line, line.text.trim())], streamKey: line.streamKey };
      currentPrev = {
        x0: line.x0,
        x1: line.x1,
        bottom: line.bottom,
        fontSize: line.fontSize,
        page: line.page,
        text: line.text.trim(),
      };
      continue;
    }

    if (role === 'table-caption') {
      flush();
      current = { kind: 'table', parts: [makePart(line, line.text.trim())], streamKey: line.streamKey };
      currentPrev = {
        x0: line.x0,
        x1: line.x1,
        bottom: line.bottom,
        fontSize: line.fontSize,
        page: line.page,
        text: line.text.trim(),
      };
      continue;
    }

    if (current && current.kind === 'table') {
      if (isTableRow(line)) {
        current.parts.push(makePart(line, line.text.trim()));
        currentPrev = {
          x0: line.x0,
          x1: line.x1,
          bottom: line.bottom,
          fontSize: line.fontSize,
          page: line.page,
          text: line.text.trim(),
        };
        continue;
      }
      flush();
    }

    if (role === 'footnote') {
      const gap = currentPrev ? line.top - currentPrev.bottom : Infinity;
      if (current && current.kind === 'footnote' && gap <= 0.85 * line.fontSize) {
        current.parts.push(makePart(line, line.text.trim()));
        currentPrev = {
          x0: line.x0,
          x1: line.x1,
          bottom: line.bottom,
          fontSize: line.fontSize,
          page: line.page,
          text: line.text.trim(),
        };
        continue;
      }
      flush();
      current = { kind: 'footnote', parts: [makePart(line, line.text.trim())], streamKey: line.streamKey };
      currentPrev = {
        x0: line.x0,
        x1: line.x1,
        bottom: line.bottom,
        fontSize: line.fontSize,
        page: line.page,
        text: line.text.trim(),
      };
      continue;
    }

    // Ordinary paragraph text.
    if (current && current.kind === 'paragraph' && currentPrev) {
      if (currentPrev.page !== line.page) {
        // Same stream cannot cross pages, but keep the logic defensive.
        flush();
      } else if (
        shouldBreakParagraph(
          currentPrev.text,
          currentPrev,
          line,
          line.streamLeft,
          line.streamRight,
          pageWidths.get(line.page) ?? 612,
        )
      ) {
        flush();
      }
    } else if (current) {
      flush();
    }

    if (!current) {
      current = { kind: 'paragraph', parts: [makePart(line, line.text.trim())], streamKey: line.streamKey };
    } else {
      current.parts.push(makePart(line, line.text.trim()));
    }
    currentPrev = {
      x0: line.x0,
      x1: line.x1,
      bottom: line.bottom,
      fontSize: line.fontSize,
      page: line.page,
      text: line.text.trim(),
    };
  }
  flush();
  return blocks;
}

/** Re-joins paragraphs that continue across a column or page boundary. */
function isContinuation(prev: BlockBuilder, next: BlockBuilder): boolean {
  if (prev.kind !== 'paragraph' || next.kind !== 'paragraph') return false;
  const prevText = prev.parts.length > 0 ? prev.parts[prev.parts.length - 1].text.trim() : '';
  const nextText = next.parts[0]?.text.trim() ?? '';
  const prevEndsTerminal = endsWithSentence(prevText);
  // A lowercase start is an extra continuation signal: it catches the cases
  // where sentence-ending detection was fooled by an unusual abbreviation at
  // the column or page break.
  const nextStartsLower = /^[a-z]/.test(nextText);
  return !prevEndsTerminal || nextStartsLower;
}

function mergeContinuationParagraphs(builders: BlockBuilder[]): BlockBuilder[] {
  const merged: BlockBuilder[] = [];
  let index = 0;
  while (index < builders.length) {
    const builder = builders[index];
    const prev = merged[merged.length - 1];
    if (
      builder.kind === 'paragraph' &&
      prev &&
      prev.kind === 'paragraph' &&
      !prev.inlineHeading &&
      prev.streamKey !== builder.streamKey &&
      isContinuation(prev, builder)
    ) {
      prev.parts.push(...builder.parts);
      prev.streamKey = builder.streamKey;
      index++;
      continue;
    }
    // Footnotes (column or page footnotes) can sit between a paragraph that
    // breaks at a page edge and its continuation at the top of the next page.
    // Merge across them and keep the notes right after the completed paragraph.
    if (
      builder.kind === 'footnote' &&
      prev &&
      prev.kind === 'paragraph' &&
      !prev.inlineHeading
    ) {
      let look = index;
      while (look < builders.length && builders[look].kind === 'footnote') look++;
      if (look < builders.length && builders[look].kind === 'paragraph' && isContinuation(prev, builders[look])) {
        prev.parts.push(...builders[look].parts);
        prev.streamKey = builders[look].streamKey;
        for (let i = index; i < look; i++) {
          merged.push({ ...builders[i], parts: [...builders[i].parts] });
        }
        index = look + 1;
        continue;
      }
    }
    merged.push({ ...builder, parts: [...builder.parts] });
    index++;
  }
  return merged;
}

/* ==========================================================================
 * Step 4 — sentences, provenance rectangles and the reading plan
 * ========================================================================== */

interface Span {
  start: number;
  end: number;
}

function trimSpan(raw: string, start: number, end: number): Span | null {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(raw[s])) s++;
  while (e > s && /\s/.test(raw[e - 1])) e--;
  return e > s ? { start: s, end: e } : null;
}

function segmentSentences(raw: string): Span[] {
  const spans: Span[] = [];
  const SegmenterCtor = (Intl as unknown as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (SegmenterCtor) {
    try {
      const segmenter = new SegmenterCtor('en', { granularity: 'sentence' });
      for (const seg of segmenter.segment(raw)) {
        const span = trimSpan(raw, seg.index, seg.index + seg.segment.length);
        if (span) spans.push(span);
      }
    } catch {
      /* fall through to regex splitter */
    }
  }
  if (spans.length === 0) {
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
    if (spans.length === 0) {
      const span = trimSpan(raw, 0, raw.length);
      if (span) spans.push(span);
    }
  }
  return spans;
}

const ABBREVIATION_END = /\b(?:al|e\.g|i\.e|etc|vs|fig|figs|eq|eqs|sec|secs|tab|dr|mr|mrs|ms|prof|no|vol|pp|approx|cf|resp|st|ref|refs)\.$/i;
const INITIAL_END = /(?:^|\s)[A-Z]\.$/;

function segmentWithAbbreviations(raw: string): Span[] {
  const base = segmentSentences(raw);
  if (base.length <= 1) return base;
  const merged: Span[] = [];
  for (const span of base) {
    const prev = merged[merged.length - 1];
    if (prev) {
      const prevText = raw.slice(prev.start, prev.end).trimEnd();
      const nextText = raw.slice(span.start, span.end);
      const isAbbrev = ABBREVIATION_END.test(prevText) || INITIAL_END.test(prevText);
      const isUnterminated = !/[.!?…]["')\]]*$/.test(prevText);
      const nextLower = /^[a-z]/.test(nextText);
      if (isAbbrev || isUnterminated || (nextLower && /[,;:]$/.test(prevText))) {
        prev.end = span.end;
        continue;
      }
    }
    merged.push({ ...span });
  }
  return merged;
}

function splitOversized(raw: string, span: Span, max: number, depth = 0): Span[] {
  const length = span.end - span.start;
  if (length <= max || depth > 10) return [span];
  const text = raw.slice(span.start, span.end);
  const window = text.slice(0, max + 1);
  const minCut = Math.floor(max * 0.4);
  let cut = -1;
  for (let i = Math.min(window.length - 1, max); i >= minCut; i--) {
    if (/[,;:\u2014\u2013]/.test(window[i]) && /\s/.test(text[i + 1] ?? ' ')) {
      cut = i + 1;
      break;
    }
  }
  if (cut < 0) {
    for (let i = Math.min(max, text.length - 1); i >= minCut; i--) {
      if (/\s/.test(text[i])) {
        cut = i;
        break;
      }
    }
  }
  if (cut < 0) {
    cut = max;
    const code = text.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut--;
  }
  if (cut <= 0 || cut >= length) return [span];
  const left = trimSpan(raw, span.start, span.start + cut);
  const right = trimSpan(raw, span.start + cut, span.end);
  const out: Span[] = [];
  if (left) out.push(...splitOversized(raw, left, max, depth + 1));
  if (right) out.push(...splitOversized(raw, right, max, depth + 1));
  return out;
}

function unitSpans(text: string, kind: BlockKind): Span[] {
  if (kind === 'heading') {
    return splitOversized(text, { start: 0, end: text.length }, LIMITS.maxChunkChars);
  }
  const spans: Span[] = [];
  for (const sentence of segmentWithAbbreviations(text)) {
    spans.push(...splitOversized(text, sentence, LIMITS.maxChunkChars));
  }
  return spans;
}

function rectsForSpan(
  composed: ReturnType<typeof composeParts>,
  span: Span,
): PaperRect[] {
  const rects: PaperRect[] = [];
  for (const range of composed.ranges) {
    const len = range.end - range.start;
    if (len <= 0) continue;
    const start = Math.max(span.start, range.start);
    const end = Math.min(span.end, range.end);
    if (end <= start) continue;
    const part = range.part;
    const ratioStart = clamp((start - range.start) / len, 0, 1);
    const ratioEnd = clamp((end - range.start) / len, 0, 1);
    const x = part.x + part.width * ratioStart;
    const width = Math.max(1, part.width * (ratioEnd - ratioStart));
    // Merge fragments that continue on the same visual line.
    const last = rects[rects.length - 1];
    if (
      last &&
      last.page === part.page &&
      Math.abs(last.y - part.y) < 0.5 &&
      part.x >= last.x - 1 &&
      part.x <= last.x + last.width + part.fontSize
    ) {
      const right = Math.max(last.x + last.width, x + width);
      last.width = right - last.x;
      continue;
    }
    rects.push({ page: part.page, x, y: part.y, width, height: part.height });
  }
  return rects;
}

function sanitizeDeviceText(text: string): string {
  return stripControlsKeepLayout(text);
}

function buildUnits(blocks: PaperBlock[]): ReadingUnit[] {
  const units: ReadingUnit[] = [];
  for (const block of blocks) {
    const composed = composeParts(block.parts);
    const text = composed.text.trim();
    if (!text) continue;
    // Recompute spans against the trimmed text so leading/trailing spaces map correctly.
    const leading = composed.text.length - composed.text.trimStart().length;
    let spans: Span[];
    if (block.kind === 'table') {
      // Tables are read line by line (caption, header row, data rows).
      spans = composed.ranges
        .map((range) => trimSpan(text, range.start - leading, range.end - leading))
        .filter((span): span is Span => span !== null);
    } else {
      spans = unitSpans(text, block.kind);
    }
    for (const rawSpan of spans) {
      const span = { start: rawSpan.start + leading, end: rawSpan.end + leading };
      const unitText = composed.text.slice(span.start, span.end).trim();
      if (!unitText) continue;
      const speech = cleanForSpeech(unitText);
      if (!/[\p{L}\p{N}]/u.test(speech)) continue;
      const rects = rectsForSpan(composed, span);
      if (rects.length === 0) continue;
      const pageStart = Math.min(...rects.map((r) => r.page));
      const pageEnd = Math.max(...rects.map((r) => r.page));
      units.push({
        index: units.length,
        blockIndex: block.index,
        sectionIndex: block.sectionIndex,
        kind: block.kind,
        text: unitText,
        speech,
        deviceText: sanitizeDeviceText(unitText),
        pageStart,
        pageEnd,
        rects,
        words: (unitText.match(/\S+/g) ?? []).length,
      });
    }
  }
  return units;
}

function detectTitleAndAuthors(
  builders: BlockBuilder[],
  blocks: PaperBlock[],
  bodySize: number,
  pageHeight: number,
): void {
  void builders;
  // Only blocks on the first page before the first heading can be front matter.
  const leading: PaperBlock[] = [];
  for (const block of blocks) {
    if (block.pageStart !== 0) break;
    if (block.kind === 'heading') break;
    if (block.kind === 'paragraph') leading.push(block);
    else break;
  }
  if (leading.length === 0) return;
  const maxFont = Math.max(...leading.map((b) => b.fontSize));
  let titleCount = 0;
  if (maxFont >= bodySize * 1.18) {
    for (const block of leading) {
      if (block.fontSize >= Math.max(bodySize * 1.18, maxFont * 0.86)) {
        block.kind = 'title';
        titleCount++;
      } else {
        break;
      }
    }
  } else {
    // Same-size title heuristic: only a short block sitting at the top of the
    // first page can be a title; ordinary body text is left alone.
    const first = leading[0];
    const top = first.parts[0]?.y ?? pageHeight;
    if (first.text.length <= 160 && top < pageHeight * 0.3) {
      first.kind = 'title';
      titleCount = 1;
    }
  }
  for (let i = titleCount; i < leading.length; i++) {
    leading[i].kind = 'authors';
  }
}

/* ==========================================================================
 * Public entry point
 * ========================================================================== */

export function buildReadingPlan(inputPages: RawPageInput[]): ReaderPaper {
  const pages = [...inputPages].sort((a, b) => a.pageIndex - b.pageIndex);
  const rowsByPage = pages.map((page) => buildRows(page.fragments));
  const bodySize = estimateBodyFontSize(rowsByPage);
  const pageHeights = new Map<number, number>();
  const pageWidths = new Map<number, number>();
  const pageInfos: PageInfo[] = [];
  const allLines: RawLine[] = [];
  let orderOffset = 0;

  pages.forEach((page, index) => {
    pageHeights.set(page.pageIndex, page.height);
    pageWidths.set(page.pageIndex, page.width);
    const rows = rowsByPage[index];
    const { lines, layout, gutter } = buildPageLines(page, rows, bodySize);
    for (const line of lines) allLines.push({ ...line, order: line.order + orderOffset });
    orderOffset += lines.length;
    pageInfos.push({
      index: page.pageIndex,
      width: page.width,
      height: page.height,
      layout,
      gutter,
      lineCount: lines.length,
      hasText: lines.some((line) => /[\p{L}\p{N}]/u.test(line.text)),
    });
  });

  const builders = mergeContinuationParagraphs(buildBlocks(allLines, pageHeights, pageWidths, bodySize));

  // Materialise blocks and identify front matter (title/authors).
  const provisional: PaperBlock[] = builders.map((builder, index) => finalizeBlock(builder, index, -1));
  detectTitleAndAuthors(builders, provisional, bodySize, rowsByPage[0] ? pages[0].height : 792);

  // Sections: every heading opens a section; front matter and anything before
  // the first heading belongs to section -1.
  const sections: PaperSection[] = [];
  let currentSection = -1;
  for (const block of provisional) {
    if (block.kind === 'heading') {
      const section: PaperSection = {
        index: sections.length,
        title: block.text,
        page: block.pageStart,
        blockIndex: block.index,
        firstUnit: 0,
        unitCount: 0,
      };
      sections.push(section);
      currentSection = section.index;
    }
    block.sectionIndex = currentSection;
  }
  if (sections.length === 0 && provisional.length > 0) {
    sections.push({ index: 0, title: 'Full paper', page: provisional[0].pageStart, blockIndex: 0, firstUnit: 0, unitCount: 0 });
    for (const block of provisional) block.sectionIndex = 0;
  }

  const units = buildUnits(provisional);
  for (const section of sections) {
    const inSection = units.filter((u) => u.sectionIndex === section.index);
    section.firstUnit = inSection[0]?.index ?? 0;
    section.unitCount = inSection.length;
  }

  const twoColumnPages = pageInfos.filter((p) => p.layout === 'two-column').length;
  const layout: ReaderPaper['layout'] =
    twoColumnPages === 0 ? 'single' : twoColumnPages === pageInfos.length ? 'two-column' : 'mixed';

  const pagesWithoutText = pageInfos.filter((p) => !p.hasText).map((p) => p.index);
  const totalWords = units.reduce((sum, unit) => sum + unit.words, 0);

  return {
    pages: pageInfos,
    pageCount: pages.length,
    layout,
    bodyFontSize: bodySize,
    blocks: provisional,
    sections,
    units,
    totalWords,
    pagesWithoutText,
    fullText: units.map((u) => u.text).join(' '),
  };
}
