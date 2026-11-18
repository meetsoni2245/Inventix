import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../../lib/api';
import { useOrganization } from '../../features/organization/OrganizationContext';
import { canLoadTenantDashboard, getOrganizationContextMessage } from '../../features/organization/selection';
import { getProducts } from '../../services/api/products';
import { getStockEvents } from '../../services/api/stock-events';
import { Button } from '../../components/ui/Button';
import type { Product, StockEvent } from '../../types';
import './stock-events-redesign.css';

const dateFormat = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const compactDateFormat = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short' });
const numberFormat = new Intl.NumberFormat('en-IN');

type DateRange = '7' | '30' | '90' | 'all';
type EventFilter = 'all' | 'STOCK_IN' | 'STOCK_OUT';

function eventLabel(type: string) {
  if (type === 'STOCK_IN') return 'Stock received';
  if (type === 'STOCK_OUT') return 'Stock issued';
  return type.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function eventTone(type: string) {
  return type === 'STOCK_IN' ? 'received' : type === 'STOCK_OUT' ? 'issued' : 'other';
}

function validDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export default function StockEventsPage() {
  const { selectedOrganization, status } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;

  if (!canLoadTenantDashboard(status, organizationId) || !organizationId) {
    return (
      <section className="stock-events-page" aria-labelledby="stock-events-heading">
        <h1 id="stock-events-heading">Stock Events</h1>
        <p className="stock-events-context" role="status">
          {getOrganizationContextMessage(status) ?? 'Select an organization to view stock events.'}
        </p>
      </section>
    );
  }

  return <StockEventsWorkspace key={organizationId} organizationId={organizationId} />;
}

function StockEventsWorkspace({ organizationId }: { organizationId: string }) {
  const [events, setEvents] = useState<StockEvent[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [eventFilter, setEventFilter] = useState<EventFilter>('all');
  const [dateRange, setDateRange] = useState<DateRange>('30');
  const [page, setPage] = useState(1);
  const requestIdRef = useRef(0);
  const pageSize = 8;

  const refresh = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const [nextEvents, nextProducts] = await Promise.all([
        getStockEvents(organizationId),
        getProducts(organizationId),
      ]);
      if (requestId !== requestIdRef.current) return;
      setEvents(nextEvents);
      setProducts(nextProducts);
    } catch (cause) {
      if (requestId !== requestIdRef.current) return;
      setError(cause instanceof ApiError ? cause.message : cause instanceof Error ? cause.message : 'Stock events could not be loaded.');
    } finally {
      if (requestId === requestIdRef.current) setLoading(false);
    }
  }, [organizationId]);

  useEffect(() => {
    void refresh();
    return () => { requestIdRef.current += 1; };
  }, [refresh]);

  const productsById = useMemo(() => new Map(products.map((product) => [product.id, product])), [products]);

  const sortedEvents = useMemo(
    () => [...events].sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt)),
    [events],
  );

  const now = Date.now();
  const rangeStart = dateRange === 'all' ? 0 : now - Number(dateRange) * 24 * 60 * 60 * 1000;
  const rangeEvents = useMemo(
    () => sortedEvents.filter((event) => {
      const timestamp = Date.parse(event.createdAt);
      return Number.isFinite(timestamp) && timestamp >= rangeStart && timestamp <= now;
    }),
    [sortedEvents, rangeStart, now],
  );

  const stats = useMemo(() => {
    const received = rangeEvents.filter((event) => event.eventType === 'STOCK_IN');
    const issued = rangeEvents.filter((event) => event.eventType === 'STOCK_OUT');
    const other = rangeEvents.filter((event) => event.eventType !== 'STOCK_IN' && event.eventType !== 'STOCK_OUT');
    return {
      total: rangeEvents.length,
      receivedCount: received.length,
      issuedCount: issued.length,
      receivedUnits: received.reduce((sum, event) => sum + event.quantity, 0),
      issuedUnits: issued.reduce((sum, event) => sum + event.quantity, 0),
      otherCount: other.length,
    };
  }, [rangeEvents]);

  const weekly = useMemo(() => {
    const weeks = Array.from({ length: 4 }, (_, index) => {
      const end = now - (3 - index) * 7 * 24 * 60 * 60 * 1000;
      const start = end - 7 * 24 * 60 * 60 * 1000;
      const startDate = new Date(start);
      return { label: `Week ${index + 1}`, start, end, stockIn: 0, stockOut: 0, dateLabel: compactDateFormat.format(startDate) };
    });
    for (const event of sortedEvents) {
      const timestamp = Date.parse(event.createdAt);
      const bucket = weeks.find((week) => timestamp > week.start && timestamp <= week.end);
      if (!bucket) continue;
      if (event.eventType === 'STOCK_IN') bucket.stockIn += event.quantity;
      if (event.eventType === 'STOCK_OUT') bucket.stockOut += event.quantity;
    }
    return weeks;
  }, [sortedEvents, now]);

  const visibleEvents = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return rangeEvents.filter((event) => {
      const product = productsById.get(event.productId);
      const matchesType = eventFilter === 'all' || event.eventType === eventFilter;
      const matchesSearch = !query || [
        event.eventType, event.reason ?? '', product?.name ?? '', product?.sku ?? '',
      ].some((value) => value.toLocaleLowerCase().includes(query));
      return matchesType && matchesSearch;
    });
  }, [rangeEvents, search, eventFilter, productsById]);

  const totalPages = Math.max(1, Math.ceil(visibleEvents.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageEvents = visibleEvents.slice((safePage - 1) * pageSize, safePage * pageSize);
  const maxChartValue = Math.max(1, ...weekly.flatMap((week) => [week.stockIn, week.stockOut]));

  function exportEvents() {
    const header = ['Date', 'Event type', 'Product', 'SKU', 'Quantity', 'Reason'];
    const rows = visibleEvents.map((event) => {
      const product = productsById.get(event.productId);
      return [
        validDate(event.createdAt)?.toISOString() ?? event.createdAt,
        event.eventType,
        product?.name ?? 'Product unavailable',
        product?.sku ?? '',
        event.quantity,
        event.reason ?? '',
      ];
    });
    const csv = [header, ...rows].map((row) =>
      row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(','),
    ).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'inventix-stock-events.csv';
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="stock-events-page" aria-labelledby="stock-events-heading">
      <header className="stock-events-header">
        <div>
          <h1 id="stock-events-heading">Stock Events</h1>
          <p>Track every stock movement across your organization.</p>
        </div>
        <div className="stock-events-header-actions">
          <Button type="button" variant="outline" onClick={exportEvents} disabled={loading || Boolean(error) || visibleEvents.length === 0}>
            <span aria-hidden="true">⇩</span> Export events
          </Button>
        </div>
      </header>

      {loading && <div className="stock-events-loading" role="status">Loading stock events…</div>}
      {!loading && error && (
        <div className="stock-events-alert" role="alert">
          <span>{error}</span>
          <Button type="button" variant="outline" onClick={() => void refresh()}>Retry</Button>
        </div>
      )}

      {!loading && !error && (
        <>
          <div className="stock-events-metrics">
            <MetricCard label="Total stock events" value={numberFormat.format(stats.total)} detail="Recorded movements" tone="blue" />
            <MetricCard label="Stock received" value={numberFormat.format(stats.receivedUnits)} detail={`${numberFormat.format(stats.receivedCount)} receiving events`} tone="green" />
            <MetricCard label="Stock issued" value={numberFormat.format(stats.issuedUnits)} detail={`${numberFormat.format(stats.issuedCount)} issuing events`} tone="orange" />
            <MetricCard label="Other event types" value={numberFormat.format(stats.otherCount)} detail="Other recorded movements" tone="violet" />
          </div>

          <section className="stock-events-panel stock-events-chart-panel" aria-labelledby="movement-overview-heading">
            <div className="stock-events-panel-heading">
              <div>
                <h2 id="movement-overview-heading">Movement overview</h2>
                <p>Units received versus units issued over the last four weeks</p>
              </div>
              <span className="stock-events-period-label">Last 28 days</span>
            </div>
            {rangeEvents.length === 0 && events.length === 0 ? (
              <div className="stock-events-chart-empty">Movement trends will appear after stock events are recorded.</div>
            ) : (
              <div className="stock-events-chart">
                <div className="stock-events-chart-grid" aria-hidden="true"><i /><i /><i /><i /></div>
                <div className="stock-events-bars" role="img" aria-label="Weekly stock received and stock issued quantities for the last four weeks">
                  {weekly.map((week) => (
                    <div className="stock-events-week" key={week.label}>
                      <div className="stock-events-bar-pair">
                        <span className="stock-events-bar stock-events-bar--in" style={{ height: `${week.stockIn / maxChartValue * 100}%` }} title={`Received: ${numberFormat.format(week.stockIn)}`} />
                        <span className="stock-events-bar stock-events-bar--out" style={{ height: `${week.stockOut / maxChartValue * 100}%` }} title={`Issued: ${numberFormat.format(week.stockOut)}`} />
                      </div>
                      <span>{week.label}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div className="stock-events-legend">
              <span><i className="legend-in" />Stock in</span>
              <span><i className="legend-out" />Stock out</span>
            </div>
          </section>

          <section className="stock-events-panel stock-events-activity-panel" aria-labelledby="recent-activity-heading">
            <div className="stock-events-activity-heading">
              <div>
                <h2 id="recent-activity-heading">Recent stock activity</h2>
                <p>A complete history of inventory movements</p>
              </div>
              <div className="stock-events-filters">
                <label className="stock-events-search">
                  <span aria-hidden="true">⌕</span>
                  <input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="Search product or SKU" aria-label="Search product or SKU" />
                </label>
                <select value={eventFilter} onChange={(event) => { setEventFilter(event.target.value as EventFilter); setPage(1); }} aria-label="Filter event type">
                  <option value="all">All event types</option>
                  <option value="STOCK_IN">Stock received</option>
                  <option value="STOCK_OUT">Stock issued</option>
                </select>
                <select value={dateRange} onChange={(event) => { setDateRange(event.target.value as DateRange); setPage(1); }} aria-label="Filter date range">
                  <option value="7">Last 7 days</option>
                  <option value="30">Last 30 days</option>
                  <option value="90">Last 90 days</option>
                  <option value="all">All time</option>
                </select>
              </div>
            </div>

            <div className="stock-events-table-wrap">
              <table className="stock-events-data-table">
                <thead>
                  <tr>
                    <th scope="col">Date &amp; time</th>
                    <th scope="col">Event type</th>
                    <th scope="col">Product</th>
                    <th scope="col">SKU</th>
                    <th scope="col">Quantity</th>
                    <th scope="col">Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {pageEvents.map((event) => {
                    const product = productsById.get(event.productId);
                    const createdAt = validDate(event.createdAt);
                    const quantityPrefix = event.eventType === 'STOCK_IN' ? '+' : event.eventType === 'STOCK_OUT' ? '−' : '';
                    return (
                      <tr key={event.id}>
                        <td className="stock-events-date">{createdAt ? dateFormat.format(createdAt) : 'Date unavailable'}</td>
                        <td><span className={`stock-events-type stock-events-type--${eventTone(event.eventType)}`}>{eventLabel(event.eventType)}</span></td>
                        <td className="stock-events-product">{product?.name ?? 'Product unavailable'}</td>
                        <td><span className="stock-events-sku">{product?.sku ?? '—'}</span></td>
                        <td><strong className={`stock-events-quantity stock-events-quantity--${eventTone(event.eventType)}`}>{quantityPrefix}{numberFormat.format(event.quantity)} units</strong></td>
                        <td className="stock-events-reason">{event.reason || '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {pageEvents.length === 0 && (
                <div className="stock-events-empty">
                  <span aria-hidden="true">⌕</span>
                  <strong>{events.length === 0 ? 'No stock events recorded yet' : 'No matching stock events'}</strong>
                  <p>{events.length === 0 ? 'Stock movements created by your workflows will appear here.' : 'Try changing the search, event type or date range.'}</p>
                  {(search || eventFilter !== 'all' || dateRange !== '30') && (
                    <Button type="button" size="sm" variant="outline" onClick={() => { setSearch(''); setEventFilter('all'); setDateRange('30'); setPage(1); }}>Clear filters</Button>
                  )}
                </div>
              )}
            </div>

            {visibleEvents.length > 0 && (
              <div className="stock-events-pagination">
                <span>Showing {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, visibleEvents.length)} of {numberFormat.format(visibleEvents.length)} events</span>
                <div>
                  <Button type="button" size="sm" variant="outline" disabled={safePage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>Previous</Button>
                  <span>Page {safePage} of {totalPages}</span>
                  <Button type="button" size="sm" variant="outline" disabled={safePage >= totalPages} onClick={() => setPage((value) => Math.min(totalPages, value + 1))}>Next</Button>
                </div>
              </div>
            )}
          </section>
        </>
      )}
    </section>
  );
}

function MetricCard({
  label, value, detail, tone,
}: {
  label: string; value: string; detail: string; tone: 'blue' | 'green' | 'orange' | 'violet';
}) {
  return (
    <article className={`stock-events-metric stock-events-metric--${tone}`}>
      <span className="stock-events-metric-label">{label}</span>
      <strong>{value}</strong>
      <div className="stock-events-metric-footer"><span>{detail}</span><i aria-hidden="true">{tone === 'green' ? '↗' : tone === 'orange' ? '↘' : tone === 'violet' ? '≋' : '↗'}</i></div>
    </article>
  );
}
