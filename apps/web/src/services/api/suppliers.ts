import { tenantApiFetch } from '../../lib/api';
import type { CreateSupplierInput, Supplier, UpdateSupplierInput } from '../../types';

export async function getSuppliers(organizationId: string): Promise<Supplier[]> {
  return tenantApiFetch<Supplier[]>('/api/suppliers', organizationId);
}

export async function getSupplierById(organizationId: string, id: string): Promise<Supplier> {
  return tenantApiFetch<Supplier>(
    `/api/suppliers/${encodeURIComponent(id)}`,
    organizationId
  );
}

export async function createSupplier(
  organizationId: string,
  input: CreateSupplierInput
): Promise<Supplier> {
  return tenantApiFetch<Supplier>('/api/suppliers', organizationId, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateSupplier(
  organizationId: string,
  id: string,
  input: UpdateSupplierInput
): Promise<Supplier> {
  return tenantApiFetch<Supplier>(
    `/api/suppliers/${encodeURIComponent(id)}`,
    organizationId,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    }
  );
}

export async function deleteSupplier(organizationId: string, id: string): Promise<Supplier> {
  return tenantApiFetch<Supplier>(
    `/api/suppliers/${encodeURIComponent(id)}`,
    organizationId,
    {
      method: 'DELETE',
    }
  );
}
