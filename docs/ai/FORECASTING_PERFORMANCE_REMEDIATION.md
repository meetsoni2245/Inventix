# Forecasting performance remediation

## Summary

Task 8 profiling found the walk-forward candidate loop was the main cost, while pandas row conversion and repeated full-history regularization added avoidable overhead. I made two narrowly scoped changes without changing the forecasting models, folds, eligibility, metric aggregation, selection ranking, horizon, or fallback semantics:

1. Advanced orchestration now regularizes the complete product history once and passes that same read-only-in-practice frame into walk-forward evaluation and final model input conversion. Fold-specific training and validation slicing remains inside the evaluator.
2. The regularized-frame-to-domain-model conversion now uses `DataFrame.itertuples()` rather than `iterrows()`, avoiding a pandas `Series` allocation per observation while preserving values and order.

The first optimization removes one full regularization pass per product from the advanced orchestration. It does not reuse fold-specific training or model fits, because those have distinct chronological boundaries.

The current 180-day weekly candidate microbenchmark measured Random Forest at about 584 ms fit, 96 ms predict, and 2,096 ms walk-forward evaluation; SES/Holt evaluations were about 246/256 ms and Seasonal Naive about 178 ms. This profile identifies Random Forest as a material cost for that workload, but it does not establish it as the dominant cost for every product count/history pattern. No candidate was removed or modified.

## Profile evidence

Before the change, `cProfile` on one synthetic weekly product with 180 days recorded approximately 1.58 million calls in 0.99 seconds under profiling. The top cumulative stages were: active route 0.99s; walk-forward evaluation 0.96s; candidate evaluation 0.95s; 15 model prediction dispatches 0.73s; Random Forest calls 0.54s; feature building 0.24s; 16 regularized DataFrame-to-series conversions 0.22s; and 3,211 pandas `iterrows()` calls. Profile timings include profiler overhead and are diagnostic, not latency SLOs.

## Serial before/after

Both runs used deterministic synthetic data, the same host and package versions, one warm-up, and three measured repeats except the 100-product case (one measured sample due its runtime). Combined time includes the legacy response path and advanced per-product work; it excludes HTTP/network and authentication.

| Workload | Before paired mean | After paired mean | Change |
|---|---:|---:|---:|
| 1 × 30 days | 0.332 s | 0.315 s | -5.2% |
| 25 × 30 days | 9.349 s | 8.849 s | -5.3% |
| 1 × 365 days | 4.144 s | 2.554 s | -38.4% |
| 1 × 730 days | 5.123 s | 3.482 s | -32.0% |
| 100 × 30 days | historical 32.10 s | 29.621 s | -7.7%* |

The paired rows alternate old and optimized handler order in the same process, use identical prepared fixtures, and have three repeats (five in the final paired artifact). At 25 × 30 the five-repeat means are 9.349 s versus 8.849 s, while medians are 10.090 s versus 10.306 s. That spread means no robust latency benefit should be claimed for the short-history, high-product workload. At 1 × 30 the five-repeat means are 0.332 s versus 0.315 s. The long-history reduction is consistent and material.

*The 100 × 30 after value is one measured sample, with a warm-up and a controlled benchmark bypass of production admission caps. It is effectively at the 30-second timeout and remains unsupported in normal requests. It is not evidence that 100 products are safe. The 32.10-second before value is the historical Task 8 result, not a paired same-process comparison.

The paired benchmark is the primary before/after evidence; separate full-matrix runs showed substantial host variance and are retained as raw artifacts. No result is presented as an SLO. The profile call count fell from about 1.58 million to 1.23 million in the 180-day single-product sample; `iterrows()` callers after the change were in Random Forest and Seasonal Naive model code rather than the domain conversion path. Walk-forward candidate fitting remains the dominant cost.

## Quality and selection equivalence

The 450-row synthetic quality output before and after optimization matched exactly for candidate status, MAE, RMSE, WAPE, bias, selection status, selected model, and baseline metrics. All 90 deterministic pattern/horizon/product cases remained in the same order. New-product cases retained all six no-eligible outcomes at 7- and 14-day horizons. Regression tests independently compare the shared-frame evaluator result with the ordinary evaluator result and compare optimized advanced forecasts with the pre-change sequence of evaluation, selection, full-history regularization, and final dispatch.

The benchmark matrix also retained identical selection distributions, status distributions, and fallback counts in all paired scenarios. No forecasting quality metric, candidate, fit, or evaluation fold was removed.

## 100-product timeout boundary

The measured 100 × 30 controlled run completed in 29.621 seconds for Python handler logic alone, with 25.704 seconds in walk-forward evaluation, 1.514 seconds final fit/prediction, 0.534 seconds preparation, 195.2 MB sampled peak process RSS, and 3.48 MB tracemalloc peak. It produced 20 moving-average fallbacks among 100 product forecasts, primarily cases with no eligible candidate. The existing request cap of 25 products is retained. A single 100-product run leaves no practical margin under the 30-second Express timeout and is rejected before forecasting in production.

## Request body limits

- Public ingress: Nginx `client_max_body_size 1m`, matching Express `express.json({ limit: '1mb' })`. The 1 MiB public API cap is above the previous implicit Express 100 KiB parser default. Frontend AI routes send product IDs and options, while Express fetches sales history itself.
- Internal AI service: 16 MiB ASGI cap on all protected business prefixes, checked against Content-Length before body parsing and enforced while receiving chunked bodies. The compact 100,000-row synthetic payload is 16,200,011 bytes, below the cap; larger requests receive a JSON 413 before Pydantic parses them.
- Nginx is the only checked-in public reverse proxy (`apps/web/nginx.conf`). Any external load balancer/CDN must enforce a compatible 1 MiB public cap. The AI container has no published host port in Compose; the ASGI cap protects internal callers independently.

Limits reject; they never silently truncate or skip rows. The Express parser error handler and FastAPI middleware return clear 413 responses. Security JWT verification and business-route protection remain in place.

## Operational recommendation

Keep the 30-second timeout and current 25-product, 730-day per-product, and 1,500 aggregate product-day admission limits. The local concurrency measurements are in [production load validation](PRODUCTION_LOAD_VALIDATION.md). They do not establish target-container capacity. Do not increase per-organization concurrency (currently four); require a deployment-specific load test and global admission/load-shedding policy before scaling out request concurrency. Larger batch forecasting should move to an explicitly approved asynchronous job architecture rather than longer synchronous timeouts.

## Artifacts and caveats

Reproducible scripts and before/after JSON/CSV are under `apps/ai-service/benchmarks/`. Results are local Windows development-machine measurements on deterministic synthetic data, not production SLOs. RSS is sampled every 10 ms; p95 is not computed in the serial benchmark. Concurrent load p95 uses 20 requests but remains loopback-only. See [retail backtest protocol](RETAIL_BACKTEST_PROTOCOL.md) for production-quality validation requirements.
