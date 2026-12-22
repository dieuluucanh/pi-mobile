/**
 * Mobile design tokens.
 *
 * One TypeScript source for colors, spacing, radii, type sizes and the layout
 * constants the virtual session list passes to `computeVisibleWindow`. Keeping
 * the row height here means the measurement and the rendered rows can never
 * drift apart.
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
    xs: 4,
    sm: 8,
    md: 12,
    lg: 16,
    xl: 24,
    xxl: 32,
  },
  radius: {
    sm: 6,
    md: 10,
    lg: 16,
    pill: 999,
  },
  font: {
    sizeSm: 12,
    sizeMd: 14,
    sizeLg: 16,
    sizeXl: 22,
  },
  layout: {
    /** Fixed row height of one session entry, in device-independent pixels. */
    sessionRowHeight: 56,
    /** Viewport height used before the list has been measured. */
    sessionListHeight: 320,
    /** Extra rows rendered above and below the viewport. */
    sessionOverscan: 3,
  },
} as const;

export type AppTokens = typeof tokens;
