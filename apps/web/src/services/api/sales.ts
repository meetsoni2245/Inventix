import { tenantApiFetch } from '../../lib/api';
import type {
  CreateSaleInput,
  Sale,
  CheckoutSaleInput,
  CheckoutResult,
} from '../../types';

// All sales endpoints are tenant‑aware and require the selected organization ID.
// The UI supplies the organization ID via the OrganizationContext hook.

export async function getSales(organizationId: string): Promise<Sale[]> {
  return tenantApiFetch<Sale[]>('/api/sales', organizationId);
}

export async function getSaleById(organizationId: string, id: string): Promise<Sale> {
  return tenantApiFetch<Sale>(`/api/sales/${encodeURIComponent(id)}`, organizationId);
}

export async function getSalesByProductId(
  organizationId: string,
  productId: string
): Promise<Sale[]> {
  return tenantApiFetch<Sale[]>(
    `/api/sales/product/${encodeURIComponent(productId)}`,
    organizationId
  );
}

export async function createSale(
  organizationId: string,
  input: CreateSaleInput
): Promise<Sale> {
  return tenantApiFetch<Sale>('/api/sales', organizationId, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function checkout(
  organizationId: string,
  input: CheckoutSaleInput
): Promise<CheckoutResult> {
  return tenantApiFetch<CheckoutResult>('/api/sales/checkout', organizationId, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}
