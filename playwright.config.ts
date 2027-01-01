import { defineConfig, devices } from '@playwright/test';

/**
 * By default the suite runs against the local production preview build.
 * Point VOXARA_URL at a deployed copy (e.g. https://islams19.github.io/voxara/)
 * to run the cross-browser / live smoke tests against production.
 */
const externalUrl = process.env.VOXARA_URL;
const baseURL = externalUrl ?? 'http://localhost:4173/voxara/';

export default defineConfig({
  testDir: './tests',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  // Two workers keeps headless software-WASM synthesis from starving the
  // timing-sensitive neural/device suites when several specs run in parallel.
  workers: 2,
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report' }],
    ['json', { outputFile: 'test-results/results.json' }],
  ],
  outputDir: 'test-results/artifacts',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    headless: true,
  },
  webServer: externalUrl
    ? undefined
    : {
        command: 'npm run preview',
        url: baseURL,
        reuseExistingServer: true,
        timeout: 60_000,
      },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'firefox',
      testMatch: /smoke\.spec\.ts/,
      use: { ...devices['Desktop Firefox'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'webkit',
      testMatch: /smoke\.spec\.ts/,
      use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } },
    },
  ],
});
