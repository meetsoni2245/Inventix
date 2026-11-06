import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createInterface } from 'node:readline/promises';
import {
  DEFAULT_DATABASE_PATH,
  DRIZZLE_MIGRATIONS_PATH,
  resolveDatabasePath,
} from '../src/config/database-path';
import { loadEnvironmentFiles } from '../src/config/env-loader';
import {
  assertDatabaseHasNoUntrackedSchema,
  assertDatabaseIntegrity,
  assertForeignKeysEnabled,
  loadMigrationRecords,
  validateAppliedMigrationHistory,
  validateMigrationTarget,
  type AppliedMigrationRecord,
} from './migration-safety';

async function confirmNonDefaultTarget(targetPath: string): Promise<string | undefined> {
  if (targetPath === DEFAULT_DATABASE_PATH) {
    return undefined;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      'Non-default migration targets require an interactive terminal and exact-path confirmation.'
    );
  }

  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await prompt.question(
      `Migration target override. Type this exact resolved path to continue:\n${targetPath}\n> `
    );
  } finally {
    prompt.close();
  }
}

function verifyExistingMigrationHistory(
  sqlite: Database.Database,
  migrationRecords: ReturnType<typeof loadMigrationRecords>
): void {
  const historyObject = sqlite
    .prepare("SELECT type FROM sqlite_master WHERE name = ?")
    .get('__drizzle_migrations') as { type: string } | undefined;

  if (historyObject && historyObject.type !== 'table') {
    throw new Error('Database migration-history object is not a table.');
  }

  const applicationTables = sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> ?"
    )
    .all('__drizzle_migrations')
    .map((row) => (row as { name: string }).name);

  const appliedRows = historyObject
    ? (sqlite
        .prepare('SELECT hash, created_at FROM "__drizzle_migrations" ORDER BY created_at ASC')
        .all() as Array<{ hash: string; created_at: number }>)
    : [];
  const appliedRecords: AppliedMigrationRecord[] = appliedRows.map((row) => ({
    hash: row.hash,
    createdAt: Number(row.created_at),
  }));

  assertDatabaseHasNoUntrackedSchema(Boolean(historyObject), applicationTables, appliedRecords);
  validateAppliedMigrationHistory(migrationRecords, appliedRecords);
}

async function runMigration(): Promise<void> {
  loadEnvironmentFiles();

  const requestedPath = resolveDatabasePath(process.env.DATABASE_URL);
  const confirmation = await confirmNonDefaultTarget(requestedPath);
  const dbPath = validateMigrationTarget(
    requestedPath,
    DEFAULT_DATABASE_PATH,
    confirmation
  );
  const migrationRecords = loadMigrationRecords(DRIZZLE_MIGRATIONS_PATH);

  let sqlite: Database.Database | undefined;
  try {
    sqlite = new Database(dbPath, { fileMustExist: true });
    sqlite.pragma('foreign_keys = ON');
    assertForeignKeysEnabled(sqlite.pragma('foreign_keys', { simple: true }));

    verifyExistingMigrationHistory(sqlite, migrationRecords);
    assertDatabaseIntegrity(
      sqlite.pragma('integrity_check') as Array<{ integrity_check: string }>,
      sqlite.pragma('foreign_key_check') as unknown[]
    );
    await migrate(drizzle(sqlite), { migrationsFolder: DRIZZLE_MIGRATIONS_PATH });

    const integrityResults = sqlite.pragma('integrity_check') as Array<{
      integrity_check: string;
    }>;
    const foreignKeyViolations = sqlite.pragma('foreign_key_check') as unknown[];
    assertDatabaseIntegrity(integrityResults, foreignKeyViolations);
    console.log('Database migration completed successfully.');
  } finally {
    sqlite?.close();
  }
}

runMigration().catch((error: unknown) => {
  if (error instanceof Error) {
    console.error('Migration failed:', error.message);
  } else {
    console.error('Migration failed due to an unknown error.');
  }
  process.exitCode = 1;
});
