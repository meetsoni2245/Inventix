import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../lib/api';
import { useOrganization } from '../../features/organization/OrganizationContext';
import { canLoadTenantDashboard, getOrganizationContextMessage } from '../../features/organization/selection';
import { getProducts } from '../../services/api/products';
import { getSales } from '../../services/api/sales';
import { createReturn, getReturns, updateReturn } from '../../services/api/returns';
import type { Product, ReturnItem, Sale } from '../../types';
import { Button } from '../../components/ui/Button';
import { Card, CardContent, CardHeader } from '../../components/ui/Card';

interface ReturnLine { productId: string; quantity: number }

export default function ReturnsPage() {
  const { selectedOrganization, status } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;

  if (!canLoadTenantDashboard(status, organizationId) || !organizationId) {
    return <section className="products-page"><h1>Returns</h1><p role="status">{getOrganizationContextMessage(status) ?? 'Select an organization to view returns.'}</p></section>;
  }

  return <ReturnsForOrganization key={organizationId} organizationId={organizationId} />;
}

function ReturnsForOrganization({ organizationId }: { organizationId: string }) {
  const [products, setProducts] = useState<Product[]>([]);
  const [sales, setSales] = useState<Sale[]>([]);
  const [returns, setReturns] = useState<ReturnItem[]>([]);
  const [lines, setLines] = useState<ReturnLine[]>([]);
  const [reason, setReason] = useState('');
  const [selectedProductId, setSelectedProductId] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [formMessage, setFormMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [transitioningId, setTransitioningId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestGeneration = useRef(0);

  const refresh = useCallback(async () => {
    const generation = ++requestGeneration.current;
    if (!organizationId) {
      setProducts([]); setSales([]); setReturns([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [nextProducts, nextSales, nextReturns] = await Promise.all([
        getProducts(organizationId), getSales(organizationId), getReturns(organizationId),
      ]);
      if (requestGeneration.current !== generation) return;
      setProducts(nextProducts);
      setSales(nextSales);
      setReturns(nextReturns);
    } catch (cause) {
      if (requestGeneration.current === generation) setError(cause instanceof Error ? cause.message : 'Could not load returns.');
    } finally {
      if (requestGeneration.current === generation) setLoading(false);
    }
  }, [organizationId]);

  useEffect(() => {
    setProducts([]); setSales([]); setReturns([]); setLines([]);
    setSelectedProductId(''); setReason(''); setQuantity(1);
    setFormMessage(null); setError(null); setSaving(false); setTransitioningId(null);
    void refresh();
    return () => { requestGeneration.current += 1; };
  }, [refresh]);

  const eligibleProducts = useMemo(() => {
    const sold = new Map<string, number>();
    for (const sale of sales) sold.set(sale.productId, (sold.get(sale.productId) ?? 0) + sale.quantity);
    const alreadyReturning = new Map<string, number>();
    for (const record of returns) {
      if (record.status !== 'rejected') alreadyReturning.set(record.productId, (alreadyReturning.get(record.productId) ?? 0) + record.quantity);
    }
    return products.filter((product) => (sold.get(product.id) ?? 0) > (alreadyReturning.get(product.id) ?? 0));
  }, [products, returns, sales]);

  const activeOrganizationId = organizationId;

  const remainingReturnable = (productId: string) => {
    const soldQuantity = sales.filter((sale) => sale.productId === productId).reduce((sum, sale) => sum + sale.quantity, 0);
    const pendingQuantity = returns.filter((record) => record.productId === productId && record.status !== 'rejected').reduce((sum, record) => sum + record.quantity, 0);
    const draftedQuantity = lines.filter((line) => line.productId === productId).reduce((sum, line) => sum + line.quantity, 0);
    return Math.max(0, soldQuantity - pendingQuantity - draftedQuantity);
  };

  function addReturnLine() {
    setFormMessage(null);
    if (!selectedProductId) { setFormMessage('Select a sold product first.'); return; }
    if (lines.some((line) => line.productId === selectedProductId)) { setFormMessage('This product is already in the return request.'); return; }
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > remainingReturnable(selectedProductId)) {
      setFormMessage('Return quantity must be within the remaining quantity recorded as sold.');
      return;
    }
    setLines((current) => [...current, { productId: selectedProductId, quantity }]);
    setSelectedProductId('');
    setQuantity(1);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || lines.length === 0) return;
    const generation = requestGeneration.current;
    setSaving(true);
    setError(null);
    try {
      await createReturn(activeOrganizationId, { items: lines, reason: reason.trim() || undefined });
      if (requestGeneration.current !== generation) return;
      setLines([]);
      setReason('');
      await refresh();
    } catch (cause) {
      if (requestGeneration.current === generation) setError(cause instanceof Error ? cause.message : 'Could not create return.');
    } finally {
      setSaving(false);
    }
  }

  async function transition(record: ReturnItem, nextStatus: ReturnItem['status']) {
    if (transitioningId) return;
    const generation = requestGeneration.current;
    setTransitioningId(record.id);
    setError(null);
    try {
      await updateReturn(activeOrganizationId, record.id, { status: nextStatus });
      if (requestGeneration.current !== generation) return;
      await refresh();
    } catch (cause) {
      if (requestGeneration.current === generation) setError(cause instanceof ApiError ? cause.message : 'Could not update return.');
    } finally {
      setTransitioningId(null);
    }
  }

  const productName = (id: string) => products.find((product) => product.id === id)?.name ?? id;
  return (
    <section className="products-page returns-page" aria-labelledby="returns-heading">
      <header className="products-header"><div><h1 id="returns-heading">Returns</h1><p>Review and process product return requests.</p></div><Button type="button" variant="outline" onClick={() => void refresh()} disabled={loading} isLoading={loading}>Refresh</Button></header>
      {error && <p className="error" role="alert">{error}</p>}
      <Card className="mb-4"><CardHeader title="Create return request" /><CardContent>
        <p className="module-note">Returns are recorded by product and quantity. The API does not link requests to a specific receipt, so eligibility is estimated from recorded sales.</p>
        <form onSubmit={submit}>
          <div className="return-form-row">
            <select aria-label="Product" id="return-product" value={selectedProductId} onChange={(event) => setSelectedProductId(event.target.value)}>
              <option value="" disabled>Select a sold product</option>
              {eligibleProducts.map((product) => <option key={product.id} value={product.id}>{product.name} ({product.sku})</option>)}
            </select>
            <input aria-label="Return quantity" id="return-quantity" type="number" min={1} max={selectedProductId ? remainingReturnable(selectedProductId) : undefined} value={quantity} onChange={(event) => setQuantity(Number(event.target.value))} />
            <Button type="button" variant="secondary" onClick={addReturnLine}>Add item</Button>
          </div>
          {formMessage && <p className="products-error" role="alert">{formMessage}</p>}
          {lines.map((line) => <p key={line.productId}>{productName(line.productId)} · {line.quantity} <button type="button" onClick={() => setLines((current) => current.filter((item) => item.productId !== line.productId))}>Remove</button></p>)}
          <input aria-label="Return reason" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Reason (optional)" />
          <Button type="submit" disabled={saving || lines.length === 0} isLoading={saving}>Submit return</Button>
        </form>
      </CardContent></Card>
      <Card><CardHeader title="Return requests" /><CardContent>
        {loading && <p role="status">Loading returns…</p>}
        {!loading && !error && returns.length === 0 && <p>No return requests yet.</p>}
        {returns.map((record) => <div className="return-record-row" key={record.id}>
          <span>{productName(record.productId)} · {record.quantity} · {record.status}{record.reason ? ` · ${record.reason}` : ''}</span>
          <span className="return-record-actions">
            {record.status === 'pending' && <><Button size="sm" disabled={transitioningId !== null} isLoading={transitioningId === record.id} onClick={() => void transition(record, 'approved')}>Approve</Button><Button size="sm" variant="secondary" disabled={transitioningId !== null} onClick={() => void transition(record, 'rejected')}>Reject</Button></>}
            {record.status === 'approved' && <Button size="sm" disabled={transitioningId !== null} isLoading={transitioningId === record.id} onClick={() => void transition(record, 'received')}>Receive and restock</Button>}
          </span>
        </div>)}
      </CardContent></Card>
    </section>
  );
}
