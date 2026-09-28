// TODO: Returns service
import { eq } from 'drizzle-orm';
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

    const updatedStock = db
      .update(inventory)
      .set({
        quantity: stock.quantity + data.quantity,
      })
      .where(eq(inventory.id, stock.id))
      .returning()
      .get();

    if (!updatedStock) {
      throw new ConflictError('Inventory could not be updated');
    }

    db.insert(stockEvents)
      .values({
        productId: data.productId,
        eventType: 'RETURN',
        quantity: data.quantity,
        reason: data.reason ?? 'Inventory increased for returned item',
      })
      .run();

    const returnData: NewReturn = {
      productId: data.productId,
      quantity: data.quantity,
      ...(data.reason !== undefined && { reason: data.reason }),
      ...(data.status !== undefined && { status: data.status }),
      ...(data.returnedAt !== undefined && { returnedAt: data.returnedAt }),
    };

    createdReturn = db.insert(returns).values(returnData).returning().get();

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
