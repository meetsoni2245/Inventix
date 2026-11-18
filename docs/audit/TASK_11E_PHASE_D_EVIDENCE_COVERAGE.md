# Task 11E Phase D — Synthetic Evidence and Coverage Reporting

All Phase D reports are labeled `synthetic_only`. They describe controlled engineering scenarios and do not establish real-retail forecasting, stockout, or replenishment accuracy.

## Date accounting

The shared `coverage` object counts each expected scenario date exactly once as `scored_dates`, `unscorable_dates`, or `excluded_dates`. The invariant is:

```text
total_expected_dates = scored_dates + unscorable_dates + excluded_dates
```

Each unscorable or excluded date has exactly one primary reason. `overlapping_diagnostic_tag_counts` reports additional facts such as censored demand and insufficient inventory evidence; these tags may overlap primary categories and are not added to the date partition.

Primary reason codes include `incomplete_feed`, `unknown_completeness`, `unknown_availability`, `partial_availability`, `censored_demand`, and `missing_observation`. Missing inventory support is reported separately as `inventory_evidence_unscorable_reason_counts.insufficient_inventory_evidence`; it does not turn a date into a stockout-classification false negative or true negative.

The stockout benchmark retains its prior confusion-matrix and legacy unscorable counts. Its additive `evidence_coverage` object uses disjoint categories and places known partial-availability dates in `excluded_dates`. Thus partial dates do not enter the confusion matrix and are not double-counted in the new partition.

## Inventory evidence coverage

`inventory_evidence_dates` counts expected dates with at least one same-date stock event or snapshot. `snapshot_evidence_dates` counts dates with a point-in-time snapshot. `snapshot_only_dates` counts snapshot dates without a stock event on that same date. Coverage ratios use expected dates as denominator and are null when there are no expected dates. These are signal-coverage counts only: neither event presence nor a snapshot establishes historical availability beyond its timestamp.

## Separate demand quantities

Scenario reports keep known `observed_gross_sales`, synthetic true gross sales, latent demand, and actual unmet demand in separate totals. Stockout reports continue to expose estimated unmet demand as separate period comparisons. Unknown observed sales totals are counted as unknown dates and are never replaced with zero.

## Arithmetic benchmark

Replenishment arithmetic uses `arithmetic_validation` case counts, separate from date coverage and stockout classification metrics. Controlled synthetic inventory-position inputs are counted separately from snapshot evidence. The arithmetic cases do not imply an operational inventory position or freshness guarantee.

## Privacy and limitations

Only validated synthetic scenario names and product aliases appear in reports. Internal date keys are used only for uniqueness checks and are not serialized. No real source identifiers, acceptance thresholds, calibrated probabilities, service-level targets, or real-retail accuracy claims are added.
