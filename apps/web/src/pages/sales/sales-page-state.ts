
import type { Product, Sale } from "../../types";

export interface EnrichedSale extends Sale {
  productName: string;
  productSku: string;
}

export interface SalesPageData {
  sales: EnrichedSale[];
  products: Product[];
  isLoading: boolean;
  error: string | null;
  authorizationError: boolean;
}

export interface SalesPageState extends SalesPageData {
  organizationId: string;
}

export interface SalesRequestRef {
  current: number;
}

/**
 * Loads sales and products for the selected organization.
 * Sales access relies on the authenticated organization context.
 */
export async function loadSalesPageData(
  organizationId: string,
  getSalesFn: () => Promise<Sale[]>,
  getProductsFn: (organizationId: string) => Promise<Product[]>
): Promise<SalesPageData> {
  try {
    const [salesData, productsData] = await Promise.all([
      getSalesFn(),
      getProductsFn(organizationId),
    ]);

    const productMap = new Map(
      productsData.map((product) => [product.id, product])
    );

    const enrichedSales: EnrichedSale[] = salesData.map((sale) => {
      const product = productMap.get(sale.productId);

      return {
        ...sale,
        productName: product?.name ?? "Unknown Product",
        productSku: product?.sku ?? "-",
      };
    });

    return {
      sales: enrichedSales,
      products: productsData,
      isLoading: false,
      error: null,
      authorizationError: false,
    };
  } catch (error: unknown) {
    return {
      sales: [],
      products: [],
      isLoading: false,
      error: getRequestErrorMessage(error),
      authorizationError: isAuthorizationError(error),
    };
  }
}

/**
 * Returns true only when a response belongs to
 * the most recently issued request.
 */
export function isCurrentSalesRequest(
  requestId: number,
  requestIdRef: SalesRequestRef
): boolean {
  return requestId === requestIdRef.current;
}

/**
 * Identifies common authorization failures.
 */
export function isAuthorizationError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const candidate = error as {
    status?: unknown;
    statusCode?: unknown;
    response?: {
      status?: unknown;
    };
  };

  const status =
    candidate.status ??
    candidate.statusCode ??
    candidate.response?.status;

  return status === 401 || status === 403;
}

/**
 * Returns a useful error message for request failures.
 */
export function getRequestErrorMessage(error: unknown): string {
  if (isAuthorizationError(error)) {
    return "You are not authorized to access sales for this organization.";
  }

  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }

  return "Failed to load sales data. Please try again.";
}

/**
 * Prevents stale organization data from being displayed.
 */
export function getVisibleSalesState(
  state: SalesPageState | null,
  organizationId: string | null
): SalesPageData {
  if (!organizationId || !state || state.organizationId !== organizationId) {
    return {
      sales: [],
      products: [],
      isLoading: true,
      error: null,
      authorizationError: false,
    };
  }

  if (state.error) {
    return {
      sales: [],
      products: state.products,
      isLoading: false,
      error: state.error,
      authorizationError: state.authorizationError,
    };
  }

  return {
    sales: state.sales,
    products: state.products,
    isLoading: state.isLoading,
    error: null,
    authorizationError: state.authorizationError,
  };
}
