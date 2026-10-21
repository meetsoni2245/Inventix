import fs from 'node:fs';
import path from 'node:path';
import { assertCandidateDatabaseIsSafe, DEFAULT_DATABASE_PATH } from '../src/utils/test-db-guard';

export type FixtureDatabaseCleanupOptions = {
  forbiddenPaths?: readonly string[];
};

function assertNoSymlinkedDirectories(directoryPath: string): void {
  const parsed = path.parse(directoryPath);
  let currentPath = parsed.root;
  const relativeParts = path.relative(parsed.root, directoryPath).split(path.sep).filter(Boolean);

  for (const part of relativeParts) {
    currentPath = path.join(currentPath, part);
    const stats = fs.lstatSync(currentPath);
    if (stats.isSymbolicLink()) {
      throw new Error(
        `Refusing to clean fixture database: directory "${currentPath}" is a symbolic link.`
      );
    }
    if (!stats.isDirectory()) {
      throw new Error(`Refusing to clean fixture database: "${currentPath}" is not a directory.`);
    }
  }
}

function assertFixtureDatabasePath(
  fixtureDirectory: string,
  databasePath: string,
  forbiddenPaths: readonly string[]
): string {
  const resolvedFixtureDirectory = path.resolve(fixtureDirectory);
  const resolvedDatabasePath = path.resolve(databasePath);

  assertNoSymlinkedDirectories(resolvedFixtureDirectory);

  const fixtureStats = fs.lstatSync(resolvedFixtureDirectory);
  if (!fixtureStats.isDirectory()) {
    throw new Error(
      `Refusing to clean fixture database: fixture path "${resolvedFixtureDirectory}" is not a directory.`
    );
  }

  if (path.dirname(resolvedDatabasePath) !== resolvedFixtureDirectory) {
    throw new Error(
      `Refusing to clean fixture database: database "${resolvedDatabasePath}" must be directly inside fixture directory "${resolvedFixtureDirectory}".`
    );
  }

  assertCandidateDatabaseIsSafe(resolvedDatabasePath, {
    forbiddenPaths,
  });

  return resolvedDatabasePath;
}

function unlinkIfPresent(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error;
    }
  }
}

export function deleteFixtureDatabaseAndSidecars(
  fixtureDirectory: string,
  databasePath: string,
  options?: FixtureDatabaseCleanupOptions
): void {
  const forbiddenPaths = [DEFAULT_DATABASE_PATH, ...(options?.forbiddenPaths ?? [])];
  const resolvedDatabasePath = assertFixtureDatabasePath(
    fixtureDirectory,
    databasePath,
    forbiddenPaths
  );

  const artifacts = [
    resolvedDatabasePath,
    ...['-wal', '-shm', '-journal'].map((suffix) => resolvedDatabasePath + suffix),
  ];
  for (const artifact of artifacts) {
    assertCandidateDatabaseIsSafe(artifact, { forbiddenPaths });
  }
  for (const artifact of artifacts) {
    unlinkIfPresent(artifact);
  }
}
