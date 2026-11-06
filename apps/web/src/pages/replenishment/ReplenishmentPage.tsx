import { useCallback, useEffect, useState } from 'react';
import { useOrganization } from '../../features/organization/OrganizationContext';
import { canLoadTenantDashboard, getOrganizationContextMessage } from '../../features/organization/selection';
import { getReplenishments, getReplenishmentSuggestions, createReplenishment, type ReplenishmentSuggestion } from '../../services/api/replenishment';
import type { Replenishment } from '../../types';
import { Button } from '../../components/ui/Button';
import { Card, CardContent, CardHeader } from '../../components/ui/Card';

export default function ReplenishmentPage() {
  const { selectedOrganization, status } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;
  const [suggestions, setSuggestions] = useState<ReplenishmentSuggestion[]>([]);
  const [requests, setRequests] = useState<Replenishment[]>([]);
  const [loading, setLoading] = useState(true);
  const [creatingId, setCreatingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    setLoading(true);
    setError(null);
    try {
      const [nextSuggestions, nextRequests] = await Promise.all([
        getReplenishmentSuggestions(organizationId),
        getReplenishments(organizationId),
      ]);
      setSuggestions(nextSuggestions);
      setRequests(nextRequests);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load replenishment data.');
    } finally {
      setLoading(false);
    }
  }, [organizationId]);

  useEffect(() => { void refresh(); }, [refresh]);

  if (!canLoadTenantDashboard(status, organizationId) || !organizationId) {
    return <section className="products-page"><h1>Replenishment</h1><p role="status">{getOrganizationContextMessage(status) ?? 'Select an organization to view replenishment.'}</p></section>;
  }
  const activeOrganizationId = organizationId;

  async function createRequest(suggestion: ReplenishmentSuggestion) {
    if (creatingId) return;
    setCreatingId(suggestion.productId);
    setError(null);
    try {
      await createReplenishment(activeOrganizationId, {
        productId: suggestion.productId,
        recommendedQuantity: suggestion.suggestedQuantity,
        reason: `Available stock ${suggestion.availableQuantity} is at or below reorder level ${suggestion.reorderLevel}.`,
      });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create replenishment request.');
    } finally {
      setCreatingId(null);
    }
  }

  return (
    <section className="products-page replenishment-page" aria-labelledby="replenishment-heading">
      <header className="products-header"><div><h1 id="replenishment-heading">Replenishment</h1><p>Review low-stock suggestions and existing requests.</p></div><Button type="button" variant="outline" onClick={() => void refresh()} disabled={loading} isLoading={loading}>Refresh</Button></header>
      {error && <div className="products-error" role="alert"><p>{error}</p><Button type="button" variant="outline" onClick={() => void refresh()} disabled={loading}>Retry</Button></div>}
      <Card className="mb-4"><CardHeader title="Low-stock suggestions" /><CardContent>
        {loading && <p role="status">Loading inventory…</p>}
        {!loading && suggestions.length === 0 && <p>No products are currently at or below their reorder level.</p>}
        {suggestions.map((item) => {
          const hasPending = requests.some((request) => request.productId === item.productId && request.status === 'pending');
          return <div className="replenishment-request" key={item.productId}>
            <span>{item.productName} ({item.sku}) · Available {item.availableQuantity} · Reorder level {item.reorderLevel} · Suggest {item.suggestedQuantity}</span>
            <Button size="sm" disabled={hasPending || creatingId !== null} isLoading={creatingId === item.productId} onClick={() => void createRequest(item)}>
              {hasPending ? 'Request pending' : 'Create request'}
            </Button>
          </div>;
        })}
      </CardContent></Card>
      <Card><CardHeader title="Replenishment requests" /><CardContent>
        {!loading && requests.length === 0 && <p>No replenishment requests.</p>}
        {requests.map((request) => <div className="replenishment-request" key={request.id}>
          <p><strong>{suggestions.find((suggestion) => suggestion.productId === request.productId)?.productName ?? 'Product'}</strong> · {request.recommendedQuantity} units · {request.status}</p>
          {request.reason && <p className="request-reason">{request.reason}</p>}
        </div>)}
      </CardContent></Card>
    </section>
  );
}
