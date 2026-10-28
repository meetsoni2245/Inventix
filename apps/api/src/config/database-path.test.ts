import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import os from 'node:os';
import path from 'node:path';
import {
  API_ENV_PATH,
  API_ROOT,
  API_SCHEMA_PATH,
  DEFAULT_DATABASE_PATH,
  DRIZZLE_MIGRATIONS_PATH,
  DRIZZLE_OUTPUT_PATH,
  REPO_ROOT,
  ROOT_ENV_PATH,
  resolveDatabasePath,
  resolveOptionalDatabasePath,
} from './database-path';
import { resolveTestDatabasePath } from '../utils/test-db-guard';

const EXPECTED_API_ROOT = path.resolve(__dirname, '..', '..');
const EXPECTED_REPO_ROOT = path.resolve(EXPECTED_API_ROOT, '..', '..');

describe('resolveDatabasePath', () => {
  it('uses the repository-root database when DATABASE_URL is unset', () => {
    assert.equal(API_ROOT, EXPECTED_API_ROOT);
    assert.equal(REPO_ROOT, EXPECTED_REPO_ROOT);
    assert.equal(DEFAULT_DATABASE_PATH, path.join(EXPECTED_REPO_ROOT, 'database', 'inventix.db'));
    assert.equal(resolveDatabasePath(), DEFAULT_DATABASE_PATH);
  });

  it('anchors environment, schema, and Drizzle paths to the API workspace', () => {
    assert.equal(API_ENV_PATH, path.join(EXPECTED_API_ROOT, '.env'));
    assert.equal(ROOT_ENV_PATH, path.join(EXPECTED_REPO_ROOT, '.env'));
    assert.equal(API_SCHEMA_PATH, path.join(EXPECTED_API_ROOT, 'src', 'db', 'schema.ts'));
    assert.equal(DRIZZLE_MIGRATIONS_PATH, path.join(EXPECTED_API_ROOT, 'drizzle'));
    assert.equal(DRIZZLE_OUTPUT_PATH, DRIZZLE_MIGRATIONS_PATH);
  });

  it('resolves relative overrides from the repository root', () => {
    const relativeOverride = 'database/custom.db';
    const expected = path.join(EXPECTED_REPO_ROOT, relativeOverride);
    assert.equal(
      resolveDatabasePath(relativeOverride),
      expected
    );
    assert.equal(resolveOptionalDatabasePath(relativeOverride), expected);
  });

  it('keeps an unset seed target absent while runtime and migration defaults stay canonical', () => {
    assert.equal(resolveDatabasePath(undefined), DEFAULT_DATABASE_PATH);
    assert.equal(resolveOptionalDatabasePath(undefined), undefined);
  });

  it('preserves absolute overrides', () => {
    const absolutePath = path.resolve(EXPECTED_REPO_ROOT, 'custom', 'inventix.db');
    assert.equal(resolveDatabasePath(absolutePath), absolutePath);
  });

  it('resolves Windows absolute paths when running on Windows', { skip: process.platform !== 'win32' }, () => {
    const absolutePath = path.win32.join(EXPECTED_REPO_ROOT, 'custom', 'inventix.db');
    assert.equal(path.isAbsolute(absolutePath), true);
    assert.equal(resolveDatabasePath(absolutePath), path.win32.normalize(absolutePath));
  });

  it('rejects an empty override', () => {
    assert.throws(() => resolveDatabasePath('  '), /DATABASE_URL must not be empty/);
  });

  it('rejects invalid path values instead of falling back to the default', () => {
    assert.throws(() => resolveDatabasePath('invalid\0path.db'), /null character/);
  });

  it('is independent of root and API workspace invocation directories', () => {
    const originalCwd = process.cwd();
    const relativeOverride = 'database/invocation-test.db';
    const expected = path.join(EXPECTED_REPO_ROOT, relativeOverride);

    try {
      process.chdir(EXPECTED_REPO_ROOT);
      assert.equal(resolveDatabasePath(relativeOverride), expected);
      process.chdir(EXPECTED_API_ROOT);
      assert.equal(resolveDatabasePath(relativeOverride), expected);
      process.chdir(os.tmpdir());
      assert.equal(resolveDatabasePath(relativeOverride), expected);
    } finally {
      process.chdir(originalCwd);
    }
  });

  it('rejects the development database as an integration-test target without opening it', () => {
    const previousDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = DEFAULT_DATABASE_PATH;

    try {
      assert.throws(() => resolveTestDatabasePath(), /only the dedicated test database/);
    } finally {
      if (previousDatabaseUrl === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = previousDatabaseUrl;
      }
    }
  });
});
