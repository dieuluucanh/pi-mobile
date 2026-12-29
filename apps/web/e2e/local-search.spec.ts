/**
 * Local saved-chat search invalidation and offline boundary (plan step 14).
 *
 * The provider and model are configured only to prove that merely opening and
 * searching saved chats makes no provider request. No message is sent. The
 * regression starts a search for a saved title and immediately types a newer
 * query: the old run must be cancelled and must never paint its stale result.
 */
import type { Page } from '@playwright/test';

import {
  FAKE_PROVIDER_ORIGIN,
  SESSION_PROVIDER_SECRET,
  createE2eModel,
  createE2eProvider,
  createE2eVault,
  createE2eWorkspace,
  expect,
  openE2eProviders,
  openE2eWorkspace,
  test,
} from './fixtures';

async function openChat(page: Page): Promise<void> {
  await createE2eVault(page);
  await openE2eProviders(page);
  await createE2eProvider(page, {
    id: 'fake-openai',
    name: 'Fake OpenAI',
    secret: SESSION_PROVIDER_SECRET,
  });
  await createE2eModel(page, { id: 'fake-model', name: 'Fake model' });
  await page.getByRole('main').getByRole('button', { name: 'Back to workspaces' }).click();
  await createE2eWorkspace(page, 'Local search workspace');
  await openE2eWorkspace(page, 'Local search workspace');
  await page.locator('#new-session-use-case').selectOption('general');
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(page.locator('.session-row')).toHaveCount(1);
  await expect(page.locator('#chat-message')).toBeVisible();
}

test('a newer query cancels the active local search and paints no stale result', async ({
  page,
}) => {
  const providerRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(FAKE_PROVIDER_ORIGIN)) {
      providerRequests.push(request.url());
    }
  });

  await openChat(page);
  await page.getByRole('button', { name: 'Rename session' }).click();
  await page.getByLabel('Session title').fill('Zebra saved title');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Zebra saved title' })).toBeVisible();

  await page.getByRole('button', { name: 'Search chats' }).click();
  const dialog = page.getByRole('dialog', { name: 'Search chats' });
  await dialog.locator('#search-query').fill('zebra');
  await dialog.getByRole('button', { name: 'Search', exact: true }).click();

  // The input remains editable while the repository scan is in flight. This
  // is a newer query, not a new explicit Search submission: it must invalidate
  // the older run immediately and return the panel to the idle state.
  await dialog.locator('#search-query').fill('quokka');
  await page.waitForTimeout(500);

  await expect(dialog.locator('#search-query')).toHaveValue('quokka');
  await expect(
    dialog.getByText('Nothing has been searched yet. Enter a query to search saved chats.'),
  ).toBeVisible();
  await expect(dialog.getByRole('list')).toHaveCount(0);
  expect(providerRequests).toEqual([]);
});

test('local search shows saved title/archive matches, excludes incognito and deleted chats, and makes zero provider requests', async ({
  page,
}) => {
  const providerRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(FAKE_PROVIDER_ORIGIN)) {
      providerRequests.push(request.url());
    }
  });

  await openChat(page);
  await page.getByRole('button', { name: 'Rename session' }).click();
  await page.getByLabel('Session title').fill('Zebra saved title');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Zebra saved title' })).toBeVisible();

  const openSearch = async () => {
    await page.getByRole('button', { name: 'Search chats' }).first().click();
    return page.getByRole('dialog', { name: 'Search chats' });
  };

  let dialog = await openSearch();
  await dialog.locator('#search-query').fill('zebra');
  await dialog.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Open chat: Zebra saved title' })).toBeVisible();
  await expect(dialog.getByText('Title match')).toBeVisible();
  await expect(dialog.getByText(/Local search on this device only/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('button', { name: 'Archive session' }).click();
  await expect(page.getByRole('button', { name: 'Unarchive session' })).toBeVisible();
  dialog = await openSearch();
  await dialog.locator('#search-include-archived').check();
  await dialog.locator('#search-query').fill('archived');
  await dialog.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(dialog.getByText('Archived-state match')).toBeVisible();
  await expect(dialog.getByText('Archived', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('button', { name: 'Delete session' }).click();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByText('No sessions yet.')).toBeVisible();
  dialog = await openSearch();
  await dialog.locator('#search-query').fill('zebra');
  await dialog.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(dialog.getByText(/No saved chats matched on this device/)).toBeVisible();
  await expect(dialog.getByRole('list')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('button', { name: 'New incognito chat' }).click();
  await expect(page.locator('#chat-message')).toBeVisible();
  await page.locator('#chat-message').fill('ephemeral never stored');
  dialog = await openSearch();
  await dialog.locator('#search-query').fill('ephemeral');
  await dialog.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(dialog.getByText(/No saved chats matched on this device/)).toBeVisible();
  await expect(dialog.getByRole('list')).toHaveCount(0);
  expect(providerRequests).toEqual([]);
});
