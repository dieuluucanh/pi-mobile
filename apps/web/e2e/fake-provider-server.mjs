#!/usr/bin/env node
/**
 * Fake provider process for the Web e2e run.
 *
 * Playwright's `webServer` starts this file on the fixed loopback port declared
 * in `apps/web/e2e/fixtures.ts`, next to the Vite preview. It uses the shared
 * `tooling/fake-provider` factory in its documented "test imports the factory"
 * form: plain HTTP on 127.0.0.1 only, CORS for the app origin, and the `slow`
 * scenario by default so a spec can observe a streamed reply and press Stop
 * before the script ends. No TLS, no remote host, no credential.
 */
import { createFakeProvider } from '../../../tooling/fake-provider/server.mjs';

const APP_ORIGIN = 'http://127.0.0.1:4173';
const PORT = Number(process.argv[2] ?? 8787);
/** Delay between scripted SSE frames: long enough to stop mid-stream. */
const SLOW_DELAY_MS = 600;

const fake = createFakeProvider({
  appOrigin: APP_ORIGIN,
  defaultScenario: 'slow',
  slowDelayMs: SLOW_DELAY_MS,
});

const url = await fake.listen(PORT);
console.log(`fake provider listening on ${url} for ${APP_ORIGIN}`);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    void fake.close().then(() => {
      process.exit(0);
    });
  });
}
