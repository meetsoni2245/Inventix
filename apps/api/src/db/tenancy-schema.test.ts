import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, it } from 'node:test';

const migrationsDirectory = path.resolve(__dirname, '../../drizzle');

function applyMigration(database: Database.Database, filename: string): void {
  const migration = readFileSync(path.join(migrationsDirectory, filename), 'utf8');
  for (const statement of migration.split('--> statement-breakpoint')) {
    if (statement.trim()) {
      database.exec(statement);
    }
  }
}

function createMigratedDatabase(): Database.Database {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  applyMigration(database, '0000_soft_sabra.sql');
  applyMigration(database, '0001_organization_membership_foundation.sql');
  return database;
}

function insertUser(database: Database.Database, id: string, role: string): void {
  database
    .prepare(
      `INSERT INTO users (id, name, email, password_hash, role)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(id, `User ${id}`, `${id}@example.test`, 'synthetic-hash', role);
}

describe('organization and membership schema migration', () => {
  it('preserves global roles without creating implicit organization memberships', () => {
    const database = createMigratedDatabase();

    try {
      insertUser(database, 'global-admin', 'admin');
      insertUser(database, 'global-staff', 'staff');

      const membershipCount = database
        .prepare('SELECT COUNT(*) AS count FROM organization_memberships')
        .get() as { count: number };
      const adminUser = database
        .prepare('SELECT role FROM users WHERE id = ?')
        .get('global-admin') as { role: string } | undefined;

      assert.equal(membershipCount.count, 0);
      assert.equal(adminUser?.role, 'admin');
      assert.equal(database.pragma('foreign_keys', { simple: true }), 1);
    } finally {
      database.close();
    }
  });

  it('supports multiple organizations and a fresh membership after removal', () => {
    const database = createMigratedDatabase();

    try {
      insertUser(database, 'user-1', 'user');
      database
        .prepare('INSERT INTO organizations (id, name) VALUES (?, ?)')
        .run('org-1', 'Shop One');
      database
        .prepare('INSERT INTO organizations (id, name) VALUES (?, ?)')
        .run('org-2', 'Shop Two');
      const insertMembership = database.prepare(
        `INSERT INTO organization_memberships
         (id, organization_id, user_id, role)
         VALUES (?, ?, ?, ?)`
      );

      insertMembership.run('membership-1', 'org-1', 'user-1', 'Owner');
      insertMembership.run('membership-2', 'org-2', 'user-1', 'Staff');

      assert.throws(
        () => insertMembership.run('membership-3', 'org-1', 'user-1', 'Staff'),
        /UNIQUE constraint failed/
      );

      database
        .prepare(
          `UPDATE organization_memberships
           SET status = 'removed', ended_at = CURRENT_TIMESTAMP
           WHERE id = ?`
        )
        .run('membership-1');
      assert.throws(
        () =>
          database
            .prepare(
              `UPDATE organization_memberships
               SET status = 'active', ended_at = NULL
               WHERE id = ?`
            )
            .run('membership-1'),
        /removed memberships cannot be reactivated/
      );
      insertMembership.run('membership-4', 'org-1', 'user-1', 'Staff');

      const memberships = database
        .prepare(
          `SELECT status FROM organization_memberships
           WHERE organization_id = ? AND user_id = ?
           ORDER BY id`
        )
        .all('org-1', 'user-1') as Array<{ status: string }>;

      assert.deepEqual(memberships.map(({ status }) => status).sort(), ['active', 'removed']);
    } finally {
      database.close();
    }
  });

  it('rejects invalid roles, status shapes, locations and foreign keys', () => {
    const database = createMigratedDatabase();

    try {
      insertUser(database, 'user-1', 'user');
      database
        .prepare('INSERT INTO organizations (id, name) VALUES (?, ?)')
        .run('org-1', 'Shop One');

      assert.throws(
        () =>
          database
            .prepare(
              `INSERT INTO organization_memberships
               (id, organization_id, user_id, role)
               VALUES (?, ?, ?, ?)`
            )
            .run('invalid-role', 'org-1', 'user-1', 'Viewer'),
        /CHECK constraint failed/
      );
      assert.throws(
        () =>
          database
            .prepare('INSERT INTO locations (id, organization_id, name, kind) VALUES (?, ?, ?, ?)')
            .run('invalid-location', 'org-1', 'Shop', 'office'),
        /CHECK constraint failed/
      );
      assert.throws(
        () =>
          database
            .prepare('INSERT INTO locations (id, organization_id, name, kind) VALUES (?, ?, ?, ?)')
            .run('orphan-location', 'missing-org', 'Shop', 'branch'),
        /FOREIGN KEY constraint failed/
      );
      assert.throws(
        () =>
          database
            .prepare('INSERT INTO organizations (id, name, status) VALUES (?, ?, ?)')
            .run('invalid-org', 'Invalid Shop', 'deleted'),
        /CHECK constraint failed/
      );
    } finally {
      database.close();
    }
  });
});
