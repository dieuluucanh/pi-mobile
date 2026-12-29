/**
 * Web attachment picker/tray end to end (family-chat plan step 19 / ADR 0009).
 *
 * Proves selecting, previewing, rejecting and removing files causes ZERO
 * network/provider requests; explicit Send retains encrypted attachment rows
 * outside Pi JSONL; and an incognito chat leaves zero durable attachment
 * artifacts. All fixture files are synthetic public test bytes.
 */
import type { Page } from '@playwright/test';

import {
  FAKE_PROVIDER_ORIGIN,
  SESSION_PROVIDER_SECRET,
  createE2eModel,
  createE2eProvider,
  expect,
  freshLaunch,
  openE2eProviders,
  test,
} from './fixtures';

const PDF_MARKER = 'SECRET-ATTACHMENT-PDF-MARKER';
const PDF_BYTES = Buffer.from(
  `%PDF-1.4\n1 0 obj\n<< /Note (${PDF_MARKER}) >>\nendobj\n%%EOF\n`,
  'utf8',
);

function jpegBytes(width = 320, height = 240): Buffer {
  return Buffer.from([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x03,
    0x01,
    0x11,
    0x00,
    0x02,
    0x11,
    0x01,
    0x03,
    0x11,
    0x01,
    0xff,
    0xd9,
  ]);
}

function recordForeignRequests(page: Page, appOrigin: string): string[] {
  const origins: string[] = [];
  page.on('request', (request) => {
    const origin = new URL(request.url()).origin;
    if (origin !== appOrigin) {
      origins.push(origin);
    }
  });
  return origins;
}

async function inspectAttachmentStores(
  page: Page,
  marker: string,
): Promise<{
  readonly manifests: number;
  readonly records: number;
  readonly blobs: number;
  readonly plaintextLeak: boolean;
}> {
  return page.evaluate(async (needle) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('pi-mobile-web');
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        reject(request.error ?? new Error('open failed'));
      };
    });
    const read = async (name: string): Promise<Record<string, unknown>[]> => {
      if (!database.objectStoreNames.contains(name)) {
        return [];
      }
      return new Promise((resolve, reject) => {
        const request = database.transaction(name, 'readonly').objectStore(name).getAll();
        request.onsuccess = () => {
          resolve(request.result as Record<string, unknown>[]);
        };
        request.onerror = () => {
          reject(request.error ?? new Error('read failed'));
        };
      });
    };
    const manifests = await read('attachment_manifests');
    const records = await read('attachment_records');
    const blobs = await read('attachment_blobs');
    database.close();
    const bytesToText = (value: unknown): string => {
      if (typeof value === 'string') {
        return value;
      }
      if (value instanceof Uint8Array) {
        return new TextDecoder().decode(value);
      }
      return '';
    };
    let plaintextLeak = false;
    for (const row of [...manifests, ...records, ...blobs]) {
      for (const value of Object.values(row)) {
        if (bytesToText(value).includes(needle)) {
          plaintextLeak = true;
        }
      }
    }
    return {
      manifests: manifests.length,
      records: records.length,
      blobs: blobs.length,
      plaintextLeak,
    };
  }, marker);
}

async function deleteRawAttachmentBlobs(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('pi-mobile-web');
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        reject(request.error ?? new Error('open failed'));
      };
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('attachment_blobs', 'readwrite');
      transaction.objectStore('attachment_blobs').clear();
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('delete failed'));
    });
    database.close();
  });
}

async function backToChat(page: Page): Promise<void> {
  await page.getByRole('main').getByRole('button', { name: 'Back to workspaces' }).click();
  await expect(page.locator('#chat-message')).toBeVisible();
}

async function configureFakeProvider(
  page: Page,
  options: {
    readonly endpoint?: string;
    readonly modelInput?: readonly string[];
    readonly modelId?: string;
    readonly modelName?: string;
    readonly secretMode?: 'session' | 'encrypted';
  } = {},
): Promise<void> {
  await openE2eProviders(page);
  await createE2eProvider(page, {
    id: 'fake-openai',
    name: 'Fake OpenAI',
    ...(options.endpoint === undefined ? {} : { endpoint: options.endpoint }),
    ...(options.secretMode === undefined ? {} : { secretMode: options.secretMode }),
    secret: SESSION_PROVIDER_SECRET,
  });
  await createE2eModel(page, {
    id: options.modelId ?? 'fake-model',
    name: options.modelName ?? 'Fake model',
    input: options.modelInput ?? ['text', 'image', 'file'],
  });
  await backToChat(page);
}

interface CapturedProviderPost {
  readonly path: string;
  readonly body: string;
}

function captureProviderPosts(page: Page, origin: string): CapturedProviderPost[] {
  const posts: CapturedProviderPost[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'POST') return;
    const url = new URL(request.url());
    if (url.origin !== origin) return;
    posts.push({ path: url.pathname, body: request.postData() ?? '' });
  });
  return posts;
}

test('picker/tray: PDF, JPEG preview, duplicate names and removal cause zero uploads', async ({
  page,
  appOrigin,
}) => {
  const foreign = recordForeignRequests(page, appOrigin);
  await freshLaunch(page);

  await page.locator('#attachment-input').setInputFiles({
    name: 'secret-report.pdf',
    mimeType: 'application/pdf',
    buffer: PDF_BYTES,
  });
  await expect(page.locator('.attachment-chip')).toHaveCount(1);
  const pdfChip = page.locator('.attachment-chip').first();
  await expect(pdfChip).toContainText('secret-report.pdf');
  await expect(pdfChip).toContainText('application/pdf');
  await expect(pdfChip).toContainText('Ready');
  await expect(pdfChip).toContainText('Metadata is not removed.');
  await expect(pdfChip).toContainText('Destination');
  await expect(pdfChip.getByRole('button', { name: /Remove/ })).toBeVisible();

  await page.locator('#attachment-input').setInputFiles({
    name: 'photo.jpg',
    mimeType: 'image/jpeg',
    buffer: jpegBytes(),
  });
  await expect(page.locator('.attachment-chip')).toHaveCount(2);
  const jpegChip = page.locator('.attachment-chip').nth(1);
  await expect(jpegChip).toContainText('photo.jpg');
  await expect(jpegChip).toContainText('image/jpeg');
  await expect(
    jpegChip.getByRole('img', { name: 'Passive preview of the selected JPEG image' }),
  ).toBeVisible();

  // Duplicate display names are disambiguated; storage identity is opaque.
  await page.locator('#attachment-input').setInputFiles({
    name: 'photo.jpg',
    mimeType: 'image/jpeg',
    buffer: jpegBytes(),
  });
  await expect(page.locator('.attachment-chip')).toHaveCount(3);
  await expect(page.locator('.attachment-chip').nth(2)).toContainText('photo (2).jpg');

  // Include/exclude state is local only.
  await jpegChip.getByRole('checkbox').uncheck();
  await expect(jpegChip).toContainText('Excluded');

  for (let index = 0; index < 3; index += 1) {
    await page
      .locator('.attachment-chip')
      .first()
      .getByRole('button', { name: /Remove/ })
      .click();
  }
  await expect(page.locator('.attachment-chip')).toHaveCount(0);
  expect(foreign).toEqual([]);
  expect(await inspectAttachmentStores(page, PDF_MARKER)).toEqual({
    manifests: 0,
    records: 0,
    blobs: 0,
    plaintextLeak: false,
  });
});

test('picker/tray: misleading and unsupported files are rejected locally with zero uploads', async ({
  page,
  appOrigin,
}) => {
  const foreign = recordForeignRequests(page, appOrigin);
  await freshLaunch(page);

  await page.locator('#attachment-input').setInputFiles({
    name: 'clip.mp4',
    mimeType: 'video/mp4',
    buffer: Buffer.from('not a real video', 'utf8'),
  });
  await expect(page.locator('.attachment-chip')).toHaveCount(1);
  await expect(page.locator('.attachment-chip').first()).toContainText('Rejected');
  await expect(page.locator('.attachment-chip').first()).toContainText(
    'Only PDF and JPEG files are supported here. Nothing was sent.',
  );

  await page.locator('#attachment-input').setInputFiles({
    name: 'fake.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from('not a jpeg at all', 'utf8'),
  });
  await expect(page.locator('.attachment-chip')).toHaveCount(2);
  await expect(page.locator('.attachment-chip').nth(1)).toContainText('Rejected');
  await expect(page.locator('.attachment-chip').nth(1)).toContainText(
    'The file contents do not match its name or type.',
  );
  expect(foreign).toEqual([]);

  for (let index = 0; index < 2; index += 1) {
    await page
      .locator('.attachment-chip')
      .first()
      .getByRole('button', { name: /Remove/ })
      .click();
  }
  await expect(page.locator('.attachment-chip')).toHaveCount(0);
});

test('explicit Send retains encrypted attachment rows outside JSONL and incognito adds none', async ({
  page,
  appOrigin,
}) => {
  const foreign = recordForeignRequests(page, appOrigin);
  await freshLaunch(page);
  await configureFakeProvider(page);

  await page.locator('#attachment-input').setInputFiles({
    name: 'family-report.pdf',
    mimeType: 'application/pdf',
    buffer: PDF_BYTES,
  });
  const chip = page.locator('.attachment-chip').first();
  await expect(chip).toContainText('Ready');
  await expect(chip).toContainText('Destination');
  await expect(chip).toContainText('Fake OpenAI');

  // Selection alone makes no provider request.
  expect(foreign).toEqual([]);

  await page.locator('#chat-message').fill('Read this attachment');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.messages article[data-role="assistant"]')).toHaveCount(1, {
    timeout: 15_000,
  });
  await expect(page.locator('.attachment-chip')).toHaveCount(0);

  const afterSend = await inspectAttachmentStores(page, PDF_MARKER);
  expect(afterSend).toEqual({
    manifests: 1,
    records: 1,
    blobs: 1,
    plaintextLeak: false,
  });
  // Only the text chat request left the app in step 19; attachment bytes are
  // not encoded by the transport until plan step 20.
  expect(foreign.length).toBeGreaterThan(0);
  const beforeIncognito = afterSend;

  // Incognito selection/preview/removal does not add any durable rows.
  await page.getByRole('button', { name: 'New incognito chat' }).click();
  await expect(
    page.getByText('Incognito chats are not saved and never write memory.'),
  ).toBeVisible();
  await page.locator('#attachment-input').setInputFiles({
    name: 'ephemeral.jpg',
    mimeType: 'image/jpeg',
    buffer: jpegBytes(),
  });
  await expect(page.locator('.attachment-chip').first()).toContainText('Ready');
  await expect(page.getByText('Incognito attachments stay in memory only')).toBeVisible();
  await page
    .locator('.attachment-chip')
    .first()
    .getByRole('button', { name: /Remove/ })
    .click();
  await expect(page.locator('.attachment-chip')).toHaveCount(0);
  expect(await inspectAttachmentStores(page, PDF_MARKER)).toEqual(beforeIncognito);
});

test('removing a persisted ready draft cleans its encrypted draft rows promptly', async ({
  page,
  appOrigin,
}) => {
  recordForeignRequests(page, appOrigin);
  await freshLaunch(page);
  await configureFakeProvider(page);

  await page.locator('#chat-message').fill('Create the session first');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.messages article[data-role="assistant"]')).toHaveCount(1, {
    timeout: 15_000,
  });
  await expect(page.getByText('The assistant is responding...')).toHaveCount(0);
  await expect(page.locator('#attachment-input')).toBeEnabled();

  await page.locator('#attachment-input').setInputFiles({
    name: 'draft-report.pdf',
    mimeType: 'application/pdf',
    buffer: PDF_BYTES,
  });
  await expect(page.locator('.attachment-chip').first()).toContainText('Ready');
  expect(await inspectAttachmentStores(page, PDF_MARKER)).toEqual({
    manifests: 1,
    records: 1,
    blobs: 1,
    plaintextLeak: false,
  });

  await page
    .locator('.attachment-chip')
    .first()
    .getByRole('button', { name: /Remove/ })
    .click();
  await expect(page.locator('.attachment-chip')).toHaveCount(0);
  expect(await inspectAttachmentStores(page, PDF_MARKER)).toEqual({
    manifests: 0,
    records: 0,
    blobs: 0,
    plaintextLeak: false,
  });
});

test('supported PDF and JPEG reach the loopback fake provider intact through the real web adapter', async ({
  page,
}) => {
  const typedEndpoint = `${FAKE_PROVIDER_ORIGIN}/scenario-typed-parts/v1`;
  const posts = captureProviderPosts(page, FAKE_PROVIDER_ORIGIN);
  await freshLaunch(page);
  await configureFakeProvider(page, { endpoint: typedEndpoint });

  const jpeg = jpegBytes();
  await page.locator('#attachment-input').setInputFiles({
    name: 'family-report.pdf',
    mimeType: 'application/pdf',
    buffer: PDF_BYTES,
  });
  // Wait for the first validation to clear `busy` before the second selection,
  // matching the other multi-select specs (two rapid changes can otherwise be
  // dropped by ChatScreen's busy guard on a slower CI runner).
  await expect(page.locator('.attachment-chip')).toHaveCount(1);
  await expect(page.locator('.attachment-chip').first()).toContainText('Ready');
  await page.locator('#attachment-input').setInputFiles({
    name: 'photo.jpg',
    mimeType: 'image/jpeg',
    buffer: jpeg,
  });
  await expect(page.locator('.attachment-chip')).toHaveCount(2);
  await expect(page.locator('.attachment-chip').nth(0)).toContainText('Ready');
  await expect(page.locator('.attachment-chip').nth(1)).toContainText('Ready');
  await page.locator('#chat-message').fill('Send these intact');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.messages article[data-role="assistant"]')).toHaveCount(1, {
    timeout: 15_000,
  });

  expect(posts).toHaveLength(1);
  expect(posts[0]!.path).toBe('/scenario-typed-parts/v1/chat/completions');
  const body = JSON.parse(posts[0]!.body) as {
    messages: Array<{
      role: string;
      content:
        | string
        | Array<{
            type: string;
            text?: string;
            image_url?: { url?: string };
            file?: { filename?: string; file_data?: string };
          }>;
    }>;
  };
  const user = body.messages.find((message) => message.role === 'user');
  expect(Array.isArray(user?.content)).toBe(true);
  const content = Array.isArray(user?.content) ? user.content : [];
  const textPart = content.find((part) => part.type === 'text');
  const filePart = content.find((part) => part.type === 'file');
  const imagePart = content.find((part) => part.type === 'image_url');
  expect(textPart?.text).toBe('Send these intact');
  expect(filePart?.file).toEqual({
    filename: 'family-report.pdf',
    file_data: PDF_BYTES.toString('base64'),
  });
  expect(imagePart?.image_url?.url).toBe(`data:image/jpeg;base64,${jpeg.toString('base64')}`);
  expect(posts[0]!.body).not.toContain(SESSION_PROVIDER_SECRET);
  expect(await inspectAttachmentStores(page, PDF_MARKER)).toEqual({
    manifests: 1,
    records: 2,
    blobs: 2,
    plaintextLeak: false,
  });
});

test('unsupported media, mismatched files and model-gated photo.jpg are blocked visibly and never transmitted', async ({
  page,
  appOrigin,
}) => {
  const foreign = recordForeignRequests(page, appOrigin);
  const typedEndpoint = `${FAKE_PROVIDER_ORIGIN}/scenario-typed-parts/v1`;
  const posts = captureProviderPosts(page, FAKE_PROVIDER_ORIGIN);
  await freshLaunch(page);
  await openE2eProviders(page);
  await createE2eProvider(page, {
    id: 'fake-openai',
    name: 'Fake OpenAI',
    endpoint: typedEndpoint,
    secret: SESSION_PROVIDER_SECRET,
  });
  await createE2eModel(page, { id: 'text-model', name: 'Text model', input: ['text'] });
  await createE2eModel(page, {
    id: 'vision-model',
    name: 'Vision model',
    input: ['text', 'image', 'file'],
  });
  await backToChat(page);
  await page.locator('#model-picker').selectOption({ label: 'Text model' });
  await expect(page.getByRole('status').filter({ hasText: 'Sending to' })).toContainText(
    'Text model',
  );

  const jpeg = jpegBytes();
  const clipMarker = Buffer.from('not a real video marker', 'utf8');
  const voiceMarker = Buffer.from('not a real audio marker', 'utf8');
  const docxMarker = Buffer.from('unsupported document marker', 'utf8');
  await page.locator('#attachment-input').setInputFiles([
    { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: jpeg },
    { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: jpeg },
    { name: 'clip.mp4', mimeType: 'video/mp4', buffer: clipMarker },
    { name: 'voice.m4a', mimeType: 'audio/mp4', buffer: voiceMarker },
    { name: 'notes.docx', mimeType: 'application/msword', buffer: docxMarker },
    { name: 'fake.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('fake image', 'utf8') },
  ]);
  await expect(page.locator('.attachment-chip')).toHaveCount(6);
  await expect(page.locator('.attachment-chip').nth(0)).toContainText('photo.jpg');
  await expect(page.locator('.attachment-chip').nth(0)).toContainText('Rejected');
  await expect(page.locator('.attachment-chip').nth(0)).toContainText(
    'Remove this file or change the model.',
  );
  await expect(
    page.locator('.attachment-chip').nth(0).getByRole('button', { name: 'Change model' }),
  ).toBeVisible();
  await expect(page.locator('.attachment-chip').nth(1)).toContainText('photo.jpg');
  for (const index of [2, 3, 4, 5]) {
    await expect(page.locator('.attachment-chip').nth(index)).toContainText('Rejected');
    await expect(
      page
        .locator('.attachment-chip')
        .nth(index)
        .getByRole('button', { name: /Remove/ }),
    ).toBeVisible();
  }
  expect(foreign).toEqual([]);
  expect(posts).toEqual([]);

  // Change model focuses the model picker; selecting a capable model rechecks
  // the gated files back to ready without sending anything.
  await page
    .locator('.attachment-chip')
    .nth(0)
    .getByRole('button', { name: 'Change model' })
    .click();
  await expect(page.locator('#model-picker')).toBeFocused();
  await page.locator('#model-picker').selectOption({ label: 'Vision model' });
  await expect(page.getByRole('status').filter({ hasText: 'Sending to' })).toContainText(
    'Vision model',
  );
  await expect(page.locator('.attachment-chip').nth(0)).toContainText('Ready');
  await expect(page.locator('.attachment-chip').nth(1)).toContainText('Ready');
  await expect(page.locator('.attachment-chip').nth(2)).toContainText('Rejected');
  await page.locator('#attachment-input').setInputFiles({
    name: 'family-report.pdf',
    mimeType: 'application/pdf',
    buffer: PDF_BYTES,
  });
  await expect(page.locator('.attachment-chip')).toHaveCount(7);
  await expect(page.locator('.attachment-chip').nth(6)).toContainText('Ready');
  expect(posts).toEqual([]);

  await page.locator('#chat-message').fill('Only the valid files leave');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.messages article[data-role="assistant"]')).toHaveCount(1, {
    timeout: 15_000,
  });
  expect(posts).toHaveLength(1);
  const sentBody = posts[0]!.body;
  expect(sentBody).toContain(PDF_BYTES.toString('base64'));
  expect(sentBody).toContain(jpeg.toString('base64'));
  expect(sentBody).not.toContain(clipMarker.toString('utf8'));
  expect(sentBody).not.toContain(voiceMarker.toString('utf8'));
  expect(sentBody).not.toContain(docxMarker.toString('utf8'));
  expect(sentBody).not.toContain('clip.mp4');
  expect(sentBody).not.toContain('voice.m4a');
  expect(sentBody).not.toContain('notes.docx');
});

test('retry rechecks model capability and discloses historical files, destination and cost before resending', async ({
  page,
}) => {
  const failingEndpoint = `${FAKE_PROVIDER_ORIGIN}/scenario-401/v1`;
  const posts = captureProviderPosts(page, FAKE_PROVIDER_ORIGIN);
  await freshLaunch(page);
  await openE2eProviders(page);
  await createE2eProvider(page, {
    id: 'fake-openai',
    name: 'Fake OpenAI',
    endpoint: failingEndpoint,
    secret: SESSION_PROVIDER_SECRET,
  });
  await createE2eModel(page, { id: 'file-model', name: 'File model', input: ['text', 'file'] });
  await createE2eModel(page, { id: 'text-model', name: 'Text model', input: ['text'] });
  await backToChat(page);
  await page.locator('#model-picker').selectOption({ label: 'File model' });
  await expect(page.getByRole('status').filter({ hasText: 'Sending to' })).toContainText(
    'File model',
  );

  await page.locator('#attachment-input').setInputFiles({
    name: 'retry-report.pdf',
    mimeType: 'application/pdf',
    buffer: PDF_BYTES,
  });
  await expect(page.locator('.attachment-chip').first()).toContainText('Ready');
  await page.locator('#chat-message').fill('Retry this turn');
  await page.getByRole('button', { name: 'Send' }).click();
  const retryButton = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(retryButton).toBeVisible({ timeout: 15_000 });
  expect(posts).toHaveLength(1);

  // Same-destination retry still requires explicit resend disclosure.
  await retryButton.click();
  const confirm = page.locator('#destination-change-confirm');
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('retry-report.pdf');
  await expect(confirm).toContainText('Fake OpenAI');
  await expect(confirm).toContainText('Estimated cost');
  expect(posts).toHaveLength(1);
  await page.locator('#destination-change-cancel-button').click();
  await expect(confirm).toHaveCount(0);
  expect(posts).toHaveLength(1);

  // Switching to a text-only model blocks the historical PDF on retry.
  await page.locator('#model-picker').selectOption({ label: 'Text model' });
  await expect(page.getByRole('status').filter({ hasText: 'Sending to' })).toContainText(
    'Text model',
  );
  await expect(page.locator('#historical-attachments')).toContainText('retry-report.pdf');
  await expect(page.locator('#historical-attachments')).toContainText('Blocked');
  await retryButton.click();
  await expect(page.locator('#historical-attachments')).toContainText('Blocked');
  expect(posts).toHaveLength(1);

  // Switching back allows resend only after explicit confirmation.
  await page.locator('#model-picker').selectOption({ label: 'File model' });
  await expect(page.locator('#historical-attachments')).not.toContainText('Blocked');
  await retryButton.click();
  await expect(confirm).toBeVisible();
  await page.locator('#destination-change-confirm-button').click();
  await expect.poll(() => posts.length, { timeout: 15_000 }).toBe(2);
  expect(posts[1]!.body).toContain(PDF_BYTES.toString('base64'));
});

test('missing encrypted blobs fail closed, explicit removal skips the file, and restart restores the chat', async ({
  page,
}) => {
  const typedEndpoint = `${FAKE_PROVIDER_ORIGIN}/scenario-protocol-check/v1`;
  const posts = captureProviderPosts(page, FAKE_PROVIDER_ORIGIN);
  await freshLaunch(page);
  await configureFakeProvider(page, { endpoint: typedEndpoint, secretMode: 'encrypted' });
  await page.locator('#attachment-input').setInputFiles({
    name: 'restart-report.pdf',
    mimeType: 'application/pdf',
    buffer: PDF_BYTES,
  });
  await expect(page.locator('.attachment-chip').first()).toContainText('Ready');
  await page.locator('#chat-message').fill('First attachment turn');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.messages article[data-role="assistant"]')).toHaveCount(1, {
    timeout: 15_000,
  });
  await expect(page.getByText('The assistant is responding...')).toHaveCount(0);
  expect(posts).toHaveLength(1);

  await page.reload();
  await expect(page.getByText('Personal').first()).toBeVisible();
  await page.locator('.session-row-main').click();
  await expect(page.locator('.messages article[data-role="user"]')).toHaveCount(1);
  await expect(page.locator('#historical-attachments')).toContainText('restart-report.pdf');
  await expect(page.locator('#historical-attachments')).not.toContainText('Blocked');

  // Deleting the encrypted blob out from under the reference fails closed.
  await deleteRawAttachmentBlobs(page);
  await page.locator('#chat-message').fill('After blob deletion');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('#historical-attachments')).toContainText('Blocked');
  await expect(page.getByRole('alert').first()).toBeVisible();
  expect(posts).toHaveLength(1);

  // Explicit Remove records the removed state; the next send skips the file.
  await page
    .locator('#historical-attachments')
    .getByRole('button', { name: /Remove/ })
    .click();
  await expect(page.locator('#historical-attachments [data-state="removed"]')).toHaveCount(1);
  await page.locator('#chat-message').fill('After explicit removal');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.messages article[data-role="assistant"]')).toHaveCount(2, {
    timeout: 15_000,
  });
  await expect.poll(() => posts.length).toBe(2);
  expect(posts[1]!.body).not.toContain(PDF_BYTES.toString('base64'));
});

test('incognito sends a supported PDF intact while leaving zero durable attachment rows', async ({
  page,
  appOrigin,
}) => {
  const typedEndpoint = `${FAKE_PROVIDER_ORIGIN}/scenario-typed-parts/v1`;
  const foreign = recordForeignRequests(page, appOrigin);
  const posts = captureProviderPosts(page, FAKE_PROVIDER_ORIGIN);
  await freshLaunch(page);
  await configureFakeProvider(page, { endpoint: typedEndpoint });
  await page.getByRole('button', { name: 'New incognito chat' }).click();
  await expect(
    page.getByText('Incognito chats are not saved and never write memory.'),
  ).toBeVisible();
  await page.locator('#attachment-input').setInputFiles({
    name: 'incognito-report.pdf',
    mimeType: 'application/pdf',
    buffer: PDF_BYTES,
  });
  await expect(page.locator('.attachment-chip').first()).toContainText('Ready');
  expect(foreign).toEqual([]);
  await page.locator('#chat-message').fill('Incognito attachment');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Héllo ', { exact: false })).toBeVisible({ timeout: 15_000 });
  expect(posts).toHaveLength(1);
  expect(posts[0]!.body).toContain(PDF_BYTES.toString('base64'));
  expect(await inspectAttachmentStores(page, PDF_MARKER)).toEqual({
    manifests: 0,
    records: 0,
    blobs: 0,
    plaintextLeak: false,
  });
});
