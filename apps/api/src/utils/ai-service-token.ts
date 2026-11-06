import jwt from 'jsonwebtoken';
import { resolveAiServiceSecret } from '../config/ai-service-secret';
import { env } from '../config/env';

export const AI_SERVICE_TOKEN_TTL_SECONDS = 60;

/** Signs a service credential only from the already verified Express tenant context. */
export function createAiServiceToken(organizationId: string): string {
  let secret: string | undefined;
  try {
    secret = resolveAiServiceSecret(
      process.env.AI_SERVICE_JWT_SECRET,
      process.env.AI_SERVICE_JWT_SECRET_FILE
    );
  } catch {
    throw new Error('AI service authentication is not configured');
  }
  const issuer = process.env.AI_SERVICE_JWT_ISSUER || env.AI_SERVICE_JWT_ISSUER;
  const audience = process.env.AI_SERVICE_JWT_AUDIENCE || env.AI_SERVICE_JWT_AUDIENCE;
  if (!secret) {
    throw new Error('AI service authentication is not configured');
  }
  if (secret === env.JWT_SECRET) {
    throw new Error('AI service authentication is not configured');
  }
  if (typeof organizationId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(organizationId)) {
    throw new Error('AI service organization context is invalid');
  }

  return jwt.sign(
    { organization_id: organizationId },
    secret,
    {
      algorithm: 'HS256',
      subject: 'inventix-api',
      issuer,
      audience,
      expiresIn: AI_SERVICE_TOKEN_TTL_SECONDS,
    }
  );
}
