# Inventix AI Service — Task 10 Final Production Readiness Report

**Assessment date:** 2026-11-16
**Scope:** Consolidation of Task 10 Phases A–E; no implementation changes.
**Engineering verdict:** **Technically ready with conditions.** Core deterministic forecasting and bounded local operation are supported by code and synthetic test evidence. Commercial deployment is **not approved** by this report: real-retail validation, deployment-capacity validation, operational controls, and authorized business sign-off remain required.

## 1. Executive summary

Task 10 verified a request-local fold-data cache optimization, exact forecast response equivalence on nine paired synthetic workload comparisons, corrected benchmark product/timing reconciliation, metric input validation, and existing stockout/replenishment behavior through the AI-service test suite. The full suite passed at the end of Phase E (322 passed, one upstream deprecation warning); Phase F reruns it below.

This is not a commercial production certification. Performance and HTTP evidence is from one Windows host, synthetic data, one local Uvicorn process, and short runs. The API handler performs CPU-bound forecasting synchronously in Starlette's worker threadpool. Throughput did not scale meaningfully with concurrency 1–5. Deployment workers, CPU quotas, memory limits, Express/proxy path, customer data, soak behavior, alerting, model drift, and recovery were not validated. No forecast-quality acceptance on real retail data or business approval of asymmetric-loss weights is evidenced.

## 2. Scope and verification method

Reviewed all five phase reports, current source and targeted tests for evaluation, selection, dataset preparation, routes/schemas, stockout and replenishment, all available Phase A–E result artifacts, and Git history. The current branch HEAD is `fc88aa4` (Task 9 merge); Phase reports and Task 10 changes remain uncommitted worktree changes. The Phase E paired harness loads the exact pre-cache evaluator from this HEAD, rather than recreating a historical baseline.

Numbers below are kept separate by harness and workload. “Historical” means the earlier artifact/report measurement; “paired” means baseline and optimized code ran on the same synthetic input in alternating order; “local HTTP” means actual loopback requests to Uvicorn. One-call or two-run observations are not statistically reliable estimates. RSS is process working set sampled at 10 ms and may miss peaks; `tracemalloc` excludes native allocations. No forced garbage collection was used for Phase C memory measurements. No production/customer dataset or database was accessed.

Phase A–E source reports and artifacts reviewed include:

- `TASK_10_PHASE_A_PERFORMANCE_AUDIT.md` and historical `forecasting_performance.json/.csv`.
- Phase B paired/baseline/after result JSON.
- Phase C stage/repeated-request memory and HTTP result JSON.
- Phase D workload scaling, corrected API admission, HTTP volume/stress/content validation JSON.
- Phase E paired regression and corrected 500×30 accounting JSON.

## 3. Six-phase completion summary

| Phase | Verified outcome | Limitation carried forward |
|---|---|---|
| A — Audit | Profile identified walk-forward evaluation, model fit/predict, and repeated fold data conversion as costly. Historical 500 record and live route limits were inspected. | Original 500 counts were incomplete; original 250 report had no matching artifact. cProfile raw `.prof` was not retained. |
| B — Forecast optimization | Reused fold training context within one evaluation request. Five-pair 10×30 comparison showed a 12.0% median combined-time reduction; output and selections matched on the fixture. | Small sample and overlapping timing ranges; not an SLO. |
| C — Memory/concurrency | Added cache isolation tests and profiling; 1×730 repeated requests had one stable signature and no monotonic Python allocation climb in ten calls. HTTP concurrency 1/2/4/5 completed successfully. | RSS did not materially improve; throughput stayed near 2.0–2.1 req/s and latency rose with concurrency. No multi-hour soak or deployment test. |
| D — Scaling/stress | Offline 10–500×30 and 1×180/365/730 workloads; bounded HTTP runs; API boundaries checked over loopback. | Synthetic, single host/process, short repetitions. Historical timing counter was wrong by warm-up slicing and is preserved as historical evidence. |
| E — Regression/accuracy | Exact full response equality in 9/9 paired comparisons. Metric input guards and benchmark accounting regression coverage added. Fresh 500×30 reconciled all counts. | Real retail accuracy, production tenant isolation, multi-hour behavior, and high-repeat large-workload performance remain unverified. |
| F — Final assessment | Consolidates verified findings, risks, and deployment prerequisites. | No product implementation or deployment certification is performed in this phase. |

## 4. Performance comparison

### Historical baseline and Phase B

The supplied Phase A 500×30 report measured combined route mean **195,675 ms**, per-product mean **391 ms**, walk-forward **170,124 ms**, final champion fit/forecast **10,080 ms**, dataset preparation **6,889 ms**, Python peak **14,626,319 B**, RSS peak **230,412,288 B**. It recorded 500 requested, 497 selection outcomes, and 494 timing samples. Treat these as historical measurements, not a reconciled baseline.

Phase B's paired 10×30 benchmark used five pairs (same current handler with fold reuse disabled vs enabled), one active call per mode per pair. Combined median was **4,428 ms (4,111–4,929)** baseline and **3,733 ms (3,686–4,580)** optimized, paired median change **−12.0%**. Walk-forward was **3,754 ms (3,490–4,169)** to **3,100 ms (3,031–3,800)**, **−13.6%**. Range overlap and five pairs make this a positive but provisional signal. Dataset preparation/final-fit timing differences were not attributed to the cache.

### Phase E exact pre-cache baseline comparison

The table reports Phase E medians from 3/2/1/1/2 pairs, respectively. Active route and walk-forward are directly paired; the latter is the dominant component. Dataset preparation and final full-history fit are shown for context, not as cache effects. Memory cells are median peak `tracemalloc` / sampled RSS bytes.

| Workload | Pairs | Active route baseline → optimized | Walk-forward baseline → optimized | Dataset prep baseline → optimized | Final fit baseline → optimized | Python peak baseline → optimized | RSS peak baseline → optimized |
|---|---:|---:|---:|---:|---:|---:|---:|
| 10×30 | 3 | 2,708 → 2,389 ms (−11.8%) | 2,296 → 1,988 ms | 57 → 58 ms | 175 → 176 ms | 803,972 → 810,623 | 187,981,824 → 187,904,000 |
| 50×30 | 2 | 14,356 → 12,079 ms (−15.3%) | 12,413 → 10,229 ms | 236 → 208 ms | 778 → 718 ms | 2,011,563 → 2,045,123 | 192,583,680 → 192,901,120 |
| 100×30 | 1 | 31,865 → 23,735 ms (−25.5%) | 27,606 → 20,284 ms | 417 → 420 ms | 1,598 → 1,296 ms | 3,479,746 → 3,372,786 | 197,881,856 → 198,504,448 |
| 250×30 | 1 | 90,892 → 66,336 ms (−27.0%) | 79,031 → 56,531 ms | 1,565 → 1,060 ms | 4,571 → 3,724 ms | 7,636,376 → 7,671,431 | 212,914,176 → 214,953,984 |
| 1×730 | 2 | 3,218 → 2,561 ms (−16.9%) | 2,462 → 1,891 ms | 95 → 80 ms | 596 → 521 ms | 1,853,403 → 2,794,411 | 214,921,216 → 214,915,072 |

The 10, 50, and 730-day cases were faster in every paired run. The 100/250 results each have one pair and are provisional. The 730-day traced Python peak rose **941,008 B (~0.90 MiB, +50.8%)** while sampled RSS was effectively unchanged. This is consistent with retaining fold training series for the lifetime of one evaluation call. No material RSS reduction was established.

### Phase D offline workload scaling (not an API capacity test)

Two measured route calls per scenario; numbers are median of two calls and not comparable to Phase E's paired instrumented runs. Timing count bug affected reported samples for 250/500; Phase E repaired it without changing historical artifacts.

| Input × history | Prepared / excluded | Selected / no-eligible / failed | Old timing samples | Active route median (range) | Walk-forward | Python peak max | RSS peak max |
|---|---:|---:|---:|---:|---:|---:|---:|
| 10×30 | 10 / 0 | 8 / 2 / 0 | 10 | 4,138 ms (4,052–4,224) | 3,454 ms | 753,510 B | 187,322,368 B |
| 50×30 | 50 / 0 | 40 / 10 / 0 | 50 | 19,002 ms (18,875–19,128) | 16,147 ms | 2,057,203 B | 192,995,328 B |
| 100×30 | 100 / 0 | 80 / 20 / 0 | 100 | 37,121 ms (36,773–37,469) | 31,565 ms | 3,417,650 B | 200,073,216 B |
| 250×30 | 249 / 1 | 200 / 49 / 0 | 248 (should be 249) | 87,556 ms (77,501–97,610) | 74,278 ms | 7,630,995 B | 219,013,120 B |
| 500×30 | 497 / 3 | 398 / 99 / 0 | 494 (should be 497) | 201,602 ms (197,969–205,234) | 171,699 ms | 14,555,686 B | 249,810,944 B |

Phase D one-product history-scaling medians were 2,354 ms at 180 days, 2,766 ms at 365 days, and 3,902 ms at 730 days, one measured invocation per scenario per run (two runs). For 730 days, walk-forward was 2,991 ms, final fit 724 ms, Python peak 2,830,545 B, RSS 246,210,560 B. These are Phase D harness-specific, not directly comparable to Phase E memory/timing.

The fresh Phase E 500×30 accounting run took **136,178 ms** combined, **116,063 ms** walk-forward, **2,149 ms** prep, and **7,716 ms** final fit; Python peak **14,624,120 B**, RSS **231,362,560 B**. It is one optimized-only run intended to verify reconciliation, not a paired performance comparison. Its difference from Phase D timings is not evidence of a speedup; harness details and sampled RSS differ.

## 5. Memory and concurrency findings

Phase C measured 1×730 stages before/after the memory change. Python peaks changed from **894,079 to 883,111 B** for prep, **2,513,416 to 2,364,287 B** for walk-forward, **904,874 to 904,661 B** for final model fit, and **2,487,475 to 2,410,768 B** for route response construction. RSS peaks changed modestly. Across ten repeated direct requests, median Python allocation growth after releasing response changed **17,193 to 11,838 B**; sampled peak RSS changed **193,777,664 to 194,060,288 B**. This is not an RSS improvement claim. The later Phase E 730-day peak increase is a visible cache memory tradeoff.

The API handler is a synchronous `def` route, so Starlette dispatches it to its worker threadpool instead of running the handler directly on the event loop. This avoids direct event-loop execution but does not make CPU-bound work non-blocking or add CPU capacity. The Docker command launches one Uvicorn worker (no `--workers` setting). No deployment threadpool or worker sizing was tested.

Phase C loopback HTTP, one product×30 days, 100 requests at concurrency 1/2/4/5 per run: all groups **100/100 success**, zero failures/timeouts, response signature consistent. Throughput stayed roughly **2.0–2.1 actual HTTP req/s**; median and tail latency grew with concurrency. Phase D ran actual loopback HTTP at concurrency 1/2/4/5 with 20 requests per group, then 50 and 100 requests at concurrency 5. Three repeated 100-request c5 runs had 100 successes each, zero failures/timeouts; median P50/P95/P99 were **1,638 / 1,708 / 1,778 ms**, ranges **1,620–2,443 / 1,667–2,570 / 1,730–2,581 ms**, and actual throughput median **3.03 req/s** (range 2.06–3.05). This variability and the local single-process setup preclude a service-level guarantee.

## 6. Forecasting correctness and metric integrity

- **Determinism and selection:** Phase E full serialized forecast response equality passed in 9/9 paired runs; selected models, eligibility/status, fallbacks, forecasts, dates, and evaluation fields were identical. Selector tests exercise common validation windows, deterministic tie-breaking, minimum fold evidence, eligibility, invalid metrics, and fallback behavior. This is synthetic fixture evidence, not real-retail accuracy validation.
- **Evaluation integrity:** Chronological walk-forward folds and holdout evaluation remain in use. The cache does not reduce candidate count/folds. Tests cover missing-date `impute_zero` and `exclude`, insufficient history, candidate failure isolation, and stockout-date censoring.
- **MAE/RMSE/WAPE:** MAE is mean absolute error; RMSE is square root mean squared error; WAPE is pooled absolute error divided by pooled actual demand, ×100. Zero total actual yields `None` WAPE. Exact error sums are pooled over comparable production folds. Tests include a counterexample to averaging fold WAPEs. Legacy manually constructed fold fixtures without exact sums retain a rounded-WAPE compatibility approximation.
- **Bias:** signed bias exists in benchmark metric helpers as mean `(prediction − actual)`; it is not a production forecasting response metric. Production category/cohort forecast aggregation is likewise not exposed by this response path. Do not interpret their absence as measured forecast-quality monitoring.
- **Invalid values:** Production metric primitives now reject non-finite and negative actual/predicted demand. Benchmark metric helpers reject non-finite and negative values. API response schemas require finite forecasts and route validation rejects negative outputs.
- **Stockout/replenishment:** No Phase E changes to stockout detection/sanitization, asymmetric loss, or replenishment formulas. Tests cover stockout-aware evaluation, confirmed/suspected stockout cases, under/overforecast asymmetric loss, inventory snapshots, safety stock, reorder level/quantity, and constraints. These are code/test checks on synthetic fixtures; business weights remain illustrative and require approval.

## 7. Architecture, request isolation, and failure handling

Source inspection and dependency search found no PostgreSQL/SQLite client or SQL access in the AI service application. It consumes prepared demand/sales inputs via HTTP contracts; database access remains outside this service. Express integration was not exercised in Phase D/E, so end-to-end integration is not verified by this assessment.

The fold cache is a local dictionary created inside each `evaluate_models_walk_forward` invocation and discarded when it returns. It is shared read-only across candidates for one product/fold; no global or cross-request cache exists. Tests verify mutation safety and distinct object identities across concurrent evaluator calls. Organization authorization tests reject mismatched tenant context and forged role claims. These are useful controls but do not constitute penetration testing, security certification, or a proof against all cross-tenant leakage.

The route validates product count, each product history span, aggregate product-days, and raw sales record count, returning 413 for the configured limits. Request schema validation constrains forecast/evaluation/window horizons and finite forecast outputs. The business request body is capped at 16 MiB by middleware. The endpoint has no local execution deadline; the Express caller has a reported 30,000 ms timeout. Candidate/model failures are isolated with fallback behavior; malformed/oversized requests fail validation or return 413. A controlled timeout was not injected, and no production recovery/rollback test was run.

The service emits bounded forecast event logs without tenant identifiers/business data, but no metrics backend, alerting, dashboard, or operational on-call path was verified. Model drift and forecast quality monitoring, retraining triggers, and rollback strategy are not evidenced in this service or phase results.

## 8. API admission boundaries and operating envelope

Current source limits: **25 products/request**, **730 history days/product**, **1,500 aggregate product-days**, **100,000 raw sales records**, **16 MiB request body**, forecast horizon 1–365 days, evaluation horizon 1–90 days, moving-average window 1–365 days. The corrected local boundary run returned 200 for 25×60 days (exactly 1,500 product-days, 11,346 ms under horizon 1, window 7, holdout disabled), and for 1×730 days. It returned 413 for 26 products, 25×61 days, and 1×731 days. The raw-record and body-size maxima were source-verified but not exercised at their exact boundary.

These are **admission limits, not proven safe capacity or latency bounds**. The 25×60 timing used reduced evaluation settings. Offline 250/500 product runs intentionally bypassed the API limit and must never be described as accepted live requests. The recommended provisional envelope before deployment validation is one admitted request within source caps at a time per single worker, with expected latency treated as highly workload-dependent. Limit concurrent callers through deployment-level controls until actual worker/CPU sizing and queue behavior are measured. The only observed safe HTTP test boundary was at most five clients and 100 requests/scenario; it is not a recommendation for production concurrency.

## 9. Production-readiness acceptance matrix

| Requirement | Evidence | Status | Remaining work |
|---|---|---|---|
| Database-free AI service | Source/dependency scan; no DB use in service routes | PASS | Keep architecture rule in CI/review. |
| Forecast response/API contract unchanged in Task 10 | Exact Phase E responses; no route/schema Task 10 change | PASS | Exercise deployed Express-to-service integration. |
| Request-local cache, no global shared cache | Evaluator implementation and concurrent mutation/isolation tests | PASS | Retain tests for future model changes. |
| Deterministic output and champion selection | 9/9 exact paired responses and selector tests | PASS | Expand to representative real-retail time series. |
| Walk-forward/holdout and pooled WAPE integrity | Source formulas and mathematical tests | PASS | Define business acceptance thresholds on real data. |
| Invalid/non-finite/negative forecasts and metric inputs | Schema/route guards and targeted tests | PASS | Monitor production rejection/error rates. |
| Stockout and replenishment calculations | Synthetic unit tests; production modules unchanged in E | CONDITIONAL | Validate against approved inventory cases and business assumptions. |
| Tenant authorization | Organization-context tests, including mismatch rejection | CONDITIONAL | Security review, deployed auth integration, abuse/penetration testing. |
| API product/history/body limits | Current source and corrected loopback boundary tests | PASS | Boundary-test 100k rows/16 MiB; align limits with caller timeout. |
| Latency within an operational SLO | Local synthetic measurements only; no SLO supplied | NOT VERIFIED | Set authorized SLOs and validate with deployed resource quotas and real path. |
| Concurrent capacity and worker scaling | Local one-worker, concurrency ≤5 tests | CONDITIONAL | Load-test actual deployment topology; define queue/backpressure policy. |
| Long-duration memory stability | Ten direct requests and three 100-request HTTP runs | CONDITIONAL | Multi-hour/large-volume soak with production-like worker count. |
| Real retail forecast accuracy | No customer/representative retail dataset tested | NOT VERIFIED | Run holdout/backtests across approved stores, categories, sparse/seasonal cases. |
| Drift/quality monitoring and retraining | No operational implementation/evidence verified | NOT VERIFIED | Establish monitoring, ownership, retraining criteria, and rollback runbook. |
| Deployment, dependency, recovery, rollback readiness | Local Windows/Python 3.15 measurements; Docker defaults inspected only | NOT VERIFIED | Pin/validate release environment, health/alerts, capacity, recovery and rollback drills. |
| Commercial acceptance | No business sign-off or approved cost assumptions | NOT VERIFIED | Obtain authorized business and project-lead approval after retail validation. |

**Technical readiness:** Conditional, suitable for a controlled pre-production/pilot gate after deployment-specific validation. **Business/commercial acceptance:** Not established.

## 10. Risks and technical debt

1. CPU-bound work dominates; the single worker saturates under concurrent requests and a long admitted request can approach/exceed the upstream 30-second deadline. There is no endpoint execution timeout or verified overload/queue policy.
2. The Phase E cache increases traced memory for 730-day history by ~0.90 MiB. Phase C's ten-call and Phase D's 100-request observations cannot rule out slow leaks or native-memory growth over hours.
3. Benchmarks use synthetic data on one Windows host with Python 3.15 and current library versions. They do not prove behavior in the target production image/OS/resource limits.
4. Phase A historical 500 record is incomplete (500 input, 497 selection outcomes, 494 timings); Phase D identified three zero-observation products and the warm-up slice defect; Phase E corrected accounting in new output. Historical artifacts remain intentionally unchanged. Phase A's 250 result still lacks a matching original artifact.
5. Phase E 100/250 timings are one-pair observations; Phase D workload scenarios have only two calls; memory RSS is sampled. Avoid capacity extrapolation.
6. The HTTP harness tests loopback Uvicorn and synthetic JWT context, not Express, reverse proxy, real auth provider, deployment routing, or hostile traffic.
7. Forecast accuracy, category/cohort error behavior, seasonality, promotions, stockout censoring quality, and business cost of errors have not been validated on representative live retail data. Benchmark bias is not a production metric endpoint.
8. Event logging exists, but operational metrics, alert thresholds, drift detection, retraining lifecycle, and rollback procedures are not established by this evidence.
9. Dependency stability should be checked in the target release environment. The suite emitted one Starlette/httpx `TestClient` deprecation warning; this is not a test failure but signals a future dependency compatibility task.

## 11. Required work before commercial deployment

1. **Retail validation:** obtain authorized, privacy-approved representative data; run temporal holdouts/backtests by product/category/store, including intermittent, new, seasonal, promotion, and stockout cases. Compare to incumbent baselines and document business-approved error thresholds.
2. **Deployment capacity:** benchmark the actual container/image and Express/proxy path under resource limits. Include admitted worst-case payloads, worker count, queue/backpressure, cancellation and timeouts. Reconcile expected latency with the 30-second upstream deadline.
3. **Operational controls:** define SLOs (with project/business owners), dashboards/alerts for latency, errors, fallback, data qualification, forecast quality and memory; establish incident, rollback, and model-version procedures.
4. **Security/integration:** verify organization identity propagation and authorization end-to-end; run security review and isolation tests in the deployed topology. Keep all database access in Express.
5. **Business acceptance:** approve asymmetric cost assumptions, stockout handling policy, replenishment safeguards, and forecast use limitations. Obtain explicit commercial sign-off.
6. **Release environment:** lock and test dependencies, run the complete suite in the deployment image, and exercise health checks and recovery/rollback.

## 12. Final engineering recommendation

**Verdict: Technically ready with conditions; not commercially approved.** The core service has strong deterministic and mathematical unit-test evidence, a narrowly scoped optimization with exact synthetic response equivalence, guarded API admission rules, and no direct database access. Local bounded HTTP tests succeeded and benchmark accounting now reconciles in fresh runs.

Conditions are material: production resource topology and latency are unverified; the route is CPU-bound; the 30-second upstream timeout may conflict with expensive admitted payloads; memory has a measured long-history tradeoff; real retail accuracy, monitoring/drift, deployment recovery, and business approval are absent. Proceed only to a controlled deployment validation/pilot after the required work above—not to unrestricted commercial rollout based solely on Task 10 benchmarks.

## Appendix — Phase F verification record

- Current branch at assessment: `feature/ai-task-10-performance-engineering`, HEAD `fc88aa4` (also `main`/`origin/main` at inspection time); no branch switch.
- Pre-existing worktree changes from Phases A–E were preserved. Phase F creates only this report.
- No files staged or committed; no historical benchmark artifacts overwritten; no backups or inaccessible pytest temp directories removed.
- `docs/ai/` contains the five phase reports and no existing Task 10 phase index/progress document was found, so no index was modified.
- Final test and `git diff --check` results are recorded in the completion message.
