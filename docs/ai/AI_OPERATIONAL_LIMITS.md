# AI forecasting operational limits

## Evidence

On the measured host, the combined active Python handler averaged 7.44 seconds for 25 products × 30 days, 14.77 seconds for 50 × 30, and 32.10 seconds for 100 × 30. A five-product, 730-day case averaged 22.73 seconds and is rejected by the aggregate limit. The upstream timeout is 30 seconds. These are serial synthetic measurements and do not account for concurrent request contention or transport/auth overhead.

## Current admission controls

The forecast route rejects requests with HTTP 413 and a clear detail; it never truncates rows or silently skips products.

| Limit | Configured value | Evidence and rationale |
|---|---:|---|
| Products per request | 25 | At 25 × 30, the measured handler averaged 7.44 seconds; 50 × 30 averaged 14.77 seconds. This leaves some single-request headroom under 30 seconds but is not a concurrency guarantee. |
| History span per product | 730 days | This bounds individual history work; one product at 730 days averaged 5.75 seconds. No evidence justified accepting longer histories. |
| Sum of product-history days | 1,500 | Prevents multiplying long histories across products. The 5 × 730 workload (3,650 product-days) took 22.73 seconds. 1,500 is a conservative workload boundary; deployments should validate it under concurrent load. |
| Raw sales rows | 100,000 | Preparation measured about 9.08 seconds and 293.4 MiB sampled peak RSS at this size, including process baseline. This is an observed upper test point, not a safe arbitrary-body limit. |
| Forecast horizon | Existing schema constraint | Kept unchanged for API compatibility; invalid values remain schema validation errors. |

History limits use the prepared series span. Missing calendar days are not silently discarded from time ordering. Requests over any cap are rejected explicitly; only missing-date fill behavior already established by dataset preparation remains in effect.

## Reliability guidance

- 500 products were not benchmarked because 100 already exceeded the upstream timeout; do not admit workloads of that size.
- Product-count and product-days limits do not by themselves protect against a huge HTTP body being parsed before route-level row-count validation. Configure an ingress/request-body limit in the deployment gateway before production; select it using serialized payload measurements and concurrency tests.
- This benchmark ran one request at a time. Concurrent request admission should be load-tested before increasing limits.
- Do not convert candidate or infrastructure errors to invented forecasts. The current explicit fallback indicator applies only to supported forecast fallback behavior.
- Revisit the limits on target Linux/container hardware and with representative payload sizes. Maintain headroom below the Express timeout.

## Reproduction

Run `python -m benchmarks.forecasting_benchmark` from `apps/ai-service`. The harness includes a `--max-workload` option for controlled 5 × 730 work; production route caps are restored after each benchmark case.
