import { useEffect, useState } from 'react';
import { ApiError, apiFetch } from '../../lib/api';

interface Product {
  id: string;
  name: string;
  sku: string;
}

type InsightKind = 'forecast' | 'stockout' | 'replenishment';

function emptyMessage(kind: InsightKind, result: Record<string, unknown> | null): string | null {
  if (!result) {
    return null;
  }
  const count = Number(result.productCount ?? 0);
  if (count === 0) {
    return 'No sales history is available for this product, so the AI service returned an empty result.';
  }
  if (kind === 'forecast') {
    const forecasts = (result.forecasts as Array<{ predictions?: unknown[] }>) ?? [];
    if (forecasts.every((item) => !item.predictions?.length)) {
      return 'Forecast generated, but there is not enough history for daily predictions.';
    }
  }
  if (kind === 'replenishment') {
    const recs = (result.recommendations as unknown[]) ?? [];
    if (recs.length === 0) {
      return 'No replenishment recommendation was produced for this product.';
    }
  }
  return null;
}

export function InsightsPage() {
  const [products, setProducts] = useState<Product[]>([]);
  const [productId, setProductId] = useState('');
  const [kind, setKind] = useState<InsightKind>('forecast');
  const [loading, setLoading] = useState(false);
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch<Product[]>('/api/products')
      .then((items) => {
        if (cancelled) return;
        setProducts(items);
        if (items[0]) setProductId(items[0].id);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load products');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingProducts(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function runInsight() {
    if (!productId) {
      setError('Select a product first.');
      return;
    }

    setLoading(true);
    setError(null);
    setResult(null);

    try {
      const data = await apiFetch<Record<string, unknown>>(`/api/ai/${kind}/${productId}`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setResult(data);
    } catch (err) {
      if (err instanceof ApiError && err.status === 502) {
        setError('AI service is unavailable. Insights cannot be generated until it is running.');
      } else {
        setError(err instanceof Error ? err.message : 'Request failed');
      }
    } finally {
      setLoading(false);
    }
  }

  const empty = emptyMessage(kind, result);

  return (
    <div>
      <div className="card">
        <h1>AI Insights</h1>
        <p className="muted">
          Demand forecasts, stockout analysis, and replenishment suggestions are advisory. They do
          not change inventory or create purchase orders.
        </p>
        {loadingProducts ? <p>Loading products…</p> : null}
        {!loadingProducts && products.length === 0 ? (
          <p className="muted">No products found. Add a product before requesting insights.</p>
        ) : (
          <>
            <label htmlFor="product">Product</label>
            <select
              id="product"
              value={productId}
              onChange={(event) => setProductId(event.target.value)}
            >
              {products.map((product) => (
                <option key={product.id} value={product.id}>
                  {product.name} ({product.sku})
                </option>
              ))}
            </select>
            <label htmlFor="kind">Insight</label>
            <select
              id="kind"
              value={kind}
              onChange={(event) => setKind(event.target.value as InsightKind)}
            >
              <option value="forecast">Demand forecast</option>
              <option value="stockout">Stockout analysis</option>
              <option value="replenishment">Replenishment recommendation</option>
            </select>
            <button type="button" onClick={runInsight} disabled={loading || !productId}>
              {loading ? 'Analyzing…' : 'Run analysis'}
            </button>
          </>
        )}
        {error ? <p className="error">{error}</p> : null}
      </div>
      {result ? (
        <div className="card">
          {empty ? <p className="muted">{empty}</p> : null}
          <pre>{JSON.stringify(result, null, 2)}</pre>
        </div>
      ) : null}
    </div>
  );
}

export default InsightsPage;
