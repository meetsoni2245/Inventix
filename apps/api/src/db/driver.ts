export type DatabaseDriver = 'sqlite' | 'postgres';

export interface CloudSqlConnectionInput {
  host?: string;
  database?: string;
  user?: string;
  password?: string;
}

export function hasCompleteCloudSqlConfig(cloudSql?: CloudSqlConnectionInput): boolean {
  if (!cloudSql) {
    return false;
  }
  return Boolean(
    cloudSql.host?.trim() &&
    cloudSql.database?.trim() &&
    cloudSql.user?.trim() &&
    cloudSql.password?.trim()
  );
}

export function getDatabaseDriver(
  databaseUrl: string | undefined,
  cloudSql?: CloudSqlConnectionInput
): DatabaseDriver {
  if (hasCompleteCloudSqlConfig(cloudSql)) {
    return 'postgres';
  }

  const value = databaseUrl?.trim();
  if (!value) {
    throw new Error(
      'PostgreSQL configuration is required: set SQL_HOST, SQL_DB_NAME, SQL_USER, and SQL_PASSWORD, or provide a PostgreSQL DATABASE_URL.'
    );
  }

  if (/^postgres(?:ql)?:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      if (!parsed.hostname) throw new Error('missing host');
      return 'postgres';
    } catch {
      throw new Error('Invalid PostgreSQL DATABASE_URL');
    }
  }

  throw new Error('Unsupported DATABASE_URL scheme; only PostgreSQL is supported');
}
