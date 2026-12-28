/**
 * Web design tokens.
 *
 * One TypeScript source for the values the CSS reads as custom properties and
 * for the layout constants the virtual session list passes to
 * `computeVisibleWindow`. Keeping the row height here means the measurement and
 * the styles can never drift apart.
 */

/**
 * Semantic color layers, in one table per scheme:
 *
 * - `background` is the canvas; `surface` groups content (panels, sheets);
 *   `surfaceRaised` lifts controls (inputs, buttons, assistant bubbles) one
 *   step further; `surfaceSunken` recesses scrolling containers (transcript,
 *   session list) below the surface. `accentSubtle` tints selected/hovered
 *   rows without a second accent.
 * - Every normal-text pair (text and textMuted against all four layers) and
 *   every control pair (accent/danger/success, accent text, focus ring) is
 *   measured at ≥ 4.5:1; borders and the focus indicator clear 3:1 against
 *   every layer (F4 corrections applied to the Desktop starting palette).
 * - Disabled states use explicit `textDisabled`/`borderDisabled` instead of
 *   opacity blending, so a disabled control stays readable (≥ 4.5:1 text)
 *   while remaining visibly inert.
 */
export const tokens = {
  color: {
    light: {
      background: '#ffffff',
      surface: '#f6f8fa',
      surfaceRaised: '#eef2f6',
      surfaceSunken: '#e3e8ee',
      accentSubtle: '#dee8f7',
      border: '#6e7781',
      borderDisabled: '#9aa3ad',
      text: '#1f2328',
      textMuted: '#59636e',
      textDisabled: '#5e6772',
      accent: '#0757b6',
      accentText: '#ffffff',
      danger: '#a40e26',
      dangerSurface: '#fff1f0',
      success: '#146c2e',
      focus: '#0757b6',
    },
    dark: {
      background: '#0d1117',
      surface: '#161b22',
      surfaceRaised: '#1f2630',
      surfaceSunken: '#0a0c11',
      accentSubtle: '#1c2a44',
      border: '#6e7681',
      borderDisabled: '#586069',
      text: '#e6edf3',
      textMuted: '#9aa4b2',
      textDisabled: '#8a93a3',
      accent: '#7aa2f7',
      accentText: '#0d1117',
      danger: '#f7768e',
      dangerSurface: '#3a1d24',
      success: '#9ece6a',
      focus: '#7aa2f7',
    },
  },
  /** 4-unit spacing grid. */
  space: {
    xs: '4px',
    sm: '8px',
    md: '12px',
    lg: '16px',
    xl: '24px',
    xxl: '32px',
  },
  /** 6/8/10/14 radius scale plus pills. */
  radius: {
    sm: '6px',
    md: '8px',
    lg: '10px',
    xl: '14px',
    pill: '999px',
  },
  font: {
    family: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
    mono: "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace",
    sizeSm: '12px',
    sizeMd: '14px',
    sizeLg: '16px',
    sizeXl: '22px',
  },
  layout: {
    /** Fixed row height of one session entry, in CSS pixels. */
    sessionRowHeight: 56,
    /** Viewport height used before the list has been measured. */
    sessionListHeight: 320,
    /** Extra rows rendered above and below the viewport. */
    sessionOverscan: 3,
    sidebarWidth: '320px',
    /** Collapsible chat rail width (layout sketch, task 3.2). */
    railWidth: '280px',
    /** Centered reading column maximum width (layout sketch, task 3.2). */
    readingWidth: '720px',
  },
} as const;

export type AppTokens = typeof tokens;

export type ColorScheme = 'light' | 'dark';

/** A record of CSS custom properties, spread onto the document root. */
export type TokenVariables = Record<`--${string}`, string>;

/** Map the selected palette and shared tokens to the properties `styles.css` reads. */
export function tokenVariables(scheme: ColorScheme): TokenVariables {
  const color = tokens.color[scheme];
  return {
    '--color-bg': color.background,
    '--color-surface': color.surface,
    '--color-surface-raised': color.surfaceRaised,
    '--color-surface-sunken': color.surfaceSunken,
    '--color-accent-subtle': color.accentSubtle,
    '--color-border': color.border,
    '--color-border-disabled': color.borderDisabled,
    '--color-text': color.text,
    '--color-text-muted': color.textMuted,
    '--color-text-disabled': color.textDisabled,
    '--color-accent': color.accent,
    '--color-accent-text': color.accentText,
    '--color-danger': color.danger,
    '--color-danger-surface': color.dangerSurface,
    '--color-success': color.success,
    '--color-focus': color.focus,
    '--space-xs': tokens.space.xs,
    '--space-sm': tokens.space.sm,
    '--space-md': tokens.space.md,
    '--space-lg': tokens.space.lg,
    '--space-xl': tokens.space.xl,
    '--space-xxl': tokens.space.xxl,
    '--radius-sm': tokens.radius.sm,
    '--radius-md': tokens.radius.md,
    '--radius-lg': tokens.radius.lg,
    '--radius-xl': tokens.radius.xl,
    '--radius-pill': tokens.radius.pill,
    '--font-family': tokens.font.family,
    '--font-mono': tokens.font.mono,
    '--font-size-sm': tokens.font.sizeSm,
    '--font-size-md': tokens.font.sizeMd,
    '--font-size-lg': tokens.font.sizeLg,
    '--font-size-xl': tokens.font.sizeXl,
    '--session-row-height': `${String(tokens.layout.sessionRowHeight)}px`,
    '--sidebar-width': tokens.layout.sidebarWidth,
    '--rail-width': tokens.layout.railWidth,
    '--reading-width': tokens.layout.readingWidth,
  };
}
