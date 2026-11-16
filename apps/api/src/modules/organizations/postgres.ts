import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../db/postgres';
import * as schema from '../../db/schema.pg';
import type { PostgresDb } from '../auth/postgres';
import { ConflictError, UnauthorizedError } from '../../utils/errors';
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

function role(value: string): OrganizationMembershipRole | undefined {
  return value === 'Owner' || value === 'Manager' || value === 'Staff' ? value : undefined;
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export async function findById(id: string, database: PostgresDb = db) {
  const [organization] = await database.select().from(schema.organizations).where(eq(schema.organizations.id, id));
  return organization;
}

export async function findActiveOrganizationAccess(
  organizationId: string,
  userId: string,
  database: PostgresDb = db
): Promise<OrganizationAccessContext | undefined> {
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
      const [actor] = await database.select({ isActive: schema.users.isActive }).from(schema.users).where(eq(schema.users.id, actorId));
      if (!actor?.isActive) throw new UnauthorizedError('Authentication required');
      return findActiveOrganizationsForUser(actorId, database);
    },
    async create(actorId: string, input: unknown): Promise<CreatedOrganization> {
      const { name } = createOrganizationSchema.parse(input);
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
