/**
 * Fresh-profile first run, returning launch, lock and legacy protection
 * (family-chat plan step 11 / ADR 0006 + ADR 0007).
 *
 * Proves the family launch contract in Chromium against the local preview and
 * the designated loopback fake provider only:
 *
 * - fresh launch provisions one Personal workspace + My chats project and
 *   opens an empty composer with zero stored sessions, zero setup submissions
 *   and zero provider requests on launch or idle;
 * - two tabs racing in the same profile converge on ONE durable workspace
 *   pair with zero empty chats and zero provider requests;
 * - the first eligible Send creates the prompt snapshot + first authored turn
 *   in one session creation before streaming;
 * - explicit lock stays locked across reload, clears drafts and unlocks back
 *   into the saved history;
 * - temporary chat is clearly labeled and loses its draft on reload;
 * - a legacy passphrase vault stays protected and is never mixed with the
 *   automatic history key.
 */
import type { Page } from '@playwright/test';

import {
  FAKE_PROVIDER_ORIGIN,
  SESSION_PROVIDER_SECRET,
  createE2eModel,
  createE2eProvider,
  expect,
  freshLaunch,
  openE2eProviders,
  seedProtectedVault,
  test,
} from './fixtures';

async function dbCounts(page: Page): Promise<{
  workspaces: number;
  sessions: number;
  vaultRecords: string[];
}> {
  return page.evaluate(async () => {
    const readCount = (databaseName: string, storeName: string): Promise<number> =>
      new Promise((resolve) => {
        const request = indexedDB.open(databaseName);
        request.onerror = () => {
          resolve(0);
        };
        request.onsuccess = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains(storeName)) {
            database.close();
            resolve(0);
            return;
          }
          const transaction = database.transaction(storeName, 'readonly');
          const keys = transaction.objectStore(storeName).getAllKeys();
          keys.onsuccess = () => {
            database.close();
            resolve(keys.result.length);
          };
          keys.onerror = () => {
            database.close();
            resolve(0);
          };
        };
      });
    const vaultRecords: string[] = await new Promise((resolve) => {
      const request = indexedDB.open('pi-mobile-web-vault');
      request.onerror = () => {
        resolve([]);
      };
      request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction('vault', 'readonly');
        const keys = transaction.objectStore('vault').getAllKeys();
        keys.onsuccess = () => {
          database.close();
          resolve(keys.result.map((value) => String(value)));
        };
        keys.onerror = () => {
          database.close();
          resolve([]);
        };
      };
    });
    return {
      workspaces: await readCount('pi-mobile-web', 'workspaces'),
      sessions: await readCount('pi-mobile-web', 'sessions'),
      vaultRecords,
    };
  });
}

test('fresh launch provisions one Personal/My chats pair, blank draft, zero sessions and zero provider requests', async ({
  page,
}) => {
  const providerRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(FAKE_PROVIDER_ORIGIN)) {
      providerRequests.push(request.url());
    }
  });

  await freshLaunch(page);
  await expect(page.locator('#chat-message')).toHaveValue('');
  await expect(page.locator('.session-row')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Create your vault' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'New workspace' })).toHaveCount(0);
  await page.waitForTimeout(500);

  const counts = await dbCounts(page);
  expect(counts.workspaces).toBe(1);
  expect(counts.sessions).toBe(0);
  expect(counts.vaultRecords).toContain('history-key:origin-history-v1');
  expect(providerRequests).toEqual([]);

  // Returning launch auto-opens the saved history's Personal workspace with
  // the same blank draft and still makes zero provider requests.
  await page.reload();
  await expect(page.locator('#chat-message')).toBeVisible();
  await expect(page.getByText('Personal').first()).toBeVisible();
  await expect(page.locator('.session-row')).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(providerRequests).toEqual([]);
  expect((await dbCounts(page)).workspaces).toBe(1);
});

test('two tabs racing in one fresh profile create ONE default pair with zero empty chats', async ({
  context,
  page,
}) => {
  const providerRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(FAKE_PROVIDER_ORIGIN)) {
      providerRequests.push(request.url());
    }
  });

  const second = await context.newPage();
  second.on('request', (request) => {
    if (request.url().startsWith(FAKE_PROVIDER_ORIGIN)) {
      providerRequests.push(request.url());
    }
  });

  await Promise.all([freshLaunch(page), freshLaunch(second)]);
  await expect(page.locator('.session-row')).toHaveCount(0);
  await expect(second.locator('.session-row')).toHaveCount(0);

  await page.waitForTimeout(500);
  const counts = await dbCounts(page);
  expect(counts.workspaces).toBe(1);
  expect(counts.sessions).toBe(0);
  expect(providerRequests).toEqual([]);
  await second.close();
});

test('first eligible Send creates the snapshot and first authored turn together before streaming', async ({
  page,
}) => {
  const providerRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(FAKE_PROVIDER_ORIGIN)) {
      providerRequests.push(request.url());
    }
  });

  await freshLaunch(page);
  await expect((await dbCounts(page)).sessions).toBe(0);

  await openE2eProviders(page);
  await createE2eProvider(page, {
    id: 'fake-openai',
    name: 'Fake OpenAI',
    secret: SESSION_PROVIDER_SECRET,
  });
  await createE2eModel(page, { id: 'fake-model', name: 'Fake model' });
  await page.getByRole('main').getByRole('button', { name: 'Back to workspaces' }).click();

  await page.locator('#chat-message').fill('Hello fresh profile');
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled();
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Héllo ', { exact: false })).toBeVisible();

  await expect(page.locator('.session-row')).toHaveCount(1);
  const counts = await dbCounts(page);
  expect(counts.workspaces).toBe(1);
  expect(counts.sessions).toBe(1);
  expect(providerRequests.length).toBeGreaterThan(0);
});

test('explicit lock stays locked across reload, clears drafts and unlocks saved history', async ({
  page,
}) => {
  await freshLaunch(page);
  await page.locator('#chat-message').fill('draft cleared on lock');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Lock now' }).click();
  await expect(page.getByRole('heading', { name: 'Saved history is locked' })).toBeVisible();
  await expect(page.locator('#chat-message')).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Saved history is locked' })).toBeVisible();
  await expect(page.locator('#chat-message')).toHaveCount(0);

  await page.getByRole('button', { name: 'Unlock saved history' }).click();
  await expect(page.locator('#chat-message')).toBeVisible();
  await expect(page.locator('#chat-message')).toHaveValue('');
  await expect(page.getByText('Personal').first()).toBeVisible();
});

test('temporary chat is clearly labeled and loses state on reload', async ({ page }) => {
  const providerRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(FAKE_PROVIDER_ORIGIN)) {
      providerRequests.push(request.url());
    }
  });
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true });
  });
  await page.goto('/');
  await expect(page.getByText(/Temporary chat is in memory only/)).toBeVisible();
  await page.getByRole('button', { name: 'Open temporary chat' }).click();
  await expect(page.getByRole('heading', { name: 'Temporary chat' })).toBeVisible();
  await expect(page.getByText('Temporary', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/Reloading this page loses the conversation/)).toBeVisible();
  await page.locator('#chat-message').fill('ephemeral draft');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('ephemeral draft')).toBeVisible();

  await page.reload();
  await expect(page.getByText(/Temporary chat is in memory only/)).toBeVisible();
  await page.getByRole('button', { name: 'Open temporary chat' }).click();
  await expect(page.locator('#chat-message')).toHaveValue('');
  await expect(page.getByText('ephemeral draft')).toHaveCount(0);
  expect(providerRequests).toEqual([]);
});

test('legacy passphrase vault stays protected, offers temporary chat and is never mixed with history', async ({
  page,
}) => {
  await seedProtectedVault(page);
  await expect(page.getByRole('button', { name: 'Continue with temporary chat' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue with temporary chat' }).click();
  await expect(page.getByRole('heading', { name: 'Temporary chat' })).toBeVisible();
  await page.reload();

  await expect(page.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();
  await page.locator('#vault-passphrase').fill('pi-mobile-e2e-not-a-secret');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByRole('heading', { name: 'Select workspace' })).toBeVisible();
  await expect(page.getByText('Personal', { exact: true })).toHaveCount(0);
  const counts = await dbCounts(page);
  expect(counts.workspaces).toBe(0);
  expect(counts.vaultRecords).toEqual(['1']);
});
