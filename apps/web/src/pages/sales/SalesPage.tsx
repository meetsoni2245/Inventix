import { useCallback, useEffect, useRef, useState } from "react";
import { Modal } from "../../components/ui/Modal";
import { Button } from "../../components/ui/Button";

import { useOrganization } from "../../features/organization/OrganizationContext";
import {
  canLoadTenantDashboard,
  getOrganizationContextMessage,
} from "../../features/organization/selection";

import { getSales, createSale } from "../../services/api/sales";
import { getProducts } from "../../services/api/products";
import type { Sale, Product, CreateSaleInput } from "../../types";

import {
  isAuthorizationError,
  getRequestErrorMessage,
  isCurrentSalesRequest,
} from "./sales-page-state";

interface EnrichedSale extends Sale {
  productName: string;
  productSku: string;
}

interface SalesPageState {
  organizationId: string;
  sales: EnrichedSale[];
  products: Product[];
  isLoading: boolean;
  error: string | null;
  authorizationError: boolean;
}

const currencyFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
});

const dateFormatter = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "short",
  timeStyle: "short",
});

function enrichSales(sales: Sale[], products: Product[]): EnrichedSale[] {
  const productsById = new Map(products.map((product) => [product.id, product]));

  return sales.map((sale) => {
    const product = productsById.get(sale.productId);

    return {
      ...sale,
      productName: product?.name ?? "Unknown Product",
      productSku: product?.sku ?? "-",
    };
  });
}

export function SalesPage() {
  const { selectedOrganization, status } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;
  const canLoadSales = canLoadTenantDashboard(status, organizationId);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newProductId, setNewProductId] = useState("");
  const [newQuantity, setNewQuantity] = useState("1");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pageState, setPageState] = useState<SalesPageState | null>(null);

  const requestIdRef = useRef(0);
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
    };
  }, []);

  const loadSalesPage = useCallback(
    async (orgId: string) => {
      const requestId = ++requestIdRef.current;

      setPageState({
        organizationId: orgId,
        sales: [],
        products: [],
        isLoading: true,
        error: null,
        authorizationError: false,
      });

      try {
        // Sales requests use the authenticated organization context on the API.
        // Product requests explicitly receive the selected organization ID.

        const [salesData, productsData] = await Promise.all([
          getSales(orgId),
          getProducts(orgId),
        ]);


        if (
          !mountedRef.current ||
          !isCurrentSalesRequest(requestId, requestIdRef)
        ) {
          return;
        }

        setPageState({
          organizationId: orgId,
          sales: enrichSales(salesData, productsData),
          products: productsData,
          isLoading: false,
          error: null,
          authorizationError: false,
        });
      } catch (error) {
        if (
          !mountedRef.current ||
          !isCurrentSalesRequest(requestId, requestIdRef)
        ) {
          return;
        }

        setPageState({
          organizationId: orgId,
          sales: [],
          products: [],
          isLoading: false,
          error: getRequestErrorMessage(error),
          authorizationError: isAuthorizationError(error),
        });
      }
    },
    [],
  );

  useEffect(() => {
    if (!canLoadSales || !organizationId) {
      // Invalidate any request associated with the previous organization.
      requestIdRef.current += 1;
      setPageState(null);
      return;
    }

    void loadSalesPage(organizationId);
  }, [canLoadSales, organizationId, loadSalesPage]);

  const visibleState: SalesPageState | null =
    organizationId && pageState?.organizationId === organizationId
      ? pageState
      : null;

  const handleCreateSale = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const quantity = Number(newQuantity);

    if (
      !organizationId ||
      !newProductId ||
      !newQuantity.trim() ||
      !Number.isSafeInteger(quantity) ||
      quantity < 1
    ) {
      return;
    }

    setIsSubmitting(true);

    try {
      const input: CreateSaleInput = {
        productId: newProductId,
        quantity: quantity,
      };

      await createSale(organizationId, input);
      setShowCreateModal(false);
      setNewProductId("");
      setNewQuantity("1");

      // Refresh after the sale has been created. The loader owns request
      // sequencing and reports refresh failures in the table state.
      await loadSalesPage(organizationId);
    } catch (error) {
      window.alert(getRequestErrorMessage(error));
    } finally {
      if (mountedRef.current) {
        setIsSubmitting(false);
      }
    }
  };

  if (!canLoadSales || !selectedOrganization || !organizationId) {
    return (
      <section className="sales-page" aria-labelledby="sales-heading">
        <h1 id="sales-heading">Sales</h1>
        <p className="sales-context-message" role="status">
          {getOrganizationContextMessage(status) ??
            "Select a verified organization to view sales."}
        </p>
      </section>
    );
  }

  const isLoading = !visibleState || visibleState.isLoading;
  const error = visibleState?.error ?? null;
  const sales = visibleState?.sales ?? [];
  const products = visibleState?.products ?? [];

  return (
    <section className="sales-page" aria-labelledby="sales-heading">
      <header className="sales-header">
        <div>
          <h1 id="sales-heading">Sales</h1>
          <p className="sales-description">
            Review and manage sales transactions for your organization.
          </p>
        </div>

        <div className="sales-header-actions">
          <Button
            type="button"
            variant="primary"
            onClick={() => setShowCreateModal(true)}
            disabled={isSubmitting}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            New Sale
          </Button>
        </div>
      </header>

      <section
        className="sales-table-section"
        aria-labelledby="sales-table-heading"
      >
        <h2 id="sales-table-heading" className="visually-hidden">
          Sales Records
        </h2>

        <div className="table-responsive">
          <table className="sales-table">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Product</th>
                <th scope="col">SKU</th>
                <th scope="col">Quantity</th>
                <th scope="col">Unit Price</th>
                <th scope="col">Total</th>
              </tr>
            </thead>

            <tbody>
              {isLoading ? (
                <tr>
                  <td colSpan={6} role="status">
                    Loading sales…
                  </td>
                </tr>
              ) : error ? (
                <tr>
                  <td colSpan={6} className="sales-error">
                    <p role="alert">{error}</p>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => void loadSalesPage(organizationId)}
                    >
                      Retry
                    </Button>
                  </td>
                </tr>
              ) : sales.length === 0 ? (
                <tr>
                  <td colSpan={6} className="sales-empty">
                    No sales records found.
                  </td>
                </tr>
              ) : (
                sales.map((sale) => {
                  const soldAt = new Date(sale.soldAt);
                  const formattedDate = Number.isNaN(soldAt.getTime())
                    ? "Invalid date"
                    : dateFormatter.format(soldAt);

                  return (
                    <tr key={sale.id}>
                      <td>{formattedDate}</td>
                      <td>{sale.productName}</td>
                      <td>{sale.productSku}</td>
                      <td>{sale.quantity}</td>
                      <td>
                        {currencyFormatter.format(sale.unitPriceInCents / 100)}
                      </td>
                      <td>
                        {currencyFormatter.format(sale.totalPriceInCents / 100)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      <Modal
        isOpen={showCreateModal}
        onClose={() => {
          if (!isSubmitting) {
            setShowCreateModal(false);
          }
        }}
        title="Create New Sale"
      >
        <form onSubmit={handleCreateSale} className="space-y-4">
          <div className="space-y-1">
            <label htmlFor="sale-product">Product</label>
            <select
              id="sale-product"
              value={newProductId}
              onChange={(event) => setNewProductId(event.target.value)}
              required
              disabled={isSubmitting || products.length === 0}
              className="w-full"
            >
              <option value="">Select a product…</option>
              {products.map((product) => (
                <option key={product.id} value={product.id}>
                  {product.name} ({product.sku})
                </option>
              ))}
            </select>
            {products.length === 0 && (
              <p className="text-sm" role="status">
                No products are available for sale.
              </p>
            )}
          </div>


          <div className="space-y-1">
            <label htmlFor="sale-quantity">Quantity</label>
            <input
              id="sale-quantity"
              type="number"
              min={1}
              step={1}
              value={newQuantity}
              onChange={(event) => setNewQuantity(event.target.value)}
              required
              disabled={isSubmitting}
              className="w-full"
            />
          </div>
          <div className="flex justify-end space-x-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setShowCreateModal(false)}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={
                isSubmitting ||
                !newProductId ||
                Number(newQuantity) < 1 ||
                products.length === 0
              }
            >
              {isSubmitting ? "Creating…" : "Create Sale"}
            </Button>
          </div>
        </form>
      </Modal>
    </section>
  );
}

export default SalesPage;