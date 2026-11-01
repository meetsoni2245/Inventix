import { apiFetch } from "../../lib/api";
import type { OrganizationMembership } from "../../types";

export async function getMyOrganizations(): Promise<OrganizationMembership[]> {
  return apiFetch<OrganizationMembership[]>("/api/organizations");
}
