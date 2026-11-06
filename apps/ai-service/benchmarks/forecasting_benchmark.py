"""Serial, reproducible synthetic-data benchmark for the active forecast pipeline.

Run from ``apps/ai-service`` with ``.venv/Scripts/python -m benchmarks.forecasting_benchmark``.
Benchmark results are engineering measurements, not production SLO or accuracy claims.
"""

from __future__ import annotations

import argparse
import csv
import importlib.metadata
import json
import os
import platform
import statistics
import sys
import threading
import time
import tracemalloc
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

from benchmarks.retail_data import make_dataset, make_raw_sales_records, make_series
from app.api import forecasting as forecast_api
from app.schemas.forecasting import ForecastRequest
from app.services.forecasting import evaluation as evaluation_module
from app.services.forecasting import advanced_service as advanced_module
from app.services.forecasting.service import forecast_demand
from app.services.dataset_preparation import prepare_demand_dataset

PRODUCT_COUNTS = (1, 10, 50, 100, 500)
HISTORY_LENGTHS = (30, 90, 180, 365, 730)
RESULTS_DIR = Path(__file__).resolve().parent / "results"


def _memory_status() -> int | None:
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes

        class Counters(ctypes.Structure):
            _fields_ = [
                ("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        counters = Counters()
        counters.cb = ctypes.sizeof(counters)
        get_process = ctypes.windll.kernel32.GetCurrentProcess
        get_process.restype = wintypes.HANDLE
        get_memory = ctypes.windll.psapi.GetProcessMemoryInfo
        get_memory.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
        get_memory.restype = wintypes.BOOL
        process = get_process()
        if get_memory(process, ctypes.byref(counters), counters.cb):
            return int(counters.WorkingSetSize)
        return None
    try:
        import resource
        value = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        return int(value * (1024 if sys.platform != "darwin" else 1))
    except (ImportError, AttributeError, OSError):
        return None


def measured_call(fn: Callable, repeats: int, warmups: int = 1) -> dict:
    failures: list[str] = []
    for _ in range(warmups):
        try:
            fn()
        except Exception as exc:
            failures.append(f"{type(exc).__name__}: {exc}")
    durations: list[float] = []
    python_peaks: list[int] = []
    rss_deltas: list[int | None] = []
    rss_peaks: list[int | None] = []
    for _ in range(repeats):
        baseline_rss = _memory_status()
        peak_rss = [baseline_rss]
        stop = threading.Event()

        def sample_rss():
            while not stop.is_set():
                current = _memory_status()
                if current is not None and (peak_rss[0] is None or current > peak_rss[0]):
                    peak_rss[0] = current
                stop.wait(0.01)

        sampler = threading.Thread(target=sample_rss, daemon=True)
        sampler.start()
        tracemalloc.start()
        started = time.perf_counter()
        try:
            fn()
            durations.append(time.perf_counter() - started)
            _, peak_python = tracemalloc.get_traced_memory()
            python_peaks.append(peak_python)
        except Exception as exc:
            durations.append(time.perf_counter() - started)
            failures.append(f"{type(exc).__name__}: {exc}")
        finally:
            tracemalloc.stop()
            stop.set()
            sampler.join()
        rss_peaks.append(peak_rss[0])
        rss_deltas.append(
            max(0, peak_rss[0] - baseline_rss)
            if peak_rss[0] is not None and baseline_rss is not None else None
        )
    sorted_ms = sorted(value * 1000 for value in durations)
    p95 = None
    if len(sorted_ms) >= 20 and not failures:
        p95 = sorted_ms[min(len(sorted_ms) - 1, int(0.95 * (len(sorted_ms) - 1)))]
    rss_values = [value for value in rss_deltas if value is not None]
    return {
        "samples": len(durations),
        "successful_samples": repeats - len(failures),
        "failures": failures,
        "mean_ms": statistics.mean(durations) * 1000 if durations else None,
        "median_ms": statistics.median(durations) * 1000 if durations else None,
        "p95_ms": p95,
        "throughput_requests_per_second": 1 / statistics.mean(durations) if durations and not failures else None,
        "peak_python_bytes_max": max(python_peaks, default=0),
        "sampled_rss_delta_bytes_max": max(rss_values) if rss_values else None,
        "sampled_peak_rss_bytes_max": max((value for value in rss_peaks if value is not None), default=None),
        "durations_ms": sorted_ms,
    }


def host_facts() -> dict:
    ram_bytes = None
    if os.name == "nt":
        import ctypes

        class MemoryStatus(ctypes.Structure):
            _fields_ = [
                ("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
            ]

        status = MemoryStatus()
        status.dwLength = ctypes.sizeof(status)
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
            ram_bytes = status.ullTotalPhys
    try:
        versions = {
            package: importlib.metadata.version(package)
            for package in ("numpy", "pandas", "scikit-learn", "pydantic", "fastapi")
        }
    except importlib.metadata.PackageNotFoundError:
        versions = {}
    return {
        "python": sys.version,
        "platform": platform.platform(),
        "processor": platform.processor() or platform.machine(),
        "logical_cpu_count": os.cpu_count(),
        "installed_ram_bytes": ram_bytes,
        "packages": versions,
    }


def _forecast_request(sales, horizon=7):
    return ForecastRequest(
        sales=sales,
        forecastHorizonDays=horizon,
        evalHorizonDays=7,
        windowDays=7,
        runEvaluation=True,
    )


def benchmark_scenario(product_count: int, history_days: int, repeats: int) -> dict:
    dataset = make_dataset(product_count, history_days)
    raw_sales = [
        {
            "productId": series.productId,
            "quantity": observation.observedQuantity,
            "soldAt": f"{observation.date}T12:00:00Z",
            "unitPriceInCents": 100,
            "totalPriceInCents": observation.observedQuantity * 100,
        }
        for series in dataset.products
        for observation in series.observations
    ]
    request = _forecast_request(raw_sales)
    stage_times: list[dict[str, float]] = []
    per_product_times: list[float] = []
    original_evaluate = advanced_module.evaluate_models_walk_forward
    original_dispatch = advanced_module._dispatch_full_model
    original_route_advanced = forecast_api.forecast_product_advanced
    original_limits = (
        forecast_api.MAX_FORECAST_PRODUCTS,
        forecast_api.MAX_HISTORY_DAYS_PER_PRODUCT,
        forecast_api.MAX_TOTAL_HISTORY_DAYS,
    )
    # Controlled benchmark scenarios may exceed production admission limits.
    forecast_api.MAX_FORECAST_PRODUCTS = max(original_limits[0], product_count)
    forecast_api.MAX_HISTORY_DAYS_PER_PRODUCT = max(original_limits[1], history_days)
    forecast_api.MAX_TOTAL_HISTORY_DAYS = max(original_limits[2], product_count * history_days)
    last_response = []

    def timed_evaluate(*args, **kwargs):
        start = time.perf_counter()
        try:
            return original_evaluate(*args, **kwargs)
        finally:
            stage_times[-1]["walk_forward_evaluation_ms"] += (time.perf_counter() - start) * 1000

    def timed_dispatch(*args, **kwargs):
        start = time.perf_counter()
        try:
            return original_dispatch(*args, **kwargs)
        finally:
            stage_times[-1]["final_champion_fit_and_forecast_ms"] += (time.perf_counter() - start) * 1000

    def timed_product_forecast(*args, **kwargs):
        start = time.perf_counter()
        try:
            return original_route_advanced(*args, **kwargs)
        finally:
            per_product_times.append((time.perf_counter() - start) * 1000)

    def run_active():
        stage_times.append({"walk_forward_evaluation_ms": 0.0, "final_champion_fit_and_forecast_ms": 0.0})
        response = forecast_api.generate_forecast(request)
        last_response[:] = [response]
        return response

    # Warm-up the relevant kernels before recording active API samples.
    original_evaluate_fn = advanced_module.evaluate_models_walk_forward
    original_dispatch_fn = advanced_module._dispatch_full_model
    advanced_module.evaluate_models_walk_forward = timed_evaluate
    advanced_module._dispatch_full_model = timed_dispatch
    forecast_api.forecast_product_advanced = timed_product_forecast
    try:
        active = measured_call(run_active, repeats=repeats, warmups=1)
        preparation = measured_call(
            lambda: prepare_demand_dataset(raw_sales), repeats=repeats, warmups=1
        )
        baseline = measured_call(
            lambda: forecast_demand(dataset, forecast_horizon_days=7, window_days=7,
                                    run_evaluation=True, eval_horizon_days=7),
            repeats=repeats,
            warmups=1,
        )
        # Stage totals are sampled per product for active calls; exclude the warm-up call.
        recorded_stages = stage_times[1:]
        active["stage_means_ms"] = {
            name: statistics.mean([sample[name] for sample in recorded_stages])
            if recorded_stages else 0.0
            for name in ("walk_forward_evaluation_ms", "final_champion_fit_and_forecast_ms")
        }
        advanced_only = {
            "mean_ms": sum(active["stage_means_ms"].values()),
            "per_product_mean_ms": (
                sum(active["stage_means_ms"].values()) / product_count if product_count else 0
            ),
        }
        chosen: dict[str, int] = {}
        statuses: dict[str, int] = {}
        fallback_count = 0
        result = last_response[-1] if last_response else None
        if result is None:
            return {
                "product_count": product_count,
                "history_days": history_days,
                "seed": 7308,
                "synthetic": True,
                "scenario_status": "failed",
                "combined_active_api": active,
                "dataset_preparation": preparation,
                "basic": baseline,
                "advanced_stage_approximation": {
                    "mean_ms": sum(active["stage_means_ms"].values()),
                },
                "per_product_combined_mean_ms": None,
                "fallback_count": None,
                "model_selection_distribution": {},
                "selection_status_distribution": {},
            }
        for forecast in result.forecasts:
            chosen[forecast.modelName] = chosen.get(forecast.modelName, 0) + 1
            status = forecast.selectionStatus or "advanced_error"
            statuses[status] = statuses.get(status, 0) + 1
            fallback_count += int(forecast.fallbackUsed)
        return {
            "product_count": product_count,
            "history_days": history_days,
            "seed": 7308,
            "synthetic": True,
            "scenario_status": "completed",
            "basic": baseline,
            "dataset_preparation": preparation,
            "advanced_stage_approximation": advanced_only,
            "combined_active_api": active,
            "per_product_combined_mean_ms": active["mean_ms"] / product_count if product_count else 0,
            "per_product_advanced_ms": {
                "mean": statistics.mean(per_product_times[product_count:]) if per_product_times[product_count:] else None,
                "median": statistics.median(per_product_times[product_count:]) if per_product_times[product_count:] else None,
                "p95": (
                    sorted(per_product_times[product_count:])[int(0.95 * (len(per_product_times[product_count:]) - 1))]
                    if len(per_product_times[product_count:]) >= 20 else None
                ),
                "samples": len(per_product_times[product_count:]),
            },
            "fallback_count": fallback_count,
            "model_selection_distribution": chosen,
            "selection_status_distribution": statuses,
        }
    finally:
        advanced_module.evaluate_models_walk_forward = original_evaluate_fn
        advanced_module._dispatch_full_model = original_dispatch_fn
        forecast_api.forecast_product_advanced = original_route_advanced
        (
            forecast_api.MAX_FORECAST_PRODUCTS,
            forecast_api.MAX_HISTORY_DAYS_PER_PRODUCT,
            forecast_api.MAX_TOTAL_HISTORY_DAYS,
        ) = original_limits


def candidate_benchmark(history_days: int, repeats: int) -> list[dict]:
    from app.services.forecasting.evaluation import evaluate_models_walk_forward
    from app.services.forecasting.models.exponential_smoothing import (
        HoltLinearTrendModel, SimpleExponentialSmoothingModel,
    )
    from app.services.forecasting.models.random_forest import RandomForestDemandModel
    from app.services.forecasting.models.seasonal_naive import SeasonalNaiveModel
    from app.services.forecasting.service import forecast_product

    series = make_series(1, history_days, seed=7308, pattern="weekly_seasonal")
    candidate_names = (
        "moving_average", "seasonal_naive", "simple_exponential_smoothing", "holt_linear", "random_forest"
    )
    model_factories = {
        "seasonal_naive": SeasonalNaiveModel,
        "simple_exponential_smoothing": SimpleExponentialSmoothingModel,
        "holt_linear": HoltLinearTrendModel,
        "random_forest": RandomForestDemandModel,
    }
    results = []
    for name in candidate_names:
        if name == "moving_average":
            fit_time = {"mean_ms": 0.0, "median_ms": 0.0, "samples": repeats}
            predict_time = measured_call(
                lambda: forecast_product(series, forecast_horizon_days=7, run_evaluation=False),
                repeats=repeats, warmups=1,
            )
        else:
            def fit_model():
                model = model_factories[name]()
                model.fit(series)
                return model

            fit_time = measured_call(fit_model, repeats=repeats, warmups=1)
            model = fit_model()
            predict_time = measured_call(lambda: model.predict(7), repeats=repeats, warmups=1)

        evaluation_time = measured_call(
            lambda: evaluate_models_walk_forward(
                series, candidate_models=(name,), eval_horizon_days=7, num_folds=3
            ),
            repeats=repeats, warmups=1,
        )
        result = evaluate_models_walk_forward(
            series, candidate_models=(name,), eval_horizon_days=7, num_folds=3
        ).models[name]
        results.append({
            "model": name,
            "fit": fit_time,
            "predict": predict_time,
            "walk_forward_evaluation": evaluation_time,
            "eligibility_status": result.status,
            "fold_count": result.foldCount,
            "mae": result.mae,
            "rmse": result.rmse,
            "wape": result.wape,
            "reason": result.reason,
        })
    return results


def raw_input_preparation_benchmark(record_count: int, repeats: int) -> dict:
    records = make_raw_sales_records(record_count)
    return {
        "record_count": record_count,
        "synthetic": True,
        "preparation": measured_call(
            lambda: prepare_demand_dataset(records), repeats=repeats, warmups=1
        ),
    }


def run(args) -> dict:
    product_counts = [int(v) for v in args.products.split(",") if v]
    history_lengths = [int(v) for v in args.histories.split(",") if v]
    rows = []
    for count in product_counts:
        rows.append(benchmark_scenario(count, args.product_count_history, args.repeats))
    for history in history_lengths:
        rows.append(benchmark_scenario(1, history, args.repeats))
    if args.max_workload:
        rows.append(benchmark_scenario(args.max_workload_products, args.max_workload_history, 1))
    document = {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "environment": host_facts(),
        "method": {
            "seed": 7308,
            "warmups": 1,
            "repeats": args.repeats,
            "parallelism": 1,
            "synthetic_only": True,
            "p95_requires_at_least_20_repeats": True,
            "memory_note": "Python allocator peak and sampled process RSS delta; RSS sampling every 10ms may miss brief peaks.",
        },
        "scenarios": rows,
        "raw_sales_preparation_limit_test": raw_input_preparation_benchmark(
            args.raw_sales_records, args.repeats
        ),
        "candidate_comparison": candidate_benchmark(args.candidate_history, args.repeats),
    }
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    RESULTS_DIR.joinpath("forecasting_performance.json").write_text(
        json.dumps(document, indent=2, allow_nan=False), encoding="utf-8"
    )
    with RESULTS_DIR.joinpath("forecasting_performance.csv").open("w", newline="", encoding="utf-8") as handle:
        fields = ["product_count", "history_days", "basic_mean_ms", "advanced_eval_and_final_ms",
                  "combined_mean_ms", "per_product_combined_mean_ms", "peak_python_bytes",
                  "sampled_rss_delta_bytes", "fallback_count", "model_selection_distribution"]
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        for item in rows:
            writer.writerow({
                "product_count": item["product_count"], "history_days": item["history_days"],
                "basic_mean_ms": round(item["basic"]["mean_ms"], 3),
                "advanced_eval_and_final_ms": round(item["advanced_stage_approximation"]["mean_ms"], 3),
                "combined_mean_ms": round(item["combined_active_api"]["mean_ms"], 3),
                "per_product_combined_mean_ms": round(item["per_product_combined_mean_ms"], 3),
                "peak_python_bytes": item["combined_active_api"]["peak_python_bytes_max"],
                "sampled_rss_delta_bytes": item["combined_active_api"]["sampled_rss_delta_bytes_max"],
                "fallback_count": item["fallback_count"],
                "model_selection_distribution": json.dumps(item["model_selection_distribution"], sort_keys=True),
            })
    return document


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--products", default="1,10,50")
    parser.add_argument("--histories", default="30,90,180,365,730")
    parser.add_argument("--product-count-history", type=int, default=30)
    parser.add_argument("--candidate-history", type=int, default=180)
    parser.add_argument("--raw-sales-records", type=int, default=100_000)
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--max-workload", action="store_true")
    parser.add_argument("--max-workload-products", type=int, default=50)
    parser.add_argument("--max-workload-history", type=int, default=730)
    args = parser.parse_args()
    if args.repeats < 1:
        parser.error("--repeats must be >= 1")
    result = run(args)
    print(json.dumps({
        "result_file": str(RESULTS_DIR / "forecasting_performance.json"),
        "scenario_count": len(result["scenarios"]),
        "environment": result["environment"],
    }, indent=2))


if __name__ == "__main__":
    main()
