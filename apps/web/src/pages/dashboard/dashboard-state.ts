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

export async function loadDashboardTenantData<TProduct, TInventory>(
  organizationId: string,
  getProducts: (organizationId: string) => Promise<TProduct[]>,
  getInventory: (organizationId: string) => Promise<TInventory[]>,
): Promise<{
  products: PromiseSettledResult<TProduct[]>;
  inventory: PromiseSettledResult<TInventory[]>;
}> {
  const [products, inventory] = await Promise.allSettled([
    getProducts(organizationId),
    getInventory(organizationId),
  ]);
  return { products, inventory };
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
