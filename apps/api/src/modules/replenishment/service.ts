import { and, eq } from 'drizzle-orm';
import { db, sqlite } from '../../db';
import { products, replenishments, type Replenishment } from '../../db/schema';
import { ConflictError, NotFoundError } from '../../utils/errors';
import type { OrganizationAccessContext } from '../organizations/repository';
import type { CreateReplenishmentInput, UpdateReplenishmentInput } from './schema';
import * as repository from './repository';

export async function getReplenishments(organization: OrganizationAccessContext): Promise<Replenishment[]> {
  return repository.findAll(organization.organizationId);
}

export async function getReplenishmentById(id: string, organization: OrganizationAccessContext): Promise<Replenishment> {
  const row = await repository.findById(id, organization.organizationId);
  if (!row) throw new NotFoundError(`Replenishment with ID '${id}' not found`);
  return row;
}

export async function getReplenishmentsByProductId(productId: string, organization: OrganizationAccessContext): Promise<Replenishment[]> {
  return repository.findByProductId(productId, organization.organizationId);
}

export async function getReplenishmentSuggestions(organization: OrganizationAccessContext) {
  return repository.findLowStock(organization.organizationId);
}

export async function createReplenishment(input: CreateReplenishmentInput, organization: OrganizationAccessContext): Promise<Replenishment> {
  const transaction = sqlite.transaction(() => {
    const product = db.select({ id: products.id }).from(products)
      .where(and(eq(products.id, input.productId), eq(products.organizationId, organization.organizationId))).get();
    if (!product) throw new NotFoundError(`Product with ID '${input.productId}' not found`);
    const alreadyPending = db.select({ id: replenishments.id }).from(replenishments)
      .where(and(eq(replenishments.productId, input.productId), eq(replenishments.status, 'pending'))).get();
    if (alreadyPending) throw new ConflictError('A pending replenishment already exists for this product');
    const row = db.insert(replenishments).values({ ...input, status: 'pending' }).returning().get();
    if (!row) throw new ConflictError('Replenishment could not be created');
    return row;
  });
  return transaction.immediate();
}

export async function updateReplenishment(id: string, input: UpdateReplenishmentInput, organization: OrganizationAccessContext): Promise<Replenishment> {
  const transaction = sqlite.transaction(() => {
    const existing = db.select({ replenishment: replenishments }).from(replenishments)
      .innerJoin(products, eq(replenishments.productId, products.id))
      .where(and(eq(replenishments.id, id), eq(products.organizationId, organization.organizationId))).get()?.replenishment;
    if (!existing) throw new NotFoundError(`Replenishment with ID '${id}' not found`);
    const updated = db.update(replenishments).set(input).where(eq(replenishments.id, id)).returning().get();
    if (!updated) throw new NotFoundError(`Replenishment with ID '${id}' not found`);
    return updated;
  });
  return transaction.immediate();
}

export async function deleteReplenishment(id: string, organization: OrganizationAccessContext): Promise<Replenishment> {
  const transaction = sqlite.transaction(() => {
    const existing = db.select({ replenishment: replenishments }).from(replenishments)
      .innerJoin(products, eq(replenishments.productId, products.id))
      .where(and(eq(replenishments.id, id), eq(products.organizationId, organization.organizationId))).get()?.replenishment;
    if (!existing) throw new NotFoundError(`Replenishment with ID '${id}' not found`);
    const deleted = db.delete(replenishments).where(eq(replenishments.id, id)).returning().get();
    if (!deleted) throw new NotFoundError(`Replenishment with ID '${id}' not found`);
    return deleted;
  });
  return transaction.immediate();
}
