import { test, expect, type Page } from '@playwright/test';
import { FAKE_VOICES, installFakeSpeech } from './fake-speech';
import { audioSnapshot, buttonStates, stageState, waitForState } from './helpers';

const MODEL_GLOB = '**/models/kokoro/onnx/model_quantized.onnx';

async function spokenFirst(page: Page) {
  return page.evaluate(() => {
    const fake = (window as unknown as { __fakeSpeech: { spoken: Array<{ text: string; voiceName: string | null }> } }).__fakeSpeech;
    return fake.spoken[0] ?? null;
  });
}

test.describe('Neural engine failure recovery', () => {
  test('model download failure shows recovery options and Try again succeeds once the network is back', async ({ page }) => {
    test.setTimeout(240_000);
    await page.addInitScript(installFakeSpeech, { voices: FAKE_VOICES, charMs: 8 });
    let modelRequests = 0;
    let failModel = true;
    await page.route(MODEL_GLOB, async (route) => {
      modelRequests += 1;
      if (failModel) await route.abort('failed');
      else await route.continue();
    });

    await page.goto('/');
    await page.locator('#playBtn').click();
    await waitForState(page, 'error', 60_000);

    await expect(page.locator('#stageError')).toBeVisible();
    await expect(page.locator('#stageError h2')).toHaveText('Voice engine couldn’t start');
    await expect(page.locator('#stageErrorDetail')).toContainText('neural voice couldn’t be loaded');
    await expect(page.locator('#stageErrorDetail')).toContainText('switch to Device voices');
    await expect(page.locator('#stageLoader')).toBeHidden();
    await expect(page.locator('#retryBtn')).toBeVisible();
    await expect(page.locator('#fallbackBtn')).toBeVisible();
    await expect(page.locator('#statusText')).toHaveText('Needs attention');
    await expect(page.locator('#chunkStatus')).toHaveText('Playback interrupted');
    expect(await buttonStates(page)).toEqual({ playBtn: true, pauseBtn: true, resumeBtn: true, stopBtn: false, restartBtn: true });
    expect(modelRequests).toBeGreaterThanOrEqual(1);

    // Retrying while the network is still failing reports the error again.
    await page.locator('#retryBtn').click();
    await expect
      .poll(async () => {
        // Either still loading the second attempt, or already back in the error state.
        const state = await stageState(page);
        return state === 'error' || state === 'loading' ? state : 'other';
      })
      .not.toBe('other');
    await waitForState(page, 'error', 60_000);
    await expect(page.locator('#stageError')).toBeVisible();
    expect(modelRequests).toBeGreaterThanOrEqual(2);
    await expect(page.locator('#stageErrorDetail')).toContainText('neural voice couldn’t be loaded');

    // Network recovers → Try again downloads the model and plays.
    failModel = false;
    await page.locator('#retryBtn').click();
    await waitForState(page, 'playing', 150_000);
    await expect(page.locator('#stageError')).toBeHidden();
    await expect(page.locator('#stageLoader')).toBeHidden();
    await expect(page.locator('#statusText')).toHaveText('Speaking');
    await expect(page.locator('#stageCaption')).toHaveText('Hello, and welcome to Voxara.');
    const audio = await audioSnapshot(page);
    expect(audio.paused).toBe(false);
    expect(audio.duration).toBeGreaterThan(1);
    expect(audio.src.startsWith('blob:')).toBe(true);

    await page.locator('#stopBtn').click();
    await waitForState(page, 'idle', 2000);
    await expect(page.locator('#chunkStatus')).toHaveText('Ready when you are');
  });

  test('Use device voices switches engines, clears the error and speaks with a system voice', async ({ page }) => {
    test.setTimeout(90_000);
    await page.addInitScript(installFakeSpeech, { voices: FAKE_VOICES, charMs: 8 });
    await page.route(MODEL_GLOB, (route) => route.abort('failed'));

    await page.goto('/');
    await page.locator('#playBtn').click();
    await waitForState(page, 'error', 60_000);
    await expect(page.locator('#fallbackBtn')).toBeVisible();

    await page.locator('#fallbackBtn').click();
    await waitForState(page, 'idle', 3000);
    await expect(page.locator('#stageError')).toBeHidden();
    await expect(page.locator('#engineBadgeText')).toHaveText('Device voices · system');
    await expect(page.locator('#devicePanel')).toBeVisible();
    await expect(page.locator('#voiceGrid')).toBeHidden();
    await expect(page.locator('#toast')).toBeVisible();
    await expect(page.locator('#toast')).toHaveClass(/is-info/);
    await expect(page.locator('#toastText')).toHaveText('Switched to Device voices — press Play to continue.');
    await expect(page.locator('#deviceVoiceSelect')).toBeEnabled();
    await expect(page.locator('#chunkStatus')).toHaveText('Ready when you are');

    // The script was kept and now plays through the device voice.
    await page.locator('#playBtn').click();
    await waitForState(page, 'playing', 5000);
    await expect(page.locator('#statusText')).toHaveText('Speaking · device');
    const first = await spokenFirst(page);
    expect(first).not.toBeNull();
    expect(first!.text).toMatch(/^Hello, and welcome to Voxara\./);
    expect(first!.voiceName).toBe('Fake English UK');

    await page.locator('#stopBtn').click();
    await waitForState(page, 'idle', 2000);

    // Switching back to Neural AI works without reloading the page.
    await page.locator('.engine-option:has(input[value="neural"])').click();
    await expect(page.locator('#engineBadgeText')).toHaveText('Neural AI · on-device');
    await expect(page.locator('#voiceGrid')).toBeVisible();
    await expect(page.locator('.filter-chip[data-filter="all"]')).toHaveAttribute('aria-pressed', 'true');
  });
});
