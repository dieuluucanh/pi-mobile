import {
  createE2eWorkspace,
  createE2eVault,
  expect,
  openE2eWorkspace,
  test,
  unlockE2eVault,
} from './fixtures';

async function openSettings(page: Parameters<typeof openE2eWorkspace>[0]): Promise<void> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
}

test('memory Markdown is previewed before explicit download and deletion warns about snapshots', async ({
  page,
}) => {
  await page.goto('/');
  await createE2eVault(page);
  await page.locator('#workspace-name').fill('Privacy memory');
  await page.locator('#workspace-memory-scope').selectOption('global');
  await page.locator('#workspace-allow-global-memory').check();
  await page.getByRole('button', { name: 'Save' }).click();
  await openE2eWorkspace(page, 'Privacy memory');
  await page.getByRole('button', { name: 'Memory', exact: true }).click();
  await page.getByRole('button', { name: 'Remember this' }).click();
  await page.locator('#memory-create-title').fill('Synthetic note');
  await page.locator('#memory-create-body').fill('Synthetic body');
  await page.getByRole('button', { name: 'Save memory' }).click();

  const row = page.locator('.memory-row').filter({ hasText: 'Synthetic note' });
  await row.getByRole('button', { name: 'View' }).click();
  await row.getByRole('button', { name: 'Preview Markdown' }).click();
  await expect(page.locator('pre').filter({ hasText: 'Synthetic body' }).last()).toBeVisible();
  const download = page.waitForEvent('download');
  await row.getByRole('link', { name: 'Export Markdown' }).click();
  // Browsers sanitize the logical memory/<id>.md path to a flat download name.
  expect((await download).suggestedFilename()).toMatch(/^memory_.+\.md$/);

  await row.getByRole('button', { name: 'Delete memory' }).click();
  await expect(
    page.getByText('Deleting source memory does not erase earlier chat snapshots.'),
  ).toBeVisible();
});

test('support diagnostics require a clean preview before explicit ZIP export', async ({ page }) => {
  await page.goto('/');
  await createE2eVault(page);
  await createE2eWorkspace(page, 'Privacy support');
  await openE2eWorkspace(page, 'Privacy support');
  await openSettings(page);
  await page.getByRole('button', { name: 'Redacted support bundle' }).click();
  await page.getByRole('button', { name: 'Preview support bundle' }).click();
  await expect(page.getByText(/Preview is clean:/)).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export support-bundle.zip' }).click();
  expect((await download).suggestedFilename()).toBe('support-bundle.zip');
});

test('manual lock returns to the vault and confirmed clear-local-data requires confirmation', async ({
  page,
}) => {
  await page.goto('/');
  await createE2eVault(page);
  await createE2eWorkspace(page, 'Privacy lock');
  await openE2eWorkspace(page, 'Privacy lock');
  await openSettings(page);
  await page.getByRole('button', { name: 'Lock now' }).click();
  await expect(page.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();
  await unlockE2eVault(page);
  await openE2eWorkspace(page, 'Privacy lock');
  await openSettings(page);
  await page.getByRole('button', { name: 'Clear local data' }).click();
  await expect(page.getByText(/Clear every local workspace/)).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Clear local data' })).toBeVisible();
});
