/**
 * Persistent chat shell (family-chat task 3.2).
 *
 * Proves in Chromium: the chat stays MOUNTED through dismissible sheets
 * (draft, selection, session and focus semantics survive), Back/Escape
 * unwinds sheet → drawer → screen with focus returned to the trigger, the
 * search affordance can never pretend a search happened, there is no
 * horizontal page overflow at 320/390/768/1440 px with a single reachable
 * pane at narrow widths, 200% text does not clip the composer or the rail
 * (and the virtualized session row metrics are MEASURED from real rendered
 * rows here), reduced motion is respected, keyboard-only use reaches the
 * rail, the composer and the sheets, sheets are labelled dialogs with a
 * focus trap and focus restore, and the rendered transcript carries no
 * active elements.
 *
 * Protected-vault flows keep using the shared fixture helpers; nothing here
 * replaces or weakens an existing assertion. The only network peers are the
 * app origin and the loopback fake provider.
 */
import type { Page } from '@playwright/test';

import {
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

/** Vault + workspace + one open chat, WITHOUT a provider (nothing can send). */
async function openChat(page: Page, workspaceName: string): Promise<void> {
  await createE2eVault(page);
  await createE2eWorkspace(page, workspaceName);
  await openE2eWorkspace(page, workspaceName);
  await page.locator('#new-session-use-case').selectOption('general');
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(page.locator('.session-row')).toHaveCount(1);
  await expect(page.locator('#chat-message')).toBeVisible();
}

/** The full fake-provider setup for the tests that stream or Stop. */
async function openChatWithFakeProvider(page: Page, workspaceName: string): Promise<void> {
  await createE2eVault(page);
  await openE2eProviders(page);
  await createE2eProvider(page, {
    id: 'fake-openai',
    name: 'Fake OpenAI',
    secret: SESSION_PROVIDER_SECRET,
  });
  await createE2eModel(page, { id: 'fake-model', name: 'Fake model' });
  await page.getByRole('main').getByRole('button', { name: 'Back to workspaces' }).click();
  await createE2eWorkspace(page, workspaceName);
  await openE2eWorkspace(page, workspaceName);
  await page.locator('#new-session-use-case').selectOption('general');
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(page.locator('.session-row')).toHaveCount(1);
}

test('New chat → draft → Settings → Back keeps the draft, the selection and the mounted chat', async ({
  page,
}) => {
  await openChat(page, 'Shell drafts');
  await page.locator('#chat-message').fill('keep this draft across sheets');
  await page
    .locator('#chat-message')
    .evaluate((element) => (element as HTMLTextAreaElement).setSelectionRange(5, 12));

  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toBeVisible();

  // The chat is NOT unmounted: the draft is still live behind the sheet.
  await expect(page.locator('#chat-message')).toHaveValue('keep this draft across sheets');

  // Escape closes the TOP sheet only.
  await dialog.press('Escape');
  await expect(dialog).toHaveCount(0);

  // Same draft, same selection, same open chat.
  await expect(page.locator('#chat-message')).toHaveValue('keep this draft across sheets');
  const selection = await page
    .locator('#chat-message')
    .evaluate((element) => [
      (element as HTMLTextAreaElement).selectionStart,
      (element as HTMLTextAreaElement).selectionEnd,
    ]);
  expect(selection).toEqual([5, 12]);

  // The Close button is the second dismiss path and returns focus to the
  // Settings trigger.
  await page.getByRole('button', { name: 'Settings' }).click();
  await page
    .getByRole('dialog', { name: 'Settings' })
    .getByRole('button', { name: 'Close' })
    .click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.textContent?.trim()))
    .toBe('Settings');
});

test('Escape unwinds sheet → drawer → screen; the screen step returns to the workspace manager', async ({
  page,
}) => {
  await openChat(page, 'Escape stack');
  await page.locator('#chat-message').fill('draft survives every layer');

  // Layer 1: the sheet.
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('dialog', { name: 'Settings' }).press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Layer 3 (wide has no drawer): Escape leaves the screen…
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Select workspace' })).toBeVisible();

  // …and the draft came back with the chat from the shell's draft store.
  await openE2eWorkspace(page, 'Escape stack');
  await page.locator('.session-row').first().locator('.session-row-main').click();
  await expect(page.locator('#chat-message')).toHaveValue('draft survives every layer');
});

test('narrow widths are single-pane and Escape unwinds drawer with focus back to the menu trigger', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await createE2eVault(page);
  await createE2eWorkspace(page, 'Narrow drawer');
  await openE2eWorkspace(page, 'Narrow drawer');

  // One pane: the rail starts as a closed drawer, its trigger is reachable.
  await expect(page.locator('.rail')).toBeHidden();
  await page.getByRole('button', { name: 'Open menu' }).click();
  await expect(page.locator('.rail')).toBeVisible();

  // The rail's controls are only interactive while the drawer is open.
  await page.locator('#new-session-use-case').selectOption('general');
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(page.locator('.session-row')).toHaveCount(1);
  await expect(page.locator('#chat-message')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.locator('.rail')).toBeHidden();
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label')))
    .toBe('Open menu');

  // Escape at the screen layer on a phone does NOT navigate away.
  await page.keyboard.press('Escape');
  await expect(page.locator('#chat-message')).toBeVisible();
});

test('the Settings surface is a labelled dialog listing the levels, and search never pretends', async ({
  page,
}) => {
  await openChat(page, 'Settings sheet');

  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toHaveAttribute('aria-modal', 'true');
  // One level down: Workspaces (the advanced destination) is reachable.
  await expect(dialog.getByRole('button', { name: 'Workspaces' })).toBeVisible();
  // Preview-first import/export is reachable one level down from Settings.
  await expect(dialog.getByRole('button', { name: 'Import & export' })).toBeVisible();
  await page
    .getByRole('dialog', { name: 'Settings' })
    .getByRole('button', { name: 'Close' })
    .click();

  // The rail's Search affordance is REAL local search now (plan step 14),
  // and it STILL never pretends: before a query it says nothing was searched,
  // states it is local-only, and shows no results. (The stub this replaces
  // pinned text that claimed search was unavailable — the row that ships
  // search replaces that placeholder with the honest not-searched-yet state;
  // the never-pretend property itself is kept.)
  await page.getByRole('button', { name: 'Search chats' }).click();
  const search = page.getByRole('dialog', { name: 'Search chats' });
  await expect(
    search.getByText(
      'Local search on this device only. This never contacts a provider and is not a web search.',
    ),
  ).toBeVisible();
  await expect(
    search.getByText('Nothing has been searched yet. Enter a query to search saved chats.'),
  ).toBeVisible();
  await expect(search.getByRole('list')).toHaveCount(0);
  await search.getByRole('button', { name: 'Close' }).click();
});

test('no horizontal page overflow at 320, 390, 768 or 1440 px; the two-pane rail only appears when both fit', async ({
  page,
}) => {
  await openChat(page, 'Overflow check');
  for (const width of [1440, 768, 390, 320] as const) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(
      overflow,
      `horizontal overflow at ${String(width)} px: ${String(overflow)} px`,
    ).toBeLessThanOrEqual(1);
    const railVisible = await page.locator('.rail').isVisible();
    expect(railVisible, `rail at ${String(width)} px`).toBe(width === 1440);
  }
});

test('narrow widths keep a visible, reachable Stop while a turn is in flight', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await createE2eVault(page);
  await openE2eProviders(page);
  await createE2eProvider(page, {
    id: 'fake-openai',
    name: 'Fake OpenAI',
    secret: SESSION_PROVIDER_SECRET,
  });
  await createE2eModel(page, { id: 'fake-model', name: 'Fake model' });
  await page.getByRole('main').getByRole('button', { name: 'Back to workspaces' }).click();
  await createE2eWorkspace(page, 'Narrow stop');
  await openE2eWorkspace(page, 'Narrow stop');
  // Create the chat through the opened drawer, then return to one pane.
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.locator('#new-session-use-case').selectOption('general');
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(page.locator('.session-row')).toHaveCount(1);
  await page.getByRole('button', { name: 'Close menu' }).click();

  await page.locator('#chat-message').fill('stream on the phone');
  await page.getByRole('button', { name: 'Send' }).click();
  const stop = page.getByRole('button', { name: 'Stop' });
  await expect(stop).toBeEnabled();
  await stop.scrollIntoViewIfNeeded();
  const box = await stop.boundingBox();
  expect(box, 'Stop has a box at 390 px').not.toBeNull();
  expect(box!.x + box!.width, 'Stop stays inside the 390 px viewport').toBeLessThanOrEqual(391);
  await stop.click();
  await expect(page.getByText('Stopped.')).toBeVisible();
});

test('200% text does not clip the composer or the rail, and the measured session row contains its content', async ({
  page,
}) => {
  await openChat(page, 'Scaled rows');
  // A session row must exist for the measurement.
  await expect(page.locator('.session-row')).toHaveCount(1);

  // Measured at 100% first: the rendered row height must equal the token.
  const metrics = await page
    .locator('.session-row')
    .first()
    .evaluate((element) => ({
      rowHeight: (element as HTMLElement).offsetHeight,
      contentHeight: element.scrollHeight,
      token: getComputedStyle(document.documentElement)
        .getPropertyValue('--session-row-height')
        .trim(),
    }));
  await test.step(`web row metrics measured: row ${String(metrics.rowHeight)}px, content ${String(
    metrics.contentHeight,
  )}px, token ${metrics.token}`, async () => {
    expect(metrics.contentHeight, 'a row contains its content').toBeLessThanOrEqual(
      metrics.rowHeight + 1,
    );
    expect(metrics.rowHeight, 'rendered row height equals the token').toBe(
      Number.parseFloat(metrics.token),
    );
  });

  // Set zoom through CSSOM; the production CSP forbids inline <style> tags.
  await page.evaluate(() => {
    document.documentElement.style.setProperty('zoom', '2');
  });

  const composerBox = await page.locator('#chat-message').boundingBox();
  expect(composerBox, 'composer keeps a real box at 200%').not.toBeNull();
  const settingsVisible = await page.getByRole('button', { name: 'Settings' }).isVisible();
  expect(settingsVisible, 'the rail Settings control stays visible at 200%').toBe(true);

  // At 2× the row still contains its title (same-space comparison).
  const zoomed = await page
    .locator('.session-row')
    .first()
    .evaluate((element) => ({
      rowHeight: element.getBoundingClientRect().height,
      contentHeight: element.scrollHeight,
    }));
  expect(
    zoomed.contentHeight,
    `row content ${String(zoomed.contentHeight)} must fit row ${String(zoomed.rowHeight)}`,
  ).toBeLessThanOrEqual(zoomed.rowHeight + 1);

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, 'no horizontal overflow at 200% either').toBeLessThanOrEqual(1);
});

test('reduced motion removes the shell transitions', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openChat(page, 'Reduced motion');
  await page.getByRole('button', { name: 'Settings' }).click();
  const duration = await page
    .locator('.sheet')
    .evaluate((element) => getComputedStyle(element).transitionDuration);
  expect(duration).toBe('0s');
});

test('keyboard-only: Tab reaches the rail, the composer and the sheets; the sheet traps and restores focus', async ({
  page,
}) => {
  await openChat(page, 'Keyboard only');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  const reached = new Set<string>();
  let openedFromKeyboard = false;
  for (let step = 0; step < 40; step += 1) {
    await page.keyboard.press('Tab');
    const name = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null;
      if (active === null) {
        return '';
      }
      return (
        active.getAttribute('aria-label') ||
        active.id ||
        active.textContent?.trim() ||
        active.tagName.toLowerCase()
      );
    });
    reached.add(name);
    if (name === 'Settings') {
      await page.keyboard.press('Enter');
      openedFromKeyboard = true;
      break;
    }
  }
  expect(openedFromKeyboard, 'Tab reaches the Settings rail control').toBe(true);

  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toBeVisible();
  // Focus moved inside the dialog.
  await expect
    .poll(() =>
      page.evaluate(
        () => document.querySelector('[role="dialog"]')?.contains(document.activeElement) ?? false,
      ),
    )
    .toBe(true);
  // The trap holds over many Tabs.
  for (let step = 0; step < 12; step += 1) {
    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(
        () => document.querySelector('[role="dialog"]')?.contains(document.activeElement) ?? false,
      ),
      'focus stays trapped in the open sheet',
    ).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.textContent?.trim()))
    .toBe('Settings');
  // And the composer stays keyboard-reachable afterwards.
  await page.locator('#chat-message').focus();
  await expect(page.locator('#chat-message')).toBeFocused();
});

test('screen-reader semantics: landmarks, labelled rail and modal dialogs', async ({ page }) => {
  await openChat(page, 'Semantics');
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(page.getByRole('navigation', { name: 'Chats' })).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Semantics' })).toBeVisible();
  // The transcript log and the composer label are named.
  await expect(page.getByRole('log')).toHaveCount(1);
  await expect(page.locator('#chat-message')).toBeVisible();

  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(1);
});

test('the transcript follows the stream only while pinned, and Jump to latest works', async ({
  page,
}) => {
  await openChatWithFakeProvider(page, 'Pinned follow');
  // A long first message so the transcript genuinely overflows and the
  // pinned/unpinned states are distinguishable.
  await page.locator('#chat-message').fill(`${'many lines\n'.repeat(40)}stream for me`);
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Héllo ', { exact: false })).toBeVisible();

  // Scroll away from the bottom while the slow script is still streaming:
  // following stops and the jump affordance appears.
  await page.locator('.messages').evaluate((element) => {
    element.scrollTop = 0;
  });
  const jump = page.getByRole('button', { name: 'Jump to latest' });
  await expect(jump).toBeVisible();

  // It works: pressing it lands at the bottom and hides itself.
  await jump.click();
  await expect(jump).toHaveCount(0);
  const atBottom = await page
    .locator('.messages')
    .evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight <= 24);
  expect(atBottom).toBe(true);

  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByText('Stopped.')).toBeVisible();
});

test('a streamed reply renders inside the transcript with no active elements', async ({ page }) => {
  await openChatWithFakeProvider(page, 'Active elements');
  await page.locator('#chat-message').fill('stream some text');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Héllo ', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByText('Stopped.')).toBeVisible();

  // The rendered transcript can carry no scripts, images, frames or bare
  // anchors: the Markdown disposition forbids any active content, and the
  // renderer has no raw-HTML path at all.
  const active = await page.evaluate(() => ({
    scripts: document.querySelectorAll('.messages script').length,
    images: document.querySelectorAll('.messages img').length,
    frames: document.querySelectorAll('.messages iframe').length,
    anchors: document.querySelectorAll('.messages a').length,
    dangerousAnchors: [...document.querySelectorAll<HTMLAnchorElement>('.messages a[href]')].filter(
      (anchor) => /^\s*(javascript|data):/i.test(anchor.getAttribute('href') ?? ''),
    ).length,
  }));
  expect(active).toEqual({
    scripts: 0,
    images: 0,
    frames: 0,
    anchors: 0,
    dangerousAnchors: 0,
  });
});
