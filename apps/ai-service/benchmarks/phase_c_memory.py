"""Bounded memory profile for synthetic AI-service forecasting requests.

Run from apps/ai-service and choose a new --output path for every run. The
profile does not force garbage collection and does not access business data.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import statistics
import threading
import time
import tracemalloc
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

from app.api.forecasting import generate_forecast
from app.schemas.forecasting import ForecastRequest
from app.services.dataset_preparation import prepare_demand_dataset
from app.services.forecasting.advanced_service import (
    _dispatch_full_model,
)
from app.services.forecasting.evaluation import (
    _df_to_product_demand_series,
    evaluate_models_walk_forward,
)
from app.services.forecasting.features import regularize_daily_series
from app.services.forecasting.selector import select_champion
from benchmarks.forecasting_benchmark import _memory_status
from benchmarks.retail_data import make_dataset


def _response_signature(response) -> str:
    forecasts = [
        {
            "productId": item.productId,
            "modelName": item.modelName,
            "selectionStatus": item.selectionStatus,
            "selectedModel": item.selectedModel,
            "fallbackUsed": item.fallbackUsed,
            "advancedEvaluation": (
                item.advancedEvaluation.model_dump(mode="json")
                if item.advancedEvaluation else None
            ),
            "predictions": [point.model_dump(mode="json") for point in item.predictions],
        }
        for item in response.forecasts
    ]
    canonical = json.dumps(forecasts, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _measure(name: str, operation: Callable, summarize: Callable) -> dict:
    rss_before = _memory_status()
    sampled_peak = [rss_before]
    stop_sampler = threading.Event()

    def sample_rss() -> None:
        while not stop_sampler.is_set():
            rss = _memory_status()
            if rss is not None and (sampled_peak[0] is None or rss > sampled_peak[0]):
                sampled_peak[0] = rss
            stop_sampler.wait(0.01)

    tracemalloc.start()
    python_before = tracemalloc.get_traced_memory()[0]
    sampler = threading.Thread(target=sample_rss, daemon=True)
    sampler.start()
    started = time.perf_counter()
    try:
        value = operation()
        duration_ms = (time.perf_counter() - started) * 1000
        summary = summarize(value)
        del value
        python_after_release, python_peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
        stop_sampler.set()
        sampler.join()
    rss_after = _memory_status()
    return {
        "stage": name,
        "duration_ms": duration_ms,
        "python_current_before_bytes": python_before,
        "python_current_after_release_bytes": python_after_release,
        "python_peak_bytes": python_peak,
        "python_growth_after_release_bytes": python_after_release - python_before,
        "rss_before_bytes": rss_before,
        "rss_after_bytes": rss_after,
        "rss_growth_bytes": rss_after - rss_before if rss_after is not None and rss_before is not None else None,
        "rss_sampled_peak_bytes": sampled_peak[0],
        "summary": summary,
    }


def run(history_days: int = 730, repeated_requests: int = 10) -> dict:
    dataset = make_dataset(1, history_days)
    series = dataset.products[0]
    raw_sales = [
        {
            "productId": series.productId,
            "quantity": observation.observedQuantity,
            "soldAt": f"{observation.date}T12:00:00Z",
            "unitPriceInCents": 100,
            "totalPriceInCents": observation.observedQuantity * 100,
        }
        for observation in series.observations
    ]
    payload = ForecastRequest(
        dataset=dataset,
        forecastHorizonDays=7,
        evalHorizonDays=7,
        windowDays=7,
        runEvaluation=True,
    )

    stages = []
    stages.append(_measure(
        "dataset_preparation",
        lambda: prepare_demand_dataset(raw_sales),
        lambda value: {"products": value.productCount, "observations": sum(p.observationCount for p in value.products)},
    ))
    stages.append(_measure(
        "walk_forward_evaluation",
        lambda: evaluate_models_walk_forward(series, eval_horizon_days=7, num_folds=3, window_days=7),
        lambda value: {"completed_folds": value.completedFolds, "candidate_count": len(value.models), "statuses": {name: model.status for name, model in value.models.items()}},
    ))

    evaluation = evaluate_models_walk_forward(series, eval_horizon_days=7, num_folds=3, window_days=7)
    selection = select_champion(evaluation)
    regularized = regularize_daily_series(series, missing_date_policy="impute_zero")
    full_series = _df_to_product_demand_series(regularized)
    selected_model = selection.selected_model or selection.fallback_model
    if selected_model is not None:
        stages.append(_measure(
            "final_model_fit_and_forecast",
            lambda: _dispatch_full_model(
                model_name=selected_model,
                series=full_series,
                horizon_days=7,
                window_days=7,
                stockout_periods=None,
                missing_date_policy="impute_zero",
                censor_confirmed_stockouts=True,
                censor_suspected_stockouts=False,
            ),
            lambda points: {"selected_model": selected_model, "forecast_points": len(points)},
        ))
    stages.append(_measure(
        "full_forecast_response_construction",
        lambda: generate_forecast(payload),
        lambda value: {"products": value.productCount, "response_signature": _response_signature(value)},
    ))

    # Warm the request path before tracking growth. No explicit GC is run;
    # every response is released by dropping its local reference.
    warmup = generate_forecast(payload)
    del warmup
    repeated = []
    tracemalloc.start()
    rss_sampler_stop = threading.Event()
    rss_peak = [_memory_status()]

    def sample_repeated_rss() -> None:
        while not rss_sampler_stop.is_set():
            current = _memory_status()
            if current is not None and (rss_peak[0] is None or current > rss_peak[0]):
                rss_peak[0] = current
            rss_sampler_stop.wait(0.01)

    rss_sampler = threading.Thread(target=sample_repeated_rss, daemon=True)
    rss_sampler.start()
    try:
        for index in range(repeated_requests):
            rss_before = _memory_status()
            tracemalloc.reset_peak()
            python_before = tracemalloc.get_traced_memory()[0]
            started = time.perf_counter()
            response = generate_forecast(payload)
            duration_ms = (time.perf_counter() - started) * 1000
            signature = _response_signature(response)
            del response
            python_after = tracemalloc.get_traced_memory()[0]
            _, peak_python = tracemalloc.get_traced_memory()
            rss_after = _memory_status()
            repeated.append({
                "request_index": index + 1,
                "duration_ms": duration_ms,
                "python_current_before_bytes": python_before,
                "python_current_after_release_bytes": python_after,
                "python_growth_bytes": python_after - python_before,
                "python_peak_bytes": peak_python,
                "rss_before_bytes": rss_before,
                "rss_after_bytes": rss_after,
                "rss_growth_bytes": rss_after - rss_before if rss_before is not None and rss_after is not None else None,
                "response_signature": signature,
            })
    finally:
        tracemalloc.stop()
        rss_sampler_stop.set()
        rss_sampler.join()

    return {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "synthetic_only": True,
        "products": 1,
        "history_days": history_days,
        "repeated_requests": repeated_requests,
        "gc_forced": False,
        "memory_note": "tracemalloc tracks Python allocations; RSS includes native libraries and runtime. RSS peak sampled every 10 ms.",
        "stages": stages,
        "repeated_request_memory": repeated,
        "repeated_request_summary": {
            "median_duration_ms": statistics.median(item["duration_ms"] for item in repeated),
            "median_python_growth_bytes": statistics.median(item["python_growth_bytes"] for item in repeated),
            "median_rss_growth_bytes": statistics.median(
                item["rss_growth_bytes"] for item in repeated if item["rss_growth_bytes"] is not None
            ) if any(item["rss_growth_bytes"] is not None for item in repeated) else None,
            "rss_sampled_peak_bytes": rss_peak[0],
            "response_signature_count": len({item["response_signature"] for item in repeated}),
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--history-days", type=int, default=730)
    parser.add_argument("--repeated-requests", type=int, default=10)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if not 1 <= args.history_days <= 730:
        parser.error("history-days must be between 1 and 730")
    if not 1 <= args.repeated_requests <= 25:
        parser.error("repeated-requests must be between 1 and 25")
    output = run(args.history_days, args.repeated_requests)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(output, indent=2, allow_nan=False), encoding="utf-8")
    print(json.dumps({"output": str(args.output), "stages": len(output["stages"]), "requests": len(output["repeated_request_memory"])}))


if __name__ == "__main__":
    main()
