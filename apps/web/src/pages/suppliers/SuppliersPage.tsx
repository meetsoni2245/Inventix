import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ApiError } from "../../lib/api";
import { useOrganization } from "../../features/organization/OrganizationContext";
import { canLoadTenantDashboard, getOrganizationContextMessage } from "../../features/organization/selection";
import { Button } from "../../components/ui/Button";
import {
  createSupplier,
  deleteSupplier,
  getSuppliers,
  updateSupplier,
} from "../../services/api/suppliers";
import type { CreateSupplierInput, Supplier, UpdateSupplierInput } from "../../types";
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
import "./suppliers-redesign.css";

const EMPTY_FORM: SupplierFormValues = { name: "", email: "", phone: "", address: "" };
const PAGE_SIZE = 8;
const dateFormatter = new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric" });

export function SuppliersPage() {
  const { selectedOrganization, status } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;

  if (!canLoadTenantDashboard(status, organizationId) || !selectedOrganization) {
    return (
      <section className="suppliers-redesign" aria-labelledby="suppliers-heading">
        <h1 id="suppliers-heading">Suppliers</h1>
        <p className="suppliers-context" role="status">
          {getOrganizationContextMessage(status) ?? "Select a verified organization to manage suppliers."}
        </p>
      </section>
    );
  }

  return (
    <SuppliersWorkspace
      key={selectedOrganization.organizationId}
      organizationId={selectedOrganization.organizationId}
      role={selectedOrganization.role}
    />
  );
}

function SuppliersWorkspace({
  organizationId,
  role,
}: {
  organizationId: string;
  role: "Owner" | "Manager" | "Staff";
}) {
  const [pageState, setPageState] = useState<OrganizationSuppliersState | null>(null);
  const [form, setForm] = useState<SupplierFormValues>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [deleteConfirmationId, setDeleteConfirmationId] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<Partial<Record<"name" | "email", string>>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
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
      organizationId, suppliers: [], isLoading: true, error: null, authorizationError: false,
    });
    loadSuppliersPageData(organizationId, getSuppliers).then(
      (suppliers) => {
        if (!active || !isCurrentSuppliersRequest(requestId, requestIdRef.current)) return;
        setPageState({ organizationId, suppliers, isLoading: false, error: null, authorizationError: false });
      },
      (error: unknown) => {
        if (!active || !isCurrentSuppliersRequest(requestId, requestIdRef.current)) return;
        setPageState({
          organizationId, suppliers: [], isLoading: false,
          error: getRequestErrorMessage(error), authorizationError: isAuthorizationError(error),
        });
      },
    );
    return () => {
      active = false;
      if (isCurrentSuppliersRequest(requestId, requestIdRef.current)) requestIdRef.current += 1;
    };
  }, [organizationId]);

  const visibleState = getVisibleSuppliersState(pageState, "ready", organizationId);
  const suppliers = visibleState?.suppliers ?? [];
  const loading = visibleState?.isLoading ?? true;
  const filteredSuppliers = filterSuppliers(suppliers, searchTerm);

  const stats = useMemo(() => {
    const withEmail = suppliers.filter((supplier) => Boolean(supplier.email?.trim())).length;
    const withPhone = suppliers.filter((supplier) => Boolean(supplier.phone?.trim())).length;
    const withAddress = suppliers.filter((supplier) => Boolean(supplier.address?.trim())).length;
    const recent = suppliers.filter((supplier) => {
      const timestamp = Date.parse(supplier.createdAt);
      return Number.isFinite(timestamp) && timestamp >= Date.now() - 30 * 24 * 60 * 60 * 1000;
    }).length;
    return { total: suppliers.length, withEmail, withPhone, withAddress, recent };
  }, [suppliers]);

  const totalPages = Math.max(1, Math.ceil(filteredSuppliers.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageSuppliers = filteredSuppliers.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  function retryLoad() {
    const requestId = ++requestIdRef.current;
    setPageState({ organizationId, suppliers: [], isLoading: true, error: null, authorizationError: false });
    loadSuppliersPageData(organizationId, getSuppliers).then(
      (nextSuppliers) => {
        if (!mountedRef.current || !isCurrentSuppliersRequest(requestId, requestIdRef.current)) return;
        setPageState({ organizationId, suppliers: nextSuppliers, isLoading: false, error: null, authorizationError: false });
      },
      (error: unknown) => {
        if (!mountedRef.current || !isCurrentSuppliersRequest(requestId, requestIdRef.current)) return;
        setPageState({
          organizationId, suppliers: [], isLoading: false,
          error: getRequestErrorMessage(error), authorizationError: isAuthorizationError(error),
        });
      },
    );
  }

  function beginCreate() {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setValidationErrors({});
    setSubmitError(null);
    setNotice(null);
    setShowForm(true);
  }

  function beginEdit(supplier: Supplier) {
    setEditingId(supplier.id);
    setForm({
      name: supplier.name,
      email: supplier.email ?? "",
      phone: supplier.phone ?? "",
      address: supplier.address ?? "",
    });
    setValidationErrors({});
    setSubmitError(null);
    setNotice(null);
    setShowForm(true);
  }

  function closeForm() {
    if (isSaving) return;
    setShowForm(false);
    setEditingId(null);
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
    setValidationErrors({});
    setIsSaving(true);
    try {
      const updatingId = editingId;
      const updateInput: UpdateSupplierInput | null = updatingId ? {
        name: validation.input.name,
        email: form.email.trim() || null,
        phone: form.phone.trim() || null,
        address: form.address.trim() || null,
      } : null;
      const { refreshedSuppliers, refreshError } = await mutateSupplierAndReload(
        organizationId,
        () => updatingId && updateInput
          ? updateSupplier(organizationId, updatingId, updateInput)
          : createSupplier(organizationId, validation.input as CreateSupplierInput),
        getSuppliers,
      );
      if (!mountedRef.current) return;
      setShowForm(false);
      setEditingId(null);
      setForm(EMPTY_FORM);
      if (refreshedSuppliers) {
        setPageState({ organizationId, suppliers: refreshedSuppliers, isLoading: false, error: null, authorizationError: false });
        setNotice(updatingId ? "Supplier updated successfully." : "Supplier added successfully.");
      } else {
        setPageState({
          organizationId, suppliers: [], isLoading: false,
          error: `Supplier ${updatingId ? "updated" : "created"}, but the directory could not be refreshed: ${getRequestErrorMessage(refreshError)}`,
          authorizationError: isAuthorizationError(refreshError),
        });
      }
    } catch (error) {
      if (!mountedRef.current) return;
      const message = getRequestErrorMessage(error);
      setSubmitError(error instanceof ApiError && (error.status === 401 || error.status === 403)
        ? `You are not authorized to manage suppliers. ${message}` : message);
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
        organizationId, () => deleteSupplier(organizationId, supplierId), getSuppliers,
      );
      if (!mountedRef.current) return;
      setDeleteConfirmationId(null);
      if (refreshedSuppliers) {
        setPageState({ organizationId, suppliers: refreshedSuppliers, isLoading: false, error: null, authorizationError: false });
        setNotice("Supplier deleted successfully.");
      } else {
        setPageState({
          organizationId, suppliers: [], isLoading: false,
          error: `Supplier deleted, but the directory could not be refreshed: ${getRequestErrorMessage(refreshError)}`,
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

  function exportCsv() {
    const header = ["Supplier ID", "Name", "Email", "Phone", "Address", "Created at"];
    const rows = filteredSuppliers.map((supplier) => [
      supplier.id, supplier.name, supplier.email ?? "", supplier.phone ?? "",
      supplier.address ?? "", supplier.createdAt,
    ]);
    const csv = [header, ...rows].map((row) =>
      row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(","),
    ).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "inventix-suppliers.csv";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="suppliers-redesign" aria-labelledby="suppliers-heading">
      <header className="suppliers-page-header">
        <div>
          <h1 id="suppliers-heading">Suppliers</h1>
          <p>Manage supplier relationships and contact information across your organization.</p>
        </div>
        <div className="suppliers-header-actions">
          <Button type="button" variant="outline" onClick={exportCsv} disabled={loading || Boolean(visibleState?.error) || suppliers.length === 0}>
            <span aria-hidden="true">⇩</span> Export
          </Button>
          {canManage && <Button type="button" onClick={beginCreate}><span aria-hidden="true">＋</span> Add supplier</Button>}
        </div>
      </header>

      {notice && <p className="suppliers-notice" role="status">{notice}</p>}
      {submitError && !showForm && <p className="suppliers-alert" role="alert">{submitError}</p>}

      <div className="suppliers-metrics">
        <Metric label="Total suppliers" value={loading ? "—" : String(stats.total)} detail="Registered in this organization" />
        <Metric label="Email contacts" value={loading ? "—" : String(stats.withEmail)} detail="Suppliers with an email address" />
        <Metric label="Phone contacts" value={loading ? "—" : String(stats.withPhone)} detail="Suppliers with a phone number" />
        <Metric label="Recently added" value={loading ? "—" : String(stats.recent)} detail="Added in the last 30 days" />
      </div>

      <div className="suppliers-overview-grid">
        <section className="suppliers-panel suppliers-overview-panel" aria-labelledby="supplier-overview-heading">
          <div className="suppliers-panel-heading">
            <div><h2 id="supplier-overview-heading">Supplier directory overview</h2><p>Contact information coverage</p></div>
          </div>
          {loading ? <p className="suppliers-muted">Loading supplier information…</p> : suppliers.length ? (
            <>
              <div className="suppliers-coverage-bar" aria-label="Contact information coverage">
                <span className="coverage-email" style={{ width: `${stats.withEmail / stats.total * 100}%` }} />
                <span className="coverage-phone" style={{ width: `${Math.max(0, stats.withPhone - stats.withEmail) / stats.total * 100}%` }} />
                <span className="coverage-missing" style={{ width: `${Math.max(0, stats.total - Math.max(stats.withEmail, stats.withPhone)) / stats.total * 100}%` }} />
              </div>
              <div className="suppliers-coverage-list">
                <div><i className="coverage-dot coverage-email" /><span>Email available</span><strong>{stats.withEmail} / {stats.total}</strong></div>
                <div><i className="coverage-dot coverage-phone" /><span>Phone available</span><strong>{stats.withPhone} / {stats.total}</strong></div>
                <div><i className="coverage-dot coverage-missing" /><span>Address available</span><strong>{stats.withAddress} / {stats.total}</strong></div>
              </div>
            </>
          ) : <p className="suppliers-muted">Supplier insights will appear after suppliers are added.</p>}
        </section>

        <section className="suppliers-panel suppliers-quick-panel" aria-labelledby="supplier-quick-heading">
          <div className="suppliers-panel-heading">
            <div><h2 id="supplier-quick-heading">Recently added</h2><p>Latest supplier records</p></div>
          </div>
          {loading ? <p className="suppliers-muted">Loading…</p> : suppliers.length ? (
            <div className="suppliers-recent-list">
              {[...suppliers].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 4).map((supplier) => (
                <div key={supplier.id}>
                  <span className="suppliers-avatar" aria-hidden="true">{supplier.name.trim().charAt(0).toUpperCase() || "S"}</span>
                  <div><strong>{supplier.name}</strong><small>{supplier.email || supplier.phone || "No contact details recorded"}</small></div>
                  <time>{Number.isNaN(Date.parse(supplier.createdAt)) ? "—" : dateFormatter.format(new Date(supplier.createdAt))}</time>
                </div>
              ))}
            </div>
          ) : <p className="suppliers-muted">No supplier records yet.</p>}
        </section>
      </div>

      {showForm && canManage && (
        <section className="suppliers-panel suppliers-form-panel" aria-labelledby="supplier-form-heading">
          <div className="suppliers-panel-heading">
            <div><h2 id="supplier-form-heading">{editingId ? "Edit supplier" : "Add a supplier"}</h2><p>Enter the supplier's contact details.</p></div>
            <Button type="button" variant="outline" size="sm" onClick={closeForm} disabled={isSaving}>Close</Button>
          </div>
          <form onSubmit={submitForm} noValidate>
            <div className="suppliers-form-grid">
              <SupplierField id="supplier-name" label="Supplier name" value={form.name} required error={validationErrors.name} onChange={(value) => updateForm("name", value)} />
              <SupplierField id="supplier-email" label="Email address" value={form.email} type="email" error={validationErrors.email} onChange={(value) => updateForm("email", value)} />
              <SupplierField id="supplier-phone" label="Phone number" value={form.phone} onChange={(value) => updateForm("phone", value)} />
              <SupplierField id="supplier-address" label="Address" value={form.address} onChange={(value) => updateForm("address", value)} />
            </div>
            {submitError && <p className="suppliers-alert" role="alert">{submitError}</p>}
            <div className="suppliers-form-actions">
              <Button type="button" variant="outline" onClick={closeForm} disabled={isSaving}>Cancel</Button>
              <Button type="submit" isLoading={isSaving} disabled={deletingId !== null}>{editingId ? "Save changes" : "Create supplier"}</Button>
            </div>
          </form>
        </section>
      )}

      <section className="suppliers-panel suppliers-directory-panel" aria-labelledby="all-suppliers-heading">
        <div className="suppliers-directory-heading">
          <div><h2 id="all-suppliers-heading">All suppliers</h2><p>Manage your supplier directory and account contact details</p></div>
          <label className="suppliers-search">
            <span aria-hidden="true">⌕</span>
            <input type="search" value={searchTerm} onChange={(event) => { setSearchTerm(event.target.value); setPage(1); }} placeholder="Search supplier or contact…" aria-label="Search suppliers" />
          </label>
        </div>

        {loading && <p className="suppliers-loading" role="status">Loading suppliers…</p>}
        {!loading && visibleState?.error && (
          <div className="suppliers-error-row" role="alert">
            <span>{visibleState.authorizationError ? `Supplier access was denied. ${visibleState.error}` : `Suppliers could not be loaded. ${visibleState.error}`}</span>
            <Button type="button" variant="outline" size="sm" onClick={retryLoad}>Retry</Button>
          </div>
        )}
        {!loading && !visibleState?.error && suppliers.length === 0 && (
          <div className="suppliers-empty"><span aria-hidden="true">♧</span><strong>No suppliers yet</strong><p>{canManage ? "Add your first supplier to start building your directory." : "Suppliers added to this organization will appear here."}</p>{canManage && <Button type="button" onClick={beginCreate}>Add supplier</Button>}</div>
        )}
        {!loading && !visibleState?.error && suppliers.length > 0 && filteredSuppliers.length === 0 && (
          <div className="suppliers-empty"><strong>No matching suppliers</strong><p>Try another name, email, phone number or address.</p></div>
        )}
        {!loading && !visibleState?.error && pageSuppliers.length > 0 && (
          <div className="suppliers-table-wrap">
            <table className="suppliers-table">
              <thead><tr>
                <th scope="col">Supplier</th><th scope="col">Email</th><th scope="col">Phone</th><th scope="col">Address</th><th scope="col">Added</th>
                {canManage && <th scope="col">Actions</th>}
              </tr></thead>
              <tbody>
                {pageSuppliers.map((supplier) => (
                  <tr key={supplier.id}>
                    <td><div className="suppliers-name-cell"><span className="suppliers-avatar" aria-hidden="true">{supplier.name.trim().charAt(0).toUpperCase() || "S"}</span><div><strong>{supplier.name}</strong><small>{supplier.id}</small></div></div></td>
                    <td>{supplier.email ? <a href={`mailto:${supplier.email}`}>{supplier.email}</a> : <span className="suppliers-dash">—</span>}</td>
                    <td>{supplier.phone ? <a href={`tel:${supplier.phone}`}>{supplier.phone}</a> : <span className="suppliers-dash">—</span>}</td>
                    <td className="suppliers-address">{supplier.address || <span className="suppliers-dash">—</span>}</td>
                    <td>{Number.isNaN(Date.parse(supplier.createdAt)) ? "—" : dateFormatter.format(new Date(supplier.createdAt))}</td>
                    {canManage && <td><div className="suppliers-row-actions">
                      {deleteConfirmationId === supplier.id ? (
                        <>
                          <Button type="button" size="sm" variant="danger" isLoading={deletingId === supplier.id} disabled={isSaving} onClick={() => void confirmDelete(supplier.id)}>Confirm</Button>
                          <Button type="button" size="sm" variant="outline" disabled={deletingId === supplier.id} onClick={() => setDeleteConfirmationId(null)}>Cancel</Button>
                        </>
                      ) : (
                        <>
                          <Button type="button" size="sm" variant="outline" disabled={isSaving || deletingId !== null} onClick={() => beginEdit(supplier)}>Edit</Button>
                          <Button type="button" size="sm" variant="danger" disabled={isSaving || deletingId !== null} onClick={() => setDeleteConfirmationId(supplier.id)}>Delete</Button>
                        </>
                      )}
                    </div></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {filteredSuppliers.length > 0 && !loading && !visibleState?.error && (
          <div className="suppliers-pagination">
            <span>Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filteredSuppliers.length)} of {filteredSuppliers.length} suppliers</span>
            <div><Button type="button" size="sm" variant="outline" disabled={safePage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>Previous</Button><span>Page {safePage} of {totalPages}</span><Button type="button" size="sm" variant="outline" disabled={safePage >= totalPages} onClick={() => setPage((value) => Math.min(totalPages, value + 1))}>Next</Button></div>
          </div>
        )}
      </section>
    </section>
  );
}

function Metric({ label, value, detail }: { label: string; value: string; detail: string }) {
  return <article className="suppliers-metric"><span>{label}</span><strong>{value}</strong><p>{detail}</p></article>;
}

function SupplierField({
  id, label, value, required = false, type = "text", error, onChange,
}: {
  id: string; label: string; value: string; required?: boolean;
  type?: "text" | "email"; error?: string; onChange: (value: string) => void;
}) {
  return <div className="suppliers-field">
    <label htmlFor={id}>{label}{required ? " *" : ""}</label>
    <input id={id} name={id} type={type} value={value} required={required}
      aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : undefined}
      onChange={(event) => onChange(event.target.value)} />
    {error && <small id={`${id}-error`}>{error}</small>}
  </div>;
}

export default SuppliersPage;
