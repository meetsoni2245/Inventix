import type { Pool } from 'pg';

export const POSTGRES_TEST_DATABASE_NAME = 'inventix_test';
export const POSTGRES_TEST_ROLE_NAME = 'inventix_test_user';
export const POSTGRES_TEST_DATABASE_URL_ENV = 'INVENTIX_TEST_DATABASE_URL';

/**
 * Resolve the dedicated PostgreSQL test URL without falling back to DATABASE_URL.
 * A missing or unsafe URL must fail closed before a pool can be opened.
 */
export function resolvePostgresTestDatabaseUrl(
  value: string | undefined = process.env[POSTGRES_TEST_DATABASE_URL_ENV]
): string {
  if (!value?.trim()) {
    throw new Error(
      `${POSTGRES_TEST_DATABASE_URL_ENV} is required. Set it to the dedicated ${POSTGRES_TEST_DATABASE_NAME} database.`
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error(`${POSTGRES_TEST_DATABASE_URL_ENV} must be a valid PostgreSQL connection URL.`);
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(`${POSTGRES_TEST_DATABASE_URL_ENV} must use the PostgreSQL protocol.`);
  }

  if (!parsed.hostname) {
    throw new Error(`${POSTGRES_TEST_DATABASE_URL_ENV} must include a database host.`);
  }

  let databaseName: string;
  let roleName: string;
  try {
    databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
    roleName = decodeURIComponent(parsed.username);
  } catch {
    throw new Error(`${POSTGRES_TEST_DATABASE_URL_ENV} contains invalid URL encoding.`);
  }

  if (databaseName !== POSTGRES_TEST_DATABASE_NAME) {
    throw new Error(
      `PostgreSQL test safety: database must be exactly "${POSTGRES_TEST_DATABASE_NAME}"; received "${databaseName || '(empty)'}".`
    );
  }

  if (roleName !== POSTGRES_TEST_ROLE_NAME) {
    throw new Error(
      `PostgreSQL test safety: connect only as the restricted role "${POSTGRES_TEST_ROLE_NAME}".`
    );
  }

  return value.trim();
}

/** Verify the server-side identity too; URL validation alone is not sufficient. */
export async function assertPostgresTestDatabaseIdentity(pool: Pick<Pool, 'query'>): Promise<void> {
  const result = await pool.query<{
    database_name: string;
    role_name: string;
    is_superuser: boolean;
    can_create_database: boolean;
    can_create_role: boolean;
    can_replicate: boolean;
    can_bypass_rls: boolean;
    has_privileged_role_membership: boolean;
  }>(`
    SELECT
      current_database() AS database_name,
      current_user AS role_name,
      role.rolsuper AS is_superuser,
      role.rolcreatedb AS can_create_database,
      role.rolcreaterole AS can_create_role,
      role.rolreplication AS can_replicate,
      role.rolbypassrls AS can_bypass_rls,
      COALESCE((
        SELECT bool_or(
          inherited.rolsuper OR inherited.rolcreatedb OR inherited.rolcreaterole
          OR inherited.rolreplication OR inherited.rolbypassrls
        )
        FROM pg_roles AS inherited
        WHERE inherited.rolname <> current_user
          AND pg_has_role(current_user, inherited.rolname, 'MEMBER')
      ), false) AS has_privileged_role_membership
    FROM pg_roles AS role
    WHERE role.rolname = current_user
  `);

  const identity = result.rows[0];
  if (!identity) {
    throw new Error('PostgreSQL test safety: could not verify the connected database role.');
  }

  if (
    identity.database_name !== POSTGRES_TEST_DATABASE_NAME ||
    identity.role_name !== POSTGRES_TEST_ROLE_NAME
  ) {
    throw new Error(
      `PostgreSQL test safety: connected to database "${identity.database_name}" as role "${identity.role_name}"; expected "${POSTGRES_TEST_DATABASE_NAME}" as "${POSTGRES_TEST_ROLE_NAME}".`
    );
  }

  if (
    identity.is_superuser ||
    identity.can_create_database ||
    identity.can_create_role ||
    identity.can_replicate ||
    identity.can_bypass_rls ||
    identity.has_privileged_role_membership
  ) {
    throw new Error(
      `PostgreSQL test safety: role "${POSTGRES_TEST_ROLE_NAME}" must not have superuser, database-creation, role-creation, replication, or row-level-security-bypass privileges, directly or through role membership.`
    );
  }
}
