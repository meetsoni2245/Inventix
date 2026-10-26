import { apiFetch } from '../../lib/api';
import type { CreateProductInput, Product, UpdateProductInput } from '../../types';

export async function getProducts(): Promise<Product[]> {
  return apiFetch<Product[]>('/api/products');
}

export async function getProductById(id: string): Promise<Product> {
  return apiFetch<Product>(`/api/products/id/${encodeURIComponent(id)}`);
}

export async function getProductBySku(sku: string): Promise<Product> {
  return apiFetch<Product>(`/api/products/sku/${encodeURIComponent(sku)}`);
}

export async function getProductByBarcode(barcode: string): Promise<Product> {
  return apiFetch<Product>(`/api/products/barcode/${encodeURIComponent(barcode)}`);
}

export async function createProduct(input: CreateProductInput): Promise<Product> {
  return apiFetch<Product>('/api/products', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateProduct(id: string, input: UpdateProductInput): Promise<Product> {
  return apiFetch<Product>(`/api/products/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function deleteProduct(id: string): Promise<Product> {
  return apiFetch<Product>(`/api/products/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
