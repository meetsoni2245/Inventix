import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useOrganization } from '../../features/organization/OrganizationContext';
import { canLoadTenantDashboard, getOrganizationContextMessage } from '../../features/organization/selection';
import { getProducts } from '../../services/api/products';
import { getSuppliers } from '../../services/api/suppliers';
import { createPurchaseOrder, getPurchaseOrders, receivePurchaseOrder } from '../../services/api/purchase-orders';
import type { CreatePurchaseOrderInput, Product, PurchaseOrder, ReceivePurchaseOrderInput, Supplier } from '../../types';
import { Button } from '../../components/ui/Button';
import './purchase-orders-redesign.css';

interface DraftLine { productId: string; orderedQuantity: number; unitPriceInCents: number }
interface ReceiptLine { acceptedQuantity: number; rejectedQuantity: number }
const money = (cents: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(cents / 100);
const compact = new Intl.NumberFormat('en-IN');
type StatusFilter = 'all' | PurchaseOrder['status'];

export default function PurchaseOrdersPage() {
  const { selectedOrganization, status } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;
  if (!canLoadTenantDashboard(status, organizationId) || !organizationId || !selectedOrganization) {
    return <section className="purchase-orders-redesign"><h1>Purchase Orders</h1><p role="status">{getOrganizationContextMessage(status) ?? 'Select an organization to view purchase orders.'}</p></section>;
  }
  return <PurchaseOrdersWorkspace key={organizationId} organizationId={organizationId} canWrite={selectedOrganization.role === 'Owner' || selectedOrganization.role === 'Manager'} />;
}

function PurchaseOrdersWorkspace({ organizationId, canWrite }: { organizationId: string; canWrite: boolean }) {
  const [products, setProducts] = useState<Product[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [supplierId, setSupplierId] = useState('');
  const [draftProductId, setDraftProductId] = useState('');
  const [draftQuantity, setDraftQuantity] = useState(1);
  const [draftPrice, setDraftPrice] = useState('0.00');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [receivingId, setReceivingId] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<Record<string, Record<string, ReceiptLine>>>({});
  const [error, setError] = useState<string | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [supplierFilter, setSupplierFilter] = useState('all');
  const [showCreate, setShowCreate] = useState(false);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const [nextProducts, nextSuppliers, nextOrders] = await Promise.all([
        getProducts(organizationId), getSuppliers(organizationId), getPurchaseOrders(organizationId),
      ]);
      if (generation.current !== current) return;
      setProducts(nextProducts); setSuppliers(nextSuppliers); setOrders(nextOrders);
    } catch (cause) {
      if (generation.current === current) setError(cause instanceof Error ? cause.message : 'Could not load purchase orders.');
    } finally {
      if (generation.current === current) setLoading(false);
    }
  }, [organizationId]);

  useEffect(() => {
    setProducts([]); setSuppliers([]); setOrders([]); setLines([]); setSupplierId('');
    setDraftProductId(''); setReceipts({}); setError(null); setDraftError(null); setSuccess(null);
    void refresh();
    return () => { generation.current += 1; };
  }, [refresh]);

  const productName = (id: string) => products.find((product) => product.id === id)?.name ?? id;
  const supplierName = (id: string) => suppliers.find((supplier) => supplier.id === id)?.name ?? id;
  const totalValue = orders.reduce((sum, order) => sum + order.subtotalInCents, 0);
  const pendingCount = orders.filter((order) => order.status === 'pending' || order.status === 'partially_received').length;
  const receivedCount = orders.filter((order) => order.status === 'received').length;
  const cancelledCount = orders.filter((order) => order.status === 'cancelled').length;

  const filteredOrders = useMemo(() => {
    const query = search.trim().toLowerCase();
    return orders.filter((order) => {
      const matchesQuery = !query || order.poNumber.toLowerCase().includes(query) || supplierName(order.supplierId).toLowerCase().includes(query);
      const matchesStatus = statusFilter === 'all' || order.status === statusFilter;
      const matchesSupplier = supplierFilter === 'all' || order.supplierId === supplierFilter;
      return matchesQuery && matchesStatus && matchesSupplier;
    }).sort((a, b) => new Date(b.orderedAt).getTime() - new Date(a.orderedAt).getTime());
  }, [orders, search, statusFilter, supplierFilter, suppliers]);

  const trend = useMemo(() => {
    const days: { key: string; label: string; count: number; received: number }[] = [];
    const today = new Date();
    for (let offset = 6; offset >= 0; offset -= 1) {
      const date = new Date(today);
      date.setDate(today.getDate() - offset);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      days.push({ key, label: date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }), count: 0, received: 0 });
    }
    orders.forEach((order) => {
      const date = new Date(order.orderedAt);
      if (Number.isNaN(date.getTime())) return;
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      const bucket = days.find((day) => day.key === key);
      if (bucket) { bucket.count += 1; if (order.status === 'received') bucket.received += 1; }
    });
    return days;
  }, [orders]);
  const maxTrend = Math.max(1, ...trend.map((item) => item.count));

  function addLine() {
    setDraftError(null);
    if (!draftProductId) { setDraftError('Select a product.'); return; }
    if (!Number.isSafeInteger(draftQuantity) || draftQuantity < 1) { setDraftError('Quantity must be a positive whole number.'); return; }
    if (!/^\d+(?:\.\d{1,2})?$/.test(draftPrice)) { setDraftError('Enter a valid unit price with up to two decimal places.'); return; }
    const [whole, fraction = ''] = draftPrice.split('.');
    const unitPriceInCents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
    if (!Number.isSafeInteger(unitPriceInCents) || unitPriceInCents < 0) { setDraftError('Unit price is outside the supported range.'); return; }
    if (lines.some((line) => line.productId === draftProductId)) { setDraftError('This product is already in the order.'); return; }
    setLines((current) => [...current, { productId: draftProductId, orderedQuantity: draftQuantity, unitPriceInCents }]);
    setDraftProductId(''); setDraftQuantity(1); setDraftPrice('0.00');
  }

  async function submitOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite || saving || !supplierId || lines.length === 0) return;
    const current = generation.current;
    setSaving(true); setError(null); setSuccess(null);
    try {
      const input: CreatePurchaseOrderInput = { supplierId, items: lines, status: 'pending' };
      await createPurchaseOrder(organizationId, input);
      if (generation.current !== current) return;
      setLines([]); setSupplierId(''); setShowCreate(false);
      setSuccess('Purchase order created successfully.');
      await refresh();
    } catch (cause) {
      if (generation.current === current) setError(cause instanceof Error ? cause.message : 'Could not create purchase order.');
    } finally { setSaving(false); }
  }

  async function receive(order: PurchaseOrder) {
    if (!canWrite || receivingId || (order.status !== 'pending' && order.status !== 'partially_received')) return;
    const entered = receipts[order.id] ?? {};
    const invalid = order.items.find((item) => {
      const line = entered[item.id] ?? { acceptedQuantity: 0, rejectedQuantity: 0 };
      const remaining = item.orderedQuantity - item.receivedQuantity;
      return !Number.isSafeInteger(line.acceptedQuantity) || !Number.isSafeInteger(line.rejectedQuantity) || line.acceptedQuantity < 0 || line.rejectedQuantity < 0 || line.acceptedQuantity + line.rejectedQuantity > remaining;
    });
    if (invalid) { setError(`Accepted and rejected quantities for ${productName(invalid.productId)} must be whole numbers within the outstanding quantity.`); return; }
    const items = order.items.flatMap((item) => {
      const line = entered[item.id] ?? { acceptedQuantity: 0, rejectedQuantity: 0 };
      return line.acceptedQuantity + line.rejectedQuantity > 0 ? [{ purchaseOrderItemId: item.id, ...line }] : [];
    });
    if (!items.length) { setError('Enter accepted or rejected quantities before receiving items.'); return; }
    const current = generation.current;
    setReceivingId(order.id); setError(null); setSuccess(null);
    try {
      const input: ReceivePurchaseOrderInput = { items };
      await receivePurchaseOrder(organizationId, order.id, input);
      if (generation.current !== current) return;
      setReceipts((all) => ({ ...all, [order.id]: {} }));
      setSuccess(`${order.poNumber} receipt recorded.`);
      await refresh();
    } catch (cause) {
      if (generation.current === current) setError(cause instanceof Error ? cause.message : 'Could not receive purchase order.');
    } finally { setReceivingId(null); }
  }

  function exportOrders() {
    const rows = [['PO ID', 'Supplier', 'Order date', 'Expected delivery', 'Subtotal', 'Status'],
    ...filteredOrders.map((order) => [order.poNumber, supplierName(order.supplierId), order.orderedAt, order.expectedAt ?? '', (order.subtotalInCents / 100).toFixed(2), order.status])];
    const csv = rows.map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'inventix-purchase-orders.csv'; anchor.click(); URL.revokeObjectURL(url);
  }

  return (
    <main className="purchase-orders-redesign" aria-labelledby="po-heading">
      <header className="po-page-header">
        <div><span className="po-eyebrow">PROCUREMENT WORKSPACE</span><h1 id="po-heading">Purchase Orders</h1><p>Manage suppliers, track incoming stock and monitor purchasing activity.</p></div>
        <div className="po-header-actions"><Button type="button" variant="outline" onClick={exportOrders} disabled={loading || filteredOrders.length === 0}>⇩ Export</Button>{canWrite && <Button type="button" onClick={() => setShowCreate((value) => !value)}>＋ Create purchase order</Button>}</div>
      </header>

      {error && <div className="po-alert" role="alert"><span>{error}</span><Button size="sm" variant="outline" onClick={() => void refresh()} disabled={loading}>Retry</Button></div>}
      {success && <p className="po-success" role="status">{success}</p>}

      <section className="po-kpis">
        <Kpi icon="▣" tone="blue" label="Total purchase orders" value={loading ? '—' : compact.format(orders.length)} note="All recorded orders" />
        <Kpi icon="◷" tone="violet" label="Pending orders" value={loading ? '—' : compact.format(pendingCount)} note="Awaiting or partially received" />
        <Kpi icon="✓" tone="green" label="Received orders" value={loading ? '—' : compact.format(receivedCount)} note="Fully received" />
        <Kpi icon="₹" tone="amber" label="Total purchase value" value={loading ? '—' : money(totalValue)} note="Combined recorded order subtotal" />
      </section>

      <section className="po-overview-grid">
        <article className="po-panel po-trend-panel">
          <div className="po-panel-heading"><div><h2>Purchase order activity</h2><p>Orders created in the last seven calendar days</p></div><span className="po-legend"><i /> Orders <i className="legend-green" /> Received</span></div>
          {loading ? <p className="po-muted">Loading order activity…</p> : orders.length === 0 ? <p className="po-muted">No order activity to chart yet.</p> : (
            <div className="po-chart" role="img" aria-label="Daily purchase orders and received orders for the last seven days">
              {trend.map((day) => <div className="po-chart-day" key={day.key}><div className="po-bars"><span className="po-bar-orders" style={{ height: `${Math.max(day.count / maxTrend * 100, day.count ? 8 : 0)}%` }} /><span className="po-bar-received" style={{ height: `${Math.max(day.received / maxTrend * 100, day.received ? 8 : 0)}%` }} /></div><small>{day.label}</small></div>)}
            </div>
          )}
        </article>
        <article className="po-panel po-status-panel">
          <div className="po-panel-heading"><div><h2>Order status</h2><p>Current status distribution</p></div></div>
          <div className="po-status-list">
            <StatusLine label="Received" count={receivedCount} total={orders.length} tone="green" />
            <StatusLine label="Pending / partial" count={pendingCount} total={orders.length} tone="amber" />
            <StatusLine label="Cancelled" count={cancelledCount} total={orders.length} tone="violet" />
          </div>
          <p className="po-status-footnote">{orders.length ? `${orders.length} orders in this organization` : 'Status data appears when orders are recorded.'}</p>
        </article>
      </section>

      {showCreate && canWrite && <section className="po-panel po-create-panel">
        <div className="po-panel-heading"><div><h2>Create purchase order</h2><p>Choose a supplier and add one or more product lines.</p></div><button className="po-text-button" type="button" onClick={() => setShowCreate(false)}>Close ×</button></div>
        {suppliers.length === 0 ? <p className="po-muted">Add a supplier before creating an order.</p> : <form onSubmit={submitOrder}>
          <div className="po-form-grid"><label>Supplier<select required value={supplierId} onChange={(event) => setSupplierId(event.target.value)}><option value="">Select supplier</option>{suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></label>
            <label>Product<select value={draftProductId} onChange={(event) => setDraftProductId(event.target.value)}><option value="">Select product</option>{products.map((product) => <option key={product.id} value={product.id}>{product.name} ({product.sku})</option>)}</select></label>
            <label>Quantity<input type="number" min="1" step="1" value={draftQuantity} onChange={(event) => setDraftQuantity(Number(event.target.value))} /></label>
            <label>Unit price (₹)<input type="number" min="0" step="0.01" value={draftPrice} onChange={(event) => setDraftPrice(event.target.value)} /></label>
            <Button type="button" variant="outline" onClick={addLine}>＋ Add item</Button>
          </div>
          {draftError && <p className="po-alert-inline" role="alert">{draftError}</p>}
          {lines.length > 0 && <div className="po-draft-lines">{lines.map((line) => <div key={line.productId}><span><strong>{productName(line.productId)}</strong><small>{line.orderedQuantity} units × {money(line.unitPriceInCents)}</small></span><strong>{money(line.orderedQuantity * line.unitPriceInCents)}</strong><button type="button" onClick={() => setLines((all) => all.filter((entry) => entry.productId !== line.productId))}>Remove</button></div>)}</div>}
          <div className="po-form-footer"><strong>Draft subtotal: {money(lines.reduce((sum, line) => sum + line.orderedQuantity * line.unitPriceInCents, 0))}</strong><Button type="submit" disabled={saving || !supplierId || lines.length === 0} isLoading={saving}>Create pending order</Button></div>
        </form>}
      </section>}

      <section className="po-panel po-orders-panel">
        <div className="po-table-heading"><div><h2>Recent purchase orders</h2><p>Search, filter and review purchase order records.</p></div>
          <div className="po-table-tools"><label className="po-search"><span>⌕</span><input aria-label="Search PO ID or supplier" placeholder="Search PO ID, supplier…" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
            <select aria-label="Filter by status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}><option value="all">All statuses</option><option value="draft">Draft</option><option value="pending">Pending</option><option value="partially_received">Partially received</option><option value="received">Received</option><option value="cancelled">Cancelled</option></select>
            <select aria-label="Filter by supplier" value={supplierFilter} onChange={(event) => setSupplierFilter(event.target.value)}><option value="all">All suppliers</option>{suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select>
          </div>
        </div>
        <div className="po-table-wrap"><table className="po-table"><thead><tr><th>PO ID</th><th>Supplier</th><th>Order date</th><th>Expected delivery</th><th>Total amount</th><th>Status</th><th>Actions</th></tr></thead><tbody>
          {filteredOrders.map((order) => <tr key={order.id}><td><strong>{order.poNumber}</strong></td><td>{supplierName(order.supplierId)}</td><td>{new Date(order.orderedAt).toLocaleDateString('en-IN')}</td><td>{order.expectedAt ? new Date(order.expectedAt).toLocaleDateString('en-IN') : '—'}</td><td className="po-amount">{money(order.subtotalInCents)}</td><td><span className={`po-status-badge status-${order.status}`}>{order.status.replace(/_/g, ' ')}</span></td><td><a href={`#po-${encodeURIComponent(order.id)}`} onClick={(event) => { event.preventDefault(); document.getElementById(`po-${order.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }}>View details</a></td></tr>)}
        </tbody></table>
          {loading && <p className="po-empty" role="status">Loading purchase orders…</p>}
          {!loading && filteredOrders.length === 0 && <div className="po-empty"><strong>No matching purchase orders</strong><p>{orders.length ? 'Try changing your search or filters.' : 'Create a purchase order to see it listed here.'}</p></div>}
        </div>
      </section>

      <section className="po-panel po-receiving-panel">
        <div className="po-table-heading"><div><h2>Order receiving</h2><p>Record accepted and rejected quantities against outstanding items.</p></div></div>
        {orders.filter((order) => order.status === 'pending' || order.status === 'partially_received').length === 0 ? <p className="po-muted po-receiving-empty">No purchase orders are awaiting receipt.</p> : orders.filter((order) => order.status === 'pending' || order.status === 'partially_received').map((order) => <article className="po-receive-card" id={`po-${order.id}`} key={order.id}>
          <header><div><strong>{order.poNumber}</strong><span>{supplierName(order.supplierId)}</span></div><span className={`po-status-badge status-${order.status}`}>{order.status.replace(/_/g, ' ')}</span></header>
          {order.items.map((item) => {
            const remaining = item.orderedQuantity - item.receivedQuantity;
            const current = receipts[order.id]?.[item.id] ?? { acceptedQuantity: 0, rejectedQuantity: 0 };
            return <div className="po-receive-line" key={item.id}><div><strong>{productName(item.productId)}</strong><small>{item.orderedQuantity} ordered · {item.receivedQuantity} received · {remaining} outstanding</small></div>
              {remaining > 0 && canWrite && <div className="po-receive-inputs"><label>Accept<input type="number" min="0" max={remaining} step="1" value={current.acceptedQuantity} onChange={(event) => setReceipts((all) => ({ ...all, [order.id]: { ...all[order.id], [item.id]: { ...current, acceptedQuantity: Number(event.target.value) } } }))} /></label><label>Reject<input type="number" min="0" max={remaining} step="1" value={current.rejectedQuantity} onChange={(event) => setReceipts((all) => ({ ...all, [order.id]: { ...all[order.id], [item.id]: { ...current, rejectedQuantity: Number(event.target.value) } } }))} /></label></div>}
            </div>;
          })}
          {canWrite && <div className="po-receive-footer"><Button size="sm" isLoading={receivingId === order.id} disabled={receivingId !== null} onClick={() => void receive(order)}>Record receipt</Button></div>}
        </article>)}
      </section>
    </main>
  );
}

function Kpi({ icon, tone, label, value, note }: { icon: string; tone: string; label: string; value: string; note: string }) {
  return <article className="po-kpi"><span className={`po-kpi-icon tone-${tone}`}>{icon}</span><div><small>{label}</small><strong>{value}</strong><p>{note}</p></div></article>;
}

function StatusLine({ label, count, total, tone }: { label: string; count: number; total: number; tone: string }) {
  const percent = total ? Math.round(count / total * 100) : 0;
  return <div className="po-status-line"><span className={`po-status-dot dot-${tone}`} /><span>{label}</span><strong>{count}</strong><small>{percent}%</small></div>;
}
