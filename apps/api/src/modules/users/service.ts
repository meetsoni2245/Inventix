// TODO: Users service
import type { User } from '../../db/schema';
import { ConflictError, NotFoundError } from '../../utils/errors';
import * as repository from './repository';

type PublicUser = Omit<User, 'passwordHash' | 'isActive'>;

export async function getUsers(): Promise<PublicUser[]> {
  const users = await repository.findAll();

  return users.map(({ passwordHash: _, isActive: __, ...user }) => user);
}

export async function getUserById(id: string): Promise<PublicUser> {
  const user = await repository.findById(id);

  if (!user) {
    throw new NotFoundError(`User with ID '${id}' not found`);
  }

  const { passwordHash: _, isActive: __, ...safeUser } = user;
  return safeUser;
}

export async function updateUser(
  id: string,
  data: Partial<Pick<User, 'name'>>
): Promise<PublicUser> {
  const existing = await repository.findById(id);

  if (!existing) {
    throw new NotFoundError(`User with ID '${id}' not found`);
  }

  const user = await repository.update(id, data);

  if (!user) {
    throw new NotFoundError(`User with ID '${id}' not found`);
  }

  const { passwordHash: _, isActive: __, ...safeUser } = user;
  return safeUser;
}

export async function deleteUser(id: string): Promise<PublicUser> {
  const existing = await repository.findById(id);

  if (!existing) {
    throw new NotFoundError(`User with ID '${id}' not found`);
  }

  if (existing.role === 'admin') {
    throw new ConflictError('Administrator accounts cannot be deleted through this operation');
  }

  const user = await repository.delete(id);

  if (!user) {
    const current = await repository.findById(id);
    if (current?.role === 'admin') {
      throw new ConflictError('Administrator accounts cannot be deleted through this operation');
    }
    throw new NotFoundError(`User with ID '${id}' not found`);
  }

  const { passwordHash: _, isActive: __, ...safeUser } = user;
  return safeUser;
}
