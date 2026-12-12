import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App.js';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('Pi-Mobile web shell is missing its #root element');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
