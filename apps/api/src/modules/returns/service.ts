import { eq, sql } from 'drizzle-orm';
import { db, sqlite } from '../../db';
import {
  inventory,
  products,
  returns,
  stockEvents,
  type NewReturn,
  type Return,
} from '../../db/schema';
import { ConflictError, NotFoundError } from '../../utils/errors';
import * as repository from './repository';

export async function getReturns(): Promise<Return[]> {
  return repository.findAll();
}

export async function getReturnById(id: string): Promise<Return> {
  const returnRecord = await repository.findById(id);

  if (!returnRecord) {
    throw new NotFoundError(`Return with ID '${id}' not found`);
  }

  return returnRecord;
}

export async function getReturnsByProductId(productId: string): Promise<Return[]> {
  return repository.findByProductId(productId);
}

export async function createReturn(data: NewReturn): Promise<Return> {
  let createdReturn: Return | undefined;

  const transaction = sqlite.transaction(() => {
    const product = db.select().from(products).where(eq(products.id, data.productId)).get();

    if (!product) {
      throw new NotFoundError(`Product with ID '${data.productId}' not found`);
    }

    const stock = db.select().from(inventory).where(eq(inventory.productId, data.productId)).get();

    if (!stock) {
      throw new NotFoundError(`Inventory for product '${data.productId}' not found`);
    }

    createdReturn = db.insert(returns).values(data).returning().get();

    if (!createdReturn) {
      throw new ConflictError('Return could not be created');
    }
  });

  transaction();

  return createdReturn!;
}

export async function updateReturn(id: string, data: Partial<NewReturn>): Promise<Return> {
  const existing = await repository.findById(id);

  if (!existing) {
    throw new NotFoundError(`Return with ID '${id}' not found`);
  }

  if (data.status === 'received') {
    if (existing.status !== 'pending') {
      throw new ConflictError(
        `Return with ID '${id}' is not in pending status (current status: '${existing.status}')`
      );
    }

    let updatedReturn: Return | undefined;

    const transaction = sqlite.transaction(() => {
      const returnRecord = db.select().from(returns).where(eq(returns.id, id)).get();

      if (!returnRecord) {
        throw new NotFoundError(`Return with ID '${id}' not found`);
      }

      if (returnRecord.status !== 'pending') {
        throw new ConflictError(
          `Return with ID '${id}' is not in pending status (current status: '${returnRecord.status}')`
        );
      }

      const product = db
        .select()
        .from(products)
        .where(eq(products.id, returnRecord.productId))
        .get();

      if (!product) {
        throw new NotFoundError(`Product with ID '${returnRecord.productId}' not found`);
      }

      const stock = db
        .select()
        .from(inventory)
        .where(eq(inventory.productId, returnRecord.productId))
        .get();

      if (!stock) {
        throw new NotFoundError(`Inventory for product '${returnRecord.productId}' not found`);
      }

      const quantityToReceive = returnRecord.quantity;

      const updatedStock = db
        .update(inventory)
        .set({
          quantity: stock.quantity + quantityToReceive,
          updatedAt: sql`(CURRENT_TIMESTAMP)`,
        })
        .where(eq(inventory.id, stock.id))
        .returning()
        .get();

      if (!updatedStock) {
        throw new ConflictError('Inventory could not be updated');
      }

      const stockEvent = db
        .insert(stockEvents)
        .values({
          productId: returnRecord.productId,
          eventType: 'RETURN',
          quantity: quantityToReceive,
          reason: data.reason ?? returnRecord.reason ?? 'Inventory increased for returned item',
        })
        .returning()
        .get();

      if (!stockEvent) {
        throw new ConflictError('Stock event could not be created');
      }

      const { quantity: _quantity, ...updateFields } = data;

      updatedReturn = db
        .update(returns)
        .set({
          ...updateFields,
          status: 'received',
        })
        .where(eq(returns.id, id))
        .returning()
        .get();

      if (!updatedReturn) {
        throw new ConflictError('Return could not be updated');
      }
    });

    transaction();

    return updatedReturn!;
  }

  const returnRecord = await repository.update(id, data);

  if (!returnRecord) {
    throw new NotFoundError(`Return with ID '${id}' not found`);
  }

  return returnRecord;
}

export async function deleteReturn(id: string): Promise<Return> {
  const existing = await repository.findById(id);

  if (!existing) {
    throw new NotFoundError(`Return with ID '${id}' not found`);
  }

  const returnRecord = await repository.delete(id);

  if (!returnRecord) {
    throw new NotFoundError(`Return with ID '${id}' not found`);
  }

  return returnRecord;
}