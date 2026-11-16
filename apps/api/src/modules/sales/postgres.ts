import { createHash } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../db/postgres';
import * as schema from '../../db/schema.pg';
import type { PostgresDb } from '../auth/postgres';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors';
import type { CheckoutSaleInput } from './schema';

function iso(value: Date): string { return value.toISOString(); }
function isIdempotencyConflict(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth += 1) {
    if ('code' in current && current.code === '23505'
      && 'constraint' in current && current.constraint === 'sale_idempotency_org_key_unique') return true;
    current = 'cause' in current ? current.cause : undefined;
  }
  return false;
}

export function createPostgresSalesService(database: PostgresDb = db) {
  async function transactionReceipt(organizationId: string, transactionId: string) {
    const [transaction] = await database.select().from(schema.saleTransactions).where(and(
      eq(schema.saleTransactions.organizationId, organizationId), eq(schema.saleTransactions.id, transactionId),
    ));
    if (!transaction) return undefined;
    const items = await database.select().from(schema.saleItems).where(and(
      eq(schema.saleItems.organizationId, organizationId), eq(schema.saleItems.transactionId, transactionId),
    ));
    return {
      transaction: {
        id: transaction.id,
        organizationId: transaction.organizationId,
        totalPriceInCents: transaction.totalPriceInMinorUnits,
        soldAt: iso(transaction.soldAt),
        createdAt: iso(transaction.createdAt),
      },
      items: items.map((item) => ({
        id: item.id,
        transactionId: item.transactionId,
        productId: item.productId,
        quantity: item.quantity,
        unitPriceInCents: item.unitPriceInMinorUnits,
        totalPriceInCents: item.totalPriceInMinorUnits,
      })),
    };
  }

  async function list(organizationId: string, productId?: string, saleId?: string) {
    const conditions = [eq(schema.saleItems.organizationId, organizationId)];
    if (productId) conditions.push(eq(schema.saleItems.productId, productId));
    if (saleId) conditions.push(eq(schema.saleItems.id, saleId));
    const rows = await database.select({
      id: schema.saleItems.id,
      productId: schema.saleItems.productId,
      quantity: schema.saleItems.quantity,
      unitPriceInCents: schema.saleItems.unitPriceInMinorUnits,
      totalPriceInCents: schema.saleItems.totalPriceInMinorUnits,
      soldAt: schema.saleTransactions.soldAt,
      createdAt: schema.saleTransactions.createdAt,
    }).from(schema.saleItems)
      .innerJoin(schema.saleTransactions, and(
        eq(schema.saleTransactions.id, schema.saleItems.transactionId),
        eq(schema.saleTransactions.organizationId, schema.saleItems.organizationId),
      ))
      .where(and(...conditions))
      .orderBy(asc(schema.saleTransactions.soldAt), asc(schema.saleItems.id));
    return rows.map((row) => ({ ...row, soldAt: iso(row.soldAt), createdAt: iso(row.createdAt) }));
  }

  return {
    list: (organizationId: string) => list(organizationId),
    findById: async (organizationId: string, saleId: string) => (await list(organizationId, undefined, saleId))[0],
    listByProductId: (organizationId: string, productId: string) => list(organizationId, productId),
    async findTransactionById(organizationId: string, transactionId: string) {
      return transactionReceipt(organizationId, transactionId);
    },

    async checkout(organizationId: string, input: CheckoutSaleInput, idempotencyKey?: string) {
      const quantities = new Map<string, number>();
      for (const item of input.items) {
        const quantity = (quantities.get(item.productId) ?? 0) + item.quantity;
        if (!Number.isSafeInteger(quantity) || quantity > 2_147_483_647) throw new BadRequestError('Quantity is outside the supported range');
        quantities.set(item.productId, quantity);
      }
      const soldAt = input.soldAt ? new Date(input.soldAt) : undefined;
      const canonicalRequest = JSON.stringify({
        items: [...quantities].sort(([a], [b]) => a.localeCompare(b)).map(([productId, quantity]) => ({ productId, quantity })),
        soldAt: soldAt?.toISOString() ?? null,
      });
      const requestHash = createHash('sha256').update(canonicalRequest).digest('hex');

      try {
        return await database.transaction(async (tx) => {
        if (idempotencyKey) {
          // Claim before taking inventory locks. A concurrent request with this
          // key waits on the unique index and then replays the committed receipt.
          await tx.insert(schema.saleIdempotencyKeys).values({
            organizationId, key: idempotencyKey, requestHash, transactionId: null,
          });
        }
        const lines = [];
        for (const [productId, quantity] of [...quantities].sort(([a], [b]) => a.localeCompare(b))) {
          const [row] = await tx.select({
            productId: schema.products.id,
            unitPriceInCents: schema.products.unitPriceInMinorUnits,
            inventoryId: schema.inventory.id,
            stock: schema.inventory.quantity,
            reserved: schema.inventory.reservedQuantity,
          }).from(schema.products)
            .innerJoin(schema.inventory, and(
              eq(schema.inventory.productId, schema.products.id),
              eq(schema.inventory.organizationId, schema.products.organizationId),
            ))
            .where(and(eq(schema.products.id, productId), eq(schema.products.organizationId, organizationId)))
            .for('update', { of: schema.inventory });

          if (!row) throw new NotFoundError(`Product or inventory for '${productId}' not found`);
          const available = row.stock - row.reserved;
          if (available < quantity) throw new ConflictError(`Insufficient stock. Available: ${available}, requested: ${quantity}`);
          const total = row.unitPriceInCents * quantity;
          if (!Number.isSafeInteger(total) || total > 2_147_483_647) throw new BadRequestError('Sale total is outside the supported range');
          lines.push({ ...row, quantity, total });
        }

        const totalPriceInCents = lines.reduce((sum, line) => sum + line.total, 0);
        if (!Number.isSafeInteger(totalPriceInCents) || totalPriceInCents > 2_147_483_647) throw new BadRequestError('Checkout total is outside the supported range');
        const [transaction] = await tx.insert(schema.saleTransactions).values({
          organizationId,
          totalPriceInMinorUnits: totalPriceInCents,
          ...(soldAt && { soldAt }),
        }).returning();
        if (!transaction) throw new ConflictError('Sale transaction could not be created');

        const items = [];
        for (const line of lines) {
          const [updated] = await tx.update(schema.inventory)
            .set({ quantity: line.stock - line.quantity, updatedAt: new Date() })
            .where(and(
              eq(schema.inventory.id, line.inventoryId),
              eq(schema.inventory.organizationId, organizationId),
            )).returning({ id: schema.inventory.id });
          if (!updated) throw new ConflictError('Inventory changed during checkout; retry the sale');

          await tx.insert(schema.stockEvents).values({
            organizationId,
            productId: line.productId,
            eventType: 'SALE',
            quantity: line.quantity,
            reason: 'Inventory deducted for sale',
          });
          const [item] = await tx.insert(schema.saleItems).values({
            organizationId,
            transactionId: transaction.id,
            productId: line.productId,
            quantity: line.quantity,
            unitPriceInMinorUnits: line.unitPriceInCents,
            totalPriceInMinorUnits: line.total,
          }).returning();
          if (!item) throw new ConflictError('Sale item could not be created');
          items.push({
            id: item.id,
            transactionId: item.transactionId,
            productId: item.productId,
            quantity: item.quantity,
            unitPriceInCents: item.unitPriceInMinorUnits,
            totalPriceInCents: item.totalPriceInMinorUnits,
          });
        }

        if (idempotencyKey) {
          await tx.update(schema.saleIdempotencyKeys).set({ transactionId: transaction.id }).where(and(
            eq(schema.saleIdempotencyKeys.organizationId, organizationId),
            eq(schema.saleIdempotencyKeys.key, idempotencyKey),
          ));
        }

        return {
          transaction: {
            id: transaction.id,
            organizationId: transaction.organizationId,
            totalPriceInCents: transaction.totalPriceInMinorUnits,
            soldAt: iso(transaction.soldAt),
            createdAt: iso(transaction.createdAt),
          },
          items,
        };
        });
      } catch (error) {
        if (!idempotencyKey || !isIdempotencyConflict(error)) throw error;
        const [prior] = await database.select().from(schema.saleIdempotencyKeys).where(and(
          eq(schema.saleIdempotencyKeys.organizationId, organizationId),
          eq(schema.saleIdempotencyKeys.key, idempotencyKey),
        ));
        if (!prior) throw error;
        if (prior.requestHash !== requestHash) throw new ConflictError('Idempotency key was already used for a different checkout');
        if (!prior.transactionId) throw new ConflictError('Checkout request is still being processed; retry shortly');
        const receipt = await transactionReceipt(organizationId, prior.transactionId);
        if (!receipt) throw new ConflictError('Previous checkout receipt could not be reloaded');
        return receipt;
      }
    },
  };
}

export type PostgresSalesService = ReturnType<typeof createPostgresSalesService>;
