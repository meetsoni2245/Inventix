"""Demand forecasting service.

Implements Task 3 Demand Forecasting stage:
- Predicts future daily sales quantities per product using a simple moving average (SMA) baseline.
- Preserves Task 2's dataset preparation and missing-date metadata.
- Explicitly handles missing calendar dates with configurable, documented policies ('impute_zero' vs 'exclude').
- Evaluates models using chronological holdout validation against a last-observation-naive baseline.
- Never shuffles time-series data and never invents accuracy scores when history is insufficient.
- Does not claim observed sales equal true demand during stockouts.
- Generates future UTC calendar dates and guarantees finite, non-negative predicted quantities.
- Supports fractional predicted quantities in `predictedQuantityFloat` while providing rounded
  non-negative integers in `predictedQuantity` for downstream database compatibility.
"""

from __future__ import annotations

import math
import numbers
from collections.abc import Mapping, Sequence
from typing import Any, Literal
from uuid import uuid4

import numpy as np
import pandas as pd

from app.schemas.dataset import PreparedDemandDataset, ProductDemandSeries
from app.schemas.forecasting import (
    DailyForecastPoint,
    DemandForecastResponse,
    EvaluationMetrics,
    ModelEvaluationComparison,
    ProductForecast,
)
from app.services.dataset_preparation import prepare_demand_dataset
from app.services.sales_processing import SalesProcessingResult

DEFAULT_FORECAST_HORIZON_DAYS: int = 7
DEFAULT_WINDOW_DAYS: int = 7
DEFAULT_EVAL_HORIZON_DAYS: int = 7
DEFAULT_MIN_TRAIN_DAYS: int = 7
DEFAULT_MISSING_DATE_POLICY: Literal["impute_zero", "exclude"] = "exclude"

GLOBAL_FORECAST_NOTES: tuple[str, ...] = (
    (
        "Forecast horizon is configurable (default: 7 future UTC calendar days). "
        "Assumption: 7 days represents a standard weekly operational inventory replenishment review cycle."
    ),
    (
        "Predicted quantities represent estimated future observed sales based on historical patterns. "
        "They are not guaranteed to equal true customer demand, especially during periods with "
        "stockouts, unrecorded sales, or supply bottlenecks."
    ),
    (
        "Missing calendar dates are handled under the specified policy. Under 'impute_zero', unrecorded "
        "calendar dates within the product's historical span are treated as zero sales under the assumption "
        "of shelf availability. Under 'exclude', only supplied observations are used; in the Task 11B API, "
        "zero-sales observations require explicit qualifying evidence. Neither policy alters the underlying "
        "Task 2 dataset observations."
    ),
    (
        "Fractional predicted quantities are permitted and preserved in predictedQuantityFloat for "
        "mathematical and statistical precision. Integer-rounded quantities are provided in "
        "predictedQuantity to satisfy database and purchase-order integer constraints."
    ),
    (
        "Evaluation strictly uses chronological holdout validation without shuffling. Products with "
        "insufficient historical span are marked as 'insufficient_history' without inventing accuracy scores."
    ),
)


def forecast_demand(
    data: (
        PreparedDemandDataset
        | ProductDemandSeries
        | pd.DataFrame
        | SalesProcessingResult
        | Sequence[Mapping[str, Any]]
        | None
    ) = None,
    *,
    forecast_horizon_days: int = DEFAULT_FORECAST_HORIZON_DAYS,
    window_days: int = DEFAULT_WINDOW_DAYS,
    missing_date_policy: Literal["impute_zero", "exclude"] = DEFAULT_MISSING_DATE_POLICY,
    run_evaluation: bool = True,
    eval_horizon_days: int = DEFAULT_EVAL_HORIZON_DAYS,
    min_train_days: int = DEFAULT_MIN_TRAIN_DAYS,
    forecast_run_id: str | None = None,
) -> DemandForecastResponse:
    """Generate per-product demand forecasts and chronological baseline evaluation.

    Accepts:
    - A Task 2 ``PreparedDemandDataset``
    - A single ``ProductDemandSeries``
    - Raw or cleaned sales records / DataFrames (automatically prepared via Task 2)
    - None or empty list (returns an empty response gracefully)

    Parameters
    ----------
    data : PreparedDemandDataset | ProductDemandSeries | DataFrame | Sequence | None
        Input dataset or sales records.
    forecast_horizon_days : int
        Number of future UTC calendar days to forecast (default: 7).
    window_days : int
        Lookback window in calendar days for the moving average (default: 7).
    missing_date_policy : "impute_zero" | "exclude"
        How missing dates within the product's historical span are treated.
    run_evaluation : bool
        Whether to perform chronological holdout evaluation against naive baseline.
    eval_horizon_days : int
        Number of calendar days for chronological holdout validation (default: 7).
    min_train_days : int
        Minimum training span in calendar days required for holdout evaluation (default: 7).
    """
    forecast_run_id = forecast_run_id or str(uuid4())
    _validate_parameters(forecast_horizon_days, window_days, eval_horizon_days, min_train_days)

    dataset = _ensure_prepared_dataset(data)

    if dataset.productCount == 0:
        return DemandForecastResponse(
            forecast_run_id=forecast_run_id,
            timezone="UTC",
            dateGrain="calendar-day",
            productCount=0,
            forecastHorizonDays=forecast_horizon_days,
            windowDays=window_days,
            missingDatePolicy=missing_date_policy,
            forecasts=[],
            notes=list(GLOBAL_FORECAST_NOTES),
        )

    product_forecasts: list[ProductForecast] = []
    for series in dataset.products:
        forecast = forecast_product(
            series=series,
            forecast_horizon_days=forecast_horizon_days,
            window_days=window_days,
            missing_date_policy=missing_date_policy,
            run_evaluation=run_evaluation,
            eval_horizon_days=eval_horizon_days,
            min_train_days=min_train_days,
            forecast_run_id=forecast_run_id,
        )
        product_forecasts.append(forecast)

    return DemandForecastResponse(
        forecast_run_id=forecast_run_id,
        timezone="UTC",
        dateGrain="calendar-day",
        productCount=len(product_forecasts),
        forecastHorizonDays=forecast_horizon_days,
        windowDays=window_days,
        missingDatePolicy=missing_date_policy,
        forecasts=product_forecasts,
        notes=list(GLOBAL_FORECAST_NOTES),
    )


def forecast_product(
    series: ProductDemandSeries,
    *,
    forecast_horizon_days: int = DEFAULT_FORECAST_HORIZON_DAYS,
    window_days: int = DEFAULT_WINDOW_DAYS,
    missing_date_policy: Literal["impute_zero", "exclude"] = DEFAULT_MISSING_DATE_POLICY,
    run_evaluation: bool = True,
    eval_horizon_days: int = DEFAULT_EVAL_HORIZON_DAYS,
    min_train_days: int = DEFAULT_MIN_TRAIN_DAYS,
    forecast_run_id: str | None = None,
) -> ProductForecast:
    """Generate a demand forecast for an individual product series."""
    forecast_run_id = forecast_run_id or str(uuid4())
    missing_dates_count = len(series.missingDates)
    product_notes: list[str] = []

    # Handle insufficient history (zero observations)
    if series.observationCount == 0 or not series.firstObservedDate or not series.lastObservedDate:
        return ProductForecast(
            forecast_run_id=forecast_run_id,
            productId=series.productId,
            status="insufficient_history",
            modelName="moving_average",
            baselineModelName="last_observation_naive",
            forecastHorizonDays=forecast_horizon_days,
            windowDays=window_days,
            missingDatePolicy=missing_date_policy,
            missingDatesCount=missing_dates_count,
            firstObservedDate=series.firstObservedDate,
            lastObservedDate=series.lastObservedDate,
            predictions=[],
            evaluation=ModelEvaluationComparison(
                forecast_run_id=forecast_run_id,
                status="insufficient_history",
                evaluated=False,
                reason="No sales observations available to generate a forecast or evaluation.",
            )
            if run_evaluation
            else None,
            notes=[
                "Product has no qualified sales observations; cannot compute moving average.",
            ],
        )

    # Determine product status
    status = _classify_series_status(series, window_days)
    if status == "limited_history":
        product_notes.append(
            f"Product history span ({series.historySpanDays} days, {series.observationCount} observations) "
            f"is shorter than the lookback window ({window_days} days). Average calculated over available history."
        )
    elif status == "intermittent_demand":
        product_notes.append(
            f"Product has high intermittent zero-sales gaps ({missing_dates_count} missing calendar dates "
            f"out of {series.historySpanDays} days span). Missing dates handled using '{missing_date_policy}' policy."
        )

    # Compute Moving Average Daily Sales (ADS)
    ads = _calculate_moving_average_rate(
        series=series,
        window_days=window_days,
        missing_date_policy=missing_date_policy,
        anchor_date=series.lastObservedDate,
    )

    # Generate future daily forecast points
    predictions = _generate_future_forecast_points(
        last_observed_date=series.lastObservedDate,
        horizon_days=forecast_horizon_days,
        daily_rate=ads,
    )
    predictions = [
        point.model_copy(update={"forecast_run_id": forecast_run_id})
        for point in predictions
    ]

    # Chronological holdout evaluation
    evaluation: ModelEvaluationComparison | None = None
    if run_evaluation:
        evaluation = evaluate_product_chronological(
            series=series,
            window_days=window_days,
            eval_horizon_days=eval_horizon_days,
            min_train_days=min_train_days,
            missing_date_policy=missing_date_policy,
            forecast_run_id=forecast_run_id,
        )

    product_notes.append(
        f"Missing date policy '{missing_date_policy}': "
        + (
            "treated unrecorded dates as 0 sales under shelf-availability assumption."
            if missing_date_policy == "impute_zero"
            else "excluded unrecorded dates, averaging over active sales days only."
        )
    )

    return ProductForecast(
        forecast_run_id=forecast_run_id,
        productId=series.productId,
        status=status,
        modelName="moving_average",
        baselineModelName="last_observation_naive",
        forecastHorizonDays=forecast_horizon_days,
        windowDays=window_days,
        missingDatePolicy=missing_date_policy,
        missingDatesCount=missing_dates_count,
        firstObservedDate=series.firstObservedDate,
        lastObservedDate=series.lastObservedDate,
        predictions=predictions,
        evaluation=evaluation,
        notes=product_notes,
    )


def evaluate_product_chronological(
    series: ProductDemandSeries,
    *,
    window_days: int = DEFAULT_WINDOW_DAYS,
    eval_horizon_days: int = DEFAULT_EVAL_HORIZON_DAYS,
    min_train_days: int = DEFAULT_MIN_TRAIN_DAYS,
    missing_date_policy: Literal["impute_zero", "exclude"] = DEFAULT_MISSING_DATE_POLICY,
    forecast_run_id: str | None = None,
) -> ModelEvaluationComparison:
    """Evaluate moving average against last-observation-naive baseline chronologically.

    - Uses a chronological holdout split without shuffling.
    - Holdout period is the final `eval_horizon_days` calendar days of the product's history span.
    - Training period is all history strictly preceding the holdout start date.
    - Naive baseline predicts the last observed sales quantity from the training period.
    - If training history is insufficient, reports limitation without inventing accuracy scores.
    """
    if series.observationCount == 0 or not series.firstObservedDate or not series.lastObservedDate:
        return ModelEvaluationComparison(
            forecast_run_id=forecast_run_id,
            status="insufficient_history",
            evaluated=False,
            reason="No sales observations available for chronological evaluation.",
        )

    start_ts = pd.Timestamp(series.firstObservedDate)
    end_ts = pd.Timestamp(series.lastObservedDate)
    total_span_days = (end_ts - start_ts).days + 1
    required_span_days = eval_horizon_days + min_train_days

    if total_span_days < required_span_days:
        return ModelEvaluationComparison(
            forecast_run_id=forecast_run_id,
            status="insufficient_history",
            evaluated=False,
            reason=(
                f"Historical span ({total_span_days} days) is less than required minimum "
                f"({required_span_days} days = {min_train_days} train days + {eval_horizon_days} holdout days)."
            ),
        )

    # Chronological partition
    holdout_start_ts = end_ts - pd.Timedelta(days=eval_horizon_days - 1)
    holdout_start_str = holdout_start_ts.strftime("%Y-%m-%d")
    holdout_end_str = end_ts.strftime("%Y-%m-%d")

    train_end_ts = holdout_start_ts - pd.Timedelta(days=1)
    train_end_str = train_end_ts.strftime("%Y-%m-%d")

    # Filter training observations
    train_observations = [obs for obs in series.observations if obs.date <= train_end_str]
    if not train_observations:
        return ModelEvaluationComparison(
            forecast_run_id=forecast_run_id,
            status="insufficient_history",
            evaluated=False,
            reason="No sales observations exist in the chronological training period.",
        )

    # 1. Primary Model: Moving average on training period
    model_predicted_rate = _calculate_moving_average_from_observations(
        observations=train_observations,
        anchor_date=train_end_str,
        window_days=window_days,
        missing_date_policy=missing_date_policy,
        first_date_in_series=series.firstObservedDate,
    )

    # 2. Naive Baseline: Last observed quantity in the training period
    last_train_observation = max(train_observations, key=lambda x: x.date)
    baseline_predicted_rate = float(last_train_observation.observedQuantity)

    # 3. Assemble Holdout Actuals
    holdout_actuals_by_date = {
        obs.date: obs.observedQuantity
        for obs in series.observations
        if holdout_start_str <= obs.date <= holdout_end_str
    }

    holdout_calendar = [
        d.strftime("%Y-%m-%d")
        for d in pd.date_range(start=holdout_start_str, end=holdout_end_str, freq="D")
    ]

    actual_values: list[float] = []
    for d_str in holdout_calendar:
        if d_str in holdout_actuals_by_date:
            actual_values.append(float(holdout_actuals_by_date[d_str]))
        else:
            if missing_date_policy == "impute_zero":
                actual_values.append(0.0)
            # Under "exclude", missing calendar days in holdout are skipped

    if not actual_values:
        return ModelEvaluationComparison(
            forecast_run_id=forecast_run_id,
            status="no_holdout_observations",
            evaluated=False,
            reason="No observed sales dates exist in the holdout window under 'exclude' policy.",
            holdoutStartDate=holdout_start_str,
            holdoutEndDate=holdout_end_str,
        )

    # 4. Compute metrics for both models
    model_metrics = _compute_metrics(
        actuals=actual_values,
        prediction=model_predicted_rate,
        holdout_days=eval_horizon_days,
    )
    baseline_metrics = _compute_metrics(
        actuals=actual_values,
        prediction=baseline_predicted_rate,
        holdout_days=eval_horizon_days,
    )
    model_metrics = model_metrics.model_copy(update={"forecast_run_id": forecast_run_id})
    baseline_metrics = baseline_metrics.model_copy(update={"forecast_run_id": forecast_run_id})

    # 5. Compare models
    mae_improvement = round(baseline_metrics.mae - model_metrics.mae, 4)
    if model_metrics.mae < baseline_metrics.mae:
        better_model: Literal["moving_average", "last_observation_naive", "tie"] = "moving_average"
    elif baseline_metrics.mae < model_metrics.mae:
        better_model = "last_observation_naive"
    else:
        better_model = "tie"

    return ModelEvaluationComparison(
        forecast_run_id=forecast_run_id,
        status="evaluated",
        evaluated=True,
        reason=None,
        holdoutStartDate=holdout_start_str,
        holdoutEndDate=holdout_end_str,
        modelMetrics=model_metrics,
        baselineMetrics=baseline_metrics,
        betterModel=better_model,
        maeImprovement=mae_improvement,
    )


def _calculate_moving_average_rate(
    series: ProductDemandSeries,
    window_days: int,
    missing_date_policy: Literal["impute_zero", "exclude"],
    anchor_date: str,
) -> float:
    """Calculate the average daily sales rate over the lookback window ending at anchor_date."""
    return _calculate_moving_average_from_observations(
        observations=series.observations,
        anchor_date=anchor_date,
        window_days=window_days,
        missing_date_policy=missing_date_policy,
        first_date_in_series=series.firstObservedDate,
    )


def _calculate_moving_average_from_observations(
    observations: list[Any],
    anchor_date: str,
    window_days: int,
    missing_date_policy: Literal["impute_zero", "exclude"],
    first_date_in_series: str | None,
) -> float:
    """Calculate moving average daily rate given a subset of observations."""
    anchor_ts = pd.Timestamp(anchor_date)
    window_start_ts = anchor_ts - pd.Timedelta(days=window_days - 1)

    if first_date_in_series:
        earliest_ts = pd.Timestamp(first_date_in_series)
        effective_start_ts = max(earliest_ts, window_start_ts)
    else:
        effective_start_ts = window_start_ts

    start_str = effective_start_ts.strftime("%Y-%m-%d")
    end_str = anchor_ts.strftime("%Y-%m-%d")

    window_obs = [obs for obs in observations if start_str <= obs.date <= end_str]
    total_quantity = sum(obs.observedQuantity for obs in window_obs)

    if missing_date_policy == "impute_zero":
        calendar_span = (anchor_ts - effective_start_ts).days + 1
        denominator = max(1, calendar_span)
        rate = total_quantity / denominator
    else:
        # Exclude missing dates: denominator is number of active observation days in window
        obs_count = len(window_obs)
        if obs_count == 0:
            return 0.0
        rate = total_quantity / obs_count

    if not math.isfinite(rate) or rate < 0.0:
        raise ValueError("Forecast demand rate is not finite and non-negative")
    return float(rate)


def _generate_future_forecast_points(
    last_observed_date: str,
    horizon_days: int,
    daily_rate: float,
) -> list[DailyForecastPoint]:
    """Generate daily forecast points starting on the day following last_observed_date."""
    base_ts = pd.Timestamp(last_observed_date)
    if not math.isfinite(daily_rate) or daily_rate < 0:
        raise ValueError("Forecast demand rate is not finite and non-negative")
    finite_rate = float(daily_rate)
    rounded_quantity = max(0, int(round(finite_rate)))
    exact_rate = round(finite_rate, 4)

    points: list[DailyForecastPoint] = []
    for day_offset in range(1, horizon_days + 1):
        future_ts = base_ts + pd.Timedelta(days=day_offset)
        points.append(
            DailyForecastPoint(
                date=future_ts.strftime("%Y-%m-%d"),
                predictedQuantity=rounded_quantity,
                predictedQuantityFloat=exact_rate,
            )
        )
    return points


def _compute_metrics(
    actuals: list[float],
    prediction: float,
    holdout_days: int,
) -> EvaluationMetrics:
    """Compute MAE, RMSE, and WAPE with robust handling for zero actual demand."""
    n = len(actuals)
    if n == 0:
        return EvaluationMetrics(
            mae=0.0,
            rmse=0.0,
            wape=None,
            holdoutDays=holdout_days,
            evaluatedDateCount=0,
            notes=["No actual dates evaluated."],
        )

    values = [*actuals, prediction]
    if any(
        isinstance(value, (bool, np.bool_)) or isinstance(value, (str, bytes))
        for value in values
    ):
        raise ValueError("Metric inputs must be finite numeric values")
    try:
        numeric = [float(value) for value in values]
    except (TypeError, ValueError, OverflowError):
        raise ValueError("Metric inputs must be finite numeric values") from None
    if any(not math.isfinite(value) for value in numeric):
        raise ValueError("Metric inputs must be finite")
    actual_values, prediction = numeric[:-1], numeric[-1]
    if prediction < 0 or any(value < 0 for value in actual_values):
        raise ValueError("Metric demand inputs must be non-negative")
    abs_errors = [abs(y - prediction) for y in actual_values]
    if any(not math.isfinite(error) for error in abs_errors):
        raise ValueError("Absolute error is not representable as a finite value")
    try:
        abs_sum = math.fsum(abs_errors)
        total_actual = math.fsum(actual_values)
    except (OverflowError, ValueError):
        raise ValueError("Metric accumulation is not representable as a finite value") from None
    if not math.isfinite(abs_sum) or not math.isfinite(total_actual):
        raise ValueError("Metric accumulation is not representable as a finite value")
    scale = max(abs_errors, default=0.0)
    rmse_value = 0.0 if scale == 0 else scale * math.sqrt(math.fsum((e / scale) ** 2 for e in abs_errors) / n)
    mae = abs_sum / n
    rmse = rmse_value
    if not math.isfinite(mae) or not math.isfinite(rmse):
        raise ValueError("Derived metric is not representable as a finite value")
    notes: list[str] = []

    if total_actual > 0:
        # WAPE is (sum(|y - y_hat|) / sum(y)) * 100
        wape_value = (abs_sum / total_actual) * 100.0
        if not math.isfinite(wape_value):
            raise ValueError("WAPE is not representable as a finite value")
        wape = round(wape_value, 2)
    else:
        # Handle zero actual demand: division by zero avoided
        wape = None
        notes.append(
            "Holdout actual demand is zero; percentage-based error metrics (WAPE/MAPE) are undefined to avoid division by zero."
        )

    return EvaluationMetrics(
        mae=round(mae, 4),
        rmse=round(rmse, 4),
        wape=wape,
        holdoutDays=holdout_days,
        evaluatedDateCount=n,
        notes=notes,
    )


def _classify_series_status(
    series: ProductDemandSeries,
    window_days: int,
) -> Literal["ready", "limited_history", "intermittent_demand", "insufficient_history"]:
    """Classify the history depth and pattern of a product series."""
    if series.observationCount == 0 or not series.firstObservedDate or not series.lastObservedDate:
        return "insufficient_history"
    intermittent_ratio = len(series.missingDates) / max(1, series.historySpanDays)
    if intermittent_ratio > 0.5 and series.historySpanDays >= window_days:
        return "intermittent_demand"
    if series.observationCount < 3 or series.historySpanDays < window_days:
        return "limited_history"
    if intermittent_ratio > 0.5:
        return "intermittent_demand"
    return "ready"


def _ensure_prepared_dataset(
    data: (
        PreparedDemandDataset
        | ProductDemandSeries
        | pd.DataFrame
        | SalesProcessingResult
        | Sequence[Mapping[str, Any]]
        | None
    ),
) -> PreparedDemandDataset:
    """Normalize input into a PreparedDemandDataset, reusing Task 2."""
    if data is None:
        return prepare_demand_dataset([])
    if isinstance(data, PreparedDemandDataset):
        return data
    if isinstance(data, ProductDemandSeries):
        return PreparedDemandDataset(
            timezone="UTC",
            dateGrain="calendar-day",
            productCount=1,
            products=[data],
            notes=[f"Single product series for {data.productId}."],
        )
    # Delegates to Task 2 for raw records, DataFrames, or SalesProcessingResult
    return prepare_demand_dataset(data)


def _validate_parameters(
    forecast_horizon_days: int,
    window_days: int,
    eval_horizon_days: int,
    min_train_days: int,
) -> None:
    for name, value in (
        ("forecast_horizon_days", forecast_horizon_days),
        ("window_days", window_days),
        ("eval_horizon_days", eval_horizon_days),
        ("min_train_days", min_train_days),
    ):
        if isinstance(value, (bool, np.bool_)) or not isinstance(value, numbers.Integral):
            raise ValueError(f"{name} must be a positive integer (>= 1)")
    if forecast_horizon_days < 1:
        raise ValueError("forecast_horizon_days must be a positive integer (>= 1)")
    if window_days < 1:
        raise ValueError("window_days must be a positive integer (>= 1)")
    if eval_horizon_days < 1:
        raise ValueError("eval_horizon_days must be a positive integer (>= 1)")
    if min_train_days < 1:
        raise ValueError("min_train_days must be a positive integer (>= 1)")
