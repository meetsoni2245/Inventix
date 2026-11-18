import { useEffect, useMemo, useRef, useState, type FormEvent, type MutableRefObject, type Dispatch, type SetStateAction } from "react";
import { ApiError } from "../../lib/api";
import { useOrganization } from "../../features/organization/OrganizationContext";
import { canLoadTenantDashboard, getOrganizationContextMessage } from "../../features/organization/selection";
import { Button } from "../../components/ui/Button";
import { getInventory, updateInventory } from "../../services/api/inventory";
import { getProducts } from "../../services/api/products";
import type { InventoryItem, Product } from "../../types";
import { canManageInventory, getRequestErrorMessage, getVisibleInventoryState, isAuthorizationError, isCurrentInventoryRequest, loadInventoryPageData, updateInventoryRecord, validateInventoryEdit, type InventoryEditValues, type OrganizationInventoryState } from "./inventory-page-state";
import "./inventory-page-redesign.css";

const PAGE_SIZE = 8;
const fmtNumber = (n: number) => new Intl.NumberFormat("en-IN").format(n);
const fmtMoney = (cents: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(cents / 100);
type StockFilter = "all" | "healthy" | "low" | "out";

export function InventoryPage() {
  const { selectedOrganization, status } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;
  if (!canLoadTenantDashboard(status, organizationId) || !selectedOrganization) {
    return <section className="inventory-redesign"><h1>Inventory</h1><p className="inventory-context" role="status">{getOrganizationContextMessage(status) ?? "Select a verified organization to view inventory."}</p></section>;
  }
  return <InventoryWorkspace key={selectedOrganization.organizationId} organizationId={selectedOrganization.organizationId} role={selectedOrganization.role} />;
}

function InventoryWorkspace({ organizationId, role }: { organizationId: string; role: "Owner" | "Manager" | "Staff" }) {
  const [pageState, setPageState] = useState<OrganizationInventoryState | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValues, setEditValues] = useState<InventoryEditValues | null>(null);
  const [errors, setErrors] = useState<Partial<Record<"quantity" | "reservedQuantity" | "reorderLevel", string>>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");
  const [stockFilter, setStockFilter] = useState<StockFilter>("all");
  const [page, setPage] = useState(1);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const tableRef = useRef<HTMLElement | null>(null);
  const canEdit = canManageInventory(role);

  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; requestIdRef.current += 1; }; }, []);
  useEffect(() => {
    let active = true;
    const requestId = ++requestIdRef.current;
    setPageState({ organizationId, inventory: [], products: [], isLoading: true, error: null, authorizationError: false });
    loadInventoryPageData(organizationId, getInventory, getProducts).then(data => {
      if (!active || !isCurrentInventoryRequest(requestId, requestIdRef.current)) return;
      setPageState({ organizationId, ...data, isLoading: false, error: null, authorizationError: false });
    }, (error: unknown) => {
      if (!active || !isCurrentInventoryRequest(requestId, requestIdRef.current)) return;
      setPageState({ organizationId, inventory: [], products: [], isLoading: false, error: getRequestErrorMessage(error), authorizationError: isAuthorizationError(error) });
    });
    return () => { active = false; if (isCurrentInventoryRequest(requestId, requestIdRef.current)) requestIdRef.current += 1; };
  }, [organizationId]);

  const visible = getVisibleInventoryState(pageState, "ready", organizationId);
  const loading = visible?.isLoading ?? true;
  const productsById = useMemo(() => new Map((visible?.products ?? []).map(p => [p.id, p])), [visible?.products]);
  const rows = useMemo(() => (visible?.inventory ?? []).map(item => ({ item, product: productsById.get(item.productId), available: Math.max(0, item.quantity - item.reservedQuantity) })), [visible?.inventory, productsById]);
  const categories = useMemo(() => [...new Set(rows.map(r => r.product?.category?.trim() || "Uncategorized"))].sort(), [rows]);
  const stats = useMemo(() => {
    let units = 0, healthy = 0, low = 0, out = 0, retailValue = 0;
    const byCategory = new Map<string, number>();
    rows.forEach(({ item, product, available }) => {
      units += item.quantity;
      if (available <= 0) out++; else if (available <= item.reorderLevel) low++; else healthy++;
      if (product) retailValue += product.unitPriceInCents * item.quantity;
      const name = product?.category?.trim() || "Uncategorized";
      byCategory.set(name, (byCategory.get(name) ?? 0) + item.quantity);
    });
    const topCategories = [...byCategory.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
    return { units, healthy, low, out, retailValue, topCategories, maxCategory: Math.max(1, ...topCategories.map(x => x[1])) };
  }, [rows]);
  const filtered = useMemo(() => rows.filter(({ item, product, available }) => {
    const q = search.trim().toLowerCase();
    const matchesText = !q || [product?.name, product?.sku, product?.category, product?.barcode].some(v => v?.toLowerCase().includes(q));
    const matchesCategory = category === "all" || (product?.category?.trim() || "Uncategorized") === category;
    const status: StockFilter = available <= 0 ? "out" : available <= item.reorderLevel ? "low" : "healthy";
    return matchesText && matchesCategory && (stockFilter === "all" || stockFilter === status);
  }), [rows, search, category, stockFilter]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  function beginEdit(item: InventoryItem) {
    setEditingId(item.id); setEditValues({ quantity: String(item.quantity), reservedQuantity: String(item.reservedQuantity), reorderLevel: String(item.reorderLevel) }); setErrors({}); setSaveError(null); setNotice(null);
  }
  function cancelEdit() { setEditingId(null); setEditValues(null); setErrors({}); setSaveError(null); }
  function changeValue(field: keyof InventoryEditValues, value: string) { setEditValues(current => current ? { ...current, [field]: value } : current); setErrors(current => ({ ...current, [field]: undefined })); }
  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!editingId || !editValues) return;
    const validation = validateInventoryEdit(editValues);
    if (!validation.input) { setErrors(validation.errors); return; }
    setSavingId(editingId); setSaveError(null); setNotice(null);
    try {
      const updated = await updateInventoryRecord(organizationId, editingId, validation.input, updateInventory);
      if (!mountedRef.current) return;
      setPageState(current => current?.organizationId === organizationId ? { ...current, inventory: current.inventory.map(item => item.id === updated.id ? updated : item) } : current);
      setEditingId(null); setEditValues(null); setNotice("Inventory record updated successfully.");
    } catch (error) {
      if (!mountedRef.current) return;
      const message = getRequestErrorMessage(error);
      setSaveError(error instanceof ApiError && (error.status === 401 || error.status === 403) ? `You are not authorized to update inventory. ${message}` : message);
    } finally { if (mountedRef.current) setSavingId(null); }
  }
  function exportCsv() {
    const header = ["Product", "SKU", "Category", "On hand", "Reserved", "Available", "Reorder at", "Unit price (INR)"];
    const data = filtered.map(({ item, product, available }) => [product?.name ?? "Product details unavailable", product?.sku ?? "", product?.category ?? "", item.quantity, item.reservedQuantity, available, item.reorderLevel, product ? (product.unitPriceInCents / 100).toFixed(2) : ""]);
    const csv = [header, ...data].map(row => row.map(value => `"${String(value).replace(/"/g, '""')}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "inventix-inventory.csv"; anchor.click(); URL.revokeObjectURL(url);
  }
  function retry() { retryInventoryLoad(organizationId, requestIdRef, setPageState); }

  return <section className="inventory-redesign" aria-labelledby="inventory-heading">
    <header className="inventory-page-header">
      <div><div className="inventory-breadcrumb"><span>Workspace</span><i>/</i><strong>Inventory</strong></div><h1 id="inventory-heading">Inventory</h1><p>Monitor stock levels, track quantities and manage inventory across your organization.</p></div>
      <div className="inventory-header-actions"><Button type="button" variant="outline" disabled={loading || Boolean(visible?.error) || rows.length === 0} onClick={exportCsv}><span aria-hidden="true">↓</span> Export</Button>{canEdit && <Button type="button" onClick={() => { tableRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); if (filtered[0]) beginEdit(filtered[0].item); }}><span aria-hidden="true">＋</span> Adjust stock</Button>}</div>
    </header>
    {notice && <p className="inventory-alert inventory-alert--success" role="status">{notice}</p>}
    {saveError && <p className="inventory-alert inventory-alert--error" role="alert">{saveError}</p>}
    {loading && <div className="inventory-loading" role="status">Loading inventory overview…</div>}
    {!loading && visible?.error && <div className="inventory-alert inventory-alert--error" role="alert"><span>{visible.authorizationError ? `Inventory access was denied. ${visible.error}` : visible.error}</span><Button type="button" variant="outline" size="sm" onClick={retry}>Retry</Button></div>}
    {!loading && !visible?.error && visible && <>
      <div className="inventory-metrics">
        <Metric label="Total units on hand" value={fmtNumber(stats.units)} detail={`Across ${fmtNumber(rows.length)} inventory records`} icon="▦" />
        <Metric label="Retail value on hand" value={fmtMoney(stats.retailValue)} detail="Estimated at listed unit prices" icon="₹" />
        <Metric label="Low stock items" value={fmtNumber(stats.low)} detail="At or below reorder level" icon="↘" tone="warning" />
        <Metric label="Out of stock" value={fmtNumber(stats.out)} detail="No available units" icon="!" tone="danger" />
      </div>
      <div className="inventory-insights-grid">
        <section className="inventory-panel inventory-health-panel"><div className="inventory-panel-heading"><div><h2>Stock health</h2><p>Inventory record distribution by availability</p></div></div>
          {rows.length ? <><div className="inventory-health-bar" role="img" aria-label={`${stats.healthy} healthy, ${stats.low} low stock, ${stats.out} out of stock`}><span className="is-healthy" style={{ width: `${stats.healthy / rows.length * 100}%` }} /><span className="is-low" style={{ width: `${stats.low / rows.length * 100}%` }} /><span className="is-out" style={{ width: `${stats.out / rows.length * 100}%` }} /></div><div className="inventory-health-legend"><div><i className="is-healthy" />Healthy stock<strong>{fmtNumber(stats.healthy)}</strong></div><div><i className="is-low" />Low stock<strong>{fmtNumber(stats.low)}</strong></div><div><i className="is-out" />Out of stock<strong>{fmtNumber(stats.out)}</strong></div></div></> : <p className="inventory-muted">Stock health will appear when inventory records exist.</p>}
        </section>
        <section className="inventory-panel inventory-category-panel"><div className="inventory-panel-heading"><div><h2>Stock by category</h2><p>Top categories by units on hand</p></div></div>
          {stats.topCategories.length ? <div className="inventory-category-bars">{stats.topCategories.map(([name, value], index) => <div className="inventory-category-row" key={name}><span title={name}>{name}</span><div><i className={`category-color-${index}`} style={{ width: `${value / stats.maxCategory * 100}%` }} /></div><strong>{fmtNumber(value)}</strong></div>)}</div> : <p className="inventory-muted">Category distribution will appear when inventory records exist.</p>}
        </section>
      </div>
      <section className="inventory-panel inventory-table-panel" ref={tableRef}>
        <div className="inventory-table-heading"><div><h2>Inventory items</h2><p>Showing {fmtNumber(pageRows.length)} of {fmtNumber(filtered.length)} records</p></div><div className="inventory-table-tools">
          <label className="inventory-search"><span aria-hidden="true">⌕</span><input value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} placeholder="Search SKU or product…" aria-label="Search inventory" /></label>
          <select value={stockFilter} onChange={e => { setStockFilter(e.target.value as StockFilter); setPage(1); }} aria-label="Filter stock status"><option value="all">All stock</option><option value="healthy">In stock</option><option value="low">Low stock</option><option value="out">Out of stock</option></select>
          <select value={category} onChange={e => { setCategory(e.target.value); setPage(1); }} aria-label="Filter category"><option value="all">All categories</option>{categories.map(value => <option key={value} value={value}>{value}</option>)}</select>
        </div></div>
        <div className="inventory-table-scroll"><table className="inventory-data-table"><thead><tr><th>Product</th><th>SKU</th><th>Category</th><th>On hand</th><th>Reserved</th><th>Available</th><th>Reorder at</th><th>Unit price</th><th>Status</th>{canEdit && <th>Actions</th>}</tr></thead><tbody>
          {pageRows.map(({ item, product, available }) => <InventoryRow key={item.id} item={item} product={product} available={available} canEdit={canEdit} isEditing={editingId === item.id} isSaving={savingId === item.id} isBusy={savingId !== null} values={editingId === item.id ? editValues : null} errors={editingId === item.id ? errors : {}} onBeginEdit={() => beginEdit(item)} onCancel={cancelEdit} onChange={changeValue} onSubmit={saveEdit} />)}
        </tbody></table>
          {!pageRows.length && <div className="inventory-empty"><span>⌕</span><strong>{rows.length ? "No matching inventory items" : "No inventory records yet"}</strong><p>{rows.length ? "Try changing your search or filters." : "Inventory records will appear here once stock is recorded."}</p>{rows.length > 0 && <Button type="button" variant="outline" size="sm" onClick={() => { setSearch(""); setCategory("all"); setStockFilter("all"); setPage(1); }}>Clear filters</Button>}</div>}</div>
        {filtered.length > 0 && <div className="inventory-pagination"><span>Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filtered.length)} of {fmtNumber(filtered.length)}</span><div><Button type="button" size="sm" variant="outline" disabled={safePage <= 1} onClick={() => setPage(v => Math.max(1, v - 1))}>Previous</Button><span>Page {safePage} of {totalPages}</span><Button type="button" size="sm" variant="outline" disabled={safePage >= totalPages} onClick={() => setPage(v => Math.min(totalPages, v + 1))}>Next</Button></div></div>}
      </section>
    </>}
  </section>;
}

function Metric({ label, value, detail, icon, tone = "default" }: { label: string; value: string; detail: string; icon: string; tone?: "default" | "warning" | "danger" }) {
  return <article className={`inventory-metric inventory-metric--${tone}`}><div className="inventory-metric-top"><span>{label}</span><i aria-hidden="true">{icon}</i></div><strong>{value}</strong><p>{detail}</p></article>;
}

function InventoryRow({ item, product, available, canEdit, isEditing, isSaving, isBusy, values, errors, onBeginEdit, onCancel, onChange, onSubmit }: {
  item: InventoryItem; product: Product | undefined; available: number; canEdit: boolean; isEditing: boolean; isSaving: boolean; isBusy: boolean; values: InventoryEditValues | null;
  errors: Partial<Record<"quantity" | "reservedQuantity" | "reorderLevel", string>>; onBeginEdit: () => void; onCancel: () => void; onChange: (field: keyof InventoryEditValues, value: string) => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const status = available <= 0 ? "out" : available <= item.reorderLevel ? "low" : "healthy";
  const statusLabel = status === "out" ? "Out of stock" : status === "low" ? "Low stock" : "In stock";
  const editCell = (field: keyof InventoryEditValues, original: number, label: string) => {
    if (!isEditing || !values) return fmtNumber(original);
    const id = `inventory-${item.id}-${field}`;
    return <div className="inventory-edit-field"><label className="visually-hidden" htmlFor={id}>{label}</label><input id={id} inputMode="numeric" value={values[field]} aria-invalid={Boolean(errors[field])} aria-describedby={errors[field] ? `${id}-error` : undefined} onChange={e => onChange(field, e.target.value)} />{errors[field] && <small id={`${id}-error`}>{errors[field]}</small>}</div>;
  };
  const validation = isEditing && values ? validateInventoryEdit(values) : null;
  const availableValue = validation?.input ? validation.input.quantity - validation.input.reservedQuantity : isEditing ? null : available;
  return <tr className={isEditing ? "inventory-row-editing" : undefined}><td><div className="inventory-product-cell"><span className="inventory-product-mark">{(product?.name?.[0] ?? "P").toUpperCase()}</span><div><strong>{product?.name ?? "Product details unavailable"}</strong><small>{product?.description || "Inventory item"}</small></div></div></td><td><span className="inventory-sku">{product?.sku ?? "—"}</span></td><td>{product?.category?.trim() || "Uncategorized"}</td><td className="inventory-number-cell">{editCell("quantity", item.quantity, "On hand quantity")}</td><td>{editCell("reservedQuantity", item.reservedQuantity, "Reserved quantity")}</td><td className="inventory-number-cell">{availableValue === null ? "—" : fmtNumber(availableValue)}</td><td>{editCell("reorderLevel", item.reorderLevel, "Reorder level")}</td><td className="inventory-price">{product ? fmtMoney(product.unitPriceInCents) : "—"}</td><td><span className={`inventory-status inventory-status--${status}`}><i />{statusLabel}</span></td>{canEdit && <td>{isEditing ? <form className="inventory-row-actions" onSubmit={onSubmit}><Button type="submit" size="sm" isLoading={isSaving} disabled={isSaving || !validation?.input}>Save</Button><Button type="button" size="sm" variant="outline" disabled={isSaving} onClick={onCancel}>Cancel</Button></form> : <Button type="button" size="sm" variant="outline" disabled={isBusy} onClick={onBeginEdit}>Adjust</Button>}</td>}</tr>;
}

function retryInventoryLoad(organizationId: string, requestIdRef: MutableRefObject<number>, setPageState: Dispatch<SetStateAction<OrganizationInventoryState | null>>) {
  const requestId = ++requestIdRef.current;
  setPageState({ organizationId, inventory: [], products: [], isLoading: true, error: null, authorizationError: false });
  loadInventoryPageData(organizationId, getInventory, getProducts).then(data => {
    if (!isCurrentInventoryRequest(requestId, requestIdRef.current)) return;
    setPageState({ organizationId, ...data, isLoading: false, error: null, authorizationError: false });
  }, (error: unknown) => {
    if (!isCurrentInventoryRequest(requestId, requestIdRef.current)) return;
    setPageState({ organizationId, inventory: [], products: [], isLoading: false, error: getRequestErrorMessage(error), authorizationError: isAuthorizationError(error) });
  });
}

export default InventoryPage;
