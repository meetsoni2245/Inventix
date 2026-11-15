import type { OrganizationContextStatus } from "../../features/organization/selection";
import { ApiError } from "../../lib/api";
import type {
  CreateSupplierInput,
  OrganizationMembership,
  Supplier,
} from "../../types";

export function filterSuppliers(suppliers: Supplier[], query: string): Supplier[] {
  const term = query.trim().toLocaleLowerCase();
  if (!term) return suppliers;

  return suppliers.filter((supplier) =>
    [supplier.name, supplier.email, supplier.phone, supplier.address]
      .some((value) => value?.toLocaleLowerCase().includes(term))
  );
}

export interface OrganizationSuppliersState {
  organizationId: string;
  suppliers: Supplier[];
  isLoading: boolean;
  error: string | null;
  authorizationError: boolean;
}

export interface SupplierFormValues {
  name: string;
  email: string;
  phone: string;
  address: string;
}

export type SupplierFormValidation =
  | { input: CreateSupplierInput; errors: null }
  | { input: null; errors: Partial<Record<"name" | "email", string>> };

export async function loadSuppliersPageData(
  organizationId: string,
  getSuppliers: (organizationId: string) => Promise<Supplier[]>,
): Promise<Supplier[]> {
  return getSuppliers(organizationId);
}

export function getVisibleSuppliersState(
  state: OrganizationSuppliersState | null,
  status: OrganizationContextStatus,
  organizationId: string | null,
): OrganizationSuppliersState | null {
  if (
    status !== "ready" ||
    !organizationId?.trim() ||
    state?.organizationId !== organizationId
  ) {
    return null;
  }
  return state;
}

export function isCurrentSuppliersRequest(
  requestId: number,
  currentRequestId: number,
): boolean {
  return requestId === currentRequestId;
}

export function canManageSuppliers(role: OrganizationMembership["role"]): boolean {
  return role === "Owner" || role === "Manager";
}

export function validateSupplierForm(values: SupplierFormValues): SupplierFormValidation {
  const name = values.name.trim();
  const email = values.email.trim();
  const errors: Partial<Record<"name" | "email", string>> = {};
  if (!name) errors.name = "Enter a supplier name.";
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = "Enter a valid email address.";
  }
  if (Object.keys(errors).length > 0) {
    return { input: null, errors };
  }
  return {
    input: {
      name,
      ...(email ? { email } : {}),
      ...optionalField("phone", values.phone),
      ...optionalField("address", values.address),
    },
    errors: null,
  };
}

export async function mutateSupplierAndReload<T>(
  organizationId: string,
  mutate: () => Promise<T>,
  load: (organizationId: string) => Promise<Supplier[]>,
): Promise<{
  result: T;
  refreshedSuppliers: Supplier[] | null;
  refreshError: unknown | null;
}> {
  const result = await mutate();
  try {
    return {
      result,
      refreshedSuppliers: await load(organizationId),
      refreshError: null,
    };
  } catch (refreshError) {
    return { result, refreshedSuppliers: null, refreshError };
  }
}

export function getRequestErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return "The request failed. Please try again.";
}

export function isAuthorizationError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

export function getSupplierMutationErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 409) {
    return "This supplier is linked to a purchase order and cannot be deleted.";
  }
  return getRequestErrorMessage(error);
}

function optionalField(
  key: "phone" | "address",
  value: string,
): Partial<CreateSupplierInput> {
  const trimmed = value.trim();
  return trimmed ? { [key]: trimmed } : {};
}
