import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAKE_VOICES, installFakeSpeech, type FakeSpeechController } from './fake-speech';
import {
  blobStats,
  expectNoHorizontalOverflow,
  installBlobTracker,
  readPrefs,
  setRange,
} from './helpers';

/**
 * Research Paper Reader — end-to-end checks against the real production build
 * and real PDF.js text extraction. Playback tests use the deterministic fake
 * Web Speech engine (device voices); the final neural test exercises the real
 * on-device model through the reader's shared NeuralClient.
 */

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fixture = (name: string): string => path.join(FIXTURES, name);

const STORE_KEY = 'voxara.reader.v1';
const SAMPLE_TWO = 'Voxara sample — two-column paper.pdf';
const SAMPLE_SINGLE = 'Voxara sample — single-column paper.pdf';

interface PageWatch {
  errors: string[];
  requests: string[];
  csp: () => Promise<string[]>;
}

function watchPage(page: Page): PageWatch {
  const errors: string[] = [];
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  return {
    errors,
    requests,
    csp: () => page.evaluate(() => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? []),
  };
}

async function installCspWatcher(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const list: string[] = [];
    (window as unknown as { __cspViolations: string[] }).__cspViolations = list;
    document.addEventListener('securitypolicyviolation', (event) => {
      list.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
}

async function gotoApp(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'empty');
}

async function openPdf(page: Page, file: string, expectedName = path.basename(file)): Promise<void> {
  await page.setInputFiles('#readerFile', file);
  await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'workspace');
  await expect(page.locator('#readerFileName')).toHaveText(expectedName);
  await expect(page.locator('#readerShell')).toHaveAttribute('data-page-rendering', 'false');
}

interface FilePayload {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** Clicks the visible "choose another" button and feeds it a file (or invalid payload). */
async function chooseAnother(page: Page, files: string | FilePayload): Promise<void> {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#readerErrorChoose')]);
  await chooser.setFiles(files);
}

async function unitTexts(page: Page): Promise<string[]> {
  return page.locator('#readerTranscript .reader-unit-text').allTextContents();
}

async function readerData(page: Page): Promise<{
  state: string | undefined;
  playback: string | undefined;
  unit: number;
  page: number;
  rendering: string | undefined;
}> {
  return page.evaluate(() => {
    const shell = document.getElementById('readerShell') as HTMLElement;
    return {
      state: shell.dataset.state,
      playback: shell.dataset.playback,
      unit: Number(shell.dataset.unitIndex),
      page: Number(shell.dataset.page),
      rendering: shell.dataset.pageRendering,
    };
  });
}

async function readerUnit(page: Page): Promise<number> {
  return Number(await page.locator('#readerShell').getAttribute('data-unit-index'));
}

async function waitPlayback(page: Page, state: string, timeout = 20_000): Promise<void> {
  await page.waitForFunction(
    (expected) => document.getElementById('readerShell')?.dataset.playback === expected,
    state,
    { timeout },
  );
}

async function useDeviceReader(page: Page): Promise<void> {
  await page.locator('#readerEngine').selectOption('device');
  await expect(page.locator('.engine-option:has(input[value="device"]) input')).toBeChecked();
  await expect(page.locator('#readerVoice')).toBeEnabled();
}

async function spoken(page: Page): Promise<FakeSpeechController['spoken']> {
  return page.evaluate(() =>
    (window as unknown as { __fakeSpeech: FakeSpeechController }).__fakeSpeech.spoken.map((entry) => ({ ...entry })),
  );
}

async function fakeFlags(page: Page): Promise<{ cancels: number; paused: boolean; playing: boolean }> {
  return page.evaluate(() => {
    const fake = (window as unknown as { __fakeSpeech: FakeSpeechController }).__fakeSpeech;
    return { cancels: fake.cancels, paused: fake.paused, playing: fake.playing };
  });
}

async function waitForSpokenText(page: Page, text: string, timeout = 20_000): Promise<void> {
  await page.waitForFunction(
    (needle) =>
      (window as unknown as { __fakeSpeech: FakeSpeechController }).__fakeSpeech.spoken.some((entry) => entry.text === needle),
    text,
    { timeout },
  );
}

async function setupReaderTest(page: Page, charMs = 8): Promise<void> {
  await installCspWatcher(page);
  await page.addInitScript(installFakeSpeech, { voices: FAKE_VOICES, charMs });
  await gotoApp(page);
}

/* ==========================================================================
 * Opening papers, layout analysis & reading order (real PDF.js extraction)
 * ========================================================================== */

test.describe('Opening papers and reading order', () => {
  test('opens a two-column PDF in human reading order without duplicates or skipped text', async ({ page }) => {
    const watch = watchPage(page);
    await installCspWatcher(page);
    await page.addInitScript(installBlobTracker);
    await gotoApp(page);

    // Nothing PDF-related is fetched before a paper is chosen.
    expect(watch.requests.filter((url) => /\/(pdfjs|models|ort)\//.test(url))).toEqual([]);
    await expect(page.locator('#readerDrop')).toBeVisible();
    await expect(page.locator('#readerWorkspace')).toBeHidden();
    expect(await page.evaluate(() => localStorage.length)).toBe(0);

    await openPdf(page, fixture('two-column.pdf'));

    await expect(page.locator('#readerFileName')).toHaveText('two-column.pdf');
    await expect(page.locator('#readerFileMeta')).toHaveText('2 pages · two-column · 29 sentences · 398 words');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'workspace');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-playback', 'idle');
    await expect(page.locator('#readerStatusText')).toHaveText('Ready');
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 1 of 2');

    const units = await unitTexts(page);
    expect(units).toHaveLength(29);
    // Every sentence is read exactly once.
    expect(new Set(units).size).toBe(29);
    const at = (needle: string): number => units.findIndex((text) => text.includes(needle));
    expect(at('Two-column papers wrap each paragraph')).toBeGreaterThanOrEqual(0);

    // Front matter comes first, then the abstract, then the introduction.
    expect(units[0]).toBe('Two-Column Reading Order: A Field Guide');
    expect(units[1]).toContain('Alan Turing');
    expect(units[3]).toBe('Abstract');
    expect(units[4]).toMatch(/^Two-column papers must be read in the correct human order/);
    expect(at('I. INTRODUCTION')).toBeGreaterThan(at('Layout analysis, two-column reading'));
    expect(at('Layout analysis, two-column reading')).toBeGreaterThan(at('Index Terms'));

    // Left column is read completely before the right column starts.
    const leftEnd = at('the two columns and produce nonsense.');
    const rightStart = at('Each column is read from top to bottom');
    expect(leftEnd).toBeGreaterThanOrEqual(0);
    expect(rightStart).toBeGreaterThan(leftEnd);
    // The tail of the left column's last paragraph is read after the top of the right column.
    expect(at('The central gutter is the empty vertical band')).toBeGreaterThan(rightStart);

    // A sentence that wraps from the bottom of the left column to the top of
    // the right column is a single unit containing both halves.
    const crossColumn = 'This sentence crosses the column break and is finished at the top of the right column without losing a single word.';
    expect(units).toContain(crossColumn);
    const crossIndex = units.indexOf(crossColumn);
    expect(units[crossIndex - 1]).toContain('Good reading order follows the author');
    expect(units[crossIndex + 1]).toContain('Each column is read from top to bottom');

    // A paragraph that runs past the bottom of page 1 continues on page 2,
    // with the trailing half read before the page-1 footnotes that were
    // deferred until both columns finished.
    const tail = 'keeping the sentence unbroken.';
    const tailIndex = units.indexOf(tail);
    expect(tailIndex).toBeGreaterThan(0);
    expect(units[tailIndex - 1]).toMatch(/exactly as this line does,$/);
    expect(units[tailIndex - 1]).not.toBe(crossColumn);
    const transcriptPages = await page.locator('#readerTranscript .reader-unit').evaluateAll((nodes) =>
      nodes.map((node) => (node as HTMLElement).dataset.page),
    );
    expect(transcriptPages[tailIndex]).toBe('1');
    expect(transcriptPages[tailIndex - 1]).toBe('0');
    // The two halves belong to one paragraph block (no paragraph-start marker on the second half).
    const secondHalfStartsBlock = await page
      .locator('#readerTranscript .reader-unit')
      .nth(tailIndex)
      .evaluate((node) => node.classList.contains('is-block-start'));
    expect(secondHalfStartsBlock).toBe(false);

    // Footnotes sit after both columns and before the next section.
    expect(at('* Left-column footnote: read after the column.')).toBeGreaterThan(tailIndex);
    expect(at('† Spanning footnote: both columns finish before this line.')).toBeGreaterThan(
      at('* Left-column footnote: read after the column.'),
    );
    expect(at('II. RELATED WORK')).toBeGreaterThan(at('† Spanning footnote: both columns finish before this line.'));
    expect(units[units.length - 1]).toContain('only lightweight reading position metadata is kept in local storage');

    // Outline: section titles, pages and sentence counts in reading order.
    const sections = await page.locator('#readerOutline .reader-section').evaluateAll((nodes) =>
      nodes.map((node) => ({
        title: node.querySelector('strong')?.textContent ?? '',
        meta: node.querySelector('small')?.textContent ?? '',
      })),
    );
    expect(sections).toEqual([
      { title: 'Abstract', meta: 'Page 1 · 3 sentences' },
      { title: 'Index Terms', meta: 'Page 1 · 2 sentences' },
      { title: 'I. INTRODUCTION', meta: 'Page 1 · 14 sentences' },
      { title: 'II. RELATED WORK', meta: 'Page 2 · 7 sentences' },
    ]);
    await expect(page.locator('#readerSectionCount')).toHaveText('4 sections');
    await expect(page.locator('#readerUnitCount')).toHaveText('29 sentences');

    // The page was really rendered onto the canvas (black text on white paper).
    const pixels = await page.evaluate(() => {
      const canvas = document.getElementById('readerCanvas') as HTMLCanvasElement;
      const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let dark = 0;
      let white = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 90 && data[i + 1] < 90 && data[i + 2] < 90) dark += 1;
        if (data[i] > 245 && data[i + 1] > 245 && data[i + 2] > 245) white += 1;
      }
      return { width: canvas.width, height: canvas.height, dark, white };
    });
    expect(pixels.width).toBeGreaterThan(300);
    expect(pixels.height).toBeGreaterThan(300);
    expect(pixels.dark).toBeGreaterThan(500);
    expect(pixels.white).toBeGreaterThan(10_000);

    // The first sentence is highlighted before playback even starts.
    await expect(page.locator('#readerOverlay .reader-hl').first()).toBeVisible();
    await expect(page.locator('#readerTranscript .reader-unit').first()).toHaveClass(/is-active/);
    await expect(page.locator('#readerTranscript .reader-unit[aria-current="true"]')).toHaveCount(1);

    // Only lightweight position metadata is stored — never the paper itself.
    const storage = await page.evaluate(() => Object.keys(localStorage));
    expect(storage).toEqual([STORE_KEY]);
    const saved = await page.evaluate((key) => localStorage.getItem(key), STORE_KEY);
    expect(saved).not.toBeNull();
    const record = JSON.parse(saved as string) as Record<string, unknown>;
    expect(Object.keys(record).sort()).toEqual(
      ['fileName', 'fingerprint', 'page', 'speed', 'totalPages', 'totalUnits', 'unitIndex', 'updatedAt', 'version', 'zoom'].sort(),
    );
    expect(record).toMatchObject({ version: 1, fileName: 'two-column.pdf', page: 0, unitIndex: 0, totalPages: 2, totalUnits: 29, zoom: 1, speed: 1 });
    expect((saved as string).length).toBeLessThan(600);
    for (const secret of ['Two-Column Reading Order', 'geometric method', 'footnote']) {
      expect(saved as string).not.toContain(secret);
    }

    // Same-origin traffic only: PDF.js worker + standard fonts are self-hosted.
    const origin = new URL(page.url()).origin;
    const external = watch.requests.filter((url) => /^https?:/i.test(url) && new URL(url).origin !== origin);
    expect(external).toEqual([]);
    expect(watch.requests.some((url) => url.endsWith('/voxara/pdfjs/pdf.worker.min.mjs'))).toBe(true);
    expect(watch.requests.some((url) => url.includes('/voxara/pdfjs/standard_fonts/'))).toBe(true);
    expect(watch.requests.some((url) => url.includes('huggingface.co'))).toBe(false);

    expect(await watch.csp()).toEqual([]);
    expect(watch.errors).toEqual([]);
  });

  test('reads a single-column PDF with hyphenation, equations, tables and footnotes', async ({ page }) => {
    const watch = watchPage(page);
    await setupReaderTest(page);
    await openPdf(page, fixture('single-column.pdf'));

    await expect(page.locator('#readerFileMeta')).toHaveText('2 pages · single-column · 34 sentences · 277 words');
    const units = await unitTexts(page);
    expect(units).toHaveLength(34);
    expect(new Set(units).size).toBe(34);
    const at = (needle: string): number => units.findIndex((text) => text.includes(needle));
    const metaAt = async (index: number): Promise<string> =>
      (await page.locator('#readerTranscript .reader-unit').nth(index).locator('.reader-unit-meta').textContent()) ?? '';

    // Title, authors and abstract.
    expect(units[0]).toBe('Reading Order in Scientific Documents');
    expect(units[3]).toBe('Abstract');
    expect(at('deterministic method that reconstructs reading order')).toBeGreaterThan(3);

    // Hyphenated line break is joined back into one word.
    expect(units).toContain('Hyphenated words at line breaks are joined back together before speech.');
    expect(units.some((text) => /Hyphen-\s/.test(text))).toBe(false);

    // Equation is recognised and read in place, before the sentence that explains it.
    const equation = at('R = T + b (1)');
    expect(equation).toBeGreaterThan(0);
    expect(await metaAt(equation)).toContain('equation');
    expect(units[equation + 1]).toContain('Here R is the reading order');

    // The page-1 sentence that continues on page 2 is one continuous unit.
    expect(units).toContain(
      'The last sentence of this page continues on the next page with lower-case words, so the two halves are spoken as one continuous sentence.',
    );

    // Footnotes come after the page-1 body text.
    expect(at('* Equal contribution.')).toBeGreaterThan(at('The last sentence of this page continues'));
    expect(at('Correspondence: lab@example.org')).toBe(at('* Equal contribution.') + 1);

    // Page 2: table caption, header row and data rows are read line by line in
    // order, between the sentence that introduces the table and the prose after it.
    const caption = at('TABLE I. ACCURACY ACROSS LAYOUTS');
    expect(caption).toBeGreaterThan(at('Correspondence: lab@example.org'));
    expect(units[caption + 1]).toBe('Method Accuracy Latency');
    expect(units[caption + 2]).toBe('Single column 98.0% 0.4 s');
    expect(units[caption + 3]).toBe('Two columns 96.0% 0.5 s');
    expect(units[caption + 4]).toMatch(/^Accuracy is measured on held-out papers/);
    for (const index of [caption, caption + 1, caption + 2, caption + 3]) {
      expect(await metaAt(index)).toContain('table');
    }

    const sections = await page.locator('#readerOutline .reader-section strong').allTextContents();
    expect(sections).toEqual(['Abstract', 'Index Terms', 'I. INTRODUCTION', 'II. METHOD', 'III. RESULTS', 'IV. CONCLUSION']);

    // Navigate to the table page and confirm the table itself is rendered.
    await page.locator('#readerNextPage').click();
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 2 of 2');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-page-rendering', 'false');
    await expect(page.locator('#readerPageNote')).toBeHidden();

    expect(watch.errors).toEqual([]);
    expect(await watch.csp()).toEqual([]);
  });

  test('sample papers are fetched only on request, and drag & drop opens a file', async ({ page }) => {
    const watch = watchPage(page);
    await setupReaderTest(page);
    expect(watch.requests.some((url) => url.includes('/samples/'))).toBe(false);

    await page.locator('#readerSampleTwo').click();
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'workspace');
    await expect(page.locator('#readerFileName')).toHaveText(SAMPLE_TWO);
    await expect(page.locator('#readerFileMeta')).toHaveText('2 pages · two-column · 29 sentences · 398 words');
    expect(watch.requests.filter((url) => url.endsWith('/voxara/samples/sample-two-column.pdf'))).toHaveLength(1);

    // "Open another" returns to the chooser; cancelling the dialog keeps it there.
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#readerChangePdf')]);
    await chooser.setFiles([]);
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'empty');
    await expect(page.locator('#readerDrop')).toBeVisible();
    await expect(page.locator('#readerWorkspace')).toBeHidden();

    await page.locator('#readerSampleSingle').click();
    await expect(page.locator('#readerFileName')).toHaveText(SAMPLE_SINGLE);
    await expect(page.locator('#readerFileMeta')).toHaveText('2 pages · single-column · 34 sentences · 277 words');

    // Back to the chooser, then drag & drop a local PDF anywhere onto the reader card.
    const [chooser2] = await Promise.all([page.waitForEvent('filechooser'), page.click('#readerChangePdf')]);
    await chooser2.setFiles([]);
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'empty');

    const bytes = readFileSync(fixture('two-column.pdf'));
    const dragState = await page.evaluate(({ b64, name }) => {
      const shell = document.getElementById('readerShell') as HTMLElement;
      const makeTransfer = (): DataTransfer => {
        const binary = atob(b64);
        const buffer = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) buffer[i] = binary.charCodeAt(i);
        const transfer = new DataTransfer();
        transfer.items.add(new File([buffer], name, { type: 'application/pdf' }));
        return transfer;
      };
      shell.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: makeTransfer() }));
      const highlighted = shell.classList.contains('is-dragover');
      shell.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: makeTransfer() }));
      return { highlighted, afterDrop: shell.classList.contains('is-dragover') };
    }, { b64: bytes.toString('base64'), name: 'dropped-paper.pdf' });
    expect(dragState).toEqual({ highlighted: true, afterDrop: false });
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'workspace');
    await expect(page.locator('#readerFileName')).toHaveText('dropped-paper.pdf');
    await expect(page.locator('#readerFileMeta')).toHaveText('2 pages · two-column · 29 sentences · 398 words');
    expect(watch.errors).toEqual([]);
  });

  test('rejects empty, non-PDF, corrupt and truncated files, then recovers', async ({ page }) => {
    await setupReaderTest(page);

    // Empty file
    await page.setInputFiles('#readerFile', { name: 'empty.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(0) });
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'error');
    await expect(page.locator('#readerErrorTitle')).toHaveText('That file is empty');
    await expect(page.locator('#readerErrorDetail')).toHaveText('This file is empty. Choose a PDF that contains text.');
    await expect(page.locator('#readerError')).toBeVisible();
    await expect(page.locator('#readerError')).toHaveAttribute('role', 'alert');
    await expect(page.locator('#readerErrorChoose')).toBeFocused();
    expect(await page.evaluate(() => localStorage.length)).toBe(0);

    // Not a PDF at all (no %PDF- header)
    await chooseAnother(page, { name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('just some notes, not a pdf') });
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'error');
    await expect(page.locator('#readerErrorTitle')).toHaveText('That file isn’t a PDF');
    await expect(page.locator('#readerErrorDetail')).toContainText('This file doesn’t look like a PDF');
    await expect(page.locator('#readerErrorDetail')).toContainText('nothing was uploaded anywhere');

    // Corrupt PDF (valid header, garbage body)
    await chooseAnother(page, fixture('corrupt.pdf'));
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'error');
    await expect(page.locator('#readerErrorTitle')).toHaveText('That PDF couldn’t be opened');
    await expect(page.locator('#readerErrorDetail')).toContainText('damaged or isn’t a complete PDF');
    await expect(page.locator('#readerErrorDetail')).toContainText('Your file stays on this device.');

    // Truncated PDF
    await chooseAnother(page, fixture('truncated.pdf'));
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'error');
    await expect(page.locator('#readerErrorTitle')).toHaveText('That PDF couldn’t be opened');
    await expect(page.locator('#readerErrorDetail')).toContainText('damaged or isn’t a complete PDF');
    expect(await page.evaluate(() => localStorage.getItem('voxara.reader.v1'))).toBeNull();

    // Recovery: choosing a valid paper from the error panel works.
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#readerErrorChoose')]);
    await chooser.setFiles(fixture('single-column.pdf'));
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'workspace');
    await expect(page.locator('#readerFileName')).toHaveText('single-column.pdf');
    await expect(page.locator('#readerTranscript .reader-unit')).toHaveCount(34);
    expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([STORE_KEY]);
  });

  test('password-protected PDFs prompt, reject wrong passwords and unlock with the right one', async ({ page }) => {
    const watch = watchPage(page);
    await setupReaderTest(page);
    await page.setInputFiles('#readerFile', fixture('encrypted.pdf'));

    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'lock');
    await expect(page.locator('#readerLock')).toBeVisible();
    await expect(page.locator('#readerWorkspace')).toBeHidden();
    await expect(page.locator('#readerPasswordInput')).toBeFocused();
    await expect(page.locator('#readerPasswordInput')).toHaveAttribute('type', 'password');
    expect(await page.evaluate(() => localStorage.length)).toBe(0);

    // Empty submission is rejected client-side with an accessible message.
    await page.locator('#readerPasswordSubmit').click();
    await expect(page.locator('#readerPasswordError')).toBeVisible();
    await expect(page.locator('#readerPasswordError')).toHaveText('Enter the PDF password to unlock it.');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'lock');

    // Wrong password: PDF.js reports an incorrect password; the input is cleared for another try.
    await page.locator('#readerPasswordInput').fill('wrong-password');
    await page.locator('#readerPasswordSubmit').click();
    await expect(page.locator('#readerPasswordError')).toHaveText('That password didn’t unlock the PDF. Check it and try again.');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'lock');
    await expect(page.locator('#readerPasswordInput')).toHaveValue('');
    await expect(page.locator('#readerPasswordInput')).toBeFocused();

    // Correct password (submitted with Enter) unlocks the paper.
    await page.locator('#readerPasswordInput').fill('secret');
    await page.locator('#readerPasswordInput').press('Enter');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'workspace');
    await expect(page.locator('#readerFileName')).toHaveText('encrypted.pdf');
    await expect(page.locator('#readerFileMeta')).toHaveText('1 page · single-column · 2 sentences · 10 words');
    expect(await unitTexts(page)).toEqual(['Confidential Draft', 'This PDF is protected by the password secret.']);

    // The password itself is never persisted.
    const storage = await page.evaluate(() => Object.keys(localStorage));
    expect(storage).toEqual([STORE_KEY]);
    const raw = await page.evaluate((key) => localStorage.getItem(key), STORE_KEY);
    expect(raw as string).not.toContain('secret');
    expect(raw as string).not.toContain('Confidential');

    // Opening another paper forgets the password; cancelling returns to the chooser.
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#readerChangePdf')]);
    await chooser.setFiles(fixture('encrypted.pdf'));
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'lock');
    await expect(page.locator('#readerPasswordInput')).toHaveValue('');
    await page.locator('#readerLockCancel').click();
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'empty');
    await expect(page.locator('#readerChooseBtn')).toBeFocused();
    await expect(page.locator('#readerWorkspace')).toBeHidden();

    expect(watch.errors).toEqual([]);
    expect(await watch.csp()).toEqual([]);
  });

  test('refuses scanned PDFs honestly and flags image-only pages in partial scans', async ({ page }) => {
    const watch = watchPage(page);
    await setupReaderTest(page);

    await page.setInputFiles('#readerFile', fixture('scanned.pdf'));
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'error');
    await expect(page.locator('#readerErrorTitle')).toHaveText('No readable text in this PDF');
    await expect(page.locator('#readerErrorDetail')).toContainText('no text layer');
    await expect(page.locator('#readerErrorDetail')).toContainText('scanned or image-only');
    await expect(page.locator('#readerErrorDetail')).toContainText('doesn’t run OCR');
    expect(await page.evaluate(() => localStorage.length)).toBe(0);

    // Partial scan: page 1 is readable, page 2 is image-only.
    await chooseAnother(page, fixture('partial-scanned.pdf'));
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'workspace');
    await expect(page.locator('#readerFileMeta')).toHaveText('2 pages · single-column · 7 sentences · 54 words');
    expect(await unitTexts(page)).toEqual([
      'A Paper With One Scanned Page',
      'Abstract',
      'Only the first page of this short paper has a text layer.',
      'The second page is an image and cannot be read aloud.',
      'I. INTRODUCTION',
      'This sentence lives on the first page and is read normally.',
      'The reader should warn that the following page has no text.',
    ]);
    await expect(page.locator('#readerReadPage')).toBeEnabled();
    await expect(page.locator('#readerReadPageLabel')).toHaveText('Read from page 1');
    await expect(page.locator('#readerPageNote')).toBeHidden();

    await page.locator('#readerNextPage').click();
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 2 of 2');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-page-rendering', 'false');
    await expect(page.locator('#readerPageNote')).toBeVisible();
    await expect(page.locator('#readerPageNote')).toHaveText(
      'Page 2 has no text layer (image-only), so there is nothing to read on it.',
    );
    await expect(page.locator('#readerReadPage')).toBeDisabled();
    await expect(page.locator('#readerReadPageLabel')).toHaveText('No text on page 2');
    await expect(page.locator('#readerNextPage')).toBeDisabled();

    // Read from page 1 still works after visiting the image-only page.
    await page.locator('#readerPrevPage').click();
    await expect(page.locator('#readerReadPage')).toBeEnabled();
    await expect(page.locator('#readerPageNote')).toBeHidden();

    expect(watch.errors).toEqual([]);
    expect(await watch.csp()).toEqual([]);
  });
});

/* ==========================================================================
 * Playback (device voices, deterministic fake speech engine)
 * ========================================================================== */

test.describe('Reader playback', () => {
  test('plays sentence by sentence in order with highlight, progress and status', async ({ page }) => {
    await setupReaderTest(page, 12);
    await openPdf(page, fixture('two-column.pdf'));
    await useDeviceReader(page);
    const units = await unitTexts(page);

    await page.locator('#readerPlay').click();
    await waitPlayback(page, 'playing');
    expect(await readerUnit(page)).toBe(0);
    await expect(page.locator('#readerShell')).toHaveAttribute('data-playback', 'playing');
    await expect(page.locator('#readerStatusText')).toHaveText('Reading sentence 1 of 29');
    await expect(page.locator('#readerProgressText')).toHaveText('Sentence 1 of 29');
    await expect(page.locator('#readerProgressPercent')).toHaveText('0%');
    // Transport state while playing.
    await expect(page.locator('#readerPlay')).toBeDisabled();
    await expect(page.locator('#readerPause')).toBeEnabled();
    await expect(page.locator('#readerResume')).toBeDisabled();
    await expect(page.locator('#readerStop')).toBeEnabled();
    await expect(page.locator('#readerRestart')).toBeEnabled();
    // Overlay highlight is visible on the active sentence.
    await expect(page.locator('#readerOverlay .reader-hl').first()).toBeVisible();

    // It advances on its own; pause to inspect the active sentence without racing ahead.
    await page.waitForFunction(() => Number(document.getElementById('readerShell')?.dataset.unitIndex) >= 2, null, { timeout: 20_000 });
    await page.locator('#readerPause').click();
    await waitPlayback(page, 'paused');
    const activeIndex = await readerUnit(page);
    expect(activeIndex).toBeGreaterThanOrEqual(2);
    const percent = Math.round((activeIndex / 29) * 100);
    await expect(page.locator('#readerProgressText')).toHaveText(`Sentence ${activeIndex + 1} of 29`);
    await expect(page.locator('#readerProgressPercent')).toHaveText(`${percent}%`);
    await expect(page.locator('#readerProgressTrack')).toHaveAttribute('aria-valuenow', String(percent));
    await expect(page.locator('#readerStatusText')).toHaveText(`Paused at sentence ${activeIndex + 1} of 29`);
    await expect(page.locator('#readerTranscript .reader-unit.is-active')).toHaveCount(1);
    await expect(page.locator('#readerTranscript .reader-unit.is-active')).toHaveAttribute('data-unit', String(activeIndex));
    await expect(page.locator('#readerTranscript .reader-unit.is-active')).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('#readerOverlay .reader-hl').first()).toBeVisible();

    // What the device voice was asked to say matches the transcript, in order, with no repeats.
    const said = await spoken(page);
    expect(said.length).toBeGreaterThanOrEqual(3);
    expect(said.length).toBeLessThanOrEqual(activeIndex + 1);
    for (let i = 0; i < said.length; i += 1) {
      expect(said[i].text).toBe(units[i]);
    }
    expect(new Set(said.map((entry) => entry.text)).size).toBe(said.length);
    expect(said[0].voiceName).toBeTruthy();
    expect(said[0].volume).toBeCloseTo(0.8, 2);
    expect(said[0].rate).toBe(1);

    // Stop keeps the current sentence selected and highlighted.
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');
    const stoppedAt = await readerUnit(page);
    expect(stoppedAt).toBe(activeIndex);
    await expect(page.locator('#readerStatusText')).toHaveText('Ready');
    await expect(page.locator('#readerPlay')).toBeEnabled();
    await expect(page.locator('#readerPause')).toBeDisabled();
    await expect(page.locator('#readerResume')).toBeDisabled();
    await expect(page.locator('#readerStop')).toBeDisabled();
    await expect(page.locator('#readerTranscript .reader-unit.is-active')).toHaveAttribute('data-unit', String(stoppedAt));
    await expect(page.locator('#readerOverlay .reader-hl').first()).toBeVisible();
    expect((await fakeFlags(page)).playing).toBe(false);

    // Clicking a sentence in the transcript starts reading from there. The
    // sentence that crosses the column gutter is highlighted on both lines.
    const crossColumn = units.findIndex((text) => text.startsWith('This sentence crosses the column break'));
    expect(crossColumn).toBeGreaterThan(0);
    const before = (await spoken(page)).length;
    await page.locator(`#readerTranscript .reader-unit[data-unit="${crossColumn}"]`).click();
    await waitPlayback(page, 'playing');
    expect(await readerUnit(page)).toBe(crossColumn);
    await waitForSpokenText(page, units[crossColumn]);
    const after = await spoken(page);
    expect(after.length).toBeGreaterThan(before);
    expect(after[after.length - 1].text).toBe(units[crossColumn]);
    const rects = await page.locator('#readerOverlay .reader-hl').evaluateAll((nodes) =>
      nodes.map((node) => ({ left: Number.parseFloat((node as HTMLElement).style.left), top: Number.parseFloat((node as HTMLElement).style.top) })),
    );
    // The sentence starts at the bottom of the left column and finishes on the
    // top line(s) of the right column, so its highlight spans both columns.
    expect(rects.length).toBeGreaterThanOrEqual(2);
    expect(Math.min(...rects.map((rect) => rect.left))).toBeLessThan(50);
    expect(Math.max(...rects.map((rect) => rect.left))).toBeGreaterThan(50);
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');
  });

  test('finishes naturally, reports 100% and Play replays from the beginning', async ({ page }) => {
    await setupReaderTest(page, 2);
    await openPdf(page, fixture('two-column.pdf'));
    await useDeviceReader(page);
    const units = await unitTexts(page);

    // Start at the last section (II. RELATED WORK) so the run is short.
    await page.locator('#readerOutline .reader-section[data-section="3"]').click();
    await waitPlayback(page, 'playing');
    expect(await readerUnit(page)).toBe(22);
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 2 of 2');

    // Let all seven sentences play out to the natural end.
    await waitPlayback(page, 'idle', 40_000);
    await expect(page.locator('#readerStatusText')).toHaveText('Finished');
    await expect(page.locator('#readerProgressText')).toHaveText('Finished · 29 of 29 sentences');
    await expect(page.locator('#readerProgressPercent')).toHaveText('100%');
    await expect(page.locator('#readerProgressTrack')).toHaveAttribute('aria-valuenow', '100');
    await expect(page.locator('#readerPlay')).toBeEnabled();
    await expect(page.locator('#readerRestart')).toBeEnabled();
    await expect(page.locator('#readerStop')).toBeDisabled();
    await expect(page.locator('#readerPause')).toBeDisabled();
    await expect(page.locator('#readerResume')).toBeDisabled();
    await expect(page.locator('#toast')).toBeVisible();
    await expect(page.locator('#toast')).toContainText('Finished reading');
    expect((await fakeFlags(page)).playing).toBe(false);

    const tail = (await spoken(page)).slice(-7).map((entry) => entry.text);
    expect(tail).toEqual(units.slice(22));

    // Play after finishing starts over from sentence 1 on page 1.
    await page.locator('#readerPlay').click();
    await waitPlayback(page, 'playing');
    expect(await readerUnit(page)).toBe(0);
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 1 of 2');
    await expect(page.locator('#readerProgressText')).toHaveText('Sentence 1 of 29');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-playback', 'playing');
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');
    await expect(page.locator('#readerStatusText')).toHaveText('Ready');
  });

  test('pause, resume, stop, restart and keyboard shortcuts behave correctly', async ({ page }) => {
    await setupReaderTest(page, 12);
    await openPdf(page, fixture('two-column.pdf'));
    await useDeviceReader(page);
    const units = await unitTexts(page);

    // Pick a long sentence so the pause controls have time to act mid-sentence.
    const longIndex = 18;
    expect(units[longIndex].length).toBeGreaterThan(200);
    await page.locator(`#readerTranscript .reader-unit[data-unit="${longIndex}"]`).click();
    await waitPlayback(page, 'playing');
    expect(await readerUnit(page)).toBe(longIndex);
    await expect(page.locator('#readerPause')).toBeEnabled();

    // Pause freezes the voice, the fake engine and the status.
    await page.locator('#readerPause').click();
    await waitPlayback(page, 'paused');
    await expect(page.locator('#readerStatusText')).toHaveText(`Paused at sentence ${longIndex + 1} of 29`);
    await expect(page.locator('#readerPause')).toBeDisabled();
    await expect(page.locator('#readerResume')).toBeEnabled();
    await expect(page.locator('#readerPlay')).toBeDisabled();
    await expect(page.locator('#readerStop')).toBeEnabled();
    const pausedFlags = await fakeFlags(page);
    expect(pausedFlags.paused).toBe(true);
    expect(pausedFlags.playing).toBe(true);
    const frozen = (await spoken(page)).length;
    await page.waitForTimeout(450);
    expect((await spoken(page)).length).toBe(frozen);
    expect(await readerUnit(page)).toBe(longIndex);

    // Resume continues the same sentence.
    await page.locator('#readerResume').click();
    await waitPlayback(page, 'playing');
    await expect(page.locator('#readerStatusText')).toHaveText(`Reading sentence ${longIndex + 1} of 29`);
    expect((await fakeFlags(page)).paused).toBe(false);
    await expect(page.locator('#readerPause')).toBeEnabled();
    await expect(page.locator('#readerResume')).toBeDisabled();

    // Stop keeps the cursor where it was and leaves the highlight in place.
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');
    await expect(page.locator('#readerStatusText')).toHaveText('Ready');
    expect((await readerData(page)).unit).toBeGreaterThanOrEqual(longIndex);
    await expect(page.locator('#readerOverlay .reader-hl').first()).toBeVisible();
    await expect(page.locator('#readerPlay')).toBeEnabled();
    await expect(page.locator('#readerStop')).toBeDisabled();

    // Restart always begins at sentence 1.
    const spokenBefore = (await spoken(page)).length;
    await page.locator('#readerRestart').click();
    await waitPlayback(page, 'playing');
    expect(await readerUnit(page)).toBe(0);
    await waitForSpokenText(page, units[0]);
    const afterRestart = await spoken(page);
    expect(afterRestart.length).toBeGreaterThan(spokenBefore);
    expect(afterRestart[afterRestart.length - 1].text).toBe(units[0]);
    await expect(page.locator('#readerStatusText')).toHaveText('Reading sentence 1 of 29');

    // Escape stops reader playback.
    await page.keyboard.press('Escape');
    await waitPlayback(page, 'idle');
    await expect(page.locator('#stageCard')).toHaveAttribute('data-state', 'idle');

    // Ctrl+Enter toggles the reader (not the studio) while focus is inside the reader.
    await page.locator('#readerPlay').focus();
    await page.keyboard.press('Control+Enter');
    await waitPlayback(page, 'playing');
    await expect(page.locator('#stageCard')).toHaveAttribute('data-state', 'idle');
    await page.keyboard.press('Control+Enter');
    await waitPlayback(page, 'paused');
    await page.keyboard.press('Control+Enter');
    await waitPlayback(page, 'playing');
    await page.keyboard.press('Escape');
    await waitPlayback(page, 'idle');
    await expect(page.locator('#stageCard')).toHaveAttribute('data-state', 'idle');
  });

  test('skips sentences and paragraphs, reads from a section, a page or a clicked spot on the page', async ({ page }) => {
    await setupReaderTest(page, 20);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openPdf(page, fixture('two-column.pdf'));
    await useDeviceReader(page);
    const units = await unitTexts(page);

    // Paragraph starts are explicit in the transcript and follow reading order.
    const blockStarts = await page
      .locator('#readerTranscript .reader-unit')
      .evaluateAll((nodes) =>
        nodes
          .filter((node) => node.classList.contains('is-block-start'))
          .map((node) => Number((node as HTMLElement).dataset.unit)),
      );
    expect(blockStarts).toEqual([0, 1, 2, 3, 4, 6, 7, 8, 9, 11, 12, 14, 16, 18, 20, 21, 22, 23, 25, 27]);

    // While idle, the skip buttons move the reading cursor without starting speech.
    await expect(page.locator('#readerPrevSentence')).toBeDisabled();
    await page.locator('#readerNextSentence').click();
    expect(await readerUnit(page)).toBe(1);
    expect((await readerData(page)).playback).toBe('idle');
    await expect(page.locator('#readerTranscript .reader-unit[data-unit="1"]')).toHaveAttribute('aria-current', 'true');
    await page.locator('#readerPrevSentence').click();
    expect(await readerUnit(page)).toBe(0);
    await expect(page.locator('#readerPrevSentence')).toBeDisabled();

    await page.locator('#readerNextParagraph').click();
    expect(await readerUnit(page)).toBe(1);
    await page.locator('#readerNextParagraph').click();
    expect(await readerUnit(page)).toBe(2);
    await page.locator('#readerPrevParagraph').click();
    expect(await readerUnit(page)).toBe(1);
    expect((await spoken(page)).length).toBe(0);

    // Mid-paragraph: Previous paragraph goes to its start; Next paragraph goes to the next paragraph start.
    await page.locator('#readerTranscript .reader-unit[data-unit="10"]').click();
    await waitPlayback(page, 'playing');
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');
    expect(await readerUnit(page)).toBe(10);
    await page.locator('#readerPrevParagraph').click();
    expect(await readerUnit(page)).toBe(9);
    await page.locator('#readerNextParagraph').click();
    expect(await readerUnit(page)).toBe(11);
    expect((await readerData(page)).playback).toBe('idle');

    // While playing, paragraph and sentence skips keep speaking from the new position.
    await page.locator('#readerTranscript .reader-unit[data-unit="9"]').click();
    await waitPlayback(page, 'playing');
    await page.locator('#readerNextParagraph').click();
    expect(await readerUnit(page)).toBe(11);
    await waitForSpokenText(page, units[11]);
    await expect(page.locator('#readerShell')).toHaveAttribute('data-playback', 'playing');
    await page.locator('#readerNextSentence').click();
    expect(await readerUnit(page)).toBe(12);
    await waitForSpokenText(page, units[12]);
    await page.locator('#readerPrevSentence').click();
    expect(await readerUnit(page)).toBe(11);
    await waitForSpokenText(page, units[11]);
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');

    // Follow along scrolls a sentence near the bottom of page 1 into view.
    await page.locator('#readerFollow').check();
    await page.locator('#readerTranscript .reader-unit[data-unit="21"]').click();
    await waitPlayback(page, 'playing');
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');
    expect(await readerUnit(page)).toBe(21);
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 1 of 2');
    await page.waitForFunction(() => (document.getElementById('readerViewport')?.scrollTop ?? 0) > 0, null, { timeout: 5000 });
    const firstRectVisible = await page.evaluate(() => {
      const viewport = document.getElementById('readerViewport') as HTMLElement;
      const highlight = document.querySelector('#readerOverlay .reader-hl') as HTMLElement;
      const vp = viewport.getBoundingClientRect();
      const hl = highlight.getBoundingClientRect();
      return hl.top >= vp.top - 1 && hl.bottom <= vp.bottom + 1;
    });
    expect(firstRectVisible).toBe(true);

    // Next sentence is on page 2: the viewer follows to page 2 automatically.
    await page.locator('#readerNextSentence').click();
    expect(await readerUnit(page)).toBe(22);
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 2 of 2');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-page', '1');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-page-rendering', 'false');
    await expect(page.locator('#readerTranscript .reader-unit.is-active')).toHaveAttribute('data-unit', '22');
    const page2HighlightVisible = await page.evaluate(() => {
      const viewport = document.getElementById('readerViewport') as HTMLElement;
      const highlight = document.querySelector('#readerOverlay .reader-hl') as HTMLElement;
      if (!highlight) return false;
      const vp = viewport.getBoundingClientRect();
      const hl = highlight.getBoundingClientRect();
      return hl.top >= vp.top - 1 && hl.bottom <= vp.bottom + 1;
    });
    expect(page2HighlightVisible).toBe(true);

    // With Follow along off, moving the cursor to another page leaves the viewer where it is.
    await page.locator('#readerPrevPage').click();
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 1 of 2');
    await page.locator('#readerFollow').uncheck();
    await page.locator('#readerPrevParagraph').click(); // 22 -> 21 (footnote on page 1)
    expect(await readerUnit(page)).toBe(21);
    await expect(page.locator('#readerOverlay .reader-hl').first()).toBeVisible();
    await page.locator('#readerNextParagraph').click(); // 21 -> 22 (page 2 section heading)
    expect(await readerUnit(page)).toBe(22);
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 1 of 2');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-page', '0');
    await expect(page.locator('#readerOverlay')).toBeHidden();

    // Starting from a section: heading first, then the viewer follows to its page.
    await page.locator('#readerFollow').check();
    await page.locator('#readerOutline .reader-section[data-section="3"]').click();
    await waitPlayback(page, 'playing');
    await page.locator('#readerPause').click();
    await waitPlayback(page, 'paused');
    expect(await readerUnit(page)).toBe(22);
    await waitForSpokenText(page, 'II. RELATED WORK');
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 2 of 2');
    await expect(page.locator('#readerOutline .reader-section[data-section="3"]')).toHaveAttribute('aria-current', 'true');
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');

    // Read from page: manual page navigation changes the target page, not the cursor.
    await page.locator('#readerPrevPage').click();
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 1 of 2');
    expect(await readerUnit(page)).toBe(22);
    await expect(page.locator('#readerReadPageLabel')).toHaveText('Read from page 1');
    await page.locator('#readerReadPage').click();
    await waitPlayback(page, 'playing');
    expect(await readerUnit(page)).toBe(0);
    await waitForSpokenText(page, units[0]);
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');

    await page.locator('#readerNextPage').click();
    await expect(page.locator('#readerReadPageLabel')).toHaveText('Read from page 2');
    await page.locator('#readerReadPage').click();
    await waitPlayback(page, 'playing');
    expect(await readerUnit(page)).toBe(19);
    await waitForSpokenText(page, units[19]);
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');

    // Run to the last sentence while idle: next-sentence and next-paragraph disable at the end.
    await page.locator('#readerTranscript .reader-unit[data-unit="28"]').click();
    await waitPlayback(page, 'playing');
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');
    expect(await readerUnit(page)).toBe(28);
    await expect(page.locator('#readerNextSentence')).toBeDisabled();
    await expect(page.locator('#readerNextParagraph')).toBeDisabled();
    await expect(page.locator('#readerPrevSentence')).toBeEnabled();
  });

  test('clicking a sentence or paragraph on the PDF page starts reading from there', async ({ page }) => {
    await setupReaderTest(page, 8);
    await openPdf(page, fixture('two-column.pdf'));
    await useDeviceReader(page);
    const units = await unitTexts(page);

    // Highlight the target sentence to learn where it sits on the page, as
    // fractions of the page canvas.
    const target = 11;
    await page.locator(`#readerTranscript .reader-unit[data-unit="${target}"]`).click();
    await waitPlayback(page, 'playing');
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-page-rendering', 'false');
    const spot = await page.evaluate(() => {
      const canvas = document.getElementById('readerCanvas') as HTMLElement;
      const cr = canvas.getBoundingClientRect();
      const hl = document.querySelector('#readerOverlay .reader-hl') as HTMLElement;
      const r = hl.getBoundingClientRect();
      return {
        fx: (r.left + r.width / 2 - cr.left) / cr.width,
        fy: (r.top + r.height / 2 - cr.top) / cr.height,
      };
    });
    // The target is in the left column, near the top half of the page.
    expect(spot.fx).toBeGreaterThan(0.05);
    expect(spot.fx).toBeLessThan(0.5);
    expect(spot.fy).toBeGreaterThan(0.05);
    expect(spot.fy).toBeLessThan(0.6);

    // Move the cursor back to the first sentence (Restart then Stop).
    await page.locator('#readerRestart').click();
    await waitPlayback(page, 'playing');
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');
    expect(await readerUnit(page)).toBe(0);

    // Click on the page at that spot: playback starts at the clicked sentence.
    await page.locator('#readerViewport').scrollIntoViewIfNeeded();
    await page.evaluate(() => {
      (document.getElementById('readerViewport') as HTMLElement).scrollTop = 0;
    });
    const box = await page.locator('#readerCanvas').boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + box!.width * spot.fx, box!.y + box!.height * spot.fy);
    await waitPlayback(page, 'playing');
    expect(await readerUnit(page)).toBe(target);
    await waitForSpokenText(page, units[target]);
    await expect(page.locator('#readerTranscript .reader-unit.is-active')).toHaveAttribute('data-unit', String(target));
    await expect(page.locator('#readerOverlay .reader-hl').first()).toBeVisible();
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');
  });

  test('speed goes up to 3x without touching studio speed, and applies live to device voices', async ({ page }) => {
    await setupReaderTest(page, 10);
    await openPdf(page, fixture('two-column.pdf'));
    await useDeviceReader(page);

    await expect(page.locator('#readerSpeed')).toHaveAttribute('min', '0.5');
    await expect(page.locator('#readerSpeed')).toHaveAttribute('max', '3');
    await expect(page.locator('#readerSpeedValue')).toHaveText('1.0×');
    // Studio speed stays capped at 1.75×.
    await expect(page.locator('#speedRange')).toHaveAttribute('max', '1.75');
    await expect(page.locator('#speedValue')).toHaveText('1.0×');

    await page.locator('#readerPlay').click();
    await waitPlayback(page, 'playing');
    await waitForSpokenText(page, 'Two-Column Reading Order: A Field Guide');
    const startCount = (await spoken(page)).length;

    // Change speed while speaking: label, ARIA text and stored record update at once.
    await setRange(page, '#readerSpeed', 2.5);
    await expect(page.locator('#readerSpeedValue')).toHaveText('2.5×');
    await expect(page.locator('#readerSpeed')).toHaveAttribute('aria-valuetext', '2.5 times speed');
    const storedAfterSpeed = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) as string), STORE_KEY);
    expect(storedAfterSpeed.speed).toBe(2.5);

    // The next sentence is spoken at the new rate; the studio remains at its own speed.
    await page.waitForFunction(
      (count) => (window as unknown as { __fakeSpeech: FakeSpeechController }).__fakeSpeech.spoken.length > count,
      startCount + 1,
      { timeout: 10_000 },
    );
    const afterChange = (await spoken(page)).slice(startCount);
    expect(afterChange[afterChange.length - 1].rate).toBe(2.5);
    await expect(page.locator('#speedValue')).toHaveText('1.0×');
    expect((await readPrefs(page))?.speed).toBe(1);

    // Max 3× — the reader's upper bound reaches the device voice (studio's clamp stays at 2×).
    await setRange(page, '#readerSpeed', 3);
    await expect(page.locator('#readerSpeedValue')).toHaveText('3.0×');
    await expect(page.locator('#readerSpeed')).toHaveAttribute('aria-valuetext', '3.0 times speed');
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');
    const beforeMax = (await spoken(page)).length;
    await page.locator('#readerPlay').click();
    await waitPlayback(page, 'playing');
    await page.waitForFunction(
      (count) => (window as unknown as { __fakeSpeech: FakeSpeechController }).__fakeSpeech.spoken.length > count,
      beforeMax,
      { timeout: 10_000 },
    );
    expect((await spoken(page)).slice(beforeMax)[0].rate).toBe(3);
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');

    // Min 0.5×.
    await setRange(page, '#readerSpeed', 0.5);
    await expect(page.locator('#readerSpeedValue')).toHaveText('0.5×');
    const beforeMin = (await spoken(page)).length;
    await page.locator('#readerPlay').click();
    await waitPlayback(page, 'playing');
    await page.waitForFunction(
      (count) => (window as unknown as { __fakeSpeech: FakeSpeechController }).__fakeSpeech.spoken.length > count,
      beforeMin,
      { timeout: 10_000 },
    );
    expect((await spoken(page)).slice(beforeMin)[0].rate).toBe(0.5);
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');

    // The speed slider is bounded: values outside 0.5–3 are clamped by the app.
    await page.locator('#readerSpeed').evaluate((el) => {
      const input = el as HTMLInputElement;
      input.value = '5';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(page.locator('#readerSpeedValue')).toHaveText('3.0×');
    expect((await page.evaluate((key) => JSON.parse(localStorage.getItem(key) as string), STORE_KEY)).speed).toBe(3);
  });

  test('engine, voice and volume are shared with the studio', async ({ page }) => {
    await setupReaderTest(page, 10);
    await openPdf(page, fixture('two-column.pdf'));
    await useDeviceReader(page);

    // Device voices are listed in the reader and match the studio's picker.
    const readerVoices = await page.locator('#readerVoice option').evaluateAll((nodes) =>
      nodes.map((node) => ({ value: (node as HTMLOptionElement).value, label: node.textContent ?? '' })),
    );
    expect(readerVoices.map((voice) => voice.label)).toEqual([
      'Fake English UK (en-GB)',
      'Fake English US (en-US)',
      'Cloud English (en-US) · network',
      'Fake Hindi (hi-IN)',
    ]);
    await expect(page.locator('#readerVoice')).not.toBeDisabled();

    // Picking a voice in the reader updates the studio picker and the saved pref.
    await page.locator('#readerVoice').selectOption({ label: 'Fake English UK (en-GB)' });
    await expect(page.locator('#deviceVoiceSelect')).toHaveValue(await page.locator('#readerVoice').inputValue());
    await expect(page.locator('#voiceNameBadge')).toHaveText('Fake English UK');
    expect(String((await readPrefs(page))?.deviceVoice ?? '')).toContain('Fake English UK');
    await page.locator('#readerPlay').click();
    await waitPlayback(page, 'playing');
    await waitForSpokenText(page, 'Two-Column Reading Order: A Field Guide');
    let said = await spoken(page);
    expect(said[said.length - 1].voiceName).toBe('Fake English UK');
    expect(said[said.length - 1].lang).toBe('en-GB');
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');

    // Picking a voice in the studio updates the reader's picker and what it speaks.
    await page.locator('#deviceVoiceSelect').selectOption({ label: 'Fake Hindi (hi-IN)' });
    await expect(page.locator('#readerVoice')).toHaveValue(await page.locator('#deviceVoiceSelect').inputValue());
    const beforeHindi = (await spoken(page)).length;
    await page.locator('#readerPlay').click();
    await waitPlayback(page, 'playing');
    await page.waitForFunction(
      (count) => (window as unknown as { __fakeSpeech: FakeSpeechController }).__fakeSpeech.spoken.length > count,
      beforeHindi,
      { timeout: 10_000 },
    );
    said = await spoken(page);
    expect(said[said.length - 1].voiceName).toBe('Fake Hindi');
    expect(said[said.length - 1].lang).toBe('hi-IN');
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');

    // Volume is shared: changing the studio volume applies to the reader's next sentence.
    await setRange(page, '#volumeRange', 50);
    await expect(page.locator('#volumeValue')).toHaveText('50%');
    const beforeQuiet = (await spoken(page)).length;
    await page.locator('#readerPlay').click();
    await waitPlayback(page, 'playing');
    await page.waitForFunction(
      (count) => (window as unknown as { __fakeSpeech: FakeSpeechController }).__fakeSpeech.spoken.length > count,
      beforeQuiet,
      { timeout: 10_000 },
    );
    said = await spoken(page);
    expect(said[said.length - 1].volume).toBeCloseTo(0.5, 2);
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');

    // Switching the reader to neural switches the studio engine too and lists the 12 neural voices.
    await page.locator('#readerEngine').selectOption('neural');
    await expect(page.locator('.engine-option:has(input[value="neural"]) input')).toBeChecked();
    await expect(page.locator('#voiceGrid')).toBeVisible();
    const neuralOptions = await page.locator('#readerVoice option').evaluateAll((nodes) =>
      nodes.map((node) => (node as HTMLOptionElement).value),
    );
    expect(neuralOptions).toHaveLength(12);
    expect(neuralOptions).toContain('af_heart');
    await expect(page.locator('#readerVoice')).toHaveValue('af_heart');

    // Picking a neural voice in the reader updates the studio's voice picker and prefs.
    await page.locator('#readerVoice').selectOption('bm_george');
    await expect(page.locator('#voiceGrid input[name="voice"][value="bm_george"]')).toBeChecked();
    await expect(page.locator('#voiceNameBadge')).toHaveText(/George/);
    expect((await readPrefs(page))?.voice).toBe('bm_george');

    // …and picking one in the studio updates the reader.
    await page.locator('.voice-card:has(input[value="af_bella"])').click();
    await expect(page.locator('#readerVoice')).toHaveValue('af_bella');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-playback', 'idle');
  });

  test('the studio and the reader never speak at the same time', async ({ page }) => {
    await setupReaderTest(page, 20);
    await openPdf(page, fixture('two-column.pdf'));
    await useDeviceReader(page);

    // Reader starts playing…
    await page.locator('#readerPlay').click();
    await waitPlayback(page, 'playing');
    // …then the studio starts: the reader stops.
    await page.locator('#playBtn').click();
    await page.waitForFunction(() => document.getElementById('stageCard')?.dataset.state === 'playing', null, { timeout: 20_000 });
    await waitPlayback(page, 'idle', 5000);
    await expect(page.locator('#readerStatusText')).toHaveText('Ready');
    expect(await readerUnit(page)).toBeGreaterThanOrEqual(0);

    // Reader starts again: the studio stops.
    await page.locator('#readerPlay').click();
    await waitPlayback(page, 'playing');
    await page.waitForFunction(() => document.getElementById('stageCard')?.dataset.state === 'idle', null, { timeout: 5000 });
    await expect(page.locator('#readerStatusText')).toHaveText(/^Reading sentence \d+ of 29$/);
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');

    // Switching the shared engine from the reader stops reader playback cleanly.
    await setupReaderTest(page, 6);
    await openPdf(page, fixture('two-column.pdf'));
    await useDeviceReader(page);
    await page.locator('#readerPlay').click();
    await waitPlayback(page, 'playing');
    await page.locator('#readerEngine').selectOption('neural');
    await waitPlayback(page, 'idle');
    await expect(page.locator('#readerStatusText')).toHaveText('Ready');
    await expect(page.locator('.engine-option:has(input[value="neural"]) input')).toBeChecked();
    await expect(page.locator('#readerPlay')).toBeEnabled();
  });
});

/* ==========================================================================
 * Viewer: pages, zoom, follow, and saving / restoring the reading position
 * ========================================================================== */

test.describe('Viewer and saved position', () => {
  test('page navigation, zoom controls and fit width resize the rendered page', async ({ page }) => {
    await setupReaderTest(page, 8);
    await openPdf(page, fixture('two-column.pdf'));

    await expect(page.locator('#readerPageLabel')).toHaveText('Page 1 of 2');
    await expect(page.locator('#readerPrevPage')).toBeDisabled();
    await expect(page.locator('#readerNextPage')).toBeEnabled();
    await expect(page.locator('#readerZoomLabel')).toHaveText('100%');
    await expect(page.locator('#readerZoomOut')).toBeEnabled();
    await expect(page.locator('#readerZoomIn')).toBeEnabled();
    await expect(page.locator('#readerZoomReset')).toBeDisabled();

    const pageOnePixels = await page.locator('#readerCanvas').evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL());
    const sizeAt100 = await page.locator('#readerPageWrap').boundingBox();
    const canvasAt100 = await page.locator('#readerCanvas').evaluate((canvas) => (canvas as HTMLCanvasElement).width);
    expect(sizeAt100).not.toBeNull();
    expect(await page.locator('#readerPageWrap').evaluate((el) => el.style.aspectRatio)).toBe('612 / 792');

    // Manual page navigation.
    await page.locator('#readerNextPage').click();
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 2 of 2');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-page', '1');
    await expect(page.locator('#readerPrevPage')).toBeEnabled();
    await expect(page.locator('#readerNextPage')).toBeDisabled();
    await expect(page.locator('#readerShell')).toHaveAttribute('data-page-rendering', 'false');
    await expect(page.locator('#readerReadPageLabel')).toHaveText('Read from page 2');
    await expect(page.locator('#readerOverlay .reader-hl')).toHaveCount(0);
    const pageTwoPixels = await page.locator('#readerCanvas').evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL());
    expect(pageTwoPixels).not.toBe(pageOnePixels);
    await page.locator('#readerPrevPage').click();
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 1 of 2');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-page-rendering', 'false');
    await expect(page.locator('#readerOverlay .reader-hl').first()).toBeVisible();

    // Zoom in 10% per click; the page (and its backing canvas) get bigger.
    await page.locator('#readerZoomIn').click();
    await expect(page.locator('#readerZoomLabel')).toHaveText('110%');
    await expect(page.locator('#readerZoomReset')).toBeEnabled();
    await expect(page.locator('#readerShell')).toHaveAttribute('data-page-rendering', 'false');
    const sizeAt110 = await page.locator('#readerPageWrap').boundingBox();
    expect(sizeAt110!.width / sizeAt100!.width).toBeCloseTo(1.1, 2);
    const canvasAt110 = await page.locator('#readerCanvas').evaluate((canvas) => (canvas as HTMLCanvasElement).width);
    expect(canvasAt110).toBeGreaterThan(canvasAt100);

    await page.locator('#readerZoomOut').click();
    await page.locator('#readerZoomOut').click();
    await expect(page.locator('#readerZoomLabel')).toHaveText('90%');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-page-rendering', 'false');
    const sizeAt90 = await page.locator('#readerPageWrap').boundingBox();
    expect(sizeAt90!.width / sizeAt100!.width).toBeCloseTo(0.9, 2);

    // Fit width resets to 100%.
    await page.locator('#readerZoomReset').click();
    await expect(page.locator('#readerZoomLabel')).toHaveText('100%');
    await expect(page.locator('#readerZoomReset')).toBeDisabled();

    // Zoom is bounded at both ends.
    for (let i = 0; i < 8; i += 1) {
      if (await page.locator('#readerZoomOut').isDisabled()) break;
      await page.locator('#readerZoomOut').click();
    }
    await expect(page.locator('#readerZoomLabel')).toHaveText('50%');
    await expect(page.locator('#readerZoomOut')).toBeDisabled();
    await expect(page.locator('#readerZoomIn')).toBeEnabled();
    await page.locator('#readerZoomIn').click();
    await expect(page.locator('#readerZoomLabel')).toHaveText('60%');

    for (let i = 0; i < 30; i += 1) {
      if (await page.locator('#readerZoomIn').isDisabled()) break;
      await page.locator('#readerZoomIn').click();
    }
    await expect(page.locator('#readerZoomLabel')).toHaveText('300%');
    await expect(page.locator('#readerZoomIn')).toBeDisabled();
    await expect(page.locator('#readerShell')).toHaveAttribute('data-page-rendering', 'false');
    // Zooming never makes the page itself scroll sideways; the viewer scrolls instead.
    await expectNoHorizontalOverflow(page);
    const saved = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) as string), STORE_KEY);
    expect(saved.zoom).toBe(3);

    // Fit width again and use the keyboard inside the viewer to flip pages.
    await page.locator('#readerZoomReset').click();
    await expect(page.locator('#readerZoomLabel')).toHaveText('100%');
    await page.locator('#readerViewport').focus();
    await page.keyboard.press('PageDown');
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 2 of 2');
    await page.keyboard.press('PageUp');
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 1 of 2');
  });

  test('saves the reading position, speed and zoom and resumes after a reload', async ({ page }) => {
    await setupReaderTest(page, 6);
    await openPdf(page, fixture('two-column.pdf'));
    await expect(page.locator('#readerNotice')).toBeHidden();
    await useDeviceReader(page);

    // Move into the second section on page 2, change speed and zoom, then stop.
    await page.locator('#readerTranscript .reader-unit[data-unit="24"]').click();
    await waitPlayback(page, 'playing');
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 2 of 2');
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');
    await setRange(page, '#readerSpeed', 1.5);
    await page.locator('#readerZoomIn').click();
    await expect(page.locator('#readerZoomLabel')).toHaveText('110%');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-page-rendering', 'false');

    const savedBefore = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) as string), STORE_KEY);
    expect(savedBefore).toMatchObject({
      version: 1,
      fileName: 'two-column.pdf',
      fingerprint: savedBefore.fingerprint,
      unitIndex: 24,
      page: 1,
      zoom: 1.1,
      speed: 1.5,
      totalPages: 2,
      totalUnits: 29,
    });
    expect(typeof savedBefore.fingerprint).toBe('string');
    expect(savedBefore.fingerprint.length).toBeGreaterThan(0);
    expect(typeof savedBefore.updatedAt).toBe('number');

    // Reload and open the same paper: position, page, zoom and speed are restored.
    await page.reload();
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'empty');
    await openPdf(page, fixture('two-column.pdf'));
    await expect(page.locator('#readerNotice')).toBeVisible();
    await expect(page.locator('#readerNotice')).toHaveText('Resumed where you left off — page 2, sentence 25 of 29, at 1.5×.');
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 2 of 2');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-unit-index', '24');
    await expect(page.locator('#readerSpeedValue')).toHaveText('1.5×');
    await expect(page.locator('#readerSpeed')).toHaveValue('1.5');
    await expect(page.locator('#readerZoomLabel')).toHaveText('110%');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-playback', 'idle');
    await expect(page.locator('#readerStatusText')).toHaveText('Ready');
    await expect(page.locator('#readerProgressText')).toHaveText('Sentence 25 of 29');
    await expect(page.locator('#readerProgressTrack')).toHaveAttribute('aria-valuenow', '83');
    // The restored sentence is the active one and highlighted on the rendered page 2.
    await expect(page.locator('#readerTranscript .reader-unit.is-active')).toHaveAttribute('data-unit', '24');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-page-rendering', 'false');
    await expect(page.locator('#readerOverlay .reader-hl').first()).toBeVisible();
    const page2Pixels = await page.locator('#readerCanvas').evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL());
    expect(page2Pixels.length).toBeGreaterThan(5000);

    // Playing resumes at the saved sentence in the saved engine with the saved speed.
    await useDeviceReader(page);
    await page.locator('#readerPlay').click();
    await waitPlayback(page, 'playing');
    expect(await readerUnit(page)).toBe(24);
    await waitForSpokenText(page, 'Geometry-based layout analysis fixes this by clustering fragments into lines and columns before speaking.');
    const said = await spoken(page);
    expect(said[said.length - 1].rate).toBe(1.5);
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');

    // A different paper does not inherit the saved position or show a resume notice.
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#readerChangePdf')]);
    await chooser.setFiles(fixture('single-column.pdf'));
    await expect(page.locator('#readerFileName')).toHaveText('single-column.pdf');
    await expect(page.locator('#readerNotice')).toBeHidden();
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 1 of 2');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-unit-index', '0');
    await expect(page.locator('#readerZoomLabel')).toHaveText('100%');

    // Opening the first paper again no longer resumes the old position.
    const [chooser2] = await Promise.all([page.waitForEvent('filechooser'), page.click('#readerChangePdf')]);
    await chooser2.setFiles(fixture('two-column.pdf'));
    await expect(page.locator('#readerFileName')).toHaveText('two-column.pdf');
    await expect(page.locator('#readerNotice')).toBeHidden();
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 1 of 2');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-unit-index', '0');

    // A corrupt saved record is ignored instead of breaking the reader.
    await page.evaluate((key) => localStorage.setItem(key, '{"version":99,"unitIndex":-5}'), STORE_KEY);
    await page.reload();
    await openPdf(page, fixture('two-column.pdf'));
    await expect(page.locator('#readerNotice')).toBeHidden();
    await expect(page.locator('#readerShell')).toHaveAttribute('data-unit-index', '0');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'workspace');
    await page.evaluate((key) => localStorage.setItem(key, 'not json at all'), STORE_KEY);
    await page.reload();
    await openPdf(page, fixture('two-column.pdf'));
    await expect(page.locator('#readerShell')).toHaveAttribute('data-unit-index', '0');
    await expect(page.locator('#readerPageLabel')).toHaveText('Page 1 of 2');
  });
});

/* ==========================================================================
 * Accessibility, responsiveness and privacy
 * ========================================================================== */

test.describe('Accessibility and responsive layout', () => {
  test('axe finds no serious or critical violations with the reader open in light and dark themes', async ({ page }) => {
    test.setTimeout(120_000);
    await setupReaderTest(page, 28);
    await page.emulateMedia({ colorScheme: 'light' });
    await gotoApp(page);

    for (const theme of ['light', 'dark'] as const) {
      if (theme === 'dark') {
        await page.locator('#themeToggle').click();
        await page.evaluate(
          () =>
            new Promise<void>((resolve) => {
              requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 600)));
            }),
        );
      }
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      if (theme === 'light') {
        // Chooser state
        let results = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'])
          .analyze();
        let serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
        expect(
          serious.map((v) => `${v.id} (${v.nodes.length}): ${v.nodes[0]?.html.slice(0, 140)}`).join('\n'),
          'chooser axe violations',
        ).toBe('');

        // Error state
        await page.setInputFiles('#readerFile', fixture('scanned.pdf'));
        await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'error');
        results = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'])
          .analyze();
        serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
        expect(
          serious.map((v) => `${v.id} (${v.nodes.length}): ${v.nodes[0]?.html.slice(0, 140)}`).join('\n'),
          'error-state axe violations',
        ).toBe('');
      }

      // Workspace state (open a real paper for the first pass; reuse it for dark).
      if (theme === 'light') {
        await openPdf(page, fixture('two-column.pdf'));
        await useDeviceReader(page);
      }
      await page.locator('#reader').scrollIntoViewIfNeeded();
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'])
        .analyze();
      const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      const summary = serious.map((v) => `${v.id} (${v.nodes.length}): ${v.nodes[0]?.html.slice(0, 160)}`).join('\n');
      expect(serious, `serious axe violations in ${theme} theme:\n${summary}`).toEqual([]);
      test.info().annotations.push({
        type: `reader-axe-${theme}`,
        description: results.violations.map((v) => `${v.id}[${v.impact}]x${v.nodes.length}`).join(', ') || 'clean',
      });
    }
  });

  test('reader layout has no horizontal overflow and stays usable from 360px to 1920px', async ({ page }) => {
    const viewports = [
      { name: 'mobile-360', width: 360, height: 800 },
      { name: 'mobile-390', width: 390, height: 844 },
      { name: 'tablet-768', width: 768, height: 1024 },
      { name: 'laptop-1024', width: 1024, height: 768 },
      { name: 'desktop-1440', width: 1440, height: 900 },
      { name: 'desktop-1920', width: 1920, height: 1080 },
    ];
    await setupReaderTest(page, 8);
    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await gotoApp(page);
      await expectNoHorizontalOverflow(page);

      await openPdf(page, fixture('two-column.pdf'));
      await expectNoHorizontalOverflow(page);

      // Transport and skip controls fit on screen and are comfortable to tap.
      for (const id of ['readerPlay', 'readerPause', 'readerResume', 'readerStop', 'readerRestart', 'readerPrevSentence', 'readerNextSentence', 'readerPrevParagraph', 'readerNextParagraph']) {
        const box = await page.locator(`#${id}`).boundingBox();
        expect(box, `${id} should have a box at ${vp.name}`).not.toBeNull();
        expect(box!.height, `${id} height at ${vp.name}`).toBeGreaterThanOrEqual(44);
        expect(box!.x, `${id} left at ${vp.name}`).toBeGreaterThanOrEqual(-1);
        expect(box!.x + box!.width, `${id} right at ${vp.name}`).toBeLessThanOrEqual(vp.width + 1);
      }
      // The page canvas fits the viewer column.
      const wrap = await page.locator('#readerPageWrap').boundingBox();
      const viewportBox = await page.locator('#readerViewport').boundingBox();
      expect(wrap).not.toBeNull();
      expect(viewportBox).not.toBeNull();
      expect(wrap!.width).toBeLessThanOrEqual(viewportBox!.width + 1);
      expect(wrap!.x).toBeGreaterThanOrEqual(viewportBox!.x - 1);
      expect(wrap!.x + wrap!.width).toBeLessThanOrEqual(viewportBox!.x + viewportBox!.width + 1);
      expect(wrap!.width).toBeGreaterThan(150);

      // Viewer navigation works at every size.
      await page.locator('#readerNextPage').click();
      await expect(page.locator('#readerPageLabel')).toHaveText('Page 2 of 2');
      await page.locator('#readerPrevPage').click();
      await expect(page.locator('#readerPageLabel')).toHaveText('Page 1 of 2');
      await expectNoHorizontalOverflow(page);
    }
  });

  test('mobile: the reader can open, play, pause, skip and stop', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupReaderTest(page, 10);
    await openPdf(page, fixture('single-column.pdf'));
    await useDeviceReader(page);
    await expectNoHorizontalOverflow(page);

    await page.locator('#reader').scrollIntoViewIfNeeded();
    await page.locator('#readerPlay').click();
    await waitPlayback(page, 'playing');
    await expect(page.locator('#readerStatusText')).toHaveText('Reading sentence 1 of 34');
    await page.locator('#readerPause').click();
    await waitPlayback(page, 'paused');
    await page.locator('#readerResume').click();
    await waitPlayback(page, 'playing');
    await page.locator('#readerNextSentence').click();
    expect(await readerUnit(page)).toBe(1);
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');
    await expect(page.locator('#readerStatusText')).toHaveText('Ready');
    await page.locator('#readerTranscript .reader-unit[data-unit="20"]').click();
    await waitPlayback(page, 'playing');
    expect(await readerUnit(page)).toBe(20);
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle');
    await expectNoHorizontalOverflow(page);
  });
});

/* ==========================================================================
 * Neural engine through the reader (real model, shared with the studio)
 * ========================================================================== */

test.describe('Reader with the neural voice', () => {
  test('reads a password-protected paper on-device with the shared model, then releases its audio', async ({ page }) => {
    test.setTimeout(420_000);
    const watch = watchPage(page);
    await installCspWatcher(page);
    await page.addInitScript(installBlobTracker);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await gotoApp(page);

    await page.setInputFiles('#readerFile', fixture('encrypted.pdf'));
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'lock');
    await page.locator('#readerPasswordInput').fill('secret');
    await page.locator('#readerPasswordInput').press('Enter');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'workspace');
    await expect(page.locator('#readerFileMeta')).toHaveText('1 page · single-column · 2 sentences · 10 words');
    // Default engine is neural; the shared model is not loaded yet.
    await expect(page.locator('#readerEngine')).toHaveValue('neural');
    const modelRequestsBefore = watch.requests.filter((url) => url.endsWith('/voxara/models/kokoro/onnx/model_quantized.onnx')).length;
    expect(modelRequestsBefore).toBe(0);

    // The reader's voice picker shares the studio's 12 neural voices.
    await expect(page.locator('#readerVoice option')).toHaveCount(12);
    await forEachWait(page);
    await page.locator('#readerVoice').selectOption('af_bella');
    await expect(page.locator('#voiceGrid input[name="voice"][value="af_bella"]')).toBeChecked();

    // Play: model download (loading) → synthesis (generating) → audio (playing).
    const audioEl = page.locator('#voxaraReaderAudio');
    await expect(audioEl).toHaveCount(1);
    await expect(audioEl).toHaveAttribute('hidden', '');
    await page.locator('#readerPlay').click();
    await expect(page.locator('#readerShell')).toHaveAttribute('data-playback', /loading|generating|playing/);
    await expect(page.locator('#readerPlay')).toBeDisabled();
    await page.waitForFunction(
      () => {
        const playback = document.getElementById('readerShell')?.dataset.playback;
        return playback === 'playing' || playback === 'generating' || playback === 'loading';
      },
      null,
      { timeout: 60_000 },
    );
    // Wait for the first sentence to actually start playing (model download + synthesis can take a while in software WASM).
    await waitPlayback(page, 'playing', 300_000);
    await expect(page.locator('#readerStatusText')).toHaveText('Reading sentence 1 of 2');
    await expect(page.locator('#readerOverlay .reader-hl').first()).toBeVisible();
    const audio = await page.evaluate(() => {
      const a = document.getElementById('voxaraReaderAudio') as HTMLAudioElement;
      return {
        hasSrc: Boolean(a.getAttribute('src')),
        src: a.getAttribute('src') ?? '',
        paused: a.paused,
        rate: a.playbackRate,
        volume: a.volume,
        duration: Number.isFinite(a.duration) ? a.duration : 0,
      };
    });
    expect(audio.hasSrc).toBe(true);
    expect(audio.src.startsWith('blob:')).toBe(true);
    expect(audio.paused).toBe(false);
    expect(audio.rate).toBe(1);
    expect(audio.volume).toBeCloseTo(0.8, 2);
    const statsWhilePlaying = await blobStats(page);
    expect(statsWhilePlaying.created).toBeGreaterThanOrEqual(1);

    // Speed changes apply immediately to the live audio element.
    await setRange(page, '#readerSpeed', 2);
    await expect(page.locator('#readerSpeedValue')).toHaveText('2.0×');
    expect(await page.evaluate(() => (document.getElementById('voxaraReaderAudio') as HTMLAudioElement).playbackRate)).toBe(2);
    await setRange(page, '#readerSpeed', 1);

    // Let both sentences finish.
    await waitPlayback(page, 'idle', 300_000);
    await expect(page.locator('#readerStatusText')).toHaveText(/Finished|Ready/);
    await expect(page.locator('#readerProgressText')).toHaveText('Finished · 2 of 2 sentences');
    await expect(page.locator('#readerProgressPercent')).toHaveText('100%');
    await expect(page.locator('#readerPlay')).toBeEnabled();
    // Every generated audio URL is released when playback ends.
    await expect.poll(async () => (await blobStats(page)).live, { timeout: 10_000 }).toBe(0);

    // The model came from this site and nowhere else; no runtime errors or CSP violations.
    const httpRequests = watch.requests.filter((url) => /^https?:/i.test(url));
    const origin = new URL(page.url()).origin;
    expect(httpRequests.filter((url) => new URL(url).origin !== origin)).toEqual([]);
    expect(httpRequests.some((url) => url.endsWith('/voxara/models/kokoro/onnx/model_quantized.onnx'))).toBe(true);
    expect(httpRequests.some((url) => url.endsWith('/voxara/ort/ort-wasm-simd-threaded.jsep.wasm'))).toBe(true);
    expect(httpRequests.some((url) => url.includes('huggingface.co'))).toBe(false);
    // Only lightweight metadata was saved — still no paper text.
    const saved = await page.evaluate((key) => localStorage.getItem(key), STORE_KEY);
    expect(saved as string).not.toContain('Confidential');
    expect(saved as string).not.toContain('protected');
    expect(await watch.csp()).toEqual([]);
    expect(watch.errors).toEqual([]);

    // The reader and the studio share the already-loaded model: playing the
    // studio's first sentence must not download the model again.
    const modelRequests = watch.requests.filter((url) => url.endsWith('/voxara/models/kokoro/onnx/model_quantized.onnx')).length;
    expect(modelRequests).toBe(1);
  });

  test('changing the neural voice while the reader is idle does not trigger playback or errors', async ({ page }) => {
    await setupReaderTest(page, 8);
    await openPdf(page, fixture('two-column.pdf'));
    await page.locator('#readerVoice').selectOption('am_michael');
    await expect(page.locator('#voiceGrid input[name="voice"][value="am_michael"]')).toBeChecked();
    expect((await readPrefs(page))?.voice).toBe('am_michael');
    await expect(page.locator('#readerShell')).toHaveAttribute('data-playback', 'idle');
    await page.locator('#readerPlay').focus();
    await page.keyboard.press('Control+Enter');
    // Ctrl+Enter on the reader must start the READER, never the studio.
    await expect(page.locator('#readerShell')).toHaveAttribute('data-playback', /loading|generating/);
    await expect(page.locator('#stageCard')).toHaveAttribute('data-state', 'idle');
    // Stop right away: the model may still be loading, which must cancel cleanly.
    await page.locator('#readerStop').click();
    await waitPlayback(page, 'idle', 10_000);
    await expect(page.locator('#readerStatusText')).toHaveText('Ready');
    await expect(page.locator('#readerPlay')).toBeEnabled();
    await expect(page.locator('#stageCard')).toHaveAttribute('data-state', 'idle');
  });
});

async function forEachWait(page: Page): Promise<void> {
  // Wait until the reader's engine select and voice list have settled.
  await expect(page.locator('#readerEngine')).toHaveValue('neural');
  await expect(page.locator('#readerVoice option')).toHaveCount(12);
  await expect(page.locator('#readerVoice')).toBeEnabled();
  expect(await page.locator('#readerVoice').inputValue()).toBe((await readPrefs(page))?.voice ?? 'af_heart');
}
