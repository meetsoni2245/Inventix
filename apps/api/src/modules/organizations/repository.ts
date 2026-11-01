import type Database from 'better-sqlite3';
import type {
  OrganizationMembershipRole,
  OrganizationMembershipStatus,
  OrganizationStatus,
} from '../../db/schema';

export interface MembershipRecord {
  id: string;
  organizationId: string;
  userId: string;
  role: OrganizationMembershipRole;
  status: OrganizationMembershipStatus;
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
}

export interface OrganizationRecord {
  id: string;
  status: OrganizationStatus;
}

export interface OrganizationAccessContext {
  organizationId: string;
  userId: string;
  role: OrganizationMembershipRole;
}

export interface ActiveOrganizationMembership {
  organizationId: string;
  organizationName: string;
  role: OrganizationMembershipRole;
  status: 'active';
}

interface AccountEligibilityRecord {
  is_active: number;
}

function isMembershipRole(value: string): value is OrganizationMembershipRole {
  return value === 'Owner' || value === 'Manager' || value === 'Staff';
}

export function findActiveOrganizationAccess(
  database: Database.Database,
  organizationId: string,
  userId: string
): OrganizationAccessContext | undefined {
  const rows = database
    .prepare(
      `SELECT memberships.organization_id AS organizationId,
              memberships.user_id AS userId,
              memberships.role AS role
       FROM organization_memberships AS memberships
       INNER JOIN organizations
         ON organizations.id = memberships.organization_id
       INNER JOIN users
         ON users.id = memberships.user_id
       WHERE memberships.organization_id = ?
         AND memberships.user_id = ?
         AND memberships.status = 'active'
         AND organizations.status = 'active'
         AND users.is_active = 1`
    )
    .all(organizationId, userId) as Array<{
    organizationId: string;
    userId: string;
    role: string;
  }>;

  if (
    rows.length !== 1 ||
    rows[0].organizationId !== organizationId ||
    rows[0].userId !== userId ||
    !isMembershipRole(rows[0].role)
  ) {
    return undefined;
  }

  return {
    organizationId,
    userId,
    role: rows[0].role,
  };
}

export function findActiveOrganizationsForUser(
  database: Database.Database,
  userId: string
): ActiveOrganizationMembership[] {
  const rows = database
    .prepare(
      `SELECT organizations.id AS organizationId,
              organizations.name AS organizationName,
              memberships.role AS role,
              memberships.status AS status
       FROM organization_memberships AS memberships
       INNER JOIN organizations
         ON organizations.id = memberships.organization_id
       INNER JOIN users
         ON users.id = memberships.user_id
       WHERE memberships.user_id = ?
         AND memberships.status = 'active'
         AND organizations.status = 'active'
         AND users.is_active = 1
       ORDER BY organizations.name COLLATE NOCASE, organizations.id`
    )
    .all(userId) as Array<{
    organizationId: string;
    organizationName: string;
    role: string;
    status: string;
  }>;

  return rows.flatMap((row) => {
    if (
      (row.role !== 'Owner' && row.role !== 'Manager' && row.role !== 'Staff') ||
      row.status !== 'active'
    ) {
      return [];
    }
    return [{
      organizationId: row.organizationId,
      organizationName: row.organizationName,
      role: row.role,
      status: 'active',
    }];
  });
}

export function findAccountEligibility(
  database: Database.Database,
  userId: string
): boolean | undefined {
  const row = database.prepare('SELECT is_active FROM users WHERE id = ?').get(userId) as
    AccountEligibilityRecord | undefined;
  return row === undefined ? undefined : row.is_active === 1;
}

export function findOrganization(
  database: Database.Database,
  organizationId: string
): OrganizationRecord | undefined {
  return database
    .prepare('SELECT id, status FROM organizations WHERE id = ?')
    .get(organizationId) as OrganizationRecord | undefined;
}

export function findActiveMembershipForUser(
  database: Database.Database,
  organizationId: string,
  userId: string
): MembershipRecord | undefined {
  return database
    .prepare(
      `SELECT id, organization_id AS organizationId, user_id AS userId,
              role, status, created_at AS createdAt, updated_at AS updatedAt,
              ended_at AS endedAt
       FROM organization_memberships
       WHERE organization_id = ? AND user_id = ? AND status = 'active'`
    )
    .get(organizationId, userId) as MembershipRecord | undefined;
}

export function findActiveMembershipById(
  database: Database.Database,
  organizationId: string,
  membershipId: string
): MembershipRecord | undefined {
  return database
    .prepare(
      `SELECT id, organization_id AS organizationId, user_id AS userId,
              role, status, created_at AS createdAt, updated_at AS updatedAt,
              ended_at AS endedAt
       FROM organization_memberships
       WHERE organization_id = ? AND id = ? AND status = 'active'`
    )
    .get(organizationId, membershipId) as MembershipRecord | undefined;
}

export function countEligibleActiveOwners(
  database: Database.Database,
  organizationId: string
): number {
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

export function updateMembershipRole(
  database: Database.Database,
  organizationId: string,
  membershipId: string,
  oldRole: OrganizationMembershipRole,
  newRole: OrganizationMembershipRole
): boolean {
  const result = database
    .prepare(
      `UPDATE organization_memberships
       SET role = ?, updated_at = CURRENT_TIMESTAMP
       WHERE organization_id = ? AND id = ? AND status = 'active' AND role = ?`
    )
    .run(newRole, organizationId, membershipId, oldRole);
  return result.changes === 1;
}

export function removeActiveMembership(
  database: Database.Database,
  organizationId: string,
  membershipId: string,
  oldRole: OrganizationMembershipRole
): boolean {
  const result = database
    .prepare(
      `UPDATE organization_memberships
       SET status = 'removed',
           ended_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE organization_id = ? AND id = ? AND status = 'active' AND role = ?`
    )
    .run(organizationId, membershipId, oldRole);
  return result.changes === 1;
}

export function insertMembershipAuditEvent(
  database: Database.Database,
  data: {
    organizationId: string;
    actorUserId: string;
    targetMembershipId: string | null;
    action: string;
    outcome: 'success' | 'denied';
    reason: string;
  }
): void {
  database
    .prepare(
      `INSERT INTO organization_audit_events
       (id, organization_id, actor_user_id, target_membership_id, action, outcome, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      crypto.randomUUID(),
      data.organizationId,
      data.actorUserId,
      data.targetMembershipId,
      data.action,
      data.outcome,
      data.reason
    );
}

export function reloadMembership(
  database: Database.Database,
  organizationId: string,
  membershipId: string
): MembershipRecord | undefined {
  return database
    .prepare(
      `SELECT id, organization_id AS organizationId, user_id AS userId,
              role, status, created_at AS createdAt, updated_at AS updatedAt,
              ended_at AS endedAt
       FROM organization_memberships
       WHERE organization_id = ? AND id = ?`
    )
    .get(organizationId, membershipId) as MembershipRecord | undefined;
}
