export type DatabaseDriver = 'sqlite' | 'postgres';

export function getDatabaseDriver(databaseUrl: string | undefined): DatabaseDriver {
  const value = databaseUrl?.trim();
  if (!value || value === ':memory:' || /^[a-z]:[\\/]/i.test(value) || !/^[a-z][a-z\d+.-]*:/i.test(value)) {
    return 'sqlite';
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

  throw new Error('Unsupported DATABASE_URL scheme');
}
