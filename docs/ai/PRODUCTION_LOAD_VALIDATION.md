# Forecast API production-load validation

## Test boundary

The reproducible harness is `apps/ai-service/benchmarks/concurrent_load.py`. It starts a local Uvicorn server on loopback, authenticates each call with a fresh, process-local test credential, and sends deterministic synthetic prepared datasets. The workload is 20 requests per concurrency group, with a barrier to synchronize each wave. It reports request latency mean/median/p95, throughput, process CPU seconds, Python allocation peak, sampled process RSS delta, HTTP failures, fallback count, and selection statuses.

This validates the local FastAPI/Uvicorn stack only. It excludes Express, Nginx, SQLite, deployed container CPU/memory quotas, real network, and other tenants. The recorded host is Windows 11, Python 3.15, 16 logical CPUs, approximately 15.82 GiB RAM. p95 has 20 observations per group. RSS is a 10 ms sample and can miss brief peaks; process CPU seconds are aggregate CPU time over the group, not utilization percentage.

## Results

| Products × days | Concurrent requests | Mean | Median | p95 | Throughput | CPU seconds / group | Python peak | Sampled RSS increase | Failures | Forecast fallbacks |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 × 30 | 1 | 0.362 s | 0.361 s | 0.389 s | 2.76 req/s | 7.20 s | 1.47 MiB | 3.20 MiB | 0 | 0 |
| 1 × 30 | 2 | 0.681 s | 0.680 s | 0.710 s | 2.93 req/s | 6.97 s | 2.40 MiB | 1.49 MiB | 0 | 0 |
| 1 × 30 | 5 | 1.792 s | 1.774 s | 1.922 s | 2.77 req/s | 7.27 s | 3.33 MiB | 2.99 MiB | 0 | 0 |
| 5 × 30 | 1 | 1.414 s | 1.405 s | 1.511 s | 0.71 req/s | 28.33 s | 1.90 MiB | 3.62 MiB | 0 | 20 |
| 5 × 30 | 2 | 3.006 s | 2.786 s | 4.662 s | 0.66 req/s | 30.39 s | 2.04 MiB | 1.65 MiB | 0 | 20 |
| 5 × 30 | 5 | 8.097 s | 7.168 s | 10.987 s | 0.61 req/s | 32.75 s | 3.85 MiB | 5.07 MiB | 0 | 20 |

All 120 requests returned HTTP 200 with no request errors or timeouts. In the 5-product case the same 20 fallback forecasts occurred at each concurrency setting; they are explicit forecasting outcomes for short history, not transport failures. Higher concurrency increased latency and slightly reduced throughput for the 5-product workload, consistent with CPU-bound synchronous Python execution. The measured RSS deltas are process-level sampled changes and do not include a container memory limit.

## Interpretation and policy

- Five simultaneous 5 × 30 requests completed on this development host with an 11.0-second p95, but throughput did not improve over serial work. This does not establish production capacity.
- Keep the existing 30-second Express AI timeout. A timeout increase would hide queueing and reduce failure clarity.
- Keep the existing 25-product, 730-day per-product, and 1,500 product-day route limits. The 25 × 30 serial run is about 6.7 seconds after the optimization; the 100 × 30 controlled run is still about 29.6 seconds, leaving effectively no allowance for Express serialization, network, contention, or noisy neighbors.
- Existing API configuration limits same-organization AI concurrency to four. Do not raise it. Current evidence does not establish a safe global per-process limit across organizations; deployment owners should apply global admission control/load shedding at the API/AI gateway and load-test on the intended container CPU/memory quota before increasing tenant concurrency.
- The 10-concurrent-request scenario was not run. Five is the bounded test maximum; no inference is made about 10.
- For sustained workloads above the 25-product/request boundary, use a future asynchronous job design with tenant-scoped job ownership, bounded queue depth, cancellation, idempotency, and result retention. No queue was added here.

## Reproduction

From `apps/ai-service`, run:

```powershell
.venv\Scripts\python.exe -m benchmarks.concurrent_load --products 1 --history-days 30 --concurrency 1,2,5 --requests-per-scenario 20 --output benchmarks\results\load_1product_30days.json
.venv\Scripts\python.exe -m benchmarks.concurrent_load --products 5 --history-days 30 --concurrency 1,2,5 --requests-per-scenario 20 --output benchmarks\results\load_5products_30days.json
```

The harness rejects concurrency above five, histories/products above current route limits, and more than 100 requests per group. It uses only a synthetic test credential and restores the prior process environment without printing it.
