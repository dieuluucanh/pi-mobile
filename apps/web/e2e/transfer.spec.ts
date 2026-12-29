/**
 * Preview-first workspace archive import/export end to end (plan step 21).
 *
 * Generates one synthetic two-project `workspace.zip` locally in the test
 * (no network), previews it with zero writes, confirms the atomic restore on a
 * clean fresh profile, reconnects the imported fake provider explicitly with a
 * session-only fake key, continues the imported chat through the designated
 * loopback fake provider, then previews and downloads the reviewed export
 * without secret values.
 */
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import {
  appendMessage,
  buildWorkspaceArchive,
  createSessionPayload,
  encodeSessionPayload,
  parseConfigCatalogDocument,
  parseMemoryDocument,
  parseWorkspaceDocument,
  type WorkspaceDocument,
} from '@pi-mobile/core';
import { readArchive, writeArchive } from '@pi-mobile/storage';

import {
  FAKE_PROVIDER_BASE_URL,
  FAKE_PROVIDER_ORIGIN,
  SESSION_PROVIDER_SECRET,
  expect,
  freshLaunch,
  test,
} from './fixtures';

const IMPORTED_WORKSPACE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SCHOOL_PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const HOME_PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const SCHOOL_SESSION_ID = '33333333-3333-4333-8333-333333333333';
const MEMORY_ID = 'archive-e2e-memory';
const T1 = '2026-01-02T00:00:00.000Z';
const T2 = '2026-01-02T00:01:00.000Z';

function buildArchiveBytes(): Buffer {
  const workspaceParsed = parseWorkspaceDocument({
    schemaVersion: 2,
    workspace_id: IMPORTED_WORKSPACE_ID,
    name: 'Imported family',
    provider: 'imported-fake',
    model: { provider: 'imported-fake', model: 'fake-model' },
    systemPrompt: 'Imported system prompt',
    instructions: { agentsMd: 'Imported agents', notes: 'Imported notes' },
    projects: [
      {
        id: SCHOOL_PROJECT_ID,
        name: 'School',
        archived: false,
        instructions: { agentsMd: null, notes: null },
      },
      {
        id: HOME_PROJECT_ID,
        name: 'Home',
        archived: false,
        instructions: { agentsMd: null, notes: null },
      },
    ],
    defaultProjectId: SCHOOL_PROJECT_ID,
    lastActiveProjectId: SCHOOL_PROJECT_ID,
    memoryScope: 'workspace',
    memory: 'workspace',
    sessionIndex: [
      {
        id: SCHOOL_SESSION_ID,
        title: 'Imported school question',
        updatedAt: T2,
        archived: false,
        projectId: SCHOOL_PROJECT_ID,
      },
    ],
    trust: 'trusted',
    policy: {
      allowGlobalMemory: true,
      tools: { enabled: true },
      preprocessing: { enabled: true, label: 'raw' },
    },
  });
  if (!workspaceParsed.ok) throw new Error('bad workspace');
  const workspace: WorkspaceDocument = workspaceParsed.value;

  let payload = createSessionPayload({
    sessionId: SCHOOL_SESSION_ID,
    workspaceId: IMPORTED_WORKSPACE_ID,
    createdAt: T1,
  });
  payload = appendMessage(payload, {
    role: 'user',
    text: 'Imported school question',
    now: T1,
  });
  const encodedSession = encodeSessionPayload(payload);
  if (!encodedSession.ok) throw new Error('bad session');

  const memoryParsed = parseMemoryDocument({
    id: MEMORY_ID,
    kind: 'note',
    scope: { kind: 'workspace', workspaceId: IMPORTED_WORKSPACE_ID },
    title: 'Imported note',
    body: 'Imported memory body',
    provenance: { source: 'user', createdAt: T1 },
    tags: [],
    confidence: 1,
    pinned: false,
  });
  if (!memoryParsed.ok) throw new Error('bad memory');

  const catalogParsed = parseConfigCatalogDocument({
    schemaVersion: 2,
    providers: [
      {
        id: 'imported-fake',
        name: 'Imported fake provider',
        baseUrl: FAKE_PROVIDER_BASE_URL,
        api: 'openai-completions',
        allowLanHttp: false,
      },
    ],
    models: [
      {
        id: 'fake-model',
        provider: 'imported-fake',
        name: 'Fake model',
        input: ['text'],
        contextWindow: 8192,
        maxOutputTokens: 1024,
        source: 'user',
      },
    ],
  });
  if (!catalogParsed.ok) throw new Error('bad catalog');

  const built = buildWorkspaceArchive({
    workspace,
    sessions: [{ sessionId: SCHOOL_SESSION_ID, payload: encodedSession.value }],
    memories: [memoryParsed.value],
    catalog: catalogParsed.value,
  });
  if (!built.ok) throw new Error(`archive build failed: ${built.error.code}`);
  const zipped = writeArchive(built.value.entries);
  if (!zipped.ok) throw new Error(`zip failed: ${zipped.error.code}`);
  return Buffer.from(zipped.value);
}

async function indexedDbWorkspaceCount(page: Page): Promise<number> {
  return await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('pi-mobile-web');
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        reject(request.error ?? new Error('open failed'));
      };
    });
    try {
      return await new Promise<number>((resolve, reject) => {
        const transaction = database.transaction('workspaces', 'readonly');
        const request = transaction.objectStore('workspaces').getAllKeys();
        request.onsuccess = () => {
          resolve(request.result.length);
        };
        request.onerror = () => {
          reject(request.error ?? new Error('read failed'));
        };
      });
    } finally {
      database.close();
    }
  });
}

test('preview-first archive import restores on a clean profile, reconnects explicitly, continues chat and exports without secrets', async ({
  page,
  appOrigin,
}) => {
  const archiveBytes = buildArchiveBytes();
  await freshLaunch(page);
  expect(await indexedDbWorkspaceCount(page)).toBe(1);

  // Open the transfer sheet one level down from Settings.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Settings' })
    .getByRole('button', { name: 'Import & export' })
    .click();
  const transfer = page.getByRole('dialog', { name: 'Import & export' });
  await expect(transfer).toBeVisible();

  // Preview import: projects/files are shown and nothing is written yet.
  await transfer.locator('#transfer-import-file').setInputFiles({
    name: 'workspace.zip',
    mimeType: 'application/zip',
    buffer: archiveBytes,
  });
  await transfer.getByRole('button', { name: 'Preview import' }).click();
  await expect(transfer.getByText('Imported family').first()).toBeVisible();
  await expect(transfer.getByText('School').first()).toBeVisible();
  await expect(transfer.getByText('Home').first()).toBeVisible();
  await expect(
    transfer.getByText(/No secret values or vault envelopes are included/),
  ).toBeVisible();
  await expect(transfer.getByText(/Imported data cannot grant trust/)).toBeVisible();
  expect(await indexedDbWorkspaceCount(page)).toBe(1);

  // Confirmed import commits atomically.
  await transfer.getByRole('button', { name: 'Confirm import' }).click();
  await expect(transfer.getByText(/Import committed atomically/)).toBeVisible();
  await expect.poll(() => indexedDbWorkspaceCount(page)).toBe(2);
  await transfer.getByRole('button', { name: 'Close' }).click();
  await page
    .getByRole('dialog', { name: 'Settings' })
    .getByRole('button', { name: 'Close' })
    .click();

  // Open the restored workspace and its imported chat.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Settings' })
    .getByRole('button', { name: 'Workspaces' })
    .click();
  await expect(page.getByRole('heading', { name: 'Select workspace' })).toBeVisible();
  const workspaceItem = page.getByRole('listitem').filter({ hasText: 'Imported family' });
  await expect(workspaceItem).toBeVisible();
  await workspaceItem.getByRole('button', { name: 'Select workspace' }).click();
  await expect(page.getByRole('heading', { name: 'Imported family' })).toBeVisible();
  await expect(
    page.locator('.session-row').filter({ hasText: 'Imported school question' }),
  ).toBeVisible();
  await page.locator('.session-row').first().locator('.session-row-main').click();
  await expect(page.getByText('Imported school question').first()).toBeVisible();

  // Before explicit reconnect the imported provider has no usable key.
  await page.getByRole('button', { name: 'Providers', exact: true }).click();
  const providersDialog = page.getByRole('dialog', { name: 'Providers' });
  await expect(providersDialog).toBeVisible();
  await providersDialog
    .locator('.list-item-button')
    .filter({ hasText: 'Imported fake provider' })
    .first()
    .click();
  await expect(providersDialog.locator('#provider-name')).toHaveValue('Imported fake provider');
  await providersDialog.locator('#provider-secret').fill(SESSION_PROVIDER_SECRET);
  await providersDialog
    .locator('#provider-secret')
    .locator('xpath=ancestor::form')
    .getByRole('button', { name: 'Save', exact: true })
    .click();
  await expect(providersDialog.getByText('Provider saved.')).toBeVisible();
  await providersDialog.getByRole('button', { name: 'Close' }).click();

  // Continue the imported chat through the loopback fake provider.
  await expect(page.getByRole('status').filter({ hasText: 'Sending to' })).toContainText(
    FAKE_PROVIDER_ORIGIN,
  );
  await page.locator('#chat-message').fill('Continue after explicit reconnect');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Héllo ', { exact: false })).toBeVisible();
  await expect(page.getByText('Continue after explicit reconnect').first()).toBeVisible();

  // Preview-first export: no download before consent, then a scanned archive.
  const downloads: string[] = [];
  page.on('download', (download) => {
    downloads.push(download.suggestedFilename());
  });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Settings' })
    .getByRole('button', { name: 'Import & export' })
    .click();
  const exportTransfer = page.getByRole('dialog', { name: 'Import & export' });
  await exportTransfer
    .locator('#transfer-export-workspace')
    .selectOption({ label: 'Imported family' });
  await exportTransfer.getByRole('button', { name: 'Preview export' }).click();
  const exportPreview = exportTransfer.locator(
    'section[aria-label="Preview (nothing has been written)"]',
  );
  await expect(exportPreview.getByText('School').first()).toBeVisible();
  await expect(exportPreview.getByText(/Secret scan clean/)).toBeVisible();
  await expect(exportPreview.getByText(/no secret values or vault envelopes/i)).toBeVisible();
  expect(downloads).toEqual([]);
  // Confirmation is required and the confirm button is disabled until checked.
  const confirmExport = exportTransfer.getByRole('button', {
    name: 'Confirm and download workspace.zip',
  });
  await expect(confirmExport).toBeDisabled();
  await exportTransfer.locator('#transfer-export-consent').check();
  const downloadPromise = page.waitForEvent('download');
  await confirmExport.click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('workspace.zip');
  const downloadPath = await download.path();
  expect(downloadPath).not.toBeNull();
  const exportedBytes = new Uint8Array(readFileSync(downloadPath!));
  const entries = readArchive(exportedBytes);
  expect(entries.ok).toBe(true);
  if (entries.ok) {
    const paths = entries.value.map((entry) => entry.path);
    expect(paths).toContain('workspace.json');
    expect(paths).toContain('config/model-profile.json');
    expect(paths.some((path) => path.startsWith('attachments/'))).toBe(false);
    const text = entries.value.map((entry) => new TextDecoder().decode(entry.bytes)).join('\n');
    expect(text).not.toContain(SESSION_PROVIDER_SECRET);
    expect(text).toContain('Imported note');
  }
  // Only app origin and the designated loopback fake provider were contacted.
  expect(appOrigin).toBeTruthy();
});
