/**
 * Mobile design tokens.
 *
 * One TypeScript source for the semantic color palettes, spacing, radii,
 * type sizes and the layout constants the virtual session list passes to
 * `computeVisibleWindow`. Keeping the row height here means the measurement
 * and the rendered rows can never drift apart.
 *
 * The palette mirrors the web token module (`apps/web/src/tokens.ts`) value
 * for value so both shells stay coherent: canvas (`background`), grouping
 * surface, raised controls and sunken scrolling containers, one restrained
 * accent plus a subtle accent tint for selected/hovered rows, and explicit
 * disabled colors instead of opacity blending. The values carry the F4
 * contrast corrections: every normal-text pair against every layer measures
 * at 4.5:1 or better, and borders, the accent and the focus color clear 3:1
 * against every layer.
 */

export type ColorScheme = 'light' | 'dark';

export interface Palette {
  readonly background: string;
  readonly surface: string;
  readonly surfaceRaised: string;
  readonly surfaceSunken: string;
  readonly accentSubtle: string;
  readonly border: string;
  readonly borderDisabled: string;
  readonly text: string;
  readonly textMuted: string;
  readonly textDisabled: string;
  readonly accent: string;
  readonly accentText: string;
  readonly danger: string;
  readonly dangerSurface: string;
  readonly success: string;
  readonly focus: string;
}

export const palettes: Readonly<Record<ColorScheme, Palette>> = {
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
};

/** The palette for one scheme. */
export function paletteFor(scheme: ColorScheme): Palette {
  return palettes[scheme];
}

/**
 * Resolve the platform scheme (`null` on platforms without one) to a palette
 * choice. The default is dark, which is the palette the shells shipped with.
 */
export function resolveScheme(system: ColorScheme | null | undefined): ColorScheme {
  return system === 'light' ? 'light' : 'dark';
}

export const tokens = {
  /**
   * The dark palette, kept as the module default so non-visual callers have
   * a stable reference. Components must render the live system palette via
   * `useTheme()` (in `components/Ui.tsx`), never this constant.
   */
  color: palettes.dark,
  /** 4-unit spacing grid. */
  space: {
    xs: 4,
    sm: 8,
    md: 12,
    lg: 16,
    xl: 24,
    xxl: 32,
  },
  /** 6/8/10/14 radius scale plus pills. */
  radius: {
    sm: 6,
    md: 8,
    lg: 10,
    xl: 14,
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
