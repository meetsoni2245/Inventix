import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../../lib/api';
import { useOrganization } from '../../features/organization/OrganizationContext';
import { canLoadTenantDashboard, getOrganizationContextMessage } from '../../features/organization/selection';
import { getProducts } from '../../services/api/products';
import { getStockEvents } from '../../services/api/stock-events';
import { Button } from '../../components/ui/Button';
import { Card, CardContent, CardHeader } from '../../components/ui/Card';
import type { Product, StockEvent } from '../../types';

const dateFormat = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

export default function StockEventsPage() {
  const { selectedOrganization, status } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;

  if (!canLoadTenantDashboard(status, organizationId) || !organizationId) {
    return <section className="products-page"><h1>Stock Events</h1><p role="status">{getOrganizationContextMessage(status) ?? 'Select an organization to view stock events.'}</p></section>;
  }

  return <StockEventsForOrganization key={organizationId} organizationId={organizationId} />;
}

function StockEventsForOrganization({ organizationId }: { organizationId: string }) {
  const [events, setEvents] = useState<StockEvent[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const requestIdRef = useRef(0);

  const refresh = useCallback(async () => {
    if (!organizationId) return;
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
  const visibleEvents = useMemo(() => {
    const normalized = filter.trim().toLocaleLowerCase();
    return [...events]
      .filter((event) => {
        if (!normalized) return true;
        const product = productsById.get(event.productId);
        return [event.eventType, event.reason ?? '', product?.name ?? '', product?.sku ?? '']
          .some((value) => value.toLocaleLowerCase().includes(normalized));
      })
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
  }, [events, filter, productsById]);

  return (
    <section className="products-page" aria-labelledby="stock-events-heading">
      <header className="products-header">
        <div>
          <h1 id="stock-events-heading">Stock Events</h1>
          <p>Review recorded stock changes for the selected organization.</p>
        </div>
        <Button type="button" variant="outline" onClick={() => void refresh()} disabled={loading} isLoading={loading}>Refresh</Button>
      </header>
      <Card>
        <CardHeader title="Stock history" description="Events are recorded by sales, purchase receipts, returns and manual adjustments." />
        <CardContent>
          <label className="stock-events-filter" htmlFor="stock-events-filter">Filter events</label>
          <input id="stock-events-filter" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Product, SKU, event type or reason" />
          {loading && <p role="status">Loading stock events…</p>}
          {!loading && error && <div className="products-error" role="alert"><p>{error}</p><Button type="button" variant="outline" onClick={() => void refresh()}>Retry</Button></div>}
          {!loading && !error && events.length === 0 && <p className="products-empty">No stock events have been recorded yet.</p>}
          {!loading && !error && events.length > 0 && visibleEvents.length === 0 && <p className="products-empty">No stock events match this filter.</p>}
          {!loading && !error && visibleEvents.length > 0 && (
            <div className="table-responsive">
              <table className="data-table stock-events-table">
                <thead><tr><th scope="col">Date</th><th scope="col">Product</th><th scope="col">Event</th><th scope="col">Quantity</th><th scope="col">Reason</th></tr></thead>
                <tbody>{visibleEvents.map((event) => {
                  const product = productsById.get(event.productId);
                  const createdAt = new Date(event.createdAt);
                  return <tr key={event.id}>
                    <td>{Number.isNaN(createdAt.getTime()) ? 'Date unavailable' : dateFormat.format(createdAt)}</td>
                    <td>{product ? <>{product.name}<span className="stock-events-sku">{product.sku}</span></> : 'Product unavailable'}</td>
                    <td><span className="stock-event-type">{event.eventType.replace(/_/g, ' ')}</span></td>
                    <td>{new Intl.NumberFormat('en-IN').format(event.quantity)}</td>
                    <td>{event.reason || '—'}</td>
                  </tr>;
                })}</tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
