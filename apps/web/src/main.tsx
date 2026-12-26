import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App.js';
import { initializeTheme } from './theme.js';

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
