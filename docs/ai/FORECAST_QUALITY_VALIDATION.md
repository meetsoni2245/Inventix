# Synthetic retail forecast quality validation

## Dataset and method

The reproducible validation harness is `apps/ai-service/benchmarks/retail_quality_validation.py`. It uses generated retail series only; no customer, production database, or external public dataset was used. It covers stable, weekly-seasonal, intermittent, sparse, high-volume, spikes, growth, decline, new-product limited-history, and long-zero-run patterns.

The run used 180 calendar history days, horizons 1, 7, and 14 days, three deterministic seeds per pattern/horizon, and the existing chronological walk-forward evaluator. Training folds precede validation folds; observations are never randomly shuffled. Forecast generation uses each fold's history only. This prevents future-data leakage in the validation harness. The results contain 90 product/horizon cases and 450 candidate rows (five candidates each). Results and fold boundaries are recorded in `apps/ai-service/benchmarks/results/forecast_quality.json` and `.csv`.

## Metrics

- MAE: mean absolute error over pooled evaluated observations.
- RMSE: square root of pooled mean squared error.
- WAPE: pooled absolute error divided by pooled absolute actual demand; undefined when the denominator is zero.
- Bias: pooled signed forecast error convention documented by the evaluator; sign should be interpreted from the stored `predicted_demand_sum` against `actual_demand_sum`.
- MAPE: omitted (`null`) for the cross-pattern tables when any evaluated actual is zero. The metric helper supports MAPE only when every denominator is nonzero.

Metrics are not fabricated when there is no eligible candidate or no evaluation evidence. Aggregates pool error sums rather than averaging fold WAPEs. Per-product results preserve individual candidate rows and selection metadata.

## Findings (synthetic observations only)

- The selector returned `no_eligible_candidate` for all three 7-day and all three 14-day new-product cases; 1-day limited-history cases had enough evidence for selection. This is appropriate fail-safe behavior for insufficient evidence.
- Weekly seasonality is the clearest positive example for a learned candidate: Random Forest was selected in 8 of 9 weekly-seasonal cases. At 1-day horizon, its pooled WAPE was 5.54% compared with 36.97% for the moving-average candidate. That large synthetic contrast is not evidence of equivalent real-store accuracy.
- For sparse series, WAPE reached 100% to above 194% across longer horizons because very little actual demand occurred; low absolute demand and high percentage error can coexist.
- Intermittent demand produced WAPE around 90%–158% for moving average depending on horizon. Sparse and intermittent demand remain difficult and should be surfaced to inventory users with uncertainty/context.
- Model selection varied across stable, trend, spike, and high-volume patterns. This supports retaining comparison and explicit status rather than declaring a universally superior candidate.
- Long zero runs and spikes expose different error modes across horizons. A model with good aggregate MAE can still miss rare peaks; the current reported metrics do not fully characterize service-level stockout cost.

The following table pools the selected candidate's out-of-fold errors across the three generated products per pattern/horizon. Bias is forecast minus actual demand; positive values indicate overforecasting. New-product 7- and 14-day cases have no eligible champion and are intentionally absent.

| Pattern | Horizon | MAE | RMSE | WAPE | Bias units |
|---|---:|---:|---:|---:|---:|
| Decline | 1 | 0.30 | 0.47 | 3.85% | 1.21 |
| Decline | 7 | 0.36 | 0.57 | 4.63% | 15.31 |
| Decline | 14 | 0.39 | 0.54 | 4.88% | 23.43 |
| Growth | 1 | 1.13 | 1.42 | 3.48% | -1.94 |
| Growth | 7 | 1.39 | 1.81 | 4.40% | -40.36 |
| Growth | 14 | 1.40 | 1.69 | 4.59% | -27.93 |
| High volume | 1 | 31.83 | 39.30 | 4.21% | 1.03 |
| High volume | 7 | 27.05 | 32.52 | 3.57% | 231.02 |
| High volume | 14 | 29.16 | 33.99 | 3.86% | 145.98 |
| Intermittent | 1 | 10.41 | 13.23 | 85.98% | -54.29 |
| Intermittent | 7 | 7.04 | 10.58 | 110.05% | -117.23 |
| Intermittent | 14 | 6.92 | 10.47 | 153.26% | -39.68 |
| Long zero run | 1 | 0.73 | 0.90 | 5.28% | 1.92 |
| Long zero run | 7 | 0.60 | 0.77 | 4.32% | -3.18 |
| Long zero run | 14 | 0.60 | 0.84 | 4.29% | 4.31 |
| New product | 1 | 0.73 | 0.87 | 5.69% | -1.09 |
| Sparse | 1 | 1.67 | 3.00 | 100.00% | -15.00 |
| Sparse | 7 | 0.73 | 1.64 | 170.37% | -8.00 |
| Sparse | 14 | 1.24 | 1.88 | 194.64% | 28.00 |
| Spikes | 1 | 0.47 | 0.70 | 4.59% | -1.50 |
| Spikes | 7 | 0.42 | 0.62 | 4.22% | 1.70 |
| Spikes | 14 | 4.40 | 25.60 | 31.37% | -517.00 |
| Stable | 1 | 0.33 | 0.58 | 2.80% | -1.00 |
| Stable | 7 | 0.49 | 0.62 | 4.09% | -2.66 |
| Stable | 14 | 0.58 | 0.72 | 4.86% | 8.64 |
| Weekly seasonal | 1 | 0.91 | 1.00 | 5.54% | 1.28 |
| Weekly seasonal | 7 | 0.55 | 0.79 | 4.40% | -2.13 |
| Weekly seasonal | 14 | 0.61 | 0.71 | 4.90% | 11.72 |

These pool small synthetic samples (three products, three chronological folds each), so low-looking numbers in stable patterns must not be interpreted as a retail accuracy guarantee. WAPE above 100% for sparse/intermittent data is mathematically valid when absolute errors exceed the small total actual demand. Spike cases show how aggregate error can hide a missed extreme.

## Baseline comparison

The benchmark compares the basic moving-average baseline with advanced candidate outcomes using the same chronological validation data and pooled observations. Some patterns/horizons favor the advanced selected candidate; others are near ties or favor the baseline. Treat the JSON/CSV as the detailed source of exact results; aggregate table values are not production claims. The active fallback is reported explicitly and is not misidentified as an advanced champion.

## Leakage audit and limitations

Fold origins and validation start/end dates are emitted for review. Forecast folds are chronological and never train on observations later than their forecast origin. Seeds vary generated products, not time order. This verifies the harness's time ordering, not all possible leakage in upstream real-data collection.

All data are synthetic, quantities are generated under chosen patterns, and results use a single dependency/runtime version. There is no verified public retail dataset or licensed real-world dataset in this validation. No production accuracy claim is justified. Before using forecast quality for inventory policy, validate on representative anonymized sales histories with calendar effects, promotions, stockouts/censoring, assortment changes, and product lifecycle context; define business-weighted costs for over/under-forecasting.

## Input and isolation hardening

Forecast regularization is product-specific for direct DataFrame and mapping-sequence inputs:

- Mixed-product DataFrames select the first resolved product identity unless an explicit `product_id` is supplied.
- Mapping sequences with exactly one distinct product identity select that product and exclude unidentified observations.
- Mapping sequences containing multiple distinct product identities are rejected as ambiguous unless an explicit `product_id` is supplied.
- When an explicit `product_id` is supplied, mapping sequences select that product and exclude observations explicitly belonging to other products.
- Sequences with no product IDs retain the existing implicit single-series behavior.
- Mixed product IDs are never aggregated together.
- Raw demand quantities must be finite, non-negative whole numbers.
- Boolean quantities, fractional quantities, negative quantities, non-finite quantities, and invalid calendar dates are rejected.
- Direct evaluation parameters must be positive integers; booleans and fractional parameter values are rejected.

These checks protect the forecasting subsystem from silent cross-product aggregation and silent rounding. They do not establish tenant ownership for externally supplied data; tenant authorization remains the responsibility of the Express/gateway and AI JWT boundary.

## Quantity contract and invalid-row policy

Retail sales quantities are authoritative whole numbers:

- Express sale schemas require integer quantities: [apps/api/src/modules/sales/schema.ts](/apps/api/src/modules/sales/schema.ts:3).
- PostgreSQL sale-item quantity is an integer with a positive check: [apps/api/src/db/schema.pg.ts](/apps/api/src/db/schema.pg.ts:454).
- The AI sales processor accepts only whole integer quantities at least one: [apps/ai-service/app/services/sales_processing/processor.py](/apps/ai-service/app/services/sales_processing/processor.py:164).
- Prepared observations use `StrictInt`: [apps/ai-service/app/schemas/dataset.py](/apps/ai-service/app/schemas/dataset.py:19).

The regularizer therefore rejects booleans, fractional quantities, negative quantities, strings, NaN, and infinity. `None` is treated as a missing quantity row and omitted; missing or malformed calendar dates are omitted by existing regularization behavior. A batch containing a negative or otherwise invalid value is not partially accepted.
