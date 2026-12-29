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

export function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Build a valid ADR 0004 passphrase envelope for the explicit protected-vault
 * e2e cases. Synthetic only: the passphrase is the documented fake string and
 * no user data is involved.
 */
async function buildProtectedVaultEnvelope(passphrase: string): Promise<string> {
  const subtle = globalThis.crypto.subtle;
  const enc = new TextEncoder();
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const dataKey = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const material = await subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const kekBits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt,
      iterations: 600_000,
    },
    material,
    256,
  );
  const kek = await subtle.importKey('raw', new Uint8Array(kekBits), { name: 'AES-GCM' }, false, [
    'encrypt',
  ]);
  const wrapNonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const wrapSealed = new Uint8Array(
    await subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: wrapNonce,
        additionalData: enc.encode('pi-mobile:vault:v1:wrap'),
        tagLength: 128,
      },
      kek,
      dataKey,
    ),
  );
  const dataAes = await subtle.importKey('raw', dataKey, { name: 'AES-GCM' }, false, ['encrypt']);
  const verifyNonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const verifySealed = new Uint8Array(
    await subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: verifyNonce,
        additionalData: enc.encode('pi-mobile:vault:v1:verifier'),
        tagLength: 128,
      },
      dataAes,
      enc.encode('pi-mobile:vault:v1:verifier-check'),
    ),
  );
  const envelope = {
    version: 1,
    keySource: 'passphrase',
    kdf: { id: 'PBKDF2-HMAC-SHA-256', salt: base64Url(salt), iterations: 600_000 },
    wrap: {
      nonce: base64Url(wrapNonce),
      wrappedDataKey: base64Url(wrapSealed.slice(0, -16)),
      tag: base64Url(wrapSealed.slice(-16)),
      aad: 'pi-mobile:vault:v1:wrap',
    },
    verifier: {
      nonce: base64Url(verifyNonce),
      ciphertext: base64Url(verifySealed.slice(0, -16)),
      tag: base64Url(verifySealed.slice(-16)),
    },
  };
  return JSON.stringify(envelope);
}

/**
 * Seed an existing passphrase vault before the app boots, then load the app
 * on its explicit protected unlock screen. Never mixes with automatic history.
 */
export async function seedProtectedVault(
  page: Page,
  passphrase: string = TEST_PASSPHRASE,
): Promise<void> {
  const envelope = await buildProtectedVaultEnvelope(passphrase);
  await page.route(/\/$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><body></body></html>',
    }),
  );
  await page.goto('/');
  await page.unroute(/\/$/);
  await page.evaluate(
    async ({ envelope: value }) => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('pi-mobile-web-vault', 1);
        request.onupgradeneeded = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains('vault')) {
            database.createObjectStore('vault', { keyPath: 'vault_id' });
          }
        };
        request.onerror = () => {
          reject(request.error ?? new Error('seed open failed'));
        };
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction('vault', 'readwrite');
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
          transaction.onerror = () => {
            reject(transaction.error ?? new Error('seed write failed'));
          };
          transaction.objectStore('vault').put({ vault_id: 1, envelope: value, version: 1 });
        };
      });
    },
    { envelope },
  );
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();
}

/**
 * Explicit protected-vault helper (migrated from the former mandatory vault
 * landing): seeds the passphrase envelope, loads the unlock screen and unlocks
 * with the documented fake passphrase.
 */
export async function createE2eVault(page: Page): Promise<void> {
  await seedProtectedVault(page);
  await unlockE2eVault(page);
}

/** Fresh profile launch: no vault wizard, Personal workspace + blank draft. */
export async function freshLaunch(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('#chat-message')).toBeVisible();
  await expect(page.getByText('Personal').first()).toBeVisible();
  await expect(page.getByText(/My chats/).first()).toBeVisible();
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
  readonly api?: 'openai-completions' | 'openai-responses' | 'anthropic-messages';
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
  if (input.api !== undefined) {
    await page.locator('#provider-api').selectOption(input.api);
  }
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
  readonly thinking?: string;
  readonly input?: readonly string[];
}

export async function createE2eModel(page: Page, input: ModelInput): Promise<void> {
  await page.getByRole('button', { name: 'New model' }).click();
  await page.locator('#model-id').fill(input.id);
  await page.locator('#model-name').fill(input.name);
  await page.locator('#model-context').fill(String(input.contextWindow ?? 8192));
  await page.locator('#model-output').fill(String(input.maxOutputTokens ?? 1024));
  if (input.thinking !== undefined) {
    await page.locator('#model-thinking').fill(input.thinking);
  }
  if (input.input !== undefined) {
    for (const modality of ['text', 'image', 'audio', 'video', 'file']) {
      const checkbox = page.locator(`#model-input-${modality}`);
      const shouldCheck = input.input.includes(modality);
      if ((await checkbox.isChecked()) !== shouldCheck) {
        await checkbox.setChecked(shouldCheck);
      }
    }
  }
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

export interface GuidedProviderInput {
  readonly optionId:
    'openai' | 'anthropic' | 'custom-openai-compatible' | 'advanced-anthropic-compatible';
  readonly endpoint?: string;
  readonly secret: string;
  readonly secretMode?: 'session' | 'encrypted';
  readonly modelId: string;
  readonly modelName?: string;
}

/** Create one provider and its model through the guided setup flow. */
export async function createE2eGuidedProvider(
  page: Page,
  input: GuidedProviderInput,
): Promise<void> {
  await page.getByRole('button', { name: 'New provider' }).click();
  await page.locator(`#provider-setup-option-${input.optionId}`).click();
  if (input.endpoint !== undefined) {
    await page.locator('#provider-setup-endpoint').fill(input.endpoint);
  }
  await page
    .locator(
      input.secretMode === 'encrypted'
        ? '#provider-setup-secret-mode-encrypted'
        : '#provider-setup-secret-mode-session',
    )
    .check();
  await page.locator('#provider-setup-secret').fill(input.secret);
  await page.locator('#provider-setup-model-id').fill(input.modelId);
  if (input.modelName !== undefined) {
    await page.locator('#provider-setup-model-name').fill(input.modelName);
  }
  await page.locator('#provider-setup-connect').click();
  await expect(page.getByText('Provider saved.')).toBeVisible();
}
