import { eq } from 'drizzle-orm';
import { db, sqlite } from '../../db';
import { inventory, products, sales, stockEvents, type NewSale, type Sale } from '../../db/schema';
import { ConflictError, NotFoundError } from '../../utils/errors';
import * as repository from './repository';

export async function getSales(): Promise<Sale[]> {
  return repository.findAll();
}

export async function getSaleById(id: string): Promise<Sale> {
  const sale = await repository.findById(id);

  if (!sale) {
    throw new NotFoundError(`Sale with ID '${id}' not found`);
  }

  return sale;
}

export async function getSalesByProductId(productId: string): Promise<Sale[]> {
  return repository.findByProductId(productId);
}

export async function createSale(data: {
  productId: string;
  quantity: number;
  soldAt?: string;
}): Promise<Sale> {
  let createdSale: Sale | undefined;

  const transaction = sqlite.transaction(() => {
    const product = db.select().from(products).where(eq(products.id, data.productId)).get();

    if (!product) {
      throw new NotFoundError(`Product with ID '${data.productId}' not found`);
    }

    const stock = db.select().from(inventory).where(eq(inventory.productId, data.productId)).get();

    if (!stock) {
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
        quantity: stock.quantity - data.quantity,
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
