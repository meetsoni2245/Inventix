import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Response } from 'express';
import Database from 'better-sqlite3';
import { describe, it } from 'node:test';
import { createRequireOrganizationContext, type OrganizationRequest } from './organization-context';

const migrationsDirectory = path.resolve(__dirname, '../../drizzle');
const migrationFiles = [
  '0000_soft_sabra.sql',
  '0001_organization_membership_foundation.sql',
  '0002_account_eligibility.sql',
];

function createDatabase(): Database.Database {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');

  for (const filename of migrationFiles) {
    const migration = readFileSync(path.join(migrationsDirectory, filename), 'utf8');
    for (const statement of migration.split('--> statement-breakpoint')) {
      if (statement.trim()) {
        database.exec(statement);
      }
    }
  }

  return database;
}

function addUser(database: Database.Database, id: string, isActive = 1): void {
  database
    .prepare(
      `INSERT INTO users (id, name, email, password_hash, role, is_active)
       VALUES (?, ?, ?, ?, 'user', ?)`
    )
    .run(id, id, `${id}@example.test`, 'synthetic-hash', isActive);
}

function addOrganization(database: Database.Database, id: string, status = 'active'): void {
  database
    .prepare('INSERT INTO organizations (id, name, status) VALUES (?, ?, ?)')
    .run(id, id, status);
}

function addMembership(
  database: Database.Database,
  id: string,
  organizationId: string,
  userId: string,
  role: string,
  status = 'active'
): void {
  database
    .prepare(
      `INSERT INTO organization_memberships
       (id, organization_id, user_id, role, status, ended_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(id, organizationId, userId, role, status, status === 'removed' ? '2026-01-01' : null);
}

async function invokeMiddleware(
  middleware: ReturnType<typeof createRequireOrganizationContext>,
  options: {
    userId?: string;
    globalRole?: 'user' | 'staff' | 'admin';
    organizationId?: string | string[];
  }
): Promise<{
  request: OrganizationRequest;
  status?: number;
  body?: unknown;
  nextCalls: number;
}> {
  const headers: OrganizationRequest['headers'] = {};
  if (options.organizationId !== undefined) {
    headers['x-organization-id'] = options.organizationId;
  }

  const request = { headers } as OrganizationRequest;
  if (options.userId) {
    request.user = {
      id: options.userId,
      email: `${options.userId}@example.test`,
      role: options.globalRole ?? 'user',
    };
  }

  let status: number | undefined;
  let body: unknown;
  let nextCalls = 0;
  const response = {
    status(code: number) {
      status = code;
      return this;
    },
    json(value: unknown) {
      body = value;
      return this;
    },
  } as unknown as Response;

  await middleware(request, response, () => {
    nextCalls += 1;
  });

  return { request, status, body, nextCalls };
}

describe('organization authorization context', () => {
  it('derives active organization membership and role from SQLite, not the global role', async () => {
    const database = createDatabase();
    try {
      addUser(database, 'member');
      addOrganization(database, 'org-1');
      addMembership(database, 'membership-1', 'org-1', 'member', 'Staff');
      const middleware = createRequireOrganizationContext(database);

      const result = await invokeMiddleware(middleware, {
        userId: 'member',
        globalRole: 'admin',
        organizationId: 'org-1',
      });

      assert.equal(result.nextCalls, 1);
      assert.equal(result.request.organization?.organizationId, 'org-1');
      assert.equal(result.request.organization?.userId, 'member');
      assert.equal(result.request.organization?.role, 'Staff');
    } finally {
      database.close();
    }
  });

  it('returns the same not-found response for non-members, removed members, suspended tenants, and wrong-tenant selectors', async () => {
    const database = createDatabase();
    try {
      addUser(database, 'member');
      addOrganization(database, 'org-1');
      addOrganization(database, 'org-2');
      addOrganization(database, 'suspended-org', 'suspended');
      addMembership(database, 'active-membership', 'org-1', 'member', 'Staff');
      addMembership(database, 'removed-membership', 'org-2', 'member', 'Staff', 'removed');
      const middleware = createRequireOrganizationContext(database);

      for (const organizationId of ['org-2', 'suspended-org', 'missing-org']) {
        const result = await invokeMiddleware(middleware, {
          userId: 'member',
          organizationId,
        });
        assert.equal(result.status, 404);
        assert.deepEqual(result.body, { error: { message: 'Organization not found' } });
        assert.equal(result.nextCalls, 0);
        assert.equal(result.request.organization, undefined);
      }
    } finally {
      database.close();
    }
  });

  it('denies disabled accounts, missing authentication, and missing or ambiguous selectors', async () => {
    const database = createDatabase();
    try {
      addUser(database, 'disabled-member', 0);
      addUser(database, 'active-member');
      addOrganization(database, 'org-1');
      addMembership(database, 'disabled-membership', 'org-1', 'disabled-member', 'Owner');
      addMembership(database, 'active-membership', 'org-1', 'active-member', 'Owner');
      const middleware = createRequireOrganizationContext(database);

      const disabled = await invokeMiddleware(middleware, {
        userId: 'disabled-member',
        organizationId: 'org-1',
      });
      assert.equal(disabled.status, 404);
      assert.equal(disabled.nextCalls, 0);

      const unauthenticated = await invokeMiddleware(middleware, {
        organizationId: 'org-1',
      });
      assert.equal(unauthenticated.status, 401);
      assert.equal(unauthenticated.nextCalls, 0);

      const missingSelector = await invokeMiddleware(middleware, { userId: 'active-member' });
      assert.equal(missingSelector.status, 400);
      assert.equal(missingSelector.nextCalls, 0);

      const ambiguousSelector = await invokeMiddleware(middleware, {
        userId: 'active-member',
        organizationId: ['org-1', 'org-2'],
      });
      assert.equal(ambiguousSelector.status, 400);
      assert.equal(ambiguousSelector.nextCalls, 0);
    } finally {
      database.close();
    }
  });

  it('does not trust an organization identifier belonging to another member', async () => {
    const database = createDatabase();
    try {
      addUser(database, 'member-1');
      addUser(database, 'member-2');
      addOrganization(database, 'org-1');
      addMembership(database, 'membership-1', 'org-1', 'member-1', 'Owner');
      const middleware = createRequireOrganizationContext(database);

      const result = await invokeMiddleware(middleware, {
        userId: 'member-2',
        organizationId: 'org-1',
      });

      assert.equal(result.status, 404);
      assert.equal(result.nextCalls, 0);
      assert.equal(result.request.organization, undefined);
    } finally {
      database.close();
    }
  });
});
