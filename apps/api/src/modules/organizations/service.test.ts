import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, it } from 'node:test';
import { createOrganizationMembershipService } from './service';

const migrationsDirectory = path.resolve(__dirname, '../../../drizzle');
const migrationFiles = [
  '0000_soft_sabra.sql',
  '0001_organization_membership_foundation.sql',
  '0002_account_eligibility.sql',
];

function applyMigrations(database: Database.Database): void {
  for (const filename of migrationFiles) {
    const migration = readFileSync(path.join(migrationsDirectory, filename), 'utf8');
    for (const statement of migration.split('--> statement-breakpoint')) {
      if (statement.trim()) {
        database.exec(statement);
      }
    }
  }
}

function createDatabase(): Database.Database {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  applyMigrations(database);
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

function addOrganization(database: Database.Database, id: string): void {
  database.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(id, id);
}

function addMembership(
  database: Database.Database,
  id: string,
  organizationId: string,
  userId: string,
  role: 'Owner' | 'Manager' | 'Staff'
): void {
  database
    .prepare(
      `INSERT INTO organization_memberships (id, organization_id, user_id, role)
       VALUES (?, ?, ?, ?)`
    )
    .run(id, organizationId, userId, role);
}

function countAuditEvents(database: Database.Database): number {
  const result = database
    .prepare('SELECT COUNT(*) AS count FROM organization_audit_events')
    .get() as { count: number };
  return result.count;
}

function countEligibleOwners(database: Database.Database, organizationId: string): number {
  const result = database
    .prepare(
      `SELECT COUNT(*) AS count
       FROM organization_memberships AS memberships
       INNER JOIN users ON users.id = memberships.user_id
       WHERE memberships.organization_id = ?
         AND memberships.status = 'active'
         AND memberships.role = 'Owner'
         AND users.is_active = 1`
    )
    .get(organizationId) as { count: number };
  return result.count;
}

describe('organization membership service', () => {
  it('only returns the authenticated user membership in the selected organization', () => {
    const database = createDatabase();
    try {
      addUser(database, 'owner-1');
      addUser(database, 'member-1');
      addOrganization(database, 'org-1');
      addOrganization(database, 'org-2');
      addMembership(database, 'membership-1', 'org-1', 'owner-1', 'Owner');
      addMembership(database, 'membership-2', 'org-1', 'member-1', 'Staff');
      const service = createOrganizationMembershipService(database);

      assert.equal(service.getMembershipForActor({ id: 'owner-1' }, 'org-1').id, 'membership-1');
      assert.throws(
        () => service.getMembershipForActor({ id: 'member-1' }, 'org-2'),
        /Organization membership not found/
      );
      assert.throws(
        () => service.getMembershipForActor({ id: 'unknown-user' }, 'org-1'),
        /Authentication required/
      );
    } finally {
      database.close();
    }
  });

  it('denies Manager and Staff role changes/removals and records scoped denials', () => {
    const database = createDatabase();
    try {
      addUser(database, 'owner-1');
      addUser(database, 'manager-1');
      addUser(database, 'staff-1');
      addUser(database, 'staff-2');
      addOrganization(database, 'org-1');
      addMembership(database, 'owner-membership', 'org-1', 'owner-1', 'Owner');
      addMembership(database, 'manager-membership', 'org-1', 'manager-1', 'Manager');
      addMembership(database, 'staff-membership', 'org-1', 'staff-1', 'Staff');
      addMembership(database, 'target-membership', 'org-1', 'staff-2', 'Staff');
      const service = createOrganizationMembershipService(database);

      assert.throws(
        () =>
          service.changeMemberRole(
            { id: 'manager-1' },
            'org-1',
            'target-membership',
            'Manager',
            'attempted unauthorized role change'
          ),
        /Forbidden/
      );
      assert.throws(
        () =>
          service.removeMember(
            { id: 'staff-1' },
            'org-1',
            'target-membership',
            'attempted unauthorized removal'
          ),
        /Forbidden/
      );
      assert.equal(countAuditEvents(database), 2);
    } finally {
      database.close();
    }
  });

  it('allows an Owner to change roles and remove members with atomic audit records', () => {
    const database = createDatabase();
    try {
      addUser(database, 'owner-1');
      addUser(database, 'owner-2');
      addUser(database, 'staff-1');
      addOrganization(database, 'org-1');
      addMembership(database, 'owner-1-membership', 'org-1', 'owner-1', 'Owner');
      addMembership(database, 'owner-2-membership', 'org-1', 'owner-2', 'Owner');
      addMembership(database, 'staff-membership', 'org-1', 'staff-1', 'Staff');
      const service = createOrganizationMembershipService(database);

      const changed = service.changeMemberRole(
        { id: 'owner-1' },
        'org-1',
        'staff-membership',
        'Manager',
        'assigned shift lead'
      );
      assert.equal(changed.role, 'Manager');

      const removed = service.removeMember(
        { id: 'owner-1' },
        'org-1',
        'staff-membership',
        'employment ended'
      );
      assert.equal(removed.status, 'removed');
      assert.ok(removed.endedAt);
      assert.equal(countAuditEvents(database), 2);
      assert.equal(
        (database
          .prepare(
            `SELECT COUNT(*) AS count FROM organization_audit_events
             WHERE outcome = 'success' AND reason IS NOT NULL`
          )
          .get() as { count: number } | undefined)?.count,
        2
      );
    } finally {
      database.close();
    }
  });

  it('prevents demotion or removal of the last eligible active Owner', () => {
    const database = createDatabase();
    try {
      addUser(database, 'owner-1');
      addOrganization(database, 'org-1');
      addMembership(database, 'owner-membership', 'org-1', 'owner-1', 'Owner');
      const service = createOrganizationMembershipService(database);

      assert.throws(
        () =>
          service.changeMemberRole(
            { id: 'owner-1' },
            'org-1',
            'owner-membership',
            'Manager',
            'attempted last-owner demotion'
          ),
        /last eligible active Owner/
      );
      assert.throws(
        () =>
          service.removeMember(
            { id: 'owner-1' },
            'org-1',
            'owner-membership',
            'attempted last-owner removal'
          ),
        /Forbidden/
      );
      assert.equal(countEligibleOwners(database, 'org-1'), 1);
    } finally {
      database.close();
    }
  });

  it('rejects disabled actors and does not count disabled Owners as eligible', () => {
    const database = createDatabase();
    try {
      addUser(database, 'active-owner');
      addUser(database, 'disabled-owner', 0);
      addOrganization(database, 'org-1');
      addMembership(database, 'active-owner-membership', 'org-1', 'active-owner', 'Owner');
      addMembership(database, 'disabled-owner-membership', 'org-1', 'disabled-owner', 'Owner');
      const service = createOrganizationMembershipService(database);

      assert.equal(countEligibleOwners(database, 'org-1'), 1);
      assert.throws(
        () => service.getMembershipForActor({ id: 'disabled-owner' }, 'org-1'),
        /Authentication required/
      );
      assert.throws(
        () =>
          service.removeMember(
            { id: 'disabled-owner' },
            'org-1',
            'active-owner-membership',
            'disabled account attempt'
          ),
        /Authentication required/
      );
      assert.equal(
        (database
          .prepare('SELECT status, role FROM organization_memberships WHERE id = ?')
          .get('disabled-owner-membership') as { role: string } | undefined)?.role,
        'Owner'
      );
    } finally {
      database.close();
    }
  });

  it('denies removed-member access while retaining its history', () => {
    const database = createDatabase();
    try {
      addUser(database, 'owner-1');
      addUser(database, 'staff-1');
      addOrganization(database, 'org-1');
      addMembership(database, 'owner-membership', 'org-1', 'owner-1', 'Owner');
      addMembership(database, 'staff-membership', 'org-1', 'staff-1', 'Staff');
      const service = createOrganizationMembershipService(database);
      service.removeMember({ id: 'owner-1' }, 'org-1', 'staff-membership', 'access revoked');

      assert.throws(
        () => service.getMembershipForActor({ id: 'staff-1' }, 'org-1'),
        /Organization membership not found/
      );
      assert.equal(
        (database
          .prepare('SELECT status FROM organization_memberships WHERE id = ?')
          .get('staff-membership') as { status: string } | undefined)?.status,
        'removed'
      );
    } finally {
      database.close();
    }
  });

  it('prevents duplicate active memberships and scopes target IDs to their organization', () => {
    const database = createDatabase();
    try {
      addUser(database, 'owner-1');
      addUser(database, 'staff-1');
      addOrganization(database, 'org-1');
      addOrganization(database, 'org-2');
      addMembership(database, 'owner-membership', 'org-1', 'owner-1', 'Owner');
      addMembership(database, 'staff-membership', 'org-2', 'staff-1', 'Staff');
      const service = createOrganizationMembershipService(database);

      assert.throws(
        () => addMembership(database, 'duplicate-membership', 'org-1', 'owner-1', 'Staff'),
        /UNIQUE constraint failed/
      );
      assert.throws(
        () =>
          service.removeMember(
            { id: 'owner-1' },
            'org-1',
            'staff-membership',
            'cross-organization identifier'
          ),
        /Organization membership not found/
      );
      assert.equal(
        (database
          .prepare('SELECT status FROM organization_memberships WHERE id = ?')
          .get('staff-membership') as { status: string } | undefined)?.status,
        'active'
      );
    } finally {
      database.close();
    }
  });

  it('rolls back a membership change if its audit write fails', () => {
    const database = createDatabase();
    try {
      addUser(database, 'owner-1');
      addUser(database, 'owner-2');
      addUser(database, 'staff-1');
      addOrganization(database, 'org-1');
      addMembership(database, 'owner-1-membership', 'org-1', 'owner-1', 'Owner');
      addMembership(database, 'owner-2-membership', 'org-1', 'owner-2', 'Owner');
      addMembership(database, 'staff-membership', 'org-1', 'staff-1', 'Staff');
      database.exec(
        `CREATE TRIGGER reject_membership_audit
         BEFORE INSERT ON organization_audit_events
         BEGIN
           SELECT RAISE(ABORT, 'audit write failed');
         END`
      );
      const service = createOrganizationMembershipService(database);

      assert.throws(
        () =>
          service.changeMemberRole(
            { id: 'owner-1' },
            'org-1',
            'staff-membership',
            'Manager',
            'audit rollback test'
          ),
        /audit write failed/
      );
      assert.equal(
        (database
          .prepare('SELECT role FROM organization_memberships WHERE id = ?')
          .get('staff-membership') as { role: string } | undefined)?.role,
        'Staff'
      );
      assert.equal(countAuditEvents(database), 0);
    } finally {
      database.close();
    }
  });

  it('preserves an eligible Owner when competing removals are submitted together', async () => {
    const database = createDatabase();

    try {
      addUser(database, 'owner-1');
      addUser(database, 'owner-2');
      addOrganization(database, 'org-1');
      addMembership(database, 'owner-1-membership', 'org-1', 'owner-1', 'Owner');
      addMembership(database, 'owner-2-membership', 'org-1', 'owner-2', 'Owner');
      const service = createOrganizationMembershipService(database);

      const results = await Promise.allSettled([
        Promise.resolve().then(() =>
          service.removeMember(
            { id: 'owner-1' },
            'org-1',
            'owner-2-membership',
            'serialized owner removal'
          )
        ),
        Promise.resolve().then(() =>
          service.removeMember(
            { id: 'owner-2' },
            'org-1',
            'owner-1-membership',
            'serialized owner removal'
          )
        ),
      ]);

      assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
      assert.equal(countEligibleOwners(database, 'org-1'), 1);
    } finally {
      database.close();
    }
  });
});
