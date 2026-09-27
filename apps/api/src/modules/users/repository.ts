// TODO: Users repository
import { eq } from 'drizzle-orm';
import { db } from '../../db';
import { users, type NewUser, type User } from '../../db/schema';

export async function findAll(): Promise<User[]> {
  return db.select().from(users);
}

export async function findById(id: string): Promise<User | undefined> {
  const [user] = await db.select().from(users).where(eq(users.id, id));
  return user;
}

export async function update(id: string, data: Partial<NewUser>): Promise<User | undefined> {
  const [user] = await db.update(users).set(data).where(eq(users.id, id)).returning();

  return user;
}

export async function deleteUser(id: string): Promise<User | undefined> {
  const [user] = await db.delete(users).where(eq(users.id, id)).returning();
  return user;
}

export { deleteUser as delete };
