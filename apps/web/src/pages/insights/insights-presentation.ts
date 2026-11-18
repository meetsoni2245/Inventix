type AlertPresentation = {
  alertClass: 'alert-warning' | 'alert-success' | 'alert-info' | 'alert-advisory';
  label: string;
};

export type StockoutSummaryInput = {
  analyzedSpanDays: number;
  totalSalesGapDays: number;
  confirmedStockoutDays: number;
  suspectedStockoutDays: number;
  periods: Array<{
    classification: string;
    durationDays: number;
    startDate: string;
    endDate: string;
  }>;
  limitations: string[];
};

export type StockoutSummaryState = 'confirmed' | 'suspected' | 'healthy' | 'unknown';

export const HEURISTIC_SCORE_EXPLANATION =
  'Not a calibrated statistical probability.';

export function getStockoutSummaryState(input: StockoutSummaryInput): StockoutSummaryState {
  const periodConfirmedDays = input.periods
    .filter((period) => period.classification === 'confirmed_stockout')
    .reduce((total, period) => total + period.durationDays, 0);
  const periodSuspectedDays = input.periods
    .filter((period) => period.classification === 'suspected_stockout')
    .reduce((total, period) => total + period.durationDays, 0);
  if (
    periodConfirmedDays !== input.confirmedStockoutDays ||
    periodSuspectedDays !== input.suspectedStockoutDays
  ) {
    return 'unknown';
  }
  if (input.confirmedStockoutDays > 0) return 'confirmed';
  if (input.suspectedStockoutDays > 0) return 'suspected';

  const allGapDaysHavePositiveSnapshot =
    input.analyzedSpanDays > 0 &&
    input.totalSalesGapDays > 0 &&
    input.periods.length === input.totalSalesGapDays &&
    input.periods.every((period) => period.classification === 'unlikely_stockout') &&
    input.periods.every(
      (period) => period.durationDays === 1 && period.startDate === period.endDate,
    ) &&
    new Set(input.periods.map((period) => period.startDate)).size ===
      input.totalSalesGapDays &&
    !input.limitations.some((limitation) =>
      /no historical sales records available|no historical sales observations|no on-hand inventory snapshots provided/i.test(
        limitation,
      ),
    );

  return allGapDaysHavePositiveSnapshot ? 'healthy' : 'unknown';
}

export function getPeriodClassificationLabel(classification: string): string {
  switch (classification) {
    case 'confirmed_stockout':
      return 'Confirmed Stockout';
    case 'suspected_stockout':
      return 'Suspected Stockout';
    case 'unlikely_stockout':
      return 'Unlikely Stockout';
    case 'unknown':
    default:
      return 'Unknown';
  }
}

export function formatHeuristicScore(score: number): string {
  return `${Math.round(score * 100)} / 100`;
}

function mentionsUnavailableDemand(messages: string[] = []): boolean {
  return messages.some((message) =>
    /calendar-day demand is unavailable|demand(?: estimates| rate|,)?[^.]*unavailable|(?:gross planning demand|forecast-period demand|safety stock)[^.]*withheld/i.test(
      message,
    ),
  );
}

export function isUnmetDemandUnavailable(limitations: string[] = []): boolean {
  return limitations.some((message) =>
    /unmet-demand estimates are unavailable|no historical sales observations establish a calendar-day demand rate/i.test(
      message,
    ),
  );
}

export function isForecastDemandUnavailable(
  status: string | undefined,
  notes: string[] = [],
): boolean {
  const knownSupportedStatuses = new Set(['ready', 'limited_history', 'intermittent_demand']);
  return !knownSupportedStatuses.has(status ?? '') || mentionsUnavailableDemand(notes);
}

export function isRecommendationDemandUnavailable(
  forecastStatus: string | undefined,
  limitations: string[] = [],
): boolean {
  return (
    isForecastDemandUnavailable(forecastStatus) ||
    mentionsUnavailableDemand(limitations)
  );
}

export function isReorderQuantityUnavailable(
  urgency: string,
  limitations: string[] = [],
): boolean {
  const knownRecommendationStatuses = new Set([
    'critical',
    'reorder_needed',
    'adequate',
    'surplus',
  ]);
  return (
    urgency === 'insufficient_data' ||
    !knownRecommendationStatuses.has(urgency) ||
    limitations.some((message) =>
      /net reorder quantity[^.]*withheld|inventory position[^.]*unverified|inventory snapshot freshness cannot be verified/i.test(
        message,
      ),
    )
  );
}

export function getUrgencyPresentation(urgency: string): AlertPresentation {
  switch (urgency) {
    case 'critical':
      return { alertClass: 'alert-warning', label: 'Critical Reorder' };
    case 'reorder_needed':
      return { alertClass: 'alert-warning', label: 'Reorder Needed' };
    case 'adequate':
      return { alertClass: 'alert-success', label: 'Stock Adequate' };
    case 'surplus':
      return { alertClass: 'alert-info', label: 'Stock Surplus' };
    case 'insufficient_data':
      return { alertClass: 'alert-advisory', label: 'Insufficient Evidence' };
    default:
      return { alertClass: 'alert-advisory', label: 'Status Unavailable' };
  }
}

export function getReorderQuantityColor(urgency: string, unavailable: boolean): string {
  if (unavailable) return '#6b7280';
  if (urgency === 'critical' || urgency === 'reorder_needed') return '#b45309';
  if (urgency === 'adequate') return '#15803d';
  return '#2563eb';
}

export function formatMetric(
  value: number,
  unavailable: boolean,
  suffix = '',
  fractionDigits?: number,
): string {
  if (unavailable) return 'Unavailable';
  const formatted = fractionDigits === undefined ? String(value) : value.toFixed(fractionDigits);
  return suffix ? `${formatted} ${suffix}` : formatted;
}
