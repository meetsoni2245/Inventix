import type { NewProduct, Product } from '../../db/schema';
import { db, sqlite } from '../../db';
import { inventory, products } from '../../db/schema';
import { ConflictError, NotFoundError } from '../../utils/errors';
import * as repository from './repository';

export { AppError, ConflictError, NotFoundError } from '../../utils/errors';

export async function getProducts(): Promise<Product[]> {
  return repository.findAll();
}

export async function getProductById(id: string): Promise<Product> {
  const product = await repository.findById(id);
  if (!product) {
    throw new NotFoundError(`Product with ID '${id}' not found`);
  }
  return product;
}

export async function getProductBySku(sku: string): Promise<Product> {
  const product = await repository.findBySku(sku);
  if (!product) {
    throw new NotFoundError(`Product with SKU '${sku}' not found`);
  }
  return product;
}

export async function getProductByBarcode(barcode: string): Promise<Product> {
  const product = await repository.findByBarcode(barcode);
  if (!product) {
    throw new NotFoundError(`Product with Barcode '${barcode}' not found`);
  }
  return product;
}

export async function createProduct(data: NewProduct): Promise<Product> {
  const existingSku = await repository.findBySku(data.sku);
  if (existingSku) {
    throw new ConflictError(`Product with SKU '${data.sku}' already exists`);
  }

  if (data.barcode !== undefined && data.barcode !== null) {
    const existingBarcode = await repository.findByBarcode(data.barcode);
    if (existingBarcode) {
      throw new ConflictError(`Product with Barcode '${data.barcode}' already exists`);
    }
  }

  let createdProduct: Product | undefined;

  const transaction = sqlite.transaction(() => {
    createdProduct = db.insert(products).values(data).returning().get();

    if (!createdProduct) {
      throw new ConflictError('Product could not be created');
    }

    db.insert(inventory)
      .values({
        productId: createdProduct.id,
        quantity: 0,
        reservedQuantity: 0,
        reorderLevel: 0,
      })
      .run();
  });

  transaction();

  return createdProduct!;
}

export async function updateProduct(id: string, data: Partial<NewProduct>): Promise<Product> {
  const existing = await repository.findById(id);
  if (!existing) {
    throw new NotFoundError(`Product with ID '${id}' not found`);
  }

  if (data.sku !== undefined && data.sku !== existing.sku) {
    const productWithSku = await repository.findBySku(data.sku);
    if (productWithSku && productWithSku.id !== id) {
      throw new ConflictError(`Product with SKU '${data.sku}' already exists`);
    }
  }

  if (data.barcode !== undefined && data.barcode !== null && data.barcode !== existing.barcode) {
    const productWithBarcode = await repository.findByBarcode(data.barcode);
    if (productWithBarcode && productWithBarcode.id !== id) {
      throw new ConflictError(`Product with Barcode '${data.barcode}' already exists`);
    }
  }

  const updated = await repository.update(id, data);
  if (!updated) {
    throw new NotFoundError(`Product with ID '${id}' not found`);
  }
  return updated;
}

export async function deleteProduct(id: string): Promise<Product> {
  const existing = await repository.findById(id);
  if (!existing) {
    throw new NotFoundError(`Product with ID '${id}' not found`);
  }

  const deleted = await repository.delete(id);
  if (!deleted) {
    throw new NotFoundError(`Product with ID '${id}' not found`);
  }
  return deleted;
}
