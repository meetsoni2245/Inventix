import type Database from 'better-sqlite3';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type * as schema from './schema';

// MOCKED — better-sqlite3 stripped for container compatibility
console.warn('[AI Studio] SQLite (better-sqlite3) not connected — using mock');

const noOpStatement = {
  get: () => null,
  all: () => [],
  run: () => ({ changes: 0, lastInsertRowid: 0 }),
  pluck: () => noOpStatement,
  raw: () => noOpStatement,
  iterate: function* () { },
};

export const sqlite = {
  prepare: () => noOpStatement,
  exec: () => sqlite,
  pragma: () => [],
  transaction: <T extends (...args: never[]) => unknown>(fn: T) => fn,
  close: () => sqlite,
} as unknown as Database.Database;

const noOpQuery = {
  findMany: async () => [],
  findFirst: async () => null,
};

export const db = new Proxy(
  {
    prepare: () => noOpStatement,
    select: () => ({
      from: () => ({
        where: () => ({ get: () => null, all: () => [] }),
        get: () => null,
        all: () => [],
      }),
    }),
    insert: () => ({
      values: () => ({
        returning: () => ({ get: () => null, all: () => [] }),
        run: () => ({ changes: 0 }),
      }),
    }),
    update: () => ({
      set: () => ({
        where: () => ({
          returning: () => ({ get: () => null, all: () => [] }),
          run: () => ({ changes: 0 }),
        }),
      }),
    }),
    delete: () => ({
      where: () => ({
        returning: () => ({ get: () => null, all: () => [] }),
        run: () => ({ changes: 0 }),
      }),
    }),
    transaction: <T>(fn: (tx: unknown) => T) => fn(db),
    query: new Proxy({}, { get: () => noOpQuery }),
  },
  {
    get(target, prop) {
      if (prop in target) {
        return target[prop as keyof typeof target];
      }
      return () => [];
    },
  }
) as unknown as BetterSQLite3Database<typeof schema>;
