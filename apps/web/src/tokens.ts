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
    background: '#0d1117',
    surface: '#161b22',
    surfaceRaised: '#1f2630',
    border: '#30363d',
    text: '#e6edf3',
    textMuted: '#9aa4b2',
    accent: '#7aa2f7',
    accentText: '#0d1117',
    danger: '#f7768e',
    dangerSurface: '#3a1d24',
    success: '#9ece6a',
    focus: '#7aa2f7',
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

/** A record of CSS custom properties, spread onto the app root. */
export type TokenVariables = Record<`--${string}`, string>;

/** Map the token source to the CSS custom properties `styles.css` reads. */
export function tokenVariables(): TokenVariables {
  return {
    '--color-bg': tokens.color.background,
    '--color-surface': tokens.color.surface,
    '--color-surface-raised': tokens.color.surfaceRaised,
    '--color-border': tokens.color.border,
    '--color-text': tokens.color.text,
    '--color-text-muted': tokens.color.textMuted,
    '--color-accent': tokens.color.accent,
    '--color-accent-text': tokens.color.accentText,
    '--color-danger': tokens.color.danger,
    '--color-danger-surface': tokens.color.dangerSurface,
    '--color-success': tokens.color.success,
    '--color-focus': tokens.color.focus,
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
