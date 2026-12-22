/// <reference types="node" />
/**
 * Node 24 `node:sqlite` driver.
 *
 * Wraps the built-in synchronous `DatabaseSync` in the promise-based
 * `SQLiteDriver` port: every method is `async`, but the SQLite call itself is
 * synchronous inside it. This is Node's bundled SQLite, not a native addon:
 * there is no `better-sqlite3` dependency and nothing to build at install
 * time.
 *
 * Foreign key enforcement is required by the schema (workspace delete cascades
 * sessions and memory), so the connection is opened with
 * `enableForeignKeyConstraints: true` and `PRAGMA foreign_keys` is asserted to
 * be `1` before the driver is usable. A connection that reports anything else
 * is closed and refused, never silently used with enforcement off.
 *
 * `transaction(fn)` runs `BEGIN IMMEDIATE`, commits when the callback resolves
 * and rolls back when it rejects. Transactions are serialized through one
 * queue, and ordinary statements wait for a running transaction, so a cascade
 * or migration can never interleave with another write on the same connection.
 */
import { DatabaseSync } from 'node:sqlite';

import type { SQLiteDriver, SQLiteParams, SQLiteRunResult, SQLiteTransaction } from '../ports.js';

/** The in-memory database path understood by SQLite. */
export const NODE_SQLITE_MEMORY_PATH = ':memory:' as const;

/**
 * The statement handle available inside `transaction(fn)`.
 *
 * It is bound to the open connection and deliberately exposes no `open`,
 * `close` or `transaction`, so a callback cannot nest or end the transaction
 * early.
 */
class NodeSqliteTransaction implements SQLiteTransaction {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  async exec(sql: string): Promise<void> {
    this.#db.exec(sql);
  }

  async run(sql: string, params: SQLiteParams = []): Promise<SQLiteRunResult> {
    const result = this.#db.prepare(sql).run(...params);
    return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
  }

  async all<Row = unknown>(sql: string, params: SQLiteParams = []): Promise<Row[]> {
    return this.#db.prepare(sql).all(...params) as Row[];
  }

  async get<Row = unknown>(sql: string, params: SQLiteParams = []): Promise<Row | undefined> {
    return this.#db.prepare(sql).get(...params) as Row | undefined;
  }
}

/** A promise-based SQLite driver over Node's built-in `node:sqlite`. */
export class NodeSqliteDriver implements SQLiteDriver {
  readonly #path: string;
  #db: DatabaseSync | undefined;
  /** Tail of the transaction queue; ordinary statements wait for it. */
  #transactionTail: Promise<void> = Promise.resolve();
  #transactionRunning = false;

  constructor(path: string) {
    this.#path = path;
  }

  async open(): Promise<void> {
    await this.#transactionTail;
    if (this.#db !== undefined) {
      throw new Error('The node:sqlite driver is already open.');
    }
    const db = new DatabaseSync(this.#path, { enableForeignKeyConstraints: true });
    try {
      const row = db.prepare('PRAGMA foreign_keys').get() as
        { readonly foreign_keys?: number | bigint } | undefined;
      if (Number(row?.foreign_keys) !== 1) {
        throw new Error('node:sqlite opened without foreign key enforcement.');
      }
    } catch (error) {
      db.close();
      throw error;
    }
    this.#db = db;
  }

  async exec(sql: string): Promise<void> {
    await this.#waitForTransactions();
    this.#require().exec(sql);
  }

  async run(sql: string, params: SQLiteParams = []): Promise<SQLiteRunResult> {
    await this.#waitForTransactions();
    const result = this.#require()
      .prepare(sql)
      .run(...params);
    return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
  }

  async all<Row = unknown>(sql: string, params: SQLiteParams = []): Promise<Row[]> {
    await this.#waitForTransactions();
    return this.#require()
      .prepare(sql)
      .all(...params) as Row[];
  }

  async get<Row = unknown>(sql: string, params: SQLiteParams = []): Promise<Row | undefined> {
    await this.#waitForTransactions();
    return this.#require()
      .prepare(sql)
      .get(...params) as Row | undefined;
  }

  transaction<Result>(fn: (transaction: SQLiteTransaction) => Promise<Result>): Promise<Result> {
    const run = async (): Promise<Result> => {
      const db = this.#require();
      this.#transactionRunning = true;
      try {
        db.exec('BEGIN IMMEDIATE');
        try {
          const result = await fn(new NodeSqliteTransaction(db));
          db.exec('COMMIT');
          return result;
        } catch (error) {
          try {
            db.exec('ROLLBACK');
          } catch {
            // Keep the original failure: a broken connection must not hide it.
          }
          throw error;
        }
      } finally {
        this.#transactionRunning = false;
      }
    };
    const result = this.#transactionTail.then(run);
    this.#transactionTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async close(): Promise<void> {
    if (this.#transactionRunning) {
      throw new Error(
        'The node:sqlite driver cannot close inside a transaction; use the transaction handle.',
      );
    }
    await this.#transactionTail;
    const db = this.#db;
    if (db === undefined) {
      return;
    }
    this.#db = undefined;
    db.close();
  }

  #require(): DatabaseSync {
    if (this.#db === undefined) {
      throw new Error('The node:sqlite driver is not open.');
    }
    return this.#db;
  }

  async #waitForTransactions(): Promise<void> {
    if (this.#transactionRunning) {
      throw new Error(
        'The node:sqlite driver is inside a transaction; use the transaction handle.',
      );
    }
    await this.#transactionTail;
  }
}

/**
 * Create a driver over `path`, a SQLite file or `:memory:`.
 *
 * Nothing is opened until `open()` is called, and `close()` is explicit.
 */
export function createNodeSqliteDriver(path: string): SQLiteDriver {
  return new NodeSqliteDriver(path);
}
