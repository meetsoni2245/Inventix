import { and, eq, ne, sql } from 'drizzle-orm';
import { db, sqlite } from '../../db';
import { inventory, products, returns, sales, stockEvents, type Return } from '../../db/schema';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors';
import type { OrganizationAccessContext } from '../organizations/repository';
import type { CreateReturnInput, UpdateReturnInput } from './schema';
import * as repository from './repository';

const allowedTransitions: Record<Return['status'], readonly Return['status'][]> = {
  pending: ['pending', 'approved', 'rejected'],
  approved: ['approved', 'received'],
  rejected: ['rejected'],
  received: ['received'],
};

function returnLines(input: CreateReturnInput) {
  return 'items' in input ? input.items : [{ productId: input.productId, quantity: input.quantity }];
}

function soldQuantity(productId: string, organizationId: string): number {
  const row = db.select({ quantity: sql<number>`coalesce(sum(${sales.quantity}), 0)` })
    .from(sales)
    .innerJoin(products, eq(sales.productId, products.id))
    .where(and(eq(sales.productId, productId), eq(products.organizationId, organizationId)))
    .get();
  return row?.quantity ?? 0;
}

function returnedQuantity(productId: string, organizationId: string, excludingId?: string): number {
  const conditions = [
    eq(returns.productId, productId),
    eq(products.organizationId, organizationId),
    ne(returns.status, 'rejected'),
  ];
  if (excludingId) conditions.push(ne(returns.id, excludingId));
  const row = db.select({ quantity: sql<number>`coalesce(sum(${returns.quantity}), 0)` })
    .from(returns)
    .innerJoin(products, eq(returns.productId, products.id))
    .where(and(...conditions))
    .get();
  return row?.quantity ?? 0;
}

export async function getReturns(organization: OrganizationAccessContext): Promise<Return[]> {
  return repository.findAll(organization.organizationId);
}

export async function getReturnById(id: string, organization: OrganizationAccessContext): Promise<Return> {
  const record = await repository.findById(id, organization.organizationId);
  if (!record) throw new NotFoundError(`Return with ID '${id}' not found`);
  return record;
}

export async function getReturnsByProductId(productId: string, organization: OrganizationAccessContext): Promise<Return[]> {
  return repository.findByProductId(productId, organization.organizationId);
}

export async function createReturn(input: CreateReturnInput, organization: OrganizationAccessContext): Promise<Return[]> {
  if (input.status !== undefined && input.status !== 'pending') {
    throw new ConflictError('Returns must be created with pending status');
  }
  const lines = returnLines(input);
  const organizationId = organization.organizationId;
  const transaction = sqlite.transaction(() => {
    const records: Return[] = [];
    for (const line of lines) {
      const product = db.select({ id: products.id }).from(products)
        .where(and(eq(products.id, line.productId), eq(products.organizationId, organizationId))).get();
      if (!product) throw new NotFoundError(`Product with ID '${line.productId}' not found`);
      const stock = db.select({ id: inventory.id }).from(inventory)
        .where(eq(inventory.productId, line.productId)).get();
      if (!stock) throw new NotFoundError(`Inventory for product '${line.productId}' not found`);
      const availableToReturn = soldQuantity(line.productId, organizationId) - returnedQuantity(line.productId, organizationId);
      if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > availableToReturn) {
        throw new ConflictError(`Return quantity exceeds eligible sold quantity for product '${line.productId}'`);
      }
      const record = db.insert(returns).values({
        productId: line.productId,
        quantity: line.quantity,
        reason: input.reason,
        returnedAt: input.returnedAt,
        status: 'pending',
      }).returning().get();
      if (!record) throw new ConflictError('Return could not be created');
      records.push(record);
    }
    return records;
  });
  return transaction.immediate();
}

export async function updateReturn(id: string, input: UpdateReturnInput, organization: OrganizationAccessContext): Promise<Return> {
  const transaction = sqlite.transaction(() => {
    const record = db.select({ returnRecord: returns }).from(returns)
      .innerJoin(products, eq(returns.productId, products.id))
      .where(and(eq(returns.id, id), eq(products.organizationId, organization.organizationId))).get()?.returnRecord;
    if (!record) throw new NotFoundError(`Return with ID '${id}' not found`);
    if (input.status && !allowedTransitions[record.status].includes(input.status)) {
      throw new ConflictError(`Cannot change return status from '${record.status}' to '${input.status}'`);
    }
    if (record.status === 'received' && Object.keys(input).length > 0) {
      throw new ConflictError('A received return cannot be changed');
    }
    const nextQuantity = input.quantity ?? record.quantity;
    if (nextQuantity !== record.quantity) {
      const eligible = soldQuantity(record.productId, organization.organizationId)
        - returnedQuantity(record.productId, organization.organizationId, record.id);
      if (nextQuantity > eligible) throw new ConflictError('Return quantity exceeds eligible sold quantity');
    }

    if (input.status === 'received') {
      if (record.status !== 'approved') throw new ConflictError('A return must be approved before it is received');
      const stock = db.select().from(inventory).where(eq(inventory.productId, record.productId)).get();
      if (!stock) throw new NotFoundError(`Inventory for product '${record.productId}' not found`);
      const nextStock = stock.quantity + record.quantity;
      if (!Number.isSafeInteger(nextStock)) throw new BadRequestError('Inventory quantity is outside the supported range');
      const updated = db.update(inventory).set({ quantity: nextStock, updatedAt: sql`(CURRENT_TIMESTAMP)` })
        .where(eq(inventory.id, stock.id)).returning().get();
      if (!updated) throw new ConflictError('Inventory could not be updated');
      const event = db.insert(stockEvents).values({
        productId: record.productId,
        eventType: 'RETURN',
        quantity: record.quantity,
        reason: input.reason ?? record.reason ?? 'Approved customer return received',
      }).returning().get();
      if (!event) throw new ConflictError('Stock event could not be created');
    }

    const updated = db.update(returns).set(input).where(eq(returns.id, id)).returning().get();
    if (!updated) throw new ConflictError('Return could not be updated');
    return updated;
  });
  return transaction.immediate();
}

export async function deleteReturn(id: string, organization: OrganizationAccessContext): Promise<Return> {
  const transaction = sqlite.transaction(() => {
    const record = db.select({ returnRecord: returns }).from(returns)
      .innerJoin(products, eq(returns.productId, products.id))
      .where(and(eq(returns.id, id), eq(products.organizationId, organization.organizationId))).get()?.returnRecord;
    if (!record) throw new NotFoundError(`Return with ID '${id}' not found`);
    if (record.status === 'received') throw new ConflictError('A received return cannot be deleted');
    const deleted = db.delete(returns).where(eq(returns.id, id)).returning().get();
    if (!deleted) throw new NotFoundError(`Return with ID '${id}' not found`);
    return deleted;
  });
  return transaction.immediate();
}
