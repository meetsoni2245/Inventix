# Privacy-reviewed retail forecasting backtest protocol

## Status and data boundary

No approved representative retail dataset was available for Task 8.6. No production database was accessed, no customer or organization records were used, and no data were uploaded or transmitted. Express remains the sole owner of database access and must export any approved offline backtest fixture; FastAPI must not connect to SQLite.

Before a real-data run, obtain written approval from the data owner and privacy/security reviewers for the purpose, fields, retention, storage location, and permitted users. Use an offline, access-controlled benchmark workspace. Do not check any business dataset into Git or include it in reports/artifacts.

## Required daily product history fields

One row per pseudonymous product and local business date, at minimum:

- `product_key`: random per-dataset pseudonym, not a database ID or reversible organization identifier.
- `business_date`: store-local calendar day, plus declared IANA timezone for date boundaries.
- `units_sold`: sum of completed, non-return sales quantity; returns/voids handled consistently and documented.
- `availability_status`: available, partial availability, confirmed stockout, or unknown, with duration/coverage when available.
- `observation_completeness`: whether the source system has complete sales capture for that date.

Strongly recommended covariates: promotion/discount flag and depth, price, store closure/holiday calendar, product lifecycle state (launch/discontinued), and planned assortment changes. Use only covariates known at forecast time. Keep store/location only as a coarse pseudonymous series grouping if necessary for operational patterns; do not include addresses or names. No customer, employee, payment, transaction, supplier contact, free text, or direct organization identifiers are needed.

## Anonymization and aggregation

1. Export from Express using tenant-scoped authorization and explicit product/date selection. Never grant the AI service database credentials.
2. Aggregate transaction rows to daily product units before transfer; remove transaction IDs and all person-level attributes.
3. Replace product/store identifiers with random scoped keys; keep any mapping outside the benchmark workspace and destroy it after validation.
4. Remove free-text fields and rare categories that could identify a customer or business. Apply minimum cohort sizes before reporting slices.
5. Limit dates to the approved evaluation window. Review re-identification risk from rare products, unusual spikes, and small cohorts.
6. Store only the approved export in encrypted access-controlled storage; set a deletion date and record access.

## Data quality qualification

- Dates must be valid, strictly interpretable in the declared timezone, and daily aggregation must be deterministic.
- Units must be finite and non-negative after the documented return/void policy; resolve duplicates before evaluation.
- Distinguish true zero sales from missing/incomplete capture. Do not coerce unknown days to zero without approved evidence.
- Mark known stockout/censored periods separately; do not call censored sales “true demand.”
- Flag missing coverage, assortment gaps, product launches/discontinuations, data migrations, and exceptional one-off events.
- Require at least 26 weeks of usable history for seasonal candidate evaluation; separately report short-history cohorts instead of dropping them. Products with insufficient evidence must retain the explicit no-champion/fallback outcome.
- Report row counts, date coverage, missingness, duplicate resolution, negative/return handling, and excluded-day counts before forecasting.

## Temporal evaluation design

1. Freeze a protocol and model/configuration versions before evaluating the final holdout.
2. Use chronological rolling-origin folds only. For each origin, training data end strictly before validation starts; fit preprocessing and models using training data only. No random shuffling.
3. Evaluate operational horizons (at least 1, 7, and 14 days) with the same forecast origins across candidates. Include a final untouched chronological holdout covering multiple replenishment cycles (recommended 8–12 weeks where data coverage allows).
4. Keep stockout labels and promotion covariates aligned by date; ensure only information available at each origin is used. Never use future realized promotions/availability as features.
5. Compare the current moving-average baseline and Seasonal Naive where eligible against the advanced selected candidate. Report per-product, macro-product, pooled aggregate, demand-pattern cohort, and horizon results. Do not hide losing cohorts in the pooled average.
6. Compute MAE, RMSE, pooled WAPE, and forecast bias (`forecast - actual`) from pooled sums. WAPE is undefined for zero total actual demand; MAPE is omitted where any denominator is zero. Report those counts explicitly.
7. Evaluate stockout impact separately with availability/censoring-aware scoring and a business loss function for under- versus over-forecasting. Do not treat unavailable inventory sales as observed unconstrained demand.

## Proposed acceptance gates (business-owner approval required)

These are proposed decision rules, not measured quality claims. Inventory and product owners must approve or replace them before opening the holdout:

- On the untouched holdout, advanced selection must improve pooled WAPE by at least 5% relative to moving average, with a paired product-level bootstrap 95% confidence interval for the improvement excluding zero; otherwise retain baseline behavior.
- No material, adequately sized demand-pattern/horizon cohort may regress pooled WAPE by more than 10% relative to baseline without an explicitly approved business tradeoff.
- Absolute pooled bias must be no greater than 5% of pooled actual demand overall, and no greater than 10% in a material cohort. Also report signed unit bias so low-volume cohorts are not obscured by ratios.
- Report MAE/RMSE and the agreed asymmetric inventory cost. A quality win must not increase the agreed business loss; thresholds for stockout cost, excess inventory, and service level require owner sign-off.
- The 95% bootstrap interval and results must be reproducible from the frozen export and code/version manifest. If data quality is insufficient or evidence is inconclusive, do not force a champion.

## Deliverables for an approved run

Record data approval reference (not a secret), pseudonymization description, date/coverage summary, exclusions, protocol version, code commit ID, environment/package versions, fold origins, candidate failures/statuses, all metrics and confidence intervals, fallback frequency, and deletion date. Reports must contain aggregates only and must not include product keys or raw observations.
