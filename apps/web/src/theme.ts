/**
 * Browser-only theme boot adapter.
 *
 * The token module stays pure: this adapter is the only place that reads the
 * system color scheme and writes custom properties to the document root.
 */
import { tokenVariables, type ColorScheme } from './tokens.js';

let activeCleanup: (() => void) | null = null;

function schemeFor(media: MediaQueryList): ColorScheme {
  return media.matches ? 'dark' : 'light';
}

function applyTheme(media: MediaQueryList): void {
  const scheme = schemeFor(media);
  const root = document.documentElement;
  for (const [name, value] of Object.entries(tokenVariables(scheme))) {
    root.style.setProperty(name, value);
  }
  root.dataset['theme'] = scheme;
  root.style.colorScheme = scheme;
}

/**
 * Apply the current system scheme and follow later changes.
 *
 * The returned cleanup removes the exact listener registered by this call.
 * Re-initialization first disposes the previous registration, which makes
 * repeated boot/HMR initialization idempotent rather than cumulative.
 */
export function initializeTheme(): () => void {
  activeCleanup?.();

  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const handleChange = (): void => applyTheme(media);
  applyTheme(media);
  media.addEventListener('change', handleChange);

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    media.removeEventListener('change', handleChange);
    if (activeCleanup === cleanup) {
      activeCleanup = null;
    }
  };
  activeCleanup = cleanup;
  return cleanup;
}
