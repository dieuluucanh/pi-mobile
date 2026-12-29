/**
 * Unified capability pickers, provider-native thinking choices, exact request
 * validation at the fake provider and restart restoration.
 *
 * Only the loopback fake provider and the built web app are contacted. The
 * fake provider's `protocol-check` scenario validates the actual received body
 * (Completions `max_tokens` + `reasoning_effort`, slash wire id, streaming).
 */
import {
  FAKE_PROVIDER_ORIGIN,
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

const WORKSPACE = 'Thinking journey workspace';

test('provider-native thinking choices persist, reset visibly on model change and restore after reload', async ({
  page,
}) => {
  await createE2eVault(page);
  await openE2eProviders(page);
  await createE2eProvider(page, {
    id: 'fake-native',
    name: 'Fake native',
    endpoint: `${FAKE_PROVIDER_ORIGIN}/scenario-protocol-check/v1`,
    secret: SAVED_PROVIDER_SECRET,
    secretMode: 'encrypted',
  });
  await createE2eModel(page, {
    id: 'vendor/model',
    name: 'Native model',
    contextWindow: 16384,
    maxOutputTokens: 8192,
    thinking: 'low=1024, high=4096, xhigh=xhigh, none=none',
  });
  await createE2eModel(page, {
    id: 'plain-model',
    name: 'Plain model',
    contextWindow: 16384,
    maxOutputTokens: 8192,
    thinking: '',
  });

  await page.getByRole('main').getByRole('button', { name: 'Back to workspaces' }).click();
  await createE2eWorkspace(page, WORKSPACE);
  await openE2eWorkspace(page, WORKSPACE);
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(page.locator('.session-row')).toHaveCount(1);

  // Honest capability labels and provider-native choices from the one result.
  await expect(page.locator('#model-picker-capability')).toContainText('User');
  await expect(page.locator('#thinking-choice')).toBeVisible();
  const options = await page.locator('#thinking-choice option').allTextContents();
  expect(options).toEqual(['Provider default', 'Off', 'Low', 'High', 'Extra high']);
  await page.locator('#thinking-choice').selectOption({ label: 'Extra high' });

  // The actual request body passes the fake provider's protocol validator.
  await page.locator('#chat-message').fill('native thinking body check');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Héllo ', { exact: false })).toBeVisible();
  await expect(page.getByText('Stopped.')).toHaveCount(0);

  // The exact choice survives reload/unlock and reopening the chat.
  await page.reload();
  await unlockE2eVault(page);
  await openE2eWorkspace(page, WORKSPACE);
  await page.locator('.session-row').first().getByRole('button').click();
  await expect(page.locator('#model-picker')).toHaveValue(/vendor-model-/);
  await expect(page.locator('#thinking-choice')).toHaveValue('choice:xhigh');

  // Switching to a model without xhigh resets visibly to Provider default.
  await page.locator('#model-picker').selectOption({ label: 'Plain model' });
  await expect(page.locator('#model-picker')).toHaveValue(/plain-model/);
  await expect(page.getByText(/previous thinking choice is not supported/)).toBeVisible();
  await expect(page.locator('#thinking-choice')).toHaveCount(0);

  // Switching back restores a valid choice list; the unsupported controls hide.
  await page.locator('#model-picker').selectOption({ label: 'Native model' });
  await expect(page.locator('#thinking-choice')).toBeVisible();
  await expect(page.locator('#thinking-choice')).toHaveValue('');
});
