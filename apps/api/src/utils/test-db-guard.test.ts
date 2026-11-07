import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'path';
import {
  resolveTestDatabasePath,
  getTestDbPath,
  TEST_DB_PATH,
  TEST_DB_DIR,
  DEFAULT_DATABASE_PATH,
  assertCandidateDatabaseIsSafe,
} from './test-db-guard';
import { deleteFixtureDatabaseAndSidecars } from '../../test-support/test-db-cleanup';
import { DEFAULT_DATABASE_URL } from '../config/env';

const originalEnv = process.env.DATABASE_URL;
const originalCwd = process.cwd();

afterEach(() => {
  // Restore environment and working directory so every test is hermetic.
  if (originalEnv === undefined) {
    delete process.env.DATABASE_URL;
  } else {
    process.env.DATABASE_URL = originalEnv;
  }
  try {
    process.chdir(originalCwd);
  } catch {
    // Best effort; the original working directory should always be restorable.
  }
});

function withDatabaseUrl(value: string | undefined, action: () => void): void {
  const previous = process.env.DATABASE_URL;
  if (value === undefined) {
    delete process.env.DATABASE_URL;
  } else {
    process.env.DATABASE_URL = value;
  }
  try {
    action();
  } finally {
    if (previous === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = previous;
    }
  }
}

describe('resolveTestDatabasePath', () => {
  it('derives the forbidden development path with the application default base', () => {
    assert.equal(DEFAULT_DATABASE_URL, DEFAULT_DATABASE_PATH);
  });

  it('resolves the dedicated test database path for a relative DATABASE_URL', () => {
    withDatabaseUrl('database/test-integration.db', () => {
      assert.equal(resolveTestDatabasePath(), TEST_DB_PATH);
    });
  });

  it('resolves an absolute path to the dedicated test database', () => {
    withDatabaseUrl(TEST_DB_PATH, () => {
      assert.equal(resolveTestDatabasePath(), TEST_DB_PATH);
    });
  });

  it('accepts a private in-memory test database without resolving a filesystem path', () => {
    withDatabaseUrl(':memory:', () => {
      assert.equal(resolveTestDatabasePath(), ':memory:');
    });
  });

  it('is independent of the shell current working directory', () => {
    for (const directory of [os.tmpdir(), path.dirname(TEST_DB_DIR), originalCwd]) {
      withDatabaseUrl('database/test-integration.db', () => {
        const previous = process.cwd();
        try {
          process.chdir(directory);
          assert.equal(resolveTestDatabasePath(), TEST_DB_PATH);
        } finally {
          process.chdir(previous);
        }
      });
    }
  });

  it('rejects an unset DATABASE_URL', () => {
    withDatabaseUrl(undefined, () => {
      assert.throws(() => resolveTestDatabasePath(), /not set/);
    });
  });

  it('rejects an empty DATABASE_URL', () => {
    withDatabaseUrl('', () => {
      assert.throws(() => resolveTestDatabasePath(), /not set/);
    });
  });

  it('rejects a whitespace-only DATABASE_URL', () => {
    withDatabaseUrl('   ', () => {
      assert.throws(() => resolveTestDatabasePath(), /not set/);
    });
  });

  it('rejects the development database path', () => {
    withDatabaseUrl('database/inventix.db', () => {
      assert.throws(() => resolveTestDatabasePath(), /only the dedicated/);
    });
    withDatabaseUrl(path.resolve(TEST_DB_DIR, 'inventix.db'), () => {
      assert.throws(() => resolveTestDatabasePath(), /only the dedicated/);
    });
  });

  it('rejects production database paths', () => {
    withDatabaseUrl('database/production.db', () => {
      assert.throws(() => resolveTestDatabasePath(), /only the dedicated/);
    });
    withDatabaseUrl('database/inventix.production.db', () => {
      assert.throws(() => resolveTestDatabasePath(), /only the dedicated/);
    });
  });

  it('rejects an arbitrary non-test path', () => {
    withDatabaseUrl('some/other.db', () => {
      assert.throws(() => resolveTestDatabasePath(), /only the dedicated/);
    });
  });

  it('rejects a test database path outside the authorized location', () => {
    const outside = path.resolve(TEST_DB_DIR, '..', '..', 'database', 'test-integration.db');
    assert.notEqual(outside, TEST_DB_PATH);
    withDatabaseUrl(outside, () => {
      assert.throws(() => resolveTestDatabasePath(), /only the dedicated/);
    });
  });

  it('getTestDbPath returns the resolved dedicated test database path', () => {
    withDatabaseUrl('database/test-integration.db', () => {
      assert.equal(getTestDbPath(), TEST_DB_PATH);
      assert.equal(getTestDbPath(), TEST_DB_PATH); // lazily resolved, stable across calls
    });
  });
});

function symlinksAreSupported(): boolean {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-guard-symlink-probe-'));
  const target = path.join(tempDir, 'target.db');
  const link = path.join(tempDir, 'link.db');
  try {
    fs.writeFileSync(target, '');
    fs.symlinkSync(target, link, 'file');
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

const describeSymlinks = symlinksAreSupported() ? describe : describe.skip;

describeSymlinks('symlink rejection', () => {
  it('rejects the test database when it is a symbolic link', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-guard-symlink-'));
    const target = path.join(tempDir, 'target.db');
    const candidate = path.join(tempDir, 'candidate.db');
    try {
      fs.writeFileSync(target, 'unrelated data that must not be deleted');
      fs.symlinkSync(target, candidate, 'file');
      assert.ok(fs.lstatSync(candidate).isSymbolicLink());
      assert.throws(
        () => assertCandidateDatabaseIsSafe(candidate, { forbiddenPaths: [] }),
        /symbolic-link/
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

const itSymlinks = symlinksAreSupported() ? it : it.skip;

describe('test database cleanup', () => {
  it('deletes the test database and its sidecars while preserving unrelated files', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-guard-cleanup-'));
    const testDb = path.join(tempDir, 'test-integration.db');
    const unrelatedFile = path.join(tempDir, 'unrelated-artifact.txt');
    const unrelatedSidecarLike = path.join(tempDir, 'unrelated-sidecar.db-journal');
    try {
      fs.writeFileSync(testDb, 'test database contents');
      fs.writeFileSync(`${testDb}-wal`, 'wal contents');
      fs.writeFileSync(`${testDb}-shm`, 'shm contents');
      fs.writeFileSync(`${testDb}-journal`, 'journal contents');
      fs.writeFileSync(unrelatedFile, 'preserve me');
      fs.writeFileSync(unrelatedSidecarLike, 'preserve me too');

      deleteFixtureDatabaseAndSidecars(tempDir, testDb);

      assert.equal(fs.existsSync(testDb), false);
      assert.equal(fs.existsSync(`${testDb}-wal`), false);
      assert.equal(fs.existsSync(`${testDb}-shm`), false);
      assert.equal(fs.existsSync(`${testDb}-journal`), false);
      assert.equal(fs.existsSync(unrelatedFile), true);
      assert.equal(fs.existsSync(unrelatedSidecarLike), true);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  itSymlinks('refuses to delete a symbolic link test database and leaves its target intact', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-cleanup-symlink-'));
    const target = path.join(tempDir, 'target.db');
    const candidate = path.join(tempDir, 'candidate.db');
    try {
      fs.writeFileSync(target, 'unrelated database that must survive');
      fs.symlinkSync(target, candidate, 'file');
      assert.ok(fs.lstatSync(candidate).isSymbolicLink());
      assert.throws(() => deleteFixtureDatabaseAndSidecars(tempDir, candidate), /symbolic link/);
      assert.equal(fs.readFileSync(target, 'utf8'), 'unrelated database that must survive');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('refuses databases outside or below the fixture directory', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-cleanup-boundary-'));
    const fixtureDir = path.join(tempDir, 'fixture');
    const nestedDir = path.join(fixtureDir, 'nested');
    const outsideDatabase = path.join(tempDir, 'outside.db');
    const nestedDatabase = path.join(nestedDir, 'nested.db');
    try {
      fs.mkdirSync(nestedDir, { recursive: true });
      fs.writeFileSync(outsideDatabase, 'must survive');
      fs.writeFileSync(nestedDatabase, 'must survive');

      assert.throws(
        () =>
          deleteFixtureDatabaseAndSidecars(fixtureDir, path.join(fixtureDir, '..', 'outside.db')),
        /must be directly inside fixture directory/
      );
      assert.throws(
        () => deleteFixtureDatabaseAndSidecars(fixtureDir, nestedDatabase),
        /must be directly inside fixture directory/
      );
      assert.equal(fs.existsSync(outsideDatabase), true);
      assert.equal(fs.existsSync(nestedDatabase), true);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  itSymlinks('refuses symlinked fixture directories', (t) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-cleanup-directory-link-'));
    const realFixtureDir = path.join(tempDir, 'real-fixture');
    const linkedFixtureDir = path.join(tempDir, 'linked-fixture');
    const candidate = path.join(linkedFixtureDir, 'candidate.db');
    try {
      fs.mkdirSync(realFixtureDir);
      fs.writeFileSync(path.join(realFixtureDir, 'candidate.db'), 'must survive');
      try {
        fs.symlinkSync(realFixtureDir, linkedFixtureDir, 'junction');
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          ['EACCES', 'EPERM', 'ENOSYS', 'ENOTSUP'].includes(String(error.code))
        ) {
          t.skip(`Directory symlinks unsupported or not permitted: ${error.code}`);
          return;
        }
        throw error;
      }

      assert.throws(
        () => deleteFixtureDatabaseAndSidecars(linkedFixtureDir, candidate),
        /directory .* is a symbolic link/
      );
      assert.equal(fs.existsSync(path.join(realFixtureDir, 'candidate.db')), true);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('refuses to delete any path other than the dedicated test database', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-guard-delete-'));
    try {
      assert.throws(() => {
        process.env.DATABASE_URL = path.join(tempDir, 'other.db');
        resolveTestDatabasePath();
      }, /only the dedicated/);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('hard-link protection', () => {
  it('allows a missing candidate without invoking identity checks', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-guard-missing-'));
    try {
      assert.doesNotThrow(() =>
        assertCandidateDatabaseIsSafe(path.join(tempDir, 'missing.db'), {
          forbiddenPaths: [],
          readIdentity: () => {
            throw new Error('identity reader should not run for a missing candidate');
          },
        })
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('propagates non-ENOENT filesystem errors', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-guard-non-enoent-'));
    const tempFile = path.join(tempDir, 'not-a-directory');
    try {
      fs.writeFileSync(tempFile, '');
      const candidatePath = path.join(tempFile, 'candidate.db');
      assert.throws(
        () => assertCandidateDatabaseIsSafe(candidatePath, { forbiddenPaths: [] }),
        (error: unknown) => {
          return (
            error instanceof Error &&
            'code' in error &&
            (error as NodeJS.ErrnoException).code === 'ENOTDIR'
          );
        }
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects a candidate hard-linked to a forbidden temporary database', (t) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-guard-hardlink-'));
    const forbiddenPath = path.join(tempDir, 'forbidden.db');
    const candidatePath = path.join(tempDir, 'candidate.db');
    try {
      fs.writeFileSync(forbiddenPath, 'temporary forbidden database');
      try {
        fs.linkSync(forbiddenPath, candidatePath);
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          ['EACCES', 'EPERM', 'ENOSYS', 'ENOTSUP'].includes(String(error.code))
        ) {
          t.skip(`Hard links unsupported or not permitted: ${error.code}`);
          return;
        }
        throw error;
      }

      assert.throws(
        () =>
          assertCandidateDatabaseIsSafe(candidatePath, {
            forbiddenPaths: [forbiddenPath],
          }),
        /aliases forbidden database/
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects a hard-linked candidate before cleanup', (t) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-guard-cleanup-hardlink-'));
    const forbiddenPath = path.join(tempDir, 'forbidden.db');
    const candidatePath = path.join(tempDir, 'candidate.db');
    try {
      fs.writeFileSync(forbiddenPath, 'temporary forbidden database');
      try {
        fs.linkSync(forbiddenPath, candidatePath);
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          ['EACCES', 'EPERM', 'ENOSYS', 'ENOTSUP'].includes(String(error.code))
        ) {
          t.skip(`Hard links unsupported or not permitted: ${error.code}`);
          return;
        }
        throw error;
      }

      assert.throws(
        () =>
          deleteFixtureDatabaseAndSidecars(tempDir, candidatePath, {
            forbiddenPaths: [forbiddenPath],
          }),
        /aliases forbidden database/
      );
      assert.equal(fs.existsSync(candidatePath), true);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('fails closed when candidate file identity is unavailable', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-guard-identity-'));
    const candidatePath = path.join(tempDir, 'candidate.db');
    try {
      fs.writeFileSync(candidatePath, 'temporary candidate database');
      assert.throws(
        () =>
          assertCandidateDatabaseIsSafe(candidatePath, {
            forbiddenPaths: [],
            readIdentity: () => ({ dev: 0n, ino: 0n }),
          }),
        /reliable file identity/
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
