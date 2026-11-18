import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  POSTGRES_TEST_DATABASE_NAME,
  POSTGRES_TEST_ROLE_NAME,
  POSTGRES_TEST_DATABASE_URL_ENV,
  assertPostgresTestDatabaseIdentity,
  resolvePostgresTestDatabaseUrl,
} from './pg-test-guard';

const validUrl = `postgresql://${POSTGRES_TEST_ROLE_NAME}:test-password@127.0.0.1:5433/${POSTGRES_TEST_DATABASE_NAME}`;

describe('PostgreSQL test database guard', () => {
  it('requires an explicit test-only connection URL', () => {
    const previous = process.env[POSTGRES_TEST_DATABASE_URL_ENV];
    delete process.env[POSTGRES_TEST_DATABASE_URL_ENV];
    try {
      assert.throws(
        () => resolvePostgresTestDatabaseUrl(),
        /INVENTIX_TEST_DATABASE_URL is required/
      );
      assert.throws(
        () => resolvePostgresTestDatabaseUrl(''),
        /INVENTIX_TEST_DATABASE_URL is required/
      );
    } finally {
      if (previous === undefined) delete process.env[POSTGRES_TEST_DATABASE_URL_ENV];
      else process.env[POSTGRES_TEST_DATABASE_URL_ENV] = previous;
    }
  });

  it('accepts only PostgreSQL URLs for the dedicated database and restricted role', () => {
    assert.equal(resolvePostgresTestDatabaseUrl(validUrl), validUrl);
    assert.throws(
      () => resolvePostgresTestDatabaseUrl('sqlite:./database/inventix.db'),
      /must use the PostgreSQL protocol/
    );
    assert.throws(
      () =>
        resolvePostgresTestDatabaseUrl(
          'postgresql://inventix_test_user:pw@localhost:5432/inventix_dev'
        ),
      /database must be exactly "inventix_test"/
    );
    assert.throws(
      () => resolvePostgresTestDatabaseUrl('postgresql://inventix:pw@localhost:5432/inventix_test'),
      /connect only as the restricted role/
    );
  });

  it('verifies the server-side database and restricted-role identity', async () => {
    const safeIdentity = {
      database_name: POSTGRES_TEST_DATABASE_NAME,
      role_name: POSTGRES_TEST_ROLE_NAME,
      is_superuser: false,
      can_create_database: false,
      can_create_role: false,
      can_replicate: false,
      can_bypass_rls: false,
      has_privileged_role_membership: false,
    };
    const pool = { query: async () => ({ rows: [safeIdentity] }) } as never;
    await assert.doesNotReject(assertPostgresTestDatabaseIdentity(pool));

    const privilegedPool = {
      query: async () => ({ rows: [{ ...safeIdentity, is_superuser: true }] }),
    } as never;
    await assert.rejects(
      assertPostgresTestDatabaseIdentity(privilegedPool),
      /must not have superuser/
    );
  });

  it('rejects malformed URLs and URLs without a host', () => {
    assert.throws(
      () => resolvePostgresTestDatabaseUrl('not-a-url'),
      /valid PostgreSQL connection URL/
    );
    assert.throws(
      () => resolvePostgresTestDatabaseUrl('postgresql:///inventix_test'),
      /must include a database host/
    );
  });
});
