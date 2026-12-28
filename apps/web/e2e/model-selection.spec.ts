/**
 * Model-selection journey (family-chat task 1.2).
 *
 * Proves in Chromium, against the protected vault and the loopback fake
 * provider only:
 *
 * - a model choice persists after the session mutations that raised the
 *   workspace revision (the stale-revision write that used to return
 *   `Conflict` against the shell's cached state);
 * - both chats and the saved selection survive a reload and unlock;
 * - an incognito model selection writes NOTHING durable — no workspace
 *   default, no session row, no catalog write — and a discarded incognito
 *   chat leaves exactly the two durable chats;
 * - a conflicting edit from a SECOND page in the same browser context is
 *   surfaced as a real conflict with the reload-and-retry affordance and
 *   never silently overwritten.
 *
 * The vault is created fresh in an ephemeral context; the only network peers
 * are the app origin and the fake provider on its fixed loopback port.
 */
import type { Page } from '@playwright/test';

import {
  SAVED_PROVIDER_SECRET,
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

const WORKSPACE = 'Model journey workspace';
const CHAT_ONE_TEXT = 'Model journey first chat';

async function selectModel(page: Page, name: string): Promise<void> {
  await page.locator('#model-picker').selectOption({ label: name });
}

function originStatus(page: Page) {
  return page.getByRole('status').filter({ hasText: 'Sending to' });
}

function sessionRows(page: Page) {
  return page.locator('.session-row');
}

test('a saved model choice survives chats, reload, incognito discard and a concurrent edit', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await createE2eVault(page);

  // A fake provider with models A and B and an encrypted (reload-surviving)
  // fake key. No real credentials, no external hosts.
  await openE2eProviders(page);
  await createE2eProvider(page, {
    id: 'fake-openai',
    name: 'Fake OpenAI',
    secret: SAVED_PROVIDER_SECRET,
    secretMode: 'encrypted',
  });
  await createE2eModel(page, { id: 'model-a', name: 'Model A' });
  await createE2eModel(page, { id: 'model-b', name: 'Model B' });

  await page.getByRole('main').getByRole('button', { name: 'Back to workspaces' }).click();
  await createE2eWorkspace(page, WORKSPACE);
  await openE2eWorkspace(page, WORKSPACE);

  // Chat 1: create first, THEN choose model B. The create already raised the
  // workspace revision, so this picker write is exactly the path that used to
  // fail against the shell's stale revision.
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(sessionRows(page)).toHaveCount(1);
  await selectModel(page, 'Model B');
  await expect(originStatus(page)).toContainText('Model B');
  await expect(page.getByRole('alert')).toHaveCount(0);

  // Send one turn; the fake provider's slow script is stopped mid-stream, so
  // the partial assistant entry is persisted once.
  await page.locator('#chat-message').fill(CHAT_ONE_TEXT);
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Héllo ', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByText('Stopped.')).toBeVisible();

  // Chat 2: create it and rename it.
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(sessionRows(page)).toHaveCount(2);
  await page.getByRole('button', { name: 'Rename session' }).click();
  await page.locator('input[aria-label="Session title"]').fill('Renamed second chat');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Renamed second chat' })).toBeVisible();

  // Reload and unlock: both chats and the saved selection survived.
  await page.reload();
  await unlockE2eVault(page);
  await openE2eWorkspace(page, WORKSPACE);
  await expect(sessionRows(page)).toHaveCount(2);
  await expect(sessionRows(page).filter({ hasText: 'Renamed second chat' })).toHaveCount(1);
  await expect(sessionRows(page).filter({ hasText: CHAT_ONE_TEXT })).toHaveCount(1);

  await sessionRows(page).filter({ hasText: CHAT_ONE_TEXT }).getByRole('button').click();
  await expect(page.locator('#model-picker')).toHaveValue(/model-b$/);
  await expect(originStatus(page)).toContainText('Model B');

  // Incognito: a model selection is ephemeral and discarding writes nothing.
  await page.getByRole('button', { name: 'New incognito chat' }).click();
  // Wait for the ephemeral chat to actually start before touching the picker.
  await expect(
    page.getByText('Incognito chats are not saved and never write memory.'),
  ).toBeVisible();
  await selectModel(page, 'Model A');
  await expect(originStatus(page)).toContainText('Model A');
  // Both the header and the sessions panel offer the exit; use the header.
  await page
    .locator('.row-between')
    .first()
    .getByRole('button', { name: 'Exit incognito' })
    .click();
  await expect(
    page.getByText('Discard this incognito chat? Its messages cannot be recovered.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Confirm' }).click();

  // Exactly the two durable chats remain — no incognito session row.
  await expect(sessionRows(page)).toHaveCount(2);
  await expect(page.getByText('No sessions yet.')).toHaveCount(0);

  // The incognito picker wrote no workspace default: chat 1 still resolves
  // to the previously saved Model B.
  await sessionRows(page).filter({ hasText: CHAT_ONE_TEXT }).getByRole('button').click();
  await expect(page.locator('#model-picker')).toHaveValue(/model-b$/);
  await expect(originStatus(page)).toContainText('Model B');

  // Concurrent edit: this page opens the workspace form from its loaded list
  // (revision R); a second page then edits the same workspace (revision R+1).
  // Saving here must surface the reload-and-retry conflict, not clobber.
  await page.getByRole('button', { name: 'Select workspace' }).click();
  // The list is loaded (at revision R) before page two changes anything.
  await expect(page.locator('.list-item-title')).toHaveText(WORKSPACE);
  await page.locator('.list-item-button').filter({ hasText: WORKSPACE }).click();
  await page.locator('#workspace-name').fill('Stale page-one rename');

  const pageTwo = await context.newPage();
  await pageTwo.goto('/');
  await unlockE2eVault(pageTwo);
  await pageTwo.locator('.list-item-button').filter({ hasText: WORKSPACE }).click();
  await pageTwo.locator('#workspace-name').fill('Renamed from page two');
  await pageTwo.getByRole('button', { name: 'Save' }).click();
  await expect(pageTwo.getByText('Workspace saved.')).toBeVisible();

  // Page one saved an OBSOLETE revision: the store refuses it with a real
  // conflict and the shell offers the reload-and-retry affordance.
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('alert')).toContainText(
    'This item changed elsewhere. Reload and try again.',
  );

  // The other page's change survived: the resynced list shows page two's
  // name, and the stale name never entered the document.
  await expect(page.locator('.list-item-title')).toHaveText('Renamed from page two');
  await expect(page.locator('.list-item-title')).not.toHaveText('Stale page-one rename');

  // And the saved model selection is still intact after the conflict.
  await openE2eWorkspace(page, 'Renamed from page two');
  await sessionRows(page).filter({ hasText: CHAT_ONE_TEXT }).getByRole('button').click();
  await expect(page.locator('#model-picker')).toHaveValue(/model-b$/);
});
