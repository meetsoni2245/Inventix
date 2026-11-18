import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatMetric,
  formatHeuristicScore,
  getReorderQuantityColor,
  getPeriodClassificationLabel,
  getStockoutSummaryState,
  getUrgencyPresentation,
  HEURISTIC_SCORE_EXPLANATION,
  isForecastDemandUnavailable,
  isRecommendationDemandUnavailable,
  isReorderQuantityUnavailable,
  isUnmetDemandUnavailable,
} from '../src/pages/insights/insights-presentation';

test('unmet demand with an explicit backend limitation is unavailable', () => {
  const limitation =
    'Calendar-day demand rates cannot be established without explicit completeness evidence; period unmet-demand estimates are unavailable and the aggregate zero is a compatibility placeholder.';

  assert.equal(isUnmetDemandUnavailable([limitation]), true);
  assert.equal(formatMetric(0, true, 'units'), 'Unavailable');
});

test('supported zero unmet demand remains visible', () => {
  assert.equal(isUnmetDemandUnavailable([]), false);
  assert.equal(formatMetric(0, false, 'units'), '0 units');
});

test('insufficient history hides replenishment demand placeholders', () => {
  assert.equal(isForecastDemandUnavailable('insufficient_history'), true);
  assert.equal(
    isRecommendationDemandUnavailable('insufficient_history', []),
    true,
  );
  assert.equal(formatMetric(0, true, '/day', 1), 'Unavailable');
  assert.equal(formatMetric(0, true, 'units', 1), 'Unavailable');
  assert.equal(formatMetric(0, true, 'units'), 'Unavailable');
});

test('explicit demand limitations hide estimates but freshness alone does not', () => {
  assert.equal(
    isRecommendationDemandUnavailable('ready', [
      'Calendar-day demand is unavailable; forecast-period demand and safety stock were not estimated.',
    ]),
    true,
  );
  assert.equal(
    isRecommendationDemandUnavailable('ready', [
      'Inventory snapshot freshness cannot be verified from the supplied request data.',
    ]),
    false,
  );
});

test('insufficient data hides the net order quantity, not a supported daily rate', () => {
  assert.equal(isReorderQuantityUnavailable('insufficient_data'), true);
  assert.equal(isRecommendationDemandUnavailable('ready', []), false);
  assert.equal(formatMetric(0, false, 'units'), '0 units');
});

test('documented urgency states retain explicit alert styling', () => {
  assert.equal(getUrgencyPresentation('critical').alertClass, 'alert-warning');
  assert.equal(getUrgencyPresentation('reorder_needed').alertClass, 'alert-warning');
  assert.equal(getUrgencyPresentation('adequate').alertClass, 'alert-success');
  assert.equal(getUrgencyPresentation('surplus').alertClass, 'alert-info');
  assert.equal(getUrgencyPresentation('insufficient_data').alertClass, 'alert-advisory');
});

test('unknown urgency is neutral rather than success', () => {
  assert.equal(getUrgencyPresentation('unexpected').alertClass, 'alert-advisory');
  assert.equal(isReorderQuantityUnavailable('unexpected'), true);
  assert.equal(getReorderQuantityColor('unexpected', true), '#6b7280');
});

test('missing or unknown forecast status cannot validate numeric demand', () => {
  assert.equal(isForecastDemandUnavailable(undefined), true);
  assert.equal(isForecastDemandUnavailable('unexpected'), true);
});

const stockoutSummary = {
  analyzedSpanDays: 5,
  totalSalesGapDays: 2,
  confirmedStockoutDays: 0,
  suspectedStockoutDays: 0,
  periods: [{ classification: 'unknown', durationDays: 2, startDate: '2026-01-02', endDate: '2026-01-03' }],
  limitations: [],
};

test('zero confirmed and suspected counts with unknown periods remain unknown', () => {
  assert.equal(getStockoutSummaryState(stockoutSummary), 'unknown');
  assert.equal(getPeriodClassificationLabel(stockoutSummary.periods[0].classification), 'Unknown');
});

test('conflicting snapshot evidence cannot yield healthy status', () => {
  assert.equal(
    getStockoutSummaryState({
      ...stockoutSummary,
      periods: [{ classification: 'unknown', durationDays: 1, startDate: '2026-01-02', endDate: '2026-01-02' }],
      totalSalesGapDays: 1,
      limitations: ['Conflicting inventory snapshots exist for this date; availability is unknown.'],
    }),
    'unknown',
  );
});

test('fully covered positive-snapshot gap dates support the healthy state', () => {
  const positiveSnapshotSummary = {
    ...stockoutSummary,
    periods: [
      { classification: 'unlikely_stockout', durationDays: 1, startDate: '2026-01-02', endDate: '2026-01-02' },
      { classification: 'unlikely_stockout', durationDays: 1, startDate: '2026-01-03', endDate: '2026-01-03' },
    ],
  };
  assert.equal(getStockoutSummaryState(positiveSnapshotSummary), 'healthy');
  assert.equal(
    getPeriodClassificationLabel(positiveSnapshotSummary.periods[0].classification),
    'Unlikely Stockout',
  );
});

test('unresolved no-history evidence and incomplete coverage remain unknown', () => {
  assert.equal(
    getStockoutSummaryState({
      ...stockoutSummary,
      periods: [],
      totalSalesGapDays: 0,
      limitations: ['No historical sales records available to evaluate sales gaps.'],
    }),
    'unknown',
  );
  assert.equal(
    getStockoutSummaryState({
      ...stockoutSummary,
      periods: [{ classification: 'unlikely_stockout', durationDays: 1, startDate: '2026-01-02', endDate: '2026-01-02' }],
    }),
    'unknown',
  );
});

test('duplicate positive snapshot periods cannot satisfy healthy coverage', () => {
  assert.equal(
    getStockoutSummaryState({
      ...stockoutSummary,
      periods: [
        { classification: 'unlikely_stockout', durationDays: 1, startDate: '2026-01-02', endDate: '2026-01-02' },
        { classification: 'unlikely_stockout', durationDays: 1, startDate: '2026-01-02', endDate: '2026-01-02' },
      ],
    }),
    'unknown',
  );
});

test('summary counts inconsistent with period details are unresolved', () => {
  assert.equal(
    getStockoutSummaryState({
      ...stockoutSummary,
      confirmedStockoutDays: 1,
      periods: [{ classification: 'unknown', durationDays: 1, startDate: '2026-01-02', endDate: '2026-01-02' }],
    }),
    'unknown',
  );
});

test('stockout labels and heuristic score avoid probability framing', () => {
  assert.equal(getPeriodClassificationLabel('unknown'), 'Unknown');
  assert.equal(getPeriodClassificationLabel('confirmed_stockout'), 'Confirmed Stockout');
  assert.equal(getPeriodClassificationLabel('suspected_stockout'), 'Suspected Stockout');
  assert.equal(formatHeuristicScore(0.95), '95 / 100');
  assert.equal(HEURISTIC_SCORE_EXPLANATION, 'Not a calibrated statistical probability.');
});

test('confirmed and suspected period evidence retain their summary states', () => {
  assert.equal(
    getStockoutSummaryState({
      ...stockoutSummary,
      confirmedStockoutDays: 1,
      periods: [{ classification: 'confirmed_stockout', durationDays: 1, startDate: '2026-01-02', endDate: '2026-01-02' }],
    }),
    'confirmed',
  );
  assert.equal(
    getStockoutSummaryState({
      ...stockoutSummary,
      suspectedStockoutDays: 1,
      periods: [{ classification: 'suspected_stockout', durationDays: 1, startDate: '2026-01-02', endDate: '2026-01-02' }],
    }),
    'suspected',
  );
});
