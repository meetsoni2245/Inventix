import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { loadEnvironmentFiles } from './env-loader';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function createEnvFixture(): { directory: string; apiEnvPath: string; rootEnvPath: string } {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-env-test-'));
  temporaryDirectories.push(directory);
  return {
    directory,
    apiEnvPath: path.join(directory, 'api.env'),
    rootEnvPath: path.join(directory, 'root.env'),
  };
}

describe('loadEnvironmentFiles', () => {
  it('preserves inherited values and applies API values before root fallbacks', () => {
    const fixture = createEnvFixture();
    fs.writeFileSync(
      fixture.apiEnvPath,
      'API_ONLY=api\nSHARED=api\nFILE_SHARED=api\nEMPTY_OVERRIDE=from-file\nDATABASE_URL=database/api.db\n',
      'utf8'
    );
    fs.writeFileSync(
      fixture.rootEnvPath,
      'ROOT_ONLY=root\nSHARED=root\nFILE_SHARED=root\nEMPTY_OVERRIDE=root\nDATABASE_URL=database/root.db\n',
      'utf8'
    );
    const target: NodeJS.ProcessEnv = {
      PROCESS_ONLY: 'inherited',
      SHARED: 'inherited',
      EMPTY_OVERRIDE: '',
      DATABASE_URL: 'database/process.db',
    };

    loadEnvironmentFiles(target, fixture);

    assert.equal(target.PROCESS_ONLY, 'inherited');
    assert.equal(target.API_ONLY, 'api');
    assert.equal(target.ROOT_ONLY, 'root');
    assert.equal(target.SHARED, 'inherited');
    assert.equal(target.FILE_SHARED, 'api');
    assert.equal(target.EMPTY_OVERRIDE, '');
    assert.equal(target.DATABASE_URL, 'database/process.db');
  });

  it('uses the API file before the root file and keeps empty assignments explicit', () => {
    const fixture = createEnvFixture();
    fs.writeFileSync(
      fixture.apiEnvPath,
      'DATABASE_URL=database/first.db\nDATABASE_URL=\nAPI_ONLY=api\n',
      'utf8'
    );
    fs.writeFileSync(
      fixture.rootEnvPath,
      'DATABASE_URL=database/root.db\nROOT_ONLY=root\n',
      'utf8'
    );
    const target: NodeJS.ProcessEnv = {};

    loadEnvironmentFiles(target, fixture);

    assert.equal(target.DATABASE_URL, '');
    assert.equal(target.API_ONLY, 'api');
    assert.equal(target.ROOT_ONLY, 'root');
  });

  it('tolerates missing files and ignores dotenv-unparseable lines', () => {
    const fixture = createEnvFixture();
    fs.writeFileSync(fixture.rootEnvPath, 'NOT_AN_ASSIGNMENT\nROOT_ONLY=root\n', 'utf8');
    const target: NodeJS.ProcessEnv = {};

    loadEnvironmentFiles(target, {
      apiEnvPath: fixture.apiEnvPath,
      rootEnvPath: fixture.rootEnvPath,
    });

    assert.equal(target.ROOT_ONLY, 'root');
    assert.equal(target.NOT_AN_ASSIGNMENT, undefined);
  });

  it('leaves configuration unchanged when both optional files are missing', () => {
    const fixture = createEnvFixture();
    const target: NodeJS.ProcessEnv = { EXISTING: 'process' };

    loadEnvironmentFiles(target, fixture);

    assert.deepEqual(target, { EXISTING: 'process' });
  });

  it('rejects a malformed DATABASE_URL instead of falling through to the root file', () => {
    const fixture = createEnvFixture();
    fs.writeFileSync(fixture.apiEnvPath, 'DATABASE_URL\n', 'utf8');
    fs.writeFileSync(fixture.rootEnvPath, 'DATABASE_URL=database/root.db\n', 'utf8');

    assert.throws(
      () => loadEnvironmentFiles({}, fixture),
      /Malformed DATABASE_URL assignment/
    );
  });

  it('does not parse lower-precedence DATABASE_URL values after a process override', () => {
    const fixture = createEnvFixture();
    fs.writeFileSync(fixture.apiEnvPath, 'DATABASE_URL\n', 'utf8');
    fs.writeFileSync(fixture.rootEnvPath, 'ROOT_ONLY=root\n', 'utf8');
    const target: NodeJS.ProcessEnv = { DATABASE_URL: 'database/process.db' };

    loadEnvironmentFiles(target, fixture);

    assert.equal(target.DATABASE_URL, 'database/process.db');
    assert.equal(target.ROOT_ONLY, 'root');
  });

  it('fails explicitly when an environment file cannot be read', () => {
    const fixture = createEnvFixture();
    assert.throws(
      () =>
        loadEnvironmentFiles({}, {
          apiEnvPath: fixture.directory,
          rootEnvPath: fixture.rootEnvPath,
        }),
      /Unable to read environment file/
    );
  });
});
