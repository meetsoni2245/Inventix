import {
  canLoadTenantDashboard,
  type OrganizationContextStatus,
} from "../../features/organization/selection";

export interface OrganizationProductsState<T> {
  organizationId: string;
  products: T[];
  isLoading: boolean;
  error: string | null;
}

export function requestOrganizationProducts<T>(
  status: OrganizationContextStatus,
  organizationId: string | null,
  getProducts: (organizationId: string) => Promise<T[]>,
): Promise<T[]> | null {
  if (
    status !== "ready" ||
    typeof organizationId !== "string" ||
    !organizationId.trim()
  ) {
    return null;
  }
  return getProducts(organizationId);
}

export function getVisibleOrganizationProductsState<T>(
  state: OrganizationProductsState<T> | null,
  status: OrganizationContextStatus,
  organizationId: string | null,
): OrganizationProductsState<T> | null {
  if (
    !canLoadTenantDashboard(status, organizationId) ||
    state?.organizationId !== organizationId
  ) {
    return null;
  }
  return state;
}

export function isCurrentInsightsRequest(
  requestId: number,
  currentRequestId: number,
): boolean {
  return requestId === currentRequestId;
}
