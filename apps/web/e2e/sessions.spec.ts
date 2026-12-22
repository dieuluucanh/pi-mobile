/**
 * Two-session persistence flow.
 *
 * A fixed Playwright clock is advanced between actions so every `updatedAt`
 * the store records is distinct and the list order is predictable. The test
 * creates a vault and workspace, creates two sessions (one researcher, whose
 * visible active label is asserted), appends a message, reloads, unlocks with
 * the same documented fake passphrase, and checks that both titles survive in
 * `updatedAt DESC, id ASC` order before renaming and archiving one.
 *
 * A second test forces equal timestamps and proves the `id ASC` tie-break on
 * its own. Each test runs in a fresh browser context, so IndexedDB starts
 * empty and nothing leaks between them.
 */
import type { Page } from '@playwright/test';

import {
  SESSION_PROVIDER_SECRET,
  TEST_PASSPHRASE,
  createE2eModel,
  createE2eProvider,
  expect,
  openE2eProviders,
  test,
} from './fixtures';

const START = new Date('2026-12-13T12:00:00.000Z');
const MINUTE = 60_000;

async function createVault(page: Page): Promise<void> {
  await page.locator('#vault-passphrase-new').fill(TEST_PASSPHRASE);
  await page.locator('#vault-passphrase-confirmation').fill(TEST_PASSPHRASE);
  await page.getByRole('button', { name: 'Create vault' }).click();
  await expect(page.getByRole('heading', { name: 'New workspace' })).toBeVisible();
}

async function unlockVault(page: Page): Promise<void> {
  await page.locator('#vault-passphrase').fill(TEST_PASSPHRASE);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByRole('heading', { name: 'Select workspace' })).toBeVisible();
}

async function createWorkspace(page: Page, name: string): Promise<void> {
  await page.locator('#workspace-name').fill(name);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Workspace saved.')).toBeVisible();
}

async function openWorkspace(page: Page, name: string): Promise<void> {
  await page
    .getByRole('listitem')
    .filter({ hasText: name })
    .getByRole('button', { name: 'Select workspace' })
    .click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

/** The active-label chip of the open session, not the sidebar selector's. */
function activeUseCaseChip(page: Page) {
  return page.locator('section[aria-labelledby="chat-title"] .chip').filter({ hasText: 'Active:' });
}

async function createSession(page: Page, useCase: 'general' | 'researcher'): Promise<void> {
  await page.locator('#new-session-use-case').selectOption(useCase);
  await page.getByRole('button', { name: 'New session' }).click();
  const label = useCase === 'researcher' ? 'Researcher' : 'General';
  await expect(activeUseCaseChip(page)).toHaveText(`Active: ${label}`);
}

async function selectSession(page: Page, title: string): Promise<void> {
  await page
    .locator('.session-row')
    .filter({ hasText: title })
    .locator('.session-row-main')
    .click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

async function renameActiveSession(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: 'Rename session' }).click();
  await page.getByLabel('Session title').fill(title);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

test('two sessions survive a reload and list newest first', async ({ page }) => {
  await page.clock.install({ time: START });
  await page.goto('/');
  await createVault(page);
  // A send needs a provider and a model: the fake provider is the one designated
  // peer, and its secret stays session-only (this test never re-sends after the
  // reload).
  await openE2eProviders(page);
  await createE2eProvider(page, {
    id: 'fake-openai',
    name: 'Fake OpenAI',
    secret: SESSION_PROVIDER_SECRET,
  });
  await createE2eModel(page, { id: 'fake-model', name: 'Fake model' });
  await page.getByRole('main').getByRole('button', { name: 'Back to workspaces' }).click();
  await createWorkspace(page, 'E2E workspace');
  await openWorkspace(page, 'E2E workspace');

  await page.clock.fastForward(MINUTE);
  await createSession(page, 'researcher');
  await renameActiveSession(page, 'Alpha');

  await page.clock.fastForward(MINUTE);
  await createSession(page, 'general');
  await renameActiveSession(page, 'Beta');

  await page.clock.fastForward(MINUTE);
  await page.locator('#chat-message').fill('A persisted message');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('A persisted message')).toBeVisible();
  // The fake provider's scripted reply arrived, so the turn completed. (The Web
  // shell has no "Message sent." status; the assistant text is the real signal.)
  await expect(page.getByText('Héllo ', { exact: false })).toBeVisible();

  await page.reload();
  await unlockVault(page);
  await openWorkspace(page, 'E2E workspace');

  // Beta was updated last (message), so it comes first; both titles survived.
  await expect(page.locator('.session-row-title')).toHaveText(['Beta', 'Alpha']);
  await selectSession(page, 'Beta');
  await expect(page.getByText('A persisted message')).toBeVisible();

  // Ten minutes clears every timestamp written before the reload whether or
  // not the fake clock kept its value across the navigation.
  await page.clock.fastForward(10 * MINUTE);
  await selectSession(page, 'Alpha');
  await renameActiveSession(page, 'Alpha renamed');
  await expect(page.locator('.session-row-title')).toHaveText(['Alpha renamed', 'Beta']);

  await page.clock.fastForward(10 * MINUTE);
  await selectSession(page, 'Beta');
  await page.getByRole('button', { name: 'Archive session' }).click();
  await expect(page.getByRole('button', { name: 'Unarchive session' })).toBeVisible();
  await expect(page.locator('.session-row-title')).toHaveText(['Beta', 'Alpha renamed']);
  await expect(
    page.locator('.session-row').filter({ hasText: 'Beta' }).locator('.session-row-meta'),
  ).toContainText('Archived');
});

test('equal updatedAt values are ordered by session id ASC', async ({ page }) => {
  // Decreasing ids: the session created last gets the smaller id, so a plain
  // insertion order would show it last while the id ASC tie-break shows it
  // first.
  await page.addInitScript(() => {
    let counter = 0;
    Object.defineProperty(Crypto.prototype, 'randomUUID', {
      configurable: true,
      value: () => {
        counter += 1;
        return `00000000-0000-4000-8000-${String(1000 - counter).padStart(12, '0')}`;
      },
    });
  });
  await page.clock.install({ time: START });
  await page.goto('/');
  await page.clock.setFixedTime(START);
  await createVault(page);
  await createWorkspace(page, 'Tie-break workspace');
  await openWorkspace(page, 'Tie-break workspace');

  // The fixed clock forces both sessions to the same updatedAt.
  await createSession(page, 'general');
  await createSession(page, 'researcher');
  await expect(page.locator('.session-row-title')).toHaveText([
    'Untitled session',
    'Untitled session',
  ]);

  await page.locator('.session-row-main').nth(0).click();
  await expect(activeUseCaseChip(page)).toHaveText('Active: Researcher');
  await page.locator('.session-row-main').nth(1).click();
  await expect(activeUseCaseChip(page)).toHaveText('Active: General');
});
