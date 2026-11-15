import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { ApiError } from "../../lib/api";
import { useOrganization } from "../../features/organization/OrganizationContext";
import {
  canLoadTenantDashboard,
  getOrganizationContextMessage,
} from "../../features/organization/selection";
import { Button } from "../../components/ui/Button";
import { Card, CardContent, CardHeader } from "../../components/ui/Card";
import {
  createSupplier,
  deleteSupplier,
  getSuppliers,
  updateSupplier,
} from "../../services/api/suppliers";
import type {
  CreateSupplierInput,
  Supplier,
  UpdateSupplierInput,
} from "../../types";
import {
  canManageSuppliers,
  filterSuppliers,
  getRequestErrorMessage,
  getSupplierMutationErrorMessage,
  getVisibleSuppliersState,
  isAuthorizationError,
  isCurrentSuppliersRequest,
  loadSuppliersPageData,
  mutateSupplierAndReload,
  validateSupplierForm,
  type OrganizationSuppliersState,
  type SupplierFormValues,
} from "./suppliers-page-state";

const EMPTY_FORM: SupplierFormValues = {
  name: "",
  email: "",
  phone: "",
  address: "",
};

export function SuppliersPage() {
  const { selectedOrganization, status } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;

  if (!canLoadTenantDashboard(status, organizationId) || !selectedOrganization) {
    return (
      <section className="products-page" aria-labelledby="suppliers-heading">
        <h1 id="suppliers-heading">Suppliers</h1>
        <p className="products-context-message" role="status">
          {getOrganizationContextMessage(status) ??
            "Select a verified organization to manage suppliers."}
        </p>
      </section>
    );
  }

  return (
    <SuppliersForOrganization
      key={selectedOrganization.organizationId}
      organizationId={selectedOrganization.organizationId}
      role={selectedOrganization.role}
    />
  );
}

function SuppliersForOrganization({
  organizationId,
  role,
}: {
  organizationId: string;
  role: "Owner" | "Manager" | "Staff";
}) {
  const [pageState, setPageState] =
    useState<OrganizationSuppliersState | null>(null);
  const [form, setForm] = useState<SupplierFormValues>(EMPTY_FORM);
  const [editingSupplierId, setEditingSupplierId] = useState<string | null>(null);
  const [deleteConfirmationId, setDeleteConfirmationId] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<
    Partial<Record<"name" | "email", string>>
  >({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const canManage = canManageSuppliers(role);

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
      suppliers: [],
      isLoading: true,
      error: null,
      authorizationError: false,
    });

    loadSuppliersPageData(organizationId, getSuppliers).then(
      (suppliers) => {
        if (!active || !isCurrentSuppliersRequest(requestId, requestIdRef.current)) {
          return;
        }
        setPageState({
          organizationId,
          suppliers,
          isLoading: false,
          error: null,
          authorizationError: false,
        });
      },
      (error: unknown) => {
        if (!active || !isCurrentSuppliersRequest(requestId, requestIdRef.current)) {
          return;
        }
        setPageState({
          organizationId,
          suppliers: [],
          isLoading: false,
          error: getRequestErrorMessage(error),
          authorizationError: isAuthorizationError(error),
        });
      },
    );

    return () => {
      active = false;
      if (isCurrentSuppliersRequest(requestId, requestIdRef.current)) {
        requestIdRef.current += 1;
      }
    };
  }, [organizationId]);

  const visibleState = getVisibleSuppliersState(pageState, "ready", organizationId);
  const filteredSuppliers = filterSuppliers(visibleState?.suppliers ?? [], searchTerm);
  const loading = visibleState?.isLoading ?? true;

  function retryLoad() {
    const requestId = ++requestIdRef.current;
    setPageState({
      organizationId,
      suppliers: [],
      isLoading: true,
      error: null,
      authorizationError: false,
    });
    loadSuppliersPageData(organizationId, getSuppliers).then(
      (suppliers) => {
        if (!mountedRef.current || !isCurrentSuppliersRequest(requestId, requestIdRef.current)) {
          return;
        }
        setPageState({
          organizationId,
          suppliers,
          isLoading: false,
          error: null,
          authorizationError: false,
        });
      },
      (error: unknown) => {
        if (!mountedRef.current || !isCurrentSuppliersRequest(requestId, requestIdRef.current)) {
          return;
        }
        setPageState({
          organizationId,
          suppliers: [],
          isLoading: false,
          error: getRequestErrorMessage(error),
          authorizationError: isAuthorizationError(error),
        });
      },
    );
  }

  function editSupplier(supplier: Supplier) {
    setEditingSupplierId(supplier.id);
    setForm({
      name: supplier.name,
      email: supplier.email ?? "",
      phone: supplier.phone ?? "",
      address: supplier.address ?? "",
    });
    setValidationErrors({});
    setSubmitError(null);
    setNotice(null);
  }

  function cancelEdit() {
    setEditingSupplierId(null);
    setForm(EMPTY_FORM);
    setValidationErrors({});
    setSubmitError(null);
  }

  function updateForm(field: keyof SupplierFormValues, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
    if (field === "name" || field === "email") {
      setValidationErrors((current) => ({ ...current, [field]: undefined }));
    }
  }

  async function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);
    setNotice(null);
    const validation = validateSupplierForm(form);
    if (!validation.input) {
      setValidationErrors(validation.errors);
      return;
    }
    const validatedInput = validation.input;
    setValidationErrors({});
    setIsSaving(true);
    try {
      const updatingId = editingSupplierId;
      const updateInput = updatingId ? toUpdateInput(validation.input, form) : null;
      const { refreshedSuppliers, refreshError } = await mutateSupplierAndReload(
        organizationId,
        () =>
          updatingId && updateInput
            ? updateSupplier(organizationId, updatingId, updateInput)
            : createSupplier(organizationId, validatedInput),
        getSuppliers,
      );
      if (!mountedRef.current) return;
      setForm(EMPTY_FORM);
      setEditingSupplierId(null);
      if (refreshedSuppliers) {
        setPageState({
          organizationId,
          suppliers: refreshedSuppliers,
          isLoading: false,
          error: null,
          authorizationError: false,
        });
        setNotice(updatingId ? "Supplier updated." : "Supplier created.");
      } else {
        setPageState({
          organizationId,
          suppliers: [],
          isLoading: false,
          error: `Supplier ${updatingId ? "updated" : "created"}, but the list could not be refreshed: ${getRequestErrorMessage(refreshError)}`,
          authorizationError: isAuthorizationError(refreshError),
        });
      }
    } catch (error) {
      if (!mountedRef.current) return;
      const message = getRequestErrorMessage(error);
      setSubmitError(
        error instanceof ApiError && (error.status === 401 || error.status === 403)
          ? `You are not authorized to manage suppliers. ${message}`
          : message,
      );
    } finally {
      if (mountedRef.current) setIsSaving(false);
    }
  }

  async function confirmDelete(supplierId: string) {
    setDeletingId(supplierId);
    setSubmitError(null);
    setNotice(null);
    try {
      const { refreshedSuppliers, refreshError } = await mutateSupplierAndReload(
        organizationId,
        () => deleteSupplier(organizationId, supplierId),
        getSuppliers,
      );
      if (!mountedRef.current) return;
      setDeleteConfirmationId(null);
      if (refreshedSuppliers) {
        setPageState({
          organizationId,
          suppliers: refreshedSuppliers,
          isLoading: false,
          error: null,
          authorizationError: false,
        });
        setNotice("Supplier deleted.");
      } else {
        setPageState({
          organizationId,
          suppliers: [],
          isLoading: false,
          error: `Supplier deleted, but the list could not be refreshed: ${getRequestErrorMessage(refreshError)}`,
          authorizationError: isAuthorizationError(refreshError),
        });
      }
    } catch (error) {
      if (!mountedRef.current) return;
      setSubmitError(getSupplierMutationErrorMessage(error));
    } finally {
      if (mountedRef.current) setDeletingId(null);
    }
  }

  return (
    <section className="products-page" aria-labelledby="suppliers-heading">
      <header className="products-header">
        <div>
          <h1 id="suppliers-heading">Suppliers</h1>
          <p>Manage suppliers for this organization.</p>
        </div>
      </header>

      {notice && <p className="products-notice" role="status">{notice}</p>}

      {canManage && (
        <Card>
          <CardHeader title={editingSupplierId ? "Edit supplier" : "Add a supplier"} />
          <CardContent>
            <form className="products-form" onSubmit={submitForm} noValidate>
              <div className="products-form-grid">
                <SupplierField
                  id="supplier-name"
                  label="Name"
                  value={form.name}
                  required
                  error={validationErrors.name}
                  onChange={(value) => updateForm("name", value)}
                />
                <SupplierField
                  id="supplier-email"
                  label="Email"
                  value={form.email}
                  type="email"
                  error={validationErrors.email}
                  onChange={(value) => updateForm("email", value)}
                />
                <SupplierField
                  id="supplier-phone"
                  label="Phone"
                  value={form.phone}
                  onChange={(value) => updateForm("phone", value)}
                />
                <SupplierField
                  id="supplier-address"
                  label="Address"
                  value={form.address}
                  onChange={(value) => updateForm("address", value)}
                />
              </div>
              {submitError && <p className="products-error" role="alert">{submitError}</p>}
              <div className="inventory-row-actions">
                <Button type="submit" isLoading={isSaving} disabled={deletingId !== null}>
                  {editingSupplierId ? "Save changes" : "Create supplier"}
                </Button>
                {editingSupplierId && (
                  <Button type="button" variant="outline" onClick={cancelEdit} disabled={isSaving}>
                    Cancel
                  </Button>
                )}
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader
          title="Supplier directory"
          description="Suppliers are visible only within the selected organization."
          action={
            visibleState?.error ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isSaving || deletingId !== null}
                onClick={retryLoad}
              >
                Retry
              </Button>
            ) : undefined
          }
        />
        <CardContent>
          <div className="catalogue-search">
            <label className="visually-hidden" htmlFor="supplier-directory-search">Search suppliers</label>
            <input
              id="supplier-directory-search"
              type="search"
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
              placeholder="Search by name, email, phone, or address"
            />
          </div>
          {loading && <p role="status">Loading suppliers…</p>}
          {!loading && visibleState?.error && (
            <p className="products-error" role="alert">
              {visibleState.authorizationError
                ? `Supplier access was denied. ${visibleState.error}`
                : `Suppliers could not be loaded. ${visibleState.error}`}
            </p>
          )}
          {!loading && !visibleState?.error && visibleState?.suppliers.length === 0 && (
            <p className="products-empty">
              No suppliers yet. {canManage ? "Use the form above to add one." : ""}
            </p>
          )}
          {!loading && !visibleState?.error && visibleState && visibleState.suppliers.length > 0 && filteredSuppliers.length === 0 && (
            <p className="products-empty" role="status">No suppliers match your search.</p>
          )}
          {!loading && !visibleState?.error && visibleState && filteredSuppliers.length > 0 && (
            <>
              <div className="table-responsive">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Name</th>
                      <th scope="col">Email</th>
                      <th scope="col">Phone</th>
                      <th scope="col">Address</th>
                      {canManage && <th scope="col">Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredSuppliers.map((supplier) => (
                      <tr key={supplier.id}>
                        <td>{supplier.name}</td>
                        <td>{supplier.email ?? "—"}</td>
                        <td>{supplier.phone ?? "—"}</td>
                        <td>{supplier.address ?? "—"}</td>
                        {canManage && (
                          <td>
                            <div className="inventory-row-actions">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={isSaving || deletingId !== null}
                                onClick={() => editSupplier(supplier)}
                              >
                                Edit
                              </Button>
                              {deleteConfirmationId === supplier.id ? (
                                <>
                                  <Button
                                    type="button"
                                    variant="danger"
                                    size="sm"
                                    isLoading={deletingId === supplier.id}
                                    disabled={isSaving}
                                    onClick={() => void confirmDelete(supplier.id)}
                                  >
                                    Confirm delete
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={isSaving || deletingId === supplier.id}
                                    onClick={() => setDeleteConfirmationId(null)}
                                  >
                                    Cancel
                                  </Button>
                                </>
                              ) : (
                                <Button
                                  type="button"
                                  variant="danger"
                                  size="sm"
                                  disabled={isSaving || deletingId !== null}
                                  onClick={() => setDeleteConfirmationId(supplier.id)}
                                >
                                  Delete
                                </Button>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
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

function SupplierField({
  id,
  label,
  value,
  required = false,
  type = "text",
  error,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  required?: boolean;
  type?: "text" | "email";
  error?: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="products-field">
      <label htmlFor={id}>{label}{required ? " *" : ""}</label>
      <input
        id={id}
        name={id}
        type={type}
        value={value}
        required={required}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {error && <span className="products-field-error" id={`${id}-error`}>{error}</span>}
    </div>
  );
}

function toUpdateInput(input: CreateSupplierInput, values: SupplierFormValues): UpdateSupplierInput {
  return {
    name: input.name,
    email: values.email.trim() || null,
    phone: values.phone.trim() || null,
    address: values.address.trim() || null,
  };
}

export default SuppliersPage;
