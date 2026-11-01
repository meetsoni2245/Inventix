import { z } from 'zod';
import type Database from 'better-sqlite3';
import { ConflictError, UnauthorizedError } from '../../utils/errors';
import * as repository from './repository';

const createOrganizationSchema = z.object({
  name: z.string().trim().min(1).max(120),
});

export type CreatedOrganization = {
  id: string;
  name: string;
  status: 'active';
  createdAt: string;
  updatedAt: string;
  membership: {
    id: string;
    userId: string;
    role: 'Owner';
    status: 'active';
  };
};

export function createOrganizationOnboardingService(database: Database.Database) {
  const create = database.transaction((actorId: string, input: unknown): CreatedOrganization => {
    const { name } = createOrganizationSchema.parse(input);
    const actor = database
      .prepare('SELECT is_active AS isActive FROM users WHERE id = ?')
      .get(actorId) as { isActive: number } | undefined;
    if (!actor || actor.isActive !== 1) {
      throw new UnauthorizedError('An active account is required to create an organization');
    }

    const organizationId = crypto.randomUUID();
    const membershipId = crypto.randomUUID();
    database
      .prepare('INSERT INTO organizations (id, name) VALUES (?, ?)')
      .run(organizationId, name);
    database
      .prepare(
        `INSERT INTO organization_memberships
         (id, organization_id, user_id, role, status)
         VALUES (?, ?, ?, 'Owner', 'active')`
      )
      .run(membershipId, organizationId, actorId);
    database
      .prepare(
        `INSERT INTO organization_audit_events
         (id, organization_id, actor_user_id, action, outcome, reason)
         VALUES (?, ?, ?, 'organization.created', 'success', ?)`
      )
      .run(
        crypto.randomUUID(),
        organizationId,
        actorId,
        'Organization created by its initial Owner'
      );

    const organization = database
      .prepare(
        `SELECT id, name, status, created_at AS createdAt, updated_at AS updatedAt
         FROM organizations WHERE id = ?`
      )
      .get(organizationId) as Omit<CreatedOrganization, 'membership'> | undefined;
    if (!organization) {
      throw new Error('Created organization could not be reloaded');
    }

    return {
      ...organization,
      membership: {
        id: membershipId,
        userId: actorId,
        role: 'Owner',
        status: 'active',
      },
    };
  });

  return {
    listForActor(actorId: string): repository.ActiveOrganizationMembership[] {
      if (repository.findAccountEligibility(database, actorId) !== true) {
        throw new UnauthorizedError('Authentication required');
      }
      return repository.findActiveOrganizationsForUser(database, actorId);
    },

    create(actorId: string, input: unknown): CreatedOrganization {
      try {
        return create.immediate(actorId, input);
      } catch (error) {
        if (error instanceof Error && error.message.includes('UNIQUE constraint failed')) {
          throw new ConflictError('Organization could not be created due to a database conflict');
        }
        throw error;
      }
    },
  };
}
