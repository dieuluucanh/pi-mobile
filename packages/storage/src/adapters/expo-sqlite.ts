/**
 * Expo SQLite driver.
 *
 * Wraps the asynchronous `expo-sqlite` API (`openDatabaseAsync`, `execAsync`,
 * `runAsync`, `getAllAsync`, `getFirstAsync`) in the promise-based
 * `SQLiteDriver` port. Every statement, including a whole transaction, goes
 * through one serialization queue, so a migration, a cascade or any other write
 * can never interleave with another operation on the same database.
 *
 * Foreign key enforcement is verified, never assumed. SQLite enables foreign
 * keys per connection and defaults to OFF, so after open the driver runs
 * `PRAGMA foreign_keys = ON` and reads the pragma back: a connection that does
 * not report `1` is closed and refused instead of being used without the
 * `ON DELETE CASCADE` the schema depends on.
 *
 * `transaction(fn)` deliberately runs `BEGIN IMMEDIATE`/`COMMIT`/`ROLLBACK` on
 * that same verified connection instead of using
 * `withExclusiveTransactionAsync`. Expo's exclusive transaction opens a
 * *second* connection and issues `BEGIN` before handing it to the callback;
 * SQLite ignores `PRAGMA foreign_keys` inside a pending transaction, so the
 * second connection would silently run with enforcement OFF. Exclusivity comes
 * from this driver's queue, which already admits one operation at a time.
 *
 * The `expo-sqlite` config plugin is not required for this driver: it only sets
 * optional native build flags (FTS, SQLCipher, libSQL, sqlite-vec), none of
 * which the product uses. `EXPO_SQLITE_PLUGIN_REQUIRED` records that decision.
 */
import { openDatabaseAsync, type SQLiteBindValue, type SQLiteDatabase } from 'expo-sqlite';

import type { SQLiteDriver, SQLiteParams, SQLiteRunResult, SQLiteTransaction } from '../ports.js';

/** The default on-device database file name. */
export const EXPO_SQLITE_DEFAULT_DATABASE_NAME = 'pi-mobile.db' as const;

/**
 * Whether `apps/mobile/app.json` must declare the `expo-sqlite` config plugin.
 *
 * It must not: the plugin only applies optional build flags (FTS, SQLCipher,
 * libSQL, sqlite-vec). Plain SQLite, including foreign keys, is part of the
 * bundled native module without it.
 */
export const EXPO_SQLITE_PLUGIN_REQUIRED = false as const;

/**
 * Convert a port parameter to a value `expo-sqlite` can bind.
 *
 * `expo-sqlite` has no 64-bit integer binding, so an unsafe `bigint` is refused
 * rather than silently rounded.
 */
function toExpoParams(params: SQLiteParams): SQLiteBindValue[] {
  return params.map((value): SQLiteBindValue => {
    if (typeof value === 'bigint') {
      const asNumber = Number(value);
      if (!Number.isSafeInteger(asNumber)) {
        throw new RangeError('expo-sqlite cannot bind this bigint without losing precision.');
      }
      return asNumber;
    }
    return value;
  });
}

/**
 * The statement handle available inside `transaction(fn)`.
 *
 * It is bound to the open connection and exposes no `open`, `close` or
 * `transaction`, so a callback cannot nest or end the transaction early.
 */
class ExpoSqliteTransaction implements SQLiteTransaction {
  readonly #db: SQLiteDatabase;

  constructor(db: SQLiteDatabase) {
    this.#db = db;
  }

  async exec(sql: string): Promise<void> {
    await this.#db.execAsync(sql);
  }

  async run(sql: string, params: SQLiteParams = []): Promise<SQLiteRunResult> {
    const result = await this.#db.runAsync(sql, toExpoParams(params));
    return { changes: result.changes, lastInsertRowid: result.lastInsertRowId };
  }

  async all<Row = unknown>(sql: string, params: SQLiteParams = []): Promise<Row[]> {
    return this.#db.getAllAsync<Row>(sql, toExpoParams(params));
  }

  async get<Row = unknown>(sql: string, params: SQLiteParams = []): Promise<Row | undefined> {
    const row = await this.#db.getFirstAsync<Row>(sql, toExpoParams(params));
    return row ?? undefined;
  }
}

/** Read `PRAGMA foreign_keys` and require it to report `1`. */
async function assertForeignKeys(db: SQLiteDatabase): Promise<void> {
  const row = await db.getFirstAsync<{ readonly foreign_keys?: number | bigint }>(
    'PRAGMA foreign_keys',
  );
  if (Number(row?.foreign_keys) !== 1) {
    throw new Error('expo-sqlite opened without foreign key enforcement.');
  }
}

/** A promise-based SQLite driver over `expo-sqlite`. */
export class ExpoSqliteDriver implements SQLiteDriver {
  readonly #databaseName: string;
  #db: SQLiteDatabase | undefined;
  /** Tail of the serialization queue; every operation chains after it. */
  #tail: Promise<void> = Promise.resolve();
  #transactionRunning = false;

  constructor(databaseName: string = EXPO_SQLITE_DEFAULT_DATABASE_NAME) {
    if (typeof databaseName !== 'string' || databaseName.trim() === '') {
      throw new TypeError('The Expo SQLite database name must be a non-empty string.');
    }
    this.#databaseName = databaseName;
  }

  async open(): Promise<void> {
    await this.#enqueue(async () => {
      if (this.#db !== undefined) {
        throw new Error('The expo-sqlite driver is already open.');
      }
      const db = await openDatabaseAsync(this.#databaseName);
      try {
        await db.execAsync('PRAGMA foreign_keys = ON;');
        await assertForeignKeys(db);
      } catch (error) {
        await db.closeAsync();
        throw error;
      }
      this.#db = db;
    });
  }

  async exec(sql: string): Promise<void> {
    await this.#waitForTransactions();
    await this.#enqueue(() => this.#require().execAsync(sql));
  }

  async run(sql: string, params: SQLiteParams = []): Promise<SQLiteRunResult> {
    await this.#waitForTransactions();
    return this.#enqueue(async () => {
      const result = await this.#require().runAsync(sql, toExpoParams(params));
      return { changes: result.changes, lastInsertRowid: result.lastInsertRowId };
    });
  }

  async all<Row = unknown>(sql: string, params: SQLiteParams = []): Promise<Row[]> {
    await this.#waitForTransactions();
    return this.#enqueue(() => this.#require().getAllAsync<Row>(sql, toExpoParams(params)));
  }

  async get<Row = unknown>(sql: string, params: SQLiteParams = []): Promise<Row | undefined> {
    await this.#waitForTransactions();
    return this.#enqueue(async () => {
      const row = await this.#require().getFirstAsync<Row>(sql, toExpoParams(params));
      return row ?? undefined;
    });
  }

  transaction<Result>(fn: (transaction: SQLiteTransaction) => Promise<Result>): Promise<Result> {
    return this.#enqueue(async () => {
      const db = this.#require();
      // Re-verify on the one connection the transaction will use.
      await assertForeignKeys(db);
      this.#transactionRunning = true;
      try {
        await db.execAsync('BEGIN IMMEDIATE');
        try {
          const result = await fn(new ExpoSqliteTransaction(db));
          await db.execAsync('COMMIT');
          return result;
        } catch (error) {
          try {
            await db.execAsync('ROLLBACK');
          } catch {
            // Keep the original failure: a broken connection must not hide it.
          }
          throw error;
        }
      } finally {
        this.#transactionRunning = false;
      }
    });
  }

  async close(): Promise<void> {
    if (this.#transactionRunning) {
      throw new Error(
        'The expo-sqlite driver cannot close inside a transaction; use the transaction handle.',
      );
    }
    await this.#enqueue(async () => {
      const db = this.#db;
      if (db === undefined) {
        return;
      }
      this.#db = undefined;
      await db.closeAsync();
    });
  }

  #require(): SQLiteDatabase {
    if (this.#db === undefined) {
      throw new Error('The expo-sqlite driver is not open.');
    }
    return this.#db;
  }

  /**
   * Chain an operation after every earlier one.
   *
   * The tail is normalized to a resolved promise, so one failed operation never
   * blocks the queue and every caller still receives its own result or error.
   */
  #enqueue<Result>(task: () => Promise<Result>): Promise<Result> {
    const result = this.#tail.then(task);
    this.#tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #waitForTransactions(): Promise<void> {
    if (this.#transactionRunning) {
      throw new Error(
        'The expo-sqlite driver is inside a transaction; use the transaction handle.',
      );
    }
    await this.#tail;
  }
}

/** Create a driver over `databaseName`; nothing is opened until `open()`. */
export function createExpoSqliteDriver(
  databaseName: string = EXPO_SQLITE_DEFAULT_DATABASE_NAME,
): SQLiteDriver {
  return new ExpoSqliteDriver(databaseName);
}
