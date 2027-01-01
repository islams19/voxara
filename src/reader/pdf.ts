/**
 * PDF loading, text extraction and page rendering for the paper reader.
 *
 * PDF.js is never imported at page load: `loadReaderPdf` dynamically imports
 * `pdfjs-dist` the first time a PDF is chosen, so the studio's initial load
 * stays free of the PDF runtime. The worker, CMaps, standard fonts, ICC
 * profile and WASM image decoders are all served from this site (public/pdfjs)
 * to keep the production Content-Security-Policy at `default-src 'self'`.
 *
 * Everything happens on-device: bytes from the <input type="file"> never touch
 * the network, and only lightweight reading-position metadata is persisted
 * (see store.ts).
 */
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  RenderTask,
} from 'pdfjs-dist';
import { buildReadingPlan, type RawFragment, type RawPageInput, type ReaderPaper } from './paper';

export type ReaderPdfErrorCode =
  | 'empty'
  | 'too-large'
  | 'not-pdf'
  | 'invalid'
  | 'password-required'
  | 'password-incorrect'
  | 'unsupported-encryption'
  | 'scanned'
  | 'no-text'
  | 'destroyed';

export class ReaderPdfError extends Error {
  readonly code: ReaderPdfErrorCode;

  constructor(code: ReaderPdfErrorCode, message: string) {
    super(message);
    this.name = 'ReaderPdfError';
    this.code = code;
  }
}

export const MAX_PDF_BYTES = 200 * 1024 * 1024;

/** Local copy of the PDF.js text item shape (kept structural to avoid deep imports). */
interface PdfTextItemLike {
  str?: unknown;
  transform?: number[];
  width?: unknown;
  height?: unknown;
}

interface PdfJsModule {
  getDocument: (params: Record<string, unknown>) => PDFDocumentLoadingTask;
  GlobalWorkerOptions: { workerSrc: string };
  Util: { transform: (m1: number[], m2: number[]) => number[] };
  version?: string;
}

let pdfjsPromise: Promise<PdfJsModule> | null = null;

function baseUrl(): string {
  return import.meta.env.BASE_URL || '/';
}

async function loadPdfJs(): Promise<PdfJsModule> {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist')
      .then((mod) => {
        const pdfjs = mod as unknown as PdfJsModule;
        pdfjs.GlobalWorkerOptions.workerSrc = `${baseUrl()}pdfjs/pdf.worker.min.mjs`;
        return pdfjs;
      })
      .catch((error: unknown) => {
        pdfjsPromise = null;
        const detail = error instanceof Error ? error.message : String(error);
        throw new ReaderPdfError(
          'invalid',
          `The on-device PDF engine couldn’t be loaded. Check your connection and try again. (${detail})`,
        );
      });
  }
  return pdfjsPromise;
}

function errorName(error: unknown): string {
  return error && typeof error === 'object' ? String((error as { name?: unknown }).name ?? '') : '';
}

function errorCode(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'number' ? code : undefined;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return '';
}

/** Maps PDF.js load failures onto user-facing reader errors. */
function mapLoadError(error: unknown): ReaderPdfError {
  if (error instanceof ReaderPdfError) return error;
  const name = errorName(error);
  if (name === 'PasswordException') {
    // PasswordResponses.NEED_PASSWORD = 1, INCORRECT_PASSWORD = 2
    if (errorCode(error) === 2) {
      return new ReaderPdfError('password-incorrect', 'That password didn’t unlock the PDF. Check it and try again.');
    }
    return new ReaderPdfError('password-required', 'This PDF is password-protected. Enter its password to open it.');
  }
  if (name === 'InvalidPDFException') {
    return new ReaderPdfError(
      'invalid',
      'This file is damaged or isn’t a complete PDF (it may be truncated or corrupted), so it can’t be read. Your file stays on this device.',
    );
  }
  if (name === 'FormatError' || name === 'ResponseException' || name === 'MissingPDFException') {
    return new ReaderPdfError('invalid', 'This PDF couldn’t be read — its structure looks damaged or unsupported.');
  }
  if (name === 'AbortException') {
    return new ReaderPdfError('invalid', 'Opening the PDF was cancelled.');
  }
  const detail = errorMessage(error);
  if (/password/i.test(detail)) return mapLoadError({ name: 'PasswordException', code: 1 });
  if (/encrypt|encryption|crypto/i.test(detail)) {
    return new ReaderPdfError(
      'unsupported-encryption',
      'This PDF uses an encryption method the on-device reader doesn’t support.',
    );
  }
  if (/invalid pdf|format error|corrupt|truncat|structure/i.test(detail)) {
    return new ReaderPdfError('invalid', 'This PDF is damaged or incomplete, so it can’t be read.');
  }
  return new ReaderPdfError(
    'invalid',
    `This PDF couldn’t be opened${detail ? `: ${detail}` : '.'}`,
  );
}

function hasPdfHeader(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 1024);
  // Look for the "%PDF-" signature, allowing a short leading junk prefix like PDF.js does.
  for (let i = 0; i <= limit - 5; i++) {
    if (
      bytes[i] === 0x25 &&
      bytes[i + 1] === 0x50 &&
      bytes[i + 2] === 0x44 &&
      bytes[i + 3] === 0x46 &&
      bytes[i + 4] === 0x2d
    ) {
      return true;
    }
  }
  return false;
}

export interface LoadPdfOptions {
  password?: string;
  /** Called with (pagesExtracted, totalPages) while the text layer is read. */
  onProgress?: (done: number, total: number) => void;
}

export interface PageRenderHandle {
  promise: Promise<void>;
  cancel: () => void;
}

export interface ReaderPageSize {
  width: number;
  height: number;
}

export class LoadedPdf {
  readonly fileName: string;
  readonly byteLength: number;
  readonly fingerprint: string;
  readonly numPages: number;
  readonly plan: ReaderPaper;
  readonly rawPages: RawPageInput[];
  private readonly task: PDFDocumentLoadingTask;
  private readonly doc: PDFDocumentProxy;
  private destroyed = false;

  constructor(
    fileName: string,
    byteLength: number,
    fingerprint: string,
    task: PDFDocumentLoadingTask,
    doc: PDFDocumentProxy,
    plan: ReaderPaper,
    rawPages: RawPageInput[],
  ) {
    this.fileName = fileName;
    this.byteLength = byteLength;
    this.fingerprint = fingerprint;
    this.numPages = doc.numPages;
    this.plan = plan;
    this.rawPages = rawPages;
    this.task = task;
    this.doc = doc;
  }

  /** Raw page dimensions (PDF units at scale 1, rotation applied). */
  pageSize(pageIndex: number): ReaderPageSize {
    const info = this.plan.pages[pageIndex];
    if (info) return { width: info.width, height: info.height };
    return { width: 612, height: 792 };
  }

  /**
   * Renders one page onto a canvas. The backing store is sized from the CSS
   * width and device pixel ratio (capped so huge zoom levels stay within
   * browser canvas limits) while CSS stretches the canvas to exactly cssWidth.
   */
  renderPage(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    cssWidth: number,
    devicePixelRatio: number,
  ): PageRenderHandle {
    let cancelled = false;
    let renderTask: RenderTask | null = null;

    const promise = (async () => {
      if (this.destroyed) throw new ReaderPdfError('destroyed', 'The PDF was closed.');
      const page = await this.doc.getPage(pageIndex + 1);
      if (cancelled || this.destroyed) {
        page.cleanup();
        throw new ReaderPdfError('destroyed', 'Rendering was cancelled.');
      }
      const base = page.getViewport({ scale: 1 });
      const dpr = Math.min(Math.max(devicePixelRatio || 1, 1), 2);
      const maxDim = 4096;
      const desiredScale = (Math.max(1, cssWidth) * dpr) / base.width;
      const maxScale = Math.min(maxDim / base.width, maxDim / base.height);
      const scale = Math.max(0.1, Math.min(desiredScale, maxScale));
      const viewport = page.getViewport({ scale });
      const width = Math.max(1, Math.floor(viewport.width));
      const height = Math.max(1, Math.floor(viewport.height));
      canvas.width = width;
      canvas.height = height;
      try {
        const task = page.render({ canvas, viewport, background: '#ffffff' });
        renderTask = task;
        if (cancelled) task.cancel();
        await task.promise;
      } catch (error) {
        if (cancelled || this.destroyed || errorName(error) === 'RenderingCancelledException') {
          throw new ReaderPdfError('destroyed', 'Rendering was cancelled.');
        }
        throw new ReaderPdfError(
          'invalid',
          `Page ${pageIndex + 1} couldn’t be drawn${errorMessage(error) ? `: ${errorMessage(error)}` : '.'}`,
        );
      } finally {
        renderTask = null;
        try {
          page.cleanup();
        } catch {
          /* page may already be gone */
        }
      }
    })();

    return {
      promise,
      cancel: () => {
        cancelled = true;
        try {
          renderTask?.cancel();
        } catch {
          /* task already finished */
        }
      },
    };
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    try {
      await this.task.destroy();
    } catch {
      /* already torn down */
    }
  }
}

function isCancelled(error: unknown): boolean {
  return error instanceof ReaderPdfError && error.code === 'destroyed';
}

/**
 * Reads a PDF from raw bytes, extracts every page's positioned text, builds the
 * human reading order and returns a handle that can render pages.
 *
 * The original `bytes` array is never detached (PDF.js receives a copy) so the
 * caller can retry with a password after a `password-required` error.
 */
export async function loadReaderPdf(
  bytes: Uint8Array,
  fileName: string,
  options: LoadPdfOptions = {},
): Promise<LoadedPdf> {
  if (bytes.length === 0) {
    throw new ReaderPdfError('empty', 'This file is empty. Choose a PDF that contains text.');
  }
  if (bytes.length > MAX_PDF_BYTES) {
    throw new ReaderPdfError(
      'too-large',
      `This PDF is ${(bytes.length / 1048576).toFixed(0)} MB — larger than the ${MAX_PDF_BYTES / 1048576} MB limit for safe on-device reading.`,
    );
  }
  if (!hasPdfHeader(bytes)) {
    throw new ReaderPdfError(
      'not-pdf',
      'This file doesn’t look like a PDF. Choose a .pdf file — nothing was uploaded anywhere.',
    );
  }

  const pdfjs = await loadPdfJs();
  const base = baseUrl();
  // PDF.js takes ownership of the buffer it is given and transfers it to the
  // worker, so hand it a copy and keep the caller's bytes intact for retries.
  const data = bytes.slice();
  let task: PDFDocumentLoadingTask;
  try {
    task = pdfjs.getDocument({
      data,
      password: options.password ?? undefined,
      verbosity: 0,
      // All runtime assets are self-hosted under public/pdfjs/.
      cMapUrl: `${base}pdfjs/cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${base}pdfjs/standard_fonts/`,
      wasmUrl: `${base}pdfjs/wasm/`,
      iccUrl: `${base}pdfjs/iccs/`,
      useSystemFonts: false,
      enableXfa: false,
    });
  } catch (error) {
    throw mapLoadError(error);
  }

  let doc: PDFDocumentProxy;
  try {
    doc = await task.promise;
  } catch (error) {
    await task.destroy().catch(() => {});
    throw mapLoadError(error);
  }

  try {
    const numPages = doc.numPages;
    if (!Number.isFinite(numPages) || numPages < 1) {
      throw new ReaderPdfError('invalid', 'This PDF has no pages to read.');
    }
    const rawPages: RawPageInput[] = [];
    for (let pageNumber = 1; pageNumber <= numPages; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const fragments: RawFragment[] = [];
      for (const rawItem of content.items as PdfTextItemLike[]) {
        if (typeof rawItem.str !== 'string') continue;
        const text = rawItem.str;
        if (!text.trim()) continue;
        if (!Array.isArray(rawItem.transform) || rawItem.transform.length < 6) continue;
        const tx = pdfjs.Util.transform(viewport.transform, rawItem.transform);
        const fontSize = Math.hypot(tx[2], tx[3]) || (typeof rawItem.height === 'number' ? rawItem.height : 0) || 10;
        const x = tx[4];
        const measured = typeof rawItem.width === 'number' && Number.isFinite(rawItem.width) ? rawItem.width : 0;
        const width = Math.max(0, measured) * viewport.scale;
        fragments.push({
          text,
          x,
          xEnd: x + width,
          baselineY: tx[5],
          fontSize,
        });
      }
      try {
        page.cleanup();
      } catch {
        /* cleanup is best-effort */
      }
      rawPages.push({
        pageIndex: pageNumber - 1,
        width: viewport.width,
        height: viewport.height,
        fragments,
      });
      options.onProgress?.(pageNumber, numPages);
    }

    const plan = buildReadingPlan(rawPages);
    if (plan.units.length === 0) {
      const anyText = plan.pages.some((page) => page.hasText);
      if (!anyText) {
        throw new ReaderPdfError(
          'scanned',
          'This PDF has no text layer — it looks like a scanned or image-only document, so there is nothing to read aloud. Voxara doesn’t run OCR, and the file never left this device.',
        );
      }
      throw new ReaderPdfError(
        'no-text',
        'No readable sentences were found in this PDF’s text layer, so there is nothing to read aloud.',
      );
    }

    const fingerprint =
      doc.fingerprints?.find((value): value is string => typeof value === 'string' && value.length > 0) ??
      `${fileName}:${bytes.length}:${numPages}`;

    return new LoadedPdf(fileName, bytes.length, fingerprint, task, doc, plan, rawPages);
  } catch (error) {
    await task.destroy().catch(() => {});
    if (error instanceof ReaderPdfError) throw error;
    if (isCancelled(error)) throw new ReaderPdfError('invalid', 'Opening the PDF was cancelled.');
    const detail = errorMessage(error);
    throw new ReaderPdfError(
      'invalid',
      `This PDF couldn’t be read${detail ? `: ${detail}` : '.'} It may be damaged or incomplete.`,
    );
  }
}

/** Reads a File/Blob chosen by the user into bytes (no network involved). */
export async function readPdfFile(file: File): Promise<Uint8Array> {
  if (file.size === 0) {
    throw new ReaderPdfError('empty', 'This file is empty. Choose a PDF that contains text.');
  }
  if (file.size > MAX_PDF_BYTES) {
    throw new ReaderPdfError(
      'too-large',
      `This PDF is ${(file.size / 1048576).toFixed(0)} MB — larger than the ${MAX_PDF_BYTES / 1048576} MB limit for safe on-device reading.`,
    );
  }
  let buffer: ArrayBuffer;
  try {
    buffer = await file.arrayBuffer();
  } catch {
    throw new ReaderPdfError('invalid', 'The file couldn’t be read from disk. Try choosing it again.');
  }
  return new Uint8Array(buffer);
}
