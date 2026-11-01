import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { ApiError } from "../../lib/api";
import { useOrganization } from "../../features/organization/OrganizationContext";
import {
  canLoadTenantDashboard,
  getOrganizationContextMessage,
} from "../../features/organization/selection";
import { getInventory } from "../../services/api/inventory";
import { createProduct, getProducts } from "../../services/api/products";
import type { CreateProductInput, InventoryItem, Product } from "../../types";
import { Button } from "../../components/ui/Button";
import { Card, CardContent, CardHeader } from "../../components/ui/Card";
import {
  canManageProducts,
  createProductAndReload,
  getRequestErrorMessage,
  getVisibleProductsState,
  isAuthorizationError,
  isCurrentProductsRequest,
  loadProductsPageData,
  validateProductForm,
  type OrganizationProductsState,
  type ProductFormValues,
} from "./products-page-state";

const EMPTY_FORM: ProductFormValues = {
  name: "",
  sku: "",
  unitPrice: "",
  description: "",
  category: "",
  barcode: "",
};

const currencyFormat = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
});

export function ProductsPage() {
  const { selectedOrganization, status } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;

  if (!canLoadTenantDashboard(status, organizationId) || !selectedOrganization) {
    return (
      <section className="products-page" aria-labelledby="products-heading">
        <h1 id="products-heading">Products</h1>
        <p className="products-context-message" role="status">
          {getOrganizationContextMessage(status) ??
            "Select a verified organization to view products."}
        </p>
      </section>
    );
  }

  return (
    <ProductsForOrganization
      key={selectedOrganization.organizationId}
      organizationId={selectedOrganization.organizationId}
      role={selectedOrganization.role}
    />
  );
}

function ProductsForOrganization({
  organizationId,
  role,
}: {
  organizationId: string;
  role: "Owner" | "Manager" | "Staff";
}) {
  const [pageState, setPageState] =
    useState<OrganizationProductsState | null>(null);
  const [form, setForm] = useState<ProductFormValues>(EMPTY_FORM);
  const [validationErrors, setValidationErrors] = useState<
    Partial<Record<"name" | "sku" | "unitPrice", string>>
  >({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const canCreate = canManageProducts(role);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const requestId = ++requestIdRef.current;
    setPageState({
      organizationId,
      products: [],
      inventory: null,
      inventoryError: null,
      inventoryAuthorizationError: false,
      isLoading: true,
      productsError: null,
      productsAuthorizationError: false,
    });

    loadProductsPageData(organizationId, getProducts, getInventory).then(
      (data) => {
        if (!active || !isCurrentProductsRequest(requestId, requestIdRef.current)) {
          return;
        }
        setPageState({
          organizationId,
          ...data,
          isLoading: false,
          productsError: null,
          productsAuthorizationError: false,
        });
      },
      (error: unknown) => {
        if (!active || !isCurrentProductsRequest(requestId, requestIdRef.current)) {
          return;
        }
        setPageState({
          organizationId,
          products: [],
          inventory: null,
          inventoryError: null,
          inventoryAuthorizationError: false,
          isLoading: false,
          productsError: getRequestErrorMessage(error),
          productsAuthorizationError: isAuthorizationError(error),
        });
      },
    );

    return () => {
      active = false;
      if (isCurrentProductsRequest(requestId, requestIdRef.current)) {
        requestIdRef.current += 1;
      }
    };
  }, [organizationId]);

  const visibleState = getVisibleProductsState(
    pageState,
    "ready",
    organizationId,
  );

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);
    setNotice(null);
    const validation = validateProductForm(form);
    if (!validation.input) {
      setValidationErrors(validation.errors);
      return;
    }

    setValidationErrors({});
    setIsSaving(true);
    try {
      const { refreshedData, refreshError } = await createProductAndReload(
        organizationId,
        validation.input,
        createProduct,
        (id) => loadProductsPageData(id, getProducts, getInventory),
      );
      if (!mountedRef.current) return;

      setForm(EMPTY_FORM);
      setNotice("Product created.");
      if (refreshedData) {
        setPageState({
          organizationId,
          ...refreshedData,
          isLoading: false,
          productsError: null,
          productsAuthorizationError: false,
        });
      } else {
        setPageState((current) => {
          const currentOrganizationState =
            current?.organizationId === organizationId ? current : null;
          return {
            organizationId,
            products: currentOrganizationState?.products ?? [],
            inventory: currentOrganizationState?.inventory ?? null,
            inventoryError: currentOrganizationState?.inventoryError ?? null,
            inventoryAuthorizationError:
              currentOrganizationState?.inventoryAuthorizationError ?? false,
            isLoading: false,
            productsError: `Product created, but the catalogue could not be refreshed: ${getRequestErrorMessage(refreshError)}`,
            productsAuthorizationError: isAuthorizationError(refreshError),
          };
        });
      }
    } catch (error) {
      if (!mountedRef.current) return;
      setSubmitError(
        error instanceof ApiError && (error.status === 401 || error.status === 403)
          ? `You are not authorized to create products. ${error.message}`
          : getRequestErrorMessage(error),
      );
    } finally {
      if (mountedRef.current) setIsSaving(false);
    }
  }

  function updateForm(field: keyof ProductFormValues, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
    if (field === "name" || field === "sku" || field === "unitPrice") {
      setValidationErrors((current) => ({ ...current, [field]: undefined }));
    }
  }

  const products = visibleState?.products ?? [];
  const inventoryByProductId = new Map(
    (visibleState?.inventory ?? []).map((item) => [item.productId, item]),
  );
  const loading = visibleState?.isLoading ?? true;

  return (
    <section className="products-page" aria-labelledby="products-heading">
      <header className="products-header">
        <div>
          <h1 id="products-heading">Products</h1>
          <p>Manage the product catalogue for this organization.</p>
        </div>
      </header>

      {notice && <p className="products-notice" role="status">{notice}</p>}

      {canCreate && (
        <Card>
          <CardHeader title="Add a product" />
          <CardContent>
            <form className="products-form" onSubmit={onSubmit} noValidate>
              <div className="products-form-grid">
                <FormField
                  id="product-name"
                  label="Name"
                  value={form.name}
                  required
                  error={validationErrors.name}
                  onChange={(value) => updateForm("name", value)}
                />
                <FormField
                  id="product-sku"
                  label="SKU"
                  value={form.sku}
                  required
                  error={validationErrors.sku}
                  onChange={(value) => updateForm("sku", value)}
                />
                <FormField
                  id="product-unit-price"
                  label="Unit price (₹)"
                  value={form.unitPrice}
                  required
                  inputMode="decimal"
                  error={validationErrors.unitPrice}
                  onChange={(value) => updateForm("unitPrice", value)}
                />
                <FormField
                  id="product-category"
                  label="Category"
                  value={form.category}
                  onChange={(value) => updateForm("category", value)}
                />
                <FormField
                  id="product-barcode"
                  label="Barcode"
                  value={form.barcode}
                  onChange={(value) => updateForm("barcode", value)}
                />
                <FormField
                  id="product-description"
                  label="Description"
                  value={form.description}
                  onChange={(value) => updateForm("description", value)}
                />
              </div>
              {submitError && <p className="products-error" role="alert">{submitError}</p>}
              <Button type="submit" isLoading={isSaving}>
                Create product
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader
          title="Catalogue"
          description="Products and their recorded stock."
          action={
            visibleState?.productsError || visibleState?.inventoryError ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => retryProductsLoad(organizationId, requestIdRef, setPageState)}
              >
                Retry
              </Button>
            ) : undefined
          }
        />
        <CardContent>
          {loading && <p role="status">Loading products…</p>}
          {!loading && visibleState?.productsError && (
            <p className="products-error" role="alert">
              {visibleState.productsAuthorizationError
                ? `Product access was denied. ${visibleState.productsError}`
                : `Products could not be loaded. ${visibleState.productsError}`}
            </p>
          )}
          {!loading && !visibleState?.productsError && visibleState?.inventoryError && (
            <p className="products-warning" role="alert">
              {visibleState.inventoryAuthorizationError
                ? `Inventory access was denied. Stock values are unavailable. ${visibleState.inventoryError}`
                : `Stock information could not be loaded. ${visibleState.inventoryError}`}
            </p>
          )}
          {!loading && !visibleState?.productsError && products.length === 0 && (
            <p className="products-empty">
              No products yet. {canCreate ? "Use the form above to add one." : ""}
            </p>
          )}
          {!loading && !visibleState?.productsError && products.length > 0 && (
            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Product</th>
                    <th scope="col">SKU</th>
                    <th scope="col">Category</th>
                    <th scope="col">Unit price</th>
                    <th scope="col">Stock</th>
                  </tr>
                </thead>
                <tbody>
                  {products.map((product) => (
                    <ProductRow
                      key={product.id}
                      product={product}
                      inventory={inventoryByProductId.get(product.id) ?? null}
                      inventoryLoaded={
                        visibleState !== null && visibleState.inventory !== null
                      }
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

function FormField({
  id,
  label,
  value,
  required = false,
  inputMode,
  error,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  required?: boolean;
  inputMode?: "decimal";
  error?: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="products-field">
      <label htmlFor={id}>
        {label}{required ? " *" : ""}
      </label>
      <input
        id={id}
        name={id}
        type="text"
        value={value}
        required={required}
        inputMode={inputMode}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {error && <span className="products-field-error" id={`${id}-error`}>{error}</span>}
    </div>
  );
}

function ProductRow({
  product,
  inventory,
  inventoryLoaded,
}: {
  product: Product;
  inventory: InventoryItem | null;
  inventoryLoaded: boolean;
}) {
  let stock = "Inventory unavailable";
  if (inventoryLoaded && !inventory) stock = "Inventory record unavailable";
  if (inventory) {
    stock = `Quantity ${inventory.quantity} · Reserved ${inventory.reservedQuantity} · Available ${inventory.quantity - inventory.reservedQuantity} · Reorder at ${inventory.reorderLevel}`;
  }

  return (
    <tr>
      <td>{product.name}</td>
      <td>{product.sku}</td>
      <td>{product.category || "—"}</td>
      <td>{currencyFormat.format(product.unitPriceInCents / 100)}</td>
      <td>{stock}</td>
    </tr>
  );
}

function retryProductsLoad(
  organizationId: string,
  requestIdRef: MutableRefObject<number>,
  setPageState: Dispatch<SetStateAction<OrganizationProductsState | null>>,
) {
  const requestId = ++requestIdRef.current;
  setPageState({
    organizationId,
    products: [],
    inventory: null,
    inventoryError: null,
    inventoryAuthorizationError: false,
    isLoading: true,
    productsError: null,
    productsAuthorizationError: false,
  });
  loadProductsPageData(organizationId, getProducts, getInventory).then(
    (data) => {
      if (!isCurrentProductsRequest(requestId, requestIdRef.current)) return;
      setPageState({
        organizationId,
        ...data,
        isLoading: false,
        productsError: null,
        productsAuthorizationError: false,
      });
    },
    (error: unknown) => {
      if (!isCurrentProductsRequest(requestId, requestIdRef.current)) return;
      setPageState({
        organizationId,
        products: [],
        inventory: null,
        inventoryError: null,
        inventoryAuthorizationError: false,
        isLoading: false,
        productsError: getRequestErrorMessage(error),
        productsAuthorizationError: isAuthorizationError(error),
      });
    },
  );
}

export default ProductsPage;
