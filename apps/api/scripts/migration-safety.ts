import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type MigrationJournalEntry = {
  idx: number;
  version: string | number;
  when: number;
  tag: string;
  breakpoints: boolean;
};

export type MigrationRecord = {
  tag: string;
  folderMillis: number;
  hash: string;
};

export type AppliedMigrationRecord = {
  createdAt: number;
  hash: string;
};

type PathInspection = Pick<fs.Stats, 'isSymbolicLink' | 'isFile'>;
type MigrationTargetValidationOptions = {
  lstatSync?: (targetPath: string) => PathInspection;
};

function isMissingPath(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function assertNoSymlinkComponents(
  targetPath: string,
  lstatSync: (targetPath: string) => PathInspection
): void {
  let currentPath = targetPath;

  while (true) {
    let stats: PathInspection;
    try {
      stats = lstatSync(currentPath);
    } catch (error) {
      if (isMissingPath(error)) {
        throw new Error(`Migration target path component does not exist: ${currentPath}`);
      }
      throw new Error(`Unable to inspect migration target path: ${currentPath}`);
    }

    if (stats.isSymbolicLink()) {
      throw new Error(`Migration target path must not contain a symbolic link: ${currentPath}`);
    }

    const parentPath = path.dirname(currentPath);
    if (parentPath === currentPath) {
      return;
    }
    currentPath = parentPath;
  }
}

export function validateMigrationTarget(
  targetPath: string,
  canonicalPath: string,
  confirmation?: string,
  options: MigrationTargetValidationOptions = {}
): string {
  if (!targetPath || targetPath.includes('\0')) {
    throw new Error('Migration target path is invalid.');
  }

  if (!path.isAbsolute(targetPath)) {
    throw new Error('Migration target path must be absolute.');
  }

  const resolvedTarget = path.resolve(targetPath);
  const resolvedCanonical = path.resolve(canonicalPath);
  const lstatSync = options.lstatSync ?? fs.lstatSync;

  assertNoSymlinkComponents(resolvedTarget, lstatSync);

  let targetStats: PathInspection;
  try {
    targetStats = lstatSync(resolvedTarget);
  } catch (error) {
    if (isMissingPath(error)) {
      throw new Error('Migration target database file does not exist.');
    }
    throw new Error('Unable to inspect migration target database file.');
  }

  if (targetStats.isSymbolicLink()) {
    throw new Error('Migration target database file must not be a symbolic link.');
  }
  if (!targetStats.isFile()) {
    throw new Error('Migration target must be an existing regular file.');
  }

  if (resolvedTarget !== resolvedCanonical && confirmation !== resolvedTarget) {
    throw new Error(
      'Non-default migration target requires typing its exact resolved path for confirmation.'
    );
  }

  return resolvedTarget;
}

export function validateMigrationJournal(
  journalValue: unknown,
  sqlFileNames: readonly string[]
): MigrationJournalEntry[] {
  if (
    typeof journalValue !== 'object' ||
    journalValue === null ||
    !('dialect' in journalValue) ||
    journalValue.dialect !== 'sqlite' ||
    !('entries' in journalValue) ||
    !Array.isArray(journalValue.entries)
  ) {
    throw new Error('Migration journal is malformed or has an unsupported dialect.');
  }

  const entries: MigrationJournalEntry[] = [];
  const tags = new Set<string>();
  let previousTimestamp = -1;

  for (const [index, rawEntry] of journalValue.entries.entries()) {
    if (
      typeof rawEntry !== 'object' ||
      rawEntry === null ||
      !('idx' in rawEntry) ||
      !('version' in rawEntry) ||
      !('when' in rawEntry) ||
      !('tag' in rawEntry) ||
      !('breakpoints' in rawEntry)
    ) {
      throw new Error(`Migration journal entry ${index} is malformed.`);
    }

    const { idx, version, when, tag, breakpoints } = rawEntry;
    if (
      idx !== index ||
      (typeof version !== 'string' && typeof version !== 'number') ||
      typeof when !== 'number' ||
      !Number.isSafeInteger(when) ||
      when <= previousTimestamp ||
      typeof tag !== 'string' ||
      !/^\d{4}_[A-Za-z0-9_]+$/.test(tag) ||
      typeof breakpoints !== 'boolean' ||
      tags.has(tag)
    ) {
      throw new Error(`Migration journal entry ${index} has invalid ordering or fields.`);
    }

    tags.add(tag);
    previousTimestamp = when;
    entries.push({ idx, version, when, tag, breakpoints });
  }

  const expectedFiles = [...tags].map((tag) => `${tag}.sql`).sort();
  const actualFiles = [...sqlFileNames].sort();
  if (
    expectedFiles.length !== actualFiles.length ||
    expectedFiles.some((fileName, index) => fileName !== actualFiles[index])
  ) {
    throw new Error('Migration journal entries do not exactly match the SQL migration files.');
  }

  return entries;
}

export function loadMigrationRecords(migrationsFolder: string): MigrationRecord[] {
  const journalPath = path.join(migrationsFolder, 'meta', '_journal.json');
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as unknown;
  const sqlFileNames = fs
    .readdirSync(migrationsFolder)
    .filter((fileName) => fileName.endsWith('.sql'));
  const entries = validateMigrationJournal(journal, sqlFileNames);

  return entries.map(({ tag, when }) => {
    const migrationSql = fs.readFileSync(path.join(migrationsFolder, `${tag}.sql`));
    return {
      tag,
      folderMillis: when,
      hash: crypto.createHash('sha256').update(migrationSql).digest('hex'),
    };
  });
}

export function validateAppliedMigrationHistory(
  migrationRecords: readonly MigrationRecord[],
  appliedRecords: readonly AppliedMigrationRecord[]
): void {
  if (appliedRecords.length > migrationRecords.length) {
    throw new Error('Database migration history contains entries unknown to this source tree.');
  }

  for (const [index, applied] of appliedRecords.entries()) {
    const expected = migrationRecords[index];
    if (
      expected === undefined ||
      applied.createdAt !== expected.folderMillis ||
      applied.hash !== expected.hash
    ) {
      throw new Error(
        `Database migration history diverges from source at applied entry ${index}.`
      );
    }
  }
}

export function assertForeignKeysEnabled(value: unknown): void {
  if (value !== 1) {
    throw new Error('SQLite foreign-key enforcement is not enabled.');
  }
}

export function assertDatabaseIntegrity(
  integrityResults: readonly { integrity_check: string }[],
  foreignKeyViolations: readonly unknown[]
): void {
  if (integrityResults.length !== 1 || integrityResults[0]?.integrity_check !== 'ok') {
    throw new Error('SQLite integrity check failed.');
  }
  if (foreignKeyViolations.length > 0) {
    throw new Error('SQLite foreign-key check failed.');
  }
}

export function assertDatabaseHasNoUntrackedSchema(
  hasMigrationTable: boolean,
  applicationTableNames: readonly string[],
  appliedRecords: readonly AppliedMigrationRecord[]
): void {
  if (!hasMigrationTable && applicationTableNames.length > 0) {
    throw new Error('Database has application tables but no Drizzle migration history.');
  }
  if (hasMigrationTable && appliedRecords.length === 0 && applicationTableNames.length > 0) {
    throw new Error('Database has application tables but its Drizzle migration history is empty.');
  }
}
