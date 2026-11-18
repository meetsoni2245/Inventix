# Task 12 Correctness Hardening

## Forecast evaluation

Chronological candidate evaluation now requires each candidate to return one finite, non-negative prediction for every validation date, with no duplicate or extra dates. Missing prediction coverage marks that candidate failed, rather than inserting zero into its error calculation. A model that explicitly returns a valid zero for a date remains eligible for evaluation.

## Dataset invariants

`DemandObservation`, `ProductDemandSeries`, and `PreparedDemandDataset` now enforce strict integer semantics and consistency between metadata and rows: canonical dates, chronological unique observations, observation count, quantity total, bounds, inclusive span, gap dates, product count, and unique product identity. Forecast evidence filtering recomputes count, total, bounds, span, and gaps when qualified observations remain. If all rows are excluded, it retains the validated source window and known gaps for audit while setting accepted observation count/total to zero; forecasting guards reject that series as insufficient evidence.

## Numeric precision and model outputs

Sales integer fields are parsed without an intermediate float conversion. The accepted range is bounded to the existing signed PostgreSQL integer storage range (`-2^31` through `2^31-1`); quantities retain their existing positive-only rule. Values outside that range are dropped as invalid rather than rounded or passed toward persistence.

Forecast models now raise controlled errors for non-finite fitted states and raw predictions. Existing moving-average fallback and candidate-failure handling remain responsible for recovery; zero is not used as an invalid-output substitute.

## Stockout evidence and endpoint workload

Malformed stock-event and inventory-snapshot evidence now raises a controlled validation error. Duplicate event identifiers retain the existing deduplication behavior. Sales processing, stockout, and replenishment apply explicit limits; stockout/replenishment limits match forecast ceilings (25 products, 730 days/product, 1,500 aggregate product-days) and cap aggregate supplied evidence at 100,000 records.

## Regression evidence

Focused tests cover incomplete/empty prediction outputs, explicit zero predictions, strict boolean integer rejection, metadata contradiction, exact sales integer handling and range rejection, malformed stock evidence, endpoint workload rejection, and offline pipeline output/no-overwrite behavior. See the final report for executed commands and results.

## Not changed

No PostgreSQL schema, migration, API payload contract, backend, frontend, auth, tenant scoping, or SQLite behavior was changed. Forecast completeness and actionable replenishment remain blocked on trusted cross-team evidence.
