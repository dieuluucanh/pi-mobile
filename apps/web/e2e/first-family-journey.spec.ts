/**
 * First family journey end to end (family-chat plan step 18 / 4.3).
 *
 * Proves the integrated first-run experience in Chromium against the local
 * preview, the designated loopback fake provider and a test-only fake-origin
 * harness for the reviewed paid preset. The real preset host is derived from
 * the reviewed core preset record, never contacted, and never hard-coded in
 * this fixture; the app keeps the preset endpoint, confirmation text and
 * honest pending paid route while the transport is served by loopback.
 *
 * Raw request assertions inspect method, origin, path, query, header names and
 * body only; credential header values are reduced to booleans and never
 * stored, printed or asserted in URL strings.
 */
import type { Page } from '@playwright/test';
import { joinOpenAiResponsesUrl, providerSetupOption, t } from '@pi-mobile/core';

// @ts-expect-error - the fake provider is plain tooling JavaScript with no type declarations.
import { createFakeProvider } from '../../../tooling/fake-provider/server.mjs';
import {
  FAKE_PROVIDER_ORIGIN,
  SESSION_PROVIDER_SECRET,
  createE2eGuidedProvider,
  expect,
  freshLaunch,
  openE2eProviders,
  selectE2eProvider,
  test,
} from './fixtures';
import {
  recordBrowserRequests,
  simulatePaidPresetOverLoopback,
  type RecordedBrowserRequest,
} from './family-journey-harness';

const PRESET = providerSetupOption('openai');
if (PRESET === null) {
  throw new Error('reviewed OpenAI preset is missing');
}
const PRESET_ORIGIN = new URL(PRESET.baseUrl).origin;
const PRESET_CHAT_PATH = new URL(joinOpenAiResponsesUrl(PRESET.baseUrl)).pathname;

const HOME_ENDPOINT = `${FAKE_PROVIDER_ORIGIN}/scenario-listing-unavailable/team/v1`;
const HOME_MODEL = 'home-model';
const PRESET_MODEL = 'preset-model';

function nonAppRequests(
  requests: readonly RecordedBrowserRequest[],
  appOrigin: string,
): readonly RecordedBrowserRequest[] {
  return requests.filter((request) => request.origin !== appOrigin);
}

function expectAllowedOrigins(
  requests: readonly RecordedBrowserRequest[],
  allowed: readonly string[],
): void {
  const unexpected = [
    ...new Set(
      requests.map((request) => request.origin).filter((origin) => !allowed.includes(origin)),
    ),
  ];
  expect(unexpected).toEqual([]);
}

function providerPosts(requests: readonly RecordedBrowserRequest[]) {
  return requests.filter((request) => request.method === 'POST');
}

async function backToChat(page: Page): Promise<void> {
  await page.getByRole('button', { name: t('providers.back'), exact: true }).click();
  await expect(page.locator('#chat-message')).toBeVisible();
}

async function createProject(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const form = page.locator('form[aria-label="New project"]');
  await form.getByLabel('Project name').fill(name);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(
    page.getByRole('button', { name: `Select project: ${name}`, exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
}

async function selectProject(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: `Select project: ${name}`, exact: true }).click();
  await expect(
    page.getByRole('button', { name: `Select project: ${name}`, exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
}

function assistantMessages(page: Page) {
  return page.locator('.messages article[data-role="assistant"]');
}

function userMessages(page: Page) {
  return page.locator('.messages article[data-role="user"]');
}

test('first family journey: fresh draft, simulated paid preset, one Send, second project custom server and destination-change cancel', async ({
  page,
  appOrigin,
}) => {
  const browserRequests = recordBrowserRequests(page);
  await freshLaunch(page);

  // 1. Type a draft before opening Providers; zero provider calls leave the app.
  const firstDraft = 'First family draft before providers';
  await page.locator('#chat-message').fill(firstDraft);
  await page.waitForTimeout(250);
  expect(nonAppRequests(browserRequests.list(), appOrigin)).toEqual([]);

  const harness = await simulatePaidPresetOverLoopback(page, {
    optionId: PRESET.optionId,
    presetBaseUrl: PRESET.baseUrl,
    presetOrigin: PRESET_ORIGIN,
    appOrigin,
    loopbackOrigin: FAKE_PROVIDER_ORIGIN,
  });
  try {
    await openE2eProviders(page);
    await page.waitForTimeout(200);
    expect(nonAppRequests(browserRequests.list(), appOrigin)).toEqual([]);

    // 2. Simulated paid preset: confirm endpoint, pending paid route, fake
    // credential and model; setup sends no prompt and preserves the draft.
    await page.getByRole('button', { name: 'New provider' }).click();
    await page.locator('#provider-setup-option-openai').click();
    const disclosure = page.locator('#provider-setup-disclosure');
    await expect(disclosure).toContainText(PRESET.baseUrl);
    await expect(disclosure).toContainText(`Canonical destination: ${PRESET.baseUrl}`);
    await expect(page.locator('#provider-setup-route')).toContainText(
      t('providers.routeApprovedWeb'),
    );
    await page.locator('#provider-setup-secret').fill(SESSION_PROVIDER_SECRET);
    await page.locator('#provider-setup-model-id').fill(PRESET_MODEL);
    await page.locator('#provider-setup-model-name').fill('Preset model');
    await page.locator('#provider-setup-connect').click();
    await expect(page.getByText('Provider saved.')).toBeVisible();

    // The setup itself sent nothing to any provider and no prompt was sent.
    expect(nonAppRequests(browserRequests.list(), appOrigin)).toEqual([]);
    expect(harness.forwarded).toEqual([]);

    await backToChat(page);
    await expect(page.locator('#chat-message')).toHaveValue(firstDraft);
    await expect(page.getByRole('status').filter({ hasText: 'Sending to' })).toContainText(
      `${PRESET_ORIGIN} · OpenAI / Preset model`,
    );

    // 3. One Send streams and completes over the simulated preset origin
    // (served only by the loopback fake provider).
    browserRequests.mark();
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(assistantMessages(page)).toHaveCount(1);
    await expect(assistantMessages(page).first()).toContainText('Héllo 😀 → done');
    await expect(page.getByText('The assistant is responding...')).toHaveCount(0);
    await expect(page.locator('.session-row')).toHaveCount(1);

    const sent = browserRequests.list();
    expectAllowedOrigins(sent, [appOrigin, PRESET_ORIGIN]);
    expect(harness.errors).toEqual([]);
    expect(harness.forwarded.filter((entry) => entry.method === 'POST')).toEqual([
      { method: 'POST', path: PRESET_CHAT_PATH, status: 200 },
    ]);
    const presetPosts = providerPosts(sent).filter((request) => request.origin === PRESET_ORIGIN);
    expect(presetPosts).toHaveLength(1);
    const presetRequest = presetPosts[0]!;
    expect(presetRequest.path).toBe(PRESET_CHAT_PATH);
    expect(presetRequest.search).toBe('');
    expect(presetRequest.headerNames).toEqual(
      expect.arrayContaining(['authorization', 'content-type']),
    );
    expect(presetRequest.hasBearerAuthorization).toBe(true);
    const presetBody = JSON.parse(presetRequest.body ?? '{}') as {
      model?: string;
      stream?: boolean;
      input?: unknown;
      max_output_tokens?: number;
    };
    expect(presetBody.model).toBe(PRESET_MODEL);
    expect(presetBody.stream).toBe(true);
    expect(presetBody.max_output_tokens).toBeGreaterThan(0);
    expect(JSON.stringify(presetBody.input)).toContain(firstDraft);
    expect(presetRequest.body ?? '').not.toContain(SESSION_PROVIDER_SECRET);
    expect(sent.every((request) => request.search === '')).toBe(true);

    // Reopening the app restores one chat in the expected project/workspace.
    await page.reload();
    await expect(page.getByText('Personal').first()).toBeVisible();
    await expect(page.getByText(/My chats/).first()).toBeVisible();
    await expect(page.locator('.session-row')).toHaveCount(1);
    await page.locator('.session-row-main').click();
    await expect(userMessages(page)).toHaveCount(1);
    await expect(userMessages(page).first()).toContainText(firstDraft);
    await expect(assistantMessages(page).first()).toContainText('Héllo 😀 → done');
    await expect(page.getByRole('status').filter({ hasText: 'Sending to' })).toContainText(
      `${PRESET_ORIGIN} · OpenAI / Preset model`,
    );

    // 4. Named second project with a custom server whose listing is
    // unavailable; enter the model manually, send and return with isolation.
    await createProject(page, 'Family lab');
    await expect(page.locator('.session-row')).toHaveCount(0);
    await openE2eProviders(page);
    // Create the custom server through the explicit unavailable-listing path.
    await page.getByRole('button', { name: 'New provider' }).click();
    await page.locator('#provider-setup-option-custom-openai-compatible').click();
    await page.locator('#provider-setup-endpoint').fill(HOME_ENDPOINT);
    await page.locator('#provider-setup-secret').fill('home-fake-key');
    await page.locator('#provider-setup-list-models').click();
    await expect(page.locator('#provider-setup-list-state')).toContainText(
      t('providers.listUnavailable'),
    );
    await expect(page.locator('#provider-setup-list-results')).toHaveCount(0);
    await page.locator('#provider-setup-model-id').fill(HOME_MODEL);
    await page.locator('#provider-setup-model-name').fill('Home model');
    await page.locator('#provider-setup-connect').click();
    await expect(page.getByText('Provider saved.')).toBeVisible();
    await backToChat(page);

    // Choose the custom server model for this project's blank draft and prove
    // the provider/model selection, then send.
    await page.locator('#model-picker').selectOption({ label: 'Home model' });
    await expect(page.getByRole('status').filter({ hasText: 'Sending to' })).toContainText(
      `${FAKE_PROVIDER_ORIGIN} · Custom OpenAI-compatible server / Home model`,
    );
    browserRequests.mark();
    const secondDraft = 'Second project home message';
    await page.locator('#chat-message').fill(secondDraft);
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(assistantMessages(page)).toHaveCount(1);
    await expect(assistantMessages(page).first()).toContainText('Héllo 😀 → done');
    await expect(page.locator('.session-row')).toHaveCount(1);

    const secondRequests = browserRequests.list();
    expectAllowedOrigins(secondRequests, [appOrigin, FAKE_PROVIDER_ORIGIN]);
    const secondPosts = providerPosts(secondRequests).filter(
      (request) => request.origin === FAKE_PROVIDER_ORIGIN,
    );
    expect(secondPosts).toHaveLength(1);
    const homeRequest = secondPosts[0]!;
    expect(homeRequest.path).toBe('/scenario-listing-unavailable/team/v1/chat/completions');
    expect(homeRequest.search).toBe('');
    expect(homeRequest.headerNames).toEqual(
      expect.arrayContaining(['authorization', 'content-type']),
    );
    expect(homeRequest.hasBearerAuthorization).toBe(true);
    const homeBody = JSON.parse(homeRequest.body ?? '{}') as {
      model?: string;
      stream?: boolean;
      messages?: unknown;
    };
    expect(homeBody.model).toBe(HOME_MODEL);
    expect(homeBody.stream).toBe(true);
    expect(JSON.stringify(homeBody.messages)).toContain(secondDraft);
    expect(homeRequest.body ?? '').not.toContain('home-fake-key');
    expect(secondRequests.every((request) => request.search === '')).toBe(true);
    expect(secondRequests.some((request) => request.origin === PRESET_ORIGIN)).toBe(false);

    // Returning to the first project/chat restores its own model, destination
    // and history; the second project keeps its own session and model.
    await selectProject(page, 'My chats');
    await expect(page.locator('.session-row')).toHaveCount(1);
    await page.locator('.session-row-main').click();
    await expect(userMessages(page)).toHaveCount(1);
    await expect(userMessages(page).first()).toContainText(firstDraft);
    await expect(page.locator('#chat-message')).toHaveValue('');
    await expect(page.locator('#model-picker')).toHaveValue(/preset-model/);
    await expect(page.getByRole('status').filter({ hasText: 'Sending to' })).toContainText(
      `${PRESET_ORIGIN} · OpenAI / Preset model`,
    );

    await selectProject(page, 'Family lab');
    await expect(page.locator('.session-row')).toHaveCount(1);
    await page.locator('.session-row-main').click();
    await expect(userMessages(page)).toHaveCount(1);
    await expect(userMessages(page).first()).toContainText(secondDraft);
    await expect(page.locator('#model-picker')).toHaveValue(/home-model/);
    await expect(page.getByRole('status').filter({ hasText: 'Sending to' })).toContainText(
      `${FAKE_PROVIDER_ORIGIN} · Custom OpenAI-compatible server / Home model`,
    );

    // 5. Attempt a destination change in this existing conversation; cancel
    // with zero requests while preserving the draft and history.
    await openE2eProviders(page);
    await selectE2eProvider(page, 'Custom OpenAI-compatible server');
    await page
      .locator('#provider-endpoint')
      .fill(`${FAKE_PROVIDER_ORIGIN}/scenario-listing-unavailable/other/v1`);
    await page.locator('#provider-secret').fill('replacement-home-fake-key');
    await page
      .locator('form')
      .filter({ has: page.locator('#provider-id') })
      .getByRole('button', { name: 'Save' })
      .click();
    await expect(page.getByText('Provider saved.')).toBeVisible();
    await backToChat(page);

    browserRequests.mark();
    const cancelDraft = 'draft kept when destination change is cancelled';
    await page.locator('#chat-message').fill(cancelDraft);
    await page.getByRole('button', { name: 'Send' }).click();
    const confirmation = page.locator('#destination-change-confirm');
    await expect(confirmation).toBeVisible();
    await expect(confirmation).toContainText(t('chat.destinationChangeTitle'));
    await expect(confirmation).toContainText('/scenario-listing-unavailable/team/v1');
    await expect(confirmation).toContainText('/scenario-listing-unavailable/other/v1');
    await expect(confirmation).toContainText(t('chat.destinationChangeHistory'));
    await expect(page.locator('#chat-message')).toHaveValue(cancelDraft);
    expect(nonAppRequests(browserRequests.list(), appOrigin)).toEqual([]);

    await page.locator('#destination-change-cancel-button').click();
    await expect(confirmation).toHaveCount(0);
    await expect(page.locator('#chat-message')).toHaveValue(cancelDraft);
    await expect(userMessages(page)).toHaveCount(1);
    await expect(assistantMessages(page)).toHaveCount(1);
    expect(nonAppRequests(browserRequests.list(), appOrigin)).toEqual([]);
    expect(harness.forwarded.filter((entry) => entry.method === 'POST')).toHaveLength(1);
  } finally {
    await harness.close();
  }
});

test('an unavailable home server never falls back to another provider with the same model name', async ({
  page,
  appOrigin,
}) => {
  const second = createFakeProvider({ defaultScenario: 'ok', slowDelayMs: 10 });
  const secondOrigin = await second.listen(0);
  const browserRequests = recordBrowserRequests(page);
  try {
    await freshLaunch(page);
    await openE2eProviders(page);
    await createE2eGuidedProvider(page, {
      optionId: 'custom-openai-compatible',
      endpoint: `${FAKE_PROVIDER_ORIGIN}/scenario-404/v1`,
      secret: 'home-outage-fake-key',
      modelId: 'shared-model',
      modelName: 'Shared model',
    });
    await createE2eGuidedProvider(page, {
      optionId: 'custom-openai-compatible',
      endpoint: `${secondOrigin}/paid/v1`,
      secret: 'other-paid-fake-key',
      modelId: 'shared-model',
      modelName: 'Shared model',
    });
    await backToChat(page);

    // Explicitly target the first (home) provider/model by its stable option
    // value; both providers expose the same model wire id and display name.
    await page.locator('#model-picker').selectOption({ value: 'custom-openai\u0000shared-model' });
    await expect(page.getByRole('status').filter({ hasText: 'Sending to' })).toContainText(
      `${FAKE_PROVIDER_ORIGIN} · Custom OpenAI-compatible server / Shared model`,
    );
    browserRequests.mark();
    await page.locator('#chat-message').fill('outage must never use the other provider');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByRole('alert')).toContainText('The provider returned an HTTP error.');

    const requests = browserRequests.list();
    expectAllowedOrigins(requests, [appOrigin, FAKE_PROVIDER_ORIGIN]);
    expect(requests.some((request) => request.origin === secondOrigin)).toBe(false);
    const posts = providerPosts(requests);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.origin).toBe(FAKE_PROVIDER_ORIGIN);
    expect(posts[0]!.path).toBe('/scenario-404/v1/chat/completions');
    expect(posts[0]!.search).toBe('');
    expect(posts[0]!.hasBearerAuthorization).toBe(true);
    expect(posts[0]!.body ?? '').not.toContain('home-outage-fake-key');
    expect(requests.every((request) => request.search === '')).toBe(true);

    // The second provider origin received no request at all, and its recorder
    // stayed bounded to the four documented fields with no secret values.
    expect(second.requests).toEqual([]);
    expect(JSON.stringify(second.requests)).not.toContain('other-paid-fake-key');
  } finally {
    await second.close();
  }
});
