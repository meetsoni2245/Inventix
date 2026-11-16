"""Phase D bounded offline workload scaling; writes only the requested new artifact."""

from __future__ import annotations

import argparse
import json
import math
import statistics
import time
from datetime import datetime, timezone
from pathlib import Path

from app.api import forecasting as forecast_api
from app.services.dataset_preparation import prepare_demand_dataset
from benchmarks.forecasting_benchmark import benchmark_scenario, host_facts
from benchmarks.retail_data import make_dataset


def _counts(values):
    result = {}
    for value in values:
        key = value or "missing"
        result[key] = result.get(key, 0) + 1
    return result


def run_scenario(products: int, history_days: int) -> dict:
    source = make_dataset(products, history_days)
    raw = [
        {
            "productId": series.productId,
            "quantity": observation.observedQuantity,
            "soldAt": f"{observation.date}T12:00:00Z",
            "unitPriceInCents": 100,
            "totalPriceInCents": observation.observedQuantity * 100,
        }
        for series in source.products
        for observation in series.observations
    ]
    prepared = prepare_demand_dataset(raw)
    captured = []
    original_route = forecast_api.generate_forecast

    def capture(request):
        response = original_route(request)
        captured.append(response)
        return response

    forecast_api.generate_forecast = capture
    started = time.perf_counter()
    try:
        result = benchmark_scenario(products, history_days, repeats=1)
    finally:
        forecast_api.generate_forecast = original_route
    wall_ms = (time.perf_counter() - started) * 1000

    response = captured[-1] if captured else None
    forecasts = response.forecasts if response else []
    response_ids = [item.productId for item in forecasts]
    source_ids = [item.productId for item in source.products]
    prepared_ids = [item.productId for item in prepared.products]
    missing_ids = [item for item in source_ids if item not in set(prepared_ids)]
    zero_observation_ids = [p.productId for p in source.products if p.observationCount == 0]
    excluded = []
    for product_id in missing_ids:
        reason = "zero_observations" if product_id in zero_observation_ids else "unresolved"
        excluded.append({"product_id": product_id, "reason": reason})

    status_counts = _counts(item.selectionStatus for item in forecasts)
    selected_model_counts = _counts(item.selectedModel for item in forecasts)
    actual_model_counts = _counts(item.modelName for item in forecasts)
    failed = sum(item.selectionStatus in {None, "advanced_error"} for item in forecasts)
    no_eligible = status_counts.get("no_eligible_candidate", 0)
    selected = status_counts.get("selected", 0)
    holdout = {name: [] for name in ("mae", "rmse", "wape")}
    walk_forward = {name: [] for name in ("mae", "rmse", "wape")}
    for item in forecasts:
        metrics = item.evaluation.modelMetrics if item.evaluation else None
        for name in holdout:
            value = getattr(metrics, name, None) if metrics else None
            if value is not None:
                holdout[name].append(value)
        metrics = item.advancedEvaluation
        for name in walk_forward:
            value = getattr(metrics, name, None) if metrics else None
            if value is not None:
                walk_forward[name].append(value)
    metric_medians = lambda values: {
        name: statistics.median(samples) if samples else None
        for name, samples in values.items()
    }
    finite_nonnegative = all(
        math.isfinite(point.predictedQuantityFloat)
        and point.predictedQuantityFloat >= 0
        and point.predictedQuantity >= 0
        for item in forecasts for point in item.predictions
    )
    measured = result.get("combined_active_api", {})
    combined_mean = measured.get("mean_ms")
    throughput = 1000 / combined_mean if combined_mean else None
    reconciliation = {
        "input_products": products,
        "input_equals_excluded_plus_prepared": products == len(excluded) + len(prepared.products),
        "prepared_products": len(prepared.products),
        "response_products": len(response_ids),
        "prepared_equals_response_plus_missing": len(prepared_ids) == len(response_ids),
        "excluded_products": excluded,
        "unexplained_missing_response_ids": sorted(set(prepared_ids) - set(response_ids)),
        "duplicate_response_ids": len(response_ids) - len(set(response_ids)),
    }
    return {
        "input_products": products,
        "history_days": history_days,
        "scenario_status": result.get("scenario_status"),
        "product_reconciliation": reconciliation,
        "products_successfully_processed": len(response_ids),
        "products_excluded": len(excluded),
        "products_selected": selected,
        "products_no_eligible_candidate": no_eligible,
        "products_failed_forecast": failed,
        "per_product_timing_samples": result.get("per_product_advanced_ms", {}).get("samples"),
        "total_execution_wall_ms_including_warmup": wall_ms,
        "active_api_mean_ms": combined_mean,
        "active_api_median_ms": measured.get("median_ms"),
        "active_api_per_product_median_ms": (
            measured.get("median_ms") / len(response_ids) if response_ids else None
        ),
        "active_api_inverse_mean_seconds_per_call": throughput,
        "throughput_definition": "1 / mean in-process synchronous active route call seconds; not HTTP requests/second",
        "dataset_preparation_mean_ms": result.get("dataset_preparation", {}).get("mean_ms"),
        "walk_forward_evaluation_ms": result.get("combined_active_api", {}).get("stage_means_ms", {}).get("walk_forward_evaluation_ms"),
        "final_champion_fit_and_forecast_ms": result.get("combined_active_api", {}).get("stage_means_ms", {}).get("final_champion_fit_and_forecast_ms"),
        "peak_python_bytes": measured.get("peak_python_bytes_max"),
        "sampled_peak_rss_bytes": measured.get("sampled_peak_rss_bytes_max"),
        "model_selection_distribution": selected_model_counts,
        "actual_forecast_model_distribution": actual_model_counts,
        "selection_status_distribution": status_counts,
        "fallback_count": result.get("fallback_count"),
        "forecast_points_finite_and_nonnegative": finite_nonnegative,
        "accuracy_metric_counts": {
            "holdout_products_with_metric": {name: len(values) for name, values in holdout.items()},
            "walk_forward_products_with_metric": {name: len(values) for name, values in walk_forward.items()},
        },
        "holdout_metric_medians": metric_medians(holdout),
        "walk_forward_metric_medians": metric_medians(walk_forward),
        "accuracy_metric_note": "These are medians of per-product metrics, not pooled metrics. Pooled WAPE cannot be reconstructed from response-level summary metrics alone.",
        "response_product_ids": response_ids,
        "benchmark_per_product_timing_median_ms": result.get("per_product_advanced_ms", {}).get("median"),
        "benchmark_per_product_timing_sample_count_note": "Existing benchmark excludes product_count warm-up samples; if raw-sales preparation omits zero-observation products, this slice can also drop measured samples.",
    }


def run(output: Path) -> dict:
    started = datetime.now(timezone.utc).isoformat()
    scenarios = []
    # Large product counts use 30 days; history scaling isolates length at one product.
    matrix = [(count, 30) for count in (10, 50, 100, 250, 500)] + [(1, days) for days in (180, 365, 730)]
    for products, days in matrix:
        print(f"running offline scenario products={products} history_days={days}", flush=True)
        scenarios.append(run_scenario(products, days))
    return {
        "artifact": output.name,
        "phase": "Task 10 Phase D",
        "created_at_utc": started,
        "synthetic_only": True,
        "environment": host_facts(),
        "methodology": {
            "repeats": 1,
            "warmups": 1,
            "matrix_rationale": "Product scaling at 30 days through 500 products plus isolated 1-product history scaling at 180/365/730 days avoids the excessive product-by-history cross product.",
            "historical_phase_a_discrepancy_preserved": "500 input products, 497 selection outcomes, 494 per-product timing samples; Phase D records a fresh reproduction without altering the historical artifact.",
        },
        "scenarios": scenarios,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(f"refusing to overwrite existing benchmark artifact: {args.output}")
    result = run(args.output)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2, allow_nan=False), encoding="utf-8")
    print(json.dumps({"result_file": str(args.output), "scenarios": len(result["scenarios"])}))


if __name__ == "__main__":
    main()
