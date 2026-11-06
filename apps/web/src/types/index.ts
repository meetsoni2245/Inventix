// Shared types for the Inventix web application matching backend SQLite & Drizzle schema

export interface User {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'staff' | 'user' | string;
  createdAt: string;
  updatedAt: string;
}

export interface LoginResponse {
  token: string;
  user: User;
}

export interface OrganizationMembership {
  organizationId: string;
  organizationName: string;
  role: 'Owner' | 'Manager' | 'Staff';
  status: 'active';
}

export interface RegisterInput {
  name: string;
  email: string;
  password: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface Product {
  id: string;
  name: string;
  sku: string;
  description: string | null;
  category: string | null;
  barcode: string | null;
  unitPriceInCents: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProductInput {
  name: string;
  sku: string;
  unitPriceInCents: number;
  description?: string;
  category?: string;
  barcode?: string;
}

export interface UpdateProductInput {
  name?: string;
  sku?: string;
  unitPriceInCents?: number;
  description?: string;
  category?: string;
  barcode?: string;
}

export interface InventoryItem {
  id: string;
  productId: string;
  quantity: number;
  reservedQuantity: number;
  reorderLevel: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateInventoryInput {
  productId: string;
  quantity: number;
  reservedQuantity?: number;
  reorderLevel: number;
}

export interface UpdateInventoryInput {
  quantity?: number;
  reservedQuantity?: number;
  reorderLevel?: number;
}

export interface Sale {
  id: string;
  productId: string;
  quantity: number;
  unitPriceInCents: number;
  totalPriceInCents: number;
  soldAt: string;
  createdAt: string;
}

export interface CreateSaleInput {
  productId: string;
  quantity: number;
  soldAt?: string;
}

export interface SaleTransaction {
  id: string;
  organizationId: string;
  totalPriceInCents: number;
  soldAt: string;
  createdAt: string;
}

export interface SaleItem {
  id: string;
  transactionId: string;
  productId: string;
  quantity: number;
  unitPriceInCents: number;
  totalPriceInCents: number;
}

export interface CheckoutItemInput {
  productId: string;
  quantity: number;
}

export interface CheckoutSaleInput {
  items: CheckoutItemInput[];
  soldAt?: string;
}

export interface CheckoutResult {
  transaction: SaleTransaction;
  items: SaleItem[];
}

export interface StockEvent {
  id: string;
  productId: string;
  eventType: string; // e.g. 'STOCK_IN', 'SALE', 'ADJUSTMENT', 'RETURN', etc.
  quantity: number;
  reason: string | null;
  createdAt: string;
}

export interface CreateStockEventInput {
  productId: string;
  eventType: string;
  quantity: number;
  reason?: string;
}

export interface Supplier {
  id: string;
  organizationId: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSupplierInput {
  name: string;
  email?: string;
  phone?: string;
  address?: string;
}

export interface UpdateSupplierInput {
  name?: string;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
}

export interface PurchaseOrder {
  id: string;
  supplierId: string;
  productId: string;
  organizationId: string;
  poNumber: string;
  subtotalInCents: number;
  quantity: number;
  unitPriceInCents: number;
  totalPriceInCents: number;
  status: 'draft' | 'pending' | 'partially_received' | 'received' | 'cancelled';
  orderedAt: string;
  expectedAt: string | null;
  createdAt: string;
  updatedAt: string;
  items: PurchaseOrderItem[];
}

export interface PurchaseOrderItem {
  id: string;
  purchaseOrderId: string;
  productId: string;
  orderedQuantity: number;
  receivedQuantity: number;
  acceptedQuantity: number;
  rejectedQuantity: number;
  unitPriceInCents: number;
  totalPriceInCents: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreatePurchaseOrderInput {
  supplierId: string;
  items: Array<{ productId: string; orderedQuantity: number; unitPriceInCents: number }>;
  status?: PurchaseOrder['status'];
  orderedAt?: string;
  expectedAt?: string;
}

export interface UpdatePurchaseOrderInput {
  quantity?: number;
  unitPriceInCents?: number;
  totalPriceInCents?: number;
  status?: PurchaseOrder['status'];
  expectedAt?: string;
}

export interface ReceivePurchaseOrderInput {
  items: Array<{ purchaseOrderItemId: string; acceptedQuantity: number; rejectedQuantity: number }>;
}

export interface ReturnItem {
  id: string;
  productId: string;
  quantity: number;
  reason: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'received';
  returnedAt: string;
  createdAt: string;
}

export interface ReturnLineInput {
  productId: string;
  quantity: number;
}

export type CreateReturnInput = {
  items: ReturnLineInput[];
  reason?: string;
  status?: 'pending';
  returnedAt?: string;
} | {
  productId: string;
  quantity: number;
  reason?: string;
  status?: 'pending';
  returnedAt?: string;
};

export interface UpdateReturnInput {
  quantity?: number;
  reason?: string;
  status?: 'pending' | 'approved' | 'rejected' | 'received';
  returnedAt?: string;
}

export interface Forecast {
  id: string;
  productId: string;
  forecastDate: string;
  predictedQuantity: number;
  modelName: string;
  confidence: number | null;
  createdAt: string;
}

export interface CreateForecastInput {
  productId: string;
  forecastDate: string;
  predictedQuantity: number;
  modelName: string;
  confidence?: number;
}

export interface Replenishment {
  id: string;
  productId: string;
  recommendedQuantity: number;
  reason: string | null;
  status: 'pending' | 'ordered' | 'completed' | string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateReplenishmentInput {
  productId: string;
  recommendedQuantity: number;
  reason?: string;
  status?: 'pending';
}

export interface UpdateReplenishmentInput {
  recommendedQuantity?: number;
  reason?: string;
  status?: 'pending';
}
