import type { ForecastRequestInput } from './schema';

/**
 * Build the backward-compatible FastAPI forecast request.
 * The current PostgreSQL and legacy loaders have no trusted daily completeness
 * source, so neither may infer zero-sales days from missing sales rows.
 */
export function buildForecastAiPayload(
  sales: unknown[],
  input: ForecastRequestInput,
  stockEvents: unknown[] = []
) {
  return {
    sales,
    // Movement records are diagnostic signals only, never historical availability proof.
    stockEvents,
    forecastHorizonDays: input.forecastHorizonDays ?? 7,
    windowDays: input.windowDays ?? 7,
    // Preserve the old request shape but intentionally override legacy impute_zero.
    missingDatePolicy: 'exclude' as const,
    runEvaluation: input.runEvaluation ?? true,
    evalHorizonDays: input.evalHorizonDays ?? 7,
  };
}
