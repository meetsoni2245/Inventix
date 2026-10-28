const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execSync } = require('node:child_process');
const Database = require('better-sqlite3');
const { drizzle } = require('drizzle-orm/better-sqlite3');
const { migrate } = require('drizzle-orm/better-sqlite3/migrator');

const rootDir = path.resolve(__dirname, '..');
const migrationsFolder = path.resolve(rootDir, 'apps/api', 'drizzle');

const SIDECAR_EXTENSIONS = ['', '-wal', '-shm', '-journal'];

// Create unique temporary directory for this run using Node.js built-in API
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventix-seed-isolated-'));
const testDb = path.join(tempDir, 'test-isolated-seed.db');

function cleanupTempDir(dirPath, dbPath) {
  const errors = [];
  for (const ext of SIDECAR_EXTENSIONS) {
    const file = `${dbPath}${ext}`;
    try {
      if (fs.existsSync(file)) {
        fs.unlinkSync(file);
      }
    } catch (err) {
      errors.push(err);
    }
  }

  try {
    if (fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true });
    }
  } catch (err) {
    errors.push(err);
  }

  if (errors.length > 0) {
    const summary = errors.map((e) => e.message).join('; ');
    throw new Error(`Failed to clean up temporary directory or sidecars: ${summary}`);
  }
}

function readSeededRows(db) {
  return {
    suppliers: db
      .prepare('SELECT id, name, email, phone, address FROM suppliers ORDER BY id')
      .all(),
    products: db
      .prepare(
        'SELECT id, organization_id, name, sku, description, category, barcode, unit_price_in_cents FROM products ORDER BY id'
      )
      .all(),
    inventory: db
      .prepare(
        'SELECT id, product_id, quantity, reserved_quantity, reorder_level FROM inventory ORDER BY id'
      )
      .all(),
    purchaseOrders: db
      .prepare(
        'SELECT id, supplier_id, product_id, quantity, unit_price_in_cents, total_price_in_cents, status FROM purchase_orders ORDER BY id'
      )
      .all(),
    sales: db
      .prepare(
        'SELECT id, product_id, quantity, unit_price_in_cents, total_price_in_cents, sold_at FROM sales ORDER BY id'
      )
      .all(),
    stockEvents: db
      .prepare('SELECT id, product_id, event_type, quantity, reason FROM stock_events ORDER BY id')
      .all(),
  };
}

let testError = null;

try {
  // Initialize SQLite schema inside the unique temporary database
  const isolated = new Database(testDb);
  try {
    isolated.exec('PRAGMA foreign_keys = ON');
    migrate(drizzle(isolated), { migrationsFolder });
  } finally {
    isolated.close();
  }
  console.log('Isolated DB created from schema at', testDb);

  const env = {
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: testDb,
  };

  const out1 = execSync('npm run db:seed', { env, cwd: rootDir }).toString();
  console.log('Run 1 (initial seed):', out1.trim());

  const firstDb = new Database(testDb);
  let firstSeedSnapshot;
  try {
    firstSeedSnapshot = readSeededRows(firstDb);
  } finally {
    firstDb.close();
  }

  const out2 = execSync('npm run db:seed', { env, cwd: rootDir }).toString();
  console.log('Run 2 (idempotent re-seed):', out2.trim());

  // Re-open only after the seed process (and its connection) has exited.
  const verifyDb = new Database(testDb);
  let secondSeedSnapshot;
  try {
    secondSeedSnapshot = readSeededRows(verifyDb);
  } finally {
    verifyDb.close();
  }

  assert.deepStrictEqual(
    secondSeedSnapshot,
    firstSeedSnapshot,
    'seeded table rows changed after the idempotent re-seed'
  );

  const supCount = secondSeedSnapshot.suppliers.length;
  const pCount = secondSeedSnapshot.products.length;
  const iCount = secondSeedSnapshot.inventory.length;
  const sCount = secondSeedSnapshot.sales.length;

  console.log(
    `Verified counts: suppliers=${supCount}, products=${pCount}, inventory=${iCount}, sales=${sCount}`
  );

  assert.equal(supCount, 2, 'expected 2 demo suppliers');
  assert.equal(pCount, 3, 'expected 3 demo products');
  assert.equal(iCount, 3, 'expected 3 demo inventory rows');
  assert.equal(sCount, 1, 'expected 1 demo sale');
} catch (err) {
  testError = err;
  throw err;
} finally {
  try {
    cleanupTempDir(tempDir, testDb);
    console.log('Cleaned up temporary directory:', tempDir);
  } catch (cleanupErr) {
    console.error('Cleanup error:', cleanupErr.message);
    if (!testError) {
      throw cleanupErr;
    }
  }
}
