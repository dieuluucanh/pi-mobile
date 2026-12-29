// IndexedDB has no Node implementation, so the conformance entry point runs
// against fake-indexeddb. Each case gets a unique database name, and the cold
// restart loads a dump into a brand-new `IDBFactory`.
import 'fake-indexeddb/auto';

import { IDBFactory } from 'fake-indexeddb';

import { createStoreAdapter, runStoreConformance } from '../test-support/store-conformance.js';

let databaseCounter = 0;

function nextDatabaseName(): string {
  databaseCounter += 1;
  return `pi-store-conformance-${String(databaseCounter)}`;
}

runStoreConformance('IndexedDB', () =>
  createStoreAdapter('indexeddb', {
    idbFactory: indexedDB,
    createIdbFactory: () => new IDBFactory(),
    databaseName: nextDatabaseName(),
    generateProjectId: () => '66666666-6666-4666-8666-666666666666',
  }),
);
