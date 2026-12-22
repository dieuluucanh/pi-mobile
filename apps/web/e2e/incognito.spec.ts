/**
 * Incognito chat end to end.
 *
 * Starts an ephemeral chat, proves the visible chip and that the remember
 * action is absent, sends one turn against the fake provider (so streaming is
 * real, not stubbed), then reloads and checks that nothing survived: no session
 * entry in the workspace list and no memory record in the viewer.
 *
 * Each test runs in a fresh browser context, so IndexedDB starts empty.
 */
import {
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

const WORKSPACE = 'Incognito workspace';

test('incognito streams a turn but persists no session and no memory', async ({ page }) => {
  await page.goto('/');
  await createE2eVault(page);

  await openE2eProviders(page);
  await createE2eProvider(page, {
    id: 'fake-openai',
    name: 'Fake OpenAI',
    secret: SESSION_PROVIDER_SECRET,
  });
  await createE2eModel(page, { id: 'fake-model', name: 'Fake model' });

  await page.getByRole('main').getByRole('button', { name: 'Back to workspaces' }).click();
  await createE2eWorkspace(page, WORKSPACE);
  await openE2eWorkspace(page, WORKSPACE);

  await page.getByRole('button', { name: 'New incognito chat' }).click();

  // The visible, announced chip and the hint; no remember action.
  const chip = page.locator('.chip-badge[aria-live="polite"]').filter({ hasText: 'Incognito' });
  await expect(chip).toBeVisible();
  await expect(
    page.getByText('Incognito chats are not saved and never write memory.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remember this' })).toHaveCount(0);

  // A normal turn against the fake provider streams a reply.
  await page.locator('#chat-message').fill('Hello incognito');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Héllo ', { exact: false })).toBeVisible();

  // Reload: the ephemeral session is gone, not merely hidden.
  await page.reload();
  await unlockE2eVault(page);
  await openE2eWorkspace(page, WORKSPACE);
  await expect(page.getByText('No sessions yet.')).toBeVisible();
  await expect(page.locator('.session-row')).toHaveCount(0);

  // And the incognito turn wrote no memory record.
  await page.getByRole('button', { name: 'Memory', exact: true }).click();
  await expect(page.getByText('No memories yet.')).toBeVisible();
});
