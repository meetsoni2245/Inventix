import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deleteTestDbAndSidecars } from './integration-test-db-cleanup';

describe('integration test database cleanup configuration', () => {
  it('propagates missing and invalid DATABASE_URL errors before cleanup', () => {
    const originalDatabaseUrl = process.env.DATABASE_URL;

    try {
      delete process.env.DATABASE_URL;
      assert.throws(
        () => deleteTestDbAndSidecars(),
        /DATABASE_URL is not set/
      );

      process.env.DATABASE_URL = 'database/inventix.db';
      assert.throws(
        () => deleteTestDbAndSidecars(),
        /only the dedicated test database/
      );
    } finally {
      if (originalDatabaseUrl === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = originalDatabaseUrl;
      }
    }
  });
});
