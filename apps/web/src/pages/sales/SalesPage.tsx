import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Modal } from "../../components/ui/Modal";
import { Button } from "../../components/ui/Button";
import { useOrganization } from "../../features/organization/OrganizationContext";
import { canLoadTenantDashboard, getOrganizationContextMessage } from "../../features/organization/selection";
import { getSales, createSale } from "../../services/api/sales";
import { getProducts } from "../../services/api/products";
import type { Sale, Product, CreateSaleInput } from "../../types";
import { isAuthorizationError, getRequestErrorMessage, isCurrentSalesRequest } from "./sales-page-state";
import "./sales-redesign.css";

interface EnrichedSale extends Sale {
  productName: string;
  productSku: string;
  category: string;
}
type DateRange = "7" | "30" | "90" | "all";

const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const number = new Intl.NumberFormat("en-IN");
const dateTime = new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

function parseDate(value: string) {
  const result = new Date(value);
  return Number.isNaN(result.getTime()) ? null : result;
}

function dateRangeStart(range: DateRange, now: number) {
  return range === "all" ? 0 : now - Number(range) * 24 * 60 * 60 * 1000;
}

export function SalesPage() {
  const { selectedOrganization, status } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;

  if (!canLoadTenantDashboard(status, organizationId) || !selectedOrganization || !organizationId) {
    return (
      <section className="sales-redesign" aria-labelledby="sales-heading">
        <h1 id="sales-heading">Sales</h1>
        <p className="sales-context" role="status">
          {getOrganizationContextMessage(status) ?? "Select a verified organization to view sales."}
        </p>
      </section>
    );
  }

  return <SalesWorkspace key={organizationId} organizationId={organizationId} />;
}

function SalesWorkspace({ organizationId }: { organizationId: string }) {
  const [sales, setSales] = useState<EnrichedSale[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newProductId, setNewProductId] = useState("");
  const [newQuantity, setNewQuantity] = useState("1");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [dateRange, setDateRange] = useState<DateRange>("30");
  const [page, setPage] = useState(1);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(false);
  const pageSize = 8;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
    };
  }, []);

  const loadSales = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const [salesData, productsData] = await Promise.all([
        getSales(organizationId),
        getProducts(organizationId),
      ]);
      if (!mountedRef.current || !isCurrentSalesRequest(requestId, requestIdRef)) return;
      const productsById = new Map(productsData.map((product) => [product.id, product]));
      setProducts(productsData);
      setSales(salesData.map((sale) => {
        const product = productsById.get(sale.productId);
        return {
          ...sale,
          productName: product?.name ?? "Unknown product",
          productSku: product?.sku ?? "—",
          category: product?.category?.trim() || "Uncategorized",
        };
      }));
    } catch (cause) {
      if (!mountedRef.current || !isCurrentSalesRequest(requestId, requestIdRef)) return;
      setError(getRequestErrorMessage(cause));
    } finally {
      if (mountedRef.current && isCurrentSalesRequest(requestId, requestIdRef)) setLoading(false);
    }
  }, [organizationId]);

  useEffect(() => {
    void loadSales();
    return () => { requestIdRef.current += 1; };
  }, [loadSales]);

  const now = Date.now();
  const start = dateRangeStart(dateRange, now);
  const filteredByDate = useMemo(
    () => sales.filter((sale) => {
      const timestamp = Date.parse(sale.soldAt);
      return Number.isFinite(timestamp) && timestamp >= start && timestamp <= now;
    }),
    [sales, start, now],
  );

  const stats = useMemo(() => {
    const revenue = filteredByDate.reduce((sum, sale) => sum + sale.totalPriceInCents, 0);
    const orders = filteredByDate.length;
    const refunds = 0; // Refunds are not represented in the current Sale API type.
    return { revenue, orders, average: orders ? Math.round(revenue / orders) : 0, refunds };
  }, [filteredByDate]);

  const chart = useMemo(() => {
    const buckets = Array.from({ length: 7 }, (_, index) => {
      const day = new Date(now);
      day.setHours(0, 0, 0, 0);
      day.setDate(day.getDate() - (6 - index) * 4);
      const next = new Date(day);
      next.setDate(next.getDate() + 4);
      return { label: `${day.getDate()} ${day.toLocaleString("en-IN", { month: "short" })}`, start: day.getTime(), end: next.getTime(), amount: 0 };
    });
    for (const sale of filteredByDate) {
      const timestamp = Date.parse(sale.soldAt);
      const bucket = buckets.find((entry) => timestamp >= entry.start && timestamp < entry.end);
      if (bucket) bucket.amount += sale.totalPriceInCents;
    }
    return buckets;
  }, [filteredByDate, now]);

  const categoryBreakdown = useMemo(() => {
    const totals = new Map<string, number>();
    for (const sale of filteredByDate) totals.set(sale.category, (totals.get(sale.category) ?? 0) + sale.totalPriceInCents);
    const entries = [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const total = entries.reduce((sum, [, value]) => sum + value, 0);
    return entries.map(([label, value]) => ({ label, value, percent: total ? value / total * 100 : 0 }));
  }, [filteredByDate]);

  const visibleSales = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return filteredByDate.filter((sale) => [
      sale.id, sale.productName, sale.productSku, sale.category,
    ].some((value) => value.toLocaleLowerCase().includes(query)));
  }, [filteredByDate, search]);

  const totalPages = Math.max(1, Math.ceil(visibleSales.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageSales = visibleSales.slice((safePage - 1) * pageSize, safePage * pageSize);
  const maxChart = Math.max(1, ...chart.map((bucket) => bucket.amount));

  async function handleCreateSale(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const quantity = Number(newQuantity);
    if (!newProductId || !Number.isSafeInteger(quantity) || quantity < 1) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const input: CreateSaleInput = { productId: newProductId, quantity };
      await createSale(organizationId, input);
      setShowCreateModal(false);
      setNewProductId("");
      setNewQuantity("1");
      await loadSales();
    } catch (cause) {
      setSubmitError(getRequestErrorMessage(cause));
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  }

  function exportCsv() {
    const header = ["Sale ID", "Date", "Product", "SKU", "Category", "Quantity", "Unit price (INR)", "Total (INR)"];
    const rows = visibleSales.map((sale) => [
      sale.id, sale.soldAt, sale.productName, sale.productSku, sale.category,
      sale.quantity, (sale.unitPriceInCents / 100).toFixed(2), (sale.totalPriceInCents / 100).toFixed(2),
    ]);
    const csv = [header, ...rows].map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "inventix-sales.csv";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="sales-redesign" aria-labelledby="sales-heading">
      <header className="sales-page-header">
        <div>
          <h1 id="sales-heading">Sales</h1>
          <p>Track revenue, orders and sales performance across your organization.</p>
        </div>
        <div className="sales-page-actions">
          <Button type="button" variant="outline" onClick={exportCsv} disabled={loading || Boolean(error) || visibleSales.length === 0}>
            <span aria-hidden="true">⇩</span> Export
          </Button>
          <Button type="button" variant="primary" onClick={() => { setSubmitError(null); setShowCreateModal(true); }} disabled={submitting}>
            <span aria-hidden="true">＋</span> New sale
          </Button>
        </div>
      </header>

      {error && !loading && (
        <div className="sales-alert" role="alert">
          <span>{isAuthorizationError(new Error(error)) ? `Sales access was denied. ${error}` : error}</span>
          <Button type="button" variant="secondary" onClick={() => void loadSales()}>Retry</Button>
        </div>
      )}

      <div className="sales-metrics">
        <Metric label="Total revenue" value={currency.format(stats.revenue / 100)} detail="Recorded sales in selected period" tone="blue" />
        <Metric label="Total orders" value={number.format(stats.orders)} detail="Recorded sales transactions" tone="green" />
        <Metric label="Average order value" value={currency.format(stats.average / 100)} detail="Revenue per recorded sale" tone="violet" />
        <Metric label="Refunds" value="Not tracked" detail="Refund data is not exposed by the current sales API" tone="orange" />
      </div>

      <div className="sales-insights-grid">
        <section className="sales-panel sales-revenue-panel" aria-labelledby="revenue-overview-heading">
          <div className="sales-panel-heading">
            <div><h2 id="revenue-overview-heading">Revenue overview</h2><p>Sales revenue over time</p></div>
            <select aria-label="Revenue date range" value={dateRange} onChange={(event) => { setDateRange(event.target.value as DateRange); setPage(1); }}>
              <option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="all">All time</option>
            </select>
          </div>
          {loading ? <div className="sales-chart-empty">Loading revenue data…</div> : (
            <div className="sales-revenue-chart" role="img" aria-label="Revenue across seven time buckets">
              <div className="sales-chart-guides"><i /><i /><i /><i /></div>
              <div className="sales-chart-bars">
                {chart.map((bucket) => (
                  <div className="sales-chart-column" key={bucket.label}>
                    <div className="sales-chart-bar-wrap"><span className="sales-chart-bar" style={{ height: `${bucket.amount / maxChart * 100}%` }} title={currency.format(bucket.amount / 100)} /></div>
                    <span>{bucket.label}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        <section className="sales-panel sales-category-panel" aria-labelledby="sales-category-heading">
          <div className="sales-panel-heading"><div><h2 id="sales-category-heading">Sales by category</h2><p>Revenue contribution by product category</p></div></div>
          {categoryBreakdown.length ? (
            <>
              <div className="sales-category-stack" aria-label="Revenue share by category">
                {categoryBreakdown.map((item, index) => <span key={item.label} className={`sales-category-segment segment-${index}`} style={{ width: `${item.percent}%` }} title={`${item.label}: ${item.percent.toFixed(1)}%`} />)}
              </div>
              <div className="sales-category-list">
                {categoryBreakdown.map((item, index) => (
                  <div className="sales-category-row" key={item.label}>
                    <span className={`sales-category-dot dot-${index}`} />
                    <span className="sales-category-name">{item.label}</span>
                    <strong>{currency.format(item.value / 100)}</strong>
                    <small>{item.percent.toFixed(0)}%</small>
                  </div>
                ))}
              </div>
            </>
          ) : <div className="sales-chart-empty">Category revenue will appear when sales are recorded.</div>}
        </section>
      </div>

      <section className="sales-panel sales-records-panel" aria-labelledby="recent-sales-heading">
        <div className="sales-records-heading">
          <div><h2 id="recent-sales-heading">Recent sales</h2><p>Latest sales recorded in your organization</p></div>
          <div className="sales-record-tools">
            <label className="sales-search"><span aria-hidden="true">⌕</span><input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="Search orders or products" aria-label="Search sales" /></label>
            <span className="sales-filter-note">Date range selected above</span>
          </div>
        </div>
        <div className="sales-table-wrap">
          <table className="sales-data-table">
            <thead><tr><th>Sale ID</th><th>Date</th><th>Product</th><th>SKU</th><th>Quantity</th><th>Unit price</th><th>Amount</th></tr></thead>
            <tbody>
              {loading ? <tr><td colSpan={7} className="sales-table-message">Loading sales…</td></tr>
                : error ? <tr><td colSpan={7} className="sales-table-message">Sales could not be loaded.</td></tr>
                  : pageSales.map((sale) => {
                    const soldAt = parseDate(sale.soldAt);
                    return <tr key={sale.id}>
                      <td className="sales-id">{sale.id}</td>
                      <td className="sales-date">{soldAt ? dateTime.format(soldAt) : "Date unavailable"}</td>
                      <td className="sales-product">{sale.productName}</td>
                      <td className="sales-sku">{sale.productSku}</td>
                      <td>{number.format(sale.quantity)}</td>
                      <td>{currency.format(sale.unitPriceInCents / 100)}</td>
                      <td className="sales-amount">{currency.format(sale.totalPriceInCents / 100)}</td>
                    </tr>;
                  })}
            </tbody>
          </table>
          {!loading && !error && pageSales.length === 0 && (
            <div className="sales-empty"><strong>{sales.length ? "No matching sales" : "No sales recorded yet"}</strong><p>{sales.length ? "Try changing your search or date range." : "New sales will appear here after a transaction is recorded."}</p></div>
          )}
        </div>
        {visibleSales.length > 0 && <div className="sales-pagination">
          <span>Showing {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, visibleSales.length)} of {number.format(visibleSales.length)} sales</span>
          <div><Button size="sm" variant="outline" type="button" disabled={safePage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>Previous</Button><span>Page {safePage} of {totalPages}</span><Button size="sm" variant="outline" type="button" disabled={safePage >= totalPages} onClick={() => setPage((value) => Math.min(totalPages, value + 1))}>Next</Button></div>
        </div>}
      </section>

      <Modal isOpen={showCreateModal} onClose={() => { if (!submitting) setShowCreateModal(false); }} title="Create new sale">
        <form onSubmit={handleCreateSale} className="sales-create-form">
          {submitError && <p className="sales-alert" role="alert">{submitError}</p>}
          <div><label htmlFor="sales-product">Product</label><select id="sales-product" value={newProductId} onChange={(event) => setNewProductId(event.target.value)} required disabled={submitting || products.length === 0}>
            <option value="">Select a product…</option>{products.map((product) => <option key={product.id} value={product.id}>{product.name} ({product.sku})</option>)}
          </select>{products.length === 0 && <small>No products are available for sale.</small>}</div>
          <div><label htmlFor="sales-quantity">Quantity</label><input id="sales-quantity" type="number" min="1" step="1" value={newQuantity} onChange={(event) => setNewQuantity(event.target.value)} required disabled={submitting} /></div>
          <div className="sales-create-actions">
            <Button type="button" variant="secondary" disabled={submitting} onClick={() => setShowCreateModal(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={submitting || !newProductId || !Number.isSafeInteger(Number(newQuantity)) || Number(newQuantity) < 1}>{submitting ? "Creating…" : "Create sale"}</Button>
          </div>
        </form>
      </Modal>
    </section>
  );
}

function Metric({ label, value, detail, tone }: { label: string; value: string; detail: string; tone: "blue" | "green" | "violet" | "orange" }) {
  return <article className={`sales-metric sales-metric--${tone}`}>
    <span>{label}</span><strong>{value}</strong><p>{detail}</p>
  </article>;
}

export default SalesPage;
