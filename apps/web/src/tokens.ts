/**
 * Web design tokens.
 *
 * One TypeScript source for the values the CSS reads as custom properties and
 * for the layout constants the virtual session list passes to
 * `computeVisibleWindow`. Keeping the row height here means the measurement and
 * the styles can never drift apart.
 */

export const tokens = {
  color: {
    light: {
      background: '#ffffff',
      surface: '#f6f8fa',
      surfaceRaised: '#eef2f6',
      border: '#6e7781',
      text: '#1f2328',
      textMuted: '#59636e',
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
      border: '#6e7681',
      text: '#e6edf3',
      textMuted: '#9aa4b2',
      accent: '#7aa2f7',
      accentText: '#0d1117',
      danger: '#f7768e',
      dangerSurface: '#3a1d24',
      success: '#9ece6a',
      focus: '#7aa2f7',
    },
  },
  space: {
    xs: '4px',
    sm: '8px',
    md: '12px',
    lg: '16px',
    xl: '24px',
    xxl: '32px',
  },
  radius: {
    sm: '6px',
    md: '10px',
    lg: '16px',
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
    '--color-border': color.border,
    '--color-text': color.text,
    '--color-text-muted': color.textMuted,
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
    '--radius-pill': tokens.radius.pill,
    '--font-family': tokens.font.family,
    '--font-mono': tokens.font.mono,
    '--font-size-sm': tokens.font.sizeSm,
    '--font-size-md': tokens.font.sizeMd,
    '--font-size-lg': tokens.font.sizeLg,
    '--font-size-xl': tokens.font.sizeXl,
    '--session-row-height': `${String(tokens.layout.sessionRowHeight)}px`,
    '--sidebar-width': tokens.layout.sidebarWidth,
  };
}
