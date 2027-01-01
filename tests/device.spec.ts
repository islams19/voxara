import { test, expect, type Page } from '@playwright/test';
import { FAKE_VOICES, installFakeSpeech } from './fake-speech';
import {
  buttonStates,
  readPrefs,
  selectEngine,
  setRange,
  setScript,
  waitForState,
} from './helpers';

async function activeWord(page: Page): Promise<string | null> {
  const loc = page.locator('#highlightLayer .hl-word.is-active-word');
  if ((await loc.count()) === 0) return null;
  return loc.first().textContent();
}

async function spoken(page: Page) {
  return page.evaluate(() => {
    const fake = (window as unknown as { __fakeSpeech: { spoken: Array<{ text: string; voiceName: string | null; lang: string; rate: number; volume: number }> } }).__fakeSpeech;
    return fake.spoken;
  });
}

async function fakeState(page: Page) {
  return page.evaluate(() => {
    const fake = (window as unknown as { __fakeSpeech: { cancels: number; paused: boolean; playing: boolean; failNext: string | null } }).__fakeSpeech;
    return { cancels: fake.cancels, paused: fake.paused, playing: fake.playing, failNext: fake.failNext };
  });
}

async function setFailNext(page: Page, code: string): Promise<void> {
  await page.evaluate((c) => {
    (window as unknown as { __fakeSpeech: { failNext: string | null } }).__fakeSpeech.failNext = c;
  }, code);
}

test.describe('Device voices (Web Speech API, stubbed engine)', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(installFakeSpeech, { voices: FAKE_VOICES, charMs: 28 });
    await page.goto('/');
  });

  test('lists, sorts and remembers installed voices', async ({ page }) => {
    await selectEngine(page, 'device');
    const select = page.locator('#deviceVoiceSelect');
    await expect(select).toBeEnabled();
    const options = await select.locator('option').allTextContents();
    expect(options).toEqual([
      'Fake English UK (en-GB)',
      'Fake English US (en-US)',
      'Cloud English (en-US) · network',
      'Fake Hindi (hi-IN)',
    ]);
    await expect(page.locator('#deviceEmpty')).toBeHidden();
    await expect(select).toHaveValue('Fake English UK||Fake English UK||en-GB');
    await expect(page.locator('#voiceNameBadge')).toHaveText('Fake English UK');

    await select.selectOption({ label: 'Cloud English (en-US) · network' });
    await expect(page.locator('#voiceNameBadge')).toHaveText('Cloud English');
    expect((await readPrefs(page))?.deviceVoice).toBe('Cloud English||Cloud English||en-US');
    expect((await readPrefs(page))?.engine).toBe('device');

    await page.reload();
    await expect(page.locator('#engineBadgeText')).toHaveText('Device voices · system');
    await expect(page.locator('#deviceVoiceSelect')).toHaveValue('Cloud English||Cloud English||en-US');
    await expect(page.locator('#voiceNameBadge')).toHaveText('Cloud English');
  });

  test('plays with word boundaries, then pauses, resumes, restarts and stops', async ({ page }) => {
    await selectEngine(page, 'device');
    const first =
      'First sentence has several interesting words to highlight for you while the device voice keeps talking.';
    const second = 'Second sentence keeps going after the first one ends.';
    await setScript(page, `${first} ${second}`);

    await page.locator('#playBtn').click();
    await waitForState(page, 'playing', 5000);
    await expect(page.locator('#statusText')).toHaveText('Speaking · device');
    await expect(page.locator('#stageCaption')).toHaveText(first);
    await expect(page.locator('#chunkStatus')).toHaveText('Sentence 1 of 2');
    await expect(page.locator('#highlightLayer .hl-chunk.is-active-chunk')).toHaveAttribute('data-chunk', '0');

    let spokenList = await spoken(page);
    expect(spokenList).toHaveLength(1);
    expect(spokenList[0]).toMatchObject({ text: first, voiceName: 'Fake English UK', lang: 'en-GB', rate: 1, volume: 0.8 });

    // Boundary events + timer drive the word highlight through the sentence.
    // Read the active chunk and word atomically so a race at a sentence boundary
    // can never attribute a word from the next sentence to this one.
    const words = new Set<string>();
    for (let i = 0; i < 8; i++) {
      const snapshot = await page.evaluate(() => {
        const chunk = document.querySelector('#highlightLayer .hl-chunk.is-active-chunk');
        const word = document.querySelector('#highlightLayer .hl-word.is-active-word');
        return {
          chunk: chunk ? (chunk as HTMLElement).dataset.chunk ?? null : null,
          word: word ? word.textContent : null,
        };
      });
      if (snapshot.chunk !== '0') break;
      if (snapshot.word) words.add(snapshot.word);
      await page.waitForTimeout(35);
    }
    expect(words.size).toBeGreaterThanOrEqual(3);
    expect([...words].every((word) => first.includes(word))).toBe(true);
    expect((await page.locator('#progressFill').evaluate((el) => Number.parseFloat((el as HTMLElement).style.width)))).toBeGreaterThan(0);

    // Pause freezes the synthetic engine and the highlight.
    await page.locator('#pauseBtn').click();
    await waitForState(page, 'paused', 2000);
    await expect(page.locator('#statusText')).toHaveText('Paused');
    await expect(page.locator('#chunkStatus')).toHaveText('Paused · sentence 1 of 2');
    expect((await fakeState(page)).paused).toBe(true);
    const frozenWord = await activeWord(page);
    const frozenElapsed = await page.locator('#timeElapsed').textContent();
    await page.waitForTimeout(500);
    expect(await activeWord(page)).toBe(frozenWord);
    await expect(page.locator('#timeElapsed')).toHaveText(frozenElapsed ?? '');
    expect(await buttonStates(page)).toMatchObject({ pauseBtn: true, resumeBtn: false, stopBtn: false, restartBtn: false });

    // Resume continues.
    await page.locator('#resumeBtn').click();
    await waitForState(page, 'playing', 2000);
    expect((await fakeState(page)).paused).toBe(false);
    await page.waitForTimeout(350);
    expect(await activeWord(page)).not.toBe(frozenWord);

    // Restart cancels the current utterance and starts from sentence one again.
    const beforeRestart = await fakeState(page);
    await page.locator('#restartBtn').click();
    // 'generating' for device voices can be a sub-frame state before onstart,
    // so wait for the playing state that follows the synchronous restart.
    await waitForState(page, 'playing', 5000);
    const afterRestart = await fakeState(page);
    expect(afterRestart.cancels).toBeGreaterThan(beforeRestart.cancels);
    await expect(page.locator('#stageCaption')).toHaveText(first);
    await expect(page.locator('#chunkStatus')).toHaveText('Sentence 1 of 2');
    spokenList = await spoken(page);
    expect(spokenList[spokenList.length - 1].text).toBe(first);

    // Stop cancels, clears the editor highlight and returns to idle.
    await page.locator('#stopBtn').click();
    await waitForState(page, 'idle', 2000);
    await expect(page.locator('#statusText')).toHaveText('Ready');
    await expect(page.locator('#chunkStatus')).toHaveText('Ready when you are');
    await expect(page.locator('#stageCaption')).toContainText('Press play and Nova will bring your words to life.');
    await expect(page.locator('#highlightLayer .hl-chunk')).toHaveCount(0);
    await expect(page.locator('#highlightLayer .hl-word')).toHaveCount(0);
    await expect(page.locator('#progressFill')).toHaveAttribute('style', /width:\s*0(\.0)?%/);
    const stopped = await fakeState(page);
    expect(stopped.playing).toBe(false);
    expect(stopped.cancels).toBeGreaterThan(afterRestart.cancels);
    expect(await buttonStates(page)).toEqual({ playBtn: false, pauseBtn: true, resumeBtn: true, stopBtn: true, restartBtn: true });
  });

  test('applies speed, volume and voice changes, then finishes naturally', async ({ page }) => {
    await selectEngine(page, 'device');
    await setRange(page, '#speedRange', 1.5);
    await setRange(page, '#volumeRange', 40);
    const first = 'Alpha sentence is long enough to stand all by itself today.';
    const second = 'Beta sentence is also long enough to stand all by itself.';
    await setScript(page, `${first} ${second}`);

    await page.locator('#playBtn').click();
    await waitForState(page, 'playing', 5000);
    let list = await spoken(page);
    expect(list[0]).toMatchObject({ text: first, rate: 1.5, volume: 0.4, voiceName: 'Fake English UK' });

    // Changes made mid-sentence apply to the next sentence.
    await page.locator('#deviceVoiceSelect').selectOption({ label: 'Fake Hindi (hi-IN)' });
    await expect(page.locator('#voiceNameBadge')).toHaveText('Fake Hindi');
    await setRange(page, '#speedRange', 0.75);
    await setRange(page, '#volumeRange', 60);

    await page.waitForFunction(
      () => document.getElementById('chunkStatus')?.textContent === 'Sentence 2 of 2',
      null,
      { timeout: 10_000 },
    );
    await expect(page.locator('#stageCaption')).toHaveText(second);

    // Shorten the remaining tail so the natural finish arrives quickly.
    await waitForState(page, 'idle', 15_000);
    await expect(page.locator('#chunkStatus')).toHaveText('Finished — press Play to hear it again');
    await expect(page.locator('#statusText')).toHaveText('Ready');
    await expect(page.locator('#highlightLayer .hl-chunk')).toHaveCount(0);
    await expect(page.locator('#playBtn')).toBeEnabled();

    list = await spoken(page);
    expect(list).toHaveLength(2);
    expect(list[1]).toMatchObject({ text: second, rate: 0.75, volume: 0.6, voiceName: 'Fake Hindi', lang: 'hi-IN' });
    expect((await fakeState(page)).playing).toBe(false);
  });

  test('surfaces engine errors and recovers through Try again', async ({ page }) => {
    await selectEngine(page, 'device');
    await setScript(page, 'This sentence will fail on the very first attempt.');

    await setFailNext(page, 'not-allowed');
    await page.locator('#playBtn').click();
    await waitForState(page, 'error', 5000);
    await expect(page.locator('#stageError')).toBeVisible();
    await expect(page.locator('#stageError h2')).toHaveText('Device voice couldn’t speak');
    await expect(page.locator('#stageErrorDetail')).toContainText('blocked speech playback');
    await expect(page.locator('#fallbackBtn')).toBeHidden();
    await expect(page.locator('#statusText')).toHaveText('Needs attention');
    await expect(page.locator('#retryBtn')).toBeVisible();
    expect(await buttonStates(page)).toMatchObject({ playBtn: true, pauseBtn: true, resumeBtn: true, stopBtn: false, restartBtn: true });

    await page.locator('#retryBtn').click();
    await waitForState(page, 'playing', 5000);
    await expect(page.locator('#stageError')).toBeHidden();
    await waitForState(page, 'idle', 10_000);
    await expect(page.locator('#chunkStatus')).toHaveText('Finished — press Play to hear it again');
  });

  test('warns about non-Latin scripts but still speaks them', async ({ page }) => {
    await selectEngine(page, 'device');
    await page.locator('#deviceVoiceSelect').selectOption({ label: 'Fake Hindi (hi-IN)' });
    const hindi = 'नमस्ते दोस्तों, यह वोक्सारा का परीक्षण है।';
    await setScript(page, hindi);
    await page.locator('#playBtn').click();
    await waitForState(page, 'playing', 5000);
    await expect(page.locator('#toast')).toBeVisible();
    await expect(page.locator('#toast')).toHaveClass(/is-info/);
    await expect(page.locator('#toastText')).toContainText('doesn’t appear to use Latin letters');
    const list = await spoken(page);
    expect(list[0]).toMatchObject({ text: hindi, voiceName: 'Fake Hindi', lang: 'hi-IN' });
    await waitForState(page, 'idle', 15_000);
  });
});

test.describe('Device voices with no installed voices', () => {
  test('explains the missing voices and points to Neural AI', async ({ page }) => {
    await page.addInitScript(installFakeSpeech, { voices: [], charMs: 3 });
    await page.goto('/');
    await selectEngine(page, 'device');
    await expect(page.locator('#deviceEmpty')).toBeVisible({ timeout: 6000 });
    await expect(page.locator('#deviceVoiceSelect')).toBeDisabled();
    await expect(page.locator('#deviceVoiceSelect option')).toHaveText('No voices available');
    await expect(page.locator('#voiceNameBadge')).toHaveText('No device voices');

    await page.locator('#playBtn').click();
    await waitForState(page, 'error', 6000);
    await expect(page.locator('#stageError h2')).toHaveText('No device voices found');
    await expect(page.locator('#stageErrorDetail')).toContainText('Switch back to Neural AI');
    await expect(page.locator('#fallbackBtn')).toBeHidden();

    // Stop dismisses the error and returns to a clean idle state.
    await page.locator('#stopBtn').click();
    await waitForState(page, 'idle', 2000);
    await expect(page.locator('#stageError')).toBeHidden();
  });
});
