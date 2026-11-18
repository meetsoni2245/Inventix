import "./ProductsPage.css";

import {
  useEffect,
  useMemo,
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
import {
  createProduct,
  deleteProduct,
  getProducts,
  updateProduct,
} from "../../services/api/products";
import type { InventoryItem, Product } from "../../types";
import { Button } from "../../components/ui/Button";
import { Card, CardContent, CardHeader } from "../../components/ui/Card";
import {
  canManageProducts,
  createProductAndReload,
  filterProducts,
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

type StockFilter = "all" | "healthy" | "low" | "out" | "unavailable";

const PAGE_SIZE = 8;

export function ProductsPage() {
  const { selectedOrganization, status } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;

  if (!canLoadTenantDashboard(status, organizationId) || !selectedOrganization) {
    return (
      <section className="products-page" aria-labelledby="products-heading">
        <h1 id="products-heading">Products</h1>
        <p className="products-context-message" role="status">
          {getOrganizationContextMessage(status) ??
            "Your verified organization context is required to view products."}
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
  const [searchTerm, setSearchTerm] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [stockFilter, setStockFilter] = useState<StockFilter>("all");
  const [currentPage, setCurrentPage] = useState(1);
  const [isSaving, setIsSaving] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editingProductId, setEditingProductId] = useState<string | null>(null);
  const [deleteConfirmationId, setDeleteConfirmationId] = useState<string | null>(null);
  const [deletingProductId, setDeletingProductId] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const canManage = canManageProducts(role);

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
      if (editingProductId) {
        const updated = await updateProduct(
          organizationId,
          editingProductId,
          validation.input,
        );
        if (!mountedRef.current) return;

        setPageState((current) =>
          current?.organizationId === organizationId
            ? {
              ...current,
              products: current.products.map((product) =>
                product.id === updated.id ? updated : product,
              ),
            }
            : current,
        );
        setNotice("Product updated successfully.");
      } else {
        const { product, refreshedData, refreshError } =
          await createProductAndReload(
            organizationId,
            validation.input,
            createProduct,
            (id) => loadProductsPageData(id, getProducts, getInventory),
          );

        if (!mountedRef.current) return;

        setNotice("Product created successfully.");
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
              products: currentOrganizationState?.products ?? [product],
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
      }

      setEditingProductId(null);
      setForm(EMPTY_FORM);
      setShowForm(false);
      setCurrentPage(1);
    } catch (error) {
      if (!mountedRef.current) return;
      setSubmitError(
        error instanceof ApiError && (error.status === 401 || error.status === 403)
          ? `You are not authorized to ${editingProductId ? "update" : "create"} products. ${error.message}`
          : getRequestErrorMessage(error),
      );
    } finally {
      if (mountedRef.current) setIsSaving(false);
    }
  }

  function beginCreate() {
    setEditingProductId(null);
    setForm(EMPTY_FORM);
    setValidationErrors({});
    setSubmitError(null);
    setNotice(null);
    setShowForm(true);
  }

  function beginEdit(product: Product) {
    setEditingProductId(product.id);
    setForm({
      name: product.name,
      sku: product.sku,
      unitPrice: (product.unitPriceInCents / 100).toFixed(2),
      description: product.description ?? "",
      category: product.category ?? "",
      barcode: product.barcode ?? "",
    });
    setValidationErrors({});
    setSubmitError(null);
    setNotice(null);
    setShowForm(true);
  }

  function cancelForm() {
    setShowForm(false);
    setEditingProductId(null);
    setForm(EMPTY_FORM);
    setValidationErrors({});
    setSubmitError(null);
  }

  async function confirmDelete(product: Product) {
    if (deletingProductId) return;

    setDeletingProductId(product.id);
    setSubmitError(null);
    setNotice(null);

    try {
      await deleteProduct(organizationId, product.id);
      if (!mountedRef.current) return;

      setPageState((current) =>
        current?.organizationId === organizationId
          ? {
            ...current,
            products: current.products.filter((item) => item.id !== product.id),
          }
          : current,
      );
      setDeleteConfirmationId(null);
      if (editingProductId === product.id) cancelForm();
      setNotice("Product deleted.");
    } catch (error) {
      if (!mountedRef.current) return;
      setSubmitError(getRequestErrorMessage(error));
    } finally {
      if (mountedRef.current) setDeletingProductId(null);
    }
  }

  function updateForm(field: keyof ProductFormValues, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
    if (field === "name" || field === "sku" || field === "unitPrice") {
      setValidationErrors((current) => ({ ...current, [field]: undefined }));
    }
  }

  const products = visibleState?.products ?? [];
  const inventory = visibleState?.inventory ?? null;
  const inventoryByProductId = useMemo(
    () => new Map((inventory ?? []).map((item) => [item.productId, item])),
    [inventory],
  );
  const categories = useMemo(
    () =>
      [...new Set(products.map((product) => product.category?.trim()).filter(
        (category): category is string => Boolean(category),
      ))].sort((a, b) => a.localeCompare(b)),
    [products],
  );

  const stockCounts = useMemo(() => {
    let low = 0;
    let out = 0;
    let healthy = 0;

    for (const item of inventory ?? []) {
      const available = item.quantity - item.reservedQuantity;
      if (available <= 0) out += 1;
      else if (available <= item.reorderLevel) low += 1;
      else healthy += 1;
    }

    return { low, out, healthy };
  }, [inventory]);

  const filteredProducts = useMemo(() => {
    let result = filterProducts(products, searchTerm);

    if (categoryFilter !== "all") {
      result = result.filter((product) => product.category === categoryFilter);
    }

    if (stockFilter !== "all") {
      result = result.filter((product) => {
        const item = inventoryByProductId.get(product.id);
        if (!item) return stockFilter === "unavailable";
        const available = item.quantity - item.reservedQuantity;
        if (stockFilter === "out") return available <= 0;
        if (stockFilter === "low") {
          return available > 0 && available <= item.reorderLevel;
        }
        if (stockFilter === "healthy") return available > item.reorderLevel;
        return false;
      });
    }

    return result;
  }, [products, searchTerm, categoryFilter, stockFilter, inventoryByProductId]);

  const totalPages = Math.max(1, Math.ceil(filteredProducts.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedProducts = filteredProducts.slice(
    (safePage - 1) * PAGE_SIZE,
    safePage * PAGE_SIZE,
  );
  const loading = visibleState?.isLoading ?? true;
  const categoryCount = categories.length;

  return (
    <section className="products-page" aria-labelledby="products-heading">
      <header className="products-header products-header--redesigned">
        <div>
          <p className="products-eyebrow">WORKSPACE / CATALOGUE</p>
          <h1 id="products-heading">Products</h1>
          <p>Manage your product catalogue, pricing and availability.</p>
        </div>
        {canManage && !showForm && (
          <Button type="button" onClick={beginCreate}>
            + Add product
          </Button>
        )}
      </header>

      {notice && <p className="products-notice" role="status">{notice}</p>}
      {submitError && !showForm && (
        <p className="products-error" role="alert">{submitError}</p>
      )}

      {showForm && canManage ? (
        <ProductEditor
          form={form}
          errors={validationErrors}
          submitError={submitError}
          isSaving={isSaving}
          isEditing={Boolean(editingProductId)}
          onChange={updateForm}
          onSubmit={onSubmit}
          onCancel={cancelForm}
        />
      ) : (
        <>
          <div className="products-metrics" aria-label="Product catalogue summary">
            <MetricCard label="Total products" value={loading ? "—" : products.length.toLocaleString("en-IN")} detail="Across your catalogue" />
            <MetricCard label="Low-stock products" value={loading || !inventory ? "—" : stockCounts.low.toLocaleString("en-IN")} detail="At or below reorder level" tone="warning" />
            <MetricCard label="Out of stock" value={loading || !inventory ? "—" : stockCounts.out.toLocaleString("en-IN")} detail="No available units" tone="danger" />
            <MetricCard label="Categories" value={loading ? "—" : categoryCount.toLocaleString("en-IN")} detail="Distinct product categories" />
          </div>

          <Card>
            <CardHeader
              title="Product catalogue"
              description={`${filteredProducts.length.toLocaleString("en-IN")} ${filteredProducts.length === 1 ? "product" : "products"} found`}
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
              <div className="products-toolbar">
                <label className="products-search">
                  <span aria-hidden="true">⌕</span>
                  <span className="visually-hidden">Search products</span>
                  <input
                    type="search"
                    value={searchTerm}
                    onChange={(event) => {
                      setSearchTerm(event.target.value);
                      setCurrentPage(1);
                    }}
                    placeholder="Search by product name, SKU or barcode"
                  />
                </label>

                <label className="products-filter">
                  <span className="visually-hidden">Filter by category</span>
                  <select value={categoryFilter} onChange={(event) => {
                    setCategoryFilter(event.target.value);
                    setCurrentPage(1);
                  }}>
                    <option value="all">All categories</option>
                    {categories.map((category) => (
                      <option key={category} value={category}>{category}</option>
                    ))}
                  </select>
                </label>

                <label className="products-filter">
                  <span className="visually-hidden">Filter by stock status</span>
                  <select value={stockFilter} onChange={(event) => {
                    setStockFilter(event.target.value as StockFilter);
                    setCurrentPage(1);
                  }}>
                    <option value="all">Any stock</option>
                    <option value="healthy">Healthy stock</option>
                    <option value="low">Low stock</option>
                    <option value="out">Out of stock</option>
                    <option value="unavailable">Inventory unavailable</option>
                  </select>
                </label>

                <Button type="button" size="sm" variant="outline" onClick={() => exportProducts(filteredProducts, inventoryByProductId)}>
                  Export CSV
                </Button>
              </div>

              {loading && <p className="products-empty" role="status">Loading your catalogue…</p>}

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
                <div className="products-empty-state">
                  <span className="products-empty-icon" aria-hidden="true">▤</span>
                  <h3>Your catalogue is empty</h3>
                  <p>{canManage ? "Add your first product to start managing your catalogue." : "Products added to your organization will appear here."}</p>
                  {canManage && <Button type="button" onClick={beginCreate}>Add your first product</Button>}
                </div>
              )}

              {!loading && !visibleState?.productsError && products.length > 0 && filteredProducts.length === 0 && (
                <p className="products-empty" role="status">No products match these search and filter settings.</p>
              )}

              {!loading && !visibleState?.productsError && filteredProducts.length > 0 && (
                <>
                  <div className="products-table-wrap">
                    <table className="data-table products-table">
                      <thead>
                        <tr>
                          <th scope="col">Product</th>
                          <th scope="col">SKU</th>
                          <th scope="col">Category</th>
                          <th scope="col">Unit price</th>
                          <th scope="col">Available stock</th>
                          <th scope="col">Stock status</th>
                          {canManage && <th scope="col">Actions</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {paginatedProducts.map((product) => (
                          <ProductRow
                            key={product.id}
                            product={product}
                            inventory={inventoryByProductId.get(product.id) ?? null}
                            inventoryLoaded={inventory !== null}
                            canManage={canManage}
                            deleteConfirmation={deleteConfirmationId === product.id}
                            isDeleting={deletingProductId === product.id}
                            isBusy={isSaving || deletingProductId !== null}
                            onEdit={() => beginEdit(product)}
                            onRequestDelete={() => setDeleteConfirmationId(product.id)}
                            onConfirmDelete={() => void confirmDelete(product)}
                            onCancelDelete={() => setDeleteConfirmationId(null)}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="products-pagination">
                    <span>
                      Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filteredProducts.length)} of {filteredProducts.length}
                    </span>
                    <div className="products-pagination-controls">
                      <Button type="button" size="sm" variant="outline" disabled={safePage <= 1} onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}>Previous</Button>
                      <span>Page {safePage} of {totalPages}</span>
                      <Button type="button" size="sm" variant="outline" disabled={safePage >= totalPages} onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))}>Next</Button>
                    </div>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </section>
  );
}

function MetricCard({
  label,
  value,
  detail,
  tone = "default",
}: {
  label: string;
  value: string;
  detail: string;
  tone?: "default" | "warning" | "danger";
}) {
  return (
    <article className={`products-metric products-metric--${tone}`}>
      <p>{label}</p>
      <strong>{value}</strong>
      <span>{detail}</span>
    </article>
  );
}

function ProductEditor({
  form,
  errors,
  submitError,
  isSaving,
  isEditing,
  onChange,
  onSubmit,
  onCancel,
}: {
  form: ProductFormValues;
  errors: Partial<Record<"name" | "sku" | "unitPrice", string>>;
  submitError: string | null;
  isSaving: boolean;
  isEditing: boolean;
  onChange: (field: keyof ProductFormValues, value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}) {
  return (
    <section className="product-editor-page" aria-labelledby="product-editor-heading">
      <button className="products-back-link" type="button" onClick={onCancel}>
        ‹ Back to products
      </button>
      <header className="products-header">
        <div>
          <p className="products-eyebrow">PRODUCT CATALOGUE</p>
          <h1 id="product-editor-heading">{isEditing ? "Edit product" : "Add product"}</h1>
          <p>{isEditing ? "Update product details and pricing." : "Add product details, set pricing and track its catalogue information."}</p>
        </div>
        <span className="products-required-note">* Required fields</span>
      </header>

      <form className="product-editor-layout" onSubmit={onSubmit} noValidate>
        <div className="product-editor-main">
          <Card>
            <CardHeader title="Product details" description="Start with the information customers and your team will see." />
            <CardContent>
              <div className="product-editor-grid">
                <FormField id="product-name" label="Product name" value={form.name} required error={errors.name} onChange={(value) => onChange("name", value)} />
                <FormField id="product-sku" label="SKU" value={form.sku} required error={errors.sku} onChange={(value) => onChange("sku", value)} />
                <FormField id="product-category" label="Category" value={form.category} onChange={(value) => onChange("category", value)} placeholder="e.g. Apparel" />
                <FormField id="product-barcode" label="Barcode" value={form.barcode} onChange={(value) => onChange("barcode", value)} placeholder="Scan or enter barcode" />
                <div className="products-field products-field--full">
                  <label htmlFor="product-description">Description <span>(optional)</span></label>
                  <textarea id="product-description" value={form.description} onChange={(event) => onChange("description", event.target.value)} rows={4} placeholder="Describe the product, materials or key features…" />
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader title="Pricing" description="Set the selling price used throughout the catalogue." />
            <CardContent>
              <div className="product-editor-grid product-editor-grid--pricing">
                <FormField id="product-unit-price" label="Selling price (₹)" value={form.unitPrice} required inputMode="decimal" error={errors.unitPrice} onChange={(value) => onChange("unitPrice", value)} placeholder="0.00" />
              </div>
              <p className="products-field-hint">Prices are stored in Indian rupees. Cost price and tax configuration are not currently part of the product API.</p>
            </CardContent>
          </Card>
        </div>

        <aside className="product-editor-aside">
          <Card>
            <CardHeader title="Catalogue status" />
            <CardContent>
              <span className="products-status-pill">Active catalogue record</span>
              <p className="products-field-hint">Product availability is managed through inventory records, not through a separate product-status field.</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader title="Organization" />
            <CardContent>
              <p className="products-organization-copy">This product will be created in your currently verified organization.</p>
              <p className="products-field-hint">Category is optional and helps keep your catalogue organized.</p>
            </CardContent>
          </Card>
          <div className="products-editor-tip">
            <strong>Keep your catalogue consistent</strong>
            <p>Use a unique SKU for every product. Add a barcode when one is available so products can be identified quickly.</p>
          </div>
        </aside>

        {submitError && <p className="products-error product-editor-error" role="alert">{submitError}</p>}

        <footer className="product-editor-footer">
          <span>Review the details before saving this product.</span>
          <div>
            <Button type="button" variant="outline" disabled={isSaving} onClick={onCancel}>Cancel</Button>
            <Button type="submit" isLoading={isSaving}>{isEditing ? "Save changes" : "Add product"}</Button>
          </div>
        </footer>
      </form>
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
  placeholder,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  required?: boolean;
  inputMode?: "decimal";
  error?: string;
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="products-field">
      <label htmlFor={id}>
        {label}{required ? " *" : ""} {!required && <span>(optional)</span>}
      </label>
      <input
        id={id}
        name={id}
        type="text"
        value={value}
        required={required}
        inputMode={inputMode}
        placeholder={placeholder}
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
  canManage,
  deleteConfirmation,
  isDeleting,
  isBusy,
  onEdit,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: {
  product: Product;
  inventory: InventoryItem | null;
  inventoryLoaded: boolean;
  canManage: boolean;
  deleteConfirmation: boolean;
  isDeleting: boolean;
  isBusy: boolean;
  onEdit: () => void;
  onRequestDelete: () => void;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
}) {
  const available = inventory
    ? inventory.quantity - inventory.reservedQuantity
    : null;

  let stockLabel = "Inventory unavailable";
  let stockTone = "unavailable";
  if (inventoryLoaded && !inventory) {
    stockLabel = "Not tracked";
    stockTone = "unavailable";
  } else if (inventory && available !== null) {
    if (available <= 0) {
      stockLabel = "Out of stock";
      stockTone = "out";
    } else if (available <= inventory.reorderLevel) {
      stockLabel = "Low stock";
      stockTone = "low";
    } else {
      stockLabel = "In stock";
      stockTone = "healthy";
    }
  }

  return (
    <tr>
      <td>
        <div className="products-product-cell">
          <span className="products-product-avatar" aria-hidden="true">
            {product.name.trim().charAt(0).toUpperCase() || "P"}
          </span>
          <span>
            <strong>{product.name}</strong>
            {product.description && <small>{product.description}</small>}
          </span>
        </div>
      </td>
      <td><span className="products-sku">{product.sku}</span></td>
      <td>{product.category || "—"}</td>
      <td>{currencyFormat.format(product.unitPriceInCents / 100)}</td>
      <td>{available === null ? "—" : `${available} units`}</td>
      <td><span className={`products-stock-badge products-stock-badge--${stockTone}`}>{stockLabel}</span></td>
      {canManage && (
        <td>
          <div className="inventory-row-actions">
            <Button type="button" size="sm" variant="outline" disabled={isBusy} onClick={onEdit}>Edit</Button>
            {deleteConfirmation ? (
              <>
                <Button type="button" size="sm" variant="danger" isLoading={isDeleting} disabled={isBusy && !isDeleting} onClick={onConfirmDelete}>Confirm</Button>
                <Button type="button" size="sm" variant="outline" disabled={isDeleting} onClick={onCancelDelete}>Cancel</Button>
              </>
            ) : (
              <Button type="button" size="sm" variant="danger" disabled={isBusy} onClick={onRequestDelete}>Delete</Button>
            )}
          </div>
        </td>
      )}
    </tr>
  );
}

function exportProducts(
  products: Product[],
  inventoryByProductId: Map<string, InventoryItem>,
) {
  const headers = ["Name", "SKU", "Category", "Barcode", "Unit price (INR)", "Available stock"];
  const rows = products.map((product) => {
    const inventory = inventoryByProductId.get(product.id);
    const available = inventory
      ? String(inventory.quantity - inventory.reservedQuantity)
      : "";
    return [
      product.name,
      product.sku,
      product.category ?? "",
      product.barcode ?? "",
      (product.unitPriceInCents / 100).toFixed(2),
      available,
    ];
  });

  const csv = [headers, ...rows]
    .map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(","))
    .join("\r\n");
  const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "inventix-products.csv";
  anchor.click();
  URL.revokeObjectURL(url);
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
