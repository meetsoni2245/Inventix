import { useEffect, useRef, useState } from 'react';
import './insights-redesign.css';
import { ApiError, tenantApiFetch } from '../../lib/api';
import { getProducts } from '../../services/api/products';
import { useOrganization } from '../../features/organization/OrganizationContext';
import {
  getOrganizationContextMessage,
  canLoadTenantDashboard,
} from '../../features/organization/selection';
import {
  getVisibleOrganizationProductsState,
  isCurrentInsightsRequest,
  requestOrganizationProducts,
  type OrganizationProductsState,
} from './insights-state';
import {
  formatMetric,
  getReorderQuantityColor,
  getPeriodClassificationLabel,
  getStockoutSummaryState,
  getUrgencyPresentation,
  formatHeuristicScore,
  HEURISTIC_SCORE_EXPLANATION,
  isForecastDemandUnavailable,
  isRecommendationDemandUnavailable,
  isReorderQuantityUnavailable,
  isUnmetDemandUnavailable,
} from './insights-presentation';

interface Product {
  id: string;
  name: string;
  sku: string;
}

type InsightKind = 'forecast' | 'stockout' | 'replenishment';

interface DailyPrediction {
  date: string;
  predictedQuantity: number;
  predictedQuantityFloat: number;
}

interface EvaluationMetrics {
  mae: number;
  rmse: number;
  wape: number | null;
  holdoutDays: number;
  evaluatedDateCount: number;
  notes?: string[];
}

interface ModelEvaluation {
  status: 'evaluated' | 'insufficient_history' | 'no_holdout_observations';
  evaluated: boolean;
  reason: string | null;
  holdoutStartDate: string | null;
  holdoutEndDate: string | null;
  modelMetrics: EvaluationMetrics | null;
  baselineMetrics: EvaluationMetrics | null;
  betterModel: string | null;
  maeImprovement: number | null;
}

interface ProductForecastItem {
  productId: string;
  status: 'ready' | 'limited_history' | 'intermittent_demand' | 'insufficient_history';
  modelName: string;
  baselineModelName: string;
  forecastHorizonDays: number;
  windowDays: number;
  missingDatePolicy: string;
  missingDatesCount: number;
  firstObservedDate: string | null;
  lastObservedDate: string | null;
  predictions: DailyPrediction[];
  evaluation: ModelEvaluation | null;
  notes: string[];
}

interface DemandForecastResponse {
  timezone: string;
  dateGrain: string;
  productCount: number;
  forecastHorizonDays: number;
  windowDays: number;
  missingDatePolicy: string;
  forecasts: ProductForecastItem[];
  notes?: string[];
}

interface StockoutPeriod {
  startDate: string;
  endDate: string;
  durationDays: number;
  classification: 'confirmed_stockout' | 'suspected_stockout' | 'unlikely_stockout' | 'unknown';
  confidence: number;
  evidence: string[];
  estimatedUnmetDemand: number | null;
}

interface ProductStockoutItem {
  productId: string;
  analyzedSpanDays: number;
  totalSalesGapDays: number;
  confirmedStockoutDays: number;
  suspectedStockoutDays: number;
  totalEstimatedUnmetDemand: number;
  periods: StockoutPeriod[];
  limitations: string[];
}

interface StockoutResponse {
  timezone: string;
  dateGrain: string;
  productCount: number;
  analyzedEventCount: number;
  products: ProductStockoutItem[];
  notes?: string[];
}

interface StockoutAwareForecastItem {
  productId: string;
  status: string;
  baselineDailyRate: number;
  stockoutAdjustedDailyRate: number;
  stockoutDaysCensored: number;
  totalEstimatedUnmetDemand: number;
  forecastHorizonDays: number;
  predictions: DailyPrediction[];
  identifiedStockoutPeriods: StockoutPeriod[];
  notes: string[];
}

interface ReplenishmentRecommendationItem {
  productId: string;
  urgency: 'critical' | 'reorder_needed' | 'adequate' | 'surplus' | 'insufficient_data';
  recommendedQuantity: number;
  estimatedDailyDemand: number;
  forecastPeriodDemand: number;
  planningHorizonDays: number;
  leadTimeDays: number;
  currentAvailableStock: number | null;
  reorderLevel: number | null;
  safetyStock: number;
  reason: string;
  stockoutAdjustmentNote: string | null;
  limitations: string[];
}

interface ReplenishmentResponse {
  timezone: string;
  dateGrain: string;
  productCount: number;
  planningHorizonDays: number;
  forecasts: StockoutAwareForecastItem[];
  recommendations: ReplenishmentRecommendationItem[];
  notes?: string[];
}


function NotesCard({
  title,
  notes,
}: {
  title: string;
  notes?: string[];
}) {
  if (!notes?.length) return null;

  return (
    <div className="notes-card">
      <h4>{title}</h4>
      <ul className="notes-list">
        {notes.map((note, index) => (
          <li key={index}>{note}</li>
        ))}
      </ul>
    </div>
  );
}


function emptyMessage(kind: InsightKind, result: Record<string, unknown> | null): string | null {
  if (!result) return null;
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

function formatPredictionDate(dateStr: string): { weekday: string; formattedDate: string } {
  try {
    const [y, m, d] = dateStr.split('-').map(Number);
    if (!y || !m || !d) return { weekday: '', formattedDate: dateStr };
    const date = new Date(Date.UTC(y, m - 1, d));
    const weekday = date.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
    const formattedDate = date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
    return { weekday, formattedDate };
  } catch {
    return { weekday: '', formattedDate: dateStr };
  }
}

function getUrgencyBadge(urgency: string) {
  switch (urgency) {
    case 'critical':
      return <span className="badge badge-red">Critical Reorder</span>;
    case 'reorder_needed':
      return <span className="badge badge-amber">Reorder Needed</span>;
    case 'adequate':
      return <span className="badge badge-green">Stock Adequate</span>;
    case 'surplus':
      return <span className="badge badge-blue">Stock Surplus</span>;
    case 'insufficient_data':
      return <span className="badge badge-gray">Insufficient Evidence</span>;
    default:
      return <span className="badge badge-gray">Status Unavailable</span>;
  }
}

function getStatusBadge(status: string) {
  switch (status) {
    case 'ready':
      return <span className="badge badge-green">Ready</span>;
    case 'limited_history':
      return <span className="badge badge-amber">Limited History</span>;
    case 'insufficient_history':
      return <span className="badge badge-red">Insufficient History</span>;
    case 'intermittent_demand':
      return <span className="badge badge-blue">Intermittent</span>;
    default:
      return <span className="badge badge-gray">{status}</span>;
  }
}

export function InsightsPage() {
  const {
    selectedOrganization,
    status: organizationStatus,
    refreshOrganizations,
  } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;
  const [productsState, setProductsState] =
    useState<OrganizationProductsState<Product> | null>(null);
  const [productId, setProductId] = useState('');
  const [kind, setKind] = useState<InsightKind>('forecast');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{
    organizationId: string;
    productId: string;
    message: string;
  } | null>(null);
  const [analysis, setAnalysis] = useState<{
    organizationId: string;
    productId: string;
    kind: InsightKind;
    result: Record<string, unknown>;
  } | null>(null);
  const [productLoadAttempt, setProductLoadAttempt] = useState(0);
  const productRequestIdRef = useRef(0);
  const analysisRequestIdRef = useRef(0);
  const refreshedOrganizationIdRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const requestId = ++productRequestIdRef.current;
    analysisRequestIdRef.current += 1;
    setAnalysis(null);
    setError(null);
    setLoading(false);

    const request = requestOrganizationProducts(
      organizationStatus,
      organizationId,
      getProducts,
    );
    if (!request || !organizationId) {
      setProductsState(null);
      return () => {
        cancelled = true;
        if (isCurrentInsightsRequest(requestId, productRequestIdRef.current)) {
          productRequestIdRef.current += 1;
        }
      };
    }
    const requestedOrganizationId = organizationId;

    setProductsState({
      organizationId: requestedOrganizationId,
      products: [],
      isLoading: true,
      error: null,
    });
    request
      .then((items) => {
        if (
          cancelled ||
          !isCurrentInsightsRequest(requestId, productRequestIdRef.current)
        ) return;
        setProductsState({
          organizationId: requestedOrganizationId,
          products: items,
          isLoading: false,
          error: null,
        });
        setProductId((currentProductId) =>
          items.some((item) => item.id === currentProductId)
            ? currentProductId
            : items[0]?.id ?? '',
        );
      })
      .catch((err) => {
        if (
          cancelled ||
          !isCurrentInsightsRequest(requestId, productRequestIdRef.current)
        ) return;
        const unauthorized =
          err instanceof ApiError && err.status === 401;
        const organizationMissing =
          err instanceof ApiError &&
          err.status === 404 &&
          err.message === 'Organization not found';
        setProductsState({
          organizationId: requestedOrganizationId,
          products: [],
          isLoading: false,
          error: unauthorized
            ? 'Your session is no longer authorized. Sign in again to continue.'
            : err instanceof Error
              ? err.message
              : 'Products could not be loaded.',
        });
        if (
          (unauthorized || organizationMissing) &&
          refreshedOrganizationIdRef.current !== requestedOrganizationId
        ) {
          refreshedOrganizationIdRef.current = requestedOrganizationId;
          void refreshOrganizations();
        }
      });
    return () => {
      cancelled = true;
      if (isCurrentInsightsRequest(requestId, productRequestIdRef.current)) {
        productRequestIdRef.current += 1;
      }
    };
  }, [organizationId, organizationStatus, productLoadAttempt, refreshOrganizations]);

  const visibleProductsState = getVisibleOrganizationProductsState(
    productsState,
    organizationStatus,
    organizationId,
  );
  const products = visibleProductsState?.products ?? [];
  const loadingProducts =
    canLoadTenantDashboard(organizationStatus, organizationId) &&
    (!visibleProductsState || visibleProductsState.isLoading);
  const organizationMessage = getOrganizationContextMessage(organizationStatus);
  const productSelectionAvailable =
    visibleProductsState !== null &&
    !visibleProductsState.isLoading &&
    visibleProductsState.error === null &&
    products.some((product) => product.id === productId);
  const visibleAnalysis =
    canLoadTenantDashboard(organizationStatus, organizationId) &&
      analysis?.organizationId === organizationId &&
      analysis.productId === productId
      ? analysis
      : null;
  const visibleError =
    canLoadTenantDashboard(organizationStatus, organizationId) &&
      error?.organizationId === organizationId &&
      error.productId === productId
      ? error.message
      : null;

  async function runInsight() {
    if (!organizationId || !productSelectionAvailable) {
      return;
    }

    const requestId = ++analysisRequestIdRef.current;
    const requestedOrganizationId = organizationId;
    const requestedProductId = productId;
    const requestedKind = kind;
    setLoading(true);
    setError(null);
    setAnalysis(null);

    try {
      const data = await tenantApiFetch<Record<string, unknown>>(
        `/api/ai/${requestedKind}/${encodeURIComponent(requestedProductId)}`,
        requestedOrganizationId,
        {
          method: 'POST',
          body: JSON.stringify({}),
        },
      );
      if (!isCurrentInsightsRequest(requestId, analysisRequestIdRef.current)) return;
      setAnalysis({
        organizationId: requestedOrganizationId,
        productId: requestedProductId,
        kind: requestedKind,
        result: data,
      });
    } catch (err) {
      if (!isCurrentInsightsRequest(requestId, analysisRequestIdRef.current)) return;
      setError({
        organizationId: requestedOrganizationId,
        productId: requestedProductId,
        message:
          err instanceof ApiError && err.status === 503
            ? 'AI analysis is not enabled for this workspace yet.'
            : err instanceof ApiError && err.status === 502
              ? 'AI service is unavailable. Insights cannot be generated until it is running.'
              : err instanceof Error
                ? err.message
                : 'Request failed',
      });
    } finally {
      if (isCurrentInsightsRequest(requestId, analysisRequestIdRef.current)) {
        setLoading(false);
      }
    }
  }

  const selectedProduct = products.find((p) => p.id === productId);
  const result = visibleAnalysis?.result ?? null;
  const activeKind = visibleAnalysis?.kind ?? null;
  const empty = activeKind && result ? emptyMessage(activeKind, result) : null;

  return (
    <main className="inventix-insights" aria-labelledby="insights-heading">
      <header className="insights-hero">
        <div>
          <span className="insights-eyebrow">INVENTIX INTELLIGENCE</span>
          <h1 id="insights-heading"><span className="insights-spark">✦</span> AI Insights</h1>
          <p>Smart insights to understand demand, stock risk and replenishment needs.</p>
        </div>
        <span className={`insights-hero-status ${loading ? 'is-loading' : result ? 'is-ready' : ''}`}>
          {loading ? 'Analysis running' : result ? 'Analysis available' : 'Ready to analyze'}
        </span>
      </header>

      <section className="insights-metrics" aria-label="Insight overview">
        <article className="insight-metric">
          <span className="insight-metric-icon metric-blue">▥</span>
          <div><small>Products in catalogue</small><strong>{loadingProducts ? '—' : products.length}</strong><p>Available in this workspace</p></div>
        </article>
        <article className="insight-metric">
          <span className="insight-metric-icon metric-violet">◇</span>
          <div><small>Selected product</small><strong className="metric-product">{selectedProduct?.name ?? 'Not selected'}</strong><p>{selectedProduct?.sku ?? 'Choose a catalogue product'}</p></div>
        </article>
        <article className="insight-metric">
          <span className="insight-metric-icon metric-green">◷</span>
          <div><small>Analysis status</small><strong className="metric-product">{loading ? 'Running' : result ? 'Completed' : 'Not run'}</strong><p>{activeKind ? `${activeKind} analysis` : 'No analysis requested'}</p></div>
        </article>
        <article className="insight-metric">
          <span className="insight-metric-icon metric-amber">✧</span>
          <div><small>Analysis result</small><strong className="metric-product">{result ? (empty ? 'Limited data' : 'Available') : 'Awaiting data'}</strong><p>Based on the latest AI response</p></div>
        </article>
      </section>

      <section className="insights-command-panel">
        <div className="insights-command-copy">
          <span className="insights-command-kicker">AI DECISION SUPPORT</span>
          <h2>{loading ? 'Analyzing your product data' : result ? 'Your latest analysis is ready' : 'Turn product data into useful decisions'}</h2>
          <p>Run demand forecasting, stockout detection or replenishment analysis for a product.</p>
        </div>
        <div className="insights-controls insights-controls-redesign">
          <div className="control-group">
            <label htmlFor="product">Product</label>
            <select id="product" value={productId} disabled={loading || loadingProducts || products.length === 0}
              onChange={(event) => { setProductId(event.target.value); setAnalysis(null); setError(null); }}>
              {products.map((product) => <option key={product.id} value={product.id}>{product.name} ({product.sku})</option>)}
            </select>
          </div>
          <div className="control-group">
            <label htmlFor="kind">Insight type</label>
            <select id="kind" value={kind} disabled={loading}
              onChange={(event) => { setKind(event.target.value as InsightKind); setAnalysis(null); setError(null); }}>
              <option value="forecast">Demand forecast</option>
              <option value="stockout">Stockout analysis</option>
              <option value="replenishment">Replenishment recommendation</option>
            </select>
          </div>
          <button type="button" className="btn-primary insights-run-button" onClick={runInsight}
            disabled={loading || !canLoadTenantDashboard(organizationStatus, organizationId) || !productSelectionAvailable}>
            {loading ? <><span className="spinner" /> Analyzing…</> : '✦ Run analysis'}
          </button>
        </div>
      </section>

      <div className="insights-advisory">
        <span>ⓘ</span>
        <div><strong>Advisory decision support</strong><p>Predictions and recommendations do not change inventory or automatically create purchase orders. Review the evidence before acting.</p></div>
      </div>

      {organizationMessage ? (
        <div className="insights-message" role={organizationStatus === 'unauthorized' ? 'alert' : 'status'}>{organizationMessage}</div>
      ) : loadingProducts ? (
        <div className="insights-message" role="status">Loading catalogue products…</div>
      ) : visibleProductsState?.error ? (
        <div className="insights-message is-error" role="alert">
          <p>{visibleProductsState.error}</p>
          <button type="button" className="btn-secondary" onClick={() => setProductLoadAttempt((attempt) => attempt + 1)}>Retry</button>
        </div>
      ) : products.length === 0 ? (
        <div className="insights-message">No products are available for this organization.</div>
      ) : null}

      {visibleError ? <p className="error insights-error" role="alert">{visibleError}</p> : null}
      {loading ? (
        <div className="insights-computing" role="status">
          <span className="spinner" />
          <div><strong>Computing intelligence</strong><p>Querying the ledger and AI service for {selectedProduct?.name ?? 'the selected product'}…</p></div>
        </div>
      ) : null}
      {!loading && result && empty ? <div className="insights-empty-result"><strong>Insufficient data available</strong><p>{empty}</p></div> : null}
      {!loading && result && !empty && activeKind === 'forecast' ? <ForecastSection data={result as unknown as DemandForecastResponse} product={selectedProduct} /> : null}
      {!loading && result && !empty && activeKind === 'stockout' ? <StockoutSection data={result as unknown as StockoutResponse} product={selectedProduct} /> : null}
      {!loading && result && !empty && activeKind === 'replenishment' ? <ReplenishmentSection data={result as unknown as ReplenishmentResponse} product={selectedProduct} /> : null}

      {result ? (
        <section className="insights-raw-panel">
          <details className="raw-json-details">
            <summary>Inspect raw API response ({activeKind ?? kind})</summary>
            <pre>{JSON.stringify(result, null, 2)}</pre>
          </details>
        </section>
      ) : null}
    </main>
  );
}

function ForecastSection({
  data,
  product,
}: {
  data: DemandForecastResponse;
  product?: Product;
}) {
  const forecast = data.forecasts?.[0];
  if (!forecast) return null;

  const predictions = forecast.predictions ?? [];
  const maxQty = Math.max(...predictions.map((p) => p.predictedQuantity), 1);
  const totalForecasted = predictions.reduce((sum, p) => sum + p.predictedQuantity, 0);
  const avgDailyDemand = predictions.length > 0 ? (totalForecasted / predictions.length).toFixed(1) : '0';

  return (
    <div>
      <div className="stat-grid">
        <div className="stat-card highlight">
          <div className="stat-label">Total Forecast ({forecast.forecastHorizonDays} Days)</div>
          <div className="stat-value">{totalForecasted} units</div>
          <div className="stat-subtext">Avg ~{avgDailyDemand} units/day</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Model Selected</div>
          <div className="stat-value" style={{ fontSize: '1.2rem', textTransform: 'capitalize' }}>
            {forecast.modelName.replace(/_/g, ' ')}
          </div>
          <div className="stat-subtext">Baseline: {forecast.baselineModelName.replace(/_/g, ' ')}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">History Status</div>
          <div style={{ marginTop: '0.25rem' }}>{getStatusBadge(forecast.status)}</div>
          <div className="stat-subtext">
            {forecast.firstObservedDate && forecast.lastObservedDate
              ? `${forecast.firstObservedDate} to ${forecast.lastObservedDate}`
              : 'Single observation'}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Missing Date Policy</div>
          <div className="stat-value" style={{ fontSize: '1.2rem' }}>
            {forecast.missingDatePolicy}
          </div>
          <div className="stat-subtext">{forecast.missingDatesCount} missing dates imputed</div>
        </div>
      </div>

      {forecast.evaluation && forecast.evaluation.status === 'insufficient_history' ? (
        <div className="alert-banner alert-warning">
          <div>
            <div className="alert-title">Evaluation Caveat: Insufficient Historical Span</div>
            <div className="alert-body">
              {forecast.evaluation.reason ??
                'Historical span is shorter than the minimum required holdout window (14 days = 7 training + 7 holdout). Accuracy scores (MAE/RMSE/WAPE) are strictly withheld rather than fabricated.'}
            </div>
          </div>
        </div>
      ) : forecast.evaluation?.evaluated ? (
        <div className="alert-banner alert-info">
          <div>
            <div className="alert-title">Holdout Evaluation Metrics</div>
            <div className="alert-body">
              MAE: {forecast.evaluation.modelMetrics?.mae?.toFixed(2) ?? 'N/A'} | RMSE:{' '}
              {forecast.evaluation.modelMetrics?.rmse?.toFixed(2) ?? 'N/A'} | Outperformed Baseline:{' '}
              {forecast.evaluation.betterModel ?? 'tie'}
            </div>
          </div>
        </div>
      ) : null}

      <div className="chart-card">
        <div className="chart-header">
          <div>
            <div className="chart-title">7-Day Projected Daily Demand</div>
            <div className="stat-subtext">
              Product: {product?.name ?? forecast.productId} ({product?.sku ?? ''})
            </div>
          </div>
          <span className="badge badge-blue">Timezone: {data.timezone}</span>
        </div>

        {predictions.length === 0 ? (
          <p className="muted">No daily prediction points returned for this product.</p>
        ) : (
          <div className="chart-bars-wrap">
            {predictions.map((p) => {
              const { weekday, formattedDate } = formatPredictionDate(p.date);
              const heightPercent = Math.max((p.predictedQuantity / maxQty) * 100, 8);
              return (
                <div key={p.date} className="chart-column">
                  <div className="chart-bar-val">{p.predictedQuantity}</div>
                  <div
                    className="chart-bar"
                    style={{ height: `${heightPercent}%` }}
                    title={`Date: ${p.date}\nPredicted: ${p.predictedQuantity} units\nExact float: ${p.predictedQuantityFloat}`}
                  />
                  <div className="chart-date-label">{formattedDate}</div>
                  <div className="chart-weekday-label">{weekday}</div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {predictions.length > 0 ? (
        <div className="table-responsive">
          <table className="data-table">
            <thead>
              <tr>
                <th>Forecast Date</th>
                <th>Day of Week</th>
                <th>Estimated Demand (Units)</th>
                <th>Continuous Statistical Rate (Float)</th>
              </tr>
            </thead>
            <tbody>
              {predictions.map((p) => {
                const { weekday, formattedDate } = formatPredictionDate(p.date);
                return (
                  <tr key={p.date}>
                    <td>
                      <strong>{p.date}</strong> ({formattedDate})
                    </td>
                    <td>{weekday}</td>
                    <td>
                      <strong>{p.predictedQuantity} units</strong>
                    </td>
                    <td className="muted">{p.predictedQuantityFloat.toFixed(4)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      <NotesCard
        title="Methodology & Stockout Disclosures"
        notes={forecast.notes}
      />
    </div>
  );
}

function StockoutSection({
  data,
  product,
}: {
  data: StockoutResponse;
  product?: Product;
}) {
  const analysis = data.products?.[0];
  if (!analysis) return null;

  const stockoutSummaryState = getStockoutSummaryState(analysis);
  const unknownPeriodCount = analysis.periods.filter(
    (period) => period.classification === 'unknown',
  ).length;
  const unmetDemandUnavailable = isUnmetDemandUnavailable(analysis.limitations);

  return (
    <div>
      <div className="stat-grid">
        <div className={`stat-card ${stockoutSummaryState === 'healthy' ? 'highlight' : ''}`}>
          <div className="stat-label">Stockout Status</div>
          <div style={{ marginTop: '0.25rem' }}>
            {stockoutSummaryState === 'healthy' ? (
              <span className="badge badge-green">Healthy (No Stockouts)</span>
            ) : stockoutSummaryState === 'confirmed' ? (
              <span className="badge badge-red">{analysis.confirmedStockoutDays}d Confirmed Out</span>
            ) : stockoutSummaryState === 'suspected' ? (
              <span className="badge badge-amber">{analysis.suspectedStockoutDays}d Suspected Out</span>
            ) : (
              <span className="badge badge-gray">Unknown — Insufficient Evidence</span>
            )}
          </div>
          <div className="stat-subtext">Product: {product?.sku ?? analysis.productId}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Analyzed Span</div>
          <div className="stat-value">{analysis.analyzedSpanDays} Days</div>
          <div className="stat-subtext">{data.analyzedEventCount} ledger events analyzed</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Sales Gap Days</div>
          <div className="stat-value">{analysis.totalSalesGapDays} Days</div>
          <div className="stat-subtext">Days with zero recorded sales</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Estimated Unmet Demand</div>
          <div className="stat-value">
            {formatMetric(analysis.totalEstimatedUnmetDemand, unmetDemandUnavailable, 'units')}
          </div>
          <div className="stat-subtext">
            {unmetDemandUnavailable ? 'Insufficient evidence to estimate lost sales' : 'Estimated lost sales during stockouts'}
          </div>
        </div>
      </div>

      {stockoutSummaryState === 'healthy' ? (
        <div className="alert-banner alert-success">
          <div>
            <div className="alert-title">No Stockout Periods Detected</div>
            <div className="alert-body">
              Every recorded sales-gap date has a point-in-time snapshot indicating positive
              availability for {product?.name ?? 'this product'}; no unresolved gap dates remain.
            </div>
          </div>
        </div>
      ) : stockoutSummaryState === 'unknown' ? (
        <div className="alert-banner alert-advisory">
          <div>
            <div className="alert-title">Stockout Status Unknown</div>
            <div className="alert-body">
              Available evidence cannot establish whether inventory was available across the analyzed
              period. {unknownPeriodCount > 0 ? `${unknownPeriodCount} period(s) remain unresolved.` : ''}
            </div>
          </div>
        </div>
      ) : (
        <div className="alert-banner alert-warning">
          <div>
            <div className="alert-title">Detected Stockout Periods</div>
            <div className="alert-body">
              Evidence indicates {analysis.confirmedStockoutDays} confirmed and{' '}
              {analysis.suspectedStockoutDays} suspected stockout day(s).
              {unknownPeriodCount > 0 ? ` ${unknownPeriodCount} additional period(s) remain unknown.` : ''}
            </div>
          </div>
        </div>
      )}

      {analysis.periods && analysis.periods.length > 0 ? (
        <div className="card">
          <h3 style={{ margin: '0 0 1rem', fontSize: '1.05rem' }}>Identified Stockout Periods</h3>
          <p className="muted">{HEURISTIC_SCORE_EXPLANATION}</p>
          <div className="table-responsive">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Period (Start - End)</th>
                  <th>Duration</th>
                  <th>Classification</th>
                  <th>Heuristic Score</th>
                  <th>Estimated Unmet Demand</th>
                  <th>Evidence Corroboration</th>
                </tr>
              </thead>
              <tbody>
                {analysis.periods.map((period, index) => (
                  <tr key={index}>
                    <td>
                      <strong>{period.startDate}</strong> to <strong>{period.endDate}</strong>
                    </td>
                    <td>{period.durationDays} day(s)</td>
                    <td>
                      <span
                        className={`badge ${period.classification === 'confirmed_stockout'
                          ? 'badge-red'
                          : period.classification === 'suspected_stockout'
                            ? 'badge-amber'
                            : 'badge-gray'
                          }`}
                      >
                        {getPeriodClassificationLabel(period.classification)}
                      </span>
                    </td>
                    <td>{formatHeuristicScore(period.confidence)}</td>
                    <td>
                      {period.estimatedUnmetDemand != null
                        ? `${period.estimatedUnmetDemand.toFixed(1)} units`
                        : 'N/A'}
                    </td>
                    <td style={{ fontSize: '0.8rem' }}>
                      {period.evidence && period.evidence.length > 0
                        ? period.evidence.join('; ')
                        : 'No additional physical logs'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <NotesCard
        title="Ledger Reconstruction & Architectural Disclosures"
        notes={data.notes}
      />
    </div>
  );
}

function ReplenishmentSection({
  data,
  product,
}: {
  data: ReplenishmentResponse;
  product?: Product;
}) {
  const rec = data.recommendations?.[0];
  const forecast = data.forecasts?.[0];
  if (!rec) return null;

  const forecastDemandUnavailable = isForecastDemandUnavailable(forecast?.status, forecast?.notes);
  const recommendationDemandUnavailable = isRecommendationDemandUnavailable(
    forecast?.status,
    rec.limitations,
  );
  const reorderQuantityUnavailable = isReorderQuantityUnavailable(rec.urgency, rec.limitations);
  const urgencyPresentation = getUrgencyPresentation(rec.urgency);

  return (
    <div>
      <div
        className={`alert-banner ${urgencyPresentation.alertClass}`}
        style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}
      >
        <div>
          <div className="alert-title" style={{ fontSize: '1.05rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span>Replenishment Status:</span>
            {getUrgencyBadge(rec.urgency)}
          </div>
          <div className="alert-body" style={{ marginTop: '0.25rem' }}>
            {rec.reason}
          </div>
        </div>
        <div style={{ textAlign: 'right', minWidth: '160px' }}>
          <div style={{ fontSize: '0.75rem', textTransform: 'uppercase', fontWeight: 600, color: '#6b7280' }}>
            Suggested Order
          </div>
          <div
            style={{
              fontSize: '1.75rem',
              fontWeight: 800,
              color: getReorderQuantityColor(rec.urgency, reorderQuantityUnavailable),
            }}
          >
            {formatMetric(rec.recommendedQuantity, reorderQuantityUnavailable, 'units')}
          </div>
        </div>
      </div>

      <div className="stat-grid">
        <div className="stat-card highlight">
          <div className="stat-label">Available On-Hand Stock</div>
          <div className="stat-value">
            {rec.currentAvailableStock != null ? `${rec.currentAvailableStock} units` : 'Not provided'}
          </div>
          <div className="stat-subtext">Net inventory (quantity minus reserved)</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Reorder Level Threshold</div>
          <div className="stat-value">
            {rec.reorderLevel != null ? `${rec.reorderLevel} units` : 'N/A'}
          </div>
          <div className="stat-subtext">Configured catalog reorder point</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Safety Stock Buffer</div>
          <div className="stat-value">
            {formatMetric(rec.safetyStock, recommendationDemandUnavailable, 'units')}
          </div>
          <div className="stat-subtext">
            Configured safety-stock days × supported daily demand rate
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Estimated Daily Demand</div>
          <div className="stat-value">
            {formatMetric(rec.estimatedDailyDemand, recommendationDemandUnavailable, '/day', 1)}
          </div>
          <div className="stat-subtext">Calendar-day demand when supported by evidence</div>
        </div>
      </div>

      <div className="card">
        <h3 style={{ margin: '0 0 1rem', fontSize: '1.05rem' }}>Planning Parameters & Horizon</h3>
        <div className="table-responsive">
          <table className="data-table">
            <thead>
              <tr>
                <th>Product SKU</th>
                <th>Planning Horizon</th>
                <th>Supplier Lead Time</th>
                <th>Horizon Gross Demand</th>
                <th>Stockout Adjustment</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <strong>{product?.sku ?? rec.productId}</strong>
                  <br />
                  <span className="muted">{product?.name ?? ''}</span>
                </td>
                <td>{rec.planningHorizonDays} Days</td>
                <td>{rec.leadTimeDays} Days</td>
                <td>
                  {formatMetric(rec.forecastPeriodDemand, recommendationDemandUnavailable, 'units', 1)}
                </td>
                <td>
                  {rec.stockoutAdjustmentNote ?? (
                    <span className="muted">No stockout censoring needed</span>
                  )}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {forecast ? (
        <div className="card">
          <h3 style={{ margin: '0 0 0.5rem', fontSize: '1.05rem' }}>Stockout-Aware Demand Baseline</h3>
          <p className="muted" style={{ margin: '0 0 1rem', fontSize: '0.85rem' }}>
            Historical sales were examined to prevent artificially underestimating customer demand due
            to stock exhaustion.
          </p>
          <div className="stat-grid" style={{ marginBottom: 0 }}>
            <div className="stat-card">
              <div className="stat-label">Observed Baseline Rate</div>
              <div className="stat-value">
                {formatMetric(forecast.baselineDailyRate, forecastDemandUnavailable, '/day', 1)}
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Stockout-Adjusted Rate</div>
              <div className="stat-value">
                {formatMetric(forecast.stockoutAdjustedDailyRate, forecastDemandUnavailable, '/day', 1)}
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Stockout Days Censored</div>
              <div className="stat-value">{forecast.stockoutDaysCensored} Days</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Unmet Demand Estimated</div>
              <div className="stat-value">
                {formatMetric(forecast.totalEstimatedUnmetDemand, forecastDemandUnavailable, 'units')}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <NotesCard
        title="Advisory Policies & Planning Notices"
        notes={data.notes}
      />
    </div>
  );
}

export default InsightsPage;
