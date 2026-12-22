/// <reference types="node" />
// The storage test config is platform-neutral by default. This file drives the
// Expo driver through a fake `expo-sqlite` backed by node:sqlite, so it opts
// into Node types here.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ ignoreForeignKeys: false }));

vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 42,
  getItemAsync: async (): Promise<string | null> => null,
  setItemAsync: async (): Promise<void> => undefined,
  deleteItemAsync: async (): Promise<void> => undefined,
}));

vi.mock('expo-crypto', () => ({
  getRandomBytes: (length: number): Uint8Array => new Uint8Array(length),
}));

/**
 * A faithful stand-in for `expo-sqlite`:
 *
 * - every connection starts with foreign keys OFF (SQLite's default);
 * - `withExclusiveTransactionAsync` opens a *second* connection and issues
 *   `BEGIN` before the callback, so `PRAGMA foreign_keys = ON` inside it is a
 *   no-op, exactly as on a device.
 */
vi.mock('expo-sqlite', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  type Db = InstanceType<typeof DatabaseSync>;
  type Bind = string | number | bigint | null | Uint8Array;

  class FakeDatabase {
    readonly #db: Db;
    readonly #path: string;

    constructor(db: Db, path: string) {
      this.#db = db;
      this.#path = path;
    }

    async execAsync(sql: string): Promise<void> {
      if (mocks.ignoreForeignKeys && /^\s*PRAGMA\s+foreign_keys\s*=\s*ON\s*;?\s*$/i.test(sql)) {
        return;
      }
      this.#db.exec(sql);
    }

    async runAsync(
      sql: string,
      params: readonly Bind[] = [],
    ): Promise<{ changes: number; lastInsertRowId: number }> {
      const result = this.#db.prepare(sql).run(...params);
      return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
    }

    async getAllAsync<Row>(sql: string, params: readonly Bind[] = []): Promise<Row[]> {
      return this.#db.prepare(sql).all(...params) as Row[];
    }

    async getFirstAsync<Row>(sql: string, params: readonly Bind[] = []): Promise<Row | null> {
      return (this.#db.prepare(sql).get(...params) as Row | undefined) ?? null;
    }

    async withExclusiveTransactionAsync(task: (txn: FakeDatabase) => Promise<void>): Promise<void> {
      const other = new DatabaseSync(this.#path, { enableForeignKeyConstraints: false });
      try {
        other.exec('BEGIN');
        try {
          await task(new FakeDatabase(other, this.#path));
          other.exec('COMMIT');
        } catch (error) {
          other.exec('ROLLBACK');
          throw error;
        }
      } finally {
        other.close();
      }
    }

    async closeAsync(): Promise<void> {
      this.#db.close();
    }

    /** Test hook: turn enforcement off on the live connection. */
    execRaw(sql: string): void {
      this.#db.exec(sql);
    }
  }

  return {
    openDatabaseAsync: async (path: string): Promise<FakeDatabase> => {
      const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
      return new FakeDatabase(db, path);
    },
  };
});

import { createExpoSqliteDriver, EXPO_SQLITE_PLUGIN_REQUIRED } from '../adapters/expo-sqlite.js';
import { createExpoSqliteDriver as createFromEntry } from '../expo.js';
import type { SQLiteDriver } from '../ports.js';

const openDrivers: SQLiteDriver[] = [];
const tempDirectories: string[] = [];

beforeEach(() => {
  mocks.ignoreForeignKeys = false;
});

afterEach(async () => {
  while (openDrivers.length > 0) {
    await openDrivers.pop()?.close();
  }
  while (tempDirectories.length > 0) {
    const directory = tempDirectories.pop();
    if (directory !== undefined) {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

function tempDatabasePath(): string {
  const directory = mkdtempSync(join(tmpdir(), 'pi-expo-sqlite-'));
  tempDirectories.push(directory);
  return join(directory, 'store.sqlite');
}

async function openDriver(path = tempDatabasePath()): Promise<SQLiteDriver> {
  const driver = createExpoSqliteDriver(path);
  await driver.open();
  openDrivers.push(driver);
  return driver;
}

const CASCADE_SCHEMA = [
  'CREATE TABLE workspaces(workspace_id TEXT PRIMARY KEY);',
  [
    'CREATE TABLE sessions(',
    '  workspace_id TEXT NOT NULL,',
    '  session_id TEXT NOT NULL,',
    '  PRIMARY KEY(workspace_id, session_id),',
    '  FOREIGN KEY(workspace_id) REFERENCES workspaces(workspace_id) ON DELETE CASCADE',
    ');',
  ].join('\n'),
].join('\n');

async function seedCascade(driver: SQLiteDriver): Promise<void> {
  await driver.run('INSERT INTO workspaces(workspace_id) VALUES(?)', ['w1']);
  await driver.run('INSERT INTO sessions(workspace_id, session_id) VALUES(?, ?)', ['w1', 's1']);
  await driver.run('INSERT INTO sessions(workspace_id, session_id) VALUES(?, ?)', ['w1', 's2']);
}

describe('Expo SQLite driver', () => {
  it('opens with foreign key enforcement and reports PRAGMA foreign_keys = 1', async () => {
    const driver = await openDriver();
    expect(await driver.all<{ foreign_keys: number }>('PRAGMA foreign_keys')).toEqual([
      { foreign_keys: 1 },
    ]);
  });

  it('executes DDL/DML and returns run results, rows and undefined for a missing row', async () => {
    const driver = await openDriver();
    await driver.exec(
      'CREATE TABLE items(id INTEGER PRIMARY KEY, name TEXT NOT NULL, payload BLOB, note TEXT);',
    );

    const inserted = await driver.run('INSERT INTO items(name, payload, note) VALUES(?, ?, ?)', [
      'alpha',
      new Uint8Array([1, 2, 3]),
      null,
    ]);
    expect(inserted.changes).toBe(1);
    expect(Number(inserted.lastInsertRowid)).toBe(1);

    expect(await driver.all<{ id: number; name: string }>('SELECT id, name FROM items')).toEqual([
      { id: 1, name: 'alpha' },
    ]);

    const row = await driver.get<{ payload: Uint8Array; note: string | null }>(
      'SELECT payload, note FROM items WHERE id = ?',
      [1],
    );
    expect(Array.from(row?.payload ?? [])).toEqual([1, 2, 3]);
    expect(row?.note).toBeNull();

    expect(await driver.get('SELECT id FROM items WHERE id = ?', [999])).toBeUndefined();
  });

  it('commits a successful transaction and rolls back a rejected one', async () => {
    const driver = await openDriver();
    await driver.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY, value TEXT NOT NULL);');

    await driver.transaction(async (tx) => {
      await tx.run('INSERT INTO entries(value) VALUES(?)', ['committed']);
    });
    expect(await driver.all('SELECT value FROM entries')).toEqual([{ value: 'committed' }]);

    await expect(
      driver.transaction(async (tx) => {
        await tx.run('INSERT INTO entries(value) VALUES(?)', ['rolled-back']);
        throw new Error('injected failure');
      }),
    ).rejects.toThrow('injected failure');

    expect(await driver.all('SELECT value FROM entries')).toEqual([{ value: 'committed' }]);
  });

  it('serializes concurrent transactions through one queue', async () => {
    const driver = await openDriver();
    await driver.exec('CREATE TABLE events(label TEXT NOT NULL);');
    const order: string[] = [];

    const first = driver.transaction(async (tx) => {
      order.push('first-start');
      await tx.run('INSERT INTO events(label) VALUES(?)', ['first']);
      await new Promise((resolve) => setTimeout(resolve, 10));
      order.push('first-end');
    });
    const second = driver.transaction(async (tx) => {
      order.push('second-start');
      await tx.run('INSERT INTO events(label) VALUES(?)', ['second']);
      order.push('second-end');
    });

    await Promise.all([first, second]);
    expect(order).toEqual(['first-start', 'first-end', 'second-start', 'second-end']);
    expect(await driver.all('SELECT label FROM events ORDER BY rowid')).toEqual([
      { label: 'first' },
      { label: 'second' },
    ]);
  });

  it('refuses a driver-level statement while a transaction runs', async () => {
    const driver = await openDriver();
    await driver.exec('CREATE TABLE entries(value TEXT NOT NULL);');

    await driver.transaction(async (tx) => {
      await tx.run('INSERT INTO entries(value) VALUES(?)', ['inside']);
      await expect(driver.run('INSERT INTO entries(value) VALUES(?)', ['outside'])).rejects.toThrow(
        /inside a transaction/,
      );
    });

    expect(await driver.all('SELECT value FROM entries')).toEqual([{ value: 'inside' }]);
  });

  it('cascades a workspace delete when enforcement is on', async () => {
    const driver = await openDriver();
    await driver.exec(CASCADE_SCHEMA);
    await seedCascade(driver);

    await driver.run('DELETE FROM workspaces WHERE workspace_id = ?', ['w1']);

    expect(await driver.all('SELECT session_id FROM sessions')).toEqual([]);
  });

  it('does not cascade with enforcement off, proving the cascade test is meaningful', async () => {
    const driver = await openDriver();
    await driver.exec(CASCADE_SCHEMA);
    await seedCascade(driver);

    await driver.exec('PRAGMA foreign_keys = OFF');
    expect(await driver.all<{ foreign_keys: number }>('PRAGMA foreign_keys')).toEqual([
      { foreign_keys: 0 },
    ]);

    await driver.run('DELETE FROM workspaces WHERE workspace_id = ?', ['w1']);

    expect(await driver.all('SELECT session_id FROM sessions ORDER BY session_id')).toEqual([
      { session_id: 's1' },
      { session_id: 's2' },
    ]);
  });

  it('keeps enforcement inside a serialized transaction', async () => {
    // This fails if `transaction` delegates to withExclusiveTransactionAsync:
    // Expo's second connection runs with foreign keys OFF.
    const driver = await openDriver();
    await driver.exec(CASCADE_SCHEMA);

    await driver.transaction(async (tx) => {
      await tx.run('INSERT INTO workspaces(workspace_id) VALUES(?)', ['w1']);
      await tx.run('INSERT INTO sessions(workspace_id, session_id) VALUES(?, ?)', ['w1', 's1']);
      await tx.run('DELETE FROM workspaces WHERE workspace_id = ?', ['w1']);
    });

    expect(await driver.all('SELECT session_id FROM sessions')).toEqual([]);
  });

  it('refuses to open when foreign keys cannot be enabled', async () => {
    mocks.ignoreForeignKeys = true;
    const driver = createExpoSqliteDriver(tempDatabasePath());

    await expect(driver.open()).rejects.toThrow(/foreign key enforcement/);
    await expect(driver.exec('SELECT 1')).rejects.toThrow(/not open/);
  });

  it('persists to a file, closes explicitly and reopens the same file', async () => {
    const path = tempDatabasePath();
    const driver = createExpoSqliteDriver(path);
    await driver.open();
    await driver.exec('CREATE TABLE notes(value TEXT NOT NULL);');
    await driver.run('INSERT INTO notes(value) VALUES(?)', ['persisted']);
    await driver.close();

    const reopened = await openDriver(path);
    expect(await reopened.all('SELECT value FROM notes')).toEqual([{ value: 'persisted' }]);
  });

  it('refuses a second open on an already open driver', async () => {
    const driver = await openDriver();
    await expect(driver.open()).rejects.toThrow(/already open/);
  });

  it('exports the driver from the Expo entry point and records the plugin decision', () => {
    expect(createFromEntry).toBe(createExpoSqliteDriver);
    expect(EXPO_SQLITE_PLUGIN_REQUIRED).toBe(false);
  });
});
