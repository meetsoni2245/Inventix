// TODO: Auth repository
import { eq, sql } from 'drizzle-orm';
import type { db } from '../../db';
import { users, type NewUser, type User } from '../../db/schema';

type DbInstance = typeof db;

export async function findById(
  id: string,
  database?: DbInstance
): Promise<User | undefined> {
  const target = database ?? (await import('../../db/index.js')).db;
  const [user] = await target.select().from(users).where(eq(users.id, id));
  return user;
}

export async function findByEmail(
  email: string,
  database?: DbInstance
): Promise<User | undefined> {
  const target = database ?? (await import('../../db/index.js')).db;
  const [user] = await target
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = ${email.toLowerCase()}`);
  return user;
}

export async function findAllByEmail(
  email: string,
  database?: DbInstance
): Promise<User[]> {
  const target = database ?? (await import('../../db/index.js')).db;
  return target
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = ${email.trim().toLowerCase()}`);
}

export async function create(
  data: NewUser,
  database?: DbInstance
): Promise<User> {
  const target = database ?? (await import('../../db/index.js')).db;
  const [user] = await target.insert(users).values(data).returning();
  return user;
}
