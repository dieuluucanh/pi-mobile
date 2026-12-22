/**
 * Provider settings end to end, against the designated fake provider.
 *
 * Every request leaves the app origin only for the fake provider started by
 * `playwright.config.ts` on its fixed loopback port: no route is stubbed, no
 * certificate error is ignored and no TLS server exists. Provider keys are
 * obviously fake public strings; the fake provider never checks them.
 */
import type { Page } from '@playwright/test';

import {
  FAKE_PROVIDER_ORIGIN,
  SAVED_PROVIDER_SECRET,
  SESSION_PROVIDER_SECRET,
  createE2eModel,
  createE2eProvider,
  createE2eVault,
  expect,
  openE2eProviders,
  runE2eProviderTest,
  selectE2eModel,
  selectE2eProvider,
  test,
  unlockE2eVault,
} from './fixtures';

/** Every http(s) origin requested by the page after `mark()` was last called. */
function requestOrigins(page: Page) {
  const origins: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      origins.push(url.origin);
    }
  });
  return {
    mark(): void {
      origins.length = 0;
    },
    list(): string[] {
      return [...origins];
    },
  };
}

test('a provider shows its origin, Test succeeds and only the fake provider is contacted', async ({
  page,
  appOrigin,
}) => {
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      const init = args[1];
      console.log(
        'FETCH',
        String(args[0]),
        JSON.stringify(init === undefined ? null : Object.keys(init)),
        JSON.stringify(init?.headers ?? null),
        String(init?.body ?? '').slice(0, 40),
      );
      try {
        const response = await original(...args);
        console.log('FETCH OK', response.status);
        return response;
      } catch (error) {
        console.log('FETCH THREW', String(error), error instanceof Error ? error.stack : '');
        throw error;
      }
    };
  });
  page.on('console', (m) => { console.log('CONSOLE', m.type(), m.text()); });
  await page.goto('/');
  await createE2eVault(page);
  await openE2eProviders(page);

  await createE2eProvider(page, {
    id: 'fake-openai',
    name: 'Fake OpenAI',
    secret: SESSION_PROVIDER_SECRET,
  });
  await createE2eModel(page, { id: 'fake-model', name: 'Fake model' });

  // The canonical origin is visible before anything is sent.
  await expect(page.locator('#provider-origin')).toContainText(FAKE_PROVIDER_ORIGIN);

  const requests = requestOrigins(page);
  requests.mark();
  await runE2eProviderTest(page);
  await expect(page.locator('#provider-test-result')).toContainText('Test passed.');
  await expect(page.locator('#provider-test-result')).toContainText(FAKE_PROVIDER_ORIGIN);

  const observed = [...new Set(requests.list())];
  expect(observed).toContain(FAKE_PROVIDER_ORIGIN);
  expect(observed.filter((origin) => origin !== appOrigin && origin !== FAKE_PROVIDER_ORIGIN)).toEqual(
    [],
  );
});

test('reload and unlock keep the catalog and the saved secret, but not a session-only secret', async ({
  page,
}) => {
  await page.goto('/');
  await createE2eVault(page);
  await openE2eProviders(page);

  await createE2eProvider(page, {
    id: 'saved-provider',
    name: 'Saved secret provider',
    secret: SAVED_PROVIDER_SECRET,
    secretMode: 'encrypted',
  });
  await createE2eModel(page, { id: 'saved-model', name: 'Saved model' });

  await createE2eProvider(page, {
    id: 'session-provider',
    name: 'Session secret provider',
    secret: SESSION_PROVIDER_SECRET,
    secretMode: 'session',
  });
  await createE2eModel(page, { id: 'session-model', name: 'Session model' });

  await page.reload();
  await unlockE2eVault(page);
  await openE2eProviders(page);

  // The catalog survived: both providers are listed.
  await expect(page.locator('.list-item-button').filter({ hasText: 'Saved secret provider' })).toBeVisible();
  await expect(
    page.locator('.list-item-button').filter({ hasText: 'Session secret provider' }),
  ).toBeVisible();

  // The encrypted key reopens under the vault key.
  await selectE2eProvider(page, 'Saved secret provider');
  await selectE2eModel(page, 'Saved model');
  await runE2eProviderTest(page);
  await expect(page.locator('#provider-test-result')).toContainText('Test passed.');

  // The session-only key is gone: resolution reports the missing secret.
  await selectE2eProvider(page, 'Session secret provider');
  await selectE2eModel(page, 'Session model');
  await runE2eProviderTest(page);
  await expect(page.locator('#provider-test-result')).toContainText('Test failed.');
  await expect(page.locator('#provider-test-result')).toContainText('MissingSecret');
});

test('the exported config.json contains provider references but no secret value', async ({
  page,
}) => {
  await page.goto('/');
  await createE2eVault(page);
  await openE2eProviders(page);

  await createE2eProvider(page, {
    id: 'saved-provider',
    name: 'Saved secret provider',
    secret: SAVED_PROVIDER_SECRET,
    secretMode: 'encrypted',
  });
  await createE2eModel(page, { id: 'saved-model', name: 'Saved model' });

  await page.getByRole('button', { name: 'Export config.json', exact: true }).click();
  const exported = page.locator('#provider-export');
  await expect(exported).toBeVisible();

  const text = (await exported.textContent()) ?? '';
  expect(text).not.toContain(SAVED_PROVIDER_SECRET);
  const document = JSON.parse(text) as {
    schemaVersion: number;
    providers: { id: string; baseUrl: string; credentials?: { apiKey?: string } }[];
  };
  expect(document.schemaVersion).toBe(1);
  expect(document.providers).toHaveLength(1);
  expect(document.providers[0]?.id).toBe('saved-provider');
  expect(document.providers[0]?.baseUrl).toBe(FAKE_PROVIDER_ORIGIN);
  expect(document.providers[0]?.credentials?.apiKey).toMatch(/^sref_/);
});

test('a LAN consent warning appears for an opted-in private endpoint', async ({ page }) => {
  await page.goto('/');
  await createE2eVault(page);
  await openE2eProviders(page);

  await page.getByRole('button', { name: 'New provider' }).click();
  await page.locator('#provider-id').fill('lan-provider');
  await page.locator('#provider-name').fill('LAN provider');
  await page.locator('#provider-endpoint').fill('http://192.168.1.10:1234');

  // Without consent the endpoint is denied and no origin is shown.
  await expect(page.locator('#provider-origin')).toContainText('This endpoint is not allowed.');

  await page.locator('#provider-allow-lan').check();
  await expect(page.locator('#provider-origin')).toContainText('http://192.168.1.10:1234');
  await expect(
    page.getByText(
      'Plain HTTP sends your key unencrypted over the local network. Only allow it for an endpoint you trust.',
    ),
  ).toBeVisible();
});
