/**
 * Provider settings end to end, against the designated fake provider.
 *
 * Every request leaves the app origin only for the fake provider started by
 * `playwright.config.ts` on its fixed loopback port: no route is stubbed, no
 * certificate error is ignored and no TLS server exists. Provider keys are
 * obviously fake public strings; the fake provider never checks them.
 */
import type { Page } from '@playwright/test';
import { providerSetupOption } from '@pi-mobile/core';

// @ts-expect-error - the fake provider is plain tooling JavaScript with no type declarations.
import { createFakeProvider } from '../../../tooling/fake-provider/server.mjs';
import {
  FAKE_PROVIDER_BASE_URL,
  FAKE_PROVIDER_ORIGIN,
  SAVED_PROVIDER_SECRET,
  SESSION_PROVIDER_SECRET,
  createE2eGuidedProvider,
  createE2eModel,
  createE2eProvider,
  createE2eVault,
  createE2eWorkspace,
  expect,
  openE2eProviders,
  openE2eWorkspace,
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
  expect(
    observed.filter((origin) => origin !== appOrigin && origin !== FAKE_PROVIDER_ORIGIN),
  ).toEqual([]);
});

test('reload and unlock keep the catalog and the saved secret, but not a session-only secret', async ({
  page,
}) => {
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
  await expect(
    page.locator('.list-item-button').filter({ hasText: 'Saved secret provider' }),
  ).toBeVisible();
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
  expect(document.schemaVersion).toBe(2);
  expect(document.providers).toHaveLength(1);
  expect(document.providers[0]?.id).toBe('saved-provider');
  expect(document.providers[0]?.baseUrl).toBe(FAKE_PROVIDER_BASE_URL);
  expect(document.providers[0]?.credentials?.apiKey).toMatch(/^sref_/);
});

test('editing a destination with a blank key detaches the old key and sends nothing', async ({
  page,
  appOrigin,
}) => {
  await createE2eVault(page);
  await openE2eProviders(page);

  await createE2eProvider(page, {
    id: 'fake-openai',
    name: 'Fake OpenAI',
    secret: SESSION_PROVIDER_SECRET,
  });
  await createE2eModel(page, { id: 'fake-model', name: 'Fake model' });
  await runE2eProviderTest(page);
  await expect(page.locator('#provider-test-result')).toContainText('Test passed.');
  await expect(page.getByRole('button', { name: 'Probe', exact: true })).toBeEnabled();

  const requests = requestOrigins(page);
  await page.locator('#provider-endpoint').fill(`${FAKE_PROVIDER_ORIGIN}/v2`);
  // Any destination edit invalidates the previous Test state immediately.
  await expect(page.getByRole('button', { name: 'Probe', exact: true })).toBeDisabled();
  await page
    .locator('form')
    .filter({ has: page.locator('#provider-id') })
    .getByRole('button', { name: 'Save' })
    .click();
  await expect(page.getByText('Provider saved.')).toBeVisible();
  await expect(page.getByText('A key is configured. It is never displayed.')).toHaveCount(0);

  requests.mark();
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Add an API key before testing.');
  expect(requests.list().filter((origin) => origin !== appOrigin)).toEqual([]);
});

test('a LAN consent warning appears for an opted-in private endpoint', async ({ page }) => {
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

/** Paths requested from a given origin while the test is collecting. */
function requestPaths(page: Page, origin: string) {
  const paths: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin === origin) {
      paths.push(url.pathname);
    }
  });
  return {
    mark(): void {
      paths.length = 0;
    },
    list(): string[] {
      return [...paths];
    },
  };
}

test('guided setup keeps paid and custom paths equal, discloses before key entry and preserves custom prefixes', async ({
  page,
}) => {
  await createE2eVault(page);
  await openE2eProviders(page);
  await page.getByRole('button', { name: 'New provider' }).click();

  // Nothing is preselected, and Connect refuses until an option is chosen.
  for (const optionId of [
    'openai',
    'anthropic',
    'custom-openai-compatible',
    'advanced-anthropic-compatible',
  ]) {
    await expect(page.locator(`#provider-setup-option-${optionId}`)).toHaveAttribute(
      'aria-checked',
      'false',
    );
  }
  await page.locator('#provider-setup-connect').click();
  await expect(page.getByRole('alert')).toContainText(
    'Choose a provider option before connecting.',
  );

  // A paid preset shows its reviewed endpoint and owner-approved but
  // live-unverified route disclosure.
  await page.locator('#provider-setup-option-openai').click();
  await expect(page.locator('#provider-setup-route')).toContainText(
    'Owner-approved direct route on the isolated Web origin (https://pi-mobile.pages.dev) using your own key under the convenience-grade model: session-only by default, no shared key or relay. Live platform verification (H5) is still pending, so this is not verified support.',
  );
  const openaiPreset = providerSetupOption('openai');
  expect(openaiPreset).not.toBeNull();
  const openaiEndpoint = openaiPreset?.baseUrl ?? '';
  expect(openaiEndpoint.length).toBeGreaterThan(0);
  const disclosure = page.locator('#provider-setup-disclosure');
  await expect(disclosure).toContainText(openaiEndpoint);
  await expect(disclosure).toContainText(`Canonical destination: ${openaiEndpoint}`);
  await expect(disclosure).toContainText('••••••••');
  await expect(disclosure).toContainText('Keep for this session only');
  await expect(disclosure).toContainText('one small prompt');
  await expect(disclosure).toContainText('Enter the key for this server.');

  // Custom OpenAI-compatible is a peer option with its own base-path prefix.
  await page.locator('#provider-setup-option-custom-openai-compatible').click();
  await page.locator('#provider-setup-endpoint').fill(`${FAKE_PROVIDER_ORIGIN}/team/v1/`);
  await expect(disclosure).toContainText('Canonical destination: http://127.0.0.1:8787/team/v1');
  await expect(disclosure).toContainText('Works with a server you control');
  await page.locator('#provider-setup-secret').fill(SESSION_PROVIDER_SECRET);
  await page.locator('#provider-setup-model-id').fill('family-model');
  await page.locator('#provider-setup-model-name').fill('Family model');
  await page.locator('#provider-setup-connect').click();
  await expect(page.getByText('Provider saved.')).toBeVisible();
  await expect(
    page.locator('.list-item-button').filter({ hasText: 'Custom OpenAI-compatible server' }),
  ).toBeVisible();

  const paths = requestPaths(page, FAKE_PROVIDER_ORIGIN);
  paths.mark();
  await runE2eProviderTest(page);
  await expect(page.locator('#provider-test-result')).toContainText('Test passed.');
  expect(paths.list()).toContain('/team/v1/chat/completions');
  await expect(page.locator('body')).not.toContainText(SESSION_PROVIDER_SECRET);
});

test('a key can be replaced, forgotten and reconnected while the chat draft and project stay intact', async ({
  page,
}) => {
  await createE2eVault(page);
  await openE2eProviders(page);
  await createE2eGuidedProvider(page, {
    optionId: 'custom-openai-compatible',
    endpoint: `${FAKE_PROVIDER_ORIGIN}/team/v1`,
    secret: SESSION_PROVIDER_SECRET,
    modelId: 'family-model',
    modelName: 'Family model',
  });
  await runE2eProviderTest(page);
  await expect(page.locator('#provider-test-result')).toContainText('Test passed.');

  // Replace the key through the manual form and prove the replacement works.
  await page.locator('#provider-secret').fill('replacement-fake-key');
  await page
    .locator('form')
    .filter({ has: page.locator('#provider-id') })
    .getByRole('button', { name: 'Save' })
    .click();
  await expect(page.getByText('Provider saved.')).toBeVisible();
  await runE2eProviderTest(page);
  await expect(page.locator('#provider-test-result')).toContainText('Test passed.');

  // Start a chat with a draft while the key still exists.
  await page.getByRole('button', { name: 'Back to workspaces' }).click();
  await createE2eWorkspace(page, 'Reconnect workspace');
  await openE2eWorkspace(page, 'Reconnect workspace');
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(page.locator('.session-row')).toHaveCount(1);
  await page.locator('#chat-message').fill('keep this draft through reconnect');

  // Forget the key, close Providers, and observe the explicit disconnected state.
  await page.getByRole('button', { name: 'Providers', exact: true }).click();
  await selectE2eProvider(page, 'Custom OpenAI-compatible server');
  await page.getByRole('button', { name: 'Remove key' }).click();
  await expect(page.getByText('Provider saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Back to workspaces' }).click();
  await expect(
    page.getByText(
      'Disconnected: the saved provider key is missing or its session expired. Reconnect in Providers; your project and draft are kept.',
    ),
  ).toBeVisible();
  await expect(page.locator('#chat-reconnect')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled();
  await expect(page.locator('#chat-message')).toHaveValue('keep this draft through reconnect');

  // Reconnect from the notice without losing the chat draft or project.
  await page.locator('#chat-reconnect').click();
  await expect(page.getByRole('heading', { name: 'Providers', level: 2 })).toBeVisible();
  await selectE2eProvider(page, 'Custom OpenAI-compatible server');
  await page.locator('#provider-secret').fill('reconnected-fake-key');
  await page
    .locator('form')
    .filter({ has: page.locator('#provider-id') })
    .getByRole('button', { name: 'Save' })
    .click();
  await expect(page.getByText('Provider saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Back to workspaces' }).click();
  await expect(page.locator('#chat-message')).toHaveValue('keep this draft through reconnect');
  await expect(page.getByText('Disconnected: the saved provider key is missing')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled();
});

test('a failed credential check blocks Send and offers reconnect', async ({ page }) => {
  await createE2eVault(page);
  await openE2eProviders(page);
  await createE2eGuidedProvider(page, {
    optionId: 'custom-openai-compatible',
    endpoint: `${FAKE_PROVIDER_ORIGIN}/scenario-401/v1`,
    secret: 'rejected-fake-key',
    modelId: 'auth-model',
    modelName: 'Auth model',
  });

  await page.getByRole('button', { name: 'Back to workspaces' }).click();
  await createE2eWorkspace(page, 'Failed credential workspace');
  await openE2eWorkspace(page, 'Failed credential workspace');
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(page.locator('.session-row')).toHaveCount(1);
  await page.locator('#chat-message').fill('blocked until reconnect');

  await page.getByRole('button', { name: 'Providers', exact: true }).click();
  await selectE2eProvider(page, 'Custom OpenAI-compatible server');
  await selectE2eModel(page, 'Auth model');
  await runE2eProviderTest(page);
  await expect(page.locator('#provider-test-result')).toContainText('Test failed.');
  await page.getByRole('button', { name: 'Back to workspaces' }).click();

  await expect(
    page.getByText(
      'The saved provider key could not be verified. Reconnect in Providers before sending.',
    ),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled();
  await expect(page.locator('#chat-reconnect')).toBeVisible();
  await expect(page.locator('#chat-message')).toHaveValue('blocked until reconnect');
});

test('destination change confirmation cancels with zero requests and sends only after confirmation', async ({
  page,
}) => {
  await createE2eVault(page);
  await openE2eProviders(page);
  await createE2eGuidedProvider(page, {
    optionId: 'custom-openai-compatible',
    endpoint: `${FAKE_PROVIDER_ORIGIN}/team/v1`,
    secret: SESSION_PROVIDER_SECRET,
    modelId: 'family-model',
    modelName: 'Family model',
  });
  await page.getByRole('button', { name: 'Back to workspaces' }).click();
  await createE2eWorkspace(page, 'Destination workspace');
  await openE2eWorkspace(page, 'Destination workspace');
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(page.locator('.session-row')).toHaveCount(1);
  await page.locator('#chat-message').fill('first message before destination change');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Héllo ', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByText('Stopped.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeDisabled();

  // Move the provider to a different canonical destination and re-enter a key.
  await page.getByRole('button', { name: 'Providers', exact: true }).click();
  await selectE2eProvider(page, 'Custom OpenAI-compatible server');
  await page.locator('#provider-endpoint').fill(`${FAKE_PROVIDER_ORIGIN}/other/v1`);
  await page.locator('#provider-secret').fill('fresh-destination-key');
  await page
    .locator('form')
    .filter({ has: page.locator('#provider-id') })
    .getByRole('button', { name: 'Save' })
    .click();
  await expect(page.getByText('Provider saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Back to workspaces' }).click();

  const paths = requestPaths(page, FAKE_PROVIDER_ORIGIN);
  paths.mark();
  await page.locator('#chat-message').fill('send after destination change');
  await page.getByRole('button', { name: 'Send' }).click();
  const confirmation = page.locator('#destination-change-confirm');
  await expect(confirmation).toBeVisible();
  await expect(confirmation).toContainText('Confirm destination change');
  await expect(confirmation).toContainText('http://127.0.0.1:8787/team/v1');
  await expect(confirmation).toContainText('http://127.0.0.1:8787/other/v1');
  await expect(confirmation).toContainText('History that would be sent');
  await expect(confirmation).toContainText('Files that would be sent: None');
  await expect(confirmation).toContainText('Memory: Off');
  expect(paths.list()).toEqual([]);

  await page.locator('#destination-change-cancel-button').click();
  await expect(confirmation).toHaveCount(0);
  await expect(page.locator('#chat-message')).toHaveValue('send after destination change');
  expect(paths.list()).toEqual([]);

  await page.getByRole('button', { name: 'Send' }).click();
  await expect(confirmation).toBeVisible();
  await page.locator('#destination-change-confirm-button').click();
  await expect.poll(() => paths.list()).toContain('/other/v1/chat/completions');
  await expect(page.locator('.messages article[data-role="assistant"]')).toHaveCount(2);
  expect(paths.list().some((path) => path.startsWith('/team/v1'))).toBe(false);
});

test('an unreachable home server fails without falling back to another provider with the same model name', async ({
  page,
}) => {
  const second = createFakeProvider({ defaultScenario: 'ok', slowDelayMs: 10 });
  const secondOrigin = await second.listen(0);
  try {
    await createE2eVault(page);
    await openE2eProviders(page);
    await createE2eGuidedProvider(page, {
      optionId: 'custom-openai-compatible',
      endpoint: `${FAKE_PROVIDER_ORIGIN}/scenario-404/v1`,
      secret: 'home-fake-key',
      modelId: 'shared-model',
      modelName: 'Shared model',
    });
    await createE2eGuidedProvider(page, {
      optionId: 'custom-openai-compatible',
      endpoint: `${secondOrigin}/paid/v1`,
      secret: 'paid-fake-key',
      modelId: 'shared-model',
      modelName: 'Shared model',
    });

    await page.getByRole('button', { name: 'Back to workspaces' }).click();
    await createE2eWorkspace(page, 'Outage workspace');
    await openE2eWorkspace(page, 'Outage workspace');
    await page.getByRole('button', { name: 'New session' }).click();
    await expect(page.locator('.session-row')).toHaveCount(1);
    await expect(page.getByRole('status').filter({ hasText: 'Sending to' })).toContainText(
      FAKE_PROVIDER_ORIGIN,
    );

    const paths = requestPaths(page, FAKE_PROVIDER_ORIGIN);
    paths.mark();
    await page.locator('#chat-message').fill('outage message must not go to the paid provider');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText('The provider returned an HTTP error.')).toBeVisible();
    expect(paths.list()).toContain('/scenario-404/v1/chat/completions');
    expect(second.requests).toEqual([]);
  } finally {
    await second.close();
  }
});

/** GET requests to a listing path on the designated fake provider. */
function modelListingGets(page: Page) {
  const paths: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') {
      return;
    }
    const url = new URL(request.url());
    if (url.origin === FAKE_PROVIDER_ORIGIN && url.pathname.endsWith('/models')) {
      paths.push(url.pathname);
    }
  });
  return {
    mark(): void {
      paths.length = 0;
    },
    list(): string[] {
      return [...paths];
    },
  };
}

test('List models is explicit, maps vendor/model wire ids and never runs in the background', async ({
  page,
}) => {
  await createE2eVault(page);
  await openE2eProviders(page);
  const paths = modelListingGets(page);

  await page.getByRole('button', { name: 'New provider' }).click();
  await page.locator('#provider-setup-option-custom-openai-compatible').click();
  await page.locator('#provider-setup-endpoint').fill(`${FAKE_PROVIDER_ORIGIN}/scenario-ok/v1`);
  await page.locator('#provider-setup-secret').fill(SESSION_PROVIDER_SECRET);
  // Opening the setup and entering endpoint/key sends nothing until List models is clicked.
  expect(paths.list()).toEqual([]);

  paths.mark();
  await page.locator('#provider-setup-list-models').click();
  const results = page.locator('#provider-setup-list-results');
  await expect(results).toBeVisible();
  await expect(results).toContainText('family-model');
  await expect(results).toContainText('Provider model id: vendor/shared-model');
  await expect(page.locator('li[data-wire-id="vendor/incomplete"]')).toContainText(
    'Limits not reported (conservative app budget used until Probe).',
  );
  expect(paths.list()).toHaveLength(1);

  await results.locator('.list-item-button').filter({ hasText: 'Vendor shared model' }).click();
  await expect(page.locator('#provider-setup-model-id')).toHaveValue('vendor/shared-model');
  await page.locator('#provider-setup-connect').click();
  await expect(page.getByText('Provider saved.')).toBeVisible();

  await page.getByRole('button', { name: 'Export config.json', exact: true }).click();
  const exported = (await page.locator('#provider-export').textContent()) ?? '';
  const document = JSON.parse(exported) as {
    models: { id: string; wireId?: string; capabilityEvidence?: unknown[] }[];
  };
  expect(document.models).toHaveLength(1);
  const saved = document.models[0];
  expect(saved?.wireId).toBe('vendor/shared-model');
  expect(saved?.id).not.toContain('/');
  expect(saved?.id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
  expect(Array.isArray(saved?.capabilityEvidence)).toBe(true);
  expect(exported).not.toContain(SESSION_PROVIDER_SECRET);

  // Returning to Providers never triggers a background listing.
  paths.mark();
  await page.getByRole('button', { name: 'Back to workspaces' }).click();
  await openE2eProviders(page);
  await page.getByRole('button', { name: 'New provider' }).click();
  await page.locator('#provider-setup-option-custom-openai-compatible').click();
  await page.waitForTimeout(150);
  expect(paths.list()).toEqual([]);
});

test('unavailable and empty listings keep manual model entry available', async ({ page }) => {
  await createE2eVault(page);
  await openE2eProviders(page);

  await page.getByRole('button', { name: 'New provider' }).click();
  await page.locator('#provider-setup-option-custom-openai-compatible').click();
  await page.locator('#provider-setup-endpoint').fill(`${FAKE_PROVIDER_ORIGIN}/scenario-404/v1`);
  await page.locator('#provider-setup-secret').fill(SESSION_PROVIDER_SECRET);
  await page.locator('#provider-setup-list-models').click();
  await expect(page.locator('#provider-setup-list-state')).toContainText(
    'This endpoint does not offer model listing. Enter a model id manually.',
  );
  await expect(page.locator('#provider-setup-list-results')).toHaveCount(0);
  await page.locator('#provider-setup-model-id').fill('manual-model');
  await page.locator('#provider-setup-connect').click();
  await expect(page.getByText('Provider saved.')).toBeVisible();

  await page.getByRole('button', { name: 'New provider' }).click();
  await page.locator('#provider-setup-option-custom-openai-compatible').click();
  await page.locator('#provider-setup-endpoint').fill(`${FAKE_PROVIDER_ORIGIN}/scenario-empty/v1`);
  await page.locator('#provider-setup-secret').fill(SESSION_PROVIDER_SECRET);
  await page.locator('#provider-setup-list-models').click();
  await expect(page.locator('#provider-setup-list-empty')).toContainText(
    'The endpoint reported no models. Enter a model id manually.',
  );
  await page.locator('#provider-setup-model-id').fill('empty-manual-model');
  await page.locator('#provider-setup-connect').click();
  await expect(page.getByText('Provider saved.')).toBeVisible();
});

test('listing authorization and rate-limit failures show explicit recovery states', async ({
  page,
}) => {
  await createE2eVault(page);
  await openE2eProviders(page);

  await page.getByRole('button', { name: 'New provider' }).click();
  await page.locator('#provider-setup-option-custom-openai-compatible').click();
  await page.locator('#provider-setup-endpoint').fill(`${FAKE_PROVIDER_ORIGIN}/scenario-401/v1`);
  await page.locator('#provider-setup-secret').fill('rejected-fake-key');
  await page.locator('#provider-setup-list-models').click();
  await expect(page.locator('#provider-setup-list-state')).toContainText(
    'Listing failed: the key was rejected. Check the key or enter a model id manually.',
  );
  await expect(page.locator('#provider-setup-model-id')).toBeEnabled();
  await page.locator('#provider-setup-model-id').fill('manual-after-auth');
  await page.locator('#provider-setup-connect').click();
  await expect(page.getByText('Provider saved.')).toBeVisible();

  await page.getByRole('button', { name: 'New provider' }).click();
  await page.locator('#provider-setup-option-custom-openai-compatible').click();
  await page.locator('#provider-setup-endpoint').fill(`${FAKE_PROVIDER_ORIGIN}/scenario-429/v1`);
  await page.locator('#provider-setup-secret').fill('limited-fake-key');
  await page.locator('#provider-setup-list-models').click();
  await expect(page.locator('#provider-setup-list-state')).toContainText(
    'Listing is rate limited. Retry later or enter a model id manually.',
  );
  await expect(page.locator('#provider-setup-model-id')).toBeEnabled();
});

test('listing can be cancelled and a stale response after an endpoint edit is discarded', async ({
  page,
}) => {
  await createE2eVault(page);
  await openE2eProviders(page);
  const paths = modelListingGets(page);

  await page.getByRole('button', { name: 'New provider' }).click();
  await page.locator('#provider-setup-option-custom-openai-compatible').click();
  await page.locator('#provider-setup-endpoint').fill(`${FAKE_PROVIDER_ORIGIN}/scenario-slow/v1`);
  await page.locator('#provider-setup-secret').fill(SESSION_PROVIDER_SECRET);

  paths.mark();
  await page.locator('#provider-setup-list-models').click();
  await expect(page.locator('#provider-setup-list-loading')).toBeVisible();
  await page.locator('#provider-setup-list-cancel').click();
  await expect(page.locator('#provider-setup-list-state')).toContainText('Listing cancelled.');
  await expect(page.locator('#provider-setup-list-results')).toHaveCount(0);
  expect(paths.list()).toHaveLength(1);
  await page.locator('#provider-setup-model-id').fill('cancelled-manual');
  await expect(page.locator('#provider-setup-model-id')).toHaveValue('cancelled-manual');

  // Start another slow listing, then edit the endpoint before it resolves.
  paths.mark();
  await page.locator('#provider-setup-list-models').click();
  await expect(page.locator('#provider-setup-list-loading')).toBeVisible();
  await page.locator('#provider-setup-endpoint').fill(`${FAKE_PROVIDER_ORIGIN}/scenario-empty/v1`);
  await page.waitForTimeout(800);
  await expect(page.locator('#provider-setup-list-results')).toHaveCount(0);
  await expect(page.locator('#provider-setup-list-empty')).toHaveCount(0);
  paths.mark();
  await page.locator('#provider-setup-list-models').click();
  await expect(page.locator('#provider-setup-list-empty')).toBeVisible();
  expect(paths.list()).toEqual(['/scenario-empty/v1/models']);
});

test('duplicate entries are deduplicated and partial paginated results keep last-known-good models', async ({
  page,
}) => {
  await createE2eVault(page);
  await openE2eProviders(page);

  await page.getByRole('button', { name: 'New provider' }).click();
  await page.locator('#provider-setup-option-custom-openai-compatible').click();
  await page
    .locator('#provider-setup-endpoint')
    .fill(`${FAKE_PROVIDER_ORIGIN}/scenario-duplicates/v1`);
  await page.locator('#provider-setup-secret').fill(SESSION_PROVIDER_SECRET);
  await page.locator('#provider-setup-list-models').click();
  await expect(page.locator('#provider-setup-list-results')).toBeVisible();
  await expect(page.locator('li[data-wire-id="family-model"]')).toHaveCount(1);
  await expect(page.locator('#provider-setup-list-duplicates')).toContainText(
    'Duplicates removed: 1',
  );
  await page.locator('#provider-setup-model-id').fill('family-model');
  await page.locator('#provider-setup-connect').click();
  await expect(page.getByText('Provider saved.')).toBeVisible();

  await page.getByRole('button', { name: 'New provider' }).click();
  await page.locator('#provider-setup-option-advanced-anthropic-compatible').click();
  await page
    .locator('#provider-setup-endpoint')
    .fill(`${FAKE_PROVIDER_ORIGIN}/scenario-partial/v1`);
  await page.locator('#provider-setup-secret').fill(SESSION_PROVIDER_SECRET);
  await page.locator('#provider-setup-list-models').click();
  const results = page.locator('#provider-setup-list-results');
  await expect(results).toContainText('Alpha model');
  await expect(results).toContainText('Gamma model');

  // Second explicit action returns a truncated partial page set; the earlier
  // last-known-good alpha/gamma models must stay visible.
  await page.locator('#provider-setup-list-models').click();
  await expect(page.locator('#provider-setup-list-truncated')).toContainText(
    'The list was truncated at the 200-model or response limit.',
  );
  await expect(results).toContainText('Alpha model');
  await expect(results).toContainText('Gamma model');
  await expect(results).toContainText('Delta 1');
});
