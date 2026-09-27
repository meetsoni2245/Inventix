// TODO: Users service
import type { User } from '../../db/schema';
import { NotFoundError } from '../../utils/errors';
import * as repository from './repository';

export async function getUsers(): Promise<Omit<User, 'passwordHash'>[]> {
  const users = await repository.findAll();

  return users.map(({ passwordHash: _, ...user }) => user);
}

export async function getUserById(id: string): Promise<Omit<User, 'passwordHash'>> {
  const user = await repository.findById(id);

  if (!user) {
    throw new NotFoundError(`User with ID '${id}' not found`);
  }

  const { passwordHash: _, ...safeUser } = user;
  return safeUser;
}

export async function updateUser(
  id: string,
  data: Partial<Pick<User, 'name' | 'role'>>
): Promise<Omit<User, 'passwordHash'>> {
  const existing = await repository.findById(id);

  if (!existing) {
    throw new NotFoundError(`User with ID '${id}' not found`);
  }

  const user = await repository.update(id, data);

  if (!user) {
    throw new NotFoundError(`User with ID '${id}' not found`);
  }

  const { passwordHash: _, ...safeUser } = user;
  return safeUser;
}

export async function deleteUser(id: string): Promise<Omit<User, 'passwordHash'>> {
  const existing = await repository.findById(id);

  if (!existing) {
    throw new NotFoundError(`User with ID '${id}' not found`);
  }

  const user = await repository.delete(id);

  if (!user) {
    throw new NotFoundError(`User with ID '${id}' not found`);
  }

  const { passwordHash: _, ...safeUser } = user;
  return safeUser;
}
