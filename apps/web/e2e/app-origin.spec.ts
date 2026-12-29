/**
 * App-origin proof and boot origin policy.
 *
 * The Web shell must load from exactly one origin: the preview server that
 * serves the built app. The only other peer a spec may reach is the designated
 * fake provider started by the Playwright config on its fixed loopback port;
 * nothing else is allowed. This spec records every request made during the
 * initial load instead of spot-checking one resource, so a CDN font, a third
 * provider or a telemetry endpoint cannot slip in unnoticed.
 *
 * The fresh launch opens the blank draft directly with zero provider requests
 * and no setup submission. A separate explicit protected-vault case keeps the
 * passphrase unlock and allowed-origin assertions intact.
 */
import {
  FAKE_PROVIDER_ORIGIN,
  expect,
  freshLaunch,
  seedProtectedVault,
  test,
  unlockE2eVault,
} from './fixtures';

test('a fresh launch opens a blank draft and loads only from allowed origins with zero provider requests', async ({
  page,
  appOrigin,
}) => {
  const allowedOrigins = [appOrigin, FAKE_PROVIDER_ORIGIN];
  const requestedUrls: string[] = [];
  page.on('request', (request) => {
    requestedUrls.push(request.url());
  });

  await freshLaunch(page);
  await expect(page.locator('#chat-message')).toHaveValue('');
  await expect(page.locator('.session-row')).toHaveCount(0);

  // Idle: wait a bounded moment and confirm no provider request or telemetry
  // was emitted by launch or idle rendering.
  await page.waitForTimeout(500);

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

  const providerRequests = requestedUrls.filter((url) => url.startsWith(FAKE_PROVIDER_ORIGIN));
  expect(providerRequests).toEqual([]);
});

test('an explicit protected passphrase vault still requires unlock and honors the origin policy', async ({
  page,
  appOrigin,
}) => {
  const allowedOrigins = [appOrigin, FAKE_PROVIDER_ORIGIN];
  const requestedUrls: string[] = [];
  page.on('request', (request) => {
    requestedUrls.push(request.url());
  });

  await seedProtectedVault(page);
  await expect(page.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();
  await unlockE2eVault(page);

  const httpRequests = requestedUrls.filter((url) => {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  });
  const externalOrigins = [
    ...new Set(
      httpRequests
        .map((url) => new URL(url).origin)
        .filter((origin) => !allowedOrigins.includes(origin)),
    ),
  ];
  expect(externalOrigins).toEqual([]);
  expect(requestedUrls.filter((url) => url.startsWith(FAKE_PROVIDER_ORIGIN))).toEqual([]);
});
