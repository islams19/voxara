import { expect, type Page } from '@playwright/test';

export type StageState = 'idle' | 'loading' | 'generating' | 'playing' | 'paused' | 'error';

export async function stageState(page: Page): Promise<StageState> {
  return (await page.locator('#stageCard').getAttribute('data-state')) as StageState;
}

export async function waitForState(page: Page, state: StageState, timeout = 90_000): Promise<void> {
  await page.waitForFunction(
    (expected) => document.getElementById('stageCard')?.dataset.state === expected,
    state,
    { timeout },
  );
}

export async function waitForPlaying(page: Page, timeout = 90_000): Promise<void> {
  await waitForState(page, 'playing', timeout);
}

export interface AudioSnapshot {
  hasSrc: boolean;
  paused: boolean;
  currentTime: number;
  duration: number;
  playbackRate: number;
  volume: number;
  src: string;
}

export async function audioSnapshot(page: Page): Promise<AudioSnapshot> {
  return page.evaluate(() => {
    const a = document.getElementById('voxaraAudio') as HTMLAudioElement | null;
    if (!a) return { hasSrc: false, paused: true, currentTime: 0, duration: 0, playbackRate: 1, volume: 0, src: '' };
    return {
      hasSrc: Boolean(a.getAttribute('src')),
      paused: a.paused,
      currentTime: a.currentTime,
      duration: Number.isFinite(a.duration) ? a.duration : 0,
      playbackRate: a.playbackRate,
      volume: a.volume,
      src: a.src,
    };
  });
}

export async function buttonStates(page: Page): Promise<Record<string, boolean>> {
  return page.evaluate(() => {
    const ids = ['playBtn', 'pauseBtn', 'resumeBtn', 'stopBtn', 'restartBtn'];
    const out: Record<string, boolean> = {};
    for (const id of ids) {
      const el = document.getElementById(id) as HTMLButtonElement | null;
      out[id] = el ? el.disabled : true;
    }
    return out;
  });
}

export async function readPrefs(page: Page): Promise<Record<string, unknown> | null> {
  return page.evaluate(() => {
    const raw = localStorage.getItem('voxara.prefs.v1');
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
  });
}

export async function setRange(page: Page, selector: string, value: number | string): Promise<void> {
  await page.locator(selector).evaluate((el, v) => {
    const input = el as HTMLInputElement;
    input.value = String(v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}

export async function setScript(page: Page, text: string): Promise<void> {
  await page.locator('#scriptInput').fill(text);
}

export async function selectAvatar(page: Page, id: string): Promise<void> {
  await page.locator(`.avatar-option:has(input[value="${id}"])`).click();
}

export async function selectVoice(page: Page, id: string): Promise<void> {
  await page.locator(`.voice-card:has(input[value="${id}"])`).click();
}

export async function selectEngine(page: Page, value: 'neural' | 'device'): Promise<void> {
  await page.locator(`.engine-option:has(input[value="${value}"])`).click();
}

/**
 * Observability hook injected before page scripts: counts object URLs the app
 * creates/revokes so tests can verify audio buffers are released.
 */
export function installBlobTracker(): void {
  const w = window as unknown as { __blobs?: { created: string[]; revoked: string[] } };
  const tracker = { created: [] as string[], revoked: [] as string[] };
  w.__blobs = tracker;
  const origCreate = URL.createObjectURL.bind(URL);
  const origRevoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (obj: Blob | MediaSource): string => {
    const url = origCreate(obj);
    tracker.created.push(url);
    return url;
  };
  URL.revokeObjectURL = (url: string): void => {
    tracker.revoked.push(url);
    origRevoke(url);
  };
}

export async function blobStats(page: Page): Promise<{ created: number; revoked: number; live: number }> {
  return page.evaluate(() => {
    const w = window as unknown as { __blobs?: { created: string[]; revoked: string[] } };
    const created = w.__blobs?.created ?? [];
    const revoked = w.__blobs?.revoked ?? [];
    const live = created.filter((url) => !revoked.includes(url)).length;
    return { created: created.length, revoked: revoked.length, live };
  });
}

/** Parses "0:20" or "1:02:03" into seconds. */
export function parseClock(text: string): number {
  const parts = text.trim().split(':').map((part) => Number.parseInt(part, 10));
  if (parts.some((part) => Number.isNaN(part))) return Number.NaN;
  return parts.reduce((acc, part) => acc * 60 + part, 0);
}

export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return doc.scrollWidth - window.innerWidth;
  });
  expect(overflow, 'page should not scroll horizontally').toBeLessThanOrEqual(1);
}

export { expect };
