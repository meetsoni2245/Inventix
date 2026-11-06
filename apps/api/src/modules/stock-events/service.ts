import { and, eq, sql } from 'drizzle-orm';
import { db, sqlite } from '../../db';
import {
  inventory,
  products,
  stockEvents,
  type NewStockEvent,
  type StockEvent,
} from '../../db/schema';
import { ConflictError, NotFoundError } from '../../utils/errors';
import * as repository from './repository';
import type { OrganizationAccessContext } from '../organizations/repository';

export async function getStockEvents(organization: OrganizationAccessContext): Promise<StockEvent[]> {
  return repository.findAllForOrganization(organization.organizationId);
}

export async function getStockEventById(id: string, organization: OrganizationAccessContext): Promise<StockEvent> {
  const event = await repository.findByIdForOrganization(id, organization.organizationId);

  if (!event) {
    throw new NotFoundError(`Stock event with ID '${id}' not found`);
  }

  return event;
}

export async function getStockEventsByProductId(productId: string, organization: OrganizationAccessContext): Promise<StockEvent[]> {
  return repository.findByProductIdForOrganization(productId, organization.organizationId);
}

export async function createStockEvent(data: NewStockEvent, organization: OrganizationAccessContext): Promise<StockEvent> {
  if (!Number.isSafeInteger(data.quantity) || data.quantity < 1) {
    throw new ConflictError('Stock event quantity must be a positive whole number');
  }
  let createdEvent: StockEvent | undefined;

  const transaction = sqlite.transaction(() => {
    const product = db.select().from(products).where(and(
      eq(products.id, data.productId),
      eq(products.organizationId, organization.organizationId)
    )).get();

    if (!product) {
      throw new NotFoundError(`Product with ID '${data.productId}' not found`);
    }

    const stock = db.select().from(inventory).where(eq(inventory.productId, data.productId)).get();

    if (!stock) {
      throw new NotFoundError(`Inventory for product '${data.productId}' not found`);
    }

    const normalizedType = data.eventType;
    let newQuantity: number;

    if (normalizedType === 'STOCK_IN') {
      newQuantity = stock.quantity + data.quantity;
      if (!Number.isSafeInteger(newQuantity)) throw new ConflictError('Inventory quantity is outside the supported range');
    } else if (normalizedType === 'STOCK_OUT') {
      newQuantity = stock.quantity - data.quantity;
    } else {
      throw new ConflictError(
        `Unsupported stock event type '${data.eventType}'. Generic stock events only support 'STOCK_IN' and 'STOCK_OUT'.`
      );
    }

    const minimumQuantity = normalizedType === 'STOCK_OUT' ? stock.reservedQuantity : 0;
    if (newQuantity < minimumQuantity) {
      throw new ConflictError(
        `Insufficient stock for product '${data.productId}'. Available: ${stock.quantity - stock.reservedQuantity}, requested deduction: ${data.quantity}`
      );
    }

    const updatedStock = db
      .update(inventory)
      .set({
        quantity: newQuantity,
        updatedAt: sql`(CURRENT_TIMESTAMP)`,
      })
      .where(eq(inventory.id, stock.id))
      .returning()
      .get();

    if (!updatedStock) {
      throw new ConflictError('Inventory could not be updated');
    }

    createdEvent = db
      .insert(stockEvents)
      .values({
        ...data,
        eventType: normalizedType,
      })
      .returning()
      .get();

    if (!createdEvent) {
      throw new ConflictError('Stock event could not be created');
    }
  });

  transaction.immediate();

  return createdEvent!;
}
