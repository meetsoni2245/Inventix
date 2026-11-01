import type { OrganizationMembership } from "../../types";

export type OrganizationContextStatus =
  | "loading"
  | "unauthenticated"
  | "none"
  | "selection-required"
  | "ready"
  | "unauthorized"
  | "error";

export interface OrganizationSelection {
  selectedOrganizationId: string | null;
  status: "none" | "selection-required" | "ready";
}

export function resolveOrganizationSelection(
  memberships: OrganizationMembership[],
  requestedOrganizationId?: string | null,
): OrganizationSelection {
  if (requestedOrganizationId) {
    const membership = memberships.find(
      ({ organizationId }) => organizationId === requestedOrganizationId,
    );
    if (membership) {
      return {
        selectedOrganizationId: membership.organizationId,
        status: "ready",
      };
    }
  }

  if (memberships.length === 0) {
    return { selectedOrganizationId: null, status: "none" };
  }
  if (memberships.length === 1) {
    return {
      selectedOrganizationId: memberships[0].organizationId,
      status: "ready",
    };
  }
  return { selectedOrganizationId: null, status: "selection-required" };
}

export function canLoadTenantDashboard(
  status: OrganizationContextStatus,
  organizationId: string | null,
): boolean {
  return status === "ready" && Boolean(organizationId?.trim());
}

export function getOrganizationContextMessage(
  status: OrganizationContextStatus,
): string | null {
  switch (status) {
    case "loading":
      return "Loading organization access…";
    case "unauthenticated":
      return "Sign in to load organization data.";
    case "none":
      return "No active organization membership is available.";
    case "selection-required":
      return "Select an organization to load dashboard data.";
    case "error":
      return "Organizations could not be loaded. Retry to check membership.";
    case "unauthorized":
      return "Your session is no longer authorized. Sign in again to continue.";
    case "ready":
      return null;
  }
}
