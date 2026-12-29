/**
 * Projects inside a workspace (family-chat plan step 12 / ADR 0007).
 *
 * Proves the complete project journey in Chromium against the local preview
 * and the designated fake loopback provider only:
 *
 * - name-only create, rename, select, archive/restore and archived discovery;
 * - per-project drafts, isolated chat lists and identical-title safety by
 *   session/project identity;
 * - moving a chat within the workspace preserves history, session ID, prompt
 *   snapshot and raw session payload bytes/revision;
 * - deleting a project shows counts/scope and requires an explicit destination
 *   or explicit chat deletion, atomically re-selects a valid active project,
 *   never resurrects the deleted project and survives reload;
 * - a delayed async chat load from the previous project is dropped when the
 *   project switches (stale-result cancellation).
 */
import type { Page } from '@playwright/test';

import {
  SESSION_PROVIDER_SECRET,
  createE2eModel,
  createE2eProvider,
  expect,
  freshLaunch,
  openE2eProviders,
  test,
} from './fixtures';

interface RawSessionRecord {
  readonly sessionId: string;
  readonly fingerprint: string;
}

async function readSessionRecords(page: Page): Promise<readonly RawSessionRecord[]> {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('pi-mobile-web');
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        reject(request.error ?? new Error('open failed'));
      };
    });
    const records = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
      const transaction = database.transaction('sessions', 'readonly');
      const request = transaction.objectStore('sessions').getAll();
      request.onsuccess = () => {
        resolve(request.result as Record<string, unknown>[]);
      };
      request.onerror = () => {
        reject(request.error ?? new Error('read failed'));
      };
    });
    database.close();
    return records.map((row) => ({
      sessionId: String(row['session_id']),
      fingerprint: JSON.stringify({
        nonce: Array.from(row['nonce'] as Uint8Array),
        ciphertext: Array.from(row['ciphertext'] as Uint8Array),
        tag: Array.from(row['tag'] as Uint8Array),
        revision: row['revision'],
      }),
    }));
  });
}

async function prepareProvider(page: Page): Promise<void> {
  await openE2eProviders(page);
  await createE2eProvider(page, {
    id: 'fake-openai',
    name: 'Fake OpenAI',
    secret: SESSION_PROVIDER_SECRET,
  });
  await createE2eModel(page, { id: 'fake-model', name: 'Fake model' });
  await page.getByRole('main').getByRole('button', { name: 'Back to workspaces' }).click();
  await expect(page.locator('#chat-message')).toBeVisible();
}

function projectButton(page: Page, name: string) {
  return page.getByRole('button', { name: `Select project: ${name}`, exact: true });
}

async function createProject(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const form = page.locator('form[aria-label="New project"]');
  await form.getByLabel('Project name').fill(name);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(projectButton(page, name)).toHaveAttribute('aria-pressed', 'true');
}

async function selectProject(page: Page, name: string): Promise<void> {
  await projectButton(page, name).click();
  await expect(projectButton(page, name)).toHaveAttribute('aria-pressed', 'true');
}

function userMessage(page: Page, text: string) {
  return page.locator('.message[data-role="user"]').filter({ hasText: text });
}

async function sendMessage(page: Page, text: string): Promise<void> {
  await page.locator('#chat-message').fill(text);
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled();
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(userMessage(page, text)).toBeVisible();
  await expect(page.getByText('Héllo ', { exact: false })).toBeVisible();
}

async function seedProjectDelay(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const proto = SubtleCrypto.prototype;
    const original = proto.decrypt;
    let pendingDelay = 0;
    const target = window as unknown as {
      __piDelayNextDecrypt: (ms: number) => void;
      __piDecryptDelayStarted: boolean;
    };
    target.__piDelayNextDecrypt = (ms: number) => {
      pendingDelay = ms;
      target.__piDecryptDelayStarted = false;
    };
    (proto as unknown as { decrypt: (...args: unknown[]) => Promise<ArrayBuffer> }).decrypt =
      async function (this: SubtleCrypto, ...args: unknown[]): Promise<ArrayBuffer> {
        const delay = pendingDelay;
        if (delay > 0) {
          pendingDelay = 0;
          target.__piDecryptDelayStarted = true;
        }
        const result = await (
          original as unknown as (...a: unknown[]) => Promise<ArrayBuffer>
        ).apply(this, args);
        if (delay > 0) {
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
        return result;
      };
  });
}

test('project lifecycle keeps drafts, chats and payloads isolated and delete never resurrects', async ({
  page,
}) => {
  await freshLaunch(page);
  await prepareProvider(page);

  // Create a second project by name only; it becomes active.
  await createProject(page, 'School');

  // Per-project drafts: each project restores its own unsent draft.
  await page.locator('#chat-message').fill('Draft in School');
  await selectProject(page, 'My chats');
  await expect(page.locator('#chat-message')).toHaveValue('');
  await page.locator('#chat-message').fill('Draft in My chats');
  await selectProject(page, 'School');
  await expect(page.locator('#chat-message')).toHaveValue('Draft in School');

  // A chat created in My chats is isolated from School and identical titles
  // stay separated by session/project IDs.
  await selectProject(page, 'My chats');
  await expect(page.locator('#chat-message')).toHaveValue('Draft in My chats');
  await page.locator('#chat-message').fill('');
  await sendMessage(page, 'Same title');
  await expect(page.locator('.session-row')).toHaveCount(1);
  await selectProject(page, 'School');
  await expect(page.locator('#chat-message')).toHaveValue('Draft in School');
  await expect(page.locator('.session-row')).toHaveCount(0);
  await selectProject(page, 'My chats');
  await expect(page.locator('.session-row')).toHaveCount(1);

  const beforeMove = await readSessionRecords(page);
  expect(beforeMove).toHaveLength(1);
  const movedSessionId = beforeMove[0]!.sessionId;
  const beforeFingerprint = beforeMove[0]!.fingerprint;

  // Move the open chat to School: history and raw payload are preserved.
  await page.locator('.session-row-main').click();
  await expect(userMessage(page, 'Same title')).toBeVisible();
  await page.getByLabel('Move chat to project').selectOption({ label: 'School' });
  await page.getByRole('button', { name: 'Move', exact: true }).click();
  await expect(page.getByText('Chat moved to another project.')).toBeVisible();
  await expect(page.locator('.session-row')).toHaveCount(0);
  await selectProject(page, 'School');
  await expect(page.locator('#chat-message')).toHaveValue('Draft in School');
  await expect(page.locator('.session-row')).toHaveCount(1);
  await page.locator('.session-row-main').click();
  await expect(userMessage(page, 'Same title')).toBeVisible();
  const afterMove = await readSessionRecords(page);
  expect(afterMove).toEqual([{ sessionId: movedSessionId, fingerprint: beforeFingerprint }]);

  // Rename by ID; the profile and chat remain usable.
  await page.getByRole('button', { name: 'Rename project: School', exact: true }).click();
  const renameForm = page.locator('form[aria-label="Rename project"]');
  await renameForm.getByLabel('Project name').fill('Academy');
  await renameForm.getByRole('button', { name: 'Save' }).click();
  await expect(projectButton(page, 'Academy')).toBeVisible();
  await expect(projectButton(page, 'School')).toHaveCount(0);

  // Archive the active project: it stays discoverable under Archived projects,
  // the shell selects a valid active project and drops the open chat state.
  await page.getByRole('button', { name: 'Archive project: Academy', exact: true }).click();
  await expect(projectButton(page, 'My chats')).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page
      .getByRole('group', { name: 'Archived projects' })
      .getByRole('button', { name: 'Restore project: Academy', exact: true }),
  ).toBeVisible();
  await expect(userMessage(page, 'Same title')).toHaveCount(0);

  // Restore and reopen: archived history was never lost.
  await page.getByRole('button', { name: 'Restore project: Academy', exact: true }).click();
  await expect(projectButton(page, 'Academy')).toBeVisible();
  await selectProject(page, 'Academy');
  await expect(page.locator('.session-row')).toHaveCount(1);
  await page.locator('.session-row-main').click();
  await expect(userMessage(page, 'Same title')).toBeVisible();

  // Delete the current project with contained chats: counts and scope are
  // shown, and an explicit destination is required.
  await page.getByRole('button', { name: 'Delete project: Academy', exact: true }).click();
  const deleteGroup = page.getByRole('group', { name: 'Delete project: Academy' });
  await expect(deleteGroup).toContainText('Chats in this project: 1');
  await expect(
    deleteGroup.getByRole('button', { name: 'Move chats and delete project' }),
  ).toBeDisabled();
  await deleteGroup.getByLabel('Move chats to').selectOption({ label: 'My chats' });
  await deleteGroup.getByRole('button', { name: 'Move chats and delete project' }).click();
  await expect(projectButton(page, 'Academy')).toHaveCount(0);
  await expect(projectButton(page, 'My chats')).toHaveAttribute('aria-pressed', 'true');
  // The moved chat is now in My chats with its history intact.
  await expect(page.locator('.session-row')).toHaveCount(1);
  await page.locator('.session-row-main').click();
  await expect(userMessage(page, 'Same title')).toBeVisible();

  // A newly created project with a chat can be deleted with explicit chat
  // deletion; the workspace keeps a valid active project and drops the rows.
  const beforeDeleteChats = await readSessionRecords(page);
  await createProject(page, 'Temporary');
  await sendMessage(page, 'Temporary chat');
  const withTemporary = await readSessionRecords(page);
  expect(withTemporary).toHaveLength(2);

  await page.getByRole('button', { name: 'Delete project: Temporary', exact: true }).click();
  const tempDelete = page.getByRole('group', { name: 'Delete project: Temporary' });
  await expect(tempDelete).toContainText('Chats in this project: 1');
  await tempDelete.getByRole('button', { name: 'Delete project and its chats' }).click();
  await expect(projectButton(page, 'Temporary')).toHaveCount(0);
  await expect(projectButton(page, 'My chats')).toHaveAttribute('aria-pressed', 'true');
  const afterDeleteChats = await readSessionRecords(page);
  expect(afterDeleteChats).toEqual(beforeDeleteChats);

  // Reload: the deleted projects are never resurrected and the valid active
  // project reopens with the preserved chat.
  await page.reload();
  await expect(page.locator('#chat-message')).toBeVisible();
  await expect(projectButton(page, 'My chats')).toHaveAttribute('aria-pressed', 'true');
  await expect(projectButton(page, 'Academy')).toHaveCount(0);
  await expect(projectButton(page, 'Temporary')).toHaveCount(0);
  await expect(page.locator('.session-row')).toHaveCount(1);
});

test('switching projects drops a delayed chat load from the previous project', async ({ page }) => {
  await seedProjectDelay(page);
  await freshLaunch(page);
  await prepareProvider(page);

  await sendMessage(page, 'Alpha message');
  await createProject(page, 'Beta');
  await sendMessage(page, 'Beta message');
  await selectProject(page, 'My chats');
  await expect(page.locator('.session-row')).toHaveCount(1);

  // Delay the next decrypted read (the Alpha chat load), start opening Alpha,
  // then immediately switch to Beta before the load resolves.
  await page.evaluate(() => {
    (window as unknown as { __piDelayNextDecrypt: (ms: number) => void }).__piDelayNextDecrypt(
      1200,
    );
  });
  await page.locator('.session-row-main').click();
  await page.waitForFunction(
    () => (window as unknown as { __piDecryptDelayStarted: boolean }).__piDecryptDelayStarted,
  );
  await selectProject(page, 'Beta');

  // Beta is active with its own blank draft; the stale Alpha result must not
  // paint into Beta even after the delayed read settles.
  await expect(page.locator('#chat-message')).toHaveValue('');
  await expect(userMessage(page, 'Alpha message')).toHaveCount(0);
  await page.waitForTimeout(1400);
  await expect(userMessage(page, 'Alpha message')).toHaveCount(0);
  await expect(projectButton(page, 'Beta')).toHaveAttribute('aria-pressed', 'true');

  // Beta's own chat still opens with its own history.
  await expect(page.locator('.session-row')).toHaveCount(1);
  await page.locator('.session-row-main').click();
  await expect(userMessage(page, 'Beta message')).toBeVisible();
  await expect(userMessage(page, 'Alpha message')).toHaveCount(0);
});
