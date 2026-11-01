import { tenantApiFetch } from '../../lib/api';
import type { CreateProductInput, Product, UpdateProductInput } from '../../types';

export async function getProducts(organizationId: string): Promise<Product[]> {
  return tenantApiFetch<Product[]>('/api/products', organizationId);
}

export async function getProductById(organizationId: string, id: string): Promise<Product> {
  return tenantApiFetch<Product>(
    `/api/products/id/${encodeURIComponent(id)}`,
    organizationId
  );
}

export async function getProductBySku(organizationId: string, sku: string): Promise<Product> {
  return tenantApiFetch<Product>(
    `/api/products/sku/${encodeURIComponent(sku)}`,
    organizationId
  );
}

export async function getProductByBarcode(
  organizationId: string,
  barcode: string
): Promise<Product> {
  return tenantApiFetch<Product>(
    `/api/products/barcode/${encodeURIComponent(barcode)}`,
    organizationId
  );
}

export async function createProduct(
  organizationId: string,
  input: CreateProductInput
): Promise<Product> {
  return tenantApiFetch<Product>('/api/products', organizationId, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateProduct(
  organizationId: string,
  id: string,
  input: UpdateProductInput
): Promise<Product> {
  return tenantApiFetch<Product>(
    `/api/products/${encodeURIComponent(id)}`,
    organizationId,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    }
  );
}

export async function deleteProduct(organizationId: string, id: string): Promise<Product> {
  return tenantApiFetch<Product>(
    `/api/products/${encodeURIComponent(id)}`,
    organizationId,
    {
      method: 'DELETE',
    }
  );
}
