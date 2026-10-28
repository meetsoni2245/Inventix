import { apiFetch } from '../../lib/api';
import type { CreateSupplierInput, Supplier, UpdateSupplierInput } from '../../types';

export async function getSuppliers(): Promise<Supplier[]> {
  return apiFetch<Supplier[]>('/api/suppliers');
}

export async function getSupplierById(id: string): Promise<Supplier> {
  return apiFetch<Supplier>(`/api/suppliers/${encodeURIComponent(id)}`);
}

export async function createSupplier(input: CreateSupplierInput): Promise<Supplier> {
  return apiFetch<Supplier>('/api/suppliers', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateSupplier(id: string, input: UpdateSupplierInput): Promise<Supplier> {
  return apiFetch<Supplier>(`/api/suppliers/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function deleteSupplier(id: string): Promise<Supplier> {
  return apiFetch<Supplier>(`/api/suppliers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
