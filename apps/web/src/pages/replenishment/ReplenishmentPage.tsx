import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useOrganization } from '../../features/organization/OrganizationContext';
import { canLoadTenantDashboard, getOrganizationContextMessage } from '../../features/organization/selection';
import { getReplenishments, getReplenishmentSuggestions, createReplenishment, updateReplenishment, deleteReplenishment, type ReplenishmentSuggestion } from '../../services/api/replenishment';
import type { Replenishment } from '../../types';
import { Button } from '../../components/ui/Button';
import { Card, CardContent, CardHeader } from '../../components/ui/Card';

export default function ReplenishmentPage() {
  const { selectedOrganization, status } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;

  if (!canLoadTenantDashboard(status, organizationId) || !organizationId) {
    return <section className="products-page"><h1>Replenishment</h1><p role="status">{getOrganizationContextMessage(status) ?? 'Select an organization to view replenishment.'}</p></section>;
  }

  return <ReplenishmentForOrganization key={organizationId} organizationId={organizationId} />;
}

function ReplenishmentForOrganization({ organizationId }: { organizationId: string }) {
  const [suggestions, setSuggestions] = useState<ReplenishmentSuggestion[]>([]);
  const [requests, setRequests] = useState<Replenishment[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [editing, setEditing] = useState<Replenishment | null>(null);
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    if (!organizationId) {
      setSuggestions([]);
      setRequests([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [nextSuggestions, nextRequests] = await Promise.all([
        getReplenishmentSuggestions(organizationId),
        getReplenishments(organizationId),
      ]);
      if (generation.current !== current) return;
      setSuggestions(nextSuggestions);
      setRequests(nextRequests);
    } catch (cause) {
      if (generation.current === current) setError(cause instanceof Error ? cause.message : 'Could not load replenishment data.');
    } finally {
      if (generation.current === current) setLoading(false);
    }
  }, [organizationId]);

  useEffect(() => {
    setSuggestions([]);
    setRequests([]);
    setEditing(null);
    setBusyId(null);
    setError(null);
    setSuccess(null);
    void refresh();
    return () => { generation.current += 1; };
  }, [refresh]);

  const activeOrganizationId = organizationId;

  async function createRequest(suggestion: ReplenishmentSuggestion) {
    if (busyId) return;
    setBusyId(suggestion.productId);
    setError(null); setSuccess(null);
    try {
      await createReplenishment(activeOrganizationId, {
        productId: suggestion.productId,
        recommendedQuantity: suggestion.suggestedQuantity,
        reason: `Available stock ${suggestion.availableQuantity} is at or below reorder level ${suggestion.reorderLevel}.`,
      });
      setSuccess('Replenishment request created.');
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create replenishment request.');
    } finally { setBusyId(null); }
  }

  function beginEdit(request: Replenishment) {
    setEditing(request);
    setQuantity(String(request.recommendedQuantity));
    setReason(request.reason ?? '');
    setError(null); setSuccess(null);
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || busyId) return;
    const parsedQuantity = Number(quantity);
    if (!Number.isInteger(parsedQuantity) || parsedQuantity < 1) {
      setError('Recommended quantity must be a whole number greater than zero.');
      return;
    }
    setBusyId(editing.id); setError(null); setSuccess(null);
    try {
      await updateReplenishment(activeOrganizationId, editing.id, { recommendedQuantity: parsedQuantity, reason });
      setEditing(null);
      setSuccess('Replenishment request updated.');
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update replenishment request.');
    } finally { setBusyId(null); }
  }

  async function removeRequest(request: Replenishment) {
    const productName = suggestions.find((item) => item.productId === request.productId)?.productName ?? 'this product';
    if (busyId || !window.confirm(`Delete the replenishment request for ${productName}?`)) return;
    setBusyId(request.id); setError(null); setSuccess(null);
    try {
      await deleteReplenishment(activeOrganizationId, request.id);
      if (editing?.id === request.id) setEditing(null);
      setSuccess('Replenishment request deleted.');
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not delete replenishment request.');
    } finally { setBusyId(null); }
  }

  return (
    <section className="products-page replenishment-page" aria-labelledby="replenishment-heading">
      <header className="products-header"><div><h1 id="replenishment-heading">Replenishment</h1><p>Review low-stock suggestions and existing requests.</p></div><Button type="button" variant="outline" onClick={() => void refresh()} disabled={loading || busyId !== null} isLoading={loading}>Refresh</Button></header>
      {error && <div className="products-error" role="alert"><p>{error}</p><Button type="button" variant="outline" onClick={() => void refresh()} disabled={loading}>Retry</Button></div>}
      {success && <p className="replenishment-success" role="status">{success}</p>}
      <Card className="mb-4"><CardHeader title="Low-stock suggestions" /><CardContent>
        {loading && <p role="status">Loading inventory…</p>}
        {!loading && !error && suggestions.length === 0 && <p>No products are currently at or below their reorder level.</p>}
        {!loading && suggestions.map((item) => {
          const hasPending = requests.some((request) => request.productId === item.productId && request.status === 'pending');
          return <div className="replenishment-request" key={item.productId}>
            <span>{item.productName} ({item.sku}) · Available {item.availableQuantity} · Reorder level {item.reorderLevel} · Suggest {item.suggestedQuantity}</span>
            <Button size="sm" disabled={hasPending || busyId !== null} isLoading={busyId === item.productId} onClick={() => void createRequest(item)}>{hasPending ? 'Request pending' : 'Create request'}</Button>
          </div>;
        })}
      </CardContent></Card>
      <Card><CardHeader title="Replenishment requests" /><CardContent>
        {loading && <p role="status">Loading requests…</p>}
        {!loading && !error && requests.length === 0 && <p>No replenishment requests.</p>}
        {requests.map((request) => <div className="replenishment-entry" key={request.id}>
          <div><p><strong>{suggestions.find((suggestion) => suggestion.productId === request.productId)?.productName ?? 'Product'}</strong> · {request.recommendedQuantity} units · Pending</p>
            {request.reason && <p className="request-reason">{request.reason}</p>}</div>
          <div className="replenishment-actions"><Button type="button" size="sm" variant="outline" disabled={busyId !== null} onClick={() => beginEdit(request)}>Edit</Button>
            <Button type="button" size="sm" variant="danger" disabled={busyId !== null} isLoading={busyId === request.id} onClick={() => void removeRequest(request)}>Delete</Button></div>
          {editing?.id === request.id && <form className="replenishment-edit" onSubmit={(event) => void saveEdit(event)}>
            <label>Recommended quantity<input type="number" min="1" step="1" required value={quantity} onChange={(event) => setQuantity(event.target.value)} /></label>
            <label>Reason<textarea rows={3} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
            <div className="replenishment-actions"><Button type="submit" size="sm" disabled={busyId !== null} isLoading={busyId === request.id}>Save changes</Button><Button type="button" size="sm" variant="ghost" disabled={busyId !== null} onClick={() => setEditing(null)}>Cancel</Button></div>
          </form>}
        </div>)}
      </CardContent></Card>
    </section>
  );
}
