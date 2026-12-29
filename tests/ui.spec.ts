import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {
  expectNoHorizontalOverflow,
  readPrefs,
  selectAvatar,
  selectEngine,
  selectVoice,
  setRange,
  setScript,
  stageState,
  buttonStates,
  parseClock,
} from './helpers';

const PREFS_KEY = 'voxara.prefs.v1';

function watchRequests(page: import('@playwright/test').Page): string[] {
  const urls: string[] = [];
  page.on('request', (request) => urls.push(request.url()));
  return urls;
}

test.describe('Landing state & content', () => {
  test('renders the complete studio in its idle state', async ({ page }) => {
    const requests = watchRequests(page);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });

    await page.goto('/');
    await expect(page).toHaveTitle(/Voxara — Free AI Speaking Avatar/);

    expect(await stageState(page)).toBe('idle');
    await expect(page.locator('#statusText')).toHaveText('Ready');
    await expect(page.locator('#engineBadgeText')).toHaveText('Neural AI · on-device');
    await expect(page.locator('#avatarName')).toHaveText('Nova');
    await expect(page.locator('#avatarRole')).toHaveText('Warm storyteller');
    await expect(page.locator('#voiceNameBadge')).toHaveText('Aria · US');
    await expect(page.locator('#stageCaption')).toContainText('Press play and Nova will bring your words to life.');
    await expect(page.locator('#chunkStatus')).toHaveText('Ready when you are');
    await expect(page.locator('#timeElapsed')).toHaveText('0:00');

    // Transport: only Play is available while idle.
    expect(await buttonStates(page)).toEqual({
      playBtn: false,
      pauseBtn: true,
      resumeBtn: true,
      stopBtn: true,
      restartBtn: true,
    });

    // Pickers are fully populated.
    await expect(page.locator('#avatarPicker input[name="avatar"]')).toHaveCount(4);
    await expect(page.locator('#avatarPicker input:checked')).toHaveValue('nova');
    await expect(page.locator('#voiceGrid input[name="voice"]')).toHaveCount(12);
    await expect(page.locator('#voiceGrid input:checked')).toHaveValue('af_heart');
    await expect(page.locator('.filter-chip')).toHaveCount(3);
    await expect(page.locator('.avatar-thumb svg')).toHaveCount(4);
    await expect(page.locator('#avatarMount svg.rig-avatar')).toHaveCount(1);
    await expect(page.locator('#avatarMount .rig-mouth')).toHaveCount(1);
    await expect(page.locator('#avatarMount .m-cavity')).toHaveCount(1);

    // Default welcome script is prefilled but not stored anywhere.
    const value = await page.locator('#scriptInput').inputValue();
    expect(value.startsWith('Hello, and welcome to Voxara.')).toBe(true);
    expect(value).toContain('give me something worth saying.');
    await expect(page.locator('#wordCount')).toHaveText('49');
    await expect(page.locator('#charCount')).toHaveText('276');
    await expect(page.locator('.chip[data-sample="welcome"]')).toHaveClass(/is-active/);
    expect(await readPrefs(page)).toBeNull();
    expect(await page.evaluate(() => localStorage.length)).toBe(0);

    // Everything loaded from our own origin.
    const origin = new URL(page.url()).origin;
    const external = requests.filter((url) => /^https?:/i.test(url) && new URL(url).origin !== origin);
    expect(external, 'initial load must not call third parties').toEqual([]);
    expect(errors).toEqual([]);
    expect(requests.some((url) => url.includes('/models/') || url.includes('/ort/'))).toBe(false);
  });

  test('production build ships a strict Content-Security-Policy with no violations', async ({ page }) => {
    const consoleMessages: string[] = [];
    page.on('console', (message) => consoleMessages.push(message.text()));
    await page.goto('/');
    const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    expect(csp).toBeTruthy();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).not.toContain("'unsafe-inline'");
    expect(csp).not.toContain("'unsafe-eval'");
    // Inline <script> blocks and inline event-handler attributes would need
    // 'unsafe-inline' and are never used. (Dynamic geometry such as the
    // progress bar is set through the CSSOM, which CSP permits.)
    const markupAudit = await page.evaluate(() => {
      const inlineScripts = document.querySelectorAll('script:not([src])').length;
      let handlerAttrs = 0;
      let javascriptUrls = 0;
      for (const el of Array.from(document.querySelectorAll('*'))) {
        for (const attr of Array.from(el.attributes)) {
          if (/^on/i.test(attr.name)) handlerAttrs += 1;
          if (/^\s*javascript:/i.test(attr.value)) javascriptUrls += 1;
        }
      }
      return { inlineScripts, handlerAttrs, javascriptUrls };
    });
    expect(markupAudit).toEqual({ inlineScripts: 0, handlerAttrs: 0, javascriptUrls: 0 });
    const cspErrors = consoleMessages.filter((text) => /content security policy/i.test(text));
    expect(cspErrors, 'no CSP violations may be logged while loading').toEqual([]);
  });
});

test.describe('Theme', () => {
  test('follows the system preference on first visit and toggles + persists manually', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('#themeToggle')).toHaveAttribute('aria-label', 'Switch to light mode');

    await page.locator('#themeToggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('#themeToggle')).toHaveAttribute('aria-label', 'Switch to dark mode');
    expect((await readPrefs(page))?.theme).toBe('light');

    // Theme color meta follows the active theme.
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#f6f2ea');

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    await page.locator('#themeToggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    // Nothing sensitive is ever written to storage.
    const stored = await page.evaluate((key) => localStorage.getItem(key), PREFS_KEY);
    expect(stored).not.toContain('Hello, and welcome');
    expect(Object.keys(JSON.parse(stored ?? '{}')).sort()).toEqual(
      ['avatar', 'deviceVoice', 'engine', 'filter', 'speed', 'theme', 'voice', 'volume'].sort(),
    );
  });

  test('honours a light system preference', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });
});

test.describe('Avatar & voice selection', () => {
  test('switching avatars updates the stage, caption and saved preference', async ({ page }) => {
    await page.goto('/');

    for (const [id, name, role, voice] of [
      ['atlas', 'Atlas', 'Calm narrator', 'Michael'],
      ['mira', 'Mira', 'Bright presenter', 'Emma'],
      ['kai', 'Kai', 'Energetic host', 'Fenrir'],
    ] as const) {
      await selectAvatar(page, id);
      await expect(page.locator('#avatarName')).toHaveText(name);
      await expect(page.locator('#avatarRole')).toHaveText(role);
      await expect(page.locator('.avatar-option:has(input:checked)')).toContainText(`Pairs with ${voice}`);
      await expect(page.locator('#stageCaption')).toContainText(`Press play and ${name} will bring your words to life.`);
      expect((await readPrefs(page))?.avatar).toBe(id);
      // The rig is re-rendered for the new character.
      const mounted = await page.evaluate(() => document.querySelectorAll('#avatarMount svg.rig-avatar').length);
      expect(mounted).toBe(1);
      const mouthCount = await page.locator('#avatarMount .rig-mouth').count();
      expect(mouthCount).toBe(1);
      await expect(page.locator(`.avatar-option:has(input[value="${id}"]) input`)).toBeChecked();
    }

    // Selection survives a reload.
    await page.reload();
    await expect(page.locator('#avatarName')).toHaveText('Kai');
    await expect(page.locator('#avatarPicker input:checked')).toHaveValue('kai');
  });

  test('voice picker, accent filters and keyboard-friendly radios', async ({ page }) => {
    await page.goto('/');

    await selectVoice(page, 'am_michael');
    await expect(page.locator('#voiceNameBadge')).toHaveText('Michael · US');
    expect((await readPrefs(page))?.voice).toBe('am_michael');

    // Filter to British voices: three cards, and a US selection is replaced.
    await page.locator('.filter-chip[data-filter="uk"]').click();
    await expect(page.locator('#voiceGrid input[name="voice"]')).toHaveCount(3);
    await expect(page.locator('.filter-chip[data-filter="uk"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.filter-chip[data-filter="all"]')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#voiceGrid input:checked')).toHaveValue('bf_emma');
    await expect(page.locator('#voiceNameBadge')).toHaveText('Emma · UK');
    expect((await readPrefs(page))?.filter).toBe('uk');
    expect((await readPrefs(page))?.voice).toBe('bf_emma');

    await page.reload();
    await expect(page.locator('.filter-chip[data-filter="uk"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#voiceGrid input[name="voice"]')).toHaveCount(3);
    await expect(page.locator('#voiceGrid input:checked')).toHaveValue('bf_emma');

    await page.locator('.filter-chip[data-filter="us"]').click();
    await expect(page.locator('#voiceGrid input[name="voice"]')).toHaveCount(9);
    await expect(page.locator('#voiceGrid input:checked')).toHaveValue('af_heart');

    // Keyboard users can operate the radio groups with arrow keys.
    const firstRadio = page.locator('#voiceGrid input[name="voice"]').first();
    await firstRadio.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#voiceGrid input:checked')).toHaveValue('af_bella');
    await expect(page.locator('#voiceNameBadge')).toHaveText('Bella · US');

    await page.locator('.filter-chip[data-filter="all"]').click();
    await expect(page.locator('#voiceGrid input[name="voice"]')).toHaveCount(12);
    await expect(page.locator('.voice-card')).toHaveCount(12);
  });

  test('engine switch swaps the library panel and persists', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#voiceGrid')).toBeVisible();
    await expect(page.locator('#devicePanel')).toBeHidden();

    await selectEngine(page, 'device');
    await expect(page.locator('#devicePanel')).toBeVisible();
    await expect(page.locator('#voiceGrid')).toBeHidden();
    await expect(page.locator('#voiceFilters')).toBeHidden();
    await expect(page.locator('#engineBadgeText')).toHaveText('Device voices · system');
    await expect(page.locator('#voicePanelNote')).toContainText('browser and operating system');
    expect((await readPrefs(page))?.engine).toBe('device');
    // The native select is present whether or not voices are installed.
    await expect(page.locator('#deviceVoiceSelect')).toBeVisible();

    await page.reload();
    await expect(page.locator('#devicePanel')).toBeVisible();
    await expect(page.locator('#engineBadgeText')).toHaveText('Device voices · system');

    await selectEngine(page, 'neural');
    await expect(page.locator('#voiceGrid')).toBeVisible();
    await expect(page.locator('#devicePanel')).toBeHidden();
    await expect(page.locator('#engineBadgeText')).toHaveText('Neural AI · on-device');
    expect((await readPrefs(page))?.engine).toBe('neural');
  });
});

test.describe('Script editor', () => {
  test('empty and unspeakable scripts are rejected with clear, accessible errors', async ({ page }) => {
    await page.goto('/');
    const requests = watchRequests(page);

    await page.locator('#clearBtn').click();
    await expect(page.locator('#scriptInput')).toHaveValue('');
    await expect(page.locator('#wordCount')).toHaveText('0');
    await expect(page.locator('#charCount')).toHaveText('0');
    await expect(page.locator('#estTime')).toHaveText('≈ 0:00 listen');

    await page.locator('#playBtn').click();
    await expect(page.locator('#fieldAlert')).toBeVisible();
    await expect(page.locator('#fieldAlert')).toContainText('Your script is empty');
    await expect(page.locator('#scriptInput')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#editorShell')).toHaveClass(/is-invalid/);
    expect(await stageState(page)).toBe('idle');
    expect(requests.filter((url) => url.includes('/models/'))).toEqual([]);

    // Whitespace only is still empty.
    await setScript(page, '   \n\t  \n ');
    await expect(page.locator('#fieldAlert')).toBeHidden();
    await expect(page.locator('#scriptInput')).not.toHaveAttribute('aria-invalid', 'true');
    await page.locator('#playBtn').click();
    await expect(page.locator('#fieldAlert')).toContainText('Your script is empty');
    expect(await stageState(page)).toBe('idle');

    // Emojis and punctuation cannot be spoken.
    await setScript(page, '🎉🎉 !!! ??? 😀😀 — …');
    await expect(page.locator('#fieldAlert')).toBeHidden();
    await page.locator('#playBtn').click();
    await expect(page.locator('#fieldAlert')).toContainText('No speakable words found');
    await expect(page.locator('#scriptInput')).toHaveAttribute('aria-invalid', 'true');
    expect(await stageState(page)).toBe('idle');

    // Typing clears the error and updates counters live.
    await setScript(page, 'Hello there, Voxara.');
    await expect(page.locator('#fieldAlert')).toBeHidden();
    await expect(page.locator('#wordCount')).toHaveText('3');
    await expect(page.locator('#charCount')).toHaveText('20');
    expect(parseClock((await page.locator('#estTime').textContent())?.replace('≈ ', '').replace(' listen', '') ?? '')).toBeGreaterThan(0);
    expect(requests.filter((url) => url.includes('/models/'))).toEqual([]);
  });

  test('long input is capped at 20,000 characters and counters stay accurate', async ({ page }) => {
    await page.goto('/');
    const chunk = 'Voxara reads long scripts out loud while every word stays on this device. ';
    const huge = chunk.repeat(400); // ~28,800 characters
    await page.locator('#scriptInput').fill(huge);
    const value = await page.locator('#scriptInput').inputValue();
    expect(value.length).toBeLessThanOrEqual(20000);
    expect(value.length).toBeGreaterThan(19000);
    const expectedChars = value.length.toLocaleString('en-US');
    await expect(page.locator('#charCount')).toHaveText(expectedChars);
    const expectedWords = value.trim().split(/\s+/u).length;
    await expect(page.locator('#wordCount')).toHaveText(String(expectedWords));
  });

  test('sample chips load scripts and follow edits', async ({ page }) => {
    await page.goto('/');
    const stories: Record<string, string> = {
      story: 'The lighthouse had been dark',
      article: 'Why do we dream?',
      lesson: 'Today, let',
      welcome: 'Hello, and welcome to Voxara.',
    };
    for (const [id, prefix] of Object.entries(stories)) {
      await page.locator(`.chip[data-sample="${id}"]`).click();
      await expect(page.locator('#scriptInput')).toHaveValue(new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      await expect(page.locator(`.chip[data-sample="${id}"]`)).toHaveClass(/is-active/);
      await expect(page.locator('.chip.is-active')).toHaveCount(1);
    }

    // Loading a fresh sample resets scroll and focuses the editor.
    await expect(page.locator('#scriptInput')).toBeFocused();

    // Any edit removes the "sample" highlight and updates the estimate.
    await page.locator('#scriptInput').press('End');
    await page.locator('#scriptInput').pressSequentially(' Extra words.');
    await expect(page.locator('.chip.is-active')).toHaveCount(0);

    await page.locator('#clearBtn').click();
    await expect(page.locator('#scriptInput')).toHaveValue('');
    await expect(page.locator('.chip.is-active')).toHaveCount(0);
  });

  test('keyboard shortcuts: Ctrl+Enter validates, Escape dismisses transient UI', async ({ page }) => {
    await page.goto('/');
    await page.locator('#scriptInput').fill('   ');
    await page.locator('#scriptInput').focus();
    await page.keyboard.press('Control+Enter');
    await expect(page.locator('#fieldAlert')).toBeVisible();
    await expect(page.locator('#fieldAlert')).toContainText('Your script is empty');
    await expect(page.locator('#toast')).toBeHidden();
    await page.keyboard.press('Escape');
    // Escape does nothing harmful in idle.
    expect(await stageState(page)).toBe('idle');
  });
});

test.describe('Slider controls', () => {
  test('speed and volume sliders update outputs, ARIA text and preferences', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#speedValue')).toHaveText('1.0×');
    await expect(page.locator('#volumeValue')).toHaveText('80%');

    await setRange(page, '#speedRange', 1.5);
    await expect(page.locator('#speedValue')).toHaveText('1.5×');
    await expect(page.locator('#speedRange')).toHaveAttribute('aria-valuetext', '1.5 times speed');
    expect((await readPrefs(page))?.speed).toBe(1.5);
    // The idle time estimate shrinks as speed rises.
    const fastEstimate = await page.locator('#timeTotal').textContent();
    await setRange(page, '#speedRange', 0.5);
    await expect(page.locator('#speedValue')).toHaveText('0.5×');
    const slowEstimate = await page.locator('#timeTotal').textContent();
    expect(parseClock(slowEstimate ?? '')).toBeGreaterThan(parseClock(fastEstimate ?? '') * 2);
    await setRange(page, '#speedRange', 1.75);
    await expect(page.locator('#speedValue')).toHaveText('1.75×');
    expect((await readPrefs(page))?.speed).toBe(1.75);

    await setRange(page, '#volumeRange', 35);
    await expect(page.locator('#volumeValue')).toHaveText('35%');
    await expect(page.locator('#volumeRange')).toHaveAttribute('aria-valuetext', '35 percent');
    expect((await readPrefs(page))?.volume).toBe(35);
    await expect(page.locator('#volumeIcon use')).toHaveAttribute('href', '#i-volume');

    await setRange(page, '#volumeRange', 0);
    await expect(page.locator('#volumeValue')).toHaveText('0%');
    await expect(page.locator('#volumeIcon use')).toHaveAttribute('href', '#i-volume-x');

    await page.reload();
    await expect(page.locator('#speedValue')).toHaveText('1.75×');
    await expect(page.locator('#volumeValue')).toHaveText('0%');
    await expect(page.locator('#speedRange')).toHaveValue('1.75');
    await expect(page.locator('#volumeRange')).toHaveValue('0');
  });
});

test.describe('Accessibility', () => {
  test('axe finds no serious or critical violations in light or dark theme', async ({ page }) => {
    await page.goto('/');
    for (const theme of ['light', 'dark'] as const) {
      if (theme === 'dark') {
        await page.locator('#themeToggle').click();
        // Let the 350 ms colour cross-fade finish so axe samples settled colours.
        await page.evaluate(
          () =>
            new Promise<void>((resolve) => {
              requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 600)));
            }),
        );
      }
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'])
        .analyze();
      const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      const summary = serious.map((v) => `${v.id} (${v.nodes.length}): ${v.nodes[0]?.html.slice(0, 140)}`).join('\n');
      expect(serious, `serious axe violations in ${theme} theme:\n${summary}`).toEqual([]);
      const moderate = results.violations.map((v) => `${v.id}[${v.impact}]×${v.nodes.length}`);
      test.info().annotations.push({ type: `axe-${theme}`, description: moderate.join(', ') || 'clean' });
    }
  });

  test('skip link, landmarks and live regions are wired up', async ({ page }) => {
    await page.goto('/');
    await page.keyboard.press('Tab');
    await expect(page.locator('.skip-link')).toBeFocused();
    await expect(page.locator('.skip-link')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#studio$/);
    await expect(page.locator('main#main')).toHaveCount(1);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('#statusPill')).toHaveAttribute('role', 'status');
    await expect(page.locator('#toast')).toHaveAttribute('role', 'status');
    await expect(page.locator('#fieldAlert')).toHaveAttribute('role', 'alert');
    await expect(page.locator('#progressTrack')).toHaveAttribute('role', 'progressbar');
    await expect(page.locator('#loaderBar')).toHaveAttribute('role', 'progressbar');
  });
});

test.describe('Responsive layout', () => {
  const viewports = [
    { name: 'mobile-360', width: 360, height: 800 },
    { name: 'mobile-390', width: 390, height: 844 },
    { name: 'tablet-768', width: 768, height: 1024 },
    { name: 'laptop-1024', width: 1024, height: 768 },
    { name: 'desktop-1440', width: 1440, height: 900 },
    { name: 'desktop-1920', width: 1920, height: 1080 },
  ];

  for (const vp of viewports) {
    test(`layout at ${vp.name} has no horizontal overflow and usable controls`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/');
      await expectNoHorizontalOverflow(page);

      const stageBox = await page.locator('#stageCard').boundingBox();
      const editorBox = await page.locator('#editorCard').boundingBox();
      expect(stageBox).not.toBeNull();
      expect(editorBox).not.toBeNull();
      if (vp.width <= 900) {
        // Stacked layout: editor sits below the stage card.
        expect(editorBox!.y).toBeGreaterThanOrEqual(stageBox!.y + stageBox!.height - 1);
      } else {
        // Side-by-side layout.
        expect(Math.abs(editorBox!.y - stageBox!.y)).toBeLessThan(40);
        expect(editorBox!.x).toBeGreaterThan(stageBox!.x + stageBox!.width - 1);
      }

      // Every transport button is on-screen and large enough to tap comfortably.
      for (const id of ['restartBtn', 'playBtn', 'pauseBtn', 'resumeBtn', 'stopBtn']) {
        const box = await page.locator(`#${id}`).boundingBox();
        expect(box, `${id} should have a box`).not.toBeNull();
        expect(box!.height).toBeGreaterThanOrEqual(44);
        expect(box!.x).toBeGreaterThanOrEqual(-1);
        expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width + 1);
      }

      // Sliders and editor are visible without zooming.
      await page.locator('#studio').scrollIntoViewIfNeeded();
      await expect(page.locator('#scriptInput')).toBeVisible();
      await expect(page.locator('#speedRange')).toBeVisible();
      await expect(page.locator('#volumeRange')).toBeVisible();

      const shot = testInfo.outputPath(`${vp.name}.png`);
      await page.screenshot({ path: shot, fullPage: false });
      await testInfo.attach(`${vp.name}`, { path: shot, contentType: 'image/png' });
    });
  }

  test('mobile: pickers, engine switch and editor remain operable', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await page.locator('#cast').scrollIntoViewIfNeeded();
    await selectAvatar(page, 'mira');
    await expect(page.locator('#avatarName')).toHaveText('Mira');
    await page.locator('.filter-chip[data-filter="uk"]').click();
    await expect(page.locator('#voiceGrid input[name="voice"]')).toHaveCount(3);
    await selectVoice(page, 'bm_george');
    await expect(page.locator('#voiceNameBadge')).toHaveText('George · UK');
    await selectEngine(page, 'device');
    await expect(page.locator('#devicePanel')).toBeVisible();
    await selectEngine(page, 'neural');
    await setScript(page, 'A short mobile script.');
    await expect(page.locator('#wordCount')).toHaveText('4');
    await expectNoHorizontalOverflow(page);
  });
});
