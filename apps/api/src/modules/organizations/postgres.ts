import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../db/postgres';
import * as schema from '../../db/schema.pg';
import type { PostgresDb } from '../auth/postgres';
import { createDefaultWarehouse } from '../locations/postgres';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from '../../utils/errors';
import { z } from 'zod';

export type OrganizationMembershipRole = 'Owner' | 'Manager' | 'Staff';
export type OrganizationAccessContext = { organizationId: string; userId: string; role: OrganizationMembershipRole };
export type ActiveOrganizationMembership = {
  organizationId: string;
  organizationName: string;
  role: OrganizationMembershipRole;
  status: 'active';
};
export type PostgresMembershipRecord = {
  id: string;
  organizationId: string;
  userId: string;
  role: OrganizationMembershipRole;
  status: 'active' | 'removed';
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
};

export interface AuthenticatedMembershipActor {
  readonly id: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

function role(value: string): OrganizationMembershipRole | undefined {
  return value === 'Owner' || value === 'Manager' || value === 'Staff' ? value : undefined;
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function toMembershipRecord(row: schema.OrganizationMembership): PostgresMembershipRecord {
  const membershipRole = role(row.role);
  if (!membershipRole) {
    throw new Error(`Invalid organization membership role '${row.role}'`);
  }
  const status: 'active' | 'removed' = row.status === 'removed' ? 'removed' : 'active';
  return {
    id: row.id,
    organizationId: row.organizationId,
    userId: row.userId,
    role: membershipRole,
    status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    endedAt: iso(row.endedAt),
  };
}

function requireReason(reason: string): string {
  const normalizedReason = reason.trim();
  if (!normalizedReason) {
    throw new ConflictError('A reason is required for this membership change');
  }
  return normalizedReason;
}

export async function findById(id: string, database: PostgresDb = db) {
  if (!isUuid(id)) return undefined;
  const [organization] = await database.select().from(schema.organizations).where(eq(schema.organizations.id, id));
  return organization;
}

export async function findActiveOrganizationAccess(
  organizationId: string,
  userId: string,
  database: PostgresDb = db
): Promise<OrganizationAccessContext | undefined> {
  if (!isUuid(organizationId) || !isUuid(userId)) return undefined;
  const [row] = await database
    .select({ organizationId: schema.organizationMemberships.organizationId, userId: schema.organizationMemberships.userId, role: schema.organizationMemberships.role })
    .from(schema.organizationMemberships)
    .innerJoin(schema.organizations, eq(schema.organizations.id, schema.organizationMemberships.organizationId))
    .innerJoin(schema.users, eq(schema.users.id, schema.organizationMemberships.userId))
    .where(and(
      eq(schema.organizationMemberships.organizationId, organizationId),
      eq(schema.organizationMemberships.userId, userId),
      eq(schema.organizationMemberships.status, 'active'),
      eq(schema.organizations.status, 'active'),
      eq(schema.users.isActive, true),
    ));
  const membershipRole = row && role(row.role);
  return membershipRole ? { organizationId: row.organizationId, userId: row.userId, role: membershipRole } : undefined;
}

export async function findActiveOrganizationsForUser(
  userId: string,
  database: PostgresDb = db
): Promise<ActiveOrganizationMembership[]> {
  if (!isUuid(userId)) return [];
  const rows = await database
    .select({ organizationId: schema.organizations.id, organizationName: schema.organizations.name, role: schema.organizationMemberships.role })
    .from(schema.organizationMemberships)
    .innerJoin(schema.organizations, eq(schema.organizations.id, schema.organizationMemberships.organizationId))
    .innerJoin(schema.users, eq(schema.users.id, schema.organizationMemberships.userId))
    .where(and(eq(schema.organizationMemberships.userId, userId), eq(schema.organizationMemberships.status, 'active'), eq(schema.organizations.status, 'active'), eq(schema.users.isActive, true)))
    .orderBy(asc(schema.organizations.name), asc(schema.organizations.id));
  return rows.flatMap((row) => {
    const membershipRole = role(row.role);
    return membershipRole ? [{ organizationId: row.organizationId, organizationName: row.organizationName, role: membershipRole, status: 'active' as const }] : [];
  });
}

export type CreatedOrganization = {
  id: string; name: string; status: 'active'; createdAt: string; updatedAt: string;
  membership: { id: string; userId: string; role: 'Owner'; status: 'active' };
};

const createOrganizationSchema = z.object({
  name: z.string().trim().min(1).max(120),
});

export function createPostgresOrganizationOnboardingService(database: PostgresDb = db) {
  return {
    async listForActor(actorId: string): Promise<ActiveOrganizationMembership[]> {
      if (!isUuid(actorId)) throw new UnauthorizedError('Authentication required');
      const [actor] = await database.select({ isActive: schema.users.isActive }).from(schema.users).where(eq(schema.users.id, actorId));
      if (!actor?.isActive) throw new UnauthorizedError('Authentication required');
      return findActiveOrganizationsForUser(actorId, database);
    },
    async create(actorId: string, input: unknown): Promise<CreatedOrganization> {
      const { name } = createOrganizationSchema.parse(input);
      if (!isUuid(actorId)) {
        throw new UnauthorizedError('An active account is required to create an organization');
      }
      try {
        return await database.transaction(async (tx) => {
          const [actor] = await tx
            .select({ isActive: schema.users.isActive })
            .from(schema.users)
            .where(eq(schema.users.id, actorId));
          if (!actor?.isActive) {
            throw new UnauthorizedError('An active account is required to create an organization');
          }

          const organizationId = crypto.randomUUID();
          const membershipId = crypto.randomUUID();
          const [organization] = await tx
            .insert(schema.organizations)
            .values({ id: organizationId, name, status: 'active' })
            .returning();
          if (!organization) throw new Error('Created organization could not be reloaded');

          await tx.insert(schema.organizationMemberships).values({
            id: membershipId,
            organizationId,
            userId: actorId,
            role: 'Owner',
            status: 'active',
          });
          await createDefaultWarehouse(organizationId, tx);
          await tx.insert(schema.organizationAuditEvents).values({
            id: crypto.randomUUID(),
            organizationId,
            actorUserId: actorId,
            action: 'organization.created',
            outcome: 'success',
            reason: 'Organization created by its initial Owner',
          });

          return {
            id: organization.id,
            name: organization.name,
            status: 'active',
            createdAt: organization.createdAt.toISOString(),
            updatedAt: organization.updatedAt.toISOString(),
            membership: {
              id: membershipId,
              userId: actorId,
              role: 'Owner',
              status: 'active',
            },
          };
        });
      } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
          throw new ConflictError('Organization could not be created due to a database conflict');
        }
        throw error;
      }
    },
  };
}

type LockedMembershipContext = {
  membership: schema.OrganizationMembership;
  userIsActive: boolean;
};

type MembershipMutationResult = {
  membership?: PostgresMembershipRecord;
  error?: Error;
};

export function createPostgresOrganizationMembershipService(database: PostgresDb = db) {
  async function requireActiveActor(
    executor: Pick<PostgresDb, 'select'>,
    actorId: string
  ): Promise<void> {
    if (!isUuid(actorId)) {
      throw new UnauthorizedError('Authentication required');
    }
    const [actor] = await executor
      .select({ isActive: schema.users.isActive })
      .from(schema.users)
      .where(eq(schema.users.id, actorId));
    if (!actor?.isActive) {
      throw new UnauthorizedError('Authentication required');
    }
  }

  async function lockOrganizationAndActiveMemberships(
    tx: Parameters<Parameters<PostgresDb['transaction']>[0]>[0],
    organizationId: string
  ): Promise<LockedMembershipContext[]> {
    if (!isUuid(organizationId)) {
      throw new NotFoundError('Organization not found');
    }
    const [organization] = await tx
      .select()
      .from(schema.organizations)
      .where(eq(schema.organizations.id, organizationId))
      .for('update');
    if (!organization) {
      throw new NotFoundError('Organization not found');
    }
    if (organization.status !== 'active') {
      throw new ForbiddenError();
    }

    return tx
      .select({
        membership: schema.organizationMemberships,
        userIsActive: schema.users.isActive,
      })
      .from(schema.organizationMemberships)
      .innerJoin(schema.users, eq(schema.users.id, schema.organizationMemberships.userId))
      .where(
        and(
          eq(schema.organizationMemberships.organizationId, organizationId),
          eq(schema.organizationMemberships.status, 'active')
        )
      )
      .orderBy(asc(schema.organizationMemberships.id))
      .for('update', { of: schema.organizationMemberships });
  }

  async function recordAuditEvent(
    tx: Parameters<Parameters<PostgresDb['transaction']>[0]>[0],
    input: {
      organizationId: string;
      actorUserId: string;
      targetMembershipId: string | null;
      action: string;
      outcome: 'success' | 'denied';
      reason: string;
    }
  ): Promise<void> {
    await tx.insert(schema.organizationAuditEvents).values({
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      targetMembershipId: input.targetMembershipId,
      action: input.action,
      outcome: input.outcome,
      reason: input.reason,
    });
  }

  return {
    async getMembershipForActor(
      actor: AuthenticatedMembershipActor,
      organizationId: string
    ): Promise<PostgresMembershipRecord> {
      await requireActiveActor(database, actor.id);
      if (!isUuid(organizationId)) {
        throw new NotFoundError('Organization membership not found');
      }
      const [membership] = await database
        .select()
        .from(schema.organizationMemberships)
        .where(
          and(
            eq(schema.organizationMemberships.organizationId, organizationId),
            eq(schema.organizationMemberships.userId, actor.id),
            eq(schema.organizationMemberships.status, 'active')
          )
        );
      if (!membership) {
        throw new NotFoundError('Organization membership not found');
      }
      return toMembershipRecord(membership);
    },

    async changeMemberRole(
      actor: AuthenticatedMembershipActor,
      organizationId: string,
      targetMembershipId: string,
      newRole: OrganizationMembershipRole,
      reason: string
    ): Promise<PostgresMembershipRecord> {
      if (!role(newRole)) {
        throw new ConflictError('Invalid organization membership role');
      }
      const normalizedReason = requireReason(reason);
      const action = 'membership.role_changed';

      const result = await database.transaction(
        async (tx): Promise<MembershipMutationResult> => {
          await requireActiveActor(tx, actor.id);
          const lockedMemberships = await lockOrganizationAndActiveMemberships(tx, organizationId);

          const actorMembership = lockedMemberships.find(
            (entry) => entry.membership.userId === actor.id
          )?.membership;
          if (!actorMembership) {
            return { error: new ForbiddenError() };
          }
          if (actorMembership.role !== 'Owner') {
            await recordAuditEvent(tx, {
              organizationId,
              actorUserId: actor.id,
              targetMembershipId: null,
              action,
              outcome: 'denied',
              reason: normalizedReason,
            });
            return { error: new ForbiddenError() };
          }

          const targetEntry = isUuid(targetMembershipId)
            ? lockedMemberships.find((entry) => entry.membership.id === targetMembershipId)
            : undefined;
          if (!targetEntry) {
            await recordAuditEvent(tx, {
              organizationId,
              actorUserId: actor.id,
              targetMembershipId: null,
              action,
              outcome: 'denied',
              reason: normalizedReason,
            });
            return { error: new NotFoundError('Organization membership not found') };
          }

          const target = targetEntry.membership;
          if (target.role === newRole) {
            return { error: new ConflictError('Membership already has the requested role') };
          }
          if (target.userId === actor.id && newRole === 'Owner') {
            await recordAuditEvent(tx, {
              organizationId,
              actorUserId: actor.id,
              targetMembershipId: target.id,
              action,
              outcome: 'denied',
              reason: normalizedReason,
            });
            return { error: new ForbiddenError() };
          }

          const eligibleActiveOwners = lockedMemberships.filter(
            (entry) => entry.membership.role === 'Owner' && entry.userIsActive
          ).length;
          if (
            target.role === 'Owner' &&
            newRole !== 'Owner' &&
            targetEntry.userIsActive &&
            eligibleActiveOwners <= 1
          ) {
            await recordAuditEvent(tx, {
              organizationId,
              actorUserId: actor.id,
              targetMembershipId: target.id,
              action,
              outcome: 'denied',
              reason: normalizedReason,
            });
            return { error: new ConflictError('The last eligible active Owner cannot be demoted') };
          }

          const [updated] = await tx
            .update(schema.organizationMemberships)
            .set({ role: newRole, updatedAt: new Date() })
            .where(
              and(
                eq(schema.organizationMemberships.organizationId, organizationId),
                eq(schema.organizationMemberships.id, target.id),
                eq(schema.organizationMemberships.status, 'active'),
                eq(schema.organizationMemberships.role, target.role)
              )
            )
            .returning();
          if (!updated) {
            return { error: new ConflictError('Membership changed during the operation') };
          }

          await recordAuditEvent(tx, {
            organizationId,
            actorUserId: actor.id,
            targetMembershipId: target.id,
            action,
            outcome: 'success',
            reason: normalizedReason,
          });
          return { membership: toMembershipRecord(updated) };
        }
      );

      if (result.error) {
        throw result.error;
      }
      if (!result.membership) {
        throw new Error('Membership role change completed without a result');
      }
      return result.membership;
    },

    async removeMember(
      actor: AuthenticatedMembershipActor,
      organizationId: string,
      targetMembershipId: string,
      reason: string
    ): Promise<PostgresMembershipRecord> {
      const normalizedReason = requireReason(reason);
      const action = 'membership.removed';

      const result = await database.transaction(
        async (tx): Promise<MembershipMutationResult> => {
          await requireActiveActor(tx, actor.id);
          const lockedMemberships = await lockOrganizationAndActiveMemberships(tx, organizationId);

          const actorMembership = lockedMemberships.find(
            (entry) => entry.membership.userId === actor.id
          )?.membership;
          if (!actorMembership) {
            return { error: new ForbiddenError() };
          }
          if (actorMembership.role !== 'Owner') {
            await recordAuditEvent(tx, {
              organizationId,
              actorUserId: actor.id,
              targetMembershipId: null,
              action,
              outcome: 'denied',
              reason: normalizedReason,
            });
            return { error: new ForbiddenError() };
          }

          const targetEntry = isUuid(targetMembershipId)
            ? lockedMemberships.find((entry) => entry.membership.id === targetMembershipId)
            : undefined;
          if (!targetEntry) {
            await recordAuditEvent(tx, {
              organizationId,
              actorUserId: actor.id,
              targetMembershipId: null,
              action,
              outcome: 'denied',
              reason: normalizedReason,
            });
            return { error: new NotFoundError('Organization membership not found') };
          }

          const target = targetEntry.membership;
          if (target.userId === actor.id) {
            await recordAuditEvent(tx, {
              organizationId,
              actorUserId: actor.id,
              targetMembershipId: target.id,
              action,
              outcome: 'denied',
              reason: normalizedReason,
            });
            return { error: new ForbiddenError() };
          }

          const eligibleActiveOwners = lockedMemberships.filter(
            (entry) => entry.membership.role === 'Owner' && entry.userIsActive
          ).length;
          if (
            target.role === 'Owner' &&
            targetEntry.userIsActive &&
            eligibleActiveOwners <= 1
          ) {
            await recordAuditEvent(tx, {
              organizationId,
              actorUserId: actor.id,
              targetMembershipId: target.id,
              action,
              outcome: 'denied',
              reason: normalizedReason,
            });
            return { error: new ConflictError('The last eligible active Owner cannot be removed') };
          }

          const now = new Date();
          const [updated] = await tx
            .update(schema.organizationMemberships)
            .set({ status: 'removed', endedAt: now, updatedAt: now })
            .where(
              and(
                eq(schema.organizationMemberships.organizationId, organizationId),
                eq(schema.organizationMemberships.id, target.id),
                eq(schema.organizationMemberships.status, 'active'),
                eq(schema.organizationMemberships.role, target.role)
              )
            )
            .returning();
          if (!updated) {
            return { error: new ConflictError('Membership changed during the operation') };
          }

          await recordAuditEvent(tx, {
            organizationId,
            actorUserId: actor.id,
            targetMembershipId: target.id,
            action,
            outcome: 'success',
            reason: normalizedReason,
          });
          return { membership: toMembershipRecord(updated) };
        }
      );

      if (result.error) {
        throw result.error;
      }
      if (!result.membership) {
        throw new Error('Membership removal completed without a result');
      }
      return result.membership;
    },
  };
}

export type PostgresOrganizationMembershipService = ReturnType<typeof createPostgresOrganizationMembershipService>;
