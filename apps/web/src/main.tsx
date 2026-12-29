import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App.js';
import { startServiceWorker } from './lib/pwa.js';
import { normalizeStaticEntryUrl } from './lib/route.js';
import { initializeTheme } from './theme.js';

// Restore the single static root entry before anything renders.
normalizeStaticEntryUrl();

const container = document.getElementById('root');
if (container === null) {
  throw new Error('Pi-Mobile web shell is missing its #root element');
}

const disposeTheme = initializeTheme();
if (import.meta.hot) {
  import.meta.hot.dispose(disposeTheme);
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

void startServiceWorker();
