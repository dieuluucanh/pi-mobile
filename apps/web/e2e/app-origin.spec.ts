/**
 * App-origin proof.
 *
 * The Web shell must load from exactly one origin: the preview server that
 * serves the built app. The only other peer a spec may reach is the designated
 * fake provider started by the Playwright config on its fixed loopback port;
 * nothing else is allowed. This spec records every request made during the
 * initial load instead of spot-checking one resource, so a CDN font, a third
 * provider or a telemetry endpoint cannot slip through unnoticed.
 */
import { FAKE_PROVIDER_ORIGIN, expect, test } from './fixtures';

test('the Web shell loads only from the app origin', async ({ page, appOrigin }) => {
  const allowedOrigins = [appOrigin, FAKE_PROVIDER_ORIGIN];
  const requestedUrls: string[] = [];
  page.on('request', (request) => {
    requestedUrls.push(request.url());
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Create your vault' })).toBeVisible();

  const httpRequests = requestedUrls.filter((url) => {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  });
  expect(httpRequests.length).toBeGreaterThan(0);

  const externalOrigins = [
    ...new Set(
      httpRequests
        .map((url) => new URL(url).origin)
        .filter((origin) => !allowedOrigins.includes(origin)),
    ),
  ];
  expect(
    externalOrigins,
    `these requests left the allowed origins ${allowedOrigins.join(', ')}:\n${httpRequests.join('\n')}`,
  ).toEqual([]);
});
