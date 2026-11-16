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
  const storageKey = `inventix:checkout:${encodeURIComponent(organizationId)}:${encodeURIComponent(JSON.stringify(input))}`;
  let idempotencyKey = '';
  try {
    idempotencyKey = sessionStorage.getItem(storageKey) ?? '';
    if (!idempotencyKey) {
      idempotencyKey = crypto.randomUUID();
      sessionStorage.setItem(storageKey, idempotencyKey);
    }
  } catch {
    // The checkout stays transactional; retry de-duplication is best effort if storage is blocked.
    idempotencyKey = crypto.randomUUID();
  }

  try {
    const receipt = await tenantApiFetch<CheckoutResult>('/api/sales/checkout', organizationId, {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(input),
    });
    try { sessionStorage.removeItem(storageKey); } catch { /* storage may be unavailable */ }
    return receipt;
  } catch (error) {
    // Keep the same key for a retry after a timeout or lost response.
    throw error;
  }
}
