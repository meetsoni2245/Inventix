# Task 10 Phase B — Forecasting Optimization

**Date:** 2026-11-16
**Scope:** AI service forecasting evaluation; PostgreSQL-first architecture preserved and AI service remains database-free.
**Branch:** `feature/ai-task-10-performance-engineering`

## 1. Baseline bottleneck and profiling evidence

The Phase A cProfile run reported 50,993,374 calls in 47.227 seconds for the complete benchmark command. That command includes imports, memory sampling, multiple synthetic scenarios, candidate comparisons, and raw-sales preparation, so its total is not a one-product request latency.

Relevant cumulative profile entries from Phase A:

| Function | Calls | Cumulative time |
|---|---:|---:|
| `evaluation._dispatch_model_prediction` | 219 | 21.821 s |
| `evaluation._evaluate_single_candidate` | 75 | 20.319 s |
| `evaluation.evaluate_models_walk_forward` | 27 | 19.473 s |
| `evaluation._df_to_product_demand_series` | 233 | 4.077 s |
| `features.regularize_daily_series` | 221 | 4.062 s |
| `dataset_preparation._series_from_grouped_rows` | 124 | 6.299 s |
| `pandas.DataFrame.iterrows` | 17,534 | 5.605 s |
| `sklearn RandomForestRegressor.fit` | 46 | 9.140 s |
| `sklearn RandomForestRegressor.predict` | 315 | 7.238 s |

Among the profile’s larger self-time entries were `_utc_calendar_date` (3.156 s), built-in `isinstance` checks (2.436 s), NumPy ufunc configuration (2.105 s), sklearn `check_random_state` (1.941 s), and pandas `DataFrame.iterrows` (0.929 s). sklearn tree building also contributed materially (2,300 build operations; 3.301 s cumulative in the reported `_fit` entry). The raw cProfile output was not saved as a `.prof` file; these function/call/time values are the Phase A profile output preserved in the audit report and conversation record.

### Root cause addressed

`evaluate_models_walk_forward` constructs the same chronological train period for each fold for every candidate. With five candidates and three folds, the previous implementation made up to 15 DataFrame copies and `ProductDemandSeries` conversions for the same three training windows. The shared input is request-local and read-only during candidate dispatch, so it can be computed once per fold and reused without sharing across requests, tenants, or products.

The profile also identifies repeated model transforms and random forest fitting as material remaining costs. This change does not alter model fitting, candidate count, validation windows, or evaluation math.

## 2. Files changed

- `apps/ai-service/app/services/forecasting/evaluation.py`
- `apps/ai-service/tests/test_forecasting_performance_optimization.py`
- `apps/ai-service/benchmarks/results/task10_phase_b_baseline.json` (new isolated benchmark artifact)
- `apps/ai-service/benchmarks/results/task10_phase_b_after.json` (new isolated benchmark artifact)
- `apps/ai-service/benchmarks/results/task10_phase_b_paired.json` (new isolated paired-run artifact)
- `docs/ai/TASK_10_PHASE_B_FORECASTING_OPTIMIZATION.md`

The pre-existing general benchmark JSON/CSV were not written during Phase B. Their Phase A modifications remain untouched in this phase. Existing untracked backup files were preserved.

## 3. Optimization implemented

In `evaluate_models_walk_forward`, a request-local dictionary now lazily caches each fold’s training DataFrame slice and its converted `ProductDemandSeries`. `_evaluate_single_candidate` reuses this context for each model. Lazy construction avoids creating contexts if there are no candidates or no candidate reaches later folds. The fold cache is discarded when the evaluation call returns.

For the default five candidates and three folds, the targeted test verifies conversion calls fall from the prior 15 to 3. No global cache was added. Candidate order, eligibility checks, stockout dates, model dispatch, fold windows, validation inputs, pooled aggregation, and champion selection are unchanged.

## 4. Before/after benchmark results

### Method

The benchmark used deterministic synthetic data, seed 7308, 10 products × 30 days, the same active forecast handler, and one worker. The paired benchmark ran five baseline/optimized pairs, one measured active call per mode per pair, alternating which mode ran first. Baseline uses the same current evaluation implementation with fold-context reuse disabled; optimized uses the new local cache. Dataset fixture setup is outside the active-handler timing. Each invocation includes the harness’s warm-up. Timing spread below is the minimum/maximum of five measured calls; the median and paired median percentage change are reported.

| Measure | Baseline median (min–max) | Optimized median (min–max) | Paired median change |
|---|---:|---:|---:|
| Combined active handler | 4,428.1 ms (4,111.4–4,928.9) | 3,733.4 ms (3,685.8–4,579.9) | −12.0% |
| Walk-forward stage | 3,754.3 ms (3,489.7–4,168.8) | 3,100.5 ms (3,031.0–3,800.3) | −13.6% |
| Final fit and forecast stage | 302.3 ms (270.7–359.0) | 285.2 ms (245.1–363.8) | −7.1% |
| Dataset preparation stage | 86.7 ms (84.0–122.3) | 85.5 ms (58.9–93.3) | −17.9% |

Dataset preparation and final fitting were not modified. Their measured differences are reported for completeness and should be treated as run variability, not as effects of this optimization. The timing ranges overlap, particularly for total and walk-forward time. Five pairs are a small sample; these results are a positive performance signal, not an established SLO or production guarantee. The earlier unpaired three-repeat run showed a larger change and is retained in the baseline/after JSON, but the paired run is the primary comparison.

The separate 1-product × 730-day cProfile run after the change reported 3 calls to `_df_to_product_demand_series` (0.015 s cumulative) for three folds and five candidates. It reported 13 calls to `regularize_daily_series` (0.186 s cumulative) from downstream model operations that remain. This focused profile took 0.978 s overall and is not directly comparable with Phase A’s full-benchmark profile.

## 5. Forecast accuracy and model-selection comparison

The baseline and optimized handler responses were captured separately for the same deterministic 10-product dataset and compared field-for-field, including predictions and advanced evaluation summaries. The serialized forecast response was exactly equal (`quality_json_equal=True`); no numerical tolerance was needed. The forecast metrics are therefore unchanged for this fixture, including each product’s evaluation values.

All five paired benchmark samples reported identical selection and fallback counts:

| Result | Baseline | Optimized |
|---|---:|---:|
| Selected / no eligible candidate | 8 / 2 | 8 / 2 |
| Moving average | 3 | 3 |
| Seasonal naive | 2 | 2 |
| Simple exponential smoothing | 3 | 3 |
| Holt linear | 2 | 2 |
| Random forest | 0 | 0 |
| Fallback count | 2 | 2 |

The model-selection policy, candidate list, number of folds, evaluation/holdout horizons, stockout sanitization, and metric aggregation formulas were not changed. Pooled WAPE continues to use total absolute error divided by total actual demand.

## 6. Memory comparison

The paired runs’ peak Python allocation ranged from 725,792 to 941,592 bytes before and 816,485 to 866,544 bytes after. Sampled peak RSS ranged from 187,420,672 to 188,313,600 bytes before and 187,830,272 to 188,325,888 bytes after. The ranges overlap; no meaningful RSS reduction is established. The cache holds only three fold DataFrames and series within a single product evaluation, and its lifetime ends with that call.

## 7. Tests executed

- `tests/test_forecasting_performance_optimization.py tests/test_forecasting_evaluation.py -q`: **22 passed**.
- `tests -q`: **310 passed**, one Starlette deprecation warning, in 15.10 s.
- A targeted post-change cProfile run confirmed three train-series conversions for three folds.
- `git diff --check`: passed.

The added targeted test checks that conversion count equals the completed fold count, all five candidate results remain evaluated on its fixture, and the expected candidate set is present. No existing test was weakened or removed.

## 8. Known limitations and unresolved measurements

- Phase A’s 500-product record still has 500 inputs, 497 selection outcomes, and 494 per-product timing samples. Phase B did not attempt to explain or repair that incomplete benchmark aggregation and does not use it as a before/after result.
- Phase A’s 250-product draft figures have no matching JSON record available for reconciliation.
- The paired benchmark has five one-call pairs. Timing ranges overlap and host/process variability remains; run longer paired repetitions on a controlled host before treating the percentage as stable.
- Random forest fitting/prediction and downstream feature regularization remain prominent profile costs. Changing them needs separate accuracy/performance experiments.
- The raw Phase A `.prof` output was not retained, limiting later profile inspection to the summarized table.
- The current benchmark artifact generator still writes to fixed legacy files when run through its CLI. Phase B used distinct names and did not overwrite those artifacts.

## 9. Phase C recommendation

Before additional optimization, fix benchmark outcome accounting and retain raw profiling files. Then run a higher-repeat paired workload matrix across short and long histories, with per-product evaluation metrics and request-level latency distributions. Profile random forest training/prediction and repeated downstream regularization separately. Any candidate optimization should continue to pass exact response/selection comparisons and Task 9 quality gates.

**Phase B is complete. Stop here pending project-lead approval for Phase C.**
