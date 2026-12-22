/**
 * Shared e2e fixtures and helpers.
 *
 * The vault is created fresh inside an ephemeral browser profile for every
 * test, so a fixed, obviously fake passphrase is enough. It is never a real
 * credential and no test touches real user data. The provider secrets are
 * equally fake public strings: the fake provider never checks them.
 *
 * The only network peers a spec may reach are the app origin (the Vite
 * preview) and the designated fake-provider origin started by
 * `playwright.config.ts` on a fixed loopback port.
 */
import { test as base, expect, type Page } from '@playwright/test';

/** Documented fake passphrase used to create and unlock the e2e vault. */
export const TEST_PASSPHRASE = 'pi-mobile-e2e-not-a-secret';

/** Fixed loopback port the Playwright config starts the fake provider on. */
export const FAKE_PROVIDER_PORT = 8787;

/** The one designated provider origin, plain HTTP on loopback. */
export const FAKE_PROVIDER_ORIGIN = `http://127.0.0.1:${FAKE_PROVIDER_PORT}`;

/**
 * The designated provider base URL. The fake provider serves the canonical
 * protocol paths under `/v1` (matching a real OpenAI/Anthropic base URL), and
 * the app joins the protocol path onto the configured base path.
 */
export const FAKE_PROVIDER_BASE_URL = `${FAKE_PROVIDER_ORIGIN}/v1`;

/** Fake key kept in the encrypted vault across a reload. */
export const SAVED_PROVIDER_SECRET = 'fake-saved-provider-secret';

/** Fake key that only lives in memory for the current page. */
export const SESSION_PROVIDER_SECRET = 'fake-session-provider-secret';

interface AppFixtures {
  /** The single app origin the Web shell must serve from. */
  appOrigin: string;
}

export const test = base.extend<AppFixtures>({
  appOrigin: async ({ baseURL }, use) => {
    if (baseURL === undefined) {
      throw new Error('playwright.config.ts must set use.baseURL');
    }
    let origin: string;
    try {
      origin = new URL(baseURL).origin;
    } catch {
      throw new Error(`use.baseURL must be an absolute URL, received: ${baseURL}`);
    }
    await use(origin);
  },
});

export { expect };

// ---------------------------------------------------------------------------
// Vault and workspace navigation
// ---------------------------------------------------------------------------

export async function createE2eVault(page: Page): Promise<void> {
  await page.locator('#vault-passphrase-new').fill(TEST_PASSPHRASE);
  await page.locator('#vault-passphrase-confirmation').fill(TEST_PASSPHRASE);
  await page.getByRole('button', { name: 'Create vault' }).click();
  await expect(page.getByRole('heading', { name: 'New workspace' })).toBeVisible();
}

export async function unlockE2eVault(page: Page): Promise<void> {
  await page.locator('#vault-passphrase').fill(TEST_PASSPHRASE);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByRole('heading', { name: 'Select workspace' })).toBeVisible();
}

export async function createE2eWorkspace(page: Page, name: string): Promise<void> {
  await page.locator('#workspace-name').fill(name);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Workspace saved.')).toBeVisible();
}

export async function openE2eWorkspace(page: Page, name: string): Promise<void> {
  await page
    .getByRole('listitem')
    .filter({ hasText: name })
    .getByRole('button', { name: 'Select workspace' })
    .click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

export async function openE2eProviders(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Providers', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Providers', level: 2 })).toBeVisible();
}

// ---------------------------------------------------------------------------
// Provider settings
// ---------------------------------------------------------------------------

export interface ProviderInput {
  readonly id: string;
  readonly name: string;
  readonly endpoint?: string;
  readonly secret?: string;
  readonly secretMode?: 'session' | 'encrypted';
}

function providerForm(page: Page) {
  return page.locator('form').filter({ has: page.locator('#provider-id') });
}

function modelForm(page: Page) {
  return page.locator('form').filter({ has: page.locator('#model-id') });
}

export async function createE2eProvider(page: Page, input: ProviderInput): Promise<void> {
  await page.getByRole('button', { name: 'New provider' }).click();
  await page.locator('#provider-id').fill(input.id);
  await page.locator('#provider-name').fill(input.name);
  await page.locator('#provider-endpoint').fill(input.endpoint ?? FAKE_PROVIDER_BASE_URL);
  if (input.secret !== undefined) {
    await page
      .locator(
        input.secretMode === 'encrypted'
          ? '#provider-secret-mode-encrypted'
          : '#provider-secret-mode-session',
      )
      .check();
    await page.locator('#provider-secret').fill(input.secret);
  }
  await providerForm(page).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Provider saved.')).toBeVisible();
}

export interface ModelInput {
  readonly id: string;
  readonly name: string;
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
}

export async function createE2eModel(page: Page, input: ModelInput): Promise<void> {
  await page.getByRole('button', { name: 'New model' }).click();
  await page.locator('#model-id').fill(input.id);
  await page.locator('#model-name').fill(input.name);
  await page.locator('#model-context').fill(String(input.contextWindow ?? 8192));
  await page.locator('#model-output').fill(String(input.maxOutputTokens ?? 1024));
  await modelForm(page).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Model saved.')).toBeVisible();
}

export async function selectE2eProvider(page: Page, name: string): Promise<void> {
  await page.locator('.list-item-button').filter({ hasText: name }).first().click();
  await expect(page.locator('#provider-name')).toHaveValue(name);
}

export async function selectE2eModel(page: Page, name: string): Promise<void> {
  await page
    .locator('ul[aria-labelledby="provider-models-title"] .list-item-button')
    .filter({ hasText: name })
    .click();
}

export async function runE2eProviderTest(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(page.locator('#provider-test-result')).toBeVisible();
}
