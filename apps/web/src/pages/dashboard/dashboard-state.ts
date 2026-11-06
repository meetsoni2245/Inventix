import {
  canLoadTenantDashboard,
  type OrganizationContextStatus,
} from "../../features/organization/selection";

export interface OrganizationDashboardState<T> {
  organizationId: string;
  data: T;
  isLoading: boolean;
  hasLoadError: boolean;
}

export const DASHBOARD_UNAVAILABLE_VALUE = "—";
export const DASHBOARD_UNAVAILABLE_LABEL = "Not yet enabled";

export async function loadDashboardTenantData<TProduct, TInventory, TSale, TSupplier, TPurchaseOrder, TReturn, TStockEvent>(
  organizationId: string,
  getProducts: (organizationId: string) => Promise<TProduct[]>,
  getInventory: (organizationId: string) => Promise<TInventory[]>,
  getSales: (organizationId: string) => Promise<TSale[]>,
  getSuppliers: (organizationId: string) => Promise<TSupplier[]>,
  getPurchaseOrders: (organizationId: string) => Promise<TPurchaseOrder[]>,
  getReturns: (organizationId: string) => Promise<TReturn[]>,
  getStockEvents: (organizationId: string) => Promise<TStockEvent[]>,
): Promise<{
  products: PromiseSettledResult<TProduct[]>;
  inventory: PromiseSettledResult<TInventory[]>;
  sales: PromiseSettledResult<TSale[]>;
  suppliers: PromiseSettledResult<TSupplier[]>;
  purchaseOrders: PromiseSettledResult<TPurchaseOrder[]>;
  returns: PromiseSettledResult<TReturn[]>;
  stockEvents: PromiseSettledResult<TStockEvent[]>;
}> {
  const [products, inventory, sales, suppliers, purchaseOrders, returns, stockEvents] = await Promise.allSettled([
    getProducts(organizationId),
    getInventory(organizationId),
    getSales(organizationId),
    getSuppliers(organizationId),
    getPurchaseOrders(organizationId),
    getReturns(organizationId),
    getStockEvents(organizationId),
  ]);
  return { products, inventory, sales, suppliers, purchaseOrders, returns, stockEvents };
}

export function getVisibleDashboardState<T>(
  state: OrganizationDashboardState<T> | null,
  status: OrganizationContextStatus,
  organizationId: string | null,
): OrganizationDashboardState<T> | null {
  if (
    !canLoadTenantDashboard(status, organizationId) ||
    state?.organizationId !== organizationId
  ) {
    return null;
  }
  return state;
}

export function isCurrentDashboardRequest(
  requestId: number,
  currentRequestId: number,
): boolean {
  return requestId === currentRequestId;
}
