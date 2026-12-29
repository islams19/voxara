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
