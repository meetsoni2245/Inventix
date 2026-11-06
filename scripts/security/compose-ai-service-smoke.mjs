import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(root, 'apps/api/package.json'));
const Database = require('better-sqlite3');
const jwt = require('jsonwebtoken');
const projectName = `inventix-ai-smoke-${process.pid}`;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-ai-smoke-'));
const secretsDir = path.join(tempDir, 'secrets');
const databaseDir = path.join(tempDir, 'database');
const activeSecretPath = path.join(secretsDir, 'active');
const previousSecretPath = path.join(secretsDir, 'previous');
const userSecret = randomBytes(48).toString('hex');
const activeSecret = randomBytes(48).toString('hex');
const previousSecret = randomBytes(48).toString('hex');
const originalEnvironment = {
  AI_SERVICE_JWT_SECRET_FILE: process.env.AI_SERVICE_JWT_SECRET_FILE,
  AI_SERVICE_JWT_PREVIOUS_SECRET_FILE: process.env.AI_SERVICE_JWT_PREVIOUS_SECRET_FILE,
  AI_SERVICE_JWT_ISSUER: process.env.AI_SERVICE_JWT_ISSUER,
  AI_SERVICE_JWT_AUDIENCE: process.env.AI_SERVICE_JWT_AUDIENCE,
  JWT_SECRET: process.env.JWT_SECRET,
  AI_SMOKE_DATABASE_DIR: process.env.AI_SMOKE_DATABASE_DIR,
};

fs.mkdirSync(secretsDir, { recursive: true, mode: 0o700 });
fs.mkdirSync(databaseDir, { recursive: true, mode: 0o700 });
fs.writeFileSync(activeSecretPath, activeSecret, { mode: 0o600 });
fs.writeFileSync(previousSecretPath, previousSecret, { mode: 0o600 });

process.env.AI_SERVICE_JWT_SECRET_FILE = activeSecretPath;
process.env.AI_SERVICE_JWT_ISSUER = 'inventix-api';
process.env.AI_SERVICE_JWT_AUDIENCE = 'inventix-ai-service';
process.env.JWT_SECRET = userSecret;
process.env.AI_SMOKE_DATABASE_DIR = databaseDir;
delete process.env.AI_SERVICE_JWT_PREVIOUS_SECRET_FILE;

const overridePath = path.join(tempDir, 'compose.smoke.yaml');
const mountPath = (value) => value.replaceAll('\\', '/');
fs.writeFileSync(
  overridePath,
  [
    'services:',
    '  ai-service:',
    `    container_name: ${projectName}-ai-service`,
    '    ports:',
    '      - "127.0.0.1::8000"',
    '  api:',
    `    container_name: ${projectName}-api`,
    '    ports:',
    '      - "127.0.0.1::3000"',
    '    environment:',
    '      - DATABASE_URL=/app/database/smoke.db',
    '    volumes:',
    '      - type: bind',
    `        source: "${mountPath(databaseDir)}"`,
    '        target: /app/database',
    '        bind:',
    '          create_host_path: false',
    '',
  ].join('\n'),
  'utf8'
);

let composeFiles = ['-f', 'compose.yaml', '-f', overridePath];
let composeIsRunning = false;

function runDocker(args, { allowFailure = false, capture = false } = {}) {
  const result = spawnSync('docker', ['compose', '--project-name', projectName, ...composeFiles, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 600_000,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error || (result.status !== 0 && !allowFailure)) {
    const operation = args.slice(0, 3).join(' ');
    const safeDetails = (result.stderr || result.stdout || '')
      .replaceAll(activeSecret, '[redacted]')
      .replaceAll(previousSecret, '[redacted]')
      .replaceAll(userSecret, '[redacted]')
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(0, 4)
      .join(' ');
    throw new Error(`Docker Compose smoke operation failed: ${operation}${safeDetails ? ` (${safeDetails})` : ''}`);
  }
  return capture ? result.stdout.trim() : result.status === 0;
}

function assertComposeServiceConfiguration() {
  const rendered = runDocker(['config', '--format', 'json'], { capture: true });
  const configuration = JSON.parse(rendered);
  for (const serviceName of ['api', 'ai-service']) {
    const service = configuration.services[serviceName];
    assert.ok(
      service.secrets.some((secret) => secret.source === 'ai_service_jwt_secret'),
      `${serviceName} must mount the shared service secret`
    );
  }
  const frontend = configuration.services.web;
  assert.ok(!frontend.secrets?.some((secret) => secret.source === 'ai_service_jwt_secret'));
  assert.ok(!JSON.stringify(frontend.environment ?? {}).includes('AI_SERVICE_JWT_SECRET'));
  const apiDatabaseMount = configuration.services.api.volumes.find(
    (volume) => volume.target === '/app/database'
  );
  assert.equal(apiDatabaseMount?.source, mountPath(databaseDir));
  console.log('PASS: only Express and FastAPI receive the mounted service secret');
  console.log('PASS: smoke deployment mounts only the disposable database fixture');
}

function assertMissingSecretFailsCompose() {
  const result = spawnSync(
    'docker',
    ['compose', '--project-name', projectName, '-f', 'compose.yaml', '-f', overridePath, 'config', '--quiet'],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, AI_SERVICE_JWT_SECRET_FILE: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  assert.notEqual(result.status, 0, 'Compose must reject a missing service secret file');
  console.log('PASS: Compose rejects missing service-secret configuration');
}

function createDatabaseFixture() {
  const databasePath = path.join(databaseDir, 'smoke.db');
  const database = new Database(databasePath);
  database.pragma('foreign_keys = ON');
  const migrationsDir = path.join(root, 'apps/api/drizzle');
  const migrationFiles = fs
    .readdirSync(migrationsDir)
    .filter((name) => /^\d+_.+\.sql$/.test(name))
    .sort();
  for (const migrationFile of migrationFiles) {
    const migration = fs.readFileSync(path.join(migrationsDir, migrationFile), 'utf8');
    for (const statement of migration.split('--> statement-breakpoint')) {
      if (statement.trim()) database.exec(statement);
    }
  }

  const userId = randomUUID();
  const organizationId = randomUUID();
  const otherOrganizationId = randomUUID();
  const productId = randomUUID();
  const otherProductId = randomUUID();
  database
    .prepare('INSERT INTO users (id, name, email, password_hash, role, is_active) VALUES (?, ?, ?, ?, ?, 1)')
    .run(userId, 'AI smoke user', `${userId}@example.test`, 'unused-smoke-password-hash', 'user');
  const insertOrganization = database.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)');
  insertOrganization.run(organizationId, 'AI smoke tenant');
  insertOrganization.run(otherOrganizationId, 'AI isolation tenant');
  database
    .prepare(
      'INSERT INTO organization_memberships (id, organization_id, user_id, role, status) VALUES (?, ?, ?, ?, ?)'
    )
    .run(randomUUID(), organizationId, userId, 'Owner', 'active');
  const insertProduct = database.prepare(
    'INSERT INTO products (id, organization_id, name, sku, unit_price_in_cents) VALUES (?, ?, ?, ?, ?)'
  );
  insertProduct.run(productId, organizationId, 'AI smoke product', `SMOKE-${productId}`, 250);
  insertProduct.run(otherProductId, otherOrganizationId, 'Other tenant product', `SMOKE-${otherProductId}`, 250);
  const insertInventory = database.prepare(
    'INSERT INTO inventory (id, product_id, quantity, reserved_quantity, reorder_level) VALUES (?, ?, ?, ?, ?)'
  );
  insertInventory.run(randomUUID(), productId, 20, 0, 5);
  insertInventory.run(randomUUID(), otherProductId, 20, 0, 5);
  const insertSale = database.prepare(
    'INSERT INTO sales (id, product_id, quantity, unit_price_in_cents, total_price_in_cents, sold_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  for (let day = 1; day <= 5; day++) {
    const date = new Date(Date.now() - day * 86_400_000).toISOString().slice(0, 10);
    insertSale.run(randomUUID(), productId, 2, 250, 500, `${date} 10:00:00`);
  }
  database.close();
  return { userId, organizationId, productId, otherProductId };
}

async function waitForHealth(url, label) {
  const timeoutAt = Date.now() + 180_000;
  while (Date.now() < timeoutAt) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // The service may still be starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`${label} did not become healthy`);
}

function publishedUrl(service, containerPort) {
  const binding = runDocker(['port', service, String(containerPort)], { capture: true });
  const match = binding.match(/:(\d+)(?:\r?\n|$)/);
  assert.ok(match, `${service} must publish a local smoke-test port`);
  return `http://127.0.0.1:${match[1]}`;
}

function serviceToken(secret, organizationId, expiresIn = 30) {
  return jwt.sign(
    { organization_id: organizationId },
    secret,
    {
      algorithm: 'HS256',
      subject: 'inventix-api',
      issuer: 'inventix-api',
      audience: 'inventix-ai-service',
      expiresIn,
    }
  );
}

async function postAi(aiUrl, token, organizationId = 'smoke-org') {
  const headers = { 'Content-Type': 'application/json' };
  if (token !== undefined) headers.Authorization = `Bearer ${token}`;
  if (organizationId !== undefined) headers['X-Organization-ID'] = organizationId;
  try {
    return await fetch(`${aiUrl}/forecast`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ sales: [] }),
    });
  } catch {
    throw new Error('FastAPI smoke request failed');
  }
}

async function verifyFastApiAuthentication(aiUrl, activeKey, previousKey) {
  const missing = await postAi(aiUrl, undefined);
  assert.equal(missing.status, 401, 'Missing service JWT must be rejected');

  const invalid = await postAi(aiUrl, serviceToken('not-the-active-service-key-with-32-bytes', 'smoke-org'));
  assert.equal(invalid.status, 401, 'Invalid-signature service JWT must be rejected');

  const expired = await postAi(aiUrl, serviceToken(activeKey, 'smoke-org', -10));
  assert.equal(expired.status, 401, 'Expired service JWT must be rejected');

  const wrongOrganization = await postAi(
    aiUrl,
    serviceToken(activeKey, 'signed-org'),
    'header-org'
  );
  assert.equal(wrongOrganization.status, 403, 'Mismatched organization context must be rejected');

  const valid = await postAi(aiUrl, serviceToken(activeKey, 'smoke-org'));
  assert.equal(valid.status, 200, 'A valid signed service request must reach the forecast handler');

  const wrongKey = await postAi(aiUrl, serviceToken(previousKey, 'smoke-org'));
  assert.equal(wrongKey.status, 401, 'Unconfigured previous service key must be rejected');
  console.log('PASS: FastAPI HTTP auth rejects missing, invalid, expired, mismatched and unconfigured keys');
}

async function verifyExpressOriginatedRequest(apiUrl, fixture) {
  const userToken = jwt.sign(
    { sub: fixture.userId, role: 'user', email: 'smoke@example.test' },
    userSecret,
    { algorithm: 'HS256', expiresIn: '5m' }
  );
  const headers = {
    Authorization: `Bearer ${userToken}`,
    'Content-Type': 'application/json',
    'X-Organization-ID': fixture.organizationId,
  };
  const response = await fetch(`${apiUrl}/api/ai/forecast/${fixture.productId}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ forecastHorizonDays: 2 }),
  });
  assert.equal(response.status, 200, 'Express must forward an authenticated request to FastAPI');
  await response.json();

  const crossTenant = await fetch(`${apiUrl}/api/ai/forecast/${fixture.otherProductId}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ forecastHorizonDays: 2 }),
  });
  assert.equal(crossTenant.status, 404, 'Express must preserve organization-scoped product access');
  console.log('PASS: Express-originated AI request succeeds and cross-tenant product access is denied');
}

async function verifyRotation(aiUrl) {
  const accepted = await postAi(aiUrl, serviceToken(previousSecret, 'rotation-org'), 'rotation-org');
  assert.equal(accepted.status, 200, 'FastAPI must accept the explicitly configured previous key during rotation');
  console.log('PASS: FastAPI accepts the explicitly configured previous key during rotation');
}

function verifyExpressRejectsReusedUserJwtSecret() {
  const command = [
    "process.env.JWT_SECRET=require('node:fs').readFileSync('/run/secrets/ai_service_jwt_secret','utf8');",
    "try { require('/app/apps/api/dist/config/env.js'); process.exitCode=1; }",
    "catch (error) { process.exitCode=error?.message === 'Invalid environment variables' ? 0 : 2; }",
  ].join(' ');
  runDocker(['exec', '-T', 'api', 'node', '-e', command]);
  console.log('PASS: Express refuses a service secret reused as the user JWT secret');
}

async function startCompose(rotation = false) {
  composeFiles = ['-f', 'compose.yaml', '-f', overridePath];
  if (rotation) composeFiles.push('-f', 'compose.rotation.yaml');
  composeIsRunning = true;
  runDocker(['up', '-d', '--build', 'ai-service', 'api']);
  const aiUrl = publishedUrl('ai-service', 8000);
  const apiUrl = publishedUrl('api', 3000);
  await waitForHealth(`${aiUrl}/health`, 'FastAPI');
  await waitForHealth(`${apiUrl}/health`, 'Express');
  return { aiUrl, apiUrl };
}

async function stopCompose() {
  if (composeIsRunning) {
    runDocker(['down', '--remove-orphans']);
    composeIsRunning = false;
  }
}

async function main() {
  assertComposeServiceConfiguration();
  assertMissingSecretFailsCompose();
  const fixture = createDatabaseFixture();

  const normal = await startCompose();
  assert.equal((await fetch(`${normal.aiUrl}/health`)).status, 200);
  assert.equal((await fetch(`${normal.apiUrl}/health`)).status, 200);
  console.log('PASS: both Compose services started and public health checks respond');
  verifyExpressRejectsReusedUserJwtSecret();
  await verifyFastApiAuthentication(normal.aiUrl, activeSecret, previousSecret);
  await verifyExpressOriginatedRequest(normal.apiUrl, fixture);

  await stopCompose();
  process.env.AI_SERVICE_JWT_PREVIOUS_SECRET_FILE = previousSecretPath;
  const rotating = await startCompose(true);
  await verifyRotation(rotating.aiUrl);
  await verifyExpressOriginatedRequest(rotating.apiUrl, fixture);

  await stopCompose();
  delete process.env.AI_SERVICE_JWT_PREVIOUS_SECRET_FILE;
  const completed = await startCompose(false);
  const removedPrevious = await postAi(
    completed.aiUrl,
    serviceToken(previousSecret, 'rotation-org'),
    'rotation-org'
  );
  assert.equal(removedPrevious.status, 401, 'Removing the previous key must revoke its acceptance');
  console.log('PASS: removing the previous key rejects its still-signed token');
  await verifyExpressOriginatedRequest(completed.apiUrl, fixture);
  console.log('PASS: Compose smoke suite completed using isolated disposable fixtures');
}

try {
  await main();
} finally {
  try {
    await stopCompose();
  } finally {
    for (const [name, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
