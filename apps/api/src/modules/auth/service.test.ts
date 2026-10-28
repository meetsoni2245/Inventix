import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { describe, it, before } from 'node:test';
import type { User } from '../../db/schema';
import * as schema from '../../db/schema';

const MIGRATIONS_DIR = path.resolve(__dirname, '../../../drizzle');
const MIGRATION_FILES = [
  '0000_soft_sabra.sql',
  '0001_organization_membership_foundation.sql',
  '0002_account_eligibility.sql',
];

function applyMigrations(database: Database.Database): void {
  for (const filename of MIGRATION_FILES) {
    const migration = readFileSync(path.join(MIGRATIONS_DIR, filename), 'utf8');
    for (const statement of migration.split('--> statement-breakpoint')) {
      if (statement.trim()) {
        database.exec(statement);
      }
    }
  }
}

function createTestDatabase() {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  applyMigrations(database);
  return drizzle(database, { schema });
}

type TestDb = ReturnType<typeof createTestDatabase>;

let registerUser: (
  name: string,
  email: string,
  password: string,
  database?: TestDb
) => Promise<Omit<User, 'passwordHash'>>;

let loginUser: (
  email: string,
  password: string,
  database?: TestDb
) => Promise<{ token: string; user: Omit<User, 'passwordHash' | 'isActive'> }>;

before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = ':memory:';
  process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long!!';
  const service = await import('./service.js');
  registerUser = service.registerUser;
  loginUser = service.loginUser;
});

async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

describe('registration eligibility hardening', () => {
  it('creates new accounts with is_active = 0 in the database', async () => {
    const testDb = createTestDatabase();

    const user = await registerUser('Alice', 'alice@example.test', 'Password123!', testDb);

    const row = testDb
      .select({ isActive: schema.users.isActive })
      .from(schema.users)
      .where(eq(schema.users.email, 'alice@example.test'))
      .get();

    assert.ok(row, 'user row should exist');
    assert.equal(row.isActive, 0, 'database is_active should be 0');
  });

  it('returns the account with inactive state', async () => {
    const testDb = createTestDatabase();

    const user = await registerUser('Bob', 'bob@example.test', 'Password123!', testDb);

    assert.equal(user.email, 'bob@example.test');
    assert.equal(user.role, 'user');
    assert.equal(user.isActive, 0, 'returned account should be inactive');
    assert.equal('passwordHash' in user, false, 'passwordHash should be omitted from the public return');
  });

  it('rejects login for inactive accounts (fail-closed)', async () => {
    const testDb = createTestDatabase();

    await registerUser('Carol', 'carol@example.test', 'Password123!', testDb);

    await assert.rejects(
      loginUser('carol@example.test', 'Password123!', testDb),
      /Invalid email or password/
    );
  });

  it('accepts login for active accounts (existing behavior preserved)', async () => {
    const testDb = createTestDatabase();
    const passwordHash = await hashPassword('Password123!');

    testDb
      .insert(schema.users)
      .values({
        id: 'active-user-1',
        name: 'Active User',
        email: 'active@example.test',
        passwordHash,
        role: 'user',
        isActive: 1,
      })
      .run();

    const result = await loginUser('active@example.test', 'Password123!', testDb);

    assert.equal(result.user.email, 'active@example.test');
    assert.equal(result.user.role, 'user');
  });

  it('does not modify existing account eligibility when registering a new account', async () => {
    const testDb = createTestDatabase();

    // Pre-seed an existing active account
    testDb
      .insert(schema.users)
      .values({
        id: 'existing-user-1',
        name: 'Existing User',
        email: 'existing@example.test',
        passwordHash: 'synthetic-hash',
        role: 'user',
        isActive: 1,
      })
      .run();

    const before = testDb
      .select({ isActive: schema.users.isActive })
      .from(schema.users)
      .where(eq(schema.users.id, 'existing-user-1'))
      .get();
    assert.equal(before?.isActive, 1);

    await registerUser('New User', 'new@example.test', 'Password123!', testDb);

    const after = testDb
      .select({ isActive: schema.users.isActive })
      .from(schema.users)
      .where(eq(schema.users.id, 'existing-user-1'))
      .get();
    assert.equal(after?.isActive, 1, 'existing account eligibility must not be modified');
  });

  it('rejects duplicate email registration', async () => {
    const testDb = createTestDatabase();

    await registerUser('Dupe', 'dupe@example.test', 'Password123!', testDb);

    await assert.rejects(
      registerUser('Dupe Two', 'dupe@example.test', 'Password123!', testDb),
      /A user with this email already exists/
    );
  });
});

describe('login inactive account rejection', () => {
  it('inactive accounts cannot authenticate', async () => {
    const testDb = createTestDatabase();
    const passwordHash = await hashPassword('Password123!');

    // Insert an inactive user directly
    testDb
      .insert(schema.users)
      .values({
        id: 'inactive-user-1',
        name: 'Inactive User',
        email: 'inactive@example.test',
        passwordHash,
        role: 'user',
        isActive: 0,
      })
      .run();

    await assert.rejects(
      loginUser('inactive@example.test', 'Password123!', testDb),
      /Invalid email or password/
    );
  });

  it('missing accounts cannot authenticate', async () => {
    const testDb = createTestDatabase();

    await assert.rejects(
      loginUser('nonexistent@example.test', 'any-password', testDb),
      /Invalid email or password/
    );
  });
});
