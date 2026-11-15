import { and, eq, ne } from 'drizzle-orm';
import { db } from '../../db/postgres';
import * as schema from '../../db/schema.pg';
import type { PostgresDb } from '../auth/postgres';
import type { UserRole } from './roles';
import { ConflictError, NotFoundError } from '../../utils/errors';

export type PostgresUser = typeof schema.users.$inferSelect;
export type PublicPostgresUser = Omit<PostgresUser, 'passwordHash' | 'isActive'>;

export async function findAll(database: PostgresDb = db): Promise<PostgresUser[]> {
  return database.select().from(schema.users);
}

export async function findById(id: string, database: PostgresDb = db): Promise<PostgresUser | undefined> {
  const [user] = await database.select().from(schema.users).where(eq(schema.users.id, id));
  return user;
}

export async function update(
  id: string,
  data: Partial<Pick<typeof schema.users.$inferInsert, 'name'>>,
  database: PostgresDb = db
): Promise<PostgresUser | undefined> {
  const [user] = await database.update(schema.users).set(data).where(eq(schema.users.id, id)).returning();
  return user;
}

export async function deleteUser(id: string, database: PostgresDb = db): Promise<PostgresUser | undefined> {
  const [user] = await database
    .delete(schema.users)
    .where(and(eq(schema.users.id, id), ne(schema.users.role, 'admin')))
    .returning();
  return user;
}

export async function getUsers(database: PostgresDb = db): Promise<PublicPostgresUser[]> {
  return (await findAll(database)).map(({ passwordHash: _, isActive: __, ...user }) => user);
}

export async function getUserById(id: string, database: PostgresDb = db): Promise<PublicPostgresUser> {
  const user = await findById(id, database);
  if (!user) throw new NotFoundError(`User with ID '${id}' not found`);
  const { passwordHash: _, isActive: __, ...safeUser } = user;
  return safeUser;
}

export async function updateUser(
  id: string,
  data: Partial<Pick<typeof schema.users.$inferInsert, 'name'>>,
  database: PostgresDb = db
): Promise<PublicPostgresUser> {
  if (!(await findById(id, database))) throw new NotFoundError(`User with ID '${id}' not found`);
  const user = await update(id, data, database);
  if (!user) throw new NotFoundError(`User with ID '${id}' not found`);
  const { passwordHash: _, isActive: __, ...safeUser } = user;
  return safeUser;
}

export async function deletePublicUser(id: string, database: PostgresDb = db): Promise<PublicPostgresUser> {
  const existing = await findById(id, database);
  if (!existing) throw new NotFoundError(`User with ID '${id}' not found`);
  if (existing.role === 'admin') {
    throw new ConflictError('Administrator accounts cannot be deleted through this operation');
  }
  const user = await deleteUser(id, database);
  if (!user) throw new NotFoundError(`User with ID '${id}' not found`);
  const { passwordHash: _, isActive: __, ...safeUser } = user;
  return safeUser;
}
