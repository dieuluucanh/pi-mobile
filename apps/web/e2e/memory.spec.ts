/**
 * Memory viewer end-to-end flow.
 *
 * One workspace with memory enabled remembers an item, reloads to prove it
 * persisted, edits it, pins it, deletes the unpinned remainder while keeping
 * the pinned item, then deletes the pinned item. A second workspace proves the
 * viewer never shows another workspace's non-global record, while a global
 * record is shown only after the user explicitly includes global memory and
 * can be pinned, edited and deleted from there.
 *
 * Every test runs in a fresh browser context, so IndexedDB starts empty.
 */
import type { Page } from '@playwright/test';

import { createE2eVault, expect, openE2eWorkspace, test, unlockE2eVault } from './fixtures';

const WORKSPACE_A = 'Memory workspace A';
const WORKSPACE_B = 'Memory workspace B';

/** Create a workspace whose memory ceiling is global and which allows global memory. */
async function createMemoryWorkspace(page: Page, name: string): Promise<void> {
  await page.locator('#workspace-name').fill(name);
  await page.locator('#workspace-memory-scope').selectOption('global');
  await page.locator('#workspace-allow-global-memory').check();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Workspace saved.')).toBeVisible();
}

async function openMemory(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Memory', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Memory', level: 2 })).toBeVisible();
}

/** Reload, unlock with the documented fake passphrase and reopen the workspace memory. */
async function reloadIntoMemory(page: Page, workspace: string): Promise<void> {
  await page.reload();
  await unlockE2eVault(page);
  await openE2eWorkspace(page, workspace);
  await openMemory(page);
}

function memoryRow(page: Page, title: string) {
  return page.locator('.memory-row').filter({ hasText: title });
}

async function createMemory(
  page: Page,
  input: { title: string; body: string; scope?: 'workspace' | 'global' },
): Promise<void> {
  await page.getByRole('button', { name: 'Remember this' }).click();
  await page.locator('#memory-create-title').fill(input.title);
  await page.locator('#memory-create-body').fill(input.body);
  if (input.scope !== undefined) {
    await page.locator('#memory-create-scope').selectOption(input.scope);
  }
  await page.getByRole('button', { name: 'Save memory' }).click();
  await expect(memoryRow(page, input.title)).toBeVisible();
}

async function backToWorkspaces(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByRole('button', { name: 'Select workspace' }).click();
  await expect(page.getByRole('heading', { name: 'Select workspace' })).toBeVisible();
}

test('memory persists, edits, pins, deletes and respects workspace scope', async ({ page }) => {
  await page.goto('/');
  await createE2eVault(page);
  await createMemoryWorkspace(page, WORKSPACE_A);
  await openE2eWorkspace(page, WORKSPACE_A);
  await openMemory(page);

  // Remember one item, then prove it survives a reload.
  await createMemory(page, { title: 'Alpha', body: 'Alpha body' });
  await reloadIntoMemory(page, WORKSPACE_A);
  await expect(memoryRow(page, 'Alpha')).toBeVisible();

  // On-demand body view, then edit title, body and tags.
  await memoryRow(page, 'Alpha').getByRole('button', { name: 'View' }).click();
  await expect(page.locator('.memory-body')).toHaveText('Alpha body');
  await memoryRow(page, 'Alpha').getByRole('button', { name: 'Edit' }).click();
  await page.locator('#memory-edit-title').fill('Alpha edited');
  await page.locator('#memory-edit-body').fill('Alpha edited body');
  await page.locator('#memory-edit-tags').fill('one, two');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(memoryRow(page, 'Alpha edited')).toBeVisible();
  await expect(memoryRow(page, 'Alpha edited').getByText('one')).toBeVisible();
  await expect(memoryRow(page, 'Alpha edited').getByText('two')).toBeVisible();

  // Pin it, add an unpinned item and delete every unpinned item.
  await memoryRow(page, 'Alpha edited').getByRole('button', { name: 'Pin' }).click();
  await expect(
    memoryRow(page, 'Alpha edited').getByRole('button', { name: 'Unpin' }),
  ).toBeVisible();
  await createMemory(page, { title: 'Beta', body: 'Beta body' });
  await page.getByRole('button', { name: 'Delete all unpinned' }).click();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(memoryRow(page, 'Beta')).toHaveCount(0);
  await expect(memoryRow(page, 'Alpha edited')).toBeVisible();

  // Delete the pinned item itself.
  await memoryRow(page, 'Alpha edited').getByRole('button', { name: 'Delete memory' }).click();
  await memoryRow(page, 'Alpha edited').getByRole('button', { name: 'Confirm' }).click();
  await expect(memoryRow(page, 'Alpha edited')).toHaveCount(0);

  // One workspace-scoped and one global record in workspace A.
  await createMemory(page, { title: 'First local', body: 'A workspace record' });
  await createMemory(page, {
    title: 'Global note',
    body: 'A global record',
    scope: 'global',
  });

  // Workspace B never sees A's non-global record; the global one needs the
  // explicit include toggle.
  await backToWorkspaces(page);
  await createMemoryWorkspace(page, WORKSPACE_B);
  await openE2eWorkspace(page, WORKSPACE_B);
  await openMemory(page);
  await createMemory(page, { title: 'Second local', body: 'B workspace record' });
  await expect(memoryRow(page, 'First local')).toHaveCount(0);
  await expect(memoryRow(page, 'Global note')).toHaveCount(0);

  await page.getByRole('checkbox', { name: 'Include global memory' }).check();
  await expect(memoryRow(page, 'Global note')).toBeVisible();
  await expect(memoryRow(page, 'First local')).toHaveCount(0);

  // Pin, edit and delete the global record from workspace B.
  await memoryRow(page, 'Global note').getByRole('button', { name: 'Pin' }).click();
  await expect(memoryRow(page, 'Global note').getByRole('button', { name: 'Unpin' })).toBeVisible();
  await memoryRow(page, 'Global note').getByRole('button', { name: 'View' }).click();
  await memoryRow(page, 'Global note').getByRole('button', { name: 'Edit' }).click();
  await page.locator('#memory-edit-title').fill('Global edited');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(memoryRow(page, 'Global edited')).toBeVisible();

  await memoryRow(page, 'Global edited').getByRole('button', { name: 'Delete memory' }).click();
  await memoryRow(page, 'Global edited').getByRole('button', { name: 'Confirm' }).click();
  await expect(memoryRow(page, 'Global edited')).toHaveCount(0);
});
