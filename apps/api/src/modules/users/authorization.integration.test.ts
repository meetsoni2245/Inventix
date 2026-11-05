import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type Database from 'better-sqlite3';
import express, { Router } from 'express';
import jwt from 'jsonwebtoken';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../../app-factory';
import { createAuthenticate } from '../../middleware/authentication';
import { createApiRouter } from '../../routes/create-router';

const migrationFiles = [
  '0000_soft_sabra.sql',
  '0002_account_eligibility.sql',
];
const migrationsDirectory = path.resolve(__dirname, '../../../drizzle');
const jwtSecret = 'user-authorization-integration-test-secret-32-plus';

let database: Database.Database;
let server: ReturnType<express.Express['listen']>;
let baseUrl: string;
let usersRouter: Router;

const createdUserIds: string[] = [];
let aliceId: string;
let bobId: string;
let adminOneId: string;
let adminTwoId: string;
let inactiveUserId: string;

function applyMigrationsIfNeeded(db: Database.Database): void {
  const usersTable = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .get();
  if (usersTable) {
    const columns = db
      .prepare('PRAGMA table_info(users)')
      .all() as Array<{ name: string }>;
    const hasIsActive = columns.some((column) => column.name === 'is_active');
    if (!hasIsActive) {
      db.exec('ALTER TABLE users ADD COLUMN is_active integer DEFAULT 1 NOT NULL');
    }
    return;
  }

  for (const filename of migrationFiles) {
    const migration = readFileSync(path.join(migrationsDirectory, filename), 'utf8');
    for (const statement of migration.split('--> statement-breakpoint')) {
      if (statement.trim()) {
        db.exec(statement);
      }
    }
  }
}

function addUser(
  db: Database.Database,
  id: string,
  name: string,
  email: string,
  role: 'user' | 'staff' | 'admin' = 'user',
  isActive = 1
): void {
  db.prepare(
    `INSERT INTO users (id, name, email, password_hash, role, is_active)
     VALUES (?, ?, ?, 'test-hash', ?, ?)`
  ).run(id, name, email, role, isActive);
  createdUserIds.push(id);
}

function token(userId: string, claimedRole = 'user'): string {
  return jwt.sign({ sub: userId, role: claimedRole }, jwtSecret, { expiresIn: '5m' });
}

function authHeaders(userId: string, claimedRole?: string): Headers {
  return new Headers({ Authorization: `Bearer ${token(userId, claimedRole)}` });
}

describe('user management authorization (IDOR/BOLA)', () => {
  before(async () => {
    // Set the test environment before importing db-touching modules so the
    // database guard opens the dedicated test database, not the dev database.
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = 'database/test-integration.db';

    // Dynamic imports after env vars are set so db/index.ts opens the test DB.
    ({ sqlite: database } = await import('../../db'));
    ({ default: usersRouter } = await import('./routes'));

    database.pragma('foreign_keys = ON');
    applyMigrationsIfNeeded(database);

    aliceId = randomUUID();
    bobId = randomUUID();
    adminOneId = randomUUID();
    adminTwoId = randomUUID();
    inactiveUserId = randomUUID();

    addUser(database, aliceId, 'Alice User', `alice-${aliceId}@example.test`, 'user', 1);
    addUser(database, bobId, 'Bob User', `bob-${bobId}@example.test`, 'user', 1);
    addUser(database, adminOneId, 'Admin One', `admin-one-${adminOneId}@example.test`, 'admin', 1);
    addUser(database, adminTwoId, 'Admin Two', `admin-two-${adminTwoId}@example.test`, 'admin', 1);
    addUser(database, inactiveUserId, 'Inactive User', `inactive-${inactiveUserId}@example.test`, 'user', 0);

    const authenticate = createAuthenticate(async (id) => {
      const row = database
        .prepare(`SELECT id, email, role, is_active AS isActive FROM users WHERE id = ?`)
        .get(id) as
          | { id: string; email: string; role: string; isActive: number }
          | undefined;
      return row;
    }, jwtSecret);

    const businessRouters = {
      inventory: Router(),
      products: Router(),
      sales: Router(),
      stockEvents: Router(),
      suppliers: Router(),
      purchaseOrders: Router(),
      returns: Router(),
      forecasts: Router(),
      replenishments: Router(),
      ai: Router(),
    };

    const apiRouter = createApiRouter({
      authenticate,
      businessRouters,
      authRouter: Router(),
      usersRouter,
    });

    server = createApp({ apiRouter, corsOrigin: 'http://localhost' }).listen(0);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.once('listening', resolve);
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    const teardownErrors: unknown[] = [];

    // 1. Attempt server shutdown first; capture any error but continue cleanup.
    if (server) {
      try {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
      } catch (error) {
        teardownErrors.push(error);
      }
    }

    // 3. Regardless of server shutdown outcome, delete only createdUserIds.
    // 5. Preserve foreign-key enforcement.
    if (database && database.open) {
      try {
        database.pragma('foreign_keys = ON');
        if (createdUserIds.length > 0) {
          const placeholders = createdUserIds.map(() => '?').join(', ');
          database
            .prepare(`DELETE FROM users WHERE id IN (${placeholders})`)
            .run(...createdUserIds);
        }
      } catch (error) {
        teardownErrors.push(error);
      } finally {
        // 4. Always close the database.
        database.close();
      }
    }

    // 6. Preserve and rethrow teardown errors after cleanup; do not swallow.
    if (teardownErrors.length > 0) {
      throw teardownErrors.length === 1 ? teardownErrors[0] : new AggregateError(teardownErrors, 'teardown');
    }
  });

  it('rejects unauthenticated access to user-management routes', async () => {
    const me = await fetch(`${baseUrl}/api/users/me`);
    assert.equal(me.status, 401);

    const byId = await fetch(`${baseUrl}/api/users/${aliceId}`);
    assert.equal(byId.status, 401);

    const list = await fetch(`${baseUrl}/api/users`);
    assert.equal(list.status, 401);
  });

  it('prevents a non-admin user from reading another user profile (IDOR)', async () => {
    const response = await fetch(`${baseUrl}/api/users/${bobId}`, {
      headers: authHeaders(aliceId),
    });
    assert.equal(response.status, 403);
  });

  it('prevents a non-admin user from updating another user profile (BOLA)', async () => {
    const response = await fetch(`${baseUrl}/api/users/${bobId}`, {
      method: 'PATCH',
      headers: {
        ...Object.fromEntries(authHeaders(aliceId)),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Hacked Name' }),
    });
    assert.equal(response.status, 403);

    // Confirm bob's data is unchanged.
    const bobResponse = await fetch(`${baseUrl}/api/users/${bobId}`, {
      headers: authHeaders(bobId),
    });
    assert.equal(bobResponse.status, 200);
    assert.equal((await bobResponse.json()).name, 'Bob User');
  });

  it('allows a user to read their own profile', async () => {
    const response = await fetch(`${baseUrl}/api/users/me`, {
      headers: authHeaders(aliceId),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.id, aliceId);
    assert.equal(body.email, `alice-${aliceId}@example.test`);
    assert.equal(body.role, 'user');
    assert.equal(body.passwordHash, undefined);
    assert.equal(body.isActive, undefined);
  });

  it('allows a user to update their own name', async () => {
    const response = await fetch(`${baseUrl}/api/users/me`, {
      method: 'PATCH',
      headers: {
        ...Object.fromEntries(authHeaders(aliceId)),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Alice Updated' }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.id, aliceId);
    assert.equal(body.name, 'Alice Updated');

    // Confirm persistence.
    const getResponse = await fetch(`${baseUrl}/api/users/me`, {
      headers: authHeaders(aliceId),
    });
    assert.equal(getResponse.status, 200);
    assert.equal((await getResponse.json()).name, 'Alice Updated');
  });

  it('allows an admin to read another user profile', async () => {
    const response = await fetch(`${baseUrl}/api/users/${bobId}`, {
      headers: authHeaders(adminOneId),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.id, bobId);
    assert.equal(body.name, 'Bob User');
  });

  it('allows an admin to update another user name', async () => {
    const response = await fetch(`${baseUrl}/api/users/${aliceId}`, {
      method: 'PATCH',
      headers: {
        ...Object.fromEntries(authHeaders(adminOneId)),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Alice Admin Updated' }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.id, aliceId);
    assert.equal(body.name, 'Alice Admin Updated');
  });

  it('rejects PATCH requests containing protected fields', async () => {
    const aliceHeaders = authHeaders(aliceId);
    const adminHeaders = authHeaders(adminOneId);

    // Self-PATCH with each protected field.
    for (const [field, value] of [
      ['role', 'admin'],
      ['isActive', 0],
      ['passwordHash', 'attacker-controlled'],
      ['email', 'attacker@example.test'],
    ] as const) {
      const response = await fetch(`${baseUrl}/api/users/me`, {
        method: 'PATCH',
        headers: {
          ...Object.fromEntries(aliceHeaders),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ [field]: value }),
      });
      assert.equal(
        response.status,
        400,
        `PATCH /me with protected field ${field} should be rejected with 400`
      );
    }

    // Admin-PATCH to another user with protected fields.
    const adminResponse = await fetch(`${baseUrl}/api/users/${bobId}`, {
      method: 'PATCH',
      headers: {
        ...Object.fromEntries(adminHeaders),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        role: 'admin',
        isActive: 0,
        passwordHash: 'attacker-controlled',
        email: 'attacker@example.test',
      }),
    });
    assert.equal(
      adminResponse.status,
      400,
      'PATCH /:id with protected fields should be rejected with 400'
    );
  });

  it('prevents a non-admin user from deleting another account', async () => {
    const response = await fetch(`${baseUrl}/api/users/${bobId}`, {
      method: 'DELETE',
      headers: authHeaders(aliceId),
    });
    assert.equal(response.status, 403);

    // Confirm bob still exists.
    const bobResponse = await fetch(`${baseUrl}/api/users/${bobId}`, {
      headers: authHeaders(bobId),
    });
    assert.equal(bobResponse.status, 200);
  });

  it('prevents an admin from deleting their own account', async () => {
    const response = await fetch(`${baseUrl}/api/users/${adminOneId}`, {
      method: 'DELETE',
      headers: authHeaders(adminOneId),
    });
    assert.equal(response.status, 403);
  });

  it('prevents an admin from deleting another administrator account', async () => {
    const response = await fetch(`${baseUrl}/api/users/${adminTwoId}`, {
      method: 'DELETE',
      headers: authHeaders(adminOneId),
    });
    assert.equal(response.status, 409);

    // Confirm admin-two still exists.
    const adminTwoResponse = await fetch(`${baseUrl}/api/users/${adminTwoId}`, {
      headers: authHeaders(adminTwoId),
    });
    assert.equal(adminTwoResponse.status, 200);
  });

  it('follows the database role, not the JWT role claim', async () => {
    // Alice is a 'user' in the DB; the JWT falsely claims 'admin'.
    const forgedAdminToken = token(aliceId, 'admin');
    const forgedHeaders = new Headers({ Authorization: `Bearer ${forgedAdminToken}` });

    // Cross-user read should be denied because the DB role is 'user'.
    const crossRead = await fetch(`${baseUrl}/api/users/${bobId}`, {
      headers: forgedHeaders,
    });
    assert.equal(crossRead.status, 403);

    // Self-read should still succeed.
    const selfRead = await fetch(`${baseUrl}/api/users/me`, {
      headers: forgedHeaders,
    });
    assert.equal(selfRead.status, 200);

    // Admin-one is an 'admin' in the DB; the JWT falsely claims 'user'.
    const forgedUserToken = token(adminOneId, 'user');
    const forgedUserHeaders = new Headers({ Authorization: `Bearer ${forgedUserToken}` });

    // Cross-user read should still succeed because the DB role is 'admin'.
    const adminRead = await fetch(`${baseUrl}/api/users/${bobId}`, {
      headers: forgedUserHeaders,
    });
    assert.equal(adminRead.status, 200);
  });

  it('rejects access from inactive accounts', async () => {
    const response = await fetch(`${baseUrl}/api/users/me`, {
      headers: authHeaders(inactiveUserId),
    });
    assert.equal(response.status, 401);
  });
});
