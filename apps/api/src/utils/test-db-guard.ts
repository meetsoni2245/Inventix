import path from 'node:path';
import fs from 'node:fs';
import { DEFAULT_DATABASE_URL } from '../config/env';

// ---------------------------------------------------------------------------
// Explicit base directory: the repository root, derived from this file's
// location (<repo>/apps/api/src/utils/test-db-guard.ts). Path resolution
// never depends on the shell's current working directory.
//   __dirname = <repo>/apps/api/src/utils or <repo>/apps/api/dist/utils
//   API_ROOT = <repo>/apps/api in either layout
//   REPO_ROOT = <repo>
// ---------------------------------------------------------------------------
const API_ROOT = path.resolve(__dirname, '..', '..');
const REPO_ROOT = path.resolve(API_ROOT, '..', '..');

// The only database integration tests are allowed to touch, resolved against
// the repository root (not process.cwd()).
export const TEST_DB_FILENAME = 'test-integration.db';
export const TEST_DB_DIR = path.resolve(REPO_ROOT, 'database');
export const TEST_DB_PATH = path.resolve(TEST_DB_DIR, TEST_DB_FILENAME);
export const DEFAULT_DATABASE_PATH = path.resolve(API_ROOT, DEFAULT_DATABASE_URL);

type FileIdentity = { dev: bigint; ino: bigint };
type FileIdentityReader = (filePath: string) => FileIdentity;
export type TestDatabaseGuardTestOptions = {
  forbiddenPaths?: readonly string[];
  readIdentity?: FileIdentityReader;
};

const readReliableFileIdentity: FileIdentityReader = (filePath) => {
  const stats = fs.statSync(filePath, { bigint: true });
  return { dev: stats.dev, ino: stats.ino };
};

function lstatOrAbsent(filePath: string): fs.Stats | undefined {
  const parentPath = path.dirname(filePath);
  try {
    if (fs.lstatSync(parentPath).isFile()) {
      const error = new Error(`Cannot inspect "${filePath}": parent is not a directory.`);
      Object.assign(error, { code: 'ENOTDIR' });
      throw error;
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error;
    }
  }

  try {
    return fs.lstatSync(filePath);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

function assertReliableFileIdentity(identity: FileIdentity, filePath: string): void {
  if (identity.dev === 0n || identity.ino === 0n) {
    throw new Error(`Cannot establish reliable file identity for "${filePath}".`);
  }
}

function assertTestOptionsAllowed(options?: TestDatabaseGuardTestOptions): void {
  if (options && process.env.NODE_ENV !== 'test') {
    throw new Error('Test database guard overrides are only allowed when NODE_ENV is "test".');
  }
}

export function assertCandidateDatabaseIsSafe(
  candidatePath: string,
  options?: TestDatabaseGuardTestOptions
): void {
  assertTestOptionsAllowed(options);

  if (isSymbolicLink(path.dirname(candidatePath)) || isSymbolicLink(candidatePath)) {
    throw new Error(`Refusing to use symbolic-link database path "${candidatePath}".`);
  }

  const candidateStats = lstatOrAbsent(candidatePath);
  if (candidateStats === undefined) {
    return;
  }
  if (!candidateStats.isFile()) {
    throw new Error(`Refusing to use non-regular database path "${candidatePath}".`);
  }

  const candidateIdentity = (options?.readIdentity ?? readReliableFileIdentity)(candidatePath);
  assertReliableFileIdentity(candidateIdentity, candidatePath);
  const candidateLinkCount = fs.statSync(candidatePath, { bigint: true }).nlink;
  const forbiddenPaths = [DEFAULT_DATABASE_PATH, ...(options?.forbiddenPaths ?? [])];
  for (const forbiddenPath of forbiddenPaths) {
    const forbiddenStats = lstatOrAbsent(forbiddenPath);
    if (forbiddenStats === undefined) {
      continue;
    }
    if (forbiddenStats.isSymbolicLink() || !forbiddenStats.isFile()) {
      throw new Error(`Refusing to inspect unsafe forbidden database path "${forbiddenPath}".`);
    }

    const forbiddenIdentity = readReliableFileIdentity(forbiddenPath);
    assertReliableFileIdentity(forbiddenIdentity, forbiddenPath);
    if (
      candidateIdentity.dev === forbiddenIdentity.dev &&
      candidateIdentity.ino === forbiddenIdentity.ino
    ) {
      throw new Error(
        `Refusing to use database "${candidatePath}": it aliases forbidden database "${forbiddenPath}".`
      );
    }
  }
  if (candidateLinkCount !== 1n) {
    throw new Error(`Refusing to use database "${candidatePath}": unsafe hard-link count.`);
  }
}

// Returns true only when `filePath` exists and is a symbolic link. A missing
// path is not a symlink: realpathSync is intentionally not required for files
// that have not been created yet.
function isSymbolicLink(filePath: string): boolean {
  try {
    return fs.lstatSync(filePath).isSymbolicLink();
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

function assertNoSymlinkedDirectories(directoryPath: string): void {
  const parsed = path.parse(directoryPath);
  let currentPath = parsed.root;
  const relativeParts = path.relative(parsed.root, directoryPath).split(path.sep).filter(Boolean);

  for (const part of relativeParts) {
    currentPath = path.join(currentPath, part);
    let stats: fs.Stats;
    try {
      stats = fs.lstatSync(currentPath);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return;
      }
      throw error;
    }
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing to use symbolic-link database directory "${currentPath}".`);
    }
    if (!stats.isDirectory()) {
      throw new Error(`Refusing to use non-directory database path "${currentPath}".`);
    }
  }
}

// Resolve and validate DATABASE_URL before any database connection is opened
// or any destructive SQL runs. Aborts with a clear error when the path is
// missing, ambiguous, points to any non-test database (including the
// development database inherited from the shell), or is a symbolic link that
// could resolve outside the authorized test database location.
export function resolveTestDatabasePath(options?: TestDatabaseGuardTestOptions): string {
  const raw = process.env.DATABASE_URL;
  if (!raw || !raw.trim()) {
    throw new Error(
      'Integration test safety: DATABASE_URL is not set. Refusing to run destructive integration tests against an unspecified database. Set DATABASE_URL to the dedicated test database (database/test-integration.db).'
    );
  }

  const resolved = path.resolve(REPO_ROOT, raw.trim());

  if (resolved !== TEST_DB_PATH) {
    throw new Error(
      `Integration test safety: DATABASE_URL resolves to "${resolved}", but only the dedicated test database "${TEST_DB_PATH}" is allowed. Refusing to run against a non-test database.`
    );
  }

  assertNoSymlinkedDirectories(TEST_DB_DIR);

  assertCandidateDatabaseIsSafe(
    TEST_DB_PATH,
    options
  );

  return resolved;
}

// Lazily resolved so importing this module never throws; integration tests set
// DATABASE_URL before calling, and unit tests can invoke resolveTestDatabasePath
// directly with controlled environment values. Resolve on every call so an
// environment change cannot leave a stale authorized path cached.
export function getTestDbPath(): string {
  return resolveTestDatabasePath();
}

// Throws if deleting `dbPath` would follow a symbolic link or remove anything
// other than the dedicated test database and its own sidecar files. Called
// before any deletion so cleanup cannot delete an unrelated database or its
// sidecars through a symlinked path.
//
// Note: this checks the path at deletion time. It does not protect against
// concurrent filesystem mutation (time-of-check to time-of-use races); no
// race-condition protection is claimed.
function assertTestDbFileIsDeletable(dbPath: string): void {
  const resolved = path.resolve(dbPath);

  if (resolved !== TEST_DB_PATH) {
    throw new Error(
      `Refusing to delete "${resolved}": only the dedicated test database "${TEST_DB_PATH}" may be deleted by integration tests.`
    );
  }

  assertNoSymlinkedDirectories(path.dirname(resolved));

  if (isSymbolicLink(resolved)) {
    throw new Error(`Refusing to delete test database: "${resolved}" is a symbolic link; will not follow it.`);
  }

  assertCandidateDatabaseIsSafe(resolved);
}

// Delete the dedicated test database and its SQLite sidecar files (-wal,
// -shm, -journal). Missing files are tolerated. The database file and its
// parent directory are inspected before any deletion (see
// assertTestDbFileIsDeletable), so unrelated files and sidecars are preserved
// and symlinks are never followed.
export function deleteTestDatabaseAndSidecars(): void {
  const dbPath = getTestDbPath();
  assertTestDbFileIsDeletable(dbPath);

  deleteDatabaseAndSidecars(dbPath);
}

function deleteDatabaseAndSidecars(dbPath: string): void {
  const resolved = path.resolve(dbPath);

  const artifacts = [resolved, ...['-wal', '-shm', '-journal'].map((suffix) => resolved + suffix)];
  for (const artifact of artifacts) {
    assertCandidateDatabaseIsSafe(artifact);
  }

  for (const artifact of artifacts) {
    try {
      fs.unlinkSync(artifact);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error;
      }
    }
  }
}
