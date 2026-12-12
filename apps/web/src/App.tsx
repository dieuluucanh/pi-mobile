import { FOUNDATION_PACKAGE } from '@pi-mobile/core';

/** A real runtime import from the built foundation package, not a copied string. */
export const FOUNDATION_LABEL = `${FOUNDATION_PACKAGE}::web-shell`;

export function App() {
  return (
    <main>
      <h1>Pi-Mobile</h1>
      <p>Foundation: {FOUNDATION_LABEL}</p>
    </main>
  );
}
