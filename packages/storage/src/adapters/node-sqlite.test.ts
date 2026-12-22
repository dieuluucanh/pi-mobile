/// <reference types="node" />
// The storage test config is platform-neutral by default. This file drives
// node:sqlite directly (like schema.test.ts), so it opts into Node types here.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';

import { createNodeSqliteDriver, NodeSqliteDriver } from '../adapters/node-sqlite.js';
import { createNodeSqliteDriver as createFromEntry } from '../node.js';
import type { SQLiteDriver, SQLiteTransaction } from '../ports.js';

const openDrivers: SQLiteDriver[] = [];
const tempDirectories: string[] = [];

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

async function openDriver(path = ':memory:'): Promise<SQLiteDriver> {
  const driver = createNodeSqliteDriver(path);
  await driver.open();
  openDrivers.push(driver);
  return driver;
}

function tempDatabasePath(): string {
  const directory = mkdtempSync(join(tmpdir(), 'pi-node-sqlite-'));
  tempDirectories.push(directory);
  return join(directory, 'store.sqlite');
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

function insertCascadeRows(db: DatabaseSync): void {
  const workspace = db.prepare('INSERT INTO workspaces(workspace_id) VALUES(?)');
  const session = db.prepare('INSERT INTO sessions(workspace_id, session_id) VALUES(?, ?)');
  workspace.run('w1');
  session.run('w1', 's1');
  session.run('w1', 's2');
}

function sessionCount(db: DatabaseSync): number {
  const row = db.prepare('SELECT COUNT(*) AS count FROM sessions').get() as { count: number };
  return Number(row.count);
}

describe('Node node:sqlite driver', () => {
  it('opens :memory: with foreign key enforcement and reports PRAGMA foreign_keys = 1', async () => {
    const driver = await openDriver();
    const rows = await driver.all<{ foreign_keys: number }>('PRAGMA foreign_keys');
    expect(rows).toEqual([{ foreign_keys: 1 }]);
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

    const second = await driver.run('INSERT INTO items(name) VALUES(?)', ['beta']);
    expect(Number(second.lastInsertRowid)).toBe(2);

    const rows = await driver.all<{ id: number; name: string }>(
      'SELECT id, name FROM items ORDER BY id',
    );
    expect(rows).toEqual([
      { id: 1, name: 'alpha' },
      { id: 2, name: 'beta' },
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

    await driver.transaction(async (tx: SQLiteTransaction) => {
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

  it('rolls back when a statement inside the transaction fails', async () => {
    const driver = await openDriver();
    await driver.exec('CREATE TABLE entries(value TEXT NOT NULL UNIQUE);');

    await expect(
      driver.transaction(async (tx) => {
        await tx.run('INSERT INTO entries(value) VALUES(?)', ['one']);
        await tx.run('INSERT INTO entries(value) VALUES(?)', ['one']);
      }),
    ).rejects.toThrow();

    expect(await driver.all('SELECT value FROM entries')).toEqual([]);
  });

  it('serializes concurrent transactions', async () => {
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

  it('persists to a file, closes explicitly and reopens the same file', async () => {
    const path = tempDatabasePath();
    const driver = createNodeSqliteDriver(path);
    await driver.open();
    await driver.exec('CREATE TABLE notes(value TEXT NOT NULL);');
    await driver.run('INSERT INTO notes(value) VALUES(?)', ['persisted']);
    await driver.close();

    const reopened = await openDriver(path);
    expect(await reopened.all('SELECT value FROM notes')).toEqual([{ value: 'persisted' }]);
  });

  it('refuses statements after close and can be reopened after close', async () => {
    const driver = await openDriver();
    await driver.close();
    await expect(driver.exec('SELECT 1')).rejects.toThrow(/not open/);

    await driver.open();
    openDrivers.push(driver);
    expect(await driver.get<{ one: number }>('SELECT 1 AS one')).toEqual({ one: 1 });
  });

  it('refuses a second open on an already open driver', async () => {
    const driver = await openDriver();
    await expect(driver.open()).rejects.toThrow(/already open/);
  });

  it('cascades a workspace delete to its sessions when enforcement is on', async () => {
    const driver = await openDriver();
    await driver.exec(CASCADE_SCHEMA);
    await driver.run('INSERT INTO workspaces(workspace_id) VALUES(?)', ['w1']);
    await driver.run('INSERT INTO sessions(workspace_id, session_id) VALUES(?, ?)', ['w1', 's1']);
    await driver.run('INSERT INTO sessions(workspace_id, session_id) VALUES(?, ?)', ['w1', 's2']);

    await driver.run('DELETE FROM workspaces WHERE workspace_id = ?', ['w1']);

    expect(await driver.all('SELECT session_id FROM sessions')).toEqual([]);
  });

  it('does not cascade with enforcement off, proving the cascade test is meaningful', () => {
    // Negative control on a raw connection: the same schema and delete leave
    // the sessions behind when `PRAGMA foreign_keys` is 0.
    const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
    try {
      const foreignKeys = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
      expect(Number(foreignKeys.foreign_keys)).toBe(0);

      db.exec(CASCADE_SCHEMA);
      insertCascadeRows(db);
      expect(sessionCount(db)).toBe(2);

      db.exec("DELETE FROM workspaces WHERE workspace_id = 'w1'");
      expect(sessionCount(db)).toBe(2);
    } finally {
      db.close();
    }
  });

  it('exports the driver from the Node entry point', () => {
    expect(createFromEntry).toBe(createNodeSqliteDriver);
    expect(new NodeSqliteDriver(':memory:')).toBeInstanceOf(NodeSqliteDriver);
  });
});
