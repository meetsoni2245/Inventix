import type { UserRole } from './roles';

export type UserActor = {
  id: string;
  role: UserRole;
};

export function canReadUser(actor: UserActor, targetUserId: string): boolean {
  return actor.role === 'admin' || actor.id === targetUserId;
}

export function canUpdateUser(actor: UserActor, targetUserId: string): boolean {
  return actor.role === 'admin' || actor.id === targetUserId;
}

export function canDeleteUser(actor: UserActor, targetUserId: string): boolean {
  return actor.role === 'admin' && actor.id !== targetUserId;
}
