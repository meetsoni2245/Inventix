# Task 10 Phase C — Memory and Concurrency

**Date:** 2026-11-16
**Scope:** Synthetic forecasting workloads in `apps/ai-service`; no database access.
**Branch:** `feature/ai-task-10-performance-engineering`

## 1. Initial findings and baseline

The Phase A/B audit identified walk-forward evaluation and random forest work as CPU costs. Phase B introduced a local fold cache in `evaluate_models_walk_forward`; each call created its own `fold_training_data` dictionary and retained a `(DataFrame, ProductDemandSeries)` tuple per fold until evaluation returned. The dispatcher accepted `train_slice_df`, but did not read it. This kept unnecessary DataFrames alive for all candidates after the first candidate had converted them.

The Phase C memory baseline used one synthetic product with the maximum supported 730-day history. It measured dataset preparation, walk-forward evaluation, final model fit/forecast, full route response construction, and ten sequential route calls after warm-up. The HTTP baseline used one synthetic product with 30 days of history and 100 HTTP requests at each supported concurrency level. All inputs were under API limits.

`tracemalloc` records Python allocations; it does not include native allocations in NumPy, pandas, sklearn, the interpreter, or other libraries. Process RSS includes those allocations and the Uvicorn/client runtime. RSS was sampled every 10 ms, so short peaks can be missed. No forced garbage collection was used. Stage timings/memory are process-local and single-machine measurements, not production SLOs.

## 2. Concurrency architecture and cache isolation

`generate_forecast` is a synchronous FastAPI route. The installed FastAPI routing implementation runs synchronous endpoint functions through Starlette’s `run_in_threadpool`; the forecast does not execute its CPU-bound route body on the event-loop thread. The async authorization/body-limit middleware awaits routing. Threadpool slots and CPU remain finite, so synchronous forecasts can queue and consume worker capacity. The loopback test runs one Uvicorn worker; it does not characterize a multi-worker deployment.

No process-global forecast cache or shared model instance was found. Random forest model objects are created per fit, with `n_jobs=1` by default. The Phase B fold cache is created inside each evaluator invocation and is not returned or stored globally. Concurrent evaluation tests show distinct per-request cached series objects, identical evaluation outputs for identical histories, and preservation of separate product IDs.

`ProductDemandSeries` is a mutable Pydantic model, but the current candidate model paths only read the cached series. A targeted test snapshots each fold input before and after every candidate dispatch and verifies it stays unchanged. The cache is not made globally immutable or copied per candidate because no mutation was found and copies would reintroduce the memory cost. The actual loopback results also show identical response signatures across all requests and concurrency groups, before and after the change.

Tenant authorization remains in the existing organization-bound middleware. The cache is scoped to one product evaluation inside one authorized request, has no tenant-independent key, and cannot be reused across requests. No route, schema, authorization, or response contract was changed.

## 3. Memory bottleneck and optimization

In `evaluation._evaluate_single_candidate`, training fold DataFrames were passed to `_dispatch_model_prediction`, but inspection confirmed the dispatcher never used them. Phase B retained all three frames in the request-local cache alongside converted series. Phase C now:

- Uses the fold slice only to create the cached series and compute its span.
- Drops the temporary slice immediately after conversion.
- Stores `(ProductDemandSeries, span_days)` per fold instead of `(DataFrame, ProductDemandSeries)`.
- Removes the unused `train_slice_df` argument from `_dispatch_model_prediction`.
- Omits an additional explicit `.copy()` for the read-only boolean-indexed slice on the cached path.

The cache remains lazy and request-local. Walk-forward folds, candidates, model semantics, metric formulas, stockout logic, and selection behavior did not change.

## 4. Memory results

### 4.1 One product × 730 days, per stage

| Stage | Python peak before | Python peak after | Change | Sampled RSS peak before | Sampled RSS peak after |
|---|---:|---:|---:|---:|---:|
| Dataset preparation | 894,079 B | 883,111 B | −1.2% | 186,404,864 B | 186,179,584 B |
| Walk-forward evaluation | 2,513,416 B | 2,364,287 B | −5.9% | 191,406,080 B | 191,135,744 B |
| Final model fit/forecast | 904,874 B | 904,661 B | −0.02% | 191,713,280 B | 191,348,736 B |
| Full route response construction | 2,487,475 B | 2,410,768 B | −3.1% | 192,364,544 B | 191,913,984 B |

Walk-forward Python current bytes after releasing its result were 405,342 before and 352,939 after. Dataset preparation changed by 10,968 bytes in peak traced allocations; that path was not modified. The largest traced-memory improvement is in the evaluation stage where the retained frame cache existed. RSS changes are modest and affected by process/runtime allocation behavior.

### 4.2 Ten repeated service calls

After one unmeasured warm-up, ten direct calls to `generate_forecast` used the same prepared 1 × 730-day dataset. No response objects were intentionally retained between calls; references were dropped normally, with no `gc.collect()`.

| Measure | Before | After |
|---|---:|---:|
| Median service-call duration | 3,506.8 ms | 3,496.3 ms |
| Median Python current-allocation growth after response release | 17,193 B | 11,838 B |
| Median RSS change after each request | 43,008 B | 141,312 B |
| Sampled peak RSS across repeated calls | 193,777,664 B | 194,060,288 B |
| Distinct forecast signatures | 1 | 1 |

Python allocation growth decreased by about 31% in this sample. RSS did not show a corresponding decrease: its per-call median growth and total sampled peak were slightly higher after the change. This is within the noise of allocator reuse and 10 ms sampling; no RSS improvement is claimed. The first request had larger traced allocation growth than later requests in both runs, followed by small positive and negative changes after object release, with no monotonic Python-allocation climb.

## 5. Loopback HTTP concurrency results

The existing bounded harness was extended to calculate nearest-rank P50/P95/P99, record Python/RSS before/after growth, count selected models, and hash forecast response content for deterministic-output checks. P95 requires at least 20 samples; P99 requires 100. Each group used 100 requests, so all reported P99 values have 100 samples. Throughput is completed HTTP requests divided by loopback group wall time.

Workload: local Uvicorn, 1 product × 30 days, synthetic prepared dataset, 100 POST requests per group, 30-second client timeout, concurrency 1/2/4/5. This is 400 bounded requests per run plus warm-up, under current product/history request limits. Baseline and after results are from separate runs under the same configuration.

| Concurrency | P50 before → after | P95 before → after | P99 before → after | HTTP req/s before → after | Python peak before → after | RSS peak before → after |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 479.7 → 475.0 ms | 533.5 → 556.6 ms | 556.0 → 601.0 ms | 2.050 → 2.069 | 2,050,767 → 2,150,536 B | 198,303,744 → 198,488,064 B |
| 2 | 929.1 → 938.8 ms | 995.0 → 1,019.9 ms | 1,062.9 → 1,179.4 ms | 2.126 → 2.103 | 3,403,712 → 3,251,576 B | 200,667,136 → 200,507,392 B |
| 4 | 1,951.9 → 1,943.0 ms | 2,120.8 → 2,113.4 ms | 2,166.7 → 2,173.7 ms | 2.016 → 2.090 | 3,908,210 → 3,860,654 B | 202,526,720 → 203,169,792 B |
| 5 | 2,389.1 → 2,368.6 ms | 2,716.9 → 2,775.1 ms | 2,830.0 → 2,917.7 ms | 2.049 → 2.057 | 4,792,962 → 4,640,600 B | 205,234,176 → 204,083,200 B |

All groups in both runs completed **100/100 successfully**, with **0 failures and 0 timeouts**. The repeated-response memory probe and the HTTP run each showed one response signature. Baseline and after HTTP signatures also match across concurrency groups and between runs. A 20-request follow-up recorded `selected` for all 20 requests, `simple_exponential_smoothing` for all 20, and zero fallbacks at each concurrency level; that signature matched the 100-request run.

The mixed latency/RSS changes are not a concurrency speedup. Throughput stayed near 2.0–2.1 requests/s while tail latency increased with concurrency, consistent with CPU-bound synchronous forecasting being dispatched to a limited threadpool on a single worker. The service remains responsive through HTTP workers, but this change did not add capacity or remove CPU saturation. `current_python_growth_bytes` in the HTTP harness includes the benchmark’s retained per-request result summaries and must not be interpreted as application-only retained memory.

## 6. Files and functions changed

Implementation and benchmark changes in Phase C:

- `apps/ai-service/app/services/forecasting/evaluation.py`: `evaluate_models_walk_forward`, `_evaluate_single_candidate`, `_dispatch_model_prediction`.
- `apps/ai-service/benchmarks/concurrent_load.py`: request measurement, percentile calculation, response-signature and selection-count aggregation.
- `apps/ai-service/benchmarks/phase_c_memory.py`: new isolated stage/repeated-request memory profiler.
- `apps/ai-service/tests/test_forecasting_cache_isolation.py`: new cache mutation and concurrent isolation tests.
- `apps/ai-service/tests/test_concurrent_load_metrics.py`: percentile sample-size tests.
- `apps/ai-service/benchmarks/results/task10_phase_c_memory_baseline.json`
- `apps/ai-service/benchmarks/results/task10_phase_c_memory_after.json`
- `apps/ai-service/benchmarks/results/task10_phase_c_http_baseline.json`
- `apps/ai-service/benchmarks/results/task10_phase_c_http_after.json`
- `apps/ai-service/benchmarks/results/task10_phase_c_http_selection_check.json`
- `docs/ai/TASK_10_PHASE_C_MEMORY_CONCURRENCY.md`

All Phase C results use new filenames; no Phase A/B results were overwritten. No changes were made to database code, API schemas/routes, model selection, forecasting models, or tenant authorization.

## 7. Tests and correctness

- Targeted evaluation/cache/concurrency metric tests: **25 passed**.
- Full required suite (`.venv\\Scripts\\python.exe -m pytest tests -q`): **313 passed**, one Starlette deprecation warning, in 15.58 s.
- `git diff --check`: passed.
- Sequential baseline and after route signatures match exactly for the 1 × 730-day request.
- Concurrent evaluator tests confirm each invocation owns distinct fold objects, the same fold object is reused only among candidates within that invocation, cached input state remains unchanged after every candidate, and evaluation results remain deterministic.
- Loopback HTTP result signatures, selection status/model, and fallback count match between baseline and after runs.

## 8. Remaining limitations and Phase D recommendation

- The 500-product Phase A artifact discrepancy (500 inputs, 497 selection outcomes, 494 per-product timing samples) remains unresolved and was not used for Phase C measurements.
- The 250-product Phase A draft still has no matching JSON scenario.
- RSS sampling is coarse and allocator-sensitive. The observed Python allocation reduction is clearer than the RSS result.
- HTTP runs used a single local Windows Uvicorn process and a 1-product/30-day workload. They exclude Express, reverse proxy, deployment networking, multi-worker behavior, and production traffic patterns.
- Concurrency latency worsens as concurrent request count rises; this phase improves cache memory retention but does not raise CPU throughput.
- Pydantic series remain mutable by type, though current candidate paths are verified read-only. A future candidate implementation that mutates its input should fail the new guard test and require a safe copy/immutability design.

For Phase D, first reconcile benchmark product counts and retain machine-readable profile data. Then assess deployment worker/threadpool limits and representative admitted workloads against an explicit latency/memory objective. Any capacity change should be measured with the real Express-to-AI path and continue to verify organization authorization and deterministic response equality.

**Phase C is complete. Stop here pending project-lead review; Phase D has not started.**
