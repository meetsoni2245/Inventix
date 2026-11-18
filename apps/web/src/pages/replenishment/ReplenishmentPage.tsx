import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useOrganization } from '../../features/organization/OrganizationContext';
import { canLoadTenantDashboard, getOrganizationContextMessage } from '../../features/organization/selection';
import {
  getReplenishments, getReplenishmentSuggestions, createReplenishment,
  updateReplenishment, deleteReplenishment, type ReplenishmentSuggestion,
} from '../../services/api/replenishment';
import type { Replenishment } from '../../types';
import { Button } from '../../components/ui/Button';
import './replenishment-redesign.css';

type Priority = 'Critical' | 'High' | 'Normal';
const PAGE_SIZE = 6;
const fmt = new Intl.NumberFormat('en-IN');

function priorityOf(item: ReplenishmentSuggestion): Priority {
  if (item.availableQuantity <= 0 || item.availableQuantity <= item.reorderLevel * 0.5) return 'Critical';
  if (item.availableQuantity <= item.reorderLevel) return 'High';
  return 'Normal';
}

export default function ReplenishmentPage() {
  const { selectedOrganization, status } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;
  if (!canLoadTenantDashboard(status, organizationId) || !organizationId) {
    return <section className="products-page replenishment-redesign"><h1>Replenishment</h1><p role="status">{getOrganizationContextMessage(status) ?? 'Select an organization to view replenishment.'}</p></section>;
  }
  return <ReplenishmentWorkspace key={organizationId} organizationId={organizationId} />;
}

function ReplenishmentWorkspace({ organizationId }: { organizationId: string }) {
  const [suggestions, setSuggestions] = useState<ReplenishmentSuggestion[]>([]);
  const [requests, setRequests] = useState<Replenishment[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [editing, setEditing] = useState<Replenishment | null>(null);
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [search, setSearch] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<'all' | Priority>('all');
  const [page, setPage] = useState(1);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const [nextSuggestions, nextRequests] = await Promise.all([
        getReplenishmentSuggestions(organizationId), getReplenishments(organizationId),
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
    setSuggestions([]); setRequests([]); setEditing(null); setBusyId(null); setError(null); setSuccess(null);
    void refresh();
    return () => { generation.current += 1; };
  }, [refresh]);

  const pendingByProduct = useMemo(() => {
    const map = new Map<string, boolean>();
    requests.filter((request) => request.status === 'pending').forEach((request) => map.set(request.productId, true));
    return map;
  }, [requests]);

  const rows = useMemo(() => suggestions.map((item) => ({
    ...item, priority: priorityOf(item), pending: pendingByProduct.get(item.productId) ?? false,
  })), [suggestions, pendingByProduct]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((item) =>
      (!q || item.productName.toLowerCase().includes(q) || item.sku.toLowerCase().includes(q)) &&
      (priorityFilter === 'all' || item.priority === priorityFilter)
    ).sort((a, b) => {
      const rank = { Critical: 0, High: 1, Normal: 2 };
      return rank[a.priority] - rank[b.priority] || a.availableQuantity - b.availableQuantity;
    });
  }, [rows, search, priorityFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const visible = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const critical = rows.filter((item) => item.priority === 'Critical').length;
  const high = rows.filter((item) => item.priority === 'High').length;
  const normal = rows.filter((item) => item.priority === 'Normal').length;
  const pending = requests.filter((request) => request.status === 'pending').length;
  const suggestedUnits = suggestions.reduce((sum, item) => sum + item.suggestedQuantity, 0);

  async function createRequest(item: ReplenishmentSuggestion) {
    if (busyId) return;
    setBusyId(item.productId); setError(null); setSuccess(null);
    try {
      await createReplenishment(organizationId, {
        productId: item.productId,
        recommendedQuantity: item.suggestedQuantity,
        reason: `Available stock ${item.availableQuantity} is at or below reorder level ${item.reorderLevel}.`,
      });
      setSuccess(`Replenishment request created for ${item.productName}.`);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create replenishment request.');
    } finally { setBusyId(null); }
  }

  function beginEdit(request: Replenishment) {
    setEditing(request); setQuantity(String(request.recommendedQuantity));
    setReason(request.reason ?? ''); setError(null); setSuccess(null);
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || busyId) return;
    const parsed = Number(quantity);
    if (!Number.isSafeInteger(parsed) || parsed < 1) { setError('Recommended quantity must be a whole number greater than zero.'); return; }
    setBusyId(editing.id); setError(null); setSuccess(null);
    try {
      await updateReplenishment(organizationId, editing.id, { recommendedQuantity: parsed, reason });
      setEditing(null); setSuccess('Replenishment request updated.'); await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update replenishment request.');
    } finally { setBusyId(null); }
  }

  async function removeRequest(request: Replenishment) {
    const name = suggestions.find((item) => item.productId === request.productId)?.productName ?? 'this product';
    if (busyId || !window.confirm(`Delete the replenishment request for ${name}?`)) return;
    setBusyId(request.id); setError(null); setSuccess(null);
    try {
      await deleteReplenishment(organizationId, request.id);
      if (editing?.id === request.id) setEditing(null);
      setSuccess('Replenishment request deleted.'); await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not delete replenishment request.');
    } finally { setBusyId(null); }
  }

  function exportCsv() {
    const data = [
      ['Product', 'SKU', 'Available quantity', 'Reorder level', 'Suggested quantity', 'Priority', 'Pending request'],
      ...filtered.map((item) => [item.productName, item.sku, item.availableQuantity, item.reorderLevel, item.suggestedQuantity, item.priority, item.pending ? 'Yes' : 'No']),
    ];
    const csv = data.map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'inventix-replenishment.csv'; anchor.click(); URL.revokeObjectURL(url);
  }

  return (
    <section className="replenishment-redesign" aria-labelledby="replenishment-heading">
      <header className="rp-header">
        <div><h1 id="replenishment-heading">Replenishment</h1><p>Plan restocking, review low-stock products and manage replenishment requests.</p></div>
        <div className="rp-header-actions">
          <Button type="button" variant="outline" onClick={exportCsv} disabled={loading || filtered.length === 0}>⇩ Export</Button>
          <Button type="button" onClick={() => void refresh()} disabled={loading || busyId !== null} isLoading={loading}>↻ Refresh</Button>
        </div>
      </header>
      {error && <div className="rp-alert" role="alert"><span>{error}</span><Button type="button" size="sm" variant="outline" onClick={() => void refresh()} disabled={loading}>Retry</Button></div>}
      {success && <p className="rp-success" role="status">{success}</p>}

      <div className="rp-kpis">
        <Kpi icon="▣" tone="blue" label="Products to replenish" value={loading ? '—' : fmt.format(suggestions.length)} detail="Need restocking" />
        <Kpi icon="↗" tone="violet" label="Suggested units" value={loading ? '—' : fmt.format(suggestedUnits)} detail="Based on current stock suggestions" />
        <Kpi icon="!" tone="red" label="Critical stock items" value={loading ? '—' : fmt.format(critical)} detail="At or below half the reorder level" />
        <Kpi icon="◷" tone="amber" label="Pending requests" value={loading ? '—' : fmt.format(pending)} detail="Awaiting follow-up" />
      </div>

      <div className="rp-overview">
        <section className="rp-panel rp-priority">
          <PanelTitle title="Restock priority" subtitle="Products ranked by current stock coverage" />
          {loading ? <p className="rp-muted">Calculating priorities…</p> : suggestions.length === 0 ? <p className="rp-muted">No products currently need replenishment.</p> : <>
            <div className="rp-priority-bar">
              <i className="rp-critical" style={{ width: `${critical / suggestions.length * 100}%` }} />
              <i className="rp-high" style={{ width: `${high / suggestions.length * 100}%` }} />
              <i className="rp-normal" style={{ width: `${normal / suggestions.length * 100}%` }} />
            </div>
            <PriorityRow tone="critical" label="Critical" value={critical} total={suggestions.length} />
            <PriorityRow tone="high" label="High" value={high} total={suggestions.length} />
            <PriorityRow tone="normal" label="Normal" value={normal} total={suggestions.length} />
          </>}
        </section>
        <section className="rp-panel rp-request-overview">
          <PanelTitle title="Request overview" subtitle="Existing replenishment requests" />
          <div className="rp-request-stats"><div><span>Pending requests</span><strong>{loading ? '—' : pending}</strong></div><div><span>Total requests</span><strong>{loading ? '—' : requests.length}</strong></div></div>
          <p className="rp-note">Create requests from recommendations, then edit or remove them below.</p>
        </section>
      </div>

      <section className="rp-panel rp-table-panel">
        <div className="rp-table-head">
          <div><h2>Restock recommendations</h2><p>Review suggested quantities and create replenishment requests.</p></div>
          <div className="rp-tools">
            <label className="rp-search"><span>⌕</span><input aria-label="Search product or SKU" placeholder="Search product or SKU" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></label>
            <select aria-label="Filter priority" value={priorityFilter} onChange={(e) => { setPriorityFilter(e.target.value as 'all' | Priority); setPage(1); }}>
              <option value="all">All priorities</option><option value="Critical">Critical</option><option value="High">High</option><option value="Normal">Normal</option>
            </select>
          </div>
        </div>
        <div className="rp-table-wrap">
          <table className="rp-table">
            <thead><tr><th>Product / SKU</th><th>On hand</th><th>Reorder level</th><th>Suggested qty</th><th>Priority</th><th>Request</th><th>Action</th></tr></thead>
            <tbody>{visible.map((item) => <tr key={item.productId}>
              <td><strong>{item.productName}</strong><small>{item.sku}</small></td>
              <td>{fmt.format(item.availableQuantity)}</td><td>{fmt.format(item.reorderLevel)}</td>
              <td className="rp-qty">{fmt.format(item.suggestedQuantity)}</td>
              <td><span className={`rp-priority-pill rp-pill-${item.priority.toLowerCase()}`}>{item.priority}</span></td>
              <td><span className={item.pending ? 'rp-request-pending' : 'rp-request-none'}>{item.pending ? 'Request pending' : 'Not requested'}</span></td>
              <td><Button type="button" size="sm" variant="outline" disabled={item.pending || busyId !== null} isLoading={busyId === item.productId} onClick={() => void createRequest(item)}>{item.pending ? 'Pending' : 'Create request'}</Button></td>
            </tr>)}</tbody>
          </table>
          {loading && <p className="rp-empty">Loading stock recommendations…</p>}
          {!loading && visible.length === 0 && <div className="rp-empty"><strong>{suggestions.length ? 'No matching recommendations' : 'All clear for now'}</strong><p>{suggestions.length ? 'Try changing your search or priority filter.' : 'No products are currently at or below their reorder level.'}</p></div>}
        </div>
        {!loading && filtered.length > 0 && <div className="rp-pagination"><span>Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filtered.length)} of {filtered.length} recommended products</span><div><button type="button" disabled={safePage <= 1} aria-label="Previous page" onClick={() => setPage((v) => Math.max(1, v - 1))}>‹</button><span>{safePage} / {totalPages}</span><button type="button" disabled={safePage >= totalPages} aria-label="Next page" onClick={() => setPage((v) => Math.min(totalPages, v + 1))}>›</button></div></div>}
      </section>

      <section className="rp-panel rp-requests-panel">
        <div className="rp-table-head"><div><h2>Replenishment requests</h2><p>Manage requests already recorded for this organization.</p></div><span className="rp-count">{requests.length} total</span></div>
        {loading ? <p className="rp-empty">Loading requests…</p> : requests.length === 0 ? <div className="rp-empty"><strong>No replenishment requests yet</strong><p>Create a request from one of the recommendations above.</p></div> : requests.map((request) => {
          const product = suggestions.find((item) => item.productId === request.productId);
          return <article className="rp-request-row" key={request.id}>
            <div className="rp-request-info"><div><strong>{product?.productName ?? 'Product'}</strong><span className={`rp-status rp-status-${request.status}`}>{request.status}</span></div><p>{fmt.format(request.recommendedQuantity)} units recommended</p>{request.reason && <small>{request.reason}</small>}</div>
            <div className="rp-actions"><Button type="button" size="sm" variant="outline" disabled={busyId !== null} onClick={() => beginEdit(request)}>Edit</Button><Button type="button" size="sm" variant="danger" disabled={busyId !== null} isLoading={busyId === request.id} onClick={() => void removeRequest(request)}>Delete</Button></div>
            {editing?.id === request.id && <form className="rp-edit-form" onSubmit={(e) => void saveEdit(e)}>
              <label>Recommended quantity<input type="number" min="1" step="1" required value={quantity} onChange={(e) => setQuantity(e.target.value)} /></label>
              <label>Reason<textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
              <div className="rp-actions"><Button type="submit" size="sm" disabled={busyId !== null} isLoading={busyId === request.id}>Save changes</Button><Button type="button" size="sm" variant="ghost" disabled={busyId !== null} onClick={() => setEditing(null)}>Cancel</Button></div>
            </form>}
          </article>;
        })}
      </section>
    </section>
  );
}

function Kpi({ icon, tone, label, value, detail }: { icon: string; tone: string; label: string; value: string; detail: string }) {
  return <article className="rp-kpi"><span className={`rp-kpi-icon rp-${tone}`}>{icon}</span><div><small>{label}</small><strong>{value}</strong><p>{detail}</p></div></article>;
}
function PanelTitle({ title, subtitle }: { title: string; subtitle: string }) {
  return <div className="rp-panel-title"><h2>{title}</h2><p>{subtitle}</p></div>;
}
function PriorityRow({ tone, label, value, total }: { tone: string; label: string; value: number; total: number }) {
  return <div className="rp-priority-row"><i className={`rp-dot rp-dot-${tone}`} /><span>{label}</span><small>{value} products</small><strong>{Math.round(value / total * 100)}%</strong></div>;
}
