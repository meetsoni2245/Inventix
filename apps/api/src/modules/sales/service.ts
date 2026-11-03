import { and, eq, sql } from 'drizzle-orm';
import { db, sqlite } from '../../db';
import { inventory, products, sales, stockEvents, type NewSale, type Sale } from '../../db/schema';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors';
import type { OrganizationAccessContext } from '../organizations/repository';
import * as repository from './repository';

export async function getSales(organization: OrganizationAccessContext): Promise<Sale[]> {
  return repository.findAll(organization.organizationId);
}

export async function getSaleById(
  id: string,
  organization: OrganizationAccessContext
): Promise<Sale> {
  const sale = await repository.findById(id, organization.organizationId);

  if (!sale) {
    throw new NotFoundError(`Sale with ID '${id}' not found`);
  }

  return sale;
}

export async function getSalesByProductId(
  productId: string,
  organization: OrganizationAccessContext
): Promise<Sale[]> {
  return repository.findByProductId(productId, organization.organizationId);
}

export async function createSale(
  data: {
    productId: string;
    quantity: number;
    soldAt?: string;
  },
  organization: OrganizationAccessContext | undefined
): Promise<Sale> {
  if (!organization) {
    throw new Error('Organization context is required');
  }

  if (
    !Number.isFinite(data.quantity) ||
    !Number.isInteger(data.quantity) ||
    data.quantity < 1
  ) {
    throw new BadRequestError('Quantity must be a whole number of 1 or greater');
  }

  let createdSale: Sale | undefined;

  const transaction = sqlite.transaction(() => {
    const product = db
      .select()
      .from(products)
      .where(eq(products.id, data.productId))
      .get();

    if (!product) {
      throw new NotFoundError(`Product with ID '${data.productId}' not found`);
    }

    // Verify product belongs to the user's organization
    if (product.organizationId !== organization.organizationId) {
      throw new NotFoundError(`Product with ID '${data.productId}' not found`);
    }

    const stock = db
      .select()
      .from(inventory)
      .where(eq(inventory.productId, data.productId))
      .get();

    if (!stock) {
      throw new NotFoundError(`Inventory for product '${data.productId}' not found`);
    }

    // Verify the inventory's product belongs to the same organization
    const inventoryProduct = db
      .select({ organizationId: products.organizationId })
      .from(products)
      .where(eq(products.id, stock.productId))
      .get();

    if (!inventoryProduct || inventoryProduct.organizationId !== organization.organizationId) {
      throw new NotFoundError(`Inventory for product '${data.productId}' not found`);
    }

    const availableQuantity = stock.quantity - stock.reservedQuantity;

    if (availableQuantity < data.quantity) {
      throw new ConflictError(
        `Insufficient stock. Available: ${availableQuantity}, requested: ${data.quantity}`
      );
    }

    const totalPriceInCents = product.unitPriceInCents * data.quantity;

    const updatedStock = db
      .update(inventory)
      .set({
        // Deduct from the current stored quantity at write time so concurrent
        // sales cannot overwrite each other (lost update / overselling).
        quantity: sql`${inventory.quantity} - ${data.quantity}`,
      })
      .where(
        and(
          eq(inventory.id, stock.id),
          // Only deduct when enough unreserved stock is still available.
          sql`${inventory.quantity} - ${inventory.reservedQuantity} >= ${data.quantity}`
        )
      )
      .returning()
      .get();

    if (!updatedStock) {
      throw new ConflictError(
        `Insufficient stock. Available: ${availableQuantity}, requested: ${data.quantity}`
      );
    }

    db.insert(stockEvents)
      .values({
        productId: data.productId,
        eventType: 'SALE',
        quantity: data.quantity,
        reason: 'Inventory deducted for sale',
      })
      .run();

    const saleData: NewSale = {
      productId: data.productId,
      quantity: data.quantity,
      unitPriceInCents: product.unitPriceInCents,
      totalPriceInCents,
      ...(data.soldAt !== undefined && { soldAt: data.soldAt }),
    };

    createdSale = db.insert(sales).values(saleData).returning().get();

    if (!createdSale) {
      throw new ConflictError('Sale could not be created');
    }
  });

  transaction();

  return createdSale!;
}