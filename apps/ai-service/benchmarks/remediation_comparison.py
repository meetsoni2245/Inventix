"""Paired old-vs-optimized forecast handler benchmark on synthetic data."""

from __future__ import annotations

import json
import statistics
import time
import tracemalloc
from datetime import datetime, timezone
from pathlib import Path

from app.api import forecasting
from app.schemas.dataset import DemandObservation, ProductDemandSeries
from app.schemas.forecasting import ForecastRequest
from app.services.forecasting import advanced_service, evaluation, selector
from app.services.forecasting.features import regularize_daily_series
from benchmarks.retail_data import make_dataset

RESULTS_FILE = Path(__file__).resolve().parent / "results" / "remediation_comparison.json"


def _legacy_series_conversion(frame) -> ProductDemandSeries:
    if frame.empty:
        return ProductDemandSeries(
            productId="unknown-product", firstObservedDate=None, lastObservedDate=None,
            historySpanDays=0, observationCount=0, totalObservedQuantity=0,
            missingDates=[], observations=[],
        )
    product_id = str(frame["productId"].iloc[0])
    valid = frame.loc[frame["observed_quantity"].notna() & (~frame["is_missing_date"])].copy()
    observations = [
        DemandObservation(date=str(row["date"]),
                          observedQuantity=int(round(float(row["observed_quantity"]))),
                          saleCount=1)
        for _, row in valid.iterrows()
    ]
    return ProductDemandSeries(
        productId=product_id,
        firstObservedDate=str(frame["date"].iloc[0]),
        lastObservedDate=str(frame["date"].iloc[-1]),
        historySpanDays=len(frame),
        observationCount=len(observations),
        totalObservedQuantity=sum(item.observedQuantity for item in observations),
        missingDates=frame.loc[frame["is_missing_date"], "date"].tolist(),
        observations=observations,
    )


def _legacy_advanced(series, *, horizon, eval_horizon_days, window_days,
                     missing_date_policy, **kwargs):
    result = evaluation.evaluate_models_walk_forward(
        series,
        candidate_models=("moving_average", "seasonal_naive", "simple_exponential_smoothing",
                          "holt_linear", "random_forest"),
        eval_horizon_days=eval_horizon_days,
        window_days=window_days,
        missing_date_policy=missing_date_policy,
        stockout_periods=kwargs.get("stockout_periods"),
        censor_confirmed_stockouts=kwargs.get("censor_confirmed_stockouts", True),
        censor_suspected_stockouts=kwargs.get("censor_suspected_stockouts", False),
    )
    selection = selector.select_champion(result)
    frame = regularize_daily_series(
        series,
        missing_date_policy=missing_date_policy,
        product_id=result.productId,
    )
    full_series = _legacy_series_conversion(frame)
    chosen = selection.selected_model or selection.fallback_model
    predictions = advanced_service._dispatch_full_model(
        model_name=chosen,
        series=full_series,
        horizon_days=horizon,
        window_days=window_days,
        stockout_periods=kwargs.get("stockout_periods"),
        missing_date_policy=missing_date_policy,
        censor_confirmed_stockouts=kwargs.get("censor_confirmed_stockouts", True),
        censor_suspected_stockouts=kwargs.get("censor_suspected_stockouts", False),
    ) if chosen is not None else []
    return advanced_service.AdvancedForecastResult(
        product_id=result.productId,
        status=selection.status,
        champion_model=selection.selected_model,
        fallback_model=selection.fallback_model,
        primary_metric=selection.primary_metric,
        aggregate_metrics=selection.aggregate_metrics,
        comparable_fold_count=selection.comparable_fold_count,
        explanation=selection.explanation,
        predictions=predictions,
        notes=[selection.explanation] if selection.explanation else None,
        candidate_failure_count=sum(model.status == "failed" for model in result.models.values()),
    )


def _invoke(request: ForecastRequest, *, legacy: bool) -> tuple[float, int, dict]:
    original_api = forecasting.forecast_product_advanced
    original_eval_converter = evaluation._df_to_product_demand_series
    original_advanced_converter = advanced_service._df_to_product_demand_series
    if legacy:
        forecasting.forecast_product_advanced = _legacy_advanced
        evaluation._df_to_product_demand_series = _legacy_series_conversion
        advanced_service._df_to_product_demand_series = _legacy_series_conversion
    tracemalloc.start()
    started = time.perf_counter()
    try:
        response = forecasting.generate_forecast(request)
        duration_ms = (time.perf_counter() - started) * 1000
        _, peak = tracemalloc.get_traced_memory()
        return duration_ms, peak, response.model_dump(mode="json")
    finally:
        tracemalloc.stop()
        forecasting.forecast_product_advanced = original_api
        evaluation._df_to_product_demand_series = original_eval_converter
        advanced_service._df_to_product_demand_series = original_advanced_converter


def run(repeats: int = 3) -> dict:
    scenarios = []
    for products, days in ((1, 30), (25, 30), (1, 365), (1, 730)):
        dataset = make_dataset(products, days)
        request = ForecastRequest(dataset=dataset, forecastHorizonDays=7,
                                  evalHorizonDays=7, windowDays=7, runEvaluation=True)
        before_ms, after_ms, quality_equal = [], [], []
        before_peaks, after_peaks = [], []
        for repetition in range(repeats):
            order = (True, False) if repetition % 2 == 0 else (False, True)
            outputs = {}
            for legacy in order:
                duration, peak, output = _invoke(request, legacy=legacy)
                label = "before" if legacy else "after"
                outputs[label] = output
                (before_ms if legacy else after_ms).append(duration)
                (before_peaks if legacy else after_peaks).append(peak)
            quality_equal.append(outputs["before"]["forecasts"] == outputs["after"]["forecasts"])
        before_mean = statistics.mean(before_ms)
        after_mean = statistics.mean(after_ms)
        scenarios.append({
            "products": products,
            "history_days": days,
            "repeats": repeats,
            "order_alternated": True,
            "legacy_mean_ms": before_mean,
            "legacy_median_ms": statistics.median(before_ms),
            "optimized_mean_ms": after_mean,
            "optimized_median_ms": statistics.median(after_ms),
            "mean_latency_change_percent": (after_mean / before_mean - 1) * 100,
            "legacy_python_peak_bytes_max": max(before_peaks),
            "optimized_python_peak_bytes_max": max(after_peaks),
            "forecast_response_equal_each_pair": quality_equal,
        })
    return {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "synthetic_only": True,
        "method": "paired active handler calls, alternating legacy and optimized order; input fixture built outside timing",
        "scenarios": scenarios,
    }


def main() -> None:
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--repeats", type=int, default=3)
    args = parser.parse_args()
    if args.repeats < 1:
        parser.error("--repeats must be >= 1")
    result = run(args.repeats)
    RESULTS_FILE.parent.mkdir(parents=True, exist_ok=True)
    RESULTS_FILE.write_text(json.dumps(result, indent=2, allow_nan=False), encoding="utf-8")
    print(json.dumps({"result_file": str(RESULTS_FILE), "scenario_count": len(result["scenarios"])}))


if __name__ == "__main__":
    main()
