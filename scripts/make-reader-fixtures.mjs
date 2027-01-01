/**
 * Generates the PDF fixtures used by the Research Paper Reader tests and the
 * bundled sample paper. Everything is produced deterministically with plain
 * PDF syntax (plus a tiny RC4 handler for the password-protected fixture), so
 * no external PDF authoring tool or paid service is involved.
 *
 * Usage: npm run fixtures
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixturesDir = join(root, 'tests', 'fixtures');
const samplesDir = join(root, 'public', 'samples');

/* --------------------------------------------------------------------------
 * Text encoding (WinAnsi) + PDF writer
 * ------------------------------------------------------------------------ */

const WIN_ANSI = new Map([
  ['\u2018', 0x91], ['\u2019', 0x92], ['\u201c', 0x93], ['\u201d', 0x94],
  ['\u2022', 0x95], ['\u2013', 0x96], ['\u2014', 0x97], ['\u2026', 0x85],
  ['\u2020', 0x86], ['\u2021', 0x87], ['\u00a9', 0xa9], ['\u00b7', 0xb7],
  ['\u00d7', 0xd7], ['\u00b1', 0xb1], ['\u00a7', 0xa7], ['\u00b6', 0xb6],
  ['\u00b0', 0xb0], ['\u00e9', 0xe9],
]);

function encodeWinAnsi(text) {
  const bytes = [];
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (WIN_ANSI.has(ch)) bytes.push(WIN_ANSI.get(ch));
    else if (code <= 0xff) bytes.push(code);
    else if (code === 0x2212) bytes.push(0x2d);
    else throw new Error(`Character not representable in WinAnsi: ${JSON.stringify(ch)}`);
  }
  return bytes;
}

function escapePdfString(text) {
  let out = '';
  for (const byte of encodeWinAnsi(text)) {
    if (byte === 0x5c) out += '\\\\';
    else if (byte === 0x28) out += '\\(';
    else if (byte === 0x29) out += '\\)';
    else if (byte < 32 || byte > 126) out += `\\${byte.toString(8).padStart(3, '0')}`;
    else out += String.fromCharCode(byte);
  }
  return out;
}

const FONTS = {
  regular: 'Times-Roman',
  bold: 'Times-Bold',
  italic: 'Times-Italic',
  sans: 'Helvetica',
  sansBold: 'Helvetica-Bold',
};

/** Rough average glyph width factor, used only for eyeballing centred lines. */
const WIDTH_FACTOR = {
  regular: 0.46,
  bold: 0.5,
  italic: 0.46,
  sans: 0.52,
  sansBold: 0.55,
};

function fmt(n) {
  return Number(n.toFixed(2)).toString();
}

function approxWidth(text, font, size) {
  return text.length * (WIDTH_FACTOR[font] ?? 0.5) * size;
}

/**
 * A drawing surface for one page. `top` is the baseline distance measured from
 * the top edge of the page, which is how the fixtures are authored.
 */
function createSurface(width, height) {
  const ops = [];
  return {
    ops,
    width,
    height,
    text(x, top, str, { font = 'regular', size = 10 } = {}) {
      ops.push(
        `BT /${font} ${fmt(size)} Tf 1 0 0 1 ${fmt(x)} ${fmt(height - top)} Tm (${escapePdfString(str)}) Tj ET`,
      );
      return x + approxWidth(str, font, size);
    },
    centered(top, str, { font = 'regular', size = 10, x0 = 0, x1 = width } = {}) {
      const w = approxWidth(str, font, size);
      return this.text(x0 + (x1 - x0 - w) / 2, top, str, { font, size });
    },
    rect(x, top, w, h, gray = 0.85) {
      ops.push(`${fmt(gray)} g ${fmt(x)} ${fmt(height - top - h)} ${fmt(w)} ${fmt(h)} re f 0 g`);
    },
    line(x1, top1, x2, top2, { width: lw = 0.6, gray = 0.45 } = {}) {
      ops.push(
        `${fmt(gray)} G ${fmt(lw)} w ${fmt(x1)} ${fmt(height - top1)} m ${fmt(x2)} ${fmt(height - top2)} l S 0 G`,
      );
    },
  };
}

/* --------------------------------------------------------------------------
 * Minimal PDF object serialiser (with optional 40-bit RC4 encryption)
 * ------------------------------------------------------------------------ */

function md5(...parts) {
  const hash = createHash('md5');
  for (const part of parts) hash.update(part);
  return hash.digest();
}

function rc4(key, data) {
  const S = new Uint8Array(256);
  for (let i = 0; i < 256; i++) S[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + S[i] + key[i % key.length]) & 255;
    [S[i], S[j]] = [S[j], S[i]];
  }
  const out = Buffer.alloc(data.length);
  let i = 0;
  j = 0;
  for (let k = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + S[i]) & 255;
    [S[i], S[j]] = [S[j], S[i]];
    out[k] = data[k] ^ S[(S[i] + S[j]) & 255];
  }
  return out;
}

const PADDING = Buffer.from(
  '28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a',
  'hex',
);
const PERMISSIONS = 0xfffffffc; // signed -4: allow everything, no encryption of metadata
const PERMISSIONS_BYTES = Buffer.from([0xfc, 0xff, 0xff, 0xff]);

function padPassword(password) {
  const given = Buffer.from(password, 'latin1');
  if (given.length >= 32) return given.subarray(0, 32);
  return Buffer.concat([given, PADDING.subarray(0, 32 - given.length)]);
}

function setupEncryption(userPassword, ownerPassword) {
  const id = md5('voxara-reader-fixture-id');
  const ownerKey = md5(padPassword(ownerPassword)).subarray(0, 5);
  const O = rc4(ownerKey, padPassword(userPassword));
  const fileKey = md5(padPassword(userPassword), O, PERMISSIONS_BYTES, id).subarray(0, 5);
  const U = rc4(fileKey, PADDING);
  return { id, O, U, fileKey };
}

function objectKey(fileKey, objectNumber) {
  const extra = Buffer.from([
    objectNumber & 0xff,
    (objectNumber >> 8) & 0xff,
    (objectNumber >> 16) & 0xff,
    0,
    0,
  ]);
  return md5(fileKey, extra).subarray(0, Math.min(fileKey.length + 5, 16));
}

/**
 * Builds a PDF from page surfaces.
 *
 * @param {{ title: string, pages: ReturnType<typeof createSurface>[], encrypt?: { user: string, owner: string } }} options
 */
function buildPdf({ title, pages, encrypt = null }) {
  const objects = []; // objects[i] = { dict: string, stream?: Buffer }
  const add = (dict, stream = null) => {
    objects.push({ dict, stream });
    return objects.length;
  };

  const catalogId = add(''); // patched once the page tree exists
  const pagesId = add('');
  const fontIds = {};
  for (const [key, baseFont] of Object.entries(FONTS)) {
    fontIds[key] = add(
      `<< /Type /Font /Subtype /Type1 /BaseFont /${baseFont} /Encoding /WinAnsiEncoding >>`,
    );
  }
  const enc = encrypt ? setupEncryption(encrypt.user, encrypt.owner) : null;
  const encryptId = enc ? add('') : null;

  const fontResources = Object.entries(fontIds)
    .map(([key, id]) => `/${key} ${id} 0 R`)
    .join(' ');

  const pageIds = [];
  for (const surface of pages) {
    const content = Buffer.from(surface.ops.join('\n'), 'latin1');
    let stored = content;
    const contentId = objects.length + 1;
    const pageId = objects.length + 2;
    if (enc) stored = rc4(objectKey(enc.fileKey, contentId), content);
    add(`<< /Length ${stored.length} >>`, stored);
    add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${fmt(surface.width)} ${fmt(surface.height)}] ` +
        `/Resources << /Font << ${fontResources} >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = { dict: `<< /Type /Catalog /Pages ${pagesId} 0 R >>`, stream: null };
  objects[pagesId - 1] = {
    dict: `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`,
    stream: null,
  };
  if (enc && encryptId) {
    objects[encryptId - 1] = {
      dict:
        `<< /Filter /Standard /V 1 /R 2 /Length 40 /P ${PERMISSIONS | 0} ` +
        `/O <${enc.O.toString('hex')}> /U <${enc.U.toString('hex')}> >>`,
      stream: null,
    };
  }
  const chunks = [];
  const offsets = [];
  let cursor = 0;
  const push = (part) => {
    const buf = Buffer.isBuffer(part) ? part : Buffer.from(part, 'latin1');
    chunks.push(buf);
    cursor += buf.length;
  };

  push('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
  objects.forEach((obj, index) => {
    offsets.push(cursor);
    push(`${index + 1} 0 obj\n${obj.dict}\n`);
    if (obj.stream) {
      push('stream\n');
      push(obj.stream);
      push('\nendstream\n');
    }
    push('endobj\n');
  });

  const xrefOffset = cursor;
  push(`xref\n0 ${objects.length + 1}\n`);
  push('0000000000 65535 f \r\n');
  for (const offset of offsets) push(`${String(offset).padStart(10, '0')} 00000 n \r\n`);
  const idHex = (enc ? enc.id : md5(title)).toString('hex');
  push(
    `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R` +
      `${enc && encryptId ? ` /Encrypt ${encryptId} 0 R` : ''} /ID [<${idHex}><${idHex}>] >>\n` +
      `startxref\n${xrefOffset}\n%%EOF\n`,
  );
  return Buffer.concat(chunks);
}

/* --------------------------------------------------------------------------
 * Fixture layouts
 * ------------------------------------------------------------------------ */

const PAGE = { width: 612, height: 792 };
const BODY = 10; // pt
const LEADING = 14;

/* 1 ── Single-column, two pages, clean structure ------------------------- */

function singleColumnPdf() {
  const p1 = createSurface(PAGE.width, PAGE.height);
  p1.centered(82, 'Reading Order in Scientific Documents', { font: 'bold', size: 18 });
  p1.centered(112, 'Ada Lovelace and Grace Hopper', { font: 'regular', size: 11 });
  p1.centered(127, 'Voxara Research Laboratory', { font: 'regular', size: 10 });

  const left = 72;
  p1.text(left, 164, 'Abstract\u2014This paper studies how people move through', { size: BODY });
  p1.text(left, 164 + LEADING, 'research papers. We present a deterministic method that', { size: BODY });
  p1.text(left, 164 + LEADING * 2, 'reconstructs reading order from positional text alone.', { size: BODY });
  p1.text(left, 164 + LEADING * 3, 'The method works fully on-device and needs no network.', { size: BODY });
  p1.text(left, 164 + LEADING * 4, 'Index Terms\u2014Document layout, reading order, accessibility.', { size: BODY });

  let y = 248;
  p1.text(left, y, 'I. INTRODUCTION', { font: 'bold', size: BODY });
  y += 18;
  p1.text(left + 14, y, 'Scholarly papers are dense, and their visual layout is', { size: BODY });
  y += LEADING;
  p1.text(left, y, 'often two-column. A faithful reader must under-', { size: BODY });
  y += LEADING;
  p1.text(left, y, 'stand the author\u2019s intent without skipping or', { size: BODY });
  y += LEADING;
  p1.text(left, y, 'repeating any sentence. Hyphenated words at line', { size: BODY });
  y += LEADING;
  p1.text(left, y, 'breaks are joined back together before speech.', { size: BODY });

  y += 20;
  p1.text(left + 14, y, 'The next paragraph starts with a first-line indent,', { size: BODY });
  y += LEADING;
  p1.text(left, y, 'which tells the layout engine that a new thought has', { size: BODY });
  y += LEADING;
  p1.text(left, y, 'begun. Keep both paragraphs separate when reading.', { size: BODY });

  y += 28;
  p1.text(246, y, 'R = T + b   (1)', { font: 'italic', size: BODY });

  y += 28;
  p1.text(left + 14, y, 'Here R is the reading order, T is the text stream, and b', { size: BODY });
  y += LEADING;
  p1.text(left, y, 'is the layout bias of the document.', { size: BODY });

  y += 28;
  p1.text(left, y, 'II. METHOD', { font: 'bold', size: BODY });
  y += 18;
  p1.text(left + 14, y, 'We first rebuild visual lines from positioned text', { size: BODY });
  y += LEADING;
  p1.text(left, y, 'fragments. Then we search for an empty vertical band', { size: BODY });
  y += LEADING;
  p1.text(left, y, 'near the middle of the page.', { size: BODY });
  y += 20;
  // Intentionally leave the last paragraph of page 1 unfinished so the
  // sentence continues at the top of page 2.
  p1.text(left + 14, y, 'The last sentence of this page continues on the next', { size: BODY });
  p1.text(left, 742, '* Equal contribution. Correspondence: lab@example.org', { font: 'regular', size: 8.5 });
  p1.centered(770, '1', { size: 9 });

  const p2 = createSurface(PAGE.width, PAGE.height);
  let y2 = 76;
  p2.text(left, y2, 'page with lower-case words, so the two halves are', { size: BODY });
  y2 += LEADING;
  p2.text(left, y2, 'spoken as one continuous sentence.', { size: BODY });

  y2 += 28;
  p2.text(left, y2, 'III. RESULTS', { font: 'bold', size: BODY });
  y2 += 18;
  p2.text(left + 14, y2, 'Table I reports accuracy across three page layouts.', { size: BODY });
  y2 += LEADING;
  p2.text(left, y2, 'The single-column setting reaches ninety-eight percent,', { size: BODY });
  y2 += LEADING;
  p2.text(left, y2, 'and the two-column setting reaches ninety-six percent.', { size: BODY });

  y2 += 24;
  p2.text(left, y2, 'TABLE I. ACCURACY ACROSS LAYOUTS', { font: 'bold', size: BODY });
  y2 += 16;
  p2.text(150, y2, 'Method', { size: BODY });
  p2.text(320, y2, 'Accuracy', { size: BODY });
  p2.text(450, y2, 'Latency', { size: BODY });
  y2 += 14;
  p2.text(150, y2, 'Single column', { size: BODY });
  p2.text(334, y2, '98.0%', { size: BODY });
  p2.text(452, y2, '0.4 s', { size: BODY });
  y2 += 14;
  p2.text(150, y2, 'Two columns', { size: BODY });
  p2.text(334, y2, '96.0%', { size: BODY });
  p2.text(452, y2, '0.5 s', { size: BODY });

  y2 += 26;
  p2.text(left + 14, y2, 'Accuracy is measured on held-out papers, and latency', { size: BODY });
  y2 += LEADING;
  p2.text(left, y2, 'is the time needed to analyse a single page.', { size: BODY });

  y2 += 28;
  p2.text(left, y2, 'IV. CONCLUSION', { font: 'bold', size: BODY });
  y2 += 18;
  p2.text(left + 14, y2, 'Reading order can be reconstructed reliably from the', { size: BODY });
  y2 += LEADING;
  p2.text(left, y2, 'positions of text fragments. Careful column detection', { size: BODY });
  y2 += LEADING;
  p2.text(left, y2, 'and paragraph stitching keep every sentence intact.', { size: BODY });
  p2.centered(770, '2', { size: 9 });
  return buildPdf({ title: 'Reading Order in Scientific Documents', pages: [p1, p2] });
}

/* 2 ── Two-column, two pages, spans + cross-column/page continuations ---- */

function twoColumnPdf() {
  const cols = {
    left: { x: 52, indent: 64, end: 296, center: 174 },
    right: { x: 316, indent: 328, end: 560, center: 438 },
  };

  // ---- Page 1 ----
  const p1 = createSurface(PAGE.width, PAGE.height);
  p1.centered(70, 'Two-Column Reading Order: A Field Guide', { font: 'bold', size: 17 });
  p1.centered(100, 'Alan Turing, Emmy Noether, and Claude Shannon', { font: 'regular', size: 11 });
  p1.centered(115, 'Institute for Document Understanding', { font: 'regular', size: 9.5 });

  // Full-width front matter spanning the gutter at x = 306.
  p1.text(52, 146, 'Abstract\u2014Two-column papers must be read in the correct human order so', { size: BODY });
  p1.text(52, 146 + LEADING, 'that listeners never hear a sentence out of place. We describe a simple', { size: BODY });
  p1.text(52, 146 + LEADING * 2, 'geometric method that finds the central gutter and reads the left column', { size: BODY });
  p1.text(52, 146 + LEADING * 3, 'from top to bottom before moving on to the right column of the page.', { size: BODY });
  p1.text(52, 146 + LEADING * 4, 'Index Terms\u2014Layout analysis, two-column reading, accessibility.', { size: BODY });

  // Left column
  const L = cols.left;
  let y = 246;
  p1.text(L.x, y, 'I. INTRODUCTION', { font: 'bold', size: BODY });
  y += 18;
  p1.text(L.indent, y, 'Two-column papers wrap each paragraph at', { size: BODY });
  y += LEADING;
  p1.text(L.x, y, 'the bottom of the left column and pick it', { size: BODY });
  y += LEADING;
  p1.text(L.x, y, 'up at the top of the right column. Reading', { size: BODY });
  y += LEADING;
  p1.text(L.x, y, 'every visual row left to right would mix', { size: BODY });
  y += LEADING;
  p1.text(L.x, y, 'the two columns and produce nonsense.', { size: BODY });

  // This paragraph is the last one in the left column and stops mid-sentence,
  // so its final sentence has to wrap into the top of the right column.
  y += 20;
  p1.text(L.indent, y, 'The left column may hold several distinct', { size: BODY });
  y += LEADING;
  p1.text(L.x, y, 'paragraphs, and each one should end', { size: BODY });
  y += LEADING;
  p1.text(L.x, y, 'exactly where the author ended it.', { size: BODY });

  y += 20;
  p1.text(L.indent, y, 'Good reading order follows the author\u2019s', { size: BODY });
  y += LEADING;
  p1.text(L.x, y, 'eye: first all of the left column, then', { size: BODY });
  y += LEADING;
  p1.text(L.x, y, 'all of the right column, then the next', { size: BODY });
  y += LEADING;
  p1.text(L.x, y, 'page. This sentence crosses the column', { size: BODY });
  y += LEADING;
  p1.text(L.x, y, 'break and is finished at the top of the', { size: BODY });

  p1.text(L.x, 724, '* Left-column footnote: read after the column.', { font: 'regular', size: 8.5 });

  // Right column
  const R = cols.right;
  let ry = 246;
  // Continues the unfinished left-column sentence (begins with lower-case).
  p1.text(R.x, ry, 'right column without losing a single word.', { size: BODY });
  ry += 18;
  p1.text(R.indent, ry, 'Each column is read from top to bottom before', { size: BODY });
  ry += LEADING;
  p1.text(R.x, ry, 'moving to the next. Paragraphs and sentences', { size: BODY });
  ry += LEADING;
  p1.text(R.x, ry, 'may continue across the column break, and', { size: BODY });
  ry += LEADING;
  p1.text(R.x, ry, 'the reading plan must keep them together.', { size: BODY });

  ry += 20;
  p1.text(R.indent, ry, 'The central gutter is the empty vertical band', { size: BODY });
  ry += LEADING;
  p1.text(R.x, ry, 'between the columns. Detecting it reliably', { size: BODY });
  ry += LEADING;
  p1.text(R.x, ry, 'is the first step toward a correct order.', { size: BODY });

  ry += 20;
  p1.text(R.indent, ry, 'Headings, equations, and footnotes each have', { size: BODY });
  ry += LEADING;
  p1.text(R.x, ry, 'their own role in the structure of a paper,', { size: BODY });
  ry += LEADING;
  p1.text(R.x, ry, 'and a paragraph may run past the bottom of', { size: BODY });

  // Spanning footnote + page number at the bottom of page 1.
  p1.text(176, 750, '\u2020 Spanning footnote: both columns finish before this line.', { size: 8.5 });
  p1.centered(770, '1', { size: 9 });

  // ---- Page 2 ----
  const p2 = createSurface(PAGE.width, PAGE.height);
  // Continues page 1's unfinished right-column paragraph across the page break.
  let ly = 72;
  p2.text(L.x, ly, 'the page and continue at the top of the next', { size: BODY });
  ly += LEADING;
  p2.text(L.x, ly, 'page with lower-case text, exactly as this', { size: BODY });
  ly += LEADING;
  p2.text(L.x, ly, 'line does, keeping the sentence unbroken.', { size: BODY });

  ly += 22;
  p2.text(L.x, ly, 'II. RELATED WORK', { font: 'bold', size: BODY });
  ly += 18;
  p2.text(L.indent, ly, 'Earlier systems read PDF text in raw stream', { size: BODY });
  ly += LEADING;
  p2.text(L.x, ly, 'order, which often differs from the order a', { size: BODY });
  ly += LEADING;
  p2.text(L.x, ly, 'person would read. Geometry-based layout', { size: BODY });
  ly += LEADING;
  p2.text(L.x, ly, 'analysis fixes this by clustering fragments', { size: BODY });
  ly += LEADING;
  p2.text(L.x, ly, 'into lines and columns before speaking.', { size: BODY });

  let r2 = 72;
  p2.text(R.indent, r2, 'Right columns on later pages start at the top', { size: BODY });
  r2 += LEADING;
  p2.text(R.x, r2, 'of the column and are read after the left.', { size: BODY });
  r2 += LEADING;
  p2.text(R.x, r2, 'Nothing from the left column is repeated, and', { size: BODY });
  r2 += LEADING;
  p2.text(R.x, r2, 'no sentence is skipped along the way.', { size: BODY });

  r2 += 20;
  p2.text(R.indent, r2, 'The method is simple, deterministic, and runs', { size: BODY });
  r2 += LEADING;
  p2.text(R.x, r2, 'entirely inside the browser on this device.', { size: BODY });
  r2 += LEADING;
  p2.text(R.x, r2, 'No page is ever sent to a remote server, and', { size: BODY });
  r2 += LEADING;
  p2.text(R.x, r2, 'only lightweight reading position metadata is', { size: BODY });
  r2 += LEADING;
  p2.text(R.x, r2, 'kept in local storage between visits.', { size: BODY });

  p2.centered(770, '2', { size: 9 });
  return buildPdf({ title: 'Two-Column Reading Order: A Field Guide', pages: [p1, p2] });
}

/* 3 ── Scanned (image-only, no text layer) ------------------------------ */

function scannedPdf() {
  const page = createSurface(PAGE.width, PAGE.height);
  page.rect(54, 54, 504, 684, 0.86);
  // Simulated scanner noise lines; still no text operators at all.
  for (let i = 0; i < 14; i++) {
    page.line(90, 110 + i * 38, 470 + (i % 3) * 12, 110 + i * 38, { width: 5, gray: 0.62 });
  }
  return buildPdf({ title: 'Scanned Article', pages: [page] });
}

/* 4 ── Partially scanned: page 1 has text, page 2 is image-only --------- */

function partialScannedPdf() {
  const p1 = createSurface(PAGE.width, PAGE.height);
  p1.centered(90, 'A Paper With One Scanned Page', { font: 'bold', size: 16 });
  p1.text(72, 140, 'Abstract\u2014Only the first page of this short paper has a text', { size: BODY });
  p1.text(72, 140 + LEADING, 'layer. The second page is an image and cannot be read aloud.', { size: BODY });
  p1.text(72, 190, 'I. INTRODUCTION', { font: 'bold', size: BODY });
  p1.text(86, 208, 'This sentence lives on the first page and is read normally.', { size: BODY });
  p1.text(72, 222, 'The reader should warn that the following page has no text.', { size: BODY });
  p1.centered(770, '1', { size: 9 });

  const p2 = createSurface(PAGE.width, PAGE.height);
  p2.rect(54, 54, 504, 684, 0.88);
  for (let i = 0; i < 10; i++) p2.line(90, 120 + i * 48, 460, 120 + i * 48, { width: 5, gray: 0.64 });
  return buildPdf({ title: 'A Paper With One Scanned Page', pages: [p1, p2] });
}

/* 5 ── Password protected (RC4 40-bit) ---------------------------------- */

function encryptedPdf() {
  const page = createSurface(PAGE.width, PAGE.height);
  page.centered(90, 'Confidential Draft', { font: 'bold', size: 16 });
  page.text(72, 140, 'This PDF is protected by the password secret.', { size: BODY });
  return buildPdf({
    title: 'Confidential Draft',
    pages: [page],
    encrypt: { user: 'secret', owner: 'owner-secret' },
  });
}

/* --------------------------------------------------------------------------
 * Write everything
 * ------------------------------------------------------------------------ */

async function main() {
  await mkdir(fixturesDir, { recursive: true });
  await mkdir(samplesDir, { recursive: true });

  const single = singleColumnPdf();
  const twoColumn = twoColumnPdf();

  const files = {
    'single-column.pdf': single,
    'two-column.pdf': twoColumn,
    'scanned.pdf': scannedPdf(),
    'partial-scanned.pdf': partialScannedPdf(),
    'encrypted.pdf': encryptedPdf(),
    // A real PDF header followed by garbage: PDF.js should report corruption
    // rather than crash.
    'corrupt.pdf': Buffer.concat([Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n'), Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 99 0 R >>\nendobj\n')]),
    // A valid PDF truncated mid-way through its body.
    'truncated.pdf': twoColumn.subarray(0, Math.floor(twoColumn.length * 0.55)),
  };

  for (const [name, bytes] of Object.entries(files)) {
    await writeFile(join(fixturesDir, name), bytes);
  }
  await copyFile(join(fixturesDir, 'two-column.pdf'), join(samplesDir, 'sample-two-column.pdf'));
  await copyFile(join(fixturesDir, 'single-column.pdf'), join(samplesDir, 'sample-single-column.pdf'));

  console.log(`Wrote ${Object.keys(files).length} reader fixtures to tests/fixtures/ and 2 samples to public/samples/`);
  for (const [name, bytes] of Object.entries(files)) console.log(`  ${name.padEnd(22)} ${bytes.length} bytes`);
}

await main();
