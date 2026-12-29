/**
 * Production PWA shell and security-header proofs (plan step 26 / 8.1 part 1).
 *
 * Exercises the built artifact served by `vite preview` on the existing strict
 * loopback port and the designated fake provider only. Proves the explicit
 * root base, manifest/icons/headers, versioned static precache allowlist,
 * non-caching of API/auth/upload/export/transcript/provider traffic, offline
 * boot and safe update prompting after streams settle without clearing product
 * data, URL/demo hygiene, and absence of test/secret markers in the built files.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

const DIST_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');

function listFiles(directory: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      out.push(...listFiles(path.join(directory, entry.name), relative));
    } else if (entry.isFile()) {
      out.push(relative);
    }
  }
  return out.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

function generatedBuild(): { version: string; precache: string[] } {
  const sw = fs.readFileSync(path.join(DIST_DIR, 'sw.js'), 'utf8');
  const match = /^const PWA_BUILD = (\{.*\});$/m.exec(sw);
  const payload = match?.[1];
  if (payload === undefined) {
    throw new Error('sw.js has no generated PWA_BUILD allowlist');
  }
  return JSON.parse(payload) as { version: string; precache: string[] };
}

interface CacheSnapshot {
  readonly names: readonly string[];
  readonly entries: readonly { readonly cache: string; readonly url: string }[];
}

async function cacheSnapshot(page: Page): Promise<CacheSnapshot> {
  return page.evaluate(async () => {
    const names = (await caches.keys()).sort();
    const entries: { cache: string; url: string }[] = [];
    for (const name of names) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        entries.push({ cache: name, url: request.url });
      }
    }
    entries.sort((left, right) => left.url.localeCompare(right.url));
    return { names, entries };
  });
}

async function waitForServiceWorkerControl(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    const started = Date.now();
    while (navigator.serviceWorker.controller === null && Date.now() - started < 10_000) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });
  expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
}

async function dataCounts(page: Page): Promise<{ workspaces: number; sessions: number }> {
  return page.evaluate(async () => {
    const count = (storeName: string): Promise<number> =>
      new Promise((resolve) => {
        const request = indexedDB.open('pi-mobile-web');
        request.onerror = () => resolve(0);
        request.onsuccess = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains(storeName)) {
            database.close();
            resolve(0);
            return;
          }
          const transaction = database.transaction(storeName, 'readonly');
          const keys = transaction.objectStore(storeName).getAllKeys();
          keys.onsuccess = () => {
            database.close();
            resolve(keys.result.length);
          };
          keys.onerror = () => {
            database.close();
            resolve(0);
          };
        };
      });
    return { workspaces: await count('workspaces'), sessions: await count('sessions') };
  });
}

test('built artifact serves under explicit root base with manifest, icons, headers and no secret/demo files', async ({
  request,
  appOrigin,
}) => {
  const indexResponse = await request.get(`${appOrigin}/`);
  expect(indexResponse.status()).toBe(200);
  const html = await indexResponse.text();
  expect(html).toContain('<title>Pi-Mobile</title>');
  expect(html).toContain('rel="manifest"');
  expect(html).toContain('href="/manifest.webmanifest"');
  expect(html).toContain('href="/icons/icon.svg"');
  expect(html).toContain('http-equiv="Content-Security-Policy"');
  expect(html).toContain('name="referrer" content="no-referrer"');
  expect(html).toMatch(/(?:src|href)="\/assets\/index-[A-Za-z0-9_-]+\.js"/);
  expect(html).not.toMatch(/(?:src|href)="\.\//);

  const manifestResponse = await request.get(`${appOrigin}/manifest.webmanifest`);
  expect(manifestResponse.status()).toBe(200);
  const manifest = (await manifestResponse.json()) as {
    name: string;
    short_name: string;
    id: string;
    start_url: string;
    scope: string;
    display: string;
    icons: { src: string; type: string; purpose: string }[];
  };
  expect(manifest.name).toBe('Pi-Mobile');
  expect(manifest.short_name).toBe('Pi-Mobile');
  expect(manifest.id).toBe('/');
  expect(manifest.start_url).toBe('/');
  expect(manifest.scope).toBe('/');
  expect(manifest.display).toBe('standalone');
  expect(manifest.icons.map((icon) => icon.purpose).sort()).toEqual(['any', 'maskable']);
  for (const icon of manifest.icons) {
    expect(icon.src.startsWith('/')).toBe(true);
    expect(icon.type).toBe('image/svg+xml');
    const iconResponse = await request.get(`${appOrigin}${icon.src}`);
    expect(iconResponse.status()).toBe(200);
    expect(iconResponse.headers()['content-type']).toContain('image/svg+xml');
  }

  const swResponse = await request.get(`${appOrigin}/sw.js`);
  expect(swResponse.status()).toBe(200);
  expect(swResponse.headers()['content-type']).toMatch(/javascript/);

  const headersResponse = await request.get(`${appOrigin}/_headers`);
  expect(headersResponse.status()).toBe(200);
  const headers = await headersResponse.text();
  expect(headers).toContain("frame-ancestors 'none'");
  expect(headers).toContain('X-Frame-Options: DENY');
  expect(headers).toContain('Referrer-Policy: no-referrer');
  expect(headers).toContain('X-Content-Type-Options: nosniff');
  expect(headers).toContain("connect-src 'self' https:");
  expect(headers).toContain('upgrade-insecure-requests');

  const files = listFiles(DIST_DIR);
  expect(files).toEqual(
    expect.arrayContaining([
      '_headers',
      'icons/icon.svg',
      'icons/maskable.svg',
      'index.html',
      'manifest.webmanifest',
      'sw.js',
    ]),
  );
  for (const file of files) {
    expect(file).not.toMatch(/(^|\/)(demo|example|fixture|tests?)(\/|\.|$)/i);
    expect(file).not.toMatch(/\.(map|jsonl|zip|sqlite|sqlite3|env|npmrc|pem|key)$/i);
  }
  const builtText = files
    .map((file) => fs.readFileSync(path.join(DIST_DIR, file), 'utf8'))
    .join('\n');
  for (const marker of [
    'pi-mobile-e2e-not-a-secret',
    'fake-saved-provider-secret',
    'fake-session-provider-secret',
    'fake-provider',
    'createFakeProvider',
    '127.0.0.1:8787',
    '127.0.0.1:4173',
    'fixtures/security',
    'GITHUB_TOKEN',
    'DEPLOYMENT_SECRET',
  ]) {
    expect(builtText).not.toContain(marker);
  }
});

test('URL entry is normalized to the static root and no key/content remains in the address bar', async ({
  page,
  appOrigin,
}) => {
  const marker = 'synthetic-url-marker-not-a-secret';
  await page.goto(`${appOrigin}/?apiKey=${marker}&prompt=${marker}#${marker}`);
  await expect(page.locator('#chat-message')).toBeVisible();
  expect(page.url()).toBe(`${appOrigin}/`);

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  expect(page.url()).toBe(`${appOrigin}/`);
  const body = await page.locator('body').innerText();
  expect(body).not.toContain(marker);
  expect(body).not.toContain('apiKey=');
  expect(filesNamedDemo()).toBe(false);

  function filesNamedDemo(): boolean {
    return listFiles(DIST_DIR).some((file) =>
      /(^|\/)(demo|example|fixture|tests?)(\/|\.|$)/i.test(file),
    );
  }
});

test('service worker registers at root scope and caches only the versioned static allowlist', async ({
  page,
  context,
  appOrigin,
}) => {
  await freshLaunch(page);
  await waitForServiceWorkerControl(page);

  const registration = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return { scope: reg.scope, scriptURL: reg.active?.scriptURL ?? null };
  });
  expect(registration.scope).toBe(`${appOrigin}/`);
  expect(registration.scriptURL).toBe(`${appOrigin}/sw.js`);

  const build = generatedBuild();
  const before = await cacheSnapshot(page);
  expect(before.names).toEqual([`pi-mobile-static-${build.version}`]);
  const paths = before.entries.map((entry) => new URL(entry.url).pathname).sort();
  expect(before.entries.every((entry) => new URL(entry.url).origin === appOrigin)).toBe(true);
  expect(paths).toEqual([...build.precache].sort());
  expect(paths).not.toContain('/sw.js');
  expect(paths).not.toContain('/_headers');
  expect(paths.some((entry) => /^\/assets\/index-[A-Za-z0-9_-]+\.js$/.test(entry))).toBe(true);
  expect(paths.some((entry) => /^\/assets\/index-[A-Za-z0-9_-]+\.css$/.test(entry))).toBe(true);

  // Non-allowlisted same-origin navigations, image GETs and a POST form are
  // never intercepted into Cache Storage (API, auth, upload, export, transcript).
  const other = await context.newPage();
  for (const pathName of ['/api/messages', '/auth/session', '/upload', '/export', '/transcript']) {
    await other
      .goto(`${appOrigin}${pathName}`, { waitUntil: 'domcontentloaded' })
      .catch(() => undefined);
  }
  await other.close();

  await page.evaluate(async () => {
    const paths = ['/api/messages', '/auth/session', '/upload', '/export', '/transcript'];
    await Promise.all(
      paths.map(
        (pathName) =>
          new Promise<void>((resolve) => {
            const image = new Image();
            image.onload = () => resolve();
            image.onerror = () => resolve();
            image.src = `${pathName}?probe=1`;
          }),
      ),
    );
    const frame = document.createElement('iframe');
    frame.name = 'pwa-probe-frame';
    frame.style.display = 'none';
    document.body.append(frame);
    const form = document.createElement('form');
    form.method = 'post';
    form.action = '/upload';
    form.target = 'pwa-probe-frame';
    document.body.append(form);
    form.submit();
    await new Promise((resolve) => setTimeout(resolve, 300));
    form.remove();
    frame.remove();
  });

  const after = await cacheSnapshot(page);
  expect(after).toEqual(before);
});

test('offline boot serves the precached shell and preserves local product data', async ({
  page,
  context,
}) => {
  await freshLaunch(page);
  await waitForServiceWorkerControl(page);
  expect(await dataCounts(page)).toEqual({ workspaces: 1, sessions: 0 });

  await context.setOffline(true);
  try {
    await page.reload();
    await expect(page.locator('#chat-message')).toBeVisible();
    await expect(page.getByText('Personal').first()).toBeVisible();
    expect(await dataCounts(page)).toEqual({ workspaces: 1, sessions: 0 });
  } finally {
    await context.setOffline(false);
  }
});

test('a waiting update is offered only after streams settle, reloads once and never clears product data', async ({
  page,
}) => {
  await freshLaunch(page);
  await waitForServiceWorkerControl(page);

  await openE2eProviders(page);
  await createE2eProvider(page, {
    id: 'fake-openai',
    name: 'Fake OpenAI',
    secret: SESSION_PROVIDER_SECRET,
  });
  await createE2eModel(page, { id: 'fake-model', name: 'Fake model' });
  await page.getByRole('main').getByRole('button', { name: 'Back to workspaces' }).click();
  await expect(page.locator('#chat-message')).toBeVisible();

  const swPath = path.join(DIST_DIR, 'sw.js');
  const originalSw = fs.readFileSync(swPath);
  try {
    fs.writeFileSync(swPath, Buffer.concat([originalSw, Buffer.from('\n// pwa-update-probe\n')]));
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg?.update();
    });
    await page.evaluate(async () => {
      const started = Date.now();
      while (Date.now() - started < 15_000) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg?.waiting != null) {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error('waiting service worker did not appear');
    });

    const prompt = page.locator('[data-pwa-update="ready"]');
    await expect(prompt).toBeVisible();

    // Start a slow stream: while it is active the update prompt is hidden.
    await page.locator('#chat-message').fill('update while streaming');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText('Héllo ', { exact: false })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    await expect(prompt).toHaveCount(0);

    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(page.getByText('Stopped.')).toBeVisible();
    await expect(prompt).toBeVisible();
    expect(await dataCounts(page)).toEqual({ workspaces: 1, sessions: 1 });

    // No provider or API traffic entered Cache Storage before the update.
    const cache = await cacheSnapshot(page);
    const build = generatedBuild();
    expect(cache.names).toEqual([`pi-mobile-static-${build.version}`]);
    const cachedOrigins = new Set(cache.entries.map((entry) => new URL(entry.url).origin));
    expect([...cachedOrigins]).toEqual([new URL(page.url()).origin]);
    expect(cachedOrigins.has(FAKE_PROVIDER_ORIGIN)).toBe(false);
    expect(cache.entries.some((entry) => /\/v1\//.test(entry.url))).toBe(false);

    await prompt.getByRole('button', { name: 'Reload to update' }).click();
    await expect(page.locator('#chat-message')).toBeVisible();
    await expect(page.getByText('Personal').first()).toBeVisible();
    expect(await dataCounts(page)).toEqual({ workspaces: 1, sessions: 1 });
    await expect(page.locator('[data-pwa-update="ready"]')).toHaveCount(0);
  } finally {
    fs.writeFileSync(swPath, originalSw);
  }
});
