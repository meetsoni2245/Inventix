import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  assertDatabaseHasNoUntrackedSchema,
  assertDatabaseIntegrity,
  assertForeignKeysEnabled,
  validateAppliedMigrationHistory,
  validateMigrationJournal,
  validateMigrationTarget,
  type MigrationRecord,
} from './migration-safety';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function createFixture(): { directory: string; canonicalPath: string; overridePath: string } {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-migration-safety-'));
  temporaryDirectories.push(directory);
  const canonicalPath = path.join(directory, 'database', 'inventix.db');
  fs.mkdirSync(path.dirname(canonicalPath));
  fs.writeFileSync(canonicalPath, 'placeholder', 'utf8');
  const overridePath = path.join(directory, 'custom', 'alternate.db');
  fs.mkdirSync(path.dirname(overridePath));
  fs.writeFileSync(overridePath, 'placeholder', 'utf8');
  return { directory, canonicalPath, overridePath };
}

const JOURNAL = {
  dialect: 'sqlite',
  entries: [
    { idx: 0, version: '6', when: 100, tag: '0000_initial', breakpoints: true },
    { idx: 1, version: '6', when: 200, tag: '0001_followup', breakpoints: true },
  ],
};

const MIGRATIONS: MigrationRecord[] = [
  { tag: '0000_initial', folderMillis: 100, hash: 'hash-0' },
  { tag: '0001_followup', folderMillis: 200, hash: 'hash-1' },
];

describe('migration target validation', () => {
  it('accepts an existing canonical regular file', () => {
    const { canonicalPath } = createFixture();
    assert.equal(
      validateMigrationTarget(canonicalPath, canonicalPath),
      canonicalPath
    );
  });

  it('rejects a missing target', () => {
    const { directory, canonicalPath } = createFixture();
    assert.throws(
      () => validateMigrationTarget(path.join(directory, 'missing.db'), canonicalPath),
      /does not exist/
    );
  });

  it('rejects a directory target', () => {
    const { directory, canonicalPath } = createFixture();
    const directoryTarget = path.join(directory, 'directory.db');
    fs.mkdirSync(directoryTarget);
    assert.throws(
      () => validateMigrationTarget(directoryTarget, canonicalPath),
      /existing regular file/
    );
  });

  it('rejects symbolic-link targets and parents', () => {
    const { directory, canonicalPath, overridePath } = createFixture();
    const linkedTarget = path.join(directory, 'linked.db');
    const linkedParent = path.join(directory, 'linked-parent');
    const linkedParentTarget = path.join(linkedParent, path.basename(overridePath));
    const realLstat = fs.lstatSync;
    const symbolicLinkStats = {
      isSymbolicLink: () => true,
      isFile: () => false,
    };
    assert.throws(
      () =>
        validateMigrationTarget(linkedTarget, canonicalPath, undefined, {
          lstatSync: (candidate) =>
            candidate === linkedTarget ? symbolicLinkStats : realLstat(candidate),
        }),
      /symbolic link/
    );
    assert.throws(
      () =>
        validateMigrationTarget(linkedParentTarget, canonicalPath, linkedParentTarget, {
          lstatSync: (candidate) => {
            if (candidate === linkedParentTarget) {
              return realLstat(overridePath);
            }
            if (candidate === linkedParent) {
              return symbolicLinkStats;
            }
            return realLstat(candidate);
          },
        }),
      /symbolic link/
    );
  });

  it('requires exact resolved-path confirmation for an existing override', () => {
    const { canonicalPath, overridePath } = createFixture();
    assert.throws(
      () => validateMigrationTarget(overridePath, canonicalPath),
      /exact resolved path/
    );
    assert.throws(
      () => validateMigrationTarget(overridePath, canonicalPath, `${overridePath}.other`),
      /exact resolved path/
    );
    assert.equal(
      validateMigrationTarget(overridePath, canonicalPath, overridePath),
      overridePath
    );
  });

  it('rejects invalid and relative target paths', () => {
    const { canonicalPath } = createFixture();
    assert.throws(() => validateMigrationTarget('relative.db', canonicalPath), /absolute/);
    assert.throws(() => validateMigrationTarget('bad\0path.db', canonicalPath), /invalid/);
  });
});

describe('migration source and applied-history validation', () => {
  it('accepts a contiguous journal matching its SQL files', () => {
    assert.equal(
      validateMigrationJournal(JOURNAL, ['0000_initial.sql', '0001_followup.sql']).length,
      2
    );
  });

  it('rejects journal gaps, non-monotonic timestamps, and mismatched migration files', () => {
    const gap = structuredClone(JOURNAL);
    gap.entries[1].idx = 3;
    assert.throws(
      () => validateMigrationJournal(gap, ['0000_initial.sql', '0001_followup.sql']),
      /invalid ordering/
    );

    const timestamp = structuredClone(JOURNAL);
    timestamp.entries[1].when = 100;
    assert.throws(
      () => validateMigrationJournal(timestamp, ['0000_initial.sql', '0001_followup.sql']),
      /invalid ordering/
    );

    assert.throws(
      () => validateMigrationJournal(JOURNAL, ['0000_initial.sql', 'orphan.sql']),
      /exactly match/
    );
  });

  it('accepts only a contiguous applied-history prefix with matching timestamps and hashes', () => {
    validateAppliedMigrationHistory(MIGRATIONS, [
      { createdAt: 100, hash: 'hash-0' },
      { createdAt: 200, hash: 'hash-1' },
    ]);
    validateAppliedMigrationHistory(MIGRATIONS, [{ createdAt: 100, hash: 'hash-0' }]);

    assert.throws(
      () => validateAppliedMigrationHistory(MIGRATIONS, [{ createdAt: 200, hash: 'hash-1' }]),
      /diverges/
    );
    assert.throws(
      () => validateAppliedMigrationHistory(MIGRATIONS, [{ createdAt: 100, hash: 'wrong' }]),
      /diverges/
    );
    assert.throws(
      () =>
        validateAppliedMigrationHistory(MIGRATIONS, [
          { createdAt: 100, hash: 'hash-0' },
          { createdAt: 200, hash: 'hash-1' },
          { createdAt: 300, hash: 'unknown' },
        ]),
      /unknown/
    );
  });

  it('rejects application schema without corresponding migration history', () => {
    assert.doesNotThrow(() => assertDatabaseHasNoUntrackedSchema(false, [], []));
    assert.throws(
      () => assertDatabaseHasNoUntrackedSchema(false, ['users'], []),
      /no Drizzle migration history/
    );
    assert.throws(
      () => assertDatabaseHasNoUntrackedSchema(true, ['users'], []),
      /history is empty/
    );
  });

  it('validates foreign-key setup and post-migration integrity results', () => {
    assert.doesNotThrow(() => assertForeignKeysEnabled(1));
    assert.throws(() => assertForeignKeysEnabled(0), /not enabled/);
    assert.doesNotThrow(() => assertDatabaseIntegrity([{ integrity_check: 'ok' }], []));
    assert.throws(
      () => assertDatabaseIntegrity([{ integrity_check: 'ok' }], [{}]),
      /foreign-key check/
    );
    assert.throws(
      () => assertDatabaseIntegrity([{ integrity_check: 'corrupt' }], []),
      /integrity check/
    );
  });
});
