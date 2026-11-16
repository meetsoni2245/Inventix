import bcrypt from 'bcryptjs';
import { eq, sql } from 'drizzle-orm';
import { db } from '../db/postgres';
import { env } from '../config/env';
import { users } from '../db/schema.pg';

/** Create the configured demonstration administrator once without resetting an existing account. */
export async function bootstrapAdmin(): Promise<void> {
  const email = env.BOOTSTRAP_ADMIN_EMAIL?.toLowerCase();
  const password = env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!email || !password) return;

  const [existing] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`);
  if (existing) {
    if (existing.role !== 'admin' || !existing.isActive) {
      throw new Error('Configured bootstrap administrator already exists but is not an active administrator');
    }
    return;
  }

  const [created] = await db.insert(users).values({
    name: 'Administrator',
    email,
    passwordHash: await bcrypt.hash(password, 12),
    role: 'admin',
    isActive: true,
  }).onConflictDoNothing({ target: users.email }).returning({ id: users.id });

  // A simultaneous first start may have inserted the same email. Confirm the
  // winning row rather than changing credentials or role on an existing user.
  if (!created) {
    const [raced] = await db.select({ role: users.role, isActive: users.isActive }).from(users).where(eq(users.email, email));
    if (!raced || raced.role !== 'admin' || !raced.isActive) {
      throw new Error('Concurrent administrator bootstrap found a non-administrator account');
    }
    return;
  }
  console.info('Bootstrap administrator created.');
}
