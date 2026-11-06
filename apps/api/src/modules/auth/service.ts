// TODO: Auth service
import type { db } from '../../db';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { NewUser, User } from '../../db/schema';
import { env } from '../../config/env';
import { ConflictError, UnauthorizedError, isSqliteConstraintError } from '../../utils/errors';
import * as repository from './repository';

type DbInstance = typeof db;

export async function registerUser(
  name: string,
  email: string,
  password: string,
  database?: DbInstance
): Promise<Omit<User, 'passwordHash'>> {
  const normalizedEmail = email.trim().toLowerCase();
  const existing = await repository.findByEmail(normalizedEmail, database);

  if (existing) {
    throw new ConflictError('A user with this email already exists');
  }

  const passwordHash = await bcrypt.hash(password, 12);

  let user: User;
  try {
    user = await repository.create(
      {
        name,
        email: normalizedEmail,
        passwordHash,
        role: 'user',
        isActive: process.env.NODE_ENV === "production" ? 0 : 1,
      } satisfies NewUser,
      database
    );
  } catch (error) {
    if (
      isSqliteConstraintError(error) &&
      error instanceof Error &&
      /UNIQUE constraint failed:\s*users\.email$/i.test(error.message)
    ) {
      throw new ConflictError('A user with this email already exists');
    }
    throw error;
  }

  const { passwordHash: _, ...safeUser } = user;
  return safeUser;
}

export async function loginUser(
  email: string,
  password: string,
  database?: DbInstance
): Promise<{ token: string; user: Omit<User, 'passwordHash' | 'isActive'> }> {
  const user = await repository.findByEmail(email.trim().toLowerCase(), database);

  if (!user || user.isActive !== 1) {
    throw new UnauthorizedError('Invalid email or password');
  }

  const validPassword = await bcrypt.compare(password, user.passwordHash);

  if (!validPassword) {
    throw new UnauthorizedError('Invalid email or password');
  }

  const token = jwt.sign(
    {
      sub: user.id,
      role: user.role,
      email: user.email,
    },
    env.JWT_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'],
    }
  );

  const { passwordHash: _, isActive: __, ...safeUser } = user;

  return {
    token,
    user: safeUser,
  };
}
