/**
 * Computed-style guard for the root-scoped web theme.
 *
 * These are DOM/style assertions, not visual snapshots. The expected palette
 * comes from the same pure token module as the application; the small color
 * parser and WCAG contrast calculation live here so no dependency is needed.
 *
 * The first test is the accepted F4 guard and stays byte-identical: if token
 * publication is ever moved off the document root, its `html/root` assertion
 * fails first. The later tests extend the same computed-color machinery
 * across the composer, the menus (session rows, list rows, model select) and
 * the provider/connection sheet in both schemes, plus keyboard focus,
 * readable disabled states and scaled-font layout integrity.
 */
import type { Page } from '@playwright/test';

import { tokenVariables, type ColorScheme } from '../src/tokens';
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

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

interface StyleSnapshot {
  readonly color: string;
  readonly backgroundColor: string;
  readonly colorScheme: string;
  readonly dataTheme: string | null;
  readonly inlineStyle: string | null;
  readonly variables: {
    readonly background: string;
    readonly surface: string;
    readonly surfaceRaised: string;
    readonly text: string;
  };
}

function parseColor(value: string): Rgb {
  const hexMatch = /^#([\da-f]{6})$/i.exec(value);
  const hex = hexMatch?.[1];
  if (hex !== undefined) {
    return {
      r: Number.parseInt(hex.slice(0, 2), 16),
      g: Number.parseInt(hex.slice(2, 4), 16),
      b: Number.parseInt(hex.slice(4, 6), 16),
    };
  }

  const rgbMatch =
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)$/i.exec(value);
  const r = rgbMatch?.[1];
  const g = rgbMatch?.[2];
  const b = rgbMatch?.[3];
  if (r === undefined || g === undefined || b === undefined) {
    throw new Error(`Unsupported computed color: ${value}`);
  }
  return { r: Number(r), g: Number(g), b: Number(b) };
}

function linearChannel(channel: number): number {
  const srgb = channel / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

function luminance(color: Rgb): number {
  return (
    0.2126 * linearChannel(color.r) +
    0.7152 * linearChannel(color.g) +
    0.0722 * linearChannel(color.b)
  );
}

function contrastRatio(foreground: Rgb, background: Rgb): number {
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

async function readStyle(page: Page, selector: string): Promise<StyleSnapshot> {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        color: style.color,
        backgroundColor: style.backgroundColor,
        colorScheme: style.colorScheme,
        dataTheme: element.getAttribute('data-theme'),
        inlineStyle: element.getAttribute('style'),
        variables: {
          background: style.getPropertyValue('--color-bg').trim(),
          surface: style.getPropertyValue('--color-surface').trim(),
          surfaceRaised: style.getPropertyValue('--color-surface-raised').trim(),
          text: style.getPropertyValue('--color-text').trim(),
        },
      };
    });
}

function expectVariables(snapshot: StyleSnapshot, scheme: ColorScheme, label: string): void {
  const expected = tokenVariables(scheme);
  expect(snapshot.variables.background, `${label}: root --color-bg publication`).toBe(
    expected['--color-bg'],
  );
  expect(snapshot.variables.surface, `${label}: --color-surface`).toBe(expected['--color-surface']);
  expect(snapshot.variables.surfaceRaised, `${label}: --color-surface-raised`).toBe(
    expected['--color-surface-raised'],
  );
  expect(snapshot.variables.text, `${label}: --color-text`).toBe(expected['--color-text']);
}

function expectColor(actual: string, expected: string | undefined, label: string): void {
  if (expected === undefined) {
    throw new Error(`Missing expected token for ${label}`);
  }
  expect(parseColor(actual), label).toEqual(parseColor(expected));
}

function expectReadable(label: string, snapshot: StyleSnapshot): void {
  const foreground = parseColor(snapshot.color);
  const background = parseColor(snapshot.backgroundColor);
  expect(foreground, `${label}: foreground and background must differ`).not.toEqual(background);
  expect(
    contrastRatio(foreground, background),
    `${label}: normal-text WCAG AA contrast must be at least 4.5:1`,
  ).toBeGreaterThanOrEqual(4.5);
}

async function expectAppearance(page: Page, scheme: ColorScheme): Promise<void> {
  const root = await readStyle(page, 'html');
  const body = await readStyle(page, 'body');
  const app = await readStyle(page, '.app');
  const panel = await readStyle(page, '.panel');
  const input = await readStyle(page, '.input');
  const button = await readStyle(page, '.button-primary');
  const expected = tokenVariables(scheme);

  // Keep this first: if publication is reverted to .app only, html has an
  // empty custom property and this exact assertion catches the scope bug.
  expectVariables(root, scheme, 'html/root');
  expectVariables(body, scheme, 'body');
  expectVariables(app, scheme, '.app');
  expectVariables(panel, scheme, '.panel');
  expectVariables(input, scheme, '.input');
  expectVariables(button, scheme, '.button-primary');

  expect(root.dataTheme, 'html data-theme follows the system scheme').toBe(scheme);
  expect(root.colorScheme, 'html color-scheme').toBe(scheme);
  expect(body.colorScheme, 'body inherits color-scheme').toBe(scheme);
  expect(app.inlineStyle ?? '', '.app must not retain scoped token variables').not.toContain(
    '--color-',
  );

  expectColor(body.color, expected['--color-text'], 'body foreground');
  expectColor(body.backgroundColor, expected['--color-bg'], 'body background');
  expectColor(app.color, expected['--color-text'], '.app foreground');
  expectColor(panel.color, expected['--color-text'], 'panel foreground');
  expectColor(panel.backgroundColor, expected['--color-surface'], 'panel background');
  expectColor(input.color, expected['--color-text'], 'input foreground');
  expectColor(input.backgroundColor, expected['--color-surface-raised'], 'input background');
  expectColor(button.color, expected['--color-accent-text'], 'primary button foreground');
  expectColor(button.backgroundColor, expected['--color-accent'], 'primary button background');

  expectReadable('body', body);
  expectReadable('panel', panel);
  expectReadable('input', input);
  expectReadable('primary button', button);
}

for (const scheme of ['light', 'dark'] as const) {
  test(`root theme and readable controls follow ${scheme} and live system changes`, async ({
    page,
  }) => {
    // Emulate before navigation so the initial boot, not just a later change,
    // is covered. Each test gets a fresh ephemeral vault/first-run screen.
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/');
    await expect(page.locator('.panel')).toBeVisible();
    await expect(page.locator('.input').first()).toBeVisible();
    await expectAppearance(page, scheme);

    let navigations = 0;
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        navigations += 1;
      }
    });
    const nextScheme = scheme === 'light' ? 'dark' : 'light';
    await page.emulateMedia({ colorScheme: nextScheme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', nextScheme);
    await expectAppearance(page, nextScheme);
    expect(navigations, 'system scheme changes must not reload the document').toBe(0);
  });
}

// ---------------------------------------------------------------------------
// Row 3.1 expansion: composer, menus and the provider/connection sheet.
// ---------------------------------------------------------------------------

interface InkReading {
  readonly tagName: string;
  readonly id: string;
  readonly className: string;
  readonly color: string;
  readonly background: string;
  readonly cursor: string;
}

interface FocusReading extends InkReading {
  readonly outlineWidth: string;
  readonly outlineStyle: string;
  readonly outlineColor: string;
}

/**
 * Foreground, plus the first effective background found by walking ancestors
 * (a transparent element inherits the first painted background behind it).
 * This is the same WCAG math as `expectReadable`, but it also works for
 * controls whose own background is transparent.
 */
/**
 * Foreground, plus the first effective background found by walking ancestors
 * (a transparent element inherits the first painted background behind it).
 * This is the same WCAG math as `expectReadable`, but it also works for
 * controls whose own background is transparent.
 */
async function readInk(page: Page, selector: string): Promise<InkReading> {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const effectiveBackground = (start: Element): string => {
        let node: Element | null = start;
        while (node !== null) {
          const color = getComputedStyle(node).backgroundColor;
          const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/i.exec(color);
          if (match !== null && (match[4] === undefined || Number(match[4]) > 0.01)) {
            return color;
          }
          node = node.parentElement;
        }
        return 'rgb(255, 255, 255)';
      };
      const style = getComputedStyle(element);
      return {
        tagName: element.tagName.toLowerCase(),
        id: element instanceof HTMLElement ? element.id : '',
        className: element instanceof HTMLElement ? element.className : '',
        color: style.color,
        background: effectiveBackground(element),
        cursor: style.cursor,
      };
    });
}

async function readFocus(page: Page): Promise<FocusReading> {
  return page.evaluate(() => {
    const effectiveBackground = (start: Element): string => {
      let node: Element | null = start;
      while (node !== null) {
        const color = getComputedStyle(node).backgroundColor;
        const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/i.exec(color);
        if (match !== null && (match[4] === undefined || Number(match[4]) > 0.01)) {
          return color;
        }
        node = node.parentElement;
      }
      return 'rgb(255, 255, 255)';
    };
    const element = document.activeElement as HTMLElement | null;
    if (element === null || element === document.body) {
      return {
        tagName: 'body',
        id: '',
        className: '',
        color: '',
        background: '',
        cursor: '',
        outlineWidth: '0px',
        outlineStyle: 'none',
        outlineColor: 'rgba(0, 0, 0, 0)',
      };
    }
    const style = getComputedStyle(element);
    return {
      tagName: element.tagName.toLowerCase(),
      id: element.id,
      className: element.className,
      color: style.color,
      // The focus ring is drawn with an offset outside the element, so its
      // adjacent background is what sits behind the ring, not the element's
      // own background.
      background: effectiveBackground(element.parentElement ?? element),
      cursor: style.cursor,
      outlineWidth: style.outlineWidth,
      outlineStyle: style.outlineStyle,
      outlineColor: style.outlineColor,
    };
  });
}

function expectContrast(label: string, foreground: string, background: string, min: number): void {
  expect(
    contrastRatio(parseColor(foreground), parseColor(background)),
    `${label}: WCAG contrast computed from rendered colors must be at least ${min}:1`,
  ).toBeGreaterThanOrEqual(min);
}

function expectVisibleFocus(focus: FocusReading): void {
  const label =
    focus.id !== '' ? `#${focus.id}` : `.${focus.className.split(' ')[0] ?? focus.tagName}`;
  expect(
    ['none', 'hidden'],
    `${label}: keyboard focus must leave a visible indicator`,
  ).not.toContain(focus.outlineStyle);
  expect(
    Number.parseFloat(focus.outlineWidth),
    `${label}: focus indicator width`,
  ).toBeGreaterThanOrEqual(2);
  expectContrast(
    `${label}: focus indicator vs adjacent background`,
    focus.outlineColor,
    focus.background,
    3,
  );
}

function boxesIntersect(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

async function openChatForAppearance(page: Page, workspaceName: string): Promise<void> {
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
  await expect(page.locator('#chat-message')).toBeVisible();
}

for (const scheme of ['light', 'dark'] as const) {
  const other: ColorScheme = scheme === 'light' ? 'dark' : 'light';

  test(`composer, menus and the connection sheet meet contrast, focus and disabled rules in ${scheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openChatForAppearance(page, `Appearance ${scheme}`);
    const expected = tokenVariables(scheme);

    // Root publication must hold on the live chat screen too.
    expectVariables(await readStyle(page, 'html'), scheme, `${scheme} chat: html/root`);

    // Disabled states are readable, not near-invisible: explicit disabled
    // tokens, a not-allowed cursor, and >= 4.5:1 computed text contrast.
    const sendSelector = 'form.composer button[type="submit"]';
    const sendDisabled = await readInk(page, sendSelector);
    expect(sendDisabled.cursor, 'disabled Send keeps a not-allowed cursor').toBe('not-allowed');
    expectColor(sendDisabled.color, expected['--color-text-disabled'], 'disabled Send ink');
    expectContrast(
      'disabled Send text vs its background',
      sendDisabled.color,
      sendDisabled.background,
      4.5,
    );

    // Composer: raised control surface, normal ink, accent primary action.
    await page.locator('#chat-message').fill('appearance probe');
    const composer = await readInk(page, '#chat-message');
    expectColor(composer.color, expected['--color-text'], 'composer ink');
    expectColor(composer.background, expected['--color-surface-raised'], 'composer surface');
    expectContrast('composer text', composer.color, composer.background, 4.5);

    const send = await readInk(page, sendSelector);
    expectColor(send.color, expected['--color-accent-text'], 'Send ink');
    expectColor(send.background, expected['--color-accent'], 'Send accent');
    expectContrast('Send label vs accent', send.color, send.background, 4.5);

    const stop = await readInk(page, 'form.composer button[aria-label="Stop"]');
    expect(stop.cursor, 'disabled Stop keeps a not-allowed cursor').toBe('not-allowed');
    expectColor(stop.color, expected['--color-text-disabled'], 'disabled Stop ink');
    expectContrast('disabled Stop text vs its background', stop.color, stop.background, 4.5);

    // Menus: the session list is the recessed layer; rows sit above it with
    // normal ink and muted meta.
    const list = await page
      .locator('.session-list')
      .first()
      .evaluate((element) => ({
        sunken: getComputedStyle(element).getPropertyValue('--color-surface-sunken').trim(),
        background: getComputedStyle(element).backgroundColor,
      }));
    expect(list.sunken, 'sunken token is published').toBe(expected['--color-surface-sunken']);
    expectColor(list.background, expected['--color-surface-sunken'], 'session list recessed layer');

    const row = await readInk(page, '.session-row-main');
    expectColor(row.color, expected['--color-text'], 'menu row ink');
    expectContrast('menu row title', row.color, row.background, 4.5);
    const meta = await readInk(page, '.session-row-meta');
    expectColor(meta.color, expected['--color-text-muted'], 'menu row meta ink');
    expectContrast('menu row meta', meta.color, meta.background, 4.5);

    // Keyboard focus: Tab must visibly mark every stop and reach the menu
    // rows, the model menu and the composer.
    await page.evaluate(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement) {
        active.blur();
      }
    });
    const focusedIds = new Set<string>();
    let focusedMenuRow = false;
    for (let step = 0; step < 25; step += 1) {
      await page.keyboard.press('Tab');
      const focus = await readFocus(page);
      if (focus.tagName === 'body') {
        continue;
      }
      expectVisibleFocus(focus);
      focusedIds.add(focus.id);
      focusedMenuRow = focusedMenuRow || focus.className.includes('session-row-main');
      if (focusedIds.has('chat-message')) {
        break;
      }
    }
    expect(focusedMenuRow, 'Tab reaches a session menu row').toBe(true);
    expect([...focusedIds], 'Tab reaches the model menu').toContain('model-picker');
    expect([...focusedIds], 'Tab reaches the composer').toContain('chat-message');

    // Provider/connection sheet in the same scheme.
    await openE2eProviders(page);
    await page.getByRole('button', { name: 'New provider' }).click();
    const field = await readInk(page, '#provider-name');
    expectColor(field.color, expected['--color-text'], 'sheet field ink');
    expectColor(field.background, expected['--color-surface-raised'], 'sheet field surface');
    expectContrast('sheet field text', field.color, field.background, 4.5);
    const fieldLabel = await readInk(page, 'label[for="provider-name"]');
    expectColor(fieldLabel.color, expected['--color-text-muted'], 'sheet field label ink');
    expectContrast('sheet field label', fieldLabel.color, fieldLabel.background, 4.5);
    const sheetRow = await readInk(page, '.list-item-button');
    expectColor(sheetRow.color, expected['--color-text'], 'sheet list row ink');
    expectContrast('sheet list row', sheetRow.color, sheetRow.background, 4.5);

    // A live system change must repaint the sheet with the other palette.
    await page.emulateMedia({ colorScheme: other });
    await expect(page.locator('html')).toHaveAttribute('data-theme', other);
    const expectedOther = tokenVariables(other);
    const flipped = await readInk(page, '#provider-name');
    expectColor(flipped.color, expectedOther['--color-text'], 'live change repaints the sheet ink');
    expectColor(
      flipped.background,
      expectedOther['--color-surface-raised'],
      'live change repaints the sheet surface',
    );
    expectContrast('sheet field text after live change', flipped.color, flipped.background, 4.5);
  });

  test(`a scaled font does not clip or overlap the composer or a menu row in ${scheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openChatForAppearance(page, `Appearance zoom ${scheme}`);

    // Chromium's user zoom scales every px value the same way an OS text
    // enlargement does for a fixed-px design; nothing may clip or collide.
    // Set the zoom through CSSOM (the production CSP forbids inline <style>).
    await page.evaluate(() => {
      document.documentElement.style.setProperty('zoom', '2');
    });

    const composerBox = await page.locator('#chat-message').boundingBox();
    const sendBox = await page.getByRole('button', { name: 'Send' }).boundingBox();
    expect(composerBox, 'composer stays laid out at 2x').not.toBeNull();
    expect(sendBox, 'Send stays laid out at 2x').not.toBeNull();
    expect(
      boxesIntersect(composerBox!, sendBox!),
      'the zoomed composer must not overlap Send',
    ).toBe(false);

    const composerMetrics = await page.locator('#chat-message').evaluate((element) => ({
      clientHeight: element.clientHeight,
      overflowY: getComputedStyle(element).overflowY,
    }));
    expect(composerMetrics.clientHeight, 'the composer keeps a real height at 2x').toBeGreaterThan(
      0,
    );
    expect(
      ['hidden', 'clip'],
      'composer content must stay reachable (scrollable), never clipped',
    ).not.toContain(composerMetrics.overflowY);

    const rowBox = await page.locator('.session-row').first().boundingBox();
    const titleBox = await page
      .locator('.session-row')
      .first()
      .locator('.session-row-title')
      .boundingBox();
    expect(rowBox, 'a menu row stays laid out at 2x').not.toBeNull();
    expect(titleBox, 'a menu row title stays laid out at 2x').not.toBeNull();
    expect(
      titleBox!.y >= rowBox!.y - 1 &&
        titleBox!.y + titleBox!.height <= rowBox!.y + rowBox!.height + 1,
      'a menu row must contain its title at 2x zoom',
    ).toBe(true);

    const selectBox = await page.locator('#model-picker').boundingBox();
    expect(selectBox, 'the model menu stays laid out at 2x').not.toBeNull();
    expect(
      boxesIntersect(selectBox!, composerBox!),
      'the zoomed model menu must not overlap the composer',
    ).toBe(false);
  });
}
