import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { registerUser, loginUser } from './service';
import * as repository from './repository';
import { ConflictError, UnauthorizedError } from '../../utils/errors';
import * as schema from '../../db/schema';
import type * as dbModule from '../../db';

// Isolated in-memory test database, created fresh for every test and injected
// through the service/repository `database` parameter.
//
// The previous implementation deleted database/test-integration.db in `beforeEach`
// via deleteFixtureDatabaseAndSidecars. That file is held open by the
// application-wide `sqlite` connection opened in src/db/index.ts, so unlinking
// it raised EBUSY on Windows. Rather than close that application-wide
// connection blindly (or reference an undefined `sqlite` from the cleanup
// helper), auth tests now use their own in-memory database and never touch a
// fixture file.
let testDb: typeof dbModule.db;
let sqliteHandle: Database.Database;

function createUsersTable(sqlite: Database.Database): void {
  sqlite.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      is_active INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
      updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
    )
  `);
}

beforeEach(() => {
  sqliteHandle = new Database(':memory:');
  sqliteHandle.pragma('foreign_keys = ON');
  createUsersTable(sqliteHandle);
  testDb = drizzle(sqliteHandle, { schema });
});

afterEach(() => {
  try {
    sqliteHandle.close();
  } catch {
    // Best effort; the in-memory database is discarded either way.
  }
});

describe('Auth service registration and login flow', () => {
  it('registers a new user as active in non-production env', async () => {
    const name = 'Alice';
    const email = 'alice@example.com';
    const password = 'Secret123!';
    const user = await registerUser(name, email, password, testDb);
    assert.equal(user.email, email);
    // Directly query repository to verify isActive flag
    const stored = await repository.findByEmail(email, testDb);
    assert.equal(stored?.isActive, 1);
    // Ensure passwordHash is not exposed in the registration response
    assert.equal(Object.hasOwn(user, 'passwordHash'), false);
  });

  it('allows login immediately after registration in dev env', async () => {
    const name = 'Bob';
    const email = 'bob@example.com';
    const password = 'Passw0rd!';
    await registerUser(name, email, password, testDb);
    const result = await loginUser(email, password, testDb);
    assert.ok(result.token);
    assert.equal(result.user.email, email);
  });

  it('rejects login for a non‑existent account', async () => {
    await assert.rejects(
      () => loginUser('nonexistent@example.com', 'whatever', testDb),
      (err: unknown) => err instanceof UnauthorizedError
    );
  });

  it('rejects login for inactive user when NODE_ENV=production', async () => {
    // Temporarily set NODE_ENV to production for registration
    const original = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const email = 'carol@example.com';
      const password = 'Hidden123';
      await registerUser('Carol', email, password, testDb);
      // Reset env for login (login uses isActive flag, not env)
      const stored = await repository.findByEmail(email, testDb);
      assert.equal(stored?.isActive, 0);
      await assert.rejects(
        () => loginUser(email, password, testDb),
        (err: unknown) => err instanceof UnauthorizedError
      );
    } finally {
      process.env.NODE_ENV = original;
    }
  });

  it('throws ConflictError when registering duplicate email', async () => {
    const email = 'dup@example.com';
    const pwd = 'pwd';
    await registerUser('First', email, pwd, testDb);
    await assert.rejects(
      () => registerUser('Second', email, pwd, testDb),
      (err: unknown) => err instanceof ConflictError
    );
  });

  it('rejects concurrent registrations that differ only by email casing', async () => {
    const results = await Promise.allSettled([
      registerUser('First', 'Race@example.com', 'Password123!', testDb),
      registerUser('Second', 'race@example.com', 'Password123!', testDb),
    ]);

    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    const rejected = results.filter((result) => result.status === 'rejected');
    assert.equal(rejected.length, 1);
    assert.ok(rejected[0].status === 'rejected' && rejected[0].reason instanceof ConflictError);
    assert.equal((await testDb.select().from(schema.users)).length, 1);
  });

  it('does not modify existing accounts when a new user registers', async () => {
    // Register first user
    const email1 = 'first@example.com';
    const pwd1 = 'pwd1';
    await registerUser('First', email1, pwd1, testDb);
    const stored1Before = await repository.findByEmail(email1, testDb);
    assert.equal(stored1Before?.isActive, 1);
    // Register second user
    const email2 = 'second@example.com';
    const pwd2 = 'pwd2';
    await registerUser('Second', email2, pwd2, testDb);
    // Verify first user's isActive flag is unchanged
    const stored1After = await repository.findByEmail(email1, testDb);
    assert.equal(stored1After?.isActive, 1);
  });
});
