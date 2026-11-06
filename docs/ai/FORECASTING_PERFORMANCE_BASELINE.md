# Forecasting performance baseline

## Scope and method

This report records a serial, deterministic benchmark of the FastAPI forecast handler and its Python stages. The input is controlled synthetic retail data, not production traffic. Preparation is timed separately from forecasting. The combined handler path includes the legacy basic forecast/evaluation and advanced per-product walk-forward selection and forecast. It does not include HTTP transport, JWT verification, Express, or database access, so it is not an end-to-end SLO measurement.

The harness is `apps/ai-service/benchmarks/forecasting_benchmark.py`; run it from `apps/ai-service` with the service virtual environment. Results are saved under `apps/ai-service/benchmarks/results/`. The recorded run used three repeats for the scenario matrix, one warm-up, deterministic seeds, and serial execution. The standalone 100,000-row preparation case was also repeated. p95 is intentionally omitted: three samples do not support a useful p95 estimate. RSS is sampled at 10 ms intervals using Windows process APIs and may miss brief peaks; tracemalloc reports Python allocations and excludes native allocations.

## Environment

- Python 3.15.0, Windows 11, AMD64 Family 25 Model 68 Stepping 1
- 16 logical CPUs; approximately 15.82 GiB installed RAM
- NumPy 2.5.4, pandas 3.1.0, scikit-learn 1.9.1, Pydantic 2.14.1, FastAPI 0.162.0
- No uncontrolled parallel benchmark workers

## Combined active-handler results

The table gives mean combined execution time over three synthetic scenarios per row. “Advanced / product” is average per-product advanced work; selection counts are aggregated across repeats. The 500-product case was not run because even 100 products exceeded the existing 30-second upstream timeout in the harness.

| Products | History days | Combined mean | Dataset prep mean | Walk-forward mean | Final champion fit/predict mean | Python peak | Sampled peak RSS | Fallbacks |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 30 | 0.362 s | 0.024 s | 0.295 s | 0.026 s | 0.23 MiB | 185.3 MiB | 0 |
| 10 | 30 | 3.022 s | 0.068 s | 2.581 s | 0.184 s | 0.81 MiB | 187.4 MiB | 2 |
| 25 | 30 | 7.439 s | 0.117 s | 6.415 s | 0.389 s | 1.24 MiB | 189.0 MiB | 5 |
| 50 | 30 | 14.772 s | 0.218 s | 12.833 s | 0.734 s | 2.02 MiB | 191.1 MiB | 10 |
| 100 | 30 | 32.098 s | 0.510 s | 27.982 s | 1.504 s | 3.51 MiB | 196.8 MiB | 20 |
| 1 | 90 | 2.373 s | 0.040 s | 2.294 s | 0.001 s | 0.86 MiB | 197.1 MiB | 0 |
| 1 | 180 | 2.900 s | 0.053 s | 2.793 s | 0.001 s | 0.95 MiB | 197.1 MiB | 0 |
| 1 | 365 | 3.739 s | 0.072 s | 3.526 s | 0.053 s | 1.37 MiB | 197.3 MiB | 0 |
| 1 | 730 | 5.753 s | 0.113 s | 4.716 s | 0.750 s | 1.98 MiB | 198.5 MiB | 0 |
| 5 | 730 | 22.731 s | 0.260 s | 20.780 s | 0.921 s | 3.04 MiB | 199.4 MiB | 0 |

The 5 × 730 workload is a controlled benchmark only; the production aggregate product-days limit below rejects it. Results for different scenarios should not be compared as if all synthetic products had identical model eligibility or convergence behavior. The benchmark JSON contains each repeat and stage result.

## Raw input preparation

Preparing 100,000 synthetic sales rows averaged 9.078 seconds, with approximately 48.7 MiB traced Python peak and 293.4 MiB sampled process peak RSS (including loaded application baseline). This is bounded preprocessing, not a safe proof for arbitrary larger JSON bodies.

## Findings and limits

- Walk-forward evaluation dominates the active handler at increasing product counts. The 100-product mean is 32.1 seconds, above the API's 30-second upstream timeout.
- The 25-product, 30-day mean was 7.4 seconds on this machine. The 25-product and total product-days admission limits are conservative initial boundaries, not a cross-machine capacity guarantee.
- Final model fitting/prediction grows with history and is material for a 730-day Random Forest case.
- RSS changes are modest in this sample, but the recorded RSS includes the resident service process and its sampler can miss short peaks. Python traced allocation alone is not total memory.
- Repeated legacy basic evaluation plus advanced walk-forward work remains for backwards-compatible response fields. This benchmark measures that duplication but does not remove it.
- Per-product timing is highly variable; do not multiply one scenario into a production capacity claim.

## Interpretation

These results are engineering measurements on a single Windows host with synthetic inputs. They are not production latency, throughput, capacity, or accuracy claims. Re-run on representative deployment hardware and payload distributions before setting service SLOs.
