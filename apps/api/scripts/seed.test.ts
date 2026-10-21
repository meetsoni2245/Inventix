import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { assertCandidateDatabaseIsSafe } from '../src/utils/test-db-guard';
import { deleteFixtureDatabaseAndSidecars } from '../test-support/test-db-cleanup';
import {
  validateSeedTarget,
  seedDatabase,
  repoRoot,
  apiRoot,
  getAuthorizedSeedTargets,
} from './seed';

function cleanupSeedFixture(
  tempDir: string,
  tempDb: string,
  testFailed: boolean,
  testError: unknown
): void {
  try {
    deleteFixtureDatabaseAndSidecars(tempDir, tempDb);
    fs.rmSync(tempDir);
  } catch (cleanupError) {
    if (testFailed) {
      throw new AggregateError(
        [testError, cleanupError],
        'Seed test and fixture cleanup both failed.'
      );
    }
    throw cleanupError;
  }
}

describe('validateSeedTarget', () => {
  describe('development and test target authorization', () => {
    it('accepts repository-root database/inventix.db by relative and absolute path', () => {
      const expected = path.resolve(repoRoot, 'database', 'inventix.db');
      assert.equal(validateSeedTarget(expected), expected);

      // Relative to current working directory
      const relFromCwd = path.relative(process.cwd(), expected);
      assert.equal(validateSeedTarget(relFromCwd), expected);
    });

    it('rejects repository-root database/test-isolated-seed.db', () => {
      const expected = path.resolve(repoRoot, 'database', 'test-isolated-seed.db');
      assert.throws(
        () => validateSeedTarget(expected, { NODE_ENV: 'test' }),
        /not an authorized seed target/
      );

      const relFromCwd = path.relative(process.cwd(), expected);
      assert.throws(
        () => validateSeedTarget(relFromCwd, { NODE_ENV: 'test' }),
        /not an authorized seed target/
      );
    });

    it('rejects API workspace database/test-integration.db', () => {
      const expected = path.resolve(apiRoot, 'database', 'test-integration.db');
      const relPath = path.relative(process.cwd(), expected);
      assert.throws(
        () => validateSeedTarget(relPath, { NODE_ENV: 'test' }),
        /not an authorized seed target/
      );
    });

    it('accepts repository-root database/test-integration.db', () => {
      const expected = path.resolve(repoRoot, 'database', 'test-integration.db');
      assert.equal(validateSeedTarget(expected, { NODE_ENV: 'test' }), expected);
    });

    it('rejects arbitrary temporary databases in the OS temp directory', () => {
      const tempPath = path.resolve(os.tmpdir(), 'seed-unique-test.db');
      assert.throws(
        () => validateSeedTarget(tempPath, { NODE_ENV: 'test' }),
        /not an authorized seed target/
      );
      const nestedTempPath = path.resolve(os.tmpdir(), 'inventix-test-run', 'isolated.sqlite');
      assert.throws(
        () => validateSeedTarget(nestedTempPath, { NODE_ENV: 'test' }),
        /not an authorized seed target/
      );
    });
  });

  // Add new test suite for temporary database authorization
  describe('temporary test database authorization', () => {
    it('accepts a valid temporary database directly under an allowed isolated directory', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-seed-isolated-'));
      const tempDb = path.join(tempDir, 'test-isolated-seed.db');
      try {
        assert.equal(validateSeedTarget(tempDb, { NODE_ENV: 'test' }), tempDb);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('rejects a valid temporary database when NODE_ENV is unset', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-seed-isolated-'));
      const tempDb = path.join(tempDir, 'test-isolated-seed.db');
      try {
        assert.throws(
          () => validateSeedTarget(tempDb, {}),
          /Temporary database targets require NODE_ENV to be exactly "test"/
        );
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('rejects a valid temporary database when NODE_ENV=development', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-seed-isolated-'));
      const tempDb = path.join(tempDir, 'test-isolated-seed.db');
      try {
        assert.throws(
          () => validateSeedTarget(tempDb, { NODE_ENV: 'development' }),
          /Temporary database targets require NODE_ENV to be exactly "test"/
        );
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('rejects a valid temporary database when NODE_ENV is not exactly test', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-seed-isolated-'));
      const tempDb = path.join(tempDir, 'test-isolated-seed.db');
      try {
        assert.throws(
          () => validateSeedTarget(tempDb, { NODE_ENV: 'TEST' }),
          /Temporary database targets require NODE_ENV to be exactly "test"/
        );
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('rejects a .db file directly under the system temp directory', () => {
      const tempPath = path.resolve(os.tmpdir(), 'random.db');
      assert.throws(() => validateSeedTarget(tempPath), /not an authorized seed target/);
    });

    it('rejects a database nested inside a valid isolated directory', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-seed-isolated-'));
      const nestedDir = path.join(tempDir, 'nested');
      fs.mkdirSync(nestedDir);
      const nestedDb = path.join(nestedDir, 'test-isolated-seed.db');
      try {
        assert.throws(
          () => validateSeedTarget(nestedDb, { NODE_ENV: 'test' }),
          /not an authorized seed target/
        );
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('rejects a directory with a similar but invalid prefix', () => {
      const invalidDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-seed-temp-'));
      const invalidDb = path.join(invalidDir, 'test-isolated-seed.db');
      try {
        assert.throws(
          () => validateSeedTarget(invalidDb, { NODE_ENV: 'test' }),
          /not an authorized seed target/
        );
      } finally {
        fs.rmSync(invalidDir, { recursive: true, force: true });
      }
    });

    it('rejects when NODE_ENV=production even for a valid temporary path', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-seed-isolated-'));
      const tempDb = path.join(tempDir, 'test-isolated-seed.db');
      try {
        assert.throws(
          () => validateSeedTarget(tempDb, { NODE_ENV: 'production' } as any),
          /Cannot seed database when NODE_ENV is set to "production"/
        );
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });

  // Additional test for a symlinked database candidate in an isolated temporary directory
  describe('symlink edge cases', () => {
    it('rejects a symlinked database candidate in the isolated directory', (t) => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-seed-isolated-'));
      const targetFile = path.join(tempDir, 'target.db');
      const symlinkPath = path.join(tempDir, 'test-isolated-seed.db');
      try {
        // Create a dummy target inside the same unique temporary directory.
        fs.writeFileSync(targetFile, '');

        try {
          fs.symlinkSync(targetFile, symlinkPath);
        } catch (error) {
          if (
            error instanceof Error &&
            'code' in error &&
            ['EACCES', 'EPERM', 'ENOSYS', 'ENOTSUP'].includes(String(error.code))
          ) {
            t.skip(`Symlink creation unsupported or not permitted: ${error.code}`);
            return;
          }
          throw error;
        }

        assert.throws(
          () => validateSeedTarget(symlinkPath, { NODE_ENV: 'test' }),
          /not an authorized seed target/
        );
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });

describe('seed target filesystem identity protection', () => {
  it('rejects a temporary candidate hard-linked to a protected database file', (t) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-seed-hardlink-'));
    const protectedPath = path.join(tempDir, 'protected.db');
    const candidatePath = path.join(tempDir, 'test-isolated-seed.db');
    try {
      fs.writeFileSync(protectedPath, 'protected temporary database');
      try {
        fs.linkSync(protectedPath, candidatePath);
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          ['EACCES', 'EPERM', 'ENOSYS', 'ENOTSUP'].includes(String(error.code))
        ) {
          t.skip(`Hard-link creation unsupported or not permitted: ${error.code}`);
          return;
        }
        throw error;
      }

      assert.throws(
        () =>
          assertCandidateDatabaseIsSafe(candidatePath, {
            forbiddenPaths: [protectedPath],
          }),
        /aliases forbidden database/
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects a symlinked temporary target candidate', (t) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-seed-isolated-'));
    const targetPath = path.join(tempDir, 'target.db');
    const temporaryPath = path.join(tempDir, 'test-isolated-seed.db');
    try {
      fs.writeFileSync(targetPath, 'temporary target database');
      try {
        fs.symlinkSync(targetPath, temporaryPath);
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          ['EACCES', 'EPERM', 'ENOSYS', 'ENOTSUP'].includes(String(error.code))
        ) {
          t.skip(`Symlink creation unsupported or not permitted: ${error.code}`);
          return;
        }
        throw error;
      }

      assert.throws(
        () => validateSeedTarget(temporaryPath, { NODE_ENV: 'test' }),
        /not an authorized seed target/
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects attempts to override authorization with the repository development database', () => {
    const developmentPath = path.resolve(repoRoot, 'database', 'inventix.db');
    assert.throws(
      () =>
        validateSeedTarget(
          developmentPath,
          { NODE_ENV: 'test' },
          { authorizedTargets: [developmentPath] } as never
        ),
      /cannot override authorized repository targets/
    );
  });
});

  describe('rejection of inventix.db outside authorized database directory', () => {
    it('rejects inventix.db in arbitrary external directory', () => {
      const externalPath = path.resolve(repoRoot, '..', 'inventix.db');
      assert.throws(
        () => validateSeedTarget(externalPath),
        /not an authorized seed target/
      );
    });

    it('rejects inventix.db in an unauthorized workspace directory', () => {
      const appsWebPath = path.resolve(repoRoot, 'apps', 'web', 'database', 'inventix.db');
      assert.throws(
        () => validateSeedTarget(appsWebPath),
        /not an authorized seed target/
      );
    });

    it('rejects inventix.db in the API root directory (outside database/)', () => {
      const apiRootInventix = path.resolve(apiRoot, 'inventix.db');
      assert.throws(
        () => validateSeedTarget(apiRootInventix),
        /not an authorized seed target/
      );
    });
  });

  describe('rejection of arbitrary paths with friendly filenames', () => {
    it('rejects arbitrary paths named dev.db, demo.db, or test.db', () => {
      const arbitraryPaths = [
        path.resolve(repoRoot, 'dev.db'),
        path.resolve(repoRoot, 'database', 'dev.db'),
        path.resolve(repoRoot, 'demo.db'),
        path.resolve(repoRoot, 'database', 'demo.db'),
        path.resolve(repoRoot, 'test.db'),
        path.resolve(repoRoot, 'database', 'test.db'),
        path.resolve(apiRoot, 'test.db'),
        'customers.db',
        'sales.sqlite',
      ];

      for (const target of arbitraryPaths) {
        assert.throws(
          () => validateSeedTarget(target),
          /not an authorized seed target/
        );
      }
    });

    it('rejects empty or whitespace paths', () => {
      assert.throws(
        () => validateSeedTarget(''),
        /Database target path must be a non-empty string/
      );
      assert.throws(
        () => validateSeedTarget('   '),
        /Database target path must be a non-empty string/
      );
    });

    it('rejects invalid file extensions', () => {
      assert.throws(
        () => validateSeedTarget(path.resolve(repoRoot, 'database', 'inventix.txt')),
        /valid database extension/
      );
      assert.throws(
        () => validateSeedTarget(path.resolve(repoRoot, 'database', 'inventix')),
        /valid database extension/
      );
    });
  });

  describe('production safety guards', () => {
    it('rejects legitimate development targets when NODE_ENV=production', () => {
      const devPath = path.resolve(repoRoot, 'database', 'inventix.db');
      assert.throws(
        () => validateSeedTarget(devPath, { NODE_ENV: 'production' }),
        /Cannot seed database when NODE_ENV is set to "production"/
      );
    });

    it('rejects the development database when NODE_ENV is test', () => {
      const devPath = path.resolve(repoRoot, 'database', 'inventix.db');
      assert.throws(
        () => validateSeedTarget(devPath, { NODE_ENV: 'test' }),
        /cannot be seeded when NODE_ENV is set to "test"/
      );
    });

    it('rejects test targets when NODE_ENV=production', () => {
      const testPath = path.resolve(repoRoot, 'database', 'test-isolated-seed.db');
      assert.throws(
        () => validateSeedTarget(testPath, { NODE_ENV: 'production' }),
        /Cannot seed database when NODE_ENV is set to "production"/
      );
    });

    it('rejects the integration test target outside exact test mode', () => {
      const testPath = path.resolve(repoRoot, 'database', 'test-integration.db');
      assert.throws(
        () => validateSeedTarget(testPath, { NODE_ENV: 'development' }),
        /integration test database requires NODE_ENV to be exactly "test"/
      );
    });

    it('rejects production filenames and paths', () => {
      const targets = [
        'production.db',
        'inventix.production.db',
        'prod.sqlite',
        path.join('data', 'production', 'inventix.db'),
      ];
      for (const target of targets) {
        assert.throws(
          () => validateSeedTarget(target),
          /appears to be a production database/
        );
      }
    });
  });

  describe('authorized target registry', () => {
    it('exposes exactly the authorized development and test targets', () => {
      const authorized = getAuthorizedSeedTargets();
      assert.equal(authorized.size, 2);
    });
  });
});

describe('seedDatabase validation ordering', () => {
  it('fails target validation before checking database existence or invariants', () => {
    assert.throws(
      () => seedDatabase('production.db'),
      /appears to be a production database/
    );
    assert.throws(
      () => seedDatabase(path.resolve(repoRoot, 'unauthorized-inventix.db')),
      /not an authorized seed target/
    );
  });
});

describe('seedDatabase missing DATABASE_URL safety', () => {
  const originalDbUrl = process.env.DATABASE_URL;

  afterEach(() => {
    if (originalDbUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDbUrl;
    }
  });

  it('throws before opening SQLite when DATABASE_URL is unset and no target is provided', () => {
    delete process.env.DATABASE_URL;
    // The target is resolved at call time, so clearing DATABASE_URL after module
    // import cannot reuse a stale repository database path.
    assert.throws(
      () => seedDatabase(),
      /No seed target provided/
    );
  });

  it('throws before opening SQLite when DATABASE_URL is empty and no target is provided', () => {
    process.env.DATABASE_URL = '';
    assert.throws(
      () => seedDatabase(),
      /No seed target provided/
    );
  });

  it('throws before opening SQLite when DATABASE_URL is whitespace-only and no target is provided', () => {
    process.env.DATABASE_URL = '   ';
    assert.throws(
      () => seedDatabase(),
      /No seed target provided/
    );
  });
});

describe('seedDatabase success path', () => {
  it('successfully seeds an authorized pre-existing isolated test database', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-seed-isolated-'));
    const tempDb = path.join(tempDir, 'test-isolated-seed.db');
    let testFailed = false;
    let testError: unknown;

    try {
      const schemaSql = fs.readFileSync(
        path.resolve(repoRoot, 'apps/api', 'drizzle', '0000_soft_sabra.sql'),
        'utf8'
      );

      // Apply schema so the database exists and is seedable
      const schemaDb = new Database(tempDb);
      try {
        schemaDb.exec(schemaSql);
      } finally {
        schemaDb.close();
      }

      const result = seedDatabase(tempDb);

      assert.ok(result.inserted > 0, 'expected at least one row to be inserted');
      assert.ok(result.skipped >= 0);
    } catch (error) {
      testFailed = true;
      testError = error;
      throw error;
    } finally {
      cleanupSeedFixture(tempDir, tempDb, testFailed, testError);
    }
  });

  it('closes and cleans up an isolated database after seeding fails', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-seed-isolated-'));
    const tempDb = path.join(tempDir, 'test-isolated-seed.db');
    let testFailed = false;
    let testError: unknown;

    try {
      const schemaDb = new Database(tempDb);
      try {
        // Leave the database without the application schema so seeding fails
        // after SQLite construction and exercises the seeder's finally block.
      } finally {
        schemaDb.close();
      }

      assert.throws(() => seedDatabase(tempDb), /no such table|not a database/i);
    } catch (error) {
      testFailed = true;
      testError = error;
      throw error;
    } finally {
      cleanupSeedFixture(tempDir, tempDb, testFailed, testError);
    }

    assert.equal(fs.existsSync(tempDir), false);
  });
});
