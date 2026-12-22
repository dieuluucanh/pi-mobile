import { defineConfig } from '@playwright/test';

import { FAKE_PROVIDER_ORIGIN, FAKE_PROVIDER_PORT } from './e2e/fixtures';

/**
 * Web end-to-end configuration.
 *
 * Chromium only, one worker, no device projects and no visual snapshots: the
 * Web shell has a single browser runtime and its specs assert DOM and text
 * behaviour, so screenshots, video and traces stay off and snapshots are never
 * updated. Two servers run for the whole suite on fixed, strict ports so a
 * stale or second server fails loudly instead of silently moving elsewhere:
 *
 * - the fake provider (`e2e/fake-provider-server.mjs`) on loopback plain HTTP,
 *   the one designated provider origin, with CORS for the app origin; and
 * - `vite preview`, serving the built app from the app origin.
 *
 * The app needs a fresh `apps/web/dist`; `test:e2e` builds it first. Running
 * `playwright test` directly is not supported.
 */
const PREVIEW_PORT = 4173;
const APP_ORIGIN = `http://127.0.0.1:${PREVIEW_PORT}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  // The fake provider paces its SSE script, so a result can take a few
  // seconds; assertions still fail on a real stall.
  expect: { timeout: 15_000 },
  // Generated results stay out of the worktree: node_modules is ignored by
  // both git and Prettier, so no tracked ignore file has to change.
  outputDir: 'node_modules/.cache/playwright',
  updateSnapshots: 'none',
  use: {
    baseURL: APP_ORIGIN,
    browserName: 'chromium',
    screenshot: 'off',
    trace: 'off',
    video: 'off',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: [
    {
      command: `node e2e/fake-provider-server.mjs ${String(FAKE_PROVIDER_PORT)}`,
      // The provider is up once it answers its fixed 401 scenario: readiness
      // must not consume a scripted stream. 401 is an accepted ready status
      // and the response is immediate.
      url: `${FAKE_PROVIDER_ORIGIN}/v1/messages?scenario=401`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: `corepack pnpm exec vite preview --host 127.0.0.1 --port ${String(PREVIEW_PORT)} --strictPort`,
      url: APP_ORIGIN,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
