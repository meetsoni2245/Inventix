# Task 11E — Stockout and Replenishment Validation

## Purpose and scope

Task 11E implements controlled, offline engineering validation for the existing stockout detector and replenishment arithmetic. Every result described here is based on deterministic synthetic scenarios or hand-calculated arithmetic cases. **Synthetic validation does not establish real-retail stockout or replenishment accuracy.** No representative approved retail dataset is part of this work.

## Architecture and file map

- `apps/ai-service/benchmarks/retail_inventory_scenarios.py` generates controlled inventory movements, point-in-time snapshots, daily truth, sales inputs, and `scenario_evidence_report`.
- `apps/ai-service/benchmarks/retail_stockout_validation.py` invokes the existing `detect_stockouts` service, maps the returned periods to dates without extending point-snapshot support, and computes date-level classification metrics against scenario labels.
- `apps/ai-service/benchmarks/retail_replenishment_validation.py` evaluates deterministic gross/net arithmetic cases against explicit expected values. It is not a stockout classifier or a dated backtest.
- `apps/ai-service/benchmarks/retail_evidence_reporting.py` centralizes date partitioning, primary reason counts, overlapping diagnostic tags, and inventory/snapshot signal coverage.
- Production behavior under test remains in `app/services/stockout/service.py` and `app/services/replenishment/service.py`. Task 9 and Task 11D backtesting are not changed by Task 11E.

## Synthetic scenario and ground truth

The scenario generator starts with an explicit opening stock, daily latent demand, and optional synthetic STOCK_IN, STOCK_OUT, or RETURN movements. Movements are applied before demand on their scenario date. Snapshots capture opening stock before same-day movements. These are simulator conventions only; they do not assert production timestamp semantics.

For every scenario date, the generator independently calculates:

```text
gross_sales = min(latent_demand, available_stock_before_demand)
actual_unmet_demand = latent_demand - gross_sales
ending_stock = available_stock_before_demand - gross_sales
```

The generated `SyntheticDayTruth` is independent of stockout detector output. Completeness controls whether daily gross sales are observable: complete feed yields a known daily total, while incomplete or unknown feed yields `None`. A complete, available zero-demand day is explicit truth even though no sale transaction is generated for it.

## Stockout validation

The benchmark passes scenario sales, events, and snapshots to the existing `detect_stockouts` function. It compares only dates with scorable labels. It reports TP, FP, TN, FN and precision, recall, specificity, and accuracy when their denominators exist. Unscorable dates never enter the confusion matrix; partial-availability dates are excluded from binary stockout scoring. A missing date inside observed bounds can be scored against independent synthetic truth, but a date outside the observed sales span remains unscorable because the detector has no observation interval there.

The service scopes a point snapshot to its own date. A non-conflicting zero-available snapshot can classify that date as confirmed, a positive balance can classify that date as unlikely, and conflicting same-date balances remain unknown. Neighboring gap dates remain unknown. Identical snapshots on the same date are deduplicated. Suspected classifications from partial movements are heuristic indications, not proof or calibrated probabilities.

Estimated unmet demand remains a separate period-level comparison against summed synthetic actual unmet demand. It is never added to observed gross sales. The production request path carries no authoritative daily feed-completeness evidence, so production does not derive a calendar-day demand rate from positive-sales dates and withholds unmet-demand estimates. Daily reports separately retain observed gross sales, synthetic true gross sales, latent demand, and actual unmet demand.

## Replenishment arithmetic

Controlled cases exercise the existing deterministic mechanics with independently stated expected values:

```text
forecast-period gross demand = daily rate × planning horizon
cover demand = daily rate × (lead time + planning horizon)
safety stock = ceil(daily rate × safety-stock days)
gross requirement = ceil(cover demand + safety stock)
net quantity = max(0, gross requirement - known available stock)
```

When inventory position is unknown, net quantity is `None` in arithmetic validation. Arithmetic cases and their pass/fail counts are reported separately from expected dates and stockout classification metrics. The cases assume no service level, demand variance, holding cost, shortage cost, or lead-time distribution.

## Evidence and coverage definitions

The shared `coverage` object assigns every expected date exactly once:

```text
total_expected_dates = scored_dates + unscorable_dates + excluded_dates
```

Each unscorable or excluded date has one primary reason. `overlapping_diagnostic_tag_counts` can include multiple facts about the same date (for example, censored demand and insufficient inventory evidence); tags are not added to primary partitions. The stockout result also retains its Phase B legacy counts, where partial availability was included in the legacy `unscorable_dates`; the additive Phase D coverage partition places such known partial dates in `excluded_dates`.

Primary reason categories include incomplete feed, unknown completeness, unknown availability, partial availability, censored demand, and missing observation. Lack of same-date inventory signals is reported as `insufficient_inventory_evidence` in the inventory evidence reason breakdown, not as a stockout false negative or true negative.

`inventory_evidence_dates` counts dates with a same-date stock event or snapshot. `snapshot_evidence_dates` counts dates with a point-in-time snapshot. `snapshot_only_dates` counts snapshot dates with no stock event on that same date. Their ratios use expected dates and are null for a zero-date report. These metrics measure signal coverage; event presence does not prove a historical balance and a snapshot does not establish neighboring-day availability.

Scenario reports distinguish known observed gross sales from the synthetic true gross-sales total. Unknown observed totals remain unknown and are counted by date; they are not coerced to zero. Latent demand and actual unmet demand are independent synthetic truth totals.

## Production safety behavior

The stockout and replenishment production services remain the system under test. The production request path cannot establish daily feed completeness or a trustworthy current inventory position. Positive-sales-date averages are not treated as calendar-day demand; unavailable rates produce no daily predictions, gross planning demand, safety-stock estimate, or actionable reorder quantity. Existing required numeric response fields carry zero compatibility placeholders paired with `insufficient_history` / `insufficient_data` status and explicit notes; they do not mean zero demand. Recorded gross sales remain historical observations, not forecasts.

No public response fields, database schemas, migrations, Express behavior, SQLite behavior, authentication, or tenant-isolation logic are changed by Phase E.

## Tests and verification

Focused Task 11E regression command:

```powershell
.venv\Scripts\python.exe -m pytest tests/test_retail_inventory_scenarios.py tests/test_retail_stockout_validation.py tests/test_retail_replenishment_validation.py tests/test_retail_evidence_reporting.py tests/test_retail_validation_integration.py tests/test_stockout.py tests/test_replenishment.py -q
```

Focused Phase E run: **61 passed, 1 warning** (existing Starlette/httpx deprecation).

The complete AI-service regression suite covers dataset preparation, Task 11B observation evidence, Task 11C profiling/qualification, Task 11D qualified backtesting, Task 9 evaluation/aggregation/statistical validation/acceptance gates, and forecasting selector/evaluation.

```powershell
.venv\Scripts\python.exe -m pytest -q
```

Complete AI-service run: **553 passed, 1 warning**, with no failures or skips. The warning is the existing Starlette/httpx deprecation.

## Limitations and unresolved risks

- Inventix does not provide an authoritative historical inventory ledger, opening balances for arbitrary periods, or post-event balances. Event and snapshot signal coverage cannot reconstruct historical availability.
- The current integration does not establish authoritative synchronization freshness or complete sales-feed coverage.
- Synthetic ground truth is exact only within the simulator's assumptions and provides no estimate of performance on a representative retailer population.
- Production snapshot classifications are point-scoped. The benchmark continues to verify date alignment against independently generated labels.
- Production inputs do not carry authoritative completeness evidence; therefore the service cannot estimate real calendar-day demand or unmet demand from sparse recorded sales.
- Operational replenishment quantities remain withheld until trusted inventory position and freshness can be established under an approved contract and policy.
- No acceptance thresholds or real-world accuracy claims are introduced.
