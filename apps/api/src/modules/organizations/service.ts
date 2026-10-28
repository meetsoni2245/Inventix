import type Database from 'better-sqlite3';
import { ORGANIZATION_MEMBERSHIP_ROLES, type OrganizationMembershipRole } from '../../db/schema';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from '../../utils/errors';
import * as repository from './repository';

export interface AuthenticatedMembershipActor {
  readonly id: string;
}

function isMembershipRole(value: string): value is OrganizationMembershipRole {
  return ORGANIZATION_MEMBERSHIP_ROLES.some((role) => role === value);
}

function requireReason(reason: string): string {
  const normalizedReason = reason.trim();
  if (!normalizedReason) {
    throw new ConflictError('A reason is required for this membership change');
  }
  return normalizedReason;
}

function requireActiveActor(database: Database.Database, actorId: string): void {
  if (repository.findAccountEligibility(database, actorId) !== true) {
    throw new UnauthorizedError('Authentication required');
  }
}

function requireActiveOrganization(database: Database.Database, organizationId: string): void {
  const organization = repository.findOrganization(database, organizationId);
  if (!organization) {
    throw new NotFoundError('Organization not found');
  }
  if (organization.status !== 'active') {
    throw new ForbiddenError();
  }
}

function requireOwnerMembership(
  database: Database.Database,
  organizationId: string,
  actorId: string
): repository.MembershipRecord {
  const membership = repository.findActiveMembershipForUser(database, organizationId, actorId);
  if (!membership || membership.role !== 'Owner') {
    throw new ForbiddenError();
  }
  return membership;
}

export function createOrganizationMembershipService(database: Database.Database) {
  return {
    getMembershipForActor(
      actor: AuthenticatedMembershipActor,
      organizationId: string
    ): repository.MembershipRecord {
      requireActiveActor(database, actor.id);
      const membership = repository.findActiveMembershipForUser(database, organizationId, actor.id);
      if (!membership) {
        throw new NotFoundError('Organization membership not found');
      }
      return membership;
    },

    changeMemberRole(
      actor: AuthenticatedMembershipActor,
      organizationId: string,
      targetMembershipId: string,
      newRole: OrganizationMembershipRole,
      reason: string
    ): repository.MembershipRecord {
      if (!isMembershipRole(newRole)) {
        throw new ConflictError('Invalid organization membership role');
      }
      const normalizedReason = requireReason(reason);
      const action = 'membership.role_changed';
      const result = database
        .transaction((): { membership?: repository.MembershipRecord; error?: Error } => {
          requireActiveActor(database, actor.id);
          requireActiveOrganization(database, organizationId);
          const actorMembership = repository.findActiveMembershipForUser(
            database,
            organizationId,
            actor.id
          );
          if (!actorMembership) {
            return { error: new ForbiddenError() };
          }
          if (actorMembership.role !== 'Owner') {
            repository.insertMembershipAuditEvent(database, {
              organizationId,
              actorUserId: actor.id,
              targetMembershipId: null,
              action,
              outcome: 'denied',
              reason: normalizedReason,
            });
            return { error: new ForbiddenError() };
          }
          const target = repository.findActiveMembershipById(
            database,
            organizationId,
            targetMembershipId
          );
          if (!target) {
            repository.insertMembershipAuditEvent(database, {
              organizationId,
              actorUserId: actor.id,
              targetMembershipId: null,
              action,
              outcome: 'denied',
              reason: normalizedReason,
            });
            return { error: new NotFoundError('Organization membership not found') };
          }
          if (target.role === newRole) {
            return { error: new ConflictError('Membership already has the requested role') };
          }
          if (target.userId === actor.id && newRole === 'Owner') {
            repository.insertMembershipAuditEvent(database, {
              organizationId,
              actorUserId: actor.id,
              targetMembershipId: target.id,
              action,
              outcome: 'denied',
              reason: normalizedReason,
            });
            return { error: new ForbiddenError() };
          }
          if (
            target.role === 'Owner' &&
            newRole !== 'Owner' &&
            repository.findAccountEligibility(database, target.userId) === true &&
            repository.countEligibleActiveOwners(database, organizationId) <= 1
          ) {
            repository.insertMembershipAuditEvent(database, {
              organizationId,
              actorUserId: actor.id,
              targetMembershipId: target.id,
              action,
              outcome: 'denied',
              reason: normalizedReason,
            });
            return { error: new ConflictError('The last eligible active Owner cannot be demoted') };
          }
          if (
            !repository.updateMembershipRole(
              database,
              organizationId,
              target.id,
              target.role,
              newRole
            )
          ) {
            return { error: new ConflictError('Membership changed during the operation') };
          }
          repository.insertMembershipAuditEvent(database, {
            organizationId,
            actorUserId: actor.id,
            targetMembershipId: target.id,
            action,
            outcome: 'success',
            reason: normalizedReason,
          });
          const membership = repository.reloadMembership(database, organizationId, target.id);
          if (!membership) {
            throw new Error('Updated membership could not be reloaded');
          }
          return { membership };
        })
        .immediate();

      if (result.error) {
        throw result.error;
      }
      if (!result.membership) {
        throw new Error('Membership role change completed without a result');
      }
      return result.membership;
    },

    removeMember(
      actor: AuthenticatedMembershipActor,
      organizationId: string,
      targetMembershipId: string,
      reason: string
    ): repository.MembershipRecord {
      const normalizedReason = requireReason(reason);
      const action = 'membership.removed';
      const result = database
        .transaction((): { membership?: repository.MembershipRecord; error?: Error } => {
          requireActiveActor(database, actor.id);
          requireActiveOrganization(database, organizationId);
          const actorMembership = repository.findActiveMembershipForUser(
            database,
            organizationId,
            actor.id
          );
          if (!actorMembership) {
            return { error: new ForbiddenError() };
          }
          if (actorMembership.role !== 'Owner') {
            repository.insertMembershipAuditEvent(database, {
              organizationId,
              actorUserId: actor.id,
              targetMembershipId: null,
              action,
              outcome: 'denied',
              reason: normalizedReason,
            });
            return { error: new ForbiddenError() };
          }
          const target = repository.findActiveMembershipById(
            database,
            organizationId,
            targetMembershipId
          );
          if (!target) {
            repository.insertMembershipAuditEvent(database, {
              organizationId,
              actorUserId: actor.id,
              targetMembershipId: null,
              action,
              outcome: 'denied',
              reason: normalizedReason,
            });
            return { error: new NotFoundError('Organization membership not found') };
          }
          if (target.userId === actor.id) {
            repository.insertMembershipAuditEvent(database, {
              organizationId,
              actorUserId: actor.id,
              targetMembershipId: target.id,
              action,
              outcome: 'denied',
              reason: normalizedReason,
            });
            return { error: new ForbiddenError() };
          }
          if (
            target.role === 'Owner' &&
            repository.findAccountEligibility(database, target.userId) === true &&
            repository.countEligibleActiveOwners(database, organizationId) <= 1
          ) {
            repository.insertMembershipAuditEvent(database, {
              organizationId,
              actorUserId: actor.id,
              targetMembershipId: target.id,
              action,
              outcome: 'denied',
              reason: normalizedReason,
            });
            return { error: new ConflictError('The last eligible active Owner cannot be removed') };
          }
          if (
            !repository.removeActiveMembership(database, organizationId, target.id, target.role)
          ) {
            return { error: new ConflictError('Membership changed during the operation') };
          }
          repository.insertMembershipAuditEvent(database, {
            organizationId,
            actorUserId: actor.id,
            targetMembershipId: target.id,
            action,
            outcome: 'success',
            reason: normalizedReason,
          });
          const membership = repository.reloadMembership(database, organizationId, target.id);
          if (!membership) {
            throw new Error('Removed membership could not be reloaded');
          }
          return { membership };
        })
        .immediate();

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
