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
import { createOrganizationOnboardingRouter } from '../organizations/onboarding-routes';
import { createOrganizationOnboardingService } from '../organizations/onboarding';
import { createApiRouter } from '../../routes/create-router';

const coreMigration = '0000_soft_sabra.sql';
const organizationMigration = '0001_organization_membership_foundation.sql';
const eligibilityMigration = '0002_account_eligibility.sql';
const migrationsDirectory = path.resolve(__dirname, '../../../drizzle');
const jwtSecret = 'user-authorization-integration-test-secret-32-plus';

let database: Database.Database;
let server: ReturnType<express.Express['listen']>;
let baseUrl: string;
let usersRouter: Router;

const createdUserIds: string[] = [];
const createdOrganizationIds: string[] = [];
const createdMembershipIds: string[] = [];
let aliceId: string;
let bobId: string;
let managerAId: string;
let adminOneId: string;
let adminTwoId: string;
let inactiveUserId: string;
let organizationAId: string;
let organizationBId: string;

function applyMigration(db: Database.Database, filename: string): void {
  const migration = readFileSync(path.join(migrationsDirectory, filename), 'utf8');
  for (const statement of migration.split('--> statement-breakpoint')) {
    if (statement.trim()) {
      db.exec(statement);
    }
  }
}

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
  );
}

function assertColumns(
  db: Database.Database,
  table: string,
  expected: Array<{
    name: string;
    type?: string;
    notnull?: number;
    pk?: number;
    defaultValue?: string | null;
  }>
): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string;
    type: string;
    notnull: number;
    pk: number;
    dflt_value: string | null;
  }>;
  for (const expectedColumn of expected) {
    const actual = columns.find((column) => column.name === expectedColumn.name);
    if (
      !actual ||
      (expectedColumn.type !== undefined && actual.type.toLowerCase() !== expectedColumn.type) ||
      (expectedColumn.notnull !== undefined && actual.notnull !== expectedColumn.notnull) ||
      (expectedColumn.pk !== undefined && actual.pk !== expectedColumn.pk) ||
      (expectedColumn.defaultValue !== undefined &&
        actual.dflt_value !== expectedColumn.defaultValue)
    ) {
      throw new Error(
        `Integration test database schema mismatch: ${table}.${expectedColumn.name} is missing or has unexpected constraints`
      );
    }
  }
}

function assertForeignKeys(
  db: Database.Database,
  table: string,
  expected: Array<{ from: string; table: string; to: string }>
): void {
  const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<{
    from: string;
    table: string;
    to: string;
  }>;
  for (const foreignKey of expected) {
    if (
      !foreignKeys.some(
        (actual) =>
          actual.from === foreignKey.from &&
          actual.table === foreignKey.table &&
          actual.to === foreignKey.to
      )
    ) {
      throw new Error(
        `Integration test database schema mismatch: ${table}.${foreignKey.from} foreign key is missing`
      );
    }
  }
}

function assertIndex(
  db: Database.Database,
  table: string,
  name: string,
  columns: string[],
  options: { unique: number; partial: number; where?: string }
): void {
  const index = (
    db.prepare(`PRAGMA index_list(${table})`).all() as Array<{
      name: string;
      unique: number;
      partial: number;
    }>
  ).find((candidate) => candidate.name === name);
  const actualColumns = index
    ? (db.prepare(`PRAGMA index_info(${name})`).all() as Array<{ seqno: number; name: string }>)
        .sort((left, right) => left.seqno - right.seqno)
        .map((column) => column.name)
    : [];
  const definition = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
    .get(name) as { sql: string | null } | undefined;
  const whereMatch = definition?.sql?.match(/\bwhere\b([\s\S]*?)\s*;?\s*$/i);
  const normalizeSql = (sql: string): string =>
    sql
      .replace(/`([^`]+)`/g, '$1')
      .replace(/"([^"]+)"/g, '$1')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\s*([.=])\s*/g, '$1');
  const actualPredicate = whereMatch ? normalizeSql(whereMatch[1]) : undefined;
  if (
    !index ||
    index.unique !== options.unique ||
    index.partial !== options.partial ||
    actualColumns.join(',') !== columns.join(',') ||
    (options.where !== undefined && actualPredicate !== normalizeSql(options.where))
  ) {
    throw new Error(`Integration test database schema mismatch: ${table}.${name} index is invalid`);
  }
}

function validateUsersSchema(db: Database.Database): void {
  assertColumns(db, 'users', [
    { name: 'id', type: 'text', notnull: 1, pk: 1 },
    { name: 'name', type: 'text', notnull: 1 },
    { name: 'email', type: 'text', notnull: 1 },
    { name: 'password_hash', type: 'text', notnull: 1 },
    { name: 'role', type: 'text', notnull: 1 },
    { name: 'is_active', type: 'integer', notnull: 1, defaultValue: '1' },
  ]);
  assertIndex(db, 'users', 'users_email_unique', ['email'], { unique: 1, partial: 0 });
}

function validateOrganizationSchema(db: Database.Database): void {
  assertColumns(db, 'organizations', [
    { name: 'id', type: 'text', notnull: 1, pk: 1 },
    { name: 'name', type: 'text', notnull: 1 },
    { name: 'status', type: 'text', notnull: 1 },
  ]);
  assertColumns(db, 'locations', [
    { name: 'id', type: 'text', notnull: 1, pk: 1 },
    { name: 'organization_id', type: 'text', notnull: 1 },
    { name: 'name', type: 'text', notnull: 1 },
    { name: 'kind', type: 'text', notnull: 1 },
  ]);
  assertColumns(db, 'organization_audit_events', [
    { name: 'id', type: 'text', notnull: 1, pk: 1 },
    { name: 'organization_id', type: 'text', notnull: 1 },
    { name: 'actor_user_id', type: 'text', notnull: 1 },
    { name: 'target_membership_id', type: 'text', notnull: 0 },
    { name: 'action', type: 'text', notnull: 1 },
    { name: 'outcome', type: 'text', notnull: 1 },
  ]);
  assertColumns(db, 'organization_memberships', [
    { name: 'id', type: 'text', notnull: 1, pk: 1 },
    { name: 'organization_id', type: 'text', notnull: 1 },
    { name: 'user_id', type: 'text', notnull: 1 },
    { name: 'role', type: 'text', notnull: 1 },
    { name: 'status', type: 'text', notnull: 1, defaultValue: "'active'" },
    { name: 'ended_at', type: 'text', notnull: 0 },
  ]);

  assertForeignKeys(db, 'locations', [
    { from: 'organization_id', table: 'organizations', to: 'id' },
  ]);
  assertForeignKeys(db, 'organization_audit_events', [
    { from: 'organization_id', table: 'organizations', to: 'id' },
    { from: 'actor_user_id', table: 'users', to: 'id' },
    { from: 'target_membership_id', table: 'organization_memberships', to: 'id' },
  ]);
  assertForeignKeys(db, 'organization_memberships', [
    { from: 'organization_id', table: 'organizations', to: 'id' },
    { from: 'user_id', table: 'users', to: 'id' },
  ]);
  assertIndex(db, 'locations', 'locations_organization_id_idx', ['organization_id'], {
    unique: 0,
    partial: 0,
  });
  assertIndex(
    db,
    'organization_audit_events',
    'organization_audit_events_org_created_idx',
    ['organization_id', 'created_at'],
    { unique: 0, partial: 0 }
  );
  assertIndex(
    db,
    'organization_memberships',
    'organization_memberships_active_unique',
    ['organization_id', 'user_id'],
    {
      unique: 1,
      partial: 1,
      where: "organization_memberships.status = 'active'",
    }
  );
  assertIndex(
    db,
    'organization_memberships',
    'organization_memberships_user_status_idx',
    ['user_id', 'status'],
    { unique: 0, partial: 0 }
  );
}

function applyMigrationsIfNeeded(db: Database.Database): void {
  const coreTables = [
    'forecasts',
    'inventory',
    'products',
    'purchase_orders',
    'replenishments',
    'returns',
    'sales',
    'stock_events',
    'suppliers',
    'users',
  ];
  const existingCoreTables = coreTables.filter((table) => tableExists(db, table));
  const organizationTables = [
    'locations',
    'organization_audit_events',
    'organization_memberships',
    'organizations',
  ];
  const existingOrganizationTables = organizationTables.filter((table) => tableExists(db, table));

  // Reject partial schemas before applying any migration. These migrations are
  // not idempotent, so only wholly absent schema groups are initialized.
  if (existingCoreTables.length > 0 && existingCoreTables.length !== coreTables.length) {
    throw new Error('Core schema is incomplete in the integration test database');
  }
  if (
    existingOrganizationTables.length > 0 &&
    existingOrganizationTables.length !== organizationTables.length
  ) {
    throw new Error(
      'Organization membership schema is incomplete in the integration test database'
    );
  }

  if (existingCoreTables.length === 0) {
    applyMigration(db, coreMigration);
  }

  if (existingOrganizationTables.length === 0) {
    applyMigration(db, organizationMigration);
  }

  const userColumns = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!userColumns.some((column) => column.name === 'is_active')) {
    applyMigration(db, eligibilityMigration);
  }

  validateUsersSchema(db);
  validateOrganizationSchema(db);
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

function addOrganization(db: Database.Database, id: string, name: string): void {
  db.prepare('INSERT INTO organizations (id, name, status) VALUES (?, ?, ?)').run(
    id,
    name,
    'active'
  );
  createdOrganizationIds.push(id);
}

function addMembership(
  db: Database.Database,
  id: string,
  organizationId: string,
  userId: string,
  role: 'Owner' | 'Manager' | 'Staff'
): void {
  db.prepare(
    `INSERT INTO organization_memberships (id, organization_id, user_id, role, status)
     VALUES (?, ?, ?, ?, 'active')`
  ).run(id, organizationId, userId, role);
  createdMembershipIds.push(id);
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
    managerAId = randomUUID();
    adminOneId = randomUUID();
    adminTwoId = randomUUID();
    inactiveUserId = randomUUID();
    organizationAId = randomUUID();
    organizationBId = randomUUID();

    addUser(database, aliceId, 'Organization A Owner', `alice-${aliceId}@example.test`, 'user', 1);
    addUser(database, bobId, 'Organization B User', `bob-${bobId}@example.test`, 'user', 1);
    addUser(
      database,
      managerAId,
      'Organization A Manager',
      `manager-${managerAId}@example.test`,
      'user',
      1
    );
    addUser(database, adminOneId, 'Admin One', `admin-one-${adminOneId}@example.test`, 'admin', 1);
    addUser(database, adminTwoId, 'Admin Two', `admin-two-${adminTwoId}@example.test`, 'admin', 1);
    addUser(
      database,
      inactiveUserId,
      'Inactive User',
      `inactive-${inactiveUserId}@example.test`,
      'user',
      0
    );

    addOrganization(database, organizationAId, 'Organization A');
    addOrganization(database, organizationBId, 'Organization B');
    addMembership(database, randomUUID(), organizationAId, aliceId, 'Owner');
    addMembership(database, randomUUID(), organizationAId, managerAId, 'Manager');
    addMembership(database, randomUUID(), organizationBId, bobId, 'Staff');

    const authenticate = createAuthenticate(async (id) => {
      const row = database
        .prepare(`SELECT id, email, role, is_active AS isActive FROM users WHERE id = ?`)
        .get(id) as { id: string; email: string; role: string; isActive: number } | undefined;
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
      organizationRouter: createOrganizationOnboardingRouter(
        createOrganizationOnboardingService(database)
      ),
      tenantProductsRouter: Router(),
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
    const attempt = (action: () => void): void => {
      try {
        action();
      } catch (error) {
        teardownErrors.push(error);
      }
    };

    // 1. Attempt server shutdown first; capture any error but continue cleanup.
    if (server) {
      await new Promise<void>((resolve) => {
        try {
          server.close((error) => {
            if (error) {
              teardownErrors.push(error);
            }
            resolve();
          });
        } catch (error) {
          teardownErrors.push(error);
          resolve();
        }
      });
    }

    // Regardless of server shutdown outcome, delete only explicitly tracked fixtures.
    // Preserve foreign-key enforcement and delete dependents before referenced rows.
    if (database && database.open) {
      attempt(() => {
        database.pragma('foreign_keys = ON');
      });
      if (createdMembershipIds.length > 0) {
        attempt(() => {
          const placeholders = createdMembershipIds.map(() => '?').join(', ');
          database
            .prepare(`DELETE FROM organization_memberships WHERE id IN (${placeholders})`)
            .run(...createdMembershipIds);
        });
      }
      if (createdOrganizationIds.length > 0) {
        attempt(() => {
          const placeholders = createdOrganizationIds.map(() => '?').join(', ');
          database
            .prepare(`DELETE FROM organizations WHERE id IN (${placeholders})`)
            .run(...createdOrganizationIds);
        });
      }
      if (createdUserIds.length > 0) {
        attempt(() => {
          const placeholders = createdUserIds.map(() => '?').join(', ');
          database
            .prepare(`DELETE FROM users WHERE id IN (${placeholders})`)
            .run(...createdUserIds);
        });
      }
      // Always attempt closure even if enforcement or any cleanup stage failed.
      attempt(() => database.close());
    }

    // Preserve and rethrow teardown errors after cleanup; do not swallow.
    if (teardownErrors.length > 0) {
      throw teardownErrors.length === 1
        ? teardownErrors[0]
        : new AggregateError(teardownErrors, 'teardown');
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

  it('prevents an Organization A Owner from reading an Organization B user profile', async () => {
    const response = await fetch(`${baseUrl}/api/users/${bobId}`, {
      headers: authHeaders(aliceId),
    });
    assert.equal(response.status, 403);
  });

  it('prevents an Organization A Owner from updating an Organization B user profile', async () => {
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
    assert.equal((await bobResponse.json()).name, 'Organization B User');
  });

  it('prevents an Organization A Manager from reading or updating an Organization B user profile', async () => {
    const readResponse = await fetch(`${baseUrl}/api/users/${bobId}`, {
      headers: authHeaders(managerAId),
    });
    assert.equal(readResponse.status, 403);

    const updateResponse = await fetch(`${baseUrl}/api/users/${bobId}`, {
      method: 'PATCH',
      headers: {
        ...Object.fromEntries(authHeaders(managerAId)),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Manager Attempted Update' }),
    });
    assert.equal(updateResponse.status, 403);

    const persisted = database.prepare('SELECT name FROM users WHERE id = ?').get(bobId) as
      { name: string } | undefined;
    assert.equal(persisted?.name, 'Organization B User');
  });

  it('prevents Organization Owners and Managers from listing global users', async () => {
    for (const actorId of [aliceId, managerAId]) {
      const response = await fetch(`${baseUrl}/api/users`, {
        headers: authHeaders(actorId),
      });
      assert.equal(response.status, 403);
    }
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

  it('allows a global admin to list and read user accounts across organizations', async () => {
    const listResponse = await fetch(`${baseUrl}/api/users`, {
      headers: authHeaders(adminOneId),
    });
    assert.equal(listResponse.status, 200);
    const users = (await listResponse.json()) as Array<{ id: string }>;
    assert.ok(users.some((user) => user.id === aliceId));
    assert.ok(users.some((user) => user.id === bobId));

    const response = await fetch(`${baseUrl}/api/users/${bobId}`, {
      headers: authHeaders(adminOneId),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.id, bobId);
    assert.equal(body.name, 'Organization B User');
  });

  it('allows a global admin to update an Organization B user account and persists the change', async () => {
    const response = await fetch(`${baseUrl}/api/users/${bobId}`, {
      method: 'PATCH',
      headers: {
        ...Object.fromEntries(authHeaders(adminOneId)),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Organization B Updated by Admin' }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.id, bobId);
    assert.equal(body.name, 'Organization B Updated by Admin');

    const persisted = database.prepare('SELECT name FROM users WHERE id = ?').get(bobId) as
      { name: string } | undefined;
    assert.equal(persisted?.name, 'Organization B Updated by Admin');
  });

  it('does not grant a global admin organization membership', async () => {
    const response = await fetch(`${baseUrl}/api/organizations`, {
      headers: authHeaders(adminOneId),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), []);

    const memberships = database
      .prepare('SELECT id FROM organization_memberships WHERE user_id = ?')
      .all(adminOneId);
    assert.deepEqual(memberships, []);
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
