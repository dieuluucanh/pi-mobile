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
} from './fixtures';

test('a streamed reply appears and Stop aborts it', async ({ page }) => {
  await page.goto('/');
  await createE2eVault(page);

  await openE2eProviders(page);
  await createE2eProvider(page, {
    id: 'fake-openai',
    name: 'Fake OpenAI',
    secret: SESSION_PROVIDER_SECRET,
  });
  await createE2eModel(page, { id: 'fake-model', name: 'Fake model' });

  await page
    .getByRole('main')
    .getByRole('button', { name: 'Back to workspaces' })
    .click();
  await createE2eWorkspace(page, 'Chat workspace');
  await openE2eWorkspace(page, 'Chat workspace');

  await page.locator('#new-session-use-case').selectOption('general');
  await page.getByRole('button', { name: 'New session' }).click();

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
  await expect(page.getByText('The reply was interrupted. Only part of it was saved.')).toBeVisible();
});
