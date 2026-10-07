// TODO: Auth service
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { NewUser, User } from '../../db/schema';
import { env } from '../../config/env';
import { ConflictError, NotFoundError } from '../../utils/errors';
import * as repository from './repository';

export async function registerUser(
  name: string,
  email: string,
  password: string
): Promise<Omit<User, 'passwordHash'>> {
  const existing = await repository.findByEmail(email);

  if (existing) {
    throw new ConflictError('A user with this email already exists');
  }

  const passwordHash = await bcrypt.hash(password, 12);

  const user = await repository.create({
    name,
    email,
    passwordHash,
    role: 'staff',
  } satisfies NewUser);

  const { passwordHash: _, ...safeUser } = user;
  return safeUser;
}

export async function loginUser(
  email: string,
  password: string
): Promise<{ token: string; user: Omit<User, 'passwordHash'> }> {
  const user = await repository.findByEmail(email);

  if (!user) {
    throw new NotFoundError('Invalid email or password');
  }

  const validPassword = await bcrypt.compare(password, user.passwordHash);

  if (!validPassword) {
    throw new NotFoundError('Invalid email or password');
  }

  const token = jwt.sign(
    {
      sub: user.id,
      role: user.role,
      email: user.email,
    },
    env.JWT_SECRET,
    { expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'] }
  );

  const { passwordHash: _, ...safeUser } = user;

  return {
    token,
    user: safeUser,
  };
}
