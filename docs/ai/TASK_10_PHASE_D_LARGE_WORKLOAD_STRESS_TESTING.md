# Task 10 Phase D — Large Workload & Stress Testing

**Status:** Complete; Phase D only. No Phase E work started.

## 1. Environment and methodology

Tests ran on Windows 11, Python 3.15.0, 16 logical CPUs reported by the host, and 16 GiB installed RAM. Relevant packages: NumPy 2.5.4, pandas 3.1.0, scikit-learn 1.9.1, Pydantic 2.14.1, and FastAPI 0.162.0. All test data was deterministic and synthetic. No Express service, customer data, PostgreSQL, or SQLite was used.

Offline runs call the forecast route in-process. The existing benchmark temporarily raises admission constants to allow synthetic workloads above API limits; those runs are not evidence that the live API accepts those sizes. Its route timing is a single serial in-process invocation, and `1 / mean(invocation seconds)` is reported only as the reciprocal of that invocation duration, never as HTTP requests per second.

Product scaling used 10, 50, 100, 250, and 500 products at 30 days. History scaling used one product at 180, 365, and 730 days. This avoids the excessive full product-by-history cross-product while still separating product-count and history-length effects. Each matrix was run twice with one warm-up and one measured route invocation per scenario. The full-metrics artifact adds accuracy summaries after the timed call; runtime tables use the median of the two measured runs and show ranges where useful. These are engineering samples, not SLOs.

Artifacts:

- `apps/ai-service/benchmarks/results/task10_phase_d_workload_scaling.json`
- `apps/ai-service/benchmarks/results/task10_phase_d_workload_scaling_full_metrics.json` (authoritative for accuracy metrics)
- `apps/ai-service/benchmarks/results/task10_phase_d_api_admission_final.json` (authoritative admission-boundary results)
- `apps/ai-service/benchmarks/results/task10_phase_d_http_volume_20.json`
- `apps/ai-service/benchmarks/results/task10_phase_d_http_volume_50_c5.json`
- `apps/ai-service/benchmarks/results/task10_phase_d_http_stress_100_c5.json`
- `apps/ai-service/benchmarks/results/task10_phase_d_http_validation_100_c5.json`
- `apps/ai-service/benchmarks/results/task10_phase_d_http_validation_repeat3_100_c5.json`

Two exploratory artifacts are retained and should not be used as final evidence: `task10_phase_d_api_admission.json` used mixed product patterns that shortened some history spans, so its 25×61 case returned 200; the corrected stable-series run in `task10_phase_d_api_admission_corrected.json` fixed that test-data flaw. `task10_phase_d_workload_scaling_full_metrics.json` supersedes the first workload file for metrics; both runs are retained for runtime variability.

## 2. Offline workload scaling

| Input × history | Processed | Excluded | Selected | No eligible candidate | Failed | Per-product timing samples | Active route mean, median of 2 | Advanced per-product timing median, median of 2 | Route-call reciprocal/s | Dataset prep mean, median of 2 | Walk-forward mean, median of 2 | Final fit/forecast mean, median of 2 | Peak Python bytes, max observed | Peak RSS bytes, max observed |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 10 × 30d | 10 | 0 | 8 | 2 | 0 | 10 | 4,138 ms (4,052–4,224) | 448 ms | 0.242 | 87 ms | 3,454 ms | 306 ms | 753,510 | 187,322,368 |
| 50 × 30d | 50 | 0 | 40 | 10 | 0 | 50 | 19,002 ms (18,875–19,128) | 423 ms | 0.053 | 340 ms | 16,147 ms | 1,137 ms | 2,057,203 | 192,995,328 |
| 100 × 30d | 100 | 0 | 80 | 20 | 0 | 100 | 37,121 ms (36,773–37,469) | 411 ms | 0.027 | 714 ms | 31,565 ms | 2,090 ms | 3,417,650 | 200,073,216 |
| 250 × 30d | 249 | 1 | 200 | 49 | 0 | 248 | 87,556 ms (77,501–97,610) | 373 ms (306–440) | 0.011 | 1,358 ms | 74,278 ms | 4,814 ms | 7,630,995 | 219,013,120 |
| 500 × 30d | 497 | 3 | 398 | 99 | 0 | 494 | 201,602 ms (197,969–205,234) | 458 ms | 0.005 | 3,491 ms | 171,699 ms | 11,224 ms | 14,555,686 | 249,810,944 |

The route-call reciprocal is `1000 / active route mean milliseconds`. It represents no HTTP request throughput and should not be used as such. The per-product timing median is the benchmark’s median of individual advanced calls; its timing sample count is independently affected by the benchmark’s warm-up slicing bug described in section 10. The 250-product timing median varied substantially across two runs, so it is especially uncertain.

| Input × history | Processed / selected / no-eligible / failed | Per-product samples | Active route mean | Dataset prep | Walk-forward | Final fit/forecast | Peak Python bytes | Peak RSS bytes | Selected-model distribution (`missing` means no selected model) | Fallbacks | Holdout WAPE median | Walk-forward WAPE median |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|
| 1 × 180d | 1 / 1 / 0 / 0 | 1 | 2,354 ms | 54 ms | 2,267 ms | 1 ms | 1,105,225 | 246,181,888 | moving_average: 1 | 0 | 4.41 | 4.45 |
| 1 × 365d | 1 / 1 / 0 / 0 | 1 | 2,766 ms | 75 ms | 2,606 ms | 51 ms | 1,660,821 | 246,194,176 | holt_linear: 1 | 0 | 7.73 | 5.02 |
| 1 × 730d | 1 / 1 / 0 / 0 | 1 | 3,902 ms | 141 ms | 2,991 ms | 724 ms | 2,830,545 | 246,210,560 | random_forest: 1 | 0 | 7.06 | 3.90 |

Selection distributions for the 30-day runs (each totals the processed count):

- 10 products: simple exponential smoothing 3, seasonal naive 2, Holt linear 2, moving average 1, no selected model 2.
- 50 products: simple exponential smoothing 7, seasonal naive 12, Holt linear 8, moving average 13, no selected model 10.
- 100 products: simple exponential smoothing 13, seasonal naive 22, Holt linear 15, moving average 30, no selected model 20.
- 250 products: simple exponential smoothing 46, seasonal naive 45, Holt linear 34, moving average 75, no selected model 49.
- 500 products: simple exponential smoothing 97, seasonal naive 84, Holt linear 69, moving average 148, no selected model 99.

These are medians of per-product holdout and walk-forward WAPE values, not pooled WAPE. The response does not contain the error numerators and demand denominators needed to reconstruct pooled WAPE. At 500 products, holdout MAE/RMSE/WAPE medians were 0.9592/1.1066/5.71; walk-forward medians were 0.7964/1.0235/4.995. All evaluated metric counts and missing metrics are recorded in the full-metrics JSON.

## 3. API admission limits

Current source limits were verified in `app/api/forecasting.py`, `app/main.py`, and `app/schemas/forecasting.py`:

- 25 products per request.
- 730 history days per product.
- 1,500 aggregate product-days.
- 100,000 raw sales records.
- 16 MiB business request body.
- Forecast horizon 1–365 days, evaluation horizon 1–90 days, and moving-average window 1–365 days.

The corrected loopback Uvicorn tests used stable series with exactly the requested span and produced these outcomes:

| Case | HTTP | Result |
|---|---:|---|
| 1 product × 30 days | 200 | One forecast returned |
| 25 products × 60 days (exactly 1,500 product-days) | 200 | 25 forecasts returned; 11,346 ms |
| 1 product × 730 days (per-product maximum) | 200 | One forecast returned |
| 26 products × 1 day | 413 | `maximum of 25 products` |
| 25 products × 61 days (1,525 product-days) | 413 | `maximum aggregate history workload of 1500 product-days` |
| 1 product × 731 days | 413 | `maximum of 730 days per product` |

The 25×60 request used forecast/evaluation horizon 1, window 7, and disabled baseline holdout evaluation to bound the test. Product selection and walk-forward evaluation remained part of the route. Raw sales record and 16 MiB body caps were verified from source but not boundary-tested. Offline 250- and 500-product runs are not admissible API requests.

## 4. Loopback HTTP concurrency and stress

The existing bounded harness made actual HTTP requests to a local Uvicorn instance. Each request used one synthetic product with 30 days of history and a 7-day forecast. It issued 20 requests at concurrency 1/2/4/5, then 50 and 100 at concurrency 5. Its maximum remains 5 concurrent clients and 100 requests per scenario.

| Requests | Concurrency | Success / failed / timeout | P50 ms | P95 ms | P99 ms | Actual HTTP req/s | Peak RSS | RSS after-before |
|---:|---:|---|---:|---:|---:|---:|---:|---:|
| 20 | 1 | 20 / 0 / 0 | 484 | 509 | n/a | 2.06 | 197,361,664 B | 3,076,096 B |
| 20 | 2 | 20 / 0 / 0 | 940 | 1,022 | n/a | 2.09 | 198,766,592 B | 1,372,160 B |
| 20 | 4 | 20 / 0 / 0 | 1,822 | 2,125 | n/a | 2.25 | 201,232,384 B | 2,408,448 B |
| 20 | 5 | 20 / 0 / 0 | 2,252 | 2,318 | n/a | 2.20 | 202,186,752 B | 925,696 B |
| 50 | 5 | 50 / 0 / 0 | 2,432 | 2,515 | n/a | 2.04 | 201,723,904 B | 7,385,088 B |
| 100 | 5, repeated 3 runs | 100 / 0 / 0 each | **1,638 median** (1,620–2,443) | **1,708 median** (1,667–2,570) | **1,778 median** (1,730–2,581) | **3.03 median** (2.06–3.05) | 204,357,632 B median | 5,701,632 B median (5,398,528–9,449,472) |

P99 is withheld for scenarios below 100 requests. The 100-request p50/p95/p99 and throughput summaries are medians of three runs; the first run was slower, demonstrating meaningful local run-to-run variation. Two later runs additionally checked forecast content: 100 products and 700 forecast points per run, zero invalid/negative/non-finite quantities, and identical response signatures. The earlier run also had identical response signatures.

At the three concurrency levels measured with 20 requests, throughput changed only from 2.06 to 2.25 requests/s while per-request latency increased with concurrency. This one-process local run does not establish production capacity, but it shows little throughput gain from concurrent CPU-bound requests. The FastAPI handler is synchronous (`def`), so Starlette executes it in its threadpool; that avoids directly running its body on the event loop, but does not remove Python CPU contention. No deployment worker-count scaling was tested.

## 5. Long-running stability and memory

The longest repeated HTTP sequence was 100 requests at concurrency 5 (20 batches of 5). The first/last 20-request median latency was 2,454/2,290 ms in the slow run, 1,610/1,625 ms in run two, and 1,627/1,640 ms in run three. There is no consistent within-run latency increase. All three runs had 100 successful responses, no failure or timeout, and stable signatures. RSS after-before growth ranged from 5.4 to 9.4 MB; median 5.7 MB. Tracemalloc peak ranged from 4.79 to 5.09 MB; its current-allocation growth ranged from 2.01 to 3.25 MB. These figures include local Uvicorn, HTTP client, response decoding, and harness allocations, not just service allocations.

Offline 500×30 calls peaked at 14.53–14.56 MB of traced Python allocations and 246.8–249.8 MB sampled process RSS. The RSS includes the interpreter, imported numerical libraries, and process state; it must not be read as Python heap usage. RSS was sampled every 10 ms and can miss short peaks. No forced garbage collection was used. The finite repeated run shows bounded observed growth, but three 100-request samples are not sufficient to rule out slow leaks over hours or many thousands of requests.

## 6. Forecast correctness and failure/recovery

- Offline input count reconciled exactly as `input = prepared + excluded`; prepared count matched final response count, with no unexplained missing response IDs or duplicates.
- The only excluded synthetic products had zero observations: product `synthetic-product-0143` at 250 input products, and `synthetic-product-0143`, `synthetic-product-0253`, `synthetic-product-0493` at 500. Selection outcomes then reconcile to processed products: 398 selected + 99 no eligible = 497; at 250, 200 selected + 49 no eligible = 249.
- Failed forecasts were zero at every offline size. No-eligible products used fallback behavior; fallback counts were 2, 10, 20, 49, and 99 for the 10/50/100/250/500 workloads. Every emitted point passed finite, nonnegative checks in the workload results; the HTTP content validation found zero invalid points.
- The no-eligible count is not classified as a forecast failure: fallback forecasts were returned. Existing tests continue to cover candidate-failure isolation, insufficient history, fallback selection, invalid metrics, pooled WAPE behavior, stockout-aware evaluation, replenishment, tenant/request limits, and schema validation.
- The six loopback admission cases returned the expected statuses. The 30-second harness timeout was not artificially forced: the bounded safe workloads completed and a timeout injection would not exercise a normal recovery path without adding test-only failure behavior.
- No production failure was injected. Existing candidate-failure tests cover isolation. No database path is part of the route or these tests.

## 7. Product-count reconciliation and historical comparison

The historical Phase A evidence remains unchanged: 500 requested products, 497 selection outcomes (398 selected, 99 no eligible), and 494 per-product timing samples. Phase D reproduced all three counts. `make_dataset(500, 30)` includes three products with zero observations; the raw-sales preparation path omits them, yielding 497 prepared products and 497 response forecasts. This is data qualification in the synthetic input path, not evidence of a route failure.

The existing benchmark appends per-product timings for both warm-up and measured calls, then slices `per_product_times[product_count:]`. In the 500 run each call recorded 497 timings (994 total), but the slice discards 500 entries rather than the 497 actual warm-up entries, leaving 494 samples. At 250, 498 calls were recorded and the same slice leaves 248 samples. Product counts and selection totals otherwise reconcile.

Phase A’s 250×30 value (78,331 ms) exists only in its draft report and has no matching historical JSON record or verifiable selection distribution. Phase D’s fresh 250×30 median was 87,556 ms, with two measurements ranging from 77,501 to 97,610 ms. These are not sufficient to validate the draft result. Phase A’s historical 500×30 combined mean was 195,675 ms; Phase D measured 197,969–205,234 ms (median 201,602 ms) under this environment, broadly similar but not identical conditions. Historical artifacts were not rewritten.

## 8. Bottlenecks, safe operating limits, and limitations

Walk-forward evaluation dominated the offline calls: 171.7 seconds median at 500 products, about 85% of the 201.6-second active route mean. Dataset preparation was 3.49 seconds and final champion fit/forecast 11.22 seconds. This matches the Phase A profile. In the HTTP runs, raising concurrency from 1 to 5 increased latency without a comparable throughput increase, consistent with CPU-heavy request work on this one-process setup.

The only measured API admission boundary is 25 products, 730 history days per product, and 1,500 total product-days. These caps are admission limits, not an advertised throughput guarantee. At the tested one-product/30-day case, 100 requests at concurrency 5 succeeded without timeouts, with repeated-run throughput median 3.03 HTTP req/s and P99 median 1.78 seconds. The exact 25×60 boundary request completed in 11.35 seconds locally. Upstream 30-second deadlines, deployment CPU quotas, workers, proxy behavior, and real Express traffic were not included. Use these figures only as local reference points, not production SLOs.

Known limitations: one host and one Uvicorn process; synthetic patterns; one measured call per offline scenario per run; two offline matrix runs; three 100-request c5 runs; sampled rather than continuous RSS; no multi-hour soak; no intentionally induced timeout; no production or Express path; no boundary execution at the 100,000 raw-record or 16 MiB body cap; no exact 730-day API success combined with the maximum aggregate boundary (both are individually covered by 1×730 and 25×60). Median per-product accuracy values are not pooled metrics.

## 9. Tests and Phase E recommendation

Targeted forecasting, selector, optimization/cache isolation, stockout, and replenishment tests: **78 passed**, one upstream Starlette/httpx deprecation warning. The harness metrics test: **1 passed**. The final full AI-service suite: **313 passed**, the same single warning, using a workspace-local pytest temp directory. A second run with pytest’s default Windows temp directory hit one setup `PermissionError` while scanning `C:\\Users\\mannb\\AppData\\Local\\Temp\\pytest-of-mannb`; 312 other tests passed, and the workspace-local rerun passed all 313. No assertions failed, and no tests were weakened or removed. `git diff --check` reported no whitespace errors; it emitted line-ending warnings for pre-existing modified files.

For Phase E, first fix benchmark warm-up sample accounting and preserve per-product outcomes, then test capacity with the actual deployment worker configuration and upstream deadline. If larger admitted workloads are required, use the measured walk-forward cost and concurrency saturation to set an evidence-based request budget before changing any production limits. Phase D makes no production optimizations or API changes.
