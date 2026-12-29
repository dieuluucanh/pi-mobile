/**
 * Streaming chat end to end.
 *
 * The fake provider runs the `slow` scenario, so the assistant stream stays
 * open long enough to read a streamed delta and press Stop. Nothing is stubbed
 * and no certificate error is ignored: the only provider peer is the loopback
 * plain-HTTP fake provider started by `playwright.config.ts`.
 */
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
  unlockE2eVault,
} from './fixtures';
import type { Page } from '@playwright/test';

test('a streamed reply appears and Stop aborts it', async ({ page }) => {
  await createE2eVault(page);

  await openE2eProviders(page);
  await createE2eProvider(page, {
    id: 'fake-openai',
    name: 'Fake OpenAI',
    secret: SESSION_PROVIDER_SECRET,
  });
  await createE2eModel(page, { id: 'fake-model', name: 'Fake model' });

  await page.getByRole('main').getByRole('button', { name: 'Back to workspaces' }).click();
  await createE2eWorkspace(page, 'Chat workspace');
  await openE2eWorkspace(page, 'Chat workspace');

  await page.locator('#new-session-use-case').selectOption('general');
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(page.locator('.session-row')).toHaveCount(1);

  // The canonical destination origin is visible before sending.
  await expect(page.getByRole('status').filter({ hasText: 'Sending to' })).toContainText(
    FAKE_PROVIDER_ORIGIN,
  );

  await page.locator('#chat-message').fill('Hello fake provider');
  await page.getByRole('button', { name: 'Send' }).click();

  // A streamed delta arrived from the fake provider's scripted SSE.
  await expect(page.getByText('Héllo ', { exact: false })).toBeVisible();

  await page.getByRole('button', { name: 'Stop' }).click();

  // The turn is recorded as stopped and the saved reply is marked partial.
  await expect(page.getByText('Stopped.')).toBeVisible();
  await expect(
    page.getByText('The reply was interrupted. Only part of it was saved.'),
  ).toBeVisible();
});

/**
 * Shared setup for the draft/finalization proofs: vault, loopback fake
 * provider with one model, a workspace and one open chat.
 */
async function openChatWithFakeProvider(page: Page, name: string) {
  await createE2eVault(page);
  await openE2eProviders(page);
  await createE2eProvider(page, {
    id: 'fake-openai',
    name: 'Fake OpenAI',
    secret: SESSION_PROVIDER_SECRET,
  });
  await createE2eModel(page, { id: 'fake-model', name: 'Fake model' });
  await page.getByRole('main').getByRole('button', { name: 'Back to workspaces' }).click();
  await createE2eWorkspace(page, name);
  await openE2eWorkspace(page, name);
  await page.locator('#new-session-use-case').selectOption('general');
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(page.locator('.session-row')).toHaveCount(1);
  await expect(page.getByRole('status').filter({ hasText: 'Sending to' })).toContainText(
    FAKE_PROVIDER_ORIGIN,
  );
}

test('an unsent draft survives a trip to Providers and back', async ({ page }) => {
  await openChatWithFakeProvider(page, 'Draft workspace');

  await page.locator('#chat-message').fill('keep my sentence');

  // Opening Settings unmounts the chat screen; the draft must come back
  // intact when the chat is reopened. (Keeping the chat itself mounted
  // through sheets is the later shell task 3.2.)
  await page.getByRole('button', { name: 'Providers', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Providers', level: 2 })).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Back to workspaces' }).click();
  await page.locator('.session-row').first().locator('.session-row-main').click();

  await expect(page.locator('#chat-message')).toHaveValue('keep my sentence');
});

test('a vault lock clears the unsent draft', async ({ page }) => {
  await openChatWithFakeProvider(page, 'Lock workspace');
  await page.locator('#chat-message').fill('gone after lock');

  // Reloading the unlocked app returns to the locked vault: the in-memory
  // key is dropped, which is the web lock today, and every unsent draft
  // clears with it.
  await page.reload();
  await unlockE2eVault(page);
  await openE2eWorkspace(page, 'Lock workspace');
  await page.locator('.session-row').first().locator('.session-row-main').click();

  await expect(page.locator('#chat-message')).toHaveValue('');
});

test('a Stop race leaves exactly one assistant entry, before and after reload', async ({
  page,
}) => {
  await openChatWithFakeProvider(page, 'Finalize workspace');

  await page.locator('#chat-message').fill('race the stop');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Héllo ', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByText('Stopped.')).toBeVisible();

  // Exactly one user message and ONE assistant entry (the partial reply).
  await expect(page.locator('.messages article[data-role="user"]')).toHaveCount(1);
  await expect(page.locator('.messages article[data-role="assistant"]')).toHaveCount(1);

  // The same single pair is what was durably written, not just rendered.
  await page.reload();
  await unlockE2eVault(page);
  await openE2eWorkspace(page, 'Finalize workspace');
  await page.locator('.session-row').first().locator('.session-row-main').click();
  await expect(page.locator('.messages article[data-role="user"]')).toHaveCount(1);
  await expect(page.locator('.messages article[data-role="assistant"]')).toHaveCount(1);
});
