# Task 10 Phase E — Performance Regression & Forecast Accuracy Validation

**Status:** Complete; Phase E only. No Phase F work started.
**Scope:** Forecasting evaluation/cache behavior, metric validation, benchmark accounting, and existing stockout/replenishment correctness. The AI service remained database-free; no PostgreSQL or SQLite access was used.

## 1. Validation scope and methodology

The comparison used deterministic synthetic data (seed 7308), the same five candidate models, 7-day forecast and evaluation horizons, 7-day window, and the evaluator’s same fold configuration. It compared full serialized forecast responses, not only aggregate scores. Pair order alternated where repeated pairs were run.

The baseline was not reconstructed: it was loaded from the exact `HEAD` version of `apps/ai-service/app/services/forecasting/evaluation.py` at commit `fc88aa4f01bd1b96b38987f8a964a0418719d8b8`. That version copies and converts each fold’s training frame separately for each candidate. The working-tree evaluator reuses the fold’s training series in a request-local cache. Other service code, libraries, request settings, candidate set, and data were the same within each pair. Each mode used one warm-up route call and one measured route call per pair; memory/time sampling included `tracemalloc` and the benchmark’s 10 ms RSS sampler.

The paired matrix was 10×30 (3 pairs), 50×30 (2), 100×30 (1), 250×30 (1), and 1×730 (2). The 100- and 250-product comparisons are single-pair observations; they do not estimate repeat variability. The 500×30 scenario was run separately for corrected product/timing accounting; it was not a 500-product baseline-vs-optimized comparison.

New evidence was written to:

- `apps/ai-service/benchmarks/results/task10_phase_e_paired_regression.json`
- `apps/ai-service/benchmarks/results/task10_phase_e_corrected_accounting_500x30.json`

No Phase A–D benchmark artifact was overwritten. Phase B’s earlier paired results and Phase C/D memory/HTTP outputs were inspected as corroborating historical evidence, not combined into the Phase E timing medians because they used different measurement conditions and/or harness revisions.

## 2. Baseline availability and limitations

The Git `HEAD` evaluator is a genuine, directly loadable pre-cache baseline. It predates the `fold_training_data` dictionary and copies/converts a training frame per candidate/fold. This isolates the Task 10 fold-cache change. The baseline is the source at the current branch commit, not an independent deployment or a separately installed legacy service.

The comparison is synthetic and local. It does not establish production latency or inventory outcomes. There were 3/2 pairs for small/medium and 2 for long history; large 100/250 runs had one pair each. Consequently, the observed speedups at 100 and 250 products have no run-to-run range. Phase D’s separate historical 500 measurements are not directly comparable to the corrected Phase E 500 run.

## 3. Paired performance results

Times are medians of measured calls across pairs; `range` is omitted for single-pair workloads. Memory is the median peak across pairs. Python peak is `tracemalloc`; RSS is sampled process working set and includes the interpreter/runtime and loaded native libraries.

| Workload | Pairs | Active route ms baseline → optimized | Change | Walk-forward ms baseline → optimized | Dataset prep ms baseline → optimized | Final fit/forecast ms baseline → optimized | Per-product advanced median ms baseline → optimized | Python peak bytes baseline → optimized | Sampled RSS peak bytes baseline → optimized |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 10 × 30d | 3 | 2,708 → 2,389 | −11.8% | 2,296 → 1,988 | 57 → 58 | 175 → 176 | 305 → 273 | 803,972 → 810,623 | 187,981,824 → 187,904,000 |
| 50 × 30d | 2 | 14,356 → 12,079 | −15.3% | 12,413 → 10,229 | 236 → 208 | 778 → 718 | 311 → 275 | 2,011,563 → 2,045,123 | 192,583,680 → 192,901,120 |
| 100 × 30d | 1 | 31,865 → 23,735 | −25.5% | 27,606 → 20,284 | 417 → 420 | 1,598 → 1,296 | 365 → 269 | 3,479,746 → 3,372,786 | 197,881,856 → 198,504,448 |
| 250 × 30d | 1 | 90,892 → 66,336 | −27.0% | 79,031 → 56,531 | 1,565 → 1,060 | 4,571 → 3,724 | 409 → 300 | 7,636,376 → 7,671,431 | 212,914,176 → 214,953,984 |
| 1 × 730d | 2 | 3,218 → 2,561 | −16.9% | 2,462 → 1,891 | 95 → 80 | 596 → 521 | 3,099 → 2,482 | 1,853,403 → 2,794,411 | 214,921,216 → 214,915,072 |

The cache reduced active route time and walk-forward time in every measured pair. For the repeated workloads, median active-route changes were −11.8%, −15.3%, and −16.9%; all paired values were faster, though absolute differences varied. The 100/250 results were faster in their single pairs and remain observations rather than stable performance estimates.

Dataset preparation and final full-history fitting were not changed by the fold cache. Their single-call differences—especially the 250-product preparation difference—are sampling variability, not attributed optimization gains. The measured process RSS changes were small (within about +1%); long-history RSS was effectively unchanged. At 1×730, traced Python peak rose by 941,008 bytes (about 0.90 MiB, +50.8%). This is an expected cache-lifetime tradeoff: the evaluator holds the three fold training series until the request-local evaluation returns instead of constructing and releasing them repeatedly. The absolute increase is under 1 MiB and did not increase sampled RSS in this run, but it should remain visible in memory budgets.

## 4. Forecast output equivalence

The harness compared complete `DemandForecastResponse.model_dump(mode="json")` objects for all **9/9 pairs**. Every pair was exactly equal; no differing JSON paths were found. Equality therefore covers product IDs, prediction dates and values, horizon, holdout and advanced evaluation summaries, selected and fallback model names, eligibility/status, warnings, and notes. The response schema has no confidence interval field to compare. Since exact equality held, no floating-point tolerance was needed.

The Phase E 500×30 accounting run also completed with finite, nonnegative forecast points enforced by the active response path. Phase D’s two content-validated 100-request runs had zero invalid forecast points across 1,400 returned points and stable signatures.

## 5. Model selection, eligibility, and fallbacks

Full responses, including candidate outcomes, were identical in every pair. The following selected-champion distribution was read from those response records; `none` means no champion was selected, not that the forecast request failed.

| Workload | Selected | No eligible candidate | Selected champion distribution | Fallback count |
|---|---:|---:|---|---:|
| 10 × 30d | 8 | 2 | SES 3, seasonal naive 2, Holt 2, moving average 1, none 2 | 2 |
| 50 × 30d | 40 | 10 | SES 7, seasonal naive 12, Holt 8, moving average 13, none 10 | 10 |
| 100 × 30d | 80 | 20 | SES 13, seasonal naive 22, Holt 15, moving average 30, none 20 | 20 |
| 250 × 30d | 200 | 49 | SES 46, seasonal naive 45, Holt 34, moving average 75, none 49 | 49 |
| 1 × 730d | 1 | 0 | random forest 1 | 0 |

There were zero failed forecasts and all selection outcomes reconciled to returned eligible product series. The 500×30 correction run recorded selected 398, no eligible 99, fallback 99, and zero failed forecasts. Its actual forecast-model distribution includes moving-average fallbacks; the saved selection status and fallback fields distinguish those from selected champions.

No candidate was skipped: the five-candidate set is unchanged. Existing selector tests cover minimum fold eligibility, common validation windows, deterministic tie-breaking, invalid metric rejection, and SMA fallback. Phase E exact response equality confirms the cache did not change eligibility or champion decisions on the tested inputs.

## 6. Forecast metric integrity

Verified production evaluation definitions:

- MAE is mean absolute error, rounded to four decimals.
- RMSE is the square root of mean squared error, rounded to four decimals.
- WAPE is total absolute error divided by total actual demand, multiplied by 100, rounded to two decimals. Zero total actual demand yields `None`; empty evaluation returns MAE/RMSE zero and WAPE `None`.
- Validation-date missing values are imputed as zero under `impute_zero`, or omitted under `exclude`. Confirmed stockout dates are censored before metric calculation when configured.
- Production walk-forward aggregation retains exact absolute/squared error sums and actual totals. Selector aggregation over comparable folds pools those sums rather than averaging fold WAPEs. `benchmarks.metrics.aggregate_fold_metrics` likewise concatenates raw fold observations before aggregation.
- Production forecast evaluation does not expose bias, category-level, or cohort-level forecast metrics. The separate benchmark metric helper defines signed bias as mean `(prediction - actual)` and MAPE as a benchmark metric. The asymmetric-loss benchmark aggregates overall pooled, horizon, category, demand-pattern, and anonymized product-level results. These are separate evaluation tools, not forecast API response fields.

**Verified gap and narrow correction:** production metric primitives previously checked only equal vector lengths. They could return NaN/infinity or compute a score for negative demand if called outside validated API schemas. They now reject non-finite actual/predicted values and negative actual/predicted demand with `ValueError`. The benchmark metric helper already rejected non-finite values and negative actuals; it now also rejects negative predictions. Metric formulas and valid-input behavior did not change. New tests cover each invalid-input case. Existing tests verify zero-demand WAPE and exact pooled WAPE, including a counterexample to averaging fold percentages.

Legacy manually constructed `FoldEvaluationMetrics` without exact error sums use the existing compatibility path, which reconstructs pooled errors from rounded fold WAPE and actual totals. Production evaluator-generated folds include exact sums; no compatibility policy was changed.

## 7. Stockout awareness, asymmetric loss, and replenishment

The Phase E production changes are limited to evaluator metric input validation and benchmark instrumentation. No stockout sanitizer, asymmetric cost formula, replenishment service, inventory schema, or API route was changed. Existing targeted tests passed for confirmed/suspected stockout censoring, stockout-aware evaluation and feature sanitization, asymmetric under/overforecast loss and multi-level aggregation, inventory snapshots, reorder quantities, safety-stock calculations, and inventory constraints.

Illustrative asymmetric-loss cost defaults remain illustrative; Phase E did not change or endorse business cost weights. These results establish regression-test consistency, not approval of financial assumptions or production inventory outcomes.

## 8. Cache, concurrency, and tenant isolation

The cache remains a local dictionary created inside each `evaluate_models_walk_forward` call and discarded when that call returns. It is keyed by fold index and stores the training series/span for the same product and fold shared across candidate models. The guarded dispatch test verifies candidates see the same unmodified training input. The thread-pool test runs two concurrent evaluations with different product IDs, asserts disjoint cache object identities, and checks deterministic equal model evaluations/windows. Repeated evaluation tests remain deterministic.

The AI-service API/authentication code and tenant organization checks were not changed. Phase C loopback runs had 100/100 successes at concurrency 1, 2, 4, and 5 with consistent signatures; Phase D repeated HTTP results likewise remained consistent. Those are separate single-process local results, not a production tenant-isolation proof. Full service tests for authorization and organization context passed.

## 9. Corrected benchmark accounting

`forecasting_benchmark.benchmark_scenario` no longer slices per-product timings by the requested product count. Each active call now records a phase (`warmup` or `measured`), route completion, response IDs, and its product timing samples. It reports completed warm-up calls from those records and computes measured timing samples only from measured calls. `measured_call` now reports warm-up failures separately from measured failures, so a warm-up exception cannot reduce the measured successful-sample count.

Input products are reconciled against prepared products; exclusions carry an evidenced reason (`zero_observations`) or `unresolved_preparation_exclusion`; returned product IDs, missing records, duplicates, failed forecasts, selection outcome counts, and timing samples are separately reported. The 500×30 corrected artifact records:

- Input: 500; prepared and returned: 497.
- Excluded: 3, each explicitly identified as zero-observation synthetic products.
- Selection outcomes: 398 selected + 99 no eligible = 497; failed forecasts: 0.
- Completed warm-up calls: 1; completed measured calls: 1.
- Measured product timing samples: **497**, all returned normally.
- Input/prepared/excluded, response, selection, and timing reconciliation gates: all true.

This corrects the old Phase D value 494 without altering the historical artifact. The old count came from slicing 994 total timing callbacks at index 500 even though only 497 callbacks belonged to warm-up. The 250×30 paired result similarly now reports 249 measured samples for 249 prepared products; Phase D’s old slice yielded 248.

## 10. Acceptance gates

**Hard correctness gates — PASS:**

- Full baseline/optimized responses exact in 9/9 pairs.
- Model status, selection distribution, and fallback behavior identical within pairs.
- All product-count and selection-outcome accounting gates true, including the fresh 500 case.
- Metric formula/zero-demand/pooled-WAPE tests pass; invalid finite/sign inputs are rejected.
- Stockout-aware, asymmetric loss, replenishment, cache immutability, and concurrent cache-isolation suites pass.
- No failed products in the measured workload pairs; HTTP validation evidence shows no invalid/negative forecast points.

**Performance observations — PASS with memory note:**

- No active-route slowdown appeared in the measured pairs; median changes ranged from −11.8% to −27.0%.
- Repeated cases (10, 50, and 730 days) were faster in every pair. 100 and 250 had only one pair and remain provisional.
- Median sampled RSS did not increase by more than 1% for any workload. The 730-day traced Python peak rose by 0.94 MB (+50.8%) due to request-local retention of fold data; this is explained, bounded to the evaluation call, and did not appear as an RSS increase in these runs.
- Dataset preparation timing was noisy despite unchanged code and is not claimed as an optimization.

These gates do not constitute production acceptance. Deployment worker counts, real Express traffic, long-duration memory behavior, customer-data patterns, and business cost-weight approval are outside this validation.

## 11. Tests and remaining risks

Targeted forecasting, evaluation, selector, performance/cache isolation, stockout, replenishment, retail backtest/qualification/aggregation/asymmetric-loss, benchmark metric, and Phase E accounting tests: **179 passed**, one upstream Starlette/httpx deprecation warning.

Final focused metric and accounting suites after the warm-up failure correction: **36 passed**. Full AI-service suite after all Phase E changes: **322 passed**, one same deprecation warning. It ran from `apps/ai-service` using `--basetemp .pytest-tmp-phase-e` because the default shared Windows pytest temp folder was inaccessible in Phase D. No test was weakened or removed.

Remaining limits: one machine and one configured local process; synthetic data; single-pair 100/250 comparisons; 500 optimized-only accounting run; sampled RSS; no multi-hour soak; cached-object peak Python increase on 730-day data; production candidate metrics remain dependent on response/schema validation for external callers; and legacy fold fixtures without exact sums use rounded-WAPE compatibility aggregation.

## 12. Recommendation for Phase F

Keep the request-local cache under its existing concurrency and correctness tests. Carry the 730-day allocation increase into the service memory budget and profile with deployment worker settings before scaling worker count. Preserve the corrected accounting assertions in future benchmark exports. If Phase F considers broader cache changes, retain full-response exact comparisons, pooled WAPE numerator/denominator checks, and cache-isolation tests as release gates. Phase E changes no API contract, database behavior, business formulas, or tenant boundaries.
