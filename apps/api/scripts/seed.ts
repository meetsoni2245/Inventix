import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import dotenv from 'dotenv';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import {
  inventory,
  products,
  purchaseOrders,
  sales,
  stockEvents,
  suppliers,
} from '../src/db/schema';
import { DEFAULT_DATABASE_PATH, TEST_DB_PATH } from '../src/utils/test-db-guard';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const apiRoot = path.resolve(__dirname, '..');
export const repoRoot = path.resolve(apiRoot, '../..');

dotenv.config({ path: path.join(apiRoot, '.env') });

function getConfiguredDatabasePath(): string | undefined {
  const configuredDatabaseUrl = process.env.DATABASE_URL ?? '';
  return configuredDatabaseUrl.trim()
    ? path.resolve(repoRoot, configuredDatabaseUrl.trim())
    : undefined;
}

const DEMO_PREFIX = 'inventix-demo';

export const DEMO_SUPPLIERS = [
  {
    id: 'd0000001-0000-4000-8000-000000000001',
    name: 'Northwind Hardware Supply',
    email: 'orders@northwind-hardware.example',
    phone: '555-0101',
    address: '100 Supply Yard Rd',
  },
  {
    id: 'd0000001-0000-4000-8000-000000000002',
    name: 'Lakeside Plastics Ltd',
    email: 'sales@lakeside-plastics.example',
    phone: '555-0102',
    address: '42 Harbor Industrial Park',
  },
] as const;

export const DEMO_PRODUCTS = [
  {
    id: 'd0000002-0000-4000-8000-000000000001',
    name: 'Water Filter Cartridge',
    sku: `${DEMO_PREFIX}-FILTER-01`,
    description: 'Replacement cartridge for standard housing',
    category: 'Filters',
    barcode: `${DEMO_PREFIX}-BC-FILTER-01`,
    unitPriceInCents: 2499,
    quantity: 42,
    reservedQuantity: 0,
    reorderLevel: 10,
    receivedQuantity: 50,
    soldQuantity: 8,
  },
  {
    id: 'd0000002-0000-4000-8000-000000000002',
    name: '3/4 Inch Garden Hose',
    sku: `${DEMO_PREFIX}-HOSE-02`,
    description: '50 ft reinforced garden hose',
    category: 'Hoses',
    barcode: `${DEMO_PREFIX}-BC-HOSE-02`,
    unitPriceInCents: 1899,
    quantity: 30,
    reservedQuantity: 0,
    reorderLevel: 8,
    receivedQuantity: 30,
    soldQuantity: 0,
  },
  {
    id: 'd0000002-0000-4000-8000-000000000003',
    name: 'Ball Valve 1 Inch',
    sku: `${DEMO_PREFIX}-VALVE-03`,
    description: 'Full-port brass ball valve',
    category: 'Valves',
    barcode: `${DEMO_PREFIX}-BC-VALVE-03`,
    unitPriceInCents: 1299,
    quantity: 15,
    reservedQuantity: 5,
    reorderLevel: 5,
    receivedQuantity: 15,
    soldQuantity: 0,
  },
] as const;

export const DEMO_PURCHASE_ORDERS = [
  {
    id: 'd0000003-0000-4000-8000-000000000001',
    supplierId: DEMO_SUPPLIERS[0].id,
    productId: DEMO_PRODUCTS[0].id,
    quantity: 20,
    unitPriceInCents: 1800,
    status: 'pending' as const,
  },
  {
    id: 'd0000003-0000-4000-8000-000000000002',
    supplierId: DEMO_SUPPLIERS[1].id,
    productId: DEMO_PRODUCTS[2].id,
    quantity: 12,
    unitPriceInCents: 900,
    status: 'pending' as const,
  },
] as const;

export const DEMO_SALES = [
  {
    id: 'd0000004-0000-4000-8000-000000000001',
    productId: DEMO_PRODUCTS[0].id,
    quantity: DEMO_PRODUCTS[0].soldQuantity,
    unitPriceInCents: DEMO_PRODUCTS[0].unitPriceInCents,
    soldAt: '2026-09-15 10:30:00',
  },
] as const;

export const DEMO_STOCK_EVENTS = [
  {
    id: 'd0000005-0000-4000-8000-000000000001',
    productId: DEMO_PRODUCTS[0].id,
    eventType: 'STOCK_IN',
    quantity: DEMO_PRODUCTS[0].receivedQuantity,
    reason: 'Demo opening stock',
  },
  {
    id: 'd0000005-0000-4000-8000-000000000002',
    productId: DEMO_PRODUCTS[0].id,
    eventType: 'SALE',
    quantity: DEMO_PRODUCTS[0].soldQuantity,
    reason: 'Inventory deducted for sale',
  },
  {
    id: 'd0000005-0000-4000-8000-000000000003',
    productId: DEMO_PRODUCTS[1].id,
    eventType: 'STOCK_IN',
    quantity: DEMO_PRODUCTS[1].receivedQuantity,
    reason: 'Demo opening stock',
  },
  {
    id: 'd0000005-0000-4000-8000-000000000004',
    productId: DEMO_PRODUCTS[2].id,
    eventType: 'STOCK_IN',
    quantity: DEMO_PRODUCTS[2].receivedQuantity,
    reason: 'Demo opening stock',
  },
] as const;

function demoOnHandFromEvents(productId: string): number {
  let onHand = 0;

  for (const event of DEMO_STOCK_EVENTS) {
    if (event.productId !== productId) {
      continue;
    }

    if (event.eventType === 'STOCK_IN') {
      onHand += event.quantity;
    } else if (event.eventType === 'SALE') {
      onHand -= event.quantity;
    }
  }

  return onHand;
}

export function assertDemoInvariants(): void {
  for (const product of DEMO_PRODUCTS) {
    if (product.reservedQuantity > product.quantity) {
      throw new Error(
        `Demo inventory invalid for ${product.sku}: reservedQuantity > quantity`
      );
    }

    if (product.quantity !== product.receivedQuantity - product.soldQuantity) {
      throw new Error(
        `Demo inventory invalid for ${product.sku}: quantity must equal receivedQuantity - soldQuantity`
      );
    }

    if (product.quantity !== demoOnHandFromEvents(product.id)) {
      throw new Error(
        `Demo inventory invalid for ${product.sku}: quantity must match demo stock events`
      );
    }
  }

  for (const order of DEMO_PURCHASE_ORDERS) {
    if (order.status !== 'pending') {
      throw new Error('Demo purchase orders must be created with status pending');
    }
  }
}

export function assertCompatibleExistingState(db: ReturnType<typeof drizzle>): void {
  for (const supplier of DEMO_SUPPLIERS) {
    const existing = db
      .select()
      .from(suppliers)
      .where(eq(suppliers.id, supplier.id))
      .get();

    if (
      existing &&
      (existing.name !== supplier.name ||
        existing.email !== supplier.email ||
        existing.phone !== supplier.phone ||
        existing.address !== supplier.address)
    ) {
      throw new Error(
        `Demo supplier ${supplier.id} already exists with conflicting values; refusing to overwrite.`
      );
    }
  }

  for (const product of DEMO_PRODUCTS) {
    const existingById = db.select().from(products).where(eq(products.id, product.id)).get();
    const existingBySku = db.select().from(products).where(eq(products.sku, product.sku)).get();
    const existingByBarcode = db
      .select()
      .from(products)
      .where(eq(products.barcode, product.barcode))
      .get();

    if (existingBySku && existingBySku.id !== product.id) {
      throw new Error(
        `SKU ${product.sku} already exists on product ${existingBySku.id}; refusing to overwrite. Use a different SKU or remove that product before seeding.`
      );
    }

    if (existingByBarcode && existingByBarcode.id !== product.id) {
      throw new Error(
        `Barcode ${product.barcode} already exists on product ${existingByBarcode.id}; refusing to overwrite. Use a different barcode or remove that product before seeding.`
      );
    }

    if (existingById && existingBySku && existingById.id !== existingBySku.id) {
      throw new Error(
        `Demo product id ${product.id} and SKU ${product.sku} point at different rows; refusing to overwrite.`
      );
    }

    if (
      existingById &&
      (existingById.sku !== product.sku ||
        existingById.barcode !== product.barcode ||
        existingById.name !== product.name ||
        existingById.description !== product.description ||
        existingById.category !== product.category ||
        existingById.unitPriceInCents !== product.unitPriceInCents)
    ) {
      throw new Error(
        `Demo product ${product.id} already exists with conflicting properties; refusing to overwrite.`
      );
    }

    const existingInventory = db
      .select()
      .from(inventory)
      .where(eq(inventory.productId, product.id))
      .get();

    if (existingInventory) {
      if (existingInventory.reservedQuantity > existingInventory.quantity) {
        throw new Error(
          `Existing inventory for ${product.sku} has reservedQuantity ${existingInventory.reservedQuantity} > quantity ${existingInventory.quantity}; refusing to seed.`
        );
      }

      const expectedDemoInventoryId = product.id.replace('d0000002', 'd0000006');
      if (existingInventory.id !== expectedDemoInventoryId) {
        throw new Error(
          `Existing inventory for ${product.sku} has unexpected id ${existingInventory.id}; expected ${expectedDemoInventoryId}. Refusing to seed.`
        );
      }

      if (
        existingInventory.quantity !== product.quantity ||
        existingInventory.reservedQuantity !== product.reservedQuantity ||
        existingInventory.reorderLevel !== product.reorderLevel
      ) {
        throw new Error(
          `Cannot seed ${product.sku}: existing inventory quantity/reservedQuantity/reorderLevel conflict with demo values; refusing to overwrite.`
        );
      }
    }

    const demoInventoryId = product.id.replace('d0000002', 'd0000006');
    const existingInventoryById = db
      .select()
      .from(inventory)
      .where(eq(inventory.id, demoInventoryId))
      .get();

    if (existingInventoryById && existingInventoryById.productId !== product.id) {
      throw new Error(
        `Demo inventory id ${demoInventoryId} already belongs to product ${existingInventoryById.productId}; refusing to overwrite.`
      );
    }
  }

  for (const order of DEMO_PURCHASE_ORDERS) {
    const existing = db
      .select()
      .from(purchaseOrders)
      .where(eq(purchaseOrders.id, order.id))
      .get();

    const expectedTotal = order.quantity * order.unitPriceInCents;

    if (
      existing &&
      (existing.supplierId !== order.supplierId ||
        existing.productId !== order.productId ||
        existing.quantity !== order.quantity ||
        existing.unitPriceInCents !== order.unitPriceInCents ||
        existing.totalPriceInCents !== expectedTotal ||
        existing.status !== order.status)
    ) {
      throw new Error(
        `Demo purchase order ${order.id} already exists with conflicting values; refusing to overwrite.`
      );
    }
  }

  for (const sale of DEMO_SALES) {
    if (sale.quantity < 1) {
      continue;
    }

    const existing = db.select().from(sales).where(eq(sales.id, sale.id)).get();
    const expectedTotal = sale.quantity * sale.unitPriceInCents;

    if (
      existing &&
      (existing.productId !== sale.productId ||
        existing.quantity !== sale.quantity ||
        existing.unitPriceInCents !== sale.unitPriceInCents ||
        existing.totalPriceInCents !== expectedTotal ||
        existing.soldAt !== sale.soldAt)
    ) {
      throw new Error(
        `Demo sale ${sale.id} already exists with different product/quantity/price/soldAt values; refusing to overwrite.`
      );
    }
  }

  for (const event of DEMO_STOCK_EVENTS) {
    const existing = db.select().from(stockEvents).where(eq(stockEvents.id, event.id)).get();

    if (
      existing &&
      (existing.productId !== event.productId ||
        existing.eventType !== event.eventType ||
        existing.quantity !== event.quantity ||
        existing.reason !== event.reason)
    ) {
      throw new Error(
        `Demo stock event ${event.id} already exists with different product/type/quantity/reason values; refusing to overwrite.`
      );
    }
  }
}

const VALID_DB_EXTENSIONS = new Set(['.db', '.sqlite', '.sqlite3']);

function normalizeDbPath(targetPath: string): string {
  const resolved = path.resolve(targetPath.trim());
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function getAuthorizedSeedTargets(): Set<string> {
  return new Set([
    normalizeDbPath(DEFAULT_DATABASE_PATH),
    normalizeDbPath(TEST_DB_PATH),
  ]);
}

type SeedFileIdentity = { dev: bigint; ino: bigint };

export type SeedTargetValidationTestOptions = {
  protectedPaths?: readonly string[];
};

function assertSeedTargetTestOptionsAllowed(
  env: NodeJS.ProcessEnv,
  options?: SeedTargetValidationTestOptions
): void {
  if (options && 'authorizedTargets' in options) {
    throw new Error(
      'Seed target validation test options cannot override authorized repository targets.'
    );
  }

  if (options && env.NODE_ENV !== 'test') {
    throw new Error('Seed target validation test options require NODE_ENV="test".');
  }
}

function assertReliableSeedFileIdentity(identity: SeedFileIdentity, filePath: string): void {
  if (identity.dev === 0n || identity.ino === 0n) {
    throw new Error(`Cannot establish reliable file identity for "${filePath}".`);
  }
}

function assertExistingSeedTargetPathIsSafe(resolved: string): void {
  const parentPath = path.dirname(resolved);
  try {
    const parentStats = fs.lstatSync(parentPath);
    if (parentStats.isSymbolicLink()) {
      throw new Error(`Seed safety: Database parent "${parentPath}" is a symbolic link.`);
    }
    if (!parentStats.isDirectory()) {
      throw new Error(`Seed safety: Database parent "${parentPath}" is not a directory.`);
    }
    if (normalizeDbPath(fs.realpathSync(parentPath)) !== normalizeDbPath(parentPath)) {
      throw new Error(`Seed safety: Database parent "${parentPath}" resolves through a symbolic link.`);
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return;
    }
    throw error;
  }

  try {
    const candidateStats = fs.lstatSync(resolved);
    if (candidateStats.isSymbolicLink()) {
      throw new Error(`Seed safety: Database target "${resolved}" is a symbolic link.`);
    }
    if (!candidateStats.isFile()) {
      throw new Error(`Seed safety: Database target "${resolved}" is not a regular file.`);
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return;
    }
    throw error;
  }
}

function readExistingSeedFileIdentity(filePath: string): SeedFileIdentity | undefined {
  try {
    const linkStats = fs.lstatSync(filePath);
    if (linkStats.isSymbolicLink()) {
      throw new Error(`Seed safety: Protected database "${filePath}" is a symbolic link.`);
    }
    if (!linkStats.isFile()) {
      throw new Error(`Seed safety: Protected database "${filePath}" is not a regular file.`);
    }
    const stats = fs.statSync(filePath, { bigint: true });
    const identity = { dev: stats.dev, ino: stats.ino };
    assertReliableSeedFileIdentity(identity, filePath);
    return identity;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

function assertTemporaryTargetDoesNotAliasProtectedDatabase(
  candidatePath: string,
  protectedPaths: readonly string[]
): void {
  const candidateIdentity = readExistingSeedFileIdentity(candidatePath);
  if (candidateIdentity === undefined) {
    return;
  }

  for (const protectedPath of protectedPaths) {
    const protectedIdentity = readExistingSeedFileIdentity(path.resolve(protectedPath));
    if (
      protectedIdentity &&
      candidateIdentity.dev === protectedIdentity.dev &&
      candidateIdentity.ino === protectedIdentity.ino
    ) {
      throw new Error(
        `Seed safety: Temporary database "${candidatePath}" aliases protected database "${protectedPath}".`
      );
    }
  }
}

export function isTemporaryTestDatabase(
  targetPath: string,
  protectedPaths: readonly string[] = [...getAuthorizedSeedTargets()]
): boolean {
  try {
    const resolved = path.resolve(targetPath);
    const filename = path.basename(resolved);
    // Must be the exact expected filename
    if (filename !== 'test-isolated-seed.db') {
      return false;
    }
    // Resolve parent directory safely
    const parentDir = path.dirname(resolved);
    const realParent = fs.realpathSync(parentDir);
    const sysTemp = os.tmpdir();
    const realSysTemp = fs.realpathSync(sysTemp);

    assertExistingSeedTargetPathIsSafe(resolved);

    // Parent must be directly under the system temp directory
    const relative = path.relative(realSysTemp, realParent);
    // Reject if it escapes temp or is nested more than one level
    if (relative.startsWith('..') || path.isAbsolute(relative) || relative.includes(path.sep)) {
      return false;
    }
    // Parent directory name must start with the required prefix
    const parentBase = path.basename(realParent);
    if (!parentBase.startsWith('inventix-seed-isolated-')) {
      return false;
    }
    // Ensure the resolved file stays within the isolated directory (no symlink race)
    // Only perform this check if the file exists; otherwise, the path is acceptable
    if (fs.existsSync(resolved)) {
      const realTarget = fs.realpathSync(resolved);
      const realTargetParent = path.dirname(realTarget);
      if (realTargetParent !== realParent) {
        return false;
      }
    }
    assertTemporaryTargetDoesNotAliasProtectedDatabase(resolved, protectedPaths);
    return true;
  } catch {
    return false;
  }
}

export function validateSeedTarget(
  targetDbPath: string,
  env: NodeJS.ProcessEnv = process.env,
  options?: SeedTargetValidationTestOptions
): string {
  assertSeedTargetTestOptionsAllowed(env, options);

  if (!targetDbPath || typeof targetDbPath !== 'string' || !targetDbPath.trim()) {
    throw new Error('Seed safety: Database target path must be a non-empty string.');
  }

  const nodeEnv = (env.NODE_ENV ?? '').trim().toLowerCase();
  if (nodeEnv === 'production') {
    throw new Error(
      'Seed safety: Cannot seed database when NODE_ENV is set to "production". Refusing to run.'
    );
  }

  const resolved = path.resolve(targetDbPath.trim());
  const filename = path.basename(resolved).toLowerCase();
  const ext = path.extname(filename);

  if (!VALID_DB_EXTENSIONS.has(ext)) {
    throw new Error(
      `Seed safety: Database target "${resolved}" does not have a valid database extension (.db, .sqlite, .sqlite3). Refusing to run.`
    );
  }

  const isProductionTarget =
    /(?:^|[._-])(?:prod|production|live)(?:[._-]|$)/i.test(filename) ||
    /(?:^|[\\/])(?:prod|production)(?:[\\/]|$)/i.test(resolved);

  if (isProductionTarget) {
    throw new Error(
      `Seed safety: Database target "${resolved}" appears to be a production database. Refusing to seed demo data.`
    );
  }

  const normalized = normalizeDbPath(resolved);
  const authorized = getAuthorizedSeedTargets();

  if (authorized.has(normalized)) {
    if (normalized === normalizeDbPath(TEST_DB_PATH) && env.NODE_ENV !== 'test') {
      throw new Error(
        'Seed safety: The integration test database requires NODE_ENV to be exactly "test".'
      );
    }
    if (normalized === normalizeDbPath(DEFAULT_DATABASE_PATH) && env.NODE_ENV === 'test') {
      throw new Error(
        'Seed safety: The development database cannot be seeded when NODE_ENV is set to "test".'
      );
    }
    assertExistingSeedTargetPathIsSafe(resolved);
    return resolved;
  }

  if (env.NODE_ENV !== 'test') {
    throw new Error(
      'Seed safety: Temporary database targets require NODE_ENV to be exactly "test".'
    );
  }

  if (
    !isTemporaryTestDatabase(
      resolved,
      options?.protectedPaths ?? [...getAuthorizedSeedTargets()]
    )
  ) {
    throw new Error(
      `Seed safety: Database target "${resolved}" is not an authorized seed target. Seeding demo data is restricted to authorized repository development and test databases.`
    );
  }

  return resolved;
}

export function seedDatabase(targetDbPath?: string): { inserted: number; skipped: number } {
  const resolvedTarget = targetDbPath ?? getConfiguredDatabasePath();
  if (!resolvedTarget) {
    throw new Error(
      'Seed safety: No seed target provided. Set DATABASE_URL or pass a target path to seedDatabase(). Seeding is restricted to authorized repository development and test databases.'
    );
  }
  const validatedDbPath = validateSeedTarget(resolvedTarget);

  assertDemoInvariants();

  if (!fs.existsSync(validatedDbPath)) {
    throw new Error(
      `Database not found at ${validatedDbPath}. Run API migrations before seeding.`
    );
  }

  const finalDbPath = validateSeedTarget(validatedDbPath);
  const sqlite = new Database(finalDbPath, { fileMustExist: true });

  try {
    sqlite.pragma('foreign_keys = ON');
    const db = drizzle(sqlite);

    const summary = {
      inserted: 0,
      skipped: 0,
    };

    const recordInsert = (existed: boolean): void => {
      if (existed) {
        summary.skipped += 1;
      } else {
        summary.inserted += 1;
      }
    };

    const transaction = sqlite.transaction(() => {
      assertCompatibleExistingState(db);

      for (const supplier of DEMO_SUPPLIERS) {
        const existing = db
          .select()
          .from(suppliers)
          .where(eq(suppliers.id, supplier.id))
          .get();

        if (!existing) {
          db.insert(suppliers).values(supplier).run();
        }
        recordInsert(Boolean(existing));
      }

      for (const product of DEMO_PRODUCTS) {
        const existingById = db
          .select()
          .from(products)
          .where(eq(products.id, product.id))
          .get();
        const existingBySku = db
          .select()
          .from(products)
          .where(eq(products.sku, product.sku))
          .get();

        if (existingBySku && existingBySku.id !== product.id) {
          throw new Error(
            `SKU ${product.sku} already exists on product ${existingBySku.id}; refusing to overwrite`
          );
        }

        if (!existingById) {
          db.insert(products)
            .values({
              id: product.id,
              name: product.name,
              sku: product.sku,
              description: product.description,
              category: product.category,
              barcode: product.barcode,
              unitPriceInCents: product.unitPriceInCents,
            })
            .run();
        }
        recordInsert(Boolean(existingById));

        const existingInventory = db
          .select()
          .from(inventory)
          .where(eq(inventory.productId, product.id))
          .get();

        if (!existingInventory) {
          db.insert(inventory)
            .values({
              id: product.id.replace('d0000002', 'd0000006'),
              productId: product.id,
              quantity: product.quantity,
              reservedQuantity: product.reservedQuantity,
              reorderLevel: product.reorderLevel,
            })
            .run();
        }
        recordInsert(Boolean(existingInventory));
      }

      for (const order of DEMO_PURCHASE_ORDERS) {
        const existing = db
          .select()
          .from(purchaseOrders)
          .where(eq(purchaseOrders.id, order.id))
          .get();

        if (!existing) {
          db.insert(purchaseOrders)
            .values({
              ...order,
              totalPriceInCents: order.quantity * order.unitPriceInCents,
            })
            .run();
        }
        recordInsert(Boolean(existing));
      }

      for (const sale of DEMO_SALES) {
        if (sale.quantity < 1) {
          continue;
        }

        const existing = db.select().from(sales).where(eq(sales.id, sale.id)).get();

        if (!existing) {
          db.insert(sales)
            .values({
              ...sale,
              totalPriceInCents: sale.quantity * sale.unitPriceInCents,
            })
            .run();
        }
        recordInsert(Boolean(existing));
      }

      for (const event of DEMO_STOCK_EVENTS) {
        const existing = db
          .select()
          .from(stockEvents)
          .where(eq(stockEvents.id, event.id))
          .get();

        if (!existing) {
          db.insert(stockEvents).values(event).run();
        }
        recordInsert(Boolean(existing));
      }
    });

    transaction();
    console.log(
      `Demo seed complete at ${finalDbPath}. inserted=${summary.inserted} skipped=${summary.skipped}`
    );
    return summary;
  } finally {
    sqlite.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  seedDatabase();
}
