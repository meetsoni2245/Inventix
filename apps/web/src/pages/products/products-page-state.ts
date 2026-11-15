import type { OrganizationContextStatus } from "../../features/organization/selection";
import { ApiError } from "../../lib/api";
import type {
  CreateProductInput,
  InventoryItem,
  OrganizationMembership,
  Product,
} from "../../types";

export interface ProductsPageData {
  products: Product[];
  inventory: InventoryItem[] | null;
  inventoryError: string | null;
  inventoryAuthorizationError: boolean;
}

export interface OrganizationProductsState extends ProductsPageData {
  organizationId: string;
  isLoading: boolean;
  productsError: string | null;
  productsAuthorizationError: boolean;
}

export interface ProductFormValues {
  name: string;
  sku: string;
  unitPrice: string;
  description: string;
  category: string;
  barcode: string;
}

export function filterProducts(products: Product[], query: string): Product[] {
  const term = query.trim().toLocaleLowerCase();
  if (!term) return products;

  return products.filter((product) =>
    [product.name, product.sku, product.barcode, product.category]
      .some((value) => value?.toLocaleLowerCase().includes(term))
  );
}

export type ProductFormValidation =
  | { input: CreateProductInput; errors: null }
  | { input: null; errors: Partial<Record<"name" | "sku" | "unitPrice", string>> };

export async function loadProductsPageData(
  organizationId: string,
  getProducts: (organizationId: string) => Promise<Product[]>,
  getInventory: (organizationId: string) => Promise<InventoryItem[]>,
): Promise<ProductsPageData> {
  const [productsResult, inventoryResult] = await Promise.allSettled([
    getProducts(organizationId),
    getInventory(organizationId),
  ]);
  if (productsResult.status === "rejected") {
    throw productsResult.reason;
  }

  return {
    products: productsResult.value,
    inventory:
      inventoryResult.status === "fulfilled" ? inventoryResult.value : null,
    inventoryError:
      inventoryResult.status === "rejected"
        ? getRequestErrorMessage(inventoryResult.reason)
        : null,
    inventoryAuthorizationError:
      inventoryResult.status === "rejected" &&
      isAuthorizationError(inventoryResult.reason),
  };
}

export function getVisibleProductsState(
  state: OrganizationProductsState | null,
  status: OrganizationContextStatus,
  organizationId: string | null,
): OrganizationProductsState | null {
  if (
    status !== "ready" ||
    !organizationId?.trim() ||
    state?.organizationId !== organizationId
  ) {
    return null;
  }
  return state;
}

export function isCurrentProductsRequest(
  requestId: number,
  currentRequestId: number,
): boolean {
  return requestId === currentRequestId;
}

export function canManageProducts(role: OrganizationMembership["role"]): boolean {
  return role === "Owner" || role === "Manager";
}

export function parseUnitPriceInCents(value: string): number | null {
  const normalized = value.trim();
  const match = /^(\d+)(?:\.(\d{0,2}))?$/.exec(normalized);
  if (!match) return null;

  const wholeRupees = Number(match[1]);
  const paise = Number((match[2] ?? "").padEnd(2, "0"));
  const cents = wholeRupees * 100 + paise;
  return Number.isSafeInteger(cents) ? cents : null;
}

export function validateProductForm(values: ProductFormValues): ProductFormValidation {
  const name = values.name.trim();
  const sku = values.sku.trim();
  const unitPriceInCents = parseUnitPriceInCents(values.unitPrice);
  const errors: Partial<Record<"name" | "sku" | "unitPrice", string>> = {};

  if (!name) errors.name = "Enter a product name.";
  if (!sku) errors.sku = "Enter a SKU.";
  if (unitPriceInCents === null) {
    errors.unitPrice = "Enter a non-negative price with up to two decimal places.";
  }
  if (Object.keys(errors).length > 0 || unitPriceInCents === null) {
    return { input: null, errors };
  }

  return {
    input: {
      name,
      sku,
      unitPriceInCents,
      ...optionalField("description", values.description),
      ...optionalField("category", values.category),
      ...optionalField("barcode", values.barcode),
    },
    errors: null,
  };
}

export async function createProductAndReload(
  organizationId: string,
  input: CreateProductInput,
  create: (
    organizationId: string,
    input: CreateProductInput,
  ) => Promise<Product>,
  load: (organizationId: string) => Promise<ProductsPageData>,
): Promise<{
  product: Product;
  refreshedData: ProductsPageData | null;
  refreshError: unknown | null;
}> {
  const product = await create(organizationId, input);
  try {
    return {
      product,
      refreshedData: await load(organizationId),
      refreshError: null,
    };
  } catch (refreshError) {
    return { product, refreshedData: null, refreshError };
  }
}

export function getRequestErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return "The request failed. Please try again.";
}

export function isAuthorizationError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

function optionalField(
  key: "description" | "category" | "barcode",
  value: string,
): Partial<CreateProductInput> {
  const trimmed = value.trim();
  return trimmed ? { [key]: trimmed } : {};
}
