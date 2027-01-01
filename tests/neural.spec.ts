import { test, expect, type BrowserContext, type Page, type Request } from '@playwright/test';
import {
  audioSnapshot,
  blobStats,
  buttonStates,
  installBlobTracker,
  readPrefs,
  selectVoice,
  setRange,
  setScript,
  stageState,
  waitForPlaying,
  waitForState,
} from './helpers';

test.describe.configure({ mode: 'serial' });

const FIRST_SENTENCE = 'Hello, and welcome to Voxara.';
const SECOND_SENTENCE = "I'm Nova, your on-device speaking avatar.";

let context: BrowserContext;
let page: Page;
let requests: Request[];
let consoleErrors: string[];
let pageErrors: string[];

async function blurActive(p: Page): Promise<void> {
  await p.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    el?.blur();
  });
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

test.beforeAll(async ({ browser, baseURL }) => {
  context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'dark',
    baseURL,
  });
  page = await context.newPage();
  requests = [];
  consoleErrors = [];
  pageErrors = [];
  await page.addInitScript(installBlobTracker);
  page.on('request', (request) => requests.push(request));
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  await page.goto('/');
});

test.afterAll(async () => {
  await context?.close();
});

test('first play downloads the model from this site, then speaks with lip-sync, highlighting and progress', async () => {
  test.setTimeout(180_000);
  const appOrigin = originOf(page.url());
  expect(await stageState(page)).toBe('idle');

  await page.locator('#playBtn').click();
  await expect(page.locator('#stageLoader')).toBeVisible();
  expect(await stageState(page)).toBe('loading');
  await expect(page.locator('#statusText')).toHaveText('Loading voice');

  // Sample the loader: progress must climb smoothly (not jump straight to 100%).
  const percents: number[] = [];
  const details = new Set<string>();
  const expectedTotal = 92_364_770; // model + tokenizer + configs
  const started = Date.now();
  while (Date.now() - started < 60_000) {
    const state = await stageState(page);
    if (state !== 'loading') break;
    const text = await page.locator('#loaderPercent').textContent();
    const percent = Number.parseInt((text ?? '0').replace('%', ''), 10);
    if (!Number.isNaN(percent) && percents[percents.length - 1] !== percent) percents.push(percent);
    const detail = (await page.locator('#loaderDetail').textContent()) ?? '';
    if (detail.startsWith('Downloading')) {
      const match = detail.match(/Downloading (\d+) of (\d+) MB/);
      if (match) {
        expect(Math.abs(Number(match[2]) - 88)).toBeLessThanOrEqual(1);
      }
      details.add(detail.replace(/\d+/g, '#'));
    }
    await page.waitForTimeout(50);
  }
  expect(new Set(percents).size, `observed progress values: ${percents.join(', ')}`).toBeGreaterThanOrEqual(3);
  expect([...percents].sort((a, b) => a - b)).toEqual(percents);
  expect(percents.some((p) => p > 0 && p < 95)).toBe(true);
  expect(details.size).toBeGreaterThanOrEqual(1);
  expect(percents[percents.length - 1]).toBeLessThanOrEqual(100);

  // Loader closes once generation starts.
  await waitForState(page, 'generating', 30_000);
  await expect(page.locator('#stageLoader')).toBeHidden();
  expect(await stageState(page)).not.toBe('loading');

  await waitForPlaying(page, 120_000);
  await expect(page.locator('#statusText')).toHaveText('Speaking');

  // High-frequency sampler: audio clock, word highlight, lip-sync, progress.
  const samples = await page.evaluate(async () => {
    interface Sample {
      t: number;
      audioTime: number;
      paused: boolean;
      width: number;
      elapsed: string;
      word: string | null;
      wordChunk: string | null;
      activeChunk: string | null;
      mouth: string;
      cavityRy: string | null;
      head: string;
    }
    const out: Sample[] = [];
    const audio = document.getElementById('voxaraAudio') as HTMLAudioElement;
    const fill = document.getElementById('progressFill') as HTMLElement;
    const elapsed = document.getElementById('timeElapsed') as HTMLElement;
    const mirror = document.getElementById('highlightLayer') as HTMLElement;
    const start = performance.now();
    await new Promise<void>((resolve) => {
      const tick = (): void => {
        const word = mirror.querySelector('.hl-word.is-active-word');
        const chunk = mirror.querySelector('.hl-chunk.is-active-chunk');
        const mouth = document.querySelector('#avatarMount .rig-mouth');
        const cavity = document.querySelector('#avatarMount .m-cavity');
        const head = document.querySelector('#avatarMount .rig-head');
        out.push({
          t: performance.now() - start,
          audioTime: audio.currentTime,
          paused: audio.paused,
          width: Number.parseFloat(fill.style.width) || 0,
          elapsed: elapsed.textContent ?? '',
          word: word ? word.textContent : null,
          wordChunk: word ? (word as HTMLElement).dataset.chunk ?? null : null,
          activeChunk: chunk ? (chunk as HTMLElement).dataset.chunk ?? null : null,
          mouth: mouth ? getComputedStyle(mouth).transform : '',
          cavityRy: cavity ? cavity.getAttribute('ry') : null,
          head: head ? getComputedStyle(head).transform : '',
        });
        // Sample by the audio clock rather than wall time so the window stays
        // inside the first sentence even when software rendering lowers the
        // frame rate (headless CI) and the next chunk is still synthesizing.
        if (audio.paused || audio.currentTime >= 1.7 || performance.now() - start >= 2500) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    return out;
  });
  // Headless software WASM under parallel worker load can drop to ~6 fps, so
  // the floor is kept low; the audio-clock coverage and shape checks below are
  // what actually prove playback, highlighting and lip-sync are advancing.
  expect(samples.length, 'animation frames sampled during the first sentence').toBeGreaterThanOrEqual(6);
  expect(samples[samples.length - 1].audioTime, 'sampling should cover most of the sentence').toBeGreaterThan(1.2);

  const words = samples.map((s) => s.word).filter((w): w is string => Boolean(w));
  const uniqueWords = [...new Set(words)];
  expect(uniqueWords.length, `highlighted words: ${uniqueWords.join(' ')}`).toBeGreaterThanOrEqual(3);
  expect(uniqueWords[0]).toBe('Hello,');
  expect(words.every((w) => FIRST_SENTENCE.includes(w) || SECOND_SENTENCE.includes(w))).toBe(true);
  expect(samples.every((s) => s.paused === false)).toBe(true);
  expect(samples.every((s) => s.activeChunk === '0' || s.activeChunk === '1')).toBe(true);
  expect(samples.some((s) => s.activeChunk === '0')).toBe(true);

  // Audio clock advances, progress bar grows, elapsed time appears.
  expect(samples[samples.length - 1].audioTime).toBeGreaterThan(samples[0].audioTime + 0.5);
  expect(samples[samples.length - 1].width).toBeGreaterThan(samples[0].width);
  expect(samples[samples.length - 1].width).toBeGreaterThan(0.5);
  expect(samples.some((s) => s.elapsed !== '0:00')).toBe(true);

  // Lip-sync: mouth shape and cavity height animate with the speech envelope.
  const mouthShapes = new Set(samples.map((s) => s.mouth));
  const cavityHeights = new Set(samples.map((s) => s.cavityRy));
  const headPoses = new Set(samples.map((s) => s.head));
  expect(mouthShapes.size, 'mouth should change shape while speaking').toBeGreaterThanOrEqual(3);
  expect(cavityHeights.size, 'mouth cavity should open and close').toBeGreaterThanOrEqual(3);
  expect(headPoses.size, 'head should sway subtly').toBeGreaterThanOrEqual(2);

  // Audio element state.
  const audio = await audioSnapshot(page);
  expect(audio.hasSrc).toBe(true);
  expect(audio.src.startsWith('blob:')).toBe(true);
  expect(audio.paused).toBe(false);
  expect(audio.duration).toBeGreaterThan(1);
  expect(audio.duration).toBeLessThan(6);
  expect(audio.playbackRate).toBe(1);
  expect(audio.volume).toBeCloseTo(0.8, 2);

  // UI mirrors the session.
  await expect(page.locator('#stageCaption')).toHaveText(FIRST_SENTENCE);
  await expect(page.locator('#chunkStatus')).toHaveText(/Sentence [12] of 5/);
  await expect(page.locator('#timeTotal')).toHaveText('0:20');
  expect(await page.locator('#highlightLayer').textContent()).toBe(await page.locator('#scriptInput').inputValue());
  expect(await buttonStates(page)).toMatchObject({ playBtn: true, pauseBtn: false, stopBtn: false, restartBtn: false });
  await expect(page.locator('#stageError')).toBeHidden();

  // Network: only same-origin requests, model/runtime fetched from our own copy.
  const httpRequests = requests.map((r) => r.url()).filter((url) => /^https?:/i.test(url));
  const external = httpRequests.filter((url) => originOf(url) !== appOrigin);
  expect(external, 'runtime must not contact third-party hosts').toEqual([]);
  expect(httpRequests.some((url) => url.endsWith('/voxara/models/kokoro/onnx/model_quantized.onnx'))).toBe(true);
  expect(httpRequests.some((url) => url.endsWith('/voxara/models/kokoro/voices/af_heart.bin'))).toBe(true);
  expect(httpRequests.some((url) => url.endsWith('/voxara/ort/ort-wasm-simd-threaded.jsep.wasm'))).toBe(true);
  expect(httpRequests.some((url) => url.includes('huggingface.co'))).toBe(false);
  expect(requests.some((r) => r.url().includes('/voxara/assets/ort-wasm-'))).toBe(false);

  // The model is now in the browser Cache API for instant-ish repeat visits.
  const cached = await page.evaluate(async () => {
    const keys = await caches.keys();
    const out: Record<string, string[]> = {};
    for (const key of keys) {
      const cache = await caches.open(key);
      out[key] = (await cache.keys()).map((request) => new URL(request.url).pathname);
    }
    return out;
  });
  expect(cached['transformers-cache']).toContain('/voxara/models/kokoro/onnx/model_quantized.onnx');
  expect(expectedTotal).toBeGreaterThan(90_000_000);

  // No runtime errors or CSP violations (fonts, workers, wasm all allowed).
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
  // Keep TypeScript aware that details set was meaningfully inspected.
  expect(details.size).toBeGreaterThanOrEqual(1);
});

test('pause freezes playback and resume continues; Ctrl+Enter toggles', async () => {
  test.setTimeout(240_000);
  // Use one deliberately long sentence so the whole pause/resume sequence fits
  // inside a single chunk even when software synthesis is slow to prefetch.
  if ((await stageState(page)) !== 'idle') {
    await page.locator('#stopBtn').click();
    await waitForState(page, 'idle', 2000);
  }
  const longSentence =
    'Pausing and resuming with keyboard and pointer controls should feel instant, so this deliberately long sentence gives every transport button plenty of time to be checked without the voice stopping on its own.';
  await setScript(page, longSentence);
  await blurActive(page);
  await page.locator('#playBtn').click();
  await waitForPlaying(page, 120_000);
  await expect(page.locator('#chunkStatus')).toHaveText('Sentence 1 of 1');
  await expect(page.locator('#timeTotal')).not.toHaveText('0:00');

  await page.locator('#pauseBtn').click();
  await waitForState(page, 'paused', 2000);
  await expect(page.locator('#statusText')).toHaveText('Paused');
  await expect(page.locator('#chunkStatus')).toHaveText('Paused · sentence 1 of 1');
  await expect(page.locator('#pauseBtn')).toBeDisabled();
  await expect(page.locator('#resumeBtn')).toBeEnabled();
  await expect(page.locator('#resumeBtn')).toHaveClass(/is-primary/);
  await expect(page.locator('#pauseBtn')).not.toHaveClass(/is-primary/);
  await expect(page.locator('#stage')).toHaveAttribute('data-speaking', 'false');

  const p1 = await audioSnapshot(page);
  expect(p1.paused).toBe(true);
  await page.waitForTimeout(650);
  const p2 = await audioSnapshot(page);
  expect(p2.paused).toBe(true);
  expect(p2.currentTime).toBeCloseTo(p1.currentTime, 3);
  // Idle animations don't stop, but the mouth closes while paused.
  const mouthWhilePaused = await page.evaluate(() => {
    const mouth = document.querySelector('#avatarMount .rig-mouth');
    return mouth ? getComputedStyle(mouth).transform : '';
  });
  expect(mouthWhilePaused).toMatch(/^matrix\(1, 0, 0, 1,/);

  await page.locator('#resumeBtn').click();
  await waitForState(page, 'playing', 2000);
  await expect(page.locator('#statusText')).toHaveText('Speaking');
  await expect(page.locator('#pauseBtn')).toBeEnabled();
  await expect(page.locator('#resumeBtn')).toBeDisabled();
  await page.waitForTimeout(250);
  const p3 = await audioSnapshot(page);
  expect(p3.paused).toBe(false);

  // Keyboard: Ctrl+Enter pauses, then resumes.
  await blurActive(page);
  await page.keyboard.press('Control+Enter');
  await waitForState(page, 'paused', 2000);
  await expect(page.locator('#statusText')).toHaveText('Paused');
  await blurActive(page);
  await page.keyboard.press('Control+Enter');
  await waitForState(page, 'playing', 2000);
  const p4 = await audioSnapshot(page);
  expect(p4.paused).toBe(false);

  // Escape stops playback, then restore the default script for the next tests.
  await blurActive(page);
  await page.keyboard.press('Escape');
  await waitForState(page, 'idle', 2000);
  await expect(page.locator('#chunkStatus')).toHaveText('Ready when you are');
  await page.locator('.chip[data-sample="welcome"]').click();
  await expect(page.locator('#scriptInput')).toHaveValue(/^Hello, and welcome to Voxara\./);
  await expect(page.locator('#chunkStatus')).toHaveText('Ready when you are');
});

test('speed and volume change live and persist', async () => {
  test.setTimeout(90_000);
  // Start from the top of the default script so the full 20-second runtime is ahead of us.
  const startingState = await stageState(page);
  if (startingState === 'paused') await page.locator('#resumeBtn').click();
  else if (startingState !== 'playing') await page.locator('#playBtn').click();
  await waitForPlaying(page, 60_000);
  await expect(page.locator('#chunkStatus')).toHaveText('Sentence 1 of 5');
  await expect(page.locator('#timeTotal')).toHaveText('0:20');

  await setRange(page, '#speedRange', 1.5);
  await expect(page.locator('#speedValue')).toHaveText('1.5×');
  await expect(page.locator('#timeTotal')).toHaveText('0:13'); // 20 / 1.5
  expect((await audioSnapshot(page)).playbackRate).toBe(1.5);
  expect((await readPrefs(page))?.speed).toBe(1.5);

  await setRange(page, '#speedRange', 0.5);
  await expect(page.locator('#speedValue')).toHaveText('0.5×');
  await expect(page.locator('#timeTotal')).toHaveText('0:40');
  expect((await audioSnapshot(page)).playbackRate).toBe(0.5);

  await setRange(page, '#speedRange', 1.75);
  await expect(page.locator('#speedValue')).toHaveText('1.75×');
  await expect(page.locator('#timeTotal')).toHaveText('0:11');
  expect((await audioSnapshot(page)).playbackRate).toBe(1.75);

  await setRange(page, '#speedRange', 1);
  await expect(page.locator('#speedValue')).toHaveText('1.0×');
  await expect(page.locator('#timeTotal')).toHaveText('0:20');
  expect((await audioSnapshot(page)).playbackRate).toBe(1);

  // Volume applies instantly to the audio element.
  await setRange(page, '#volumeRange', 25);
  await expect(page.locator('#volumeValue')).toHaveText('25%');
  expect((await audioSnapshot(page)).volume).toBeCloseTo(0.25, 2);
  await expect(page.locator('#volumeIcon use')).toHaveAttribute('href', '#i-volume');

  await setRange(page, '#volumeRange', 0);
  await expect(page.locator('#volumeValue')).toHaveText('0%');
  expect((await audioSnapshot(page)).volume).toBe(0);
  await expect(page.locator('#volumeIcon use')).toHaveAttribute('href', '#i-volume-x');

  await setRange(page, '#volumeRange', 80);
  await expect(page.locator('#volumeValue')).toHaveText('80%');
  expect((await audioSnapshot(page)).volume).toBeCloseTo(0.8, 2);
  await expect(page.locator('#volumeIcon use')).toHaveAttribute('href', '#i-volume');
  expect((await readPrefs(page))?.volume).toBe(80);
});

test('restart replays from the first sentence using cached audio', async () => {
  test.setTimeout(90_000);
  await waitForPlaying(page, 60_000);

  const started = Date.now();
  await page.locator('#restartBtn').click();
  await page.waitForFunction(
    () =>
      document.getElementById('stageCard')?.dataset.state === 'playing' &&
      document.getElementById('stageCaption')?.textContent === 'Hello, and welcome to Voxara.' &&
      document.getElementById('chunkStatus')?.textContent === 'Sentence 1 of 5',
    null,
    { timeout: 15_000 },
  );
  const elapsed = Date.now() - started;
  expect(elapsed, 'restart should reuse the cached first sentence').toBeLessThan(5000);

  const audio = await audioSnapshot(page);
  expect(audio.paused).toBe(false);
  expect(audio.currentTime).toBeLessThan(1.3);
  await expect(page.locator('#highlightLayer .hl-chunk.is-active-chunk')).toHaveAttribute('data-chunk', '0');
  const width = await page.locator('#progressFill').evaluate((el) => Number.parseFloat((el as HTMLElement).style.width));
  expect(width).toBeLessThan(40);
});

test('voice change applies from the very next sentence', async () => {
  test.setTimeout(120_000);
  // Restart so the next sentence is guaranteed to be synthesized after the change.
  await waitForPlaying(page, 60_000);
  await page.locator('#restartBtn').click();
  await page.waitForFunction(
    () =>
      document.getElementById('stageCard')?.dataset.state === 'playing' &&
      document.getElementById('chunkStatus')?.textContent === 'Sentence 1 of 5',
    null,
    { timeout: 15_000 },
  );

  await selectVoice(page, 'af_bella');
  await expect(page.locator('#voiceNameBadge')).toHaveText('Bella · US');
  await expect(page.locator('#toast')).toBeVisible();
  await expect(page.locator('#toastText')).toHaveText('Bella takes over from the next sentence.');
  expect((await readPrefs(page))?.voice).toBe('af_bella');
  // Playback of the current sentence is not interrupted.
  expect(await stageState(page)).toBe('playing');

  await expect
    .poll(() => requests.some((r) => r.url().endsWith('/voxara/models/kokoro/voices/af_bella.bin')), { timeout: 60_000 })
    .toBe(true);

  await expect
    .poll(
      () =>
        page.evaluate(() => ({
          caption: document.getElementById('stageCaption')?.textContent,
          chunk: document.getElementById('chunkStatus')?.textContent,
        })),
      { timeout: 60_000 },
    )
    .toEqual({ caption: SECOND_SENTENCE, chunk: 'Sentence 2 of 5' });
  await expect(page.locator('#highlightLayer .hl-chunk.is-active-chunk')).toHaveAttribute('data-chunk', '1');
  expect((await audioSnapshot(page)).paused).toBe(false);
  // Still same-origin only.
  expect(requests.map((r) => r.url()).filter((url) => /^https?:/i.test(url) && originOf(url) !== originOf(page.url()))).toEqual([]);
});

test('stop cancels playback, clears highlights and releases every audio buffer', async () => {
  test.setTimeout(60_000);
  await waitForPlaying(page, 60_000);
  await page.locator('#stopBtn').click();
  await waitForState(page, 'idle', 2000);

  await expect(page.locator('#statusText')).toHaveText('Ready');
  await expect(page.locator('#chunkStatus')).toHaveText('Ready when you are');
  await expect(page.locator('#stageCaption')).toHaveText('Press play and Nova will bring your words to life.');
  await expect(page.locator('#timeElapsed')).toHaveText('0:00');
  await expect(page.locator('#progressFill')).toHaveAttribute('style', /width:\s*0(\.0)?%/);
  await expect(page.locator('#highlightLayer .hl-word')).toHaveCount(0);
  await expect(page.locator('#highlightLayer .hl-chunk')).toHaveCount(0);
  await expect(page.locator('#stage')).toHaveAttribute('data-speaking', 'false');
  expect(await buttonStates(page)).toEqual({ playBtn: false, pauseBtn: true, resumeBtn: true, stopBtn: true, restartBtn: true });

  const audio = await audioSnapshot(page);
  expect(audio.hasSrc).toBe(false);
  expect(audio.paused).toBe(true);
  await expect.poll(async () => (await blobStats(page)).live).toBe(0);
  const stats = await blobStats(page);
  expect(stats.created).toBeGreaterThanOrEqual(2);
  expect(stats.revoked).toBe(stats.created);
});

test('a second play skips the loader, finishes naturally and can be stopped with Escape', async () => {
  test.setTimeout(150_000);
  const first = 'Voxara turns any text into speech right inside your browser.';
  const second = 'Nothing you type ever leaves this device.';
  await setScript(page, `${first} ${second}`);
  await expect(page.locator('#wordCount')).toHaveText('17');
  await expect(page.locator('.chip.is-active')).toHaveCount(0);
  const before = await blobStats(page);

  await page.locator('#playBtn').click();
  // The model is already in memory: straight to "generating", never the loader.
  await waitForState(page, 'generating', 2000);
  await expect(page.locator('#stageLoader')).toBeHidden();
  await expect(page.locator('#statusText')).toHaveText('Composing');

  await waitForPlaying(page, 60_000);
  await expect(page.locator('#stageCaption')).toHaveText(first);
  await expect(page.locator('#chunkStatus')).toHaveText('Sentence 1 of 2');
  expect((await audioSnapshot(page)).paused).toBe(false);

  // Second sentence is synthesized and played.
  await expect
    .poll(() => page.locator('#chunkStatus').textContent(), { timeout: 60_000 })
    .toBe('Sentence 2 of 2');
  await expect(page.locator('#stageCaption')).toHaveText(second);
  await expect.poll(async () => (await blobStats(page)).created - before.created, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);

  // Natural finish returns to idle with a helpful message and no leaks.
  await waitForState(page, 'idle', 90_000);
  await expect(page.locator('#chunkStatus')).toHaveText('Finished — press Play to hear it again');
  await expect(page.locator('#statusText')).toHaveText('Ready');
  await expect(page.locator('#highlightLayer .hl-chunk')).toHaveCount(0);
  await expect(page.locator('#playBtn')).toBeEnabled();
  const audio = await audioSnapshot(page);
  expect(audio.hasSrc).toBe(false);
  await expect.poll(async () => (await blobStats(page)).live).toBe(0);
  const after = await blobStats(page);
  expect(after.created - before.created).toBe(2);

  // Play again, then stop with Escape.
  await page.locator('#playBtn').click();
  await waitForState(page, 'generating', 2000);
  await expect(page.locator('#stageLoader')).toBeHidden();
  await waitForPlaying(page, 60_000);
  await blurActive(page);
  await page.keyboard.press('Escape');
  await waitForState(page, 'idle', 2000);
  await expect(page.locator('#chunkStatus')).toHaveText('Ready when you are');
  await expect.poll(async () => (await blobStats(page)).live).toBe(0);
});

test('long script: segmented sentences advance, highlight auto-scrolls, old audio is evicted, Stop releases everything', async () => {
  // Software WebAssembly synthesis in headless CI is slower than real time, so
  // reaching sentence 8 of 14 can take several minutes. Real hardware is far faster.
  test.setTimeout(480_000);
  const sentences: string[] = [];
  const sentenceCount = 14;
  for (let n = 1; n <= sentenceCount; n++) {
    sentences.push(
      `Part ${n}: readers stay focused on every line because the spoken words are highlighted in the editor and the page scrolls along with the voice while the avatar keeps speaking clearly.`,
    );
  }
  const script = sentences.join(' ');
  await setScript(page, script);
  const before = await blobStats(page);
  await expect(page.locator('#wordCount')).toHaveText(String(sentenceCount * 31));

  await page.locator('#playBtn').click();
  await waitForPlaying(page, 60_000);
  await expect(page.locator('#chunkStatus')).toHaveText(`Sentence 1 of ${sentenceCount}`);
  await expect(page.locator('#stageCaption')).toHaveText(sentences[0]);
  // The document is longer than the editor: the viewport starts at the top.
  expect(await page.locator('#scriptInput').evaluate((el) => (el as HTMLTextAreaElement).scrollTop)).toBe(0);

  // Let playback advance to sentence 8 and keep going until the highlight has
  // had to scroll the editor (the first words of sentence 8 are still visible
  // without scrolling, so the scroll begins a few words into that sentence).
  await expect
    .poll(
      () =>
        page.evaluate((count) => {
          const text = document.getElementById('chunkStatus')?.textContent ?? '';
          const match = text.match(new RegExp(`^Sentence (\\d+) of ${count}$`));
          const sentence = match ? Number(match[1]) : 0;
          const ta = document.getElementById('scriptInput') as HTMLTextAreaElement;
          return sentence >= 8 && ta.scrollTop > 0;
        }, sentenceCount),
      { timeout: 420_000, intervals: [250, 400, 500] },
    )
    .toBe(true);
  await page.waitForTimeout(350);

  const view = await page.evaluate(() => {
    const ta = document.getElementById('scriptInput') as HTMLTextAreaElement;
    const mirror = document.getElementById('highlightLayer') as HTMLElement;
    const activeChunk = mirror.querySelector('.hl-chunk.is-active-chunk') as HTMLElement | null;
    const activeWord = mirror.querySelector('.hl-word.is-active-word') as HTMLElement | null;
    const wordRect = activeWord ? activeWord.getBoundingClientRect() : null;
    const shellRect = (document.getElementById('editorShell') as HTMLElement).getBoundingClientRect();
    return {
      scrollTop: ta.scrollTop,
      mirrorScrollTop: mirror.scrollTop,
      maxScroll: ta.scrollHeight - ta.clientHeight,
      scrollHeight: ta.scrollHeight,
      clientHeight: ta.clientHeight,
      mirrorTextMatches: mirror.textContent === ta.value,
      activeChunk: activeChunk ? Number(activeChunk.dataset.chunk) : -1,
      activeWord: activeWord ? activeWord.textContent : null,
      wordVisible: wordRect ? wordRect.top >= shellRect.top - 2 && wordRect.bottom <= shellRect.bottom + 2 : false,
      fill: Number.parseFloat((document.getElementById('progressFill') as HTMLElement).style.width) || 0,
      chunkStatus: document.getElementById('chunkStatus')?.textContent,
      wordCount: document.getElementById('highlightLayer')?.querySelectorAll('.hl-word').length ?? 0,
    };
  });
  expect(view.scrollHeight).toBeGreaterThan(view.clientHeight + 100);
  expect(view.mirrorTextMatches).toBe(true);
  expect(view.wordCount).toBeGreaterThan(250);
  expect(view.scrollTop).toBeGreaterThan(0);
  expect(view.mirrorScrollTop).toBeCloseTo(view.scrollTop, 0);
  expect(view.activeChunk).toBeGreaterThanOrEqual(7);
  expect(view.activeWord).toBeTruthy();
  expect(view.wordVisible, `active word "${view.activeWord}" should be kept inside the editor viewport`).toBe(true);
  expect(view.fill).toBeGreaterThan(10);

  // Prefetch + eviction: at least 8 sentences were produced, older ones already freed.
  const mid = await blobStats(page);
  expect(mid.created - before.created).toBeGreaterThanOrEqual(8);
  expect(mid.revoked - before.revoked).toBeGreaterThanOrEqual(4);
  expect(mid.live).toBeLessThanOrEqual(5);
  expect(mid.live).toBeGreaterThanOrEqual(1);

  await page.locator('#stopBtn').click();
  await waitForState(page, 'idle', 2000);
  await expect(page.locator('#highlightLayer .hl-chunk')).toHaveCount(0);
  await expect.poll(async () => (await blobStats(page)).live).toBe(0);
  await expect(page.locator('#timeElapsed')).toHaveText('0:00');
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
