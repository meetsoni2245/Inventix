import { and, eq, sql } from 'drizzle-orm';
import { db, sqlite } from '../../db';
import {
  inventory,
  products,
  sales,
  saleTransactions,
  saleItems,
  stockEvents,
  type NewSale,
  type Sale,
  type SaleTransaction,
  type SaleItem,
} from '../../db/schema';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors';
import type { OrganizationAccessContext } from '../organizations/repository';
import * as repository from './repository';
import type { CheckoutSaleInput } from './schema';

export interface CheckoutResult {
  transaction: SaleTransaction;
  items: SaleItem[];
}

export async function getSales(organization: OrganizationAccessContext): Promise<Sale[]> {
  return repository.findAll(organization.organizationId);
}

export async function getSaleById(id: string, organization: OrganizationAccessContext): Promise<Sale> {
  const sale = await repository.findById(id, organization.organizationId);
  if (!sale) {
    throw new NotFoundError(`Sale with ID '${id}' not found`);
  }
  return sale;
}

export async function getSalesByProductId(productId: string, organization: OrganizationAccessContext): Promise<Sale[]> {
  return repository.findByProductId(productId, organization.organizationId);
}

export async function getSaleTransactionById(
  id: string,
  organization: OrganizationAccessContext
): Promise<{ transaction: SaleTransaction; items: SaleItem[] }> {
  const result = await repository.findTransactionById(id, organization.organizationId);
  if (!result) {
    throw new NotFoundError(`Sale transaction with ID '${id}' not found`);
  }
  return result;
}

/**
 * Create a single-item sale. The organization context is required to ensure the product and inventory belong to the caller's organization.
 */
export async function createSale(
  data: { productId: string; quantity: number; soldAt?: string },
  organization: OrganizationAccessContext,
): Promise<Sale> {
  // Validate quantity
  if (!Number.isFinite(data.quantity) || !Number.isInteger(data.quantity) || data.quantity < 1) {
    throw new BadRequestError('Quantity must be a whole number of 1 or greater');
  }
  let createdSale: Sale | undefined;

  const transaction = sqlite.transaction(() => {
    // Verify product belongs to the organization
    const product = db
      .select()
      .from(products)
      .where(eq(products.id, data.productId))
      .get();
    if (!product || product.organizationId !== organization.organizationId) {
      throw new NotFoundError(`Product with ID '${data.productId}' not found`);
    }
    const totalPriceInCents = product.unitPriceInCents * data.quantity;
    if (!Number.isSafeInteger(totalPriceInCents)) {
      throw new BadRequestError('Sale total is outside the supported range');
    }

    // Verify inventory exists and belongs to the organization
    const stock = db
      .select()
      .from(inventory)
      .where(eq(inventory.productId, data.productId))
      .get();
    if (!stock) {
      throw new NotFoundError(`Inventory for product '${data.productId}' not found`);
    }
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
        `Insufficient stock. Available: ${availableQuantity}, requested: ${data.quantity}`,
      );
    }

    // Deduct stock atomically
    const updatedStock = db
      .update(inventory)
      .set({
        quantity: sql`${inventory.quantity} - ${data.quantity}`,
      })
      .where(
        and(
          eq(inventory.id, stock.id),
          sql`${inventory.quantity} - ${inventory.reservedQuantity} >= ${data.quantity}`,
        ),
      )
      .returning()
      .get();
    if (!updatedStock) {
      throw new ConflictError(
        `Insufficient stock. Available: ${availableQuantity}, requested: ${data.quantity}`,
      );
    }

    // Record stock event
    db.insert(stockEvents).values({
      productId: data.productId,
      eventType: 'SALE',
      quantity: data.quantity,
      reason: 'Inventory deducted for sale',
    }).run();

    // Insert sale record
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

  transaction.immediate();
  return createdSale!;
}

/**
 * Checkout a sale that includes multiple items. Delegates to repository for transaction handling.
 */
export async function checkout(input: CheckoutSaleInput, organizationId: string): Promise<CheckoutResult> {
  if (!organizationId.trim()) {
    throw new NotFoundError('Organization not found');
  }
  const lines = new Map<string, number>();
  for (const item of input.items) {
    const quantity = (lines.get(item.productId) ?? 0) + item.quantity;
    if (!Number.isSafeInteger(quantity) || quantity < 1) {
      throw new BadRequestError('Quantity must be a whole number of 1 or greater');
    }
    lines.set(item.productId, quantity);
  }

  let result: CheckoutResult | undefined;
  const runCheckout = sqlite.transaction(() => {
    const checkoutLines = [...lines].map(([productId, quantity]) => {
      const row = db
        .select({ product: products, inventory })
        .from(products)
        .innerJoin(inventory, eq(inventory.productId, products.id))
        .where(and(eq(products.id, productId), eq(products.organizationId, organizationId)))
        .get();

      if (!row) {
        throw new NotFoundError(`Product with ID '${productId}' not found`);
      }

      const available = row.inventory.quantity - row.inventory.reservedQuantity;
      if (available < quantity) {
        throw new ConflictError(
          `Insufficient stock for '${row.product.name}'. Available: ${available}, requested: ${quantity}`,
        );
      }

      const totalPriceInCents = row.product.unitPriceInCents * quantity;
      if (!Number.isSafeInteger(totalPriceInCents)) {
        throw new BadRequestError('Checkout total is outside the supported range');
      }

      return { ...row, quantity, totalPriceInCents };
    });

    const totalPriceInCents = checkoutLines.reduce(
      (total, line) => total + line.totalPriceInCents,
      0,
    );
    if (!Number.isSafeInteger(totalPriceInCents)) {
      throw new BadRequestError('Checkout total is outside the supported range');
    }

    const transaction = db
      .insert(saleTransactions)
      .values({
        organizationId,
        totalPriceInCents,
        ...(input.soldAt !== undefined && { soldAt: input.soldAt }),
      })
      .returning()
      .get();
    if (!transaction) {
      throw new ConflictError('Sale transaction could not be created');
    }

    const items: SaleItem[] = [];
    for (const line of checkoutLines) {
      const updatedStock = db
        .update(inventory)
        .set({ quantity: sql`${inventory.quantity} - ${line.quantity}` })
        .where(
          and(
            eq(inventory.id, line.inventory.id),
            sql`${inventory.quantity} - ${inventory.reservedQuantity} >= ${line.quantity}`,
          ),
        )
        .returning({ id: inventory.id })
        .get();
      if (!updatedStock) {
        throw new ConflictError(`Insufficient stock for '${line.product.name}'`);
      }

      db.insert(stockEvents)
        .values({
          productId: line.product.id,
          eventType: 'SALE',
          quantity: line.quantity,
          reason: 'Inventory deducted for sale',
        })
        .run();

      const item = db
        .insert(saleItems)
        .values({
          transactionId: transaction.id,
          productId: line.product.id,
          quantity: line.quantity,
          unitPriceInCents: line.product.unitPriceInCents,
          totalPriceInCents: line.totalPriceInCents,
        })
        .returning()
        .get();
      if (!item) {
        throw new ConflictError('Sale item could not be created');
      }

      // Keep existing sales history and dashboard queries in sync with the POS transaction.
      db.insert(sales)
        .values({
          productId: line.product.id,
          quantity: line.quantity,
          unitPriceInCents: line.product.unitPriceInCents,
          totalPriceInCents: line.totalPriceInCents,
          ...(input.soldAt !== undefined && { soldAt: input.soldAt }),
        })
        .run();

      items.push(item);
    }

    result = { transaction, items };
  });

  runCheckout.immediate();
  if (!result) {
    throw new ConflictError('Sale checkout could not be completed');
  }
  return result;
}
