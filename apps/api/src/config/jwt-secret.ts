const DEVELOPMENT_JWT_SECRET = 'inventix-development-secret-change-me-32chars';
const MINIMUM_JWT_SECRET_LENGTH = 32;

export function resolveJwtSecret(nodeEnv: string, configuredSecret?: string): string {
  if (configuredSecret !== undefined) {
    if (configuredSecret.length < MINIMUM_JWT_SECRET_LENGTH) {
      throw new Error('JWT_SECRET must be at least 32 characters');
    }
    if (nodeEnv === 'production' && configuredSecret === DEVELOPMENT_JWT_SECRET) {
      throw new Error('JWT_SECRET must not use the development secret in production');
    }
    return configuredSecret;
  }

  if (nodeEnv === 'production') {
    throw new Error('JWT_SECRET must be configured with at least 32 characters in production');
  }

  return DEVELOPMENT_JWT_SECRET;
}
