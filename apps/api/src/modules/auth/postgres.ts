import { eq, sql } from 'drizzle-orm';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { db } from '../../db/postgres';
import * as schema from '../../db/schema.pg';
import { env } from '../../config/env';
import { ConflictError, UnauthorizedError } from '../../utils/errors';

export type PostgresDb = NodePgDatabase<typeof schema>;
export type PostgresUser = typeof schema.users.$inferSelect;
export type NewPostgresUser = typeof schema.users.$inferInsert;

export async function findById(id: string, database: PostgresDb = db): Promise<PostgresUser | undefined> {
  const [user] = await database.select().from(schema.users).where(eq(schema.users.id, id));
  return user;
}

export async function findByEmail(
  email: string,
  database: PostgresDb = db
): Promise<PostgresUser | undefined> {
  const [user] = await database
    .select()
    .from(schema.users)
    .where(sql`lower(${schema.users.email}) = ${email.toLowerCase()}`);
  return user;
}

export async function create(
  data: NewPostgresUser,
  database: PostgresDb = db
): Promise<PostgresUser> {
  const [user] = await database.insert(schema.users).values(data).returning();
  if (!user) throw new Error('Created user could not be reloaded');
  return user;
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

export async function registerUser(
  name: string,
  email: string,
  password: string,
  database: PostgresDb = db
): Promise<Omit<PostgresUser, 'passwordHash' | 'isActive'>> {
  const normalizedEmail = email.trim().toLowerCase();
  if (await findByEmail(normalizedEmail, database)) {
    throw new ConflictError('A user with this email already exists');
  }

  const passwordHash = await bcrypt.hash(password, 12);
  let user: PostgresUser;
  try {
    user = await create({
      name,
      email: normalizedEmail,
      passwordHash,
      role: 'user',
      isActive: process.env.NODE_ENV !== 'production',
    }, database);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError('A user with this email already exists');
    }
    throw error;
  }

  const { passwordHash: _, isActive: __, ...safeUser } = user;
  return safeUser;
}

export async function loginUser(
  email: string,
  password: string,
  database: PostgresDb = db
): Promise<{ token: string; user: Omit<PostgresUser, 'passwordHash' | 'isActive'> }> {
  const user = await findByEmail(email.trim().toLowerCase(), database);
  if (!user || !user.isActive || !(await bcrypt.compare(password, user.passwordHash))) {
    throw new UnauthorizedError('Invalid email or password');
  }

  const token = jwt.sign(
    { sub: user.id, role: user.role, email: user.email },
    env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'] }
  );
  const { passwordHash: _, isActive: __, ...safeUser } = user;
  return { token, user: safeUser };
}
