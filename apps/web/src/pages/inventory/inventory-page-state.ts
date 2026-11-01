import type { OrganizationContextStatus } from "../../features/organization/selection";
import { ApiError } from "../../lib/api";
import type {
  InventoryItem,
  OrganizationMembership,
  Product,
  UpdateInventoryInput,
} from "../../types";

export interface InventoryPageData {
  inventory: InventoryItem[];
  products: Product[];
}

export interface OrganizationInventoryState extends InventoryPageData {
  organizationId: string;
  isLoading: boolean;
  error: string | null;
  authorizationError: boolean;
}

export interface InventoryEditValues {
  quantity: string;
  reservedQuantity: string;
  reorderLevel: string;
}

export type InventoryEditInput = Required<
  Pick<UpdateInventoryInput, "quantity" | "reservedQuantity" | "reorderLevel">
>;

export type InventoryEditValidation =
  | { input: InventoryEditInput; errors: null }
  | {
      input: null;
      errors: Partial<
        Record<"quantity" | "reservedQuantity" | "reorderLevel", string>
      >;
    };

export class InventoryPageLoadError extends Error {
  constructor(
    public readonly source: "inventory" | "products",
    public readonly originalError: unknown,
  ) {
    super(
      `${source === "inventory" ? "Inventory" : "Product details"} could not be loaded: ${getRequestErrorMessage(originalError)}`,
    );
    this.name = "InventoryPageLoadError";
  }
}

export async function loadInventoryPageData(
  organizationId: string,
  getInventory: (organizationId: string) => Promise<InventoryItem[]>,
  getProducts: (organizationId: string) => Promise<Product[]>,
): Promise<InventoryPageData> {
  const [inventoryResult, productsResult] = await Promise.allSettled([
    getInventory(organizationId),
    getProducts(organizationId),
  ]);
  if (inventoryResult.status === "rejected") {
    throw new InventoryPageLoadError("inventory", inventoryResult.reason);
  }
  if (productsResult.status === "rejected") {
    throw new InventoryPageLoadError("products", productsResult.reason);
  }

  return {
    inventory: inventoryResult.value,
    products: productsResult.value,
  };
}

export function getVisibleInventoryState(
  state: OrganizationInventoryState | null,
  status: OrganizationContextStatus,
  organizationId: string | null,
): OrganizationInventoryState | null {
  if (
    status !== "ready" ||
    !organizationId?.trim() ||
    state?.organizationId !== organizationId
  ) {
    return null;
  }
  return state;
}

export function isCurrentInventoryRequest(
  requestId: number,
  currentRequestId: number,
): boolean {
  return requestId === currentRequestId;
}

export function canManageInventory(role: OrganizationMembership["role"]): boolean {
  return role === "Owner" || role === "Manager";
}

export function validateInventoryEdit(
  values: InventoryEditValues,
): InventoryEditValidation {
  const errors: InventoryEditValidation["errors"] = {};
  const quantity = parseNonNegativeInteger(values.quantity);
  const reservedQuantity = parseNonNegativeInteger(values.reservedQuantity);
  const reorderLevel = parseNonNegativeInteger(values.reorderLevel);

  if (quantity === null) errors.quantity = "Enter a non-negative whole number.";
  if (reservedQuantity === null) {
    errors.reservedQuantity = "Enter a non-negative whole number.";
  }
  if (reorderLevel === null) {
    errors.reorderLevel = "Enter a non-negative whole number.";
  }
  if (
    quantity !== null &&
    reservedQuantity !== null &&
    reservedQuantity > quantity
  ) {
    errors.reservedQuantity = "Reserved quantity cannot exceed quantity.";
  }
  if (
    Object.keys(errors).length > 0 ||
    quantity === null ||
    reservedQuantity === null ||
    reorderLevel === null
  ) {
    return { input: null, errors };
  }

  return {
    input: { quantity, reservedQuantity, reorderLevel },
    errors: null,
  };
}

export async function updateInventoryRecord(
  organizationId: string,
  inventoryId: string,
  input: UpdateInventoryInput,
  update: (
    organizationId: string,
    inventoryId: string,
    input: UpdateInventoryInput,
  ) => Promise<InventoryItem>,
): Promise<InventoryItem> {
  return update(organizationId, inventoryId, input);
}

export function isAuthorizationError(error: unknown): boolean {
  if (error instanceof InventoryPageLoadError) {
    return isAuthorizationError(error.originalError);
  }
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

export function getRequestErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return "The request failed. Please try again.";
}

function parseNonNegativeInteger(value: string): number | null {
  const normalized = value.trim();
  if (!/^\d+$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isSafeInteger(parsed) ? parsed : null;
}
