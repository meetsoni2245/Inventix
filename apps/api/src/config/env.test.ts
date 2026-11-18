import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { env } from './env';

const API_ROOT = path.resolve(__dirname, '..', '..');

function runWithCleanEnv(customEnv: Record<string, string | undefined>): {
  status: number;
  stdout: string;
  stderr: string;
} {
  const cleanEnv: Record<string, string> = {
    PATH: process.env.PATH || '',
    SYSTEMROOT: process.env.SYSTEMROOT || '',
    TEMP: process.env.TEMP || '',
    TMP: process.env.TMP || '',
    APPDATA: process.env.APPDATA || '',
    LOCALAPPDATA: process.env.LOCALAPPDATA || '',
    SQL_SSL: '',
    SQL_SSL_REJECT_UNAUTHORIZED: '',
    SQL_SSL_CA: '',
    SQL_SSL_CERT: '',
    SQL_SSL_KEY: '',
    DATABASE_URL: '',
    ADMIN_DATABASE_URL: '',
    SQL_HOST: '',
    SQL_DB_NAME: '',
    SQL_USER: '',
    SQL_PASSWORD: '',
    SQL_ADMIN_USER: '',
    SQL_ADMIN_PASSWORD: '',
  };

  for (const [key, val] of Object.entries(customEnv)) {
    if (val !== undefined) {
      cleanEnv[key] = val;
    }
  }

  try {
    const stdout = execFileSync(
      process.execPath,
      ['-r', 'tsx', '-e', 'require("./src/config/env")'],
      {
        cwd: API_ROOT,
        env: cleanEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
      }
    );
    return { status: 0, stdout, stderr: '' };
  } catch (error: unknown) {
    const err = error as { status?: number; stdout?: Buffer | string; stderr?: Buffer | string };
    return {
      status: err.status ?? 1,
      stdout: err.stdout?.toString() ?? '',
      stderr: err.stderr?.toString() ?? '',
    };
  }
}

describe('environment validation (in-process test mode)', () => {
  it('loads successfully in test mode without Cloud SQL credentials', () => {
    assert.equal(env.NODE_ENV, 'test');
    assert.equal(env.PORT, 3000);
    assert.equal(env.CORS_ORIGIN, 'http://localhost:5173');
  });

  it('exposes Cloud SQL runtime configuration fields', () => {
    assert.equal(env.SQL_HOST, undefined);
    assert.equal(env.SQL_DB_NAME, undefined);
    assert.equal(env.SQL_USER, undefined);
    assert.equal(env.SQL_PASSWORD, undefined);
  });

  it('exposes Cloud SQL admin configuration fields', () => {
    assert.equal(env.SQL_ADMIN_USER, undefined);
    assert.equal(env.SQL_ADMIN_PASSWORD, undefined);
  });

  it('exposes SSL configuration fields', () => {
    assert.equal(env.SQL_SSL, undefined);
    assert.equal(env.SQL_SSL_CA, undefined);
    assert.equal(env.SQL_SSL_CERT, undefined);
    assert.equal(env.SQL_SSL_KEY, undefined);
    assert.equal(env.SQL_SSL_REJECT_UNAUTHORIZED, undefined);
  });

  it('includes resolved JWT secret', () => {
    assert.ok(typeof env.JWT_SECRET === 'string');
    assert.ok(env.JWT_SECRET.length >= 32);
  });

  it('includes AI service configuration defaults', () => {
    assert.equal(env.AI_SERVICE_URL, 'http://localhost:8000');
    assert.equal(env.AI_SERVICE_JWT_ISSUER, 'inventix-api');
    assert.equal(env.AI_SERVICE_JWT_AUDIENCE, 'inventix-ai-service');
  });
});

describe('environment validation rules (isolated child process)', () => {
  it('fails when PostgreSQL configuration is completely missing in non-test mode', () => {
    const result = runWithCleanEnv({
      NODE_ENV: 'development',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /PostgreSQL configuration requires/);
  });

  it('succeeds with complete Cloud SQL runtime variables', () => {
    const result = runWithCleanEnv({
      NODE_ENV: 'development',
      SQL_HOST: '127.0.0.1',
      SQL_DB_NAME: 'inventix',
      SQL_USER: 'inventix_app',
      SQL_PASSWORD: 'secretpassword123',
    });
    assert.equal(result.status, 0);
  });

  it('fails when Cloud SQL runtime variables are incomplete', () => {
    const result = runWithCleanEnv({
      NODE_ENV: 'development',
      SQL_HOST: '127.0.0.1',
      SQL_DB_NAME: 'inventix',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Cloud SQL requires SQL_HOST, SQL_DB_NAME, SQL_USER, and SQL_PASSWORD/);
  });

  it('fails when Cloud SQL admin variables are incomplete', () => {
    const result = runWithCleanEnv({
      NODE_ENV: 'development',
      SQL_HOST: '127.0.0.1',
      SQL_DB_NAME: 'inventix',
      SQL_USER: 'inventix_app',
      SQL_PASSWORD: 'secretpassword123',
      SQL_ADMIN_USER: 'inventix_admin',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /set both SQL_ADMIN_USER and SQL_ADMIN_PASSWORD/);
  });

  it('fails in production when Cloud SQL is used but admin credentials are not provided', () => {
    const result = runWithCleanEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'a'.repeat(32),
      AI_SERVICE_JWT_SECRET_FILE: '',
      AI_SERVICE_JWT_SECRET: 'b'.repeat(32),
      SQL_HOST: '127.0.0.1',
      SQL_DB_NAME: 'inventix',
      SQL_USER: 'runtime_user',
      SQL_PASSWORD: 'secretpassword123',
      // No SQL_ADMIN_USER or SQL_ADMIN_PASSWORD
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Cloud SQL in production requires separate SQL_ADMIN_USER and SQL_ADMIN_PASSWORD/);
  });

  it('fails in production if SQL_USER equals SQL_ADMIN_USER', () => {
    const result = runWithCleanEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'a'.repeat(32),
      AI_SERVICE_JWT_SECRET_FILE: '',
      AI_SERVICE_JWT_SECRET: 'b'.repeat(32),
      SQL_HOST: '127.0.0.1',
      SQL_DB_NAME: 'inventix',
      SQL_USER: 'same_user',
      SQL_PASSWORD: 'secretpassword123',
      SQL_ADMIN_USER: 'same_user',
      SQL_ADMIN_PASSWORD: 'adminpassword456',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /SQL_USER and SQL_ADMIN_USER must be separate accounts in production/);
  });

  it('succeeds in production when SQL_USER and SQL_ADMIN_USER are different', () => {
    const result = runWithCleanEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'a'.repeat(32),
      AI_SERVICE_JWT_SECRET_FILE: '',
      AI_SERVICE_JWT_SECRET: 'b'.repeat(32),
      SQL_HOST: '127.0.0.1',
      SQL_DB_NAME: 'inventix',
      SQL_USER: 'runtime_user',
      SQL_PASSWORD: 'secretpassword123',
      SQL_ADMIN_USER: 'admin_user',
      SQL_ADMIN_PASSWORD: 'adminpassword456',
    });
    assert.equal(result.status, 0, `stderr: ${result.stderr}`);
  });

  it('fails in production if SQL_SSL is set to false', () => {
    const result = runWithCleanEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'a'.repeat(32),
      AI_SERVICE_JWT_SECRET_FILE: '',
      AI_SERVICE_JWT_SECRET: 'b'.repeat(32),
      SQL_HOST: '127.0.0.1',
      SQL_DB_NAME: 'inventix',
      SQL_USER: 'runtime_user',
      SQL_PASSWORD: 'secretpassword123',
      SQL_ADMIN_USER: 'admin_user',
      SQL_ADMIN_PASSWORD: 'adminpassword456',
      SQL_SSL: 'false',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /SQL_SSL cannot be "false" in production/);
  });

  it('fails in production if SQL_SSL_REJECT_UNAUTHORIZED is set to false', () => {
    const result = runWithCleanEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'a'.repeat(32),
      AI_SERVICE_JWT_SECRET_FILE: '',
      AI_SERVICE_JWT_SECRET: 'b'.repeat(32),
      SQL_HOST: '127.0.0.1',
      SQL_DB_NAME: 'inventix',
      SQL_USER: 'runtime_user',
      SQL_PASSWORD: 'secretpassword123',
      SQL_ADMIN_USER: 'admin_user',
      SQL_ADMIN_PASSWORD: 'adminpassword456',
      SQL_SSL_REJECT_UNAUTHORIZED: 'false',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /SQL_SSL_REJECT_UNAUTHORIZED cannot be "false" in production/);
  });

  it('allows SQL_SSL=false and SQL_SSL_REJECT_UNAUTHORIZED=false in development', () => {
    const result = runWithCleanEnv({
      NODE_ENV: 'development',
      SQL_HOST: '127.0.0.1',
      SQL_DB_NAME: 'inventix',
      SQL_USER: 'runtime_user',
      SQL_PASSWORD: 'secretpassword123',
      SQL_SSL: 'false',
      SQL_SSL_REJECT_UNAUTHORIZED: 'false',
    });
    assert.equal(result.status, 0);
  });

  it('fails when SQL_SSL_CERT is provided without SQL_SSL_KEY', () => {
    const result = runWithCleanEnv({
      NODE_ENV: 'development',
      SQL_HOST: '127.0.0.1',
      SQL_DB_NAME: 'inventix',
      SQL_USER: 'runtime_user',
      SQL_PASSWORD: 'secretpassword123',
      SQL_SSL_CERT: './secrets/client-cert.pem',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /SQL_SSL_CERT and SQL_SSL_KEY must both be set/);
  });

  it('fails when SQL_SSL_KEY is provided without SQL_SSL_CERT', () => {
    const result = runWithCleanEnv({
      NODE_ENV: 'development',
      SQL_HOST: '127.0.0.1',
      SQL_DB_NAME: 'inventix',
      SQL_USER: 'runtime_user',
      SQL_PASSWORD: 'secretpassword123',
      SQL_SSL_KEY: './secrets/client-key.pem',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /SQL_SSL_CERT and SQL_SSL_KEY must both be set/);
  });

  it('validates ADMIN_DATABASE_URL scheme', () => {
    const invalidResult = runWithCleanEnv({
      NODE_ENV: 'development',
      DATABASE_URL: 'postgresql://localhost:5432/inventix',
      ADMIN_DATABASE_URL: 'mysql://localhost:3306/inventix',
    });
    assert.notEqual(invalidResult.status, 0);
    assert.match(invalidResult.stderr, /ADMIN_DATABASE_URL must be a PostgreSQL connection URL/);

    const validResult = runWithCleanEnv({
      NODE_ENV: 'development',
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/inventix',
      ADMIN_DATABASE_URL: 'postgresql://admin:secret@localhost:5432/inventix',
    });
    assert.equal(validResult.status, 0);
  });

  it('fails in production if DATABASE_URL equals ADMIN_DATABASE_URL', () => {
    const result = runWithCleanEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'a'.repeat(32),
      AI_SERVICE_JWT_SECRET_FILE: '',
      AI_SERVICE_JWT_SECRET: 'b'.repeat(32),
      DATABASE_URL: 'postgresql://same_user:pass@34.93.1.2:5432/inventix',
      ADMIN_DATABASE_URL: 'postgresql://same_user:pass@34.93.1.2:5432/inventix',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /DATABASE_URL and ADMIN_DATABASE_URL must be separate in production/);
  });

  it('succeeds in production when DATABASE_URL and ADMIN_DATABASE_URL are separate', () => {
    const result = runWithCleanEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'a'.repeat(32),
      AI_SERVICE_JWT_SECRET_FILE: '',
      AI_SERVICE_JWT_SECRET: 'b'.repeat(32),
      DATABASE_URL: 'postgresql://runtime_user:pass1@34.93.1.2:5432/inventix',
      ADMIN_DATABASE_URL: 'postgresql://admin_user:pass2@34.93.1.2:5432/inventix',
    });
    assert.equal(result.status, 0, `stderr: ${result.stderr}`);
  });
});
