import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type MutableRefObject,
  type Dispatch,
  type SetStateAction,
} from "react";
import { ApiError } from "../../lib/api";
import { useOrganization } from "../../features/organization/OrganizationContext";
import {
  canLoadTenantDashboard,
  getOrganizationContextMessage,
} from "../../features/organization/selection";
import { Button } from "../../components/ui/Button";
import { Card, CardContent, CardHeader } from "../../components/ui/Card";
import { getInventory, updateInventory } from "../../services/api/inventory";
import { getProducts } from "../../services/api/products";
import type { InventoryItem, Product } from "../../types";
import {
  canManageInventory,
  getRequestErrorMessage,
  getVisibleInventoryState,
  isAuthorizationError,
  isCurrentInventoryRequest,
  loadInventoryPageData,
  updateInventoryRecord,
  validateInventoryEdit,
  type InventoryEditValues,
  type OrganizationInventoryState,
} from "./inventory-page-state";

export function InventoryPage() {
  const { selectedOrganization, status } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;

  if (!canLoadTenantDashboard(status, organizationId) || !selectedOrganization) {
    return (
      <section className="products-page" aria-labelledby="inventory-heading">
        <h1 id="inventory-heading">Inventory</h1>
        <p className="products-context-message" role="status">
          {getOrganizationContextMessage(status) ??
            "Select a verified organization to view inventory."}
        </p>
      </section>
    );
  }

  return (
    <InventoryForOrganization
      key={selectedOrganization.organizationId}
      organizationId={selectedOrganization.organizationId}
      role={selectedOrganization.role}
    />
  );
}

function InventoryForOrganization({
  organizationId,
  role,
}: {
  organizationId: string;
  role: "Owner" | "Manager" | "Staff";
}) {
  const [pageState, setPageState] =
    useState<OrganizationInventoryState | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValues, setEditValues] = useState<InventoryEditValues | null>(null);
  const [validationErrors, setValidationErrors] = useState<
    Partial<Record<"quantity" | "reservedQuantity" | "reorderLevel", string>>
  >({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const canEdit = canManageInventory(role);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const requestId = ++requestIdRef.current;
    setPageState({
      organizationId,
      inventory: [],
      products: [],
      isLoading: true,
      error: null,
      authorizationError: false,
    });

    loadInventoryPageData(organizationId, getInventory, getProducts).then(
      (data) => {
        if (!active || !isCurrentInventoryRequest(requestId, requestIdRef.current)) {
          return;
        }
        setPageState({
          organizationId,
          ...data,
          isLoading: false,
          error: null,
          authorizationError: false,
        });
      },
      (error: unknown) => {
        if (!active || !isCurrentInventoryRequest(requestId, requestIdRef.current)) {
          return;
        }
        setPageState({
          organizationId,
          inventory: [],
          products: [],
          isLoading: false,
          error: getRequestErrorMessage(error),
          authorizationError: isAuthorizationError(error),
        });
      },
    );

    return () => {
      active = false;
      if (isCurrentInventoryRequest(requestId, requestIdRef.current)) {
        requestIdRef.current += 1;
      }
    };
  }, [organizationId]);

  const visibleState = getVisibleInventoryState(
    pageState,
    "ready",
    organizationId,
  );
  const productsById = new Map(
    (visibleState?.products ?? []).map((product) => [product.id, product]),
  );

  function beginEdit(item: InventoryItem) {
    setEditingId(item.id);
    setEditValues({
      quantity: String(item.quantity),
      reservedQuantity: String(item.reservedQuantity),
      reorderLevel: String(item.reorderLevel),
    });
    setValidationErrors({});
    setSaveError(null);
    setNotice(null);
  }

  function cancelEdit() {
    setEditingId(null);
    setEditValues(null);
    setValidationErrors({});
    setSaveError(null);
  }

  function updateEditValue(
    field: keyof InventoryEditValues,
    value: string,
  ) {
    setEditValues((current) => (current ? { ...current, [field]: value } : current));
    setValidationErrors((current) => ({ ...current, [field]: undefined }));
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingId || !editValues) return;

    const validation = validateInventoryEdit(editValues);
    if (!validation.input) {
      setValidationErrors(validation.errors);
      return;
    }

    setSavingId(editingId);
    setSaveError(null);
    setNotice(null);
    try {
      const updatedItem = await updateInventoryRecord(
        organizationId,
        editingId,
        validation.input,
        updateInventory,
      );
      if (!mountedRef.current) return;
      setPageState((current) =>
        current?.organizationId === organizationId
          ? {
              ...current,
              inventory: current.inventory.map((item) =>
                item.id === updatedItem.id ? updatedItem : item,
              ),
            }
          : current,
      );
      setEditingId(null);
      setEditValues(null);
      setNotice("Inventory updated.");
    } catch (error) {
      if (!mountedRef.current) return;
      const message = getRequestErrorMessage(error);
      setSaveError(
        error instanceof ApiError && (error.status === 401 || error.status === 403)
          ? `You are not authorized to update inventory. ${message}`
          : message,
      );
    } finally {
      if (mountedRef.current) setSavingId(null);
    }
  }

  const loading = visibleState?.isLoading ?? true;

  return (
    <section className="products-page" aria-labelledby="inventory-heading">
      <header className="products-header">
        <div>
          <h1 id="inventory-heading">Inventory</h1>
          <p>Review stock levels and update inventory records.</p>
        </div>
      </header>

      {notice && <p className="products-notice" role="status">{notice}</p>}

      <Card>
        <CardHeader
          title="Stock records"
          description="Available quantity is calculated from quantity minus reserved quantity."
          action={
            visibleState?.error ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  retryInventoryLoad(organizationId, requestIdRef, setPageState)
                }
              >
                Retry
              </Button>
            ) : undefined
          }
        />
        <CardContent>
          {loading && <p role="status">Loading inventory…</p>}
          {!loading && visibleState?.error && (
            <p className="products-error" role="alert">
              {visibleState.authorizationError
                ? `Inventory access was denied. ${visibleState.error}`
                : visibleState.error}
            </p>
          )}
          {!loading &&
            !visibleState?.error &&
            visibleState?.inventory.length === 0 && (
              <p className="products-empty">No inventory records were found.</p>
            )}
          {!loading &&
            !visibleState?.error &&
            visibleState &&
            visibleState.inventory.length > 0 && (
              <>
                {saveError && <p className="products-error" role="alert">{saveError}</p>}
                <div className="table-responsive">
                  <table className="data-table inventory-table">
                    <thead>
                      <tr>
                        <th scope="col">Product</th>
                        <th scope="col">SKU</th>
                        <th scope="col">Quantity</th>
                        <th scope="col">Reserved</th>
                        <th scope="col">Available</th>
                        <th scope="col">Reorder level</th>
                        {canEdit && <th scope="col">Actions</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {visibleState.inventory.map((item) => {
                        const product = productsById.get(item.productId);
                        return (
                          <InventoryRow
                            key={item.id}
                            item={item}
                            product={product}
                            canEdit={canEdit}
                            isEditing={editingId === item.id}
                            isSaving={savingId === item.id}
                            isBusy={savingId !== null}
                            values={editingId === item.id ? editValues : null}
                            errors={editingId === item.id ? validationErrors : {}}
                            onBeginEdit={() => beginEdit(item)}
                            onCancel={cancelEdit}
                            onChange={updateEditValue}
                            onSubmit={saveEdit}
                          />
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
        </CardContent>
      </Card>
    </section>
  );
}

function InventoryRow({
  item,
  product,
  canEdit,
  isEditing,
  isSaving,
  isBusy,
  values,
  errors,
  onBeginEdit,
  onCancel,
  onChange,
  onSubmit,
}: {
  item: InventoryItem;
  product: Product | undefined;
  canEdit: boolean;
  isEditing: boolean;
  isSaving: boolean;
  isBusy: boolean;
  values: InventoryEditValues | null;
  errors: Partial<Record<"quantity" | "reservedQuantity" | "reorderLevel", string>>;
  onBeginEdit: () => void;
  onCancel: () => void;
  onChange: (field: keyof InventoryEditValues, value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const cellContent = (field: keyof InventoryEditValues, value: number) => {
    if (!isEditing || !values) return value;
    const inputId = `inventory-${item.id}-${field}`;
    return (
      <div className="inventory-edit-field">
        <label className="visually-hidden" htmlFor={inputId}>
          {field === "quantity"
            ? "Quantity"
            : field === "reservedQuantity"
              ? "Reserved quantity"
              : "Reorder level"}
        </label>
        <input
          id={inputId}
          type="text"
          inputMode="numeric"
          value={values[field]}
          aria-invalid={Boolean(errors[field])}
          aria-describedby={errors[field] ? `${inputId}-error` : undefined}
          onChange={(event) => onChange(field, event.target.value)}
        />
        {errors[field] && (
          <span className="products-field-error" id={`${inputId}-error`}>
            {errors[field]}
          </span>
        )}
      </div>
    );
  };

  const quantity =
    isEditing && values ? Number(values.quantity) : item.quantity;
  const reserved =
    isEditing && values ? Number(values.reservedQuantity) : item.reservedQuantity;
  const validatedEdit = isEditing && values ? validateInventoryEdit(values).input : null;
  const validAvailable =
    isEditing
      ? validatedEdit !== null
      : Number.isSafeInteger(quantity) &&
        Number.isSafeInteger(reserved) &&
        quantity >= 0 &&
        reserved >= 0 &&
        reserved <= quantity;

  return (
    <tr>
      <td>{product?.name ?? "Product details unavailable"}</td>
      <td>{product?.sku ?? "—"}</td>
      <td>{cellContent("quantity", item.quantity)}</td>
      <td>{cellContent("reservedQuantity", item.reservedQuantity)}</td>
      <td>
        {validAvailable
          ? isEditing && validatedEdit
            ? validatedEdit.quantity - validatedEdit.reservedQuantity
            : quantity - reserved
          : "—"}
      </td>
      <td>{cellContent("reorderLevel", item.reorderLevel)}</td>
      {canEdit && (
        <td>
          {isEditing ? (
            <form className="inventory-row-actions" onSubmit={onSubmit}>
              <Button type="submit" size="sm" isLoading={isSaving}>
                Save
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isSaving}
                onClick={onCancel}
              >
                Cancel
              </Button>
            </form>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isBusy}
              onClick={onBeginEdit}
            >
              Edit
            </Button>
          )}
        </td>
      )}
    </tr>
  );
}

function retryInventoryLoad(
  organizationId: string,
  requestIdRef: MutableRefObject<number>,
  setPageState: Dispatch<
    SetStateAction<OrganizationInventoryState | null>
  >,
) {
  const requestId = ++requestIdRef.current;
  setPageState({
    organizationId,
    inventory: [],
    products: [],
    isLoading: true,
    error: null,
    authorizationError: false,
  });
  loadInventoryPageData(organizationId, getInventory, getProducts).then(
    (data) => {
      if (!isCurrentInventoryRequest(requestId, requestIdRef.current)) return;
      setPageState({
        organizationId,
        ...data,
        isLoading: false,
        error: null,
        authorizationError: false,
      });
    },
    (error: unknown) => {
      if (!isCurrentInventoryRequest(requestId, requestIdRef.current)) return;
      setPageState({
        organizationId,
        inventory: [],
        products: [],
        isLoading: false,
        error: getRequestErrorMessage(error),
        authorizationError: isAuthorizationError(error),
      });
    },
  );
}

export default InventoryPage;
