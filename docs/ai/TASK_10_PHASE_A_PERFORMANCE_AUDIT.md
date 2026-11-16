# Task 10 Phase A — AI Service Performance Audit

**Audit date:** 2026-11-16
**Scope:** `apps/ai-service` only; audit only.
**Branch:** `feature/ai-task-10-performance-engineering`
**Task 9 dependency:** satisfied. `main` and this branch both point to `fc88aa4`, a merge commit for `feature/ai-task-9-retail-backtest-validation`.

## 1. Architecture and measurement scope

The `/forecast` FastAPI route accepts either a prepared demand dataset or raw sales rows. Raw rows are prepared into product series, the baseline forecast/evaluation runs, and the route iterates the products serially through `forecast_product_advanced`. That function evaluates candidate models with walk-forward folds, selects a champion when eligible, and fits/predicts using the selected model. An empty/failed advanced forecast can fall back to the baseline. The request path is synchronous Python work; the load script starts a single local Uvicorn process and sends HTTP requests to it.

The synthetic benchmark invokes the route function in-process, not over HTTP. It temporarily raises route admission constants for benchmark scenarios and reports `1 / mean(duration)` as `throughput_requests_per_second`. This is the inverse of the mean time for one synthetic in-process route invocation; it is not measured network/API throughput. The benchmark is serial and uses one measured repeat in the 500-product artifact. Its Python heap value is from `tracemalloc`; RSS is sampled every 10 ms and may miss short peaks.

## 2. Benchmark reconciliation

Values below distinguish the historical 250-product report from the user-modified 500-product result artifact inspected at audit start. The 250-product numbers were in the pre-existing draft report; I could not find a matching 250-product scenario in the benchmark JSON, so its detailed counters and selection distribution are unverified. The 500-product figures match the supplied historical measurements exactly.

| Scenario | Combined mean | Per-product mean | Eval | Final fit/forecast | Dataset prep | Python peak | RSS peak | Selection/model counts |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| 250 × 30d, draft report only | 78,331 ms | 313 ms | 67,828 ms | 3,931 ms | 1,271 ms | 7,631,810 B | 209,256,448 B | No matching JSON record found |
| 500 × 30d, supplied modified JSON/CSV | 195,675.118 ms | 391.350 ms | 170,124.327 ms | 10,079.757 ms | 6,888.778 ms | 14,626,319 B | 230,412,288 B | `selected=398`, `no_eligible_candidate=99`; model distribution totals 497 |

### Three missing outcomes

The synthetic dataset builder is asked for 500 products, and the 500-product result record is marked completed. Its status distribution totals 497 and its chosen-model distribution also totals 497, leaving three product outcomes unaccounted for. The draft artifact’s per-product timing statistics separately report 494 samples. In the route, `generate_forecast` loops over `dataset.products` and appends one forecast object per input series; statuses and model names are then tallied from that final response. No data-qualification filter is applied in that loop that would explain dropping exactly three products. Thus the evidence does not establish that three products were excluded for failed qualification. It instead indicates an incomplete/misaligned benchmark record or aggregation path (with a further six-count discrepancy in the per-product timing sample). The result does not preserve per-product identifiers/outcomes sufficient to determine which records are missing or where they were lost. Reproduce with explicit input/output product counts and per-product status accounting before using the distribution for conclusions.

The former 250-product draft row is not directly reconcilable with the supplied 500-product record: it has no matching JSON artifact available, and its stated figures do not establish a count of product outcomes. Scaling those numbers to infer 500-product behavior would be an estimate, not a measurement.

### Throughput interpretation

The benchmark’s reciprocal duration is meaningful only as a synthetic single-call service-capacity proxy under serial execution and its in-process harness. It excludes HTTP transport, Uvicorn scheduling, network/proxy behavior, and concurrent callers. The HTTP harness separately computes total completed HTTP requests divided by measured group wall time. Neither throughput value should be described as production throughput.

## 3. CPU profiling

Ran the requested command from `apps/ai-service`:

```text
.\.venv\Scripts\python.exe -m cProfile -s cumtime -m benchmarks.forecasting_benchmark --products 1 --product-count-history 730 --repeats 1
```

The process recorded 50,993,374 calls (50,222,939 primitive) in 47.227 seconds, including import time, all default benchmark stages, memory sampler threads, and the benchmark’s extra raw-input/candidate tests. `cProfile` therefore profiles the full benchmark invocation, not just the one-product forecast. Its highest cumulative entries include sampler/thread waits and benchmark orchestration overhead. The forecast-path entries and their cumulative times were:

| Function | Calls | Cumulative seconds | Interpretation |
|---|---:|---:|---|
| `evaluation._dispatch_model_prediction` | 219 | 21.821 | Candidate forecast prediction across folds |
| `forecasting_benchmark.run_active` | 12 | 21.371 | In-process route invocations |
| `forecasting.generate_forecast` | 12 | 21.351 | Route including all products and stage instrumentation |
| `forecasting_benchmark.timed_product_forecast` | 12 | 20.763 | Advanced forecast path |
| `evaluation._evaluate_single_candidate` | 75 | 20.319 | Per-candidate fold evaluation |
| `evaluation.evaluate_models_walk_forward` | 27 | 19.473 | Walk-forward orchestration |
| `forecasting_benchmark.timed_evaluate` | 12 | 18.154 | Instrumented walk-forward stage |
| `random_forest.forecast_random_forest` | 43 | 10.844 | Random forest fit/predict wrapper |
| `sklearn RandomForestRegressor.fit` | 46 | 9.140 | Model training |
| `sklearn RandomForestRegressor.predict` | 315 | 7.238 | Repeated predictions across folds/horizons |
| `pandas Series.map` | 232 | 6.959 | Repeated conversion/mapping work |
| `pandas Series._map_values` | 232 | 6.847 | Mapping implementation |
| `dataset_preparation._as_cleaned_dataframe` | 26 | 6.360 | Dataset preparation conversion |
| `dataset_preparation._series_from_grouped_rows` | 124 | 6.299 | Product series construction |
| `random_forest.RandomForestModel.fit` | 46 | 6.199 | Application-level random forest fit |
| `dataset_preparation.process_sales_records` | 26 | 6.004 | Sales record normalization |
| `pandas.DataFrame.iterrows` | 17,534 | 5.605 | Row-wise processing in preparation |
| `dataset_preparation.prepare_demand_dataset` | 26 | 5.594 | Dataset preparation entry point |
| `dataset_preparation._usable_sales_frame` | 26 | 5.576 | Dataset cleanup/filtering |
| `random_forest._parallel_build_trees` | 2,300 | 5.355 | Tree building inside sklearn |

These are cumulative values and overlap through callers; do not add them. The evaluation path dominates forecast work. Repeated fold-specific prediction and estimator fitting are visible, and preparation includes row-wise `iterrows` processing. The requested 1 × 730 scenario was run, but the profile includes the benchmark’s other default work too. Profiling instrumentation materially affects wall time and is not a production latency measurement.

## 4. Memory analysis

For the historical 500 × 30 record, the measured Python allocation peak was 14.63 MB and sampled process RSS peak was 230.41 MB. Dataset preparation had a 9.12 MB Python peak and a sampled RSS increase of 2.95 MB in the artifact. The process RSS is much larger than the traced Python heap because native libraries, interpreter/runtime allocations, and loaded packages are outside `tracemalloc`; RSS sampling can also miss short peaks. The older draft’s claim that Python heap equaled several MiB per product and extrapolated to ~1.9 GiB is not supported by these measurements.

The bounded HTTP harness observed Python peak and sampled RSS by concurrency group, but those peaks include local server, client, parsing, and instrumentation allocations. They are specific to one process and this machine.

## 5. Concurrency audit

`benchmarks/concurrent_load.py` issues real HTTP POST requests to a local Uvicorn instance over loopback, using deterministic synthetic data and a process-local test JWT. It does not test a production deployment, Express, Nginx, database, or external network. The existing harness has a hard maximum concurrency of 5 and a 30-second per-request timeout. It computes P50 (median), P95 only for at least 20 requests, throughput, success/failure/timeout counts, and memory. It neither stores individual latencies nor computes P99.

Ran a safe 1-product × 30-day workload, 20 requests at concurrency 1, 2, and 4. This is below the configured route admission limits. Results:

| Concurrency | P50 latency | P95 latency | P99 latency | Throughput | Success / failure / timeout | Peak Python | Sampled peak RSS |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 346.4 ms | 382.1 ms | Not measured | 2.847 HTTP req/s | 20 / 0 / 0 | 1,429,015 B | 197,304,320 B |
| 2 | 672.8 ms | 837.1 ms | Not measured | 2.878 HTTP req/s | 20 / 0 / 0 | 2,259,283 B | 198,336,512 B |
| 4 | 1,353.3 ms | 1,390.8 ms | Not measured | 2.929 HTTP req/s | 20 / 0 / 0 | 2,728,093 B | 201,068,544 B |

The timing pattern is consistent with serialized CPU-bound synchronous work in one Uvicorn worker: group throughput changes little while per-request latency rises with concurrency. It does not establish behavior for multiple workers or production routing. Concurrency 8 was not run because the harness rejects levels above 5; changing its guard would exceed the audit-only scope. Historical 1- and 5-product loopback results are present in `benchmarks/results/load_1product_30days.json` and `load_5products_30days.json`, but their groups were 1, 2, and 5, not 1, 2, 4, and 8.

## 6. API resource limits and configuration

Observed in the AI service:

| Resource | Configured behavior |
|---|---|
| Request body | 16 MiB middleware limit on business routes; oversized bodies receive HTTP 413 before route schema parsing. |
| Raw sales records | 100,000 maximum in `/forecast`; larger inputs receive HTTP 413. |
| Products | 25 maximum per forecast request; HTTP 413 above limit. |
| History per product | 730 calendar days maximum. |
| Aggregate history | 1,500 product-days maximum. |
| Forecast horizon | 1–365 days, Pydantic schema limit. |
| Evaluation horizon | 1–90 days, Pydantic schema limit. |
| Window | 1–365 days, Pydantic schema limit. |
| Route execution timeout | No AI-service route timeout found. The Express caller has a 30,000 ms `AI_REQUEST_TIMEOUT_MS` default; this is upstream configuration, not a Python endpoint deadline. |
| Uvicorn workers | Docker starts Uvicorn without `--workers`, so the configured container command uses the default single worker. No separate worker count was found in compose. |

These checks enforce tenant-bound authenticated access and route workload bounds; no database access is involved in this audit. The 500 × 30 benchmark exceeds the production route’s product limit (and aggregate history limit) because its harness temporarily overrides those constants for synthetic measurement. It is not representative of an admissible single API request.

## 7. Task 9 compatibility

Task 9 is merged into `main` at `fc88aa4`. This audit did not edit forecasting code or API contracts. Existing Task 9 evaluation and forecasting interfaces remain present and are used by the active route and benchmark. Compatibility is based on source/merge inspection and the final test run below; this report does not claim that the oversized 500-product synthetic request is a supported production workload.

## 8. Prioritized recommendations for Phase B

1. **Repair benchmark accounting first.** Record requested, prepared, baseline-returned, advanced-invoked, and final-response product counts, with a per-product outcome for every input. Assert count reconciliation and export missing IDs/statuses. Repeat both 250- and 500-product cases only as synthetic harness tests.
2. **Make benchmark writes explicit and preserve evidence.** The benchmark command writes both `forecasting_performance.json` and `.csv` in its results directory irrespective of the output path. Add an output-path option or document isolated artifact handling before future runs; use multiple measured repeats for stable means/percentiles.
3. **Improve profile isolation.** Separate startup/import, memory sampling, synthetic dataset preparation, and route compute in the profile; profile candidate/fold/model functions without the entire candidate and raw-sales benchmark suite. Compare profile data with unprofiled wall time.
4. **Reduce repeated walk-forward cost.** Measure candidate × fold × prediction counts and assess reuse of common fold preparation/features. Any cache must key all data and evaluation options and preserve deterministic evaluation semantics.
5. **Measure model cost by candidate.** Random forest fitting/prediction is a visible hotspot. Compare candidate budget and training/prediction options against Task 9 quality gates before changing selection policy.
6. **Reduce row-wise preparation overhead.** Profile and benchmark alternatives to repeated `iterrows`/normalization paths; preserve duplicate aggregation, validation, time-zone, and tenant semantics.
7. **Establish concurrency/latency objectives.** Extend the HTTP harness with retained per-request samples and P99, and a controlled 8-concurrency option after bounding total requests and runtime. Test multiple configured workers separately. Do not infer this from direct-function throughput.
8. **Align upstream deadline and admissible workload.** Current 25-product admission still permits up to 1,500 product-days while the Express default deadline is 30 seconds. Measure admitted worst-case payloads end-to-end, then set a consistent request budget/deadline and overload policy.
9. **Keep resource limits explicit.** Body, record, product, and history caps are present; retain regression coverage for them and ensure deployment-level proxy limits agree with the application’s 16 MiB boundary.

## 9. Audit limits and artifact note

The 250-product row could not be independently reproduced from the available JSON history. The 500-product row was read from the pre-existing user-modified result artifact; no conclusions about production traffic or accuracy are drawn from it. The required cProfile invocation ran the benchmark’s default `run()` output path and rewrote the existing `forecasting_performance.json` and `.csv` artifacts with its current one-product/history scenarios. This side effect follows the script’s implementation: it has no output-path CLI option. Those artifacts were already modified before the audit started. The bounded HTTP result was written separately under the workspace temporary directory.

No production code, API contract, database, or unrelated project files were intentionally changed. No files were staged or committed, and the branch was not switched. Phase A ends here; Phase B requires approval.
