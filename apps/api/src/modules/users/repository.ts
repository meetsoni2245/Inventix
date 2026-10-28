// TODO: Users repository
import { and, eq, ne } from 'drizzle-orm';
import { db } from '../../db';
import { users, type NewUser, type User } from '../../db/schema';
import type { UserRole } from './roles';

export async function findAll(): Promise<User[]> {
  return db.select().from(users);
}

export async function findById(id: string): Promise<User | undefined> {
  const [user] = await db.select().from(users).where(eq(users.id, id));
  return user;
}

export async function update(
  id: string,
  data: Partial<Pick<NewUser, 'name'>>
): Promise<User | undefined> {
  const [user] = await db.update(users).set(data).where(eq(users.id, id)).returning();

  return user;
}

export async function setRole(
  id: string,
  role: Extract<UserRole, 'admin'>
): Promise<User | undefined> {
  const [user] = await db
    .update(users)
    .set({ role, updatedAt: new Date().toISOString() })
    .where(eq(users.id, id))
    .returning();
  return user;
}

export async function deleteUser(id: string): Promise<User | undefined> {
  const [user] = await db
    .delete(users)
    .where(and(eq(users.id, id), ne(users.role, 'admin')))
    .returning();
  return user;
}

export { deleteUser as delete };
