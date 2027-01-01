import { test, expect } from '@playwright/test';
import {
  audioSnapshot,
  blobStats,
  installBlobTracker,
  setScript,
  stageState,
  waitForPlaying,
  waitForState,
} from './helpers';

/**
 * Cross-browser smoke test. Runs on Chromium (all specs), Firefox and WebKit.
 * Also used against the live deployment via VOXARA_URL.
 */
test('loads, downloads the local model and speaks a sentence with lip-sync and cleanup', async ({ page }) => {
  test.setTimeout(240_000);
  const requests: string[] = [];
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  await page.addInitScript(installBlobTracker);

  // './' resolves against the project baseURL, so the same test works on the
  // local preview (http://localhost:4173/voxara/) and on the deployed sub-path
  // (https://islams19.github.io/voxara/) via VOXARA_URL.
  await page.goto('./');
  await expect(page).toHaveTitle(/Voxara/);
  expect(await stageState(page)).toBe('idle');
  const origin = new URL(page.url()).origin;

  // One sentence, so the stage caption shows the whole script while it plays.
  const script = 'Hello from Voxara, and welcome to this cross-browser smoke test of the on-device neural voice.';
  await setScript(page, script);
  await expect(page.locator('.chip.is-active')).toHaveCount(0);

  await page.locator('#playBtn').click();
  await waitForPlaying(page, 180_000);
  await expect(page.locator('#stageCaption')).toHaveText(script);

  // Sample lip-sync, word highlighting, progress and audio state together.
  // The window is measured on the audio clock so slow headless frame rates
  // still cover the opening words of the sentence.
  const samples = await page.evaluate(async () => {
    const out: Array<{ word: string | null; mouth: string; width: number; audioTime: number; paused: boolean }> = [];
    const audio = document.getElementById('voxaraAudio') as HTMLAudioElement;
    const startAudio = audio.currentTime;
    const start = performance.now();
    await new Promise<void>((resolve) => {
      const tick = (): void => {
        const word = document.querySelector('#highlightLayer .hl-word.is-active-word');
        const mouth = document.querySelector('#avatarMount .rig-mouth');
        out.push({
          word: word ? word.textContent : null,
          mouth: mouth ? getComputedStyle(mouth).transform : '',
          width: Number.parseFloat((document.getElementById('progressFill') as HTMLElement).style.width) || 0,
          audioTime: audio.currentTime,
          paused: audio.paused,
        });
        if (
          audio.paused ||
          audio.currentTime - startAudio >= 1.4 ||
          performance.now() - start >= 3000
        ) {
          resolve();
        } else {
          requestAnimationFrame(tick);
        }
      };
      requestAnimationFrame(tick);
    });
    return out;
  });
  expect(samples.length, 'animation frames sampled during speech').toBeGreaterThanOrEqual(6);
  expect(samples[samples.length - 1].audioTime - samples[0].audioTime).toBeGreaterThan(0.4);
  expect(samples.every((s) => s.paused === false)).toBe(true);
  const words = [...new Set(samples.map((s) => s.word).filter((w): w is string => Boolean(w)))];
  expect(words.length).toBeGreaterThanOrEqual(3);
  expect(words[0]).toBe('Hello');
  const mouths = new Set(samples.map((s) => s.mouth));
  expect(mouths.size).toBeGreaterThanOrEqual(3);
  expect(samples[samples.length - 1].width).toBeGreaterThan(samples[0].width);
  expect(samples[samples.length - 1].audioTime).toBeGreaterThan(samples[0].audioTime);

  const audio = await audioSnapshot(page);
  expect(audio.hasSrc).toBe(true);
  expect(audio.src.startsWith('blob:')).toBe(true);
  expect(audio.duration).toBeGreaterThan(1);
  expect(audio.paused).toBe(false);

  // Play through to the natural end and confirm cleanup.
  await waitForState(page, 'idle', 120_000);
  await expect(page.locator('#chunkStatus')).toHaveText('Finished — press Play to hear it again');
  await expect.poll(async () => (await blobStats(page)).live).toBe(0);
  await expect(page.locator('#highlightLayer .hl-chunk')).toHaveCount(0);

  // Only same-origin traffic.
  const external = requests.filter((u) => /^https?:/i.test(u) && new URL(u).origin !== origin);
  expect(external, 'no third-party requests allowed').toEqual([]);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('reader opens the bundled two-column sample, renders it and follows reading order', async ({ page }) => {
  test.setTimeout(120_000);
  const requests: string[] = [];
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const cspViolations: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  await page.addInitScript(() => {
    const list: string[] = [];
    (window as unknown as { __smokeCsp: string[] }).__smokeCsp = list;
    document.addEventListener('securitypolicyviolation', (event) => {
      list.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });

  await page.goto('./');
  const origin = new URL(page.url()).origin;
  await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'empty');
  // No PDF runtime or sample is fetched until the reader is used.
  expect(requests.some((url) => /\/(pdfjs|samples|models|ort)\//.test(url))).toBe(false);

  await page.locator('#readerSampleTwo').click();
  await expect(page.locator('#readerShell')).toHaveAttribute('data-state', 'workspace');
  await expect(page.locator('#readerFileName')).toHaveText('Voxara sample — two-column paper.pdf');
  await expect(page.locator('#readerFileMeta')).toHaveText('2 pages · two-column · 29 sentences · 398 words');
  await expect(page.locator('#readerShell')).toHaveAttribute('data-page-rendering', 'false');
  await expect(page.locator('#readerTranscript .reader-unit')).toHaveCount(29);

  // Reading order: title first, the sentence that crosses the column gutter is one unit.
  const units = await page.locator('#readerTranscript .reader-unit-text').allTextContents();
  expect(units[0]).toBe('Two-Column Reading Order: A Field Guide');
  expect(units).toContain(
    'This sentence crosses the column break and is finished at the top of the right column without losing a single word.',
  );
  expect(await page.locator('#readerOutline .reader-section').count()).toBe(4);

  // The PDF was drawn to the canvas and the active sentence is highlighted.
  const darkPixels = await page.evaluate(() => {
    const canvas = document.getElementById('readerCanvas') as HTMLCanvasElement;
    const data = (canvas.getContext('2d') as CanvasRenderingContext2D).getImageData(0, 0, canvas.width, canvas.height).data;
    let dark = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] < 90 && data[i + 1] < 90 && data[i + 2] < 90) dark += 1;
    return dark;
  });
  expect(darkPixels).toBeGreaterThan(500);
  await expect(page.locator('#readerOverlay .reader-hl').first()).toBeVisible();

  // Manual page navigation renders page 2 and updates the read-from-page action.
  await page.locator('#readerNextPage').click();
  await expect(page.locator('#readerPageLabel')).toHaveText('Page 2 of 2');
  await expect(page.locator('#readerShell')).toHaveAttribute('data-page-rendering', 'false');
  await expect(page.locator('#readerReadPageLabel')).toHaveText('Read from page 2');

  // PDF.js worker and fonts are served from this same site; nothing is uploaded.
  expect(requests.some((url) => url.endsWith('/pdfjs/pdf.worker.min.mjs'))).toBe(true);
  const external = requests.filter((u) => /^https?:/i.test(u) && new URL(u).origin !== origin);
  expect(external, 'no third-party requests allowed').toEqual([]);
  cspViolations.push(...(await page.evaluate(() => (window as unknown as { __smokeCsp: string[] }).__smokeCsp)));
  expect(cspViolations).toEqual([]);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
