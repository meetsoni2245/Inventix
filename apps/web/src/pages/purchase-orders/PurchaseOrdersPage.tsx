import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useOrganization } from '../../features/organization/OrganizationContext';
import { canLoadTenantDashboard, getOrganizationContextMessage } from '../../features/organization/selection';
import { getProducts } from '../../services/api/products';
import { getSuppliers } from '../../services/api/suppliers';
import { createPurchaseOrder, getPurchaseOrders, receivePurchaseOrder } from '../../services/api/purchase-orders';
import type { CreatePurchaseOrderInput, Product, PurchaseOrder, ReceivePurchaseOrderInput, Supplier } from '../../types';
import { Button } from '../../components/ui/Button';
import { Card, CardContent, CardHeader } from '../../components/ui/Card';

interface DraftLine { productId: string; orderedQuantity: number; unitPriceInCents: number }
interface ReceiptLine { acceptedQuantity: number; rejectedQuantity: number }
const formatCurrency = (cents: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(cents / 100);

export default function PurchaseOrdersPage() {
  const { selectedOrganization, status } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;
  if (!canLoadTenantDashboard(status, organizationId) || !organizationId || !selectedOrganization) {
    return <section className="products-page"><h1>Purchase Orders</h1><p role="status">{getOrganizationContextMessage(status) ?? 'Select an organization to view purchase orders.'}</p></section>;
  }
  return <PurchaseOrdersForOrganization key={organizationId} organizationId={organizationId} canWrite={selectedOrganization.role === 'Owner' || selectedOrganization.role === 'Manager'} />;
}

function PurchaseOrdersForOrganization({ organizationId, canWrite }: { organizationId: string; canWrite: boolean }) {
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
  const requestGeneration = useRef(0);

  const refresh = useCallback(async () => {
    const generation = ++requestGeneration.current;
    if (!organizationId) {
      setProducts([]); setSuppliers([]); setOrders([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [nextProducts, nextSuppliers, nextOrders] = await Promise.all([
        getProducts(organizationId), getSuppliers(organizationId), getPurchaseOrders(organizationId),
      ]);
      if (requestGeneration.current !== generation) return;
      setProducts(nextProducts);
      setSuppliers(nextSuppliers);
      setOrders(nextOrders);
    } catch (cause) {
      if (requestGeneration.current === generation) setError(cause instanceof Error ? cause.message : 'Could not load purchase orders.');
    } finally {
      if (requestGeneration.current === generation) setLoading(false);
    }
  }, [organizationId]);

  useEffect(() => {
    setProducts([]); setSuppliers([]); setOrders([]);
    setLines([]); setSupplierId(''); setDraftProductId('');
    setReceipts({}); setError(null); setDraftError(null); setSaving(false); setReceivingId(null);
    void refresh();
    return () => { requestGeneration.current += 1; };
  }, [refresh]);

  const activeOrganizationId = organizationId;
  const productName = (id: string) => products.find((product) => product.id === id)?.name ?? id;

  function addLine() {
    setDraftError(null);
    const productId = draftProductId;
    const quantity = draftQuantity;
    if (!productId) { setDraftError('Select a product.'); return; }
    if (!Number.isSafeInteger(quantity) || quantity < 1) { setDraftError('Quantity must be a positive whole number.'); return; }
    if (!/^\d+(?:\.\d{1,2})?$/.test(draftPrice)) { setDraftError('Enter a valid unit price with up to two decimal places.'); return; }
    const priceParts = draftPrice.split('.');
    const unitPriceInCents = Number(priceParts[0]) * 100 + Number((priceParts[1] ?? '').padEnd(2, '0'));
    if (!Number.isSafeInteger(unitPriceInCents) || unitPriceInCents < 0) { setDraftError('Unit price is outside the supported range.'); return; }
    if (lines.some((line) => line.productId === productId)) { setDraftError('This product is already in the order.'); return; }
    setLines((current) => [...current, { productId, orderedQuantity: quantity, unitPriceInCents }]);
    setDraftProductId('');
    setDraftQuantity(1);
    setDraftPrice('0.00');
  }

  async function submitOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite || saving || !supplierId || lines.length === 0) return;
    const generation = requestGeneration.current;
    setSaving(true);
    setError(null);
    try {
      const input: CreatePurchaseOrderInput = { supplierId, items: lines, status: 'pending' };
      await createPurchaseOrder(activeOrganizationId, input);
      if (requestGeneration.current !== generation) return;
      setLines([]);
      await refresh();
    } catch (cause) {
      if (requestGeneration.current === generation) setError(cause instanceof Error ? cause.message : 'Could not create purchase order.');
    } finally {
      setSaving(false);
    }
  }

  async function receive(order: PurchaseOrder) {
    if (!canWrite || receivingId || (order.status !== 'pending' && order.status !== 'partially_received')) return;
    const generation = requestGeneration.current;
    const entered = receipts[order.id] ?? {};
    const invalidLine = order.items.find((item) => {
      const line = entered[item.id] ?? { acceptedQuantity: 0, rejectedQuantity: 0 };
      const remaining = item.orderedQuantity - item.receivedQuantity;
      return !Number.isSafeInteger(line.acceptedQuantity) || !Number.isSafeInteger(line.rejectedQuantity) || line.acceptedQuantity < 0 || line.rejectedQuantity < 0 || line.acceptedQuantity + line.rejectedQuantity > remaining;
    });
    if (invalidLine) {
      setError(`Accepted and rejected quantities for ${productName(invalidLine.productId)} must be whole numbers within the outstanding quantity.`);
      return;
    }
    const items = order.items.flatMap((item) => {
      const line = entered[item.id] ?? { acceptedQuantity: 0, rejectedQuantity: 0 };
      return line.acceptedQuantity + line.rejectedQuantity > 0
        ? [{ purchaseOrderItemId: item.id, ...line }]
        : [];
    });
    if (items.length === 0) {
      setError('Enter accepted or rejected quantities before receiving items.');
      return;
    }
    setReceivingId(order.id);
    setError(null);
    try {
      const input: ReceivePurchaseOrderInput = { items };
      await receivePurchaseOrder(activeOrganizationId, order.id, input);
      if (requestGeneration.current !== generation) return;
      setReceipts((current) => ({ ...current, [order.id]: {} }));
      await refresh();
    } catch (cause) {
      if (requestGeneration.current === generation) setError(cause instanceof Error ? cause.message : 'Could not receive purchase order.');
    } finally {
      setReceivingId(null);
    }
  }

  const supplierName = (id: string) => suppliers.find((supplier) => supplier.id === id)?.name ?? id;
  return (
    <section className="products-page purchase-orders-page" aria-labelledby="purchase-orders-heading">
      <h1 id="purchase-orders-heading">Purchase Orders</h1>
      {error && <p className="products-error" role="alert">{error}</p>}
      {canWrite && <Card className="mb-4"><CardHeader title="Create purchase order" /><CardContent>
        {suppliers.length === 0 && <p>Add a supplier before creating an order.</p>}
        <form onSubmit={submitOrder}>
          <div className="po-form-row">
            <select aria-label="Supplier" value={supplierId} onChange={(event) => setSupplierId(event.target.value)}>
              <option value="">Select supplier</option>{suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
            </select>
          </div>
          <div className="po-form-row">
            <select aria-label="Product" value={draftProductId} onChange={(event) => setDraftProductId(event.target.value)}><option value="">Select product</option>{products.map((product) => <option key={product.id} value={product.id}>{product.name} ({product.sku})</option>)}</select>
            <input aria-label="Ordered quantity" type="number" min={1} value={draftQuantity} onChange={(event) => setDraftQuantity(Number(event.target.value))} />
            <input aria-label="Unit price in rupees" type="number" min={0} step="0.01" value={draftPrice} onChange={(event) => setDraftPrice(event.target.value)} />
            <Button type="button" variant="secondary" onClick={addLine}>Add item</Button>
          </div>
          {draftError && <p className="products-error" role="alert">{draftError}</p>}
          {lines.map((line) => <div className="po-line" key={line.productId}>
            <span>{productName(line.productId)} · {line.orderedQuantity} · {formatCurrency(line.orderedQuantity * line.unitPriceInCents)}</span>
            <button type="button" onClick={() => setLines((current) => current.filter((item) => item.productId !== line.productId))}>Remove</button>
          </div>)}
          <Button type="submit" disabled={saving || lines.length === 0 || !supplierId} isLoading={saving}>Create pending order</Button>
        </form>
      </CardContent></Card>}
      <Card><CardHeader title="Orders and receiving" action={<Button type="button" variant="outline" size="sm" onClick={() => void refresh()} disabled={loading} isLoading={loading}>Refresh</Button>} /><CardContent>
        {loading && <p role="status">Loading purchase orders…</p>}
        {!loading && !error && orders.length === 0 && <p>No purchase orders yet.</p>}
        {orders.map((order) => <article key={order.id}>
          <div className="po-order-heading"><strong>{order.poNumber}</strong><span>{supplierName(order.supplierId)} · {order.status} · {formatCurrency(order.subtotalInCents)}</span></div>
          {order.items.map((item) => {
            const remaining = item.orderedQuantity - item.receivedQuantity;
            const current = receipts[order.id]?.[item.id] ?? { acceptedQuantity: 0, rejectedQuantity: 0 };
            return <div className="po-item-row" key={item.id}>
              <span>{productName(item.productId)} · ordered {item.orderedQuantity} · accepted {item.acceptedQuantity} · rejected {item.rejectedQuantity} · outstanding {remaining}</span>
              {remaining > 0 && (order.status === 'pending' || order.status === 'partially_received') && <>
                <label>Accept <input type="number" min={0} max={remaining} value={current.acceptedQuantity} onChange={(event) => setReceipts((all) => ({ ...all, [order.id]: { ...all[order.id], [item.id]: { ...current, acceptedQuantity: Number(event.target.value) } } }))} /></label>
                <label>Reject <input type="number" min={0} max={remaining} value={current.rejectedQuantity} onChange={(event) => setReceipts((all) => ({ ...all, [order.id]: { ...all[order.id], [item.id]: { ...current, rejectedQuantity: Number(event.target.value) } } }))} /></label>
              </>}
            </div>;
          })}
          {canWrite && (order.status === 'pending' || order.status === 'partially_received') && <Button size="sm" isLoading={receivingId === order.id} disabled={receivingId !== null} onClick={() => void receive(order)}>Receive entered quantities</Button>}
        </article>)}
      </CardContent></Card>
    </section>
  );
}
