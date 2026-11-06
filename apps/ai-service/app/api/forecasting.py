"""Demand forecasting FastAPI routes."""

import math
import logging
import time

from fastapi import APIRouter, HTTPException

from app.schemas.dataset import PreparedDemandDataset
from app.schemas.forecasting import (
    AdvancedEvaluationSummary,
    DailyForecastPoint,
    DemandForecastResponse,
    ForecastRequest,
)
from app.services.dataset_preparation import prepare_demand_dataset
from app.services.forecasting import forecast_demand
from app.services.forecasting.advanced_service import AdvancedForecastResult, forecast_product_advanced

router = APIRouter(prefix="/forecast", tags=["forecasting"])
logger = logging.getLogger("inventix.ai.forecasting")

# Bound requests with substantial headroom below the 30-second upstream timeout.
MAX_FORECAST_PRODUCTS = 25
MAX_HISTORY_DAYS_PER_PRODUCT = 730
MAX_TOTAL_HISTORY_DAYS = 1_500
MAX_SALES_RECORDS = 100_000


def _emit_forecast_event(event_name: str, **fields) -> None:
    """Emit bounded operational fields without tenant identity or business data."""
    try:
        logger.info("ai_forecast_event", extra={"event_name": event_name, **fields})
    except Exception:
        # An observability handler failure must not affect forecast availability.
        pass


@router.post("", response_model=DemandForecastResponse)
@router.post("/generate", response_model=DemandForecastResponse)
def generate_forecast(payload: ForecastRequest) -> DemandForecastResponse:
    """Generate per-product demand forecasts and chronological holdout evaluation.

    Accepts pre-aggregated Task 2 dataset or raw sales records.
    Keeps route handler thin by delegating all logic to the forecasting service.
    """
    started = time.perf_counter()
    sales_record_count = len(payload.sales or []) if payload.dataset is None else 0
    if sales_record_count > MAX_SALES_RECORDS:
        _emit_forecast_event(
            "forecast.rejected_oversized",
            reason="sales_record_count",
            observed_count=sales_record_count,
            configured_limit=MAX_SALES_RECORDS,
        )
        raise HTTPException(
            status_code=413,
            detail=f"Forecast request exceeds the maximum of {MAX_SALES_RECORDS} sales records.",
        )

    dataset: PreparedDemandDataset = (
        payload.dataset
        if payload.dataset is not None
        else prepare_demand_dataset(payload.sales)
    )
    product_count = len(dataset.products)
    history_days_total = sum(series.historySpanDays for series in dataset.products)
    if product_count > MAX_FORECAST_PRODUCTS:
        _emit_forecast_event(
            "forecast.rejected_oversized", reason="product_count",
            observed_count=product_count, configured_limit=MAX_FORECAST_PRODUCTS,
        )
        raise HTTPException(
            status_code=413,
            detail=f"Forecast request exceeds the maximum of {MAX_FORECAST_PRODUCTS} products.",
        )
    longest_history = max((series.historySpanDays for series in dataset.products), default=0)
    if longest_history > MAX_HISTORY_DAYS_PER_PRODUCT:
        _emit_forecast_event(
            "forecast.rejected_oversized", reason="history_days_per_product",
            observed_count=longest_history, configured_limit=MAX_HISTORY_DAYS_PER_PRODUCT,
        )
        raise HTTPException(
            status_code=413,
            detail=(
                "Forecast history exceeds the maximum of "
                f"{MAX_HISTORY_DAYS_PER_PRODUCT} days per product."
            ),
        )
    if history_days_total > MAX_TOTAL_HISTORY_DAYS:
        _emit_forecast_event(
            "forecast.rejected_oversized", reason="aggregate_history_days",
            observed_count=history_days_total, configured_limit=MAX_TOTAL_HISTORY_DAYS,
        )
        raise HTTPException(
            status_code=413,
            detail=(
                "Forecast request exceeds the maximum aggregate history workload of "
                f"{MAX_TOTAL_HISTORY_DAYS} product-days."
            ),
        )

    response = forecast_demand(
        data=dataset,
        forecast_horizon_days=payload.forecastHorizonDays,
        window_days=payload.windowDays,
        missing_date_policy=payload.missingDatePolicy,
        run_evaluation=payload.runEvaluation,
        eval_horizon_days=payload.evalHorizonDays,
    )

    advanced_forecasts = []
    candidate_failure_count = 0
    advanced_error_count = 0
    invalid_output_count = 0
    for series, baseline in zip(dataset.products, response.forecasts):
        warnings: list[str] = []
        result: AdvancedForecastResult | None = None
        try:
            result = forecast_product_advanced(
                series,
                horizon=payload.forecastHorizonDays,
                eval_horizon_days=payload.evalHorizonDays,
                window_days=payload.windowDays,
                missing_date_policy=payload.missingDatePolicy,
            )
            warnings.extend(result.notes or [])
        except Exception:
            # The established moving-average path remains available if selection
            # or the selected model's final fit fails unexpectedly.
            warnings.append("Advanced forecasting failed; moving-average fallback was used.")
            advanced_error_count += 1

        advanced_points: list[DailyForecastPoint] | None = None
        if result is not None and result.predictions:
            try:
                advanced_points = [
                    DailyForecastPoint.model_validate(
                        point.model_dump() if hasattr(point, "model_dump") else point
                    )
                    for point in result.predictions
                ]
                expected_dates = [point.date for point in baseline.predictions]
                if (
                    len(advanced_points) != payload.forecastHorizonDays
                    or [point.date for point in advanced_points] != expected_dates
                    or any(
                        not math.isfinite(point.predictedQuantityFloat)
                        or point.predictedQuantity < 0
                        or point.predictedQuantityFloat < 0
                        for point in advanced_points
                    )
                ):
                    advanced_points = None
            except (TypeError, ValueError):
                advanced_points = None

        if result is not None and result.predictions and advanced_points is None:
            warnings.append(
                "Advanced model returned invalid forecast points; moving-average fallback was used."
            )
            invalid_output_count += 1
        elif result is not None and not advanced_points and baseline.predictions:
            warnings.append(
                "Advanced selection produced no forecast; moving-average fallback was used."
            )

        use_advanced = advanced_points is not None
        if result is not None:
            candidate_failure_count += result.candidate_failure_count
        predictions = advanced_points if use_advanced else baseline.predictions
        selector_fallback = bool(
            result is not None and result.champion_model is None and use_advanced
        )
        fallback_used = selector_fallback or (not use_advanced and bool(baseline.predictions))

        advanced_evaluation = None
        if result is not None and result.comparable_fold_count > 0:
            raw_metrics = result.aggregate_metrics
            metrics = {
                name: value
                if isinstance(value, (int, float))
                and not isinstance(value, bool)
                and math.isfinite(value)
                and value >= 0
                else None
                for name in ("mae", "rmse", "wape")
                for value in [raw_metrics.get(name)]
            }
            if any(value is not None for value in metrics.values()):
                advanced_evaluation = AdvancedEvaluationSummary(
                    primaryMetric=(
                        result.primary_metric
                        if result.primary_metric in {"wape", "mae", "rmse"}
                        else None
                    ),
                    mae=metrics.get("mae"),
                    rmse=metrics.get("rmse"),
                    wape=metrics.get("wape"),
                    comparableFoldCount=result.comparable_fold_count,
                    explanation=result.explanation,
                )

        actual_model = (
            result.champion_model
            if use_advanced and result is not None and result.champion_model
            else result.fallback_model
            if use_advanced and result is not None and result.fallback_model
            else baseline.modelName
        )
        advanced_forecasts.append(
            baseline.model_copy(
                update={
                    "modelName": actual_model,
                    "predictions": predictions,
                    "selectionStatus": result.status if result is not None else None,
                    "selectedModel": result.champion_model if result is not None else None,
                    "advancedEvaluation": advanced_evaluation,
                    "fallbackUsed": fallback_used,
                    "warnings": warnings,
                }
            )
        )

    final_response = response.model_copy(update={"forecasts": advanced_forecasts})
    model_counts: dict[str, int] = {}
    status_counts: dict[str, int] = {}
    for forecast in final_response.forecasts:
        model_counts[forecast.modelName] = model_counts.get(forecast.modelName, 0) + 1
        status = forecast.selectionStatus or "advanced_error"
        status_counts[status] = status_counts.get(status, 0) + 1
    _emit_forecast_event(
        "forecast.completed",
        duration_ms=round((time.perf_counter() - started) * 1000, 3),
        product_count=product_count,
        selection_status_counts=status_counts,
        model_counts=model_counts,
        fallback_count=sum(fallback.fallbackUsed for fallback in final_response.forecasts),
        insufficient_evidence_count=status_counts.get("insufficient_evidence", 0),
        candidate_failure_count=candidate_failure_count,
        evaluation_failure_count=candidate_failure_count,
        advanced_error_count=advanced_error_count,
        invalid_forecast_output_count=invalid_output_count,
    )
    return final_response
