/**
 * Computed-style guard for the root-scoped web theme.
 *
 * These are DOM/style assertions, not visual snapshots. The expected palette
 * comes from the same pure token module as the application; the small color
 * parser and WCAG contrast calculation live here so no dependency is needed.
 */
import type { Page } from '@playwright/test';

import { tokenVariables, type ColorScheme } from '../src/tokens';
import { expect, test } from './fixtures';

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
