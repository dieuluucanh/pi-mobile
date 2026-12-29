/// <reference types="node" />
// The storage test config is platform-neutral by default. This entry point
// deliberately drives the real `node:sqlite` driver, so it opts into Node
// types and imports the driver from the Node entry point.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll } from 'vitest';

import { createNodeSqliteDriver } from '../node.js';
import { createStoreAdapter, runStoreConformance } from '../test-support/store-conformance.js';

// One temp directory per run; each case gets its own SQLite file so a restart
// reopens exactly the file that case wrote.
const directory = mkdtempSync(join(tmpdir(), 'pi-store-conformance-'));
let databaseCounter = 0;

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

function nextDatabasePath(): string {
  databaseCounter += 1;
  return join(directory, `store-${String(databaseCounter)}.sqlite`);
}

runStoreConformance('node:sqlite', () =>
  createStoreAdapter('sqlite', {
    databasePath: nextDatabasePath(),
    createDriver: createNodeSqliteDriver,
    generateProjectId: () => '66666666-6666-4666-8666-666666666666',
  }),
);
