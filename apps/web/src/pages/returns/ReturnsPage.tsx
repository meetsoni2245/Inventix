import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ApiError } from "../../lib/api";
import { useOrganization } from "../../features/organization/OrganizationContext";
import { canLoadTenantDashboard, getOrganizationContextMessage } from "../../features/organization/selection";
import { getProducts } from "../../services/api/products";
import { getSales } from "../../services/api/sales";
import { createReturn, getReturns, updateReturn } from "../../services/api/returns";
import type { Product, ReturnItem, Sale } from "../../types";
import { Button } from "../../components/ui/Button";
import "./returns-redesign.css";

type DateRange = "7" | "30" | "90" | "365" | "all";
type ReturnStatus = ReturnItem["status"];
interface ReturnLine { productId: string; quantity: number }

const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const count = new Intl.NumberFormat("en-IN");
const dateLabel = new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric" });
const dateTimeLabel = new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

function startForRange(range: DateRange, now: number) {
  return range === "all" ? 0 : now - Number(range) * 86400000;
}
function safeDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
function statusLabel(status: ReturnStatus) {
  return status === "received" ? "Received" : status.charAt(0).toUpperCase() + status.slice(1);
}

export default function ReturnsPage() {
  const { selectedOrganization, status } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;

  if (!canLoadTenantDashboard(status, organizationId) || !organizationId) {
    return <section className="returns-redesign"><h1>Returns</h1><p className="returns-context" role="status">{getOrganizationContextMessage(status) ?? "Select an organization to view returns."}</p></section>;
  }

  return <ReturnsWorkspace key={organizationId} organizationId={organizationId} />;
}

function ReturnsWorkspace({ organizationId }: { organizationId: string }) {
  const [products, setProducts] = useState<Product[]>([]);
  const [sales, setSales] = useState<Sale[]>([]);
  const [returns, setReturns] = useState<ReturnItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | ReturnStatus>("all");
  const [reasonFilter, setReasonFilter] = useState("all");
  const [dateRange, setDateRange] = useState<DateRange>("30");
  const [page, setPage] = useState(1);
  const [showCreate, setShowCreate] = useState(false);
  const [lines, setLines] = useState<ReturnLine[]>([]);
  const [selectedProductId, setSelectedProductId] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [reason, setReason] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [transitioningId, setTransitioningId] = useState<string | null>(null);
  const requestGeneration = useRef(0);
  const mounted = useRef(true);
  const pageSize = 5;

  const refresh = useCallback(async () => {
    const generation = ++requestGeneration.current;
    setLoading(true);
    setError(null);
    try {
      const [nextProducts, nextSales, nextReturns] = await Promise.all([
        getProducts(organizationId), getSales(organizationId), getReturns(organizationId),
      ]);
      if (!mounted.current || requestGeneration.current !== generation) return;
      setProducts(nextProducts);
      setSales(nextSales);
      setReturns(nextReturns);
    } catch (cause) {
      if (!mounted.current || requestGeneration.current !== generation) return;
      setError(cause instanceof Error ? cause.message : "Could not load return records.");
    } finally {
      if (mounted.current && requestGeneration.current === generation) setLoading(false);
    }
  }, [organizationId]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => { mounted.current = false; requestGeneration.current += 1; };
  }, [refresh]);

  const productsById = useMemo(() => new Map(products.map((product) => [product.id, product])), [products]);
  const productName = (id: string) => productsById.get(id)?.name ?? "Unknown product";

  const now = Date.now();
  const rangeStart = startForRange(dateRange, now);
  const rangeReturns = useMemo(() => returns.filter((record) => {
    const timestamp = Date.parse(record.returnedAt || record.createdAt);
    return Number.isFinite(timestamp) && timestamp >= rangeStart && timestamp <= now;
  }), [returns, rangeStart, now]);

  const stats = useMemo(() => {
    const pending = rangeReturns.filter((item) => item.status === "pending").length;
    const approved = rangeReturns.filter((item) => item.status === "approved").length;
    const received = rangeReturns.filter((item) => item.status === "received").length;
    const rejected = rangeReturns.filter((item) => item.status === "rejected").length;
    const soldUnits = sales.filter((sale) => {
      const timestamp = Date.parse(sale.soldAt);
      return Number.isFinite(timestamp) && timestamp >= rangeStart && timestamp <= now;
    }).reduce((sum, sale) => sum + sale.quantity, 0);
    const returnedUnits = rangeReturns.reduce((sum, item) => sum + item.quantity, 0);
    return {
      total: rangeReturns.length, pending, approved, received, rejected, soldUnits, returnedUnits,
      rate: soldUnits > 0 ? returnedUnits / soldUnits * 100 : 0,
    };
  }, [rangeReturns, sales, rangeStart, now]);

  const reasonStats = useMemo(() => {
    const totals = new Map<string, number>();
    for (const item of rangeReturns) {
      const label = item.reason?.trim() || "Not specified";
      totals.set(label, (totals.get(label) ?? 0) + 1);
    }
    const sorted = [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const total = sorted.reduce((sum, [, value]) => sum + value, 0);
    return sorted.map(([label, value]) => ({ label, value, percent: total ? value / total * 100 : 0 }));
  }, [rangeReturns]);

  const trend = useMemo(() => {
    const buckets = Array.from({ length: 10 }, (_, index) => {
      const day = new Date(now);
      day.setHours(0, 0, 0, 0);
      day.setDate(day.getDate() - (9 - index) * 3);
      const end = new Date(day);
      end.setDate(end.getDate() + 3);
      return { label: dateLabel.format(day).replace(/,\s*\d{4}/, ""), start: day.getTime(), end: end.getTime(), returns: 0, received: 0 };
    });
    for (const item of rangeReturns) {
      const timestamp = Date.parse(item.returnedAt || item.createdAt);
      const bucket = buckets.find((entry) => timestamp >= entry.start && timestamp < entry.end);
      if (bucket) {
        bucket.returns += 1;
        if (item.status === "received") bucket.received += 1;
      }
    }
    return buckets;
  }, [rangeReturns, now]);

  const reasons = useMemo(() => [...new Set(returns.map((item) => item.reason?.trim() || "Not specified"))].sort(), [returns]);
  const filtered = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return rangeReturns.filter((item) => {
      const name = productName(item.productId).toLocaleLowerCase();
      const reasonText = (item.reason || "Not specified").toLocaleLowerCase();
      const matchesSearch = !query || [item.id, item.productId, name, reasonText].some((value) => value.toLocaleLowerCase().includes(query));
      const matchesStatus = statusFilter === "all" || item.status === statusFilter;
      const matchesReason = reasonFilter === "all" || (item.reason?.trim() || "Not specified") === reasonFilter;
      return matchesSearch && matchesStatus && matchesReason;
    }).sort((a, b) => Date.parse(b.returnedAt || b.createdAt) - Date.parse(a.returnedAt || a.createdAt));
  }, [rangeReturns, search, statusFilter, reasonFilter, productsById]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);
  const maxTrend = Math.max(1, ...trend.map((point) => point.returns));

  const returnableProducts = useMemo(() => {
    const sold = new Map<string, number>();
    sales.forEach((sale) => sold.set(sale.productId, (sold.get(sale.productId) ?? 0) + sale.quantity));
    const committed = new Map<string, number>();
    returns.filter((item) => item.status !== "rejected").forEach((item) => committed.set(item.productId, (committed.get(item.productId) ?? 0) + item.quantity));
    return products.filter((product) => (sold.get(product.id) ?? 0) > (committed.get(product.id) ?? 0));
  }, [products, sales, returns]);

  function remainingReturnable(productId: string) {
    const sold = sales.filter((sale) => sale.productId === productId).reduce((sum, sale) => sum + sale.quantity, 0);
    const committed = returns.filter((item) => item.productId === productId && item.status !== "rejected").reduce((sum, item) => sum + item.quantity, 0);
    const drafted = lines.filter((line) => line.productId === productId).reduce((sum, line) => sum + line.quantity, 0);
    return Math.max(0, sold - committed - drafted);
  }

  function addLine() {
    setFormError(null);
    if (!selectedProductId) { setFormError("Select a sold product first."); return; }
    if (lines.some((line) => line.productId === selectedProductId)) { setFormError("This product is already in the return request."); return; }
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > remainingReturnable(selectedProductId)) {
      setFormError("Quantity must not exceed the remaining quantity recorded as sold."); return;
    }
    setLines((current) => [...current, { productId: selectedProductId, quantity }]);
    setSelectedProductId("");
    setQuantity(1);
  }

  async function submitReturn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || lines.length === 0) return;
    const generation = requestGeneration.current;
    setSaving(true);
    setFormError(null);
    setError(null);
    try {
      await createReturn(organizationId, { items: lines, reason: reason.trim() || undefined });
      if (!mounted.current || requestGeneration.current !== generation) return;
      setLines([]);
      setReason("");
      setShowCreate(false);
      await refresh();
    } catch (cause) {
      if (mounted.current && requestGeneration.current === generation) setFormError(cause instanceof Error ? cause.message : "Could not create return.");
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  async function updateStatus(record: ReturnItem, nextStatus: ReturnStatus) {
    if (transitioningId) return;
    const generation = requestGeneration.current;
    setTransitioningId(record.id);
    setError(null);
    try {
      await updateReturn(organizationId, record.id, { status: nextStatus });
      if (mounted.current && requestGeneration.current === generation) await refresh();
    } catch (cause) {
      if (mounted.current && requestGeneration.current === generation) setError(cause instanceof ApiError ? cause.message : "Could not update return status.");
    } finally {
      if (mounted.current) setTransitioningId(null);
    }
  }

  function exportCsv() {
    const header = ["Return ID", "Product", "Product ID", "Quantity", "Reason", "Status", "Return date"];
    const rows = filtered.map((item) => [item.id, productName(item.productId), item.productId, item.quantity, item.reason ?? "", item.status, item.returnedAt]);
    const csv = [header, ...rows].map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "inventix-returns.csv";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  const donutCircumference = 2 * Math.PI * 43;
  const completedPercent = stats.total ? stats.received / stats.total * 100 : 0;
  const pendingPercent = stats.total ? stats.pending / stats.total * 100 : 0;

  return (
    <section className="returns-redesign" aria-labelledby="returns-heading">
      <header className="returns-page-header">
        <div><h1 id="returns-heading">Returns</h1><p>Manage product return requests and review their progress.</p></div>
        <div className="returns-header-actions">
          <select aria-label="Returns date range" value={dateRange} onChange={(event) => { setDateRange(event.target.value as DateRange); setPage(1); }}>
            <option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last 12 months</option><option value="all">All time</option>
          </select>
          <Button type="button" variant="outline" onClick={exportCsv} disabled={loading || filtered.length === 0}>⇩ Export</Button>
          <Button type="button" onClick={() => { setShowCreate(true); setFormError(null); }}>＋ Record return</Button>
        </div>
      </header>

      {error && <div className="returns-alert" role="alert"><span>{error}</span><Button type="button" size="sm" variant="outline" onClick={() => void refresh()}>Retry</Button></div>}

      <div className="returns-metrics">
        <Metric icon="↩" tone="blue" label="Total returns" value={loading ? "—" : count.format(stats.total)} detail={`${count.format(stats.returnedUnits)} units requested`} />
        <Metric icon="◷" tone="violet" label="Pending review" value={loading ? "—" : count.format(stats.pending)} detail="Awaiting a decision" />
        <Metric icon="✓" tone="green" label="Received" value={loading ? "—" : count.format(stats.received)} detail="Approved returns received" />
        <Metric icon="%" tone="amber" label="Return rate" value={loading ? "—" : `${stats.rate.toFixed(1)}%`} detail={`${count.format(stats.soldUnits)} units sold in period`} />
      </div>

      <div className="returns-analytics-grid">
        <section className="returns-panel returns-trend-panel" aria-labelledby="returns-trend-heading">
          <div className="returns-panel-heading"><div><h2 id="returns-trend-heading">Return trends</h2><p>Recorded return requests over time</p></div><span className="returns-range-chip">{dateRange === "all" ? "All time" : `Last ${dateRange} days`}</span></div>
          {loading ? <div className="returns-chart-empty">Loading return trends…</div> : (
            <div className="returns-trend-chart">
              <div className="returns-chart-ylabels"><span>{maxTrend}</span><span>{Math.round(maxTrend * .66)}</span><span>{Math.round(maxTrend * .33)}</span><span>0</span></div>
              <div className="returns-chart-area">
                <div className="returns-chart-grid"><i /><i /><i /><i /></div>
                <svg viewBox="0 0 700 190" preserveAspectRatio="none" role="img" aria-label="Return requests and received returns trend">
                  <polyline className="trend-line trend-returns" points={trend.map((point, index) => `${index * (700 / (trend.length - 1))},${180 - point.returns / maxTrend * 160}`).join(" ")} />
                  <polyline className="trend-line trend-received" points={trend.map((point, index) => `${index * (700 / (trend.length - 1))},${180 - point.received / maxTrend * 160}`).join(" ")} />
                  {trend.map((point, index) => <circle key={`r-${index}`} className="trend-dot trend-dot-returns" cx={index * (700 / (trend.length - 1))} cy={180 - point.returns / maxTrend * 160} r="3.2" />)}
                  {trend.map((point, index) => <circle key={`c-${index}`} className="trend-dot trend-dot-received" cx={index * (700 / (trend.length - 1))} cy={180 - point.received / maxTrend * 160} r="3.2" />)}
                </svg>
                <div className="returns-chart-xlabels">{trend.map((point, index) => <span key={index}>{point.label}</span>)}</div>
              </div>
            </div>
          )}
          <div className="returns-chart-legend"><span><i className="legend-blue" />Returns</span><span><i className="legend-purple" />Received</span></div>
        </section>

        <section className="returns-panel returns-status-panel" aria-labelledby="returns-status-heading">
          <div className="returns-panel-heading"><div><h2 id="returns-status-heading">Return status</h2><p>Current status distribution</p></div></div>
          {loading ? <div className="returns-chart-empty">Loading…</div> : (
            <div className="returns-status-content">
              <div className="returns-donut" style={{ background: `conic-gradient(#2864e8 0 ${completedPercent}%, #f59e0b ${completedPercent}% ${completedPercent + pendingPercent}%, #a0aec0 ${completedPercent + pendingPercent}% 100%)` }}>
                <div><strong>{stats.total}</strong><small>Total</small></div>
              </div>
              <div className="returns-status-legend">
                <div><i className="legend-blue" /><span>Received</span><strong>{stats.total ? Math.round(completedPercent) : 0}%</strong></div>
                <div><i className="legend-amber" /><span>Pending</span><strong>{stats.total ? Math.round(pendingPercent) : 0}%</strong></div>
                <div><i className="legend-gray" /><span>Other statuses</span><strong>{stats.total ? Math.round((stats.approved + stats.rejected) / stats.total * 100) : 0}%</strong></div>
              </div>
            </div>
          )}
        </section>
      </div>

      <div className="returns-lower-grid">
        <section className="returns-panel returns-table-panel" aria-labelledby="all-returns-heading">
          <div className="returns-table-heading">
            <div><h2 id="all-returns-heading">All return requests</h2><p>Review, approve and process product returns</p></div>
            <div className="returns-table-tools">
              <label className="returns-search"><span aria-hidden="true">⌕</span><input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="Search return or product…" aria-label="Search returns" /></label>
              <select aria-label="Filter by status" value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value as "all" | ReturnStatus); setPage(1); }}>
                <option value="all">All statuses</option><option value="pending">Pending</option><option value="approved">Approved</option><option value="received">Received</option><option value="rejected">Rejected</option>
              </select>
              <select aria-label="Filter by reason" value={reasonFilter} onChange={(event) => { setReasonFilter(event.target.value); setPage(1); }}>
                <option value="all">All reasons</option>{reasons.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </div>
          </div>
          {loading ? <p className="returns-loading" role="status">Loading return requests…</p> : (
            <div className="returns-table-wrap">
              <table className="returns-table">
                <thead><tr><th>Return ID</th><th>Product</th><th>Reason</th><th>Status</th><th>Return date</th><th>Qty</th><th>Actions</th></tr></thead>
                <tbody>
                  {pageItems.map((record) => {
                    const returnedAt = safeDate(record.returnedAt || record.createdAt);
                    return <tr key={record.id}>
                      <td className="returns-id">{record.id}</td><td className="returns-product">{productName(record.productId)}</td>
                      <td className="returns-reason">{record.reason || "Not specified"}</td>
                      <td><span className={`returns-status-badge status-${record.status}`}>{statusLabel(record.status)}</span></td>
                      <td className="returns-date">{returnedAt ? dateLabel.format(returnedAt) : "—"}</td><td>{count.format(record.quantity)}</td>
                      <td><div className="returns-row-actions">
                        {record.status === "pending" && <>
                          <Button type="button" size="sm" onClick={() => void updateStatus(record, "approved")} disabled={transitioningId !== null} isLoading={transitioningId === record.id}>Approve</Button>
                          <Button type="button" size="sm" variant="outline" onClick={() => void updateStatus(record, "rejected")} disabled={transitioningId !== null}>Reject</Button>
                        </>}
                        {record.status === "approved" && <Button type="button" size="sm" onClick={() => void updateStatus(record, "received")} disabled={transitioningId !== null} isLoading={transitioningId === record.id}>Receive</Button>}
                        {(record.status === "received" || record.status === "rejected") && <span className="returns-action-complete">No action</span>}
                      </div></td>
                    </tr>;
                  })}
                </tbody>
              </table>
              {!pageItems.length && <div className="returns-empty"><strong>{returns.length ? "No matching return requests" : "No returns recorded yet"}</strong><p>{returns.length ? "Try adjusting your search or filters." : "Record a return to see it appear in this directory."}</p></div>}
            </div>
          )}
          {!loading && filtered.length > 0 && <div className="returns-pagination"><span>Showing {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, filtered.length)} of {count.format(filtered.length)} returns</span><div><Button size="sm" type="button" variant="outline" disabled={safePage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>‹</Button><span>Page {safePage} of {totalPages}</span><Button size="sm" type="button" variant="outline" disabled={safePage >= totalPages} onClick={() => setPage((value) => Math.min(totalPages, value + 1))}>›</Button></div></div>}
        </section>

        <section className="returns-panel returns-reasons-panel" aria-labelledby="return-reasons-heading">
          <div className="returns-panel-heading"><div><h2 id="return-reasons-heading">Top return reasons</h2><p>Most frequently recorded reasons</p></div></div>
          {reasonStats.length ? <div className="returns-reason-list">{reasonStats.map((item, index) => <div className="returns-reason-item" key={item.label}><div><span>{item.label}</span><strong>{item.percent.toFixed(0)}%</strong></div><div className="returns-reason-track"><i className={`reason-fill reason-${index}`} style={{ width: `${item.percent}%` }} /></div></div>)}</div> : <p className="returns-chart-empty">Return reasons will appear when requests are recorded.</p>}
        </section>
      </div>

      {showCreate && <div className="returns-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setShowCreate(false); }}>
        <section className="returns-modal" role="dialog" aria-modal="true" aria-labelledby="record-return-heading">
          <header><div><h2 id="record-return-heading">Record a return</h2><p>Select sold products and enter the quantities being returned.</p></div><button type="button" aria-label="Close" onClick={() => !saving && setShowCreate(false)} disabled={saving}>×</button></header>
          <form onSubmit={submitReturn}>
            <div className="returns-form-row">
              <div className="returns-form-field"><label htmlFor="return-product">Sold product</label><select id="return-product" value={selectedProductId} onChange={(event) => setSelectedProductId(event.target.value)}><option value="">Select product…</option>{returnableProducts.map((product) => <option key={product.id} value={product.id}>{product.name} ({product.sku})</option>)}</select></div>
              <div className="returns-form-field returns-quantity-field"><label htmlFor="return-quantity">Quantity</label><input id="return-quantity" type="number" min="1" max={selectedProductId ? remainingReturnable(selectedProductId) : undefined} value={quantity} onChange={(event) => setQuantity(Number(event.target.value))} /></div>
              <Button type="button" variant="outline" onClick={addLine}>Add item</Button>
            </div>
            {lines.length > 0 && <div className="returns-draft-lines">{lines.map((line) => <div key={line.productId}><span>{productName(line.productId)} <small>× {line.quantity}</small></span><button type="button" onClick={() => setLines((current) => current.filter((item) => item.productId !== line.productId))}>Remove</button></div>)}</div>}
            <div className="returns-form-field"><label htmlFor="return-reason">Reason (optional)</label><textarea id="return-reason" rows={3} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Describe why the product is being returned…" /></div>
            {formError && <p className="returns-alert" role="alert">{formError}</p>}
            <footer><Button type="button" variant="outline" disabled={saving} onClick={() => setShowCreate(false)}>Cancel</Button><Button type="submit" disabled={saving || lines.length === 0} isLoading={saving}>Submit return</Button></footer>
          </form>
        </section>
      </div>}
    </section>
  );
}

function Metric({ icon, tone, label, value, detail }: { icon: string; tone: string; label: string; value: string; detail: string }) {
  return <article className="returns-metric"><span className={`returns-metric-icon metric-${tone}`}>{icon}</span><div><small>{label}</small><strong>{value}</strong><p>{detail}</p></div></article>;
}
