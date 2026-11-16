"""Chronological Walk-Forward Validation Engine for Demand Forecasting.

Compares candidate forecasting models (SMA, Seasonal Naive, SES, Holt, Random Forest)
using rolling-origin cross-validation:
- Strictly chronological partitions without data shuffling.
- Zero future data leakage: models train exclusively on data preceding each forecast origin.
- Identical forecast origins and validation windows across all eligible candidate models.
- Reusable evaluation metrics: MAE, RMSE, and WAPE.
- WAPE returns None when total actual demand in the validation window is zero.
- Resilient model execution: a failure in one model candidate never aborts evaluation of others.
- Respects stockout censoring during evaluation to prevent out-of-stock days from penalizing demand models.
"""

from __future__ import annotations

import copy
import math
from dataclasses import dataclass, field
from collections.abc import Mapping, Sequence
from typing import Any, Literal

import numpy as np
import pandas as pd

from app.schemas.dataset import DemandObservation, ProductDemandSeries
from app.schemas.stockout import StockoutPeriod
from app.services.forecasting.features import regularize_daily_series
from app.services.forecasting.models.exponential_smoothing import (
    forecast_holt_linear,
    forecast_simple_exponential_smoothing,
)
from app.services.forecasting.models.random_forest import forecast_random_forest
from app.services.forecasting.models.seasonal_naive import forecast_seasonal_naive
from app.services.forecasting.service import DEFAULT_WINDOW_DAYS, forecast_demand

DEFAULT_EVAL_HORIZON_DAYS: int = 7
DEFAULT_NUM_FOLDS: int = 3
DEFAULT_MIN_TRAIN_DAYS: int = 7


@dataclass(frozen=True)
class FoldEvaluationMetrics:
    """Evaluation metrics for a single model on a single validation fold."""

    foldIndex: int
    forecastOrigin: str
    validationStartDate: str
    validationEndDate: str
    mae: float
    rmse: float
    wape: float | None
    evaluatedObservations: int
    actualDemandSum: float
    predictedDemandSum: float
    foldNotes: list[str] = field(default_factory=list)
    absoluteErrorSum: float | None = None
    squaredErrorSum: float | None = None


@dataclass(frozen=True)
class CandidateModelEvaluation:
    """Aggregated evaluation across all folds for an individual model."""

    modelName: str
    status: Literal["evaluated", "insufficient_history", "failed", "skipped"]
    foldCount: int
    mae: float | None
    rmse: float | None
    wape: float | None
    evaluatedObservations: int
    actualDemandSum: float
    folds: list[FoldEvaluationMetrics]
    reason: str | None = None
    absoluteErrorSum: float | None = None
    squaredErrorSum: float | None = None
    predictedDemandSum: float = 0.0


@dataclass(frozen=True)
class WalkForwardEvaluationResult:
    """Complete multi-model walk-forward comparison result for a product."""

    productId: str
    evalHorizonDays: int
    requestedFolds: int
    completedFolds: int
    evaluationWindows: list[dict[str, str]]
    models: dict[str, CandidateModelEvaluation]
    notes: list[str]

    def get_model(self, model_name: str) -> CandidateModelEvaluation | None:
        return self.models.get(model_name)


# ---------------------------------------------------------------------------
# Metric Calculation Primitives
# ---------------------------------------------------------------------------

def compute_mae(actuals: Sequence[float], predictions: Sequence[float]) -> float:
    """Calculate Mean Absolute Error (MAE)."""
    _validate_metric_inputs(actuals, predictions)
    if not actuals:
        return 0.0
    abs_errors = [abs(y - y_hat) for y, y_hat in zip(actuals, predictions)]
    return round(float(sum(abs_errors) / len(actuals)), 4)


def compute_rmse(actuals: Sequence[float], predictions: Sequence[float]) -> float:
    """Calculate Root Mean Squared Error (RMSE)."""
    _validate_metric_inputs(actuals, predictions)
    if not actuals:
        return 0.0
    sq_errors = [(y - y_hat) ** 2 for y, y_hat in zip(actuals, predictions)]
    return round(float(math.sqrt(sum(sq_errors) / len(actuals))), 4)


def compute_wape(actuals: Sequence[float], predictions: Sequence[float]) -> float | None:
    """Calculate Weighted Absolute Percentage Error (WAPE).

    Formula: (sum(|actual - predicted|) / sum(actual)) * 100
    Returns None if sum(actuals) == 0 to prevent division by zero.
    Never uses MAPE.
    """
    _validate_metric_inputs(actuals, predictions)
    if not actuals:
        return None
    actual_sum = float(sum(actuals))
    if actual_sum <= 0.0:
        return None
    abs_errors = [abs(y - y_hat) for y, y_hat in zip(actuals, predictions)]
    wape = (sum(abs_errors) / actual_sum) * 100.0
    return round(float(wape), 2)


def compute_evaluation_metrics(
    actuals: Sequence[float],
    predictions: Sequence[float],
) -> tuple[float, float, float | None]:
    """Calculate MAE, RMSE, and WAPE together in a single pass."""
    return (
        compute_mae(actuals, predictions),
        compute_rmse(actuals, predictions),
        compute_wape(actuals, predictions),
    )


# ---------------------------------------------------------------------------
# Walk-Forward Validation Engine
# ---------------------------------------------------------------------------

def evaluate_models_walk_forward(
    series: ProductDemandSeries | pd.DataFrame | Sequence[Mapping[str, Any]] | None,
    *,
    candidate_models: Sequence[str] = (
        "moving_average",
        "seasonal_naive",
        "simple_exponential_smoothing",
        "holt_linear",
        "random_forest",
    ),
    eval_horizon_days: int = DEFAULT_EVAL_HORIZON_DAYS,
    window_days: int = DEFAULT_WINDOW_DAYS,
    _regularized_dataframe: pd.DataFrame | None = None,
    num_folds: int = DEFAULT_NUM_FOLDS,
    min_train_days: int = DEFAULT_MIN_TRAIN_DAYS,
    stockout_periods: Sequence[StockoutPeriod | Mapping[str, Any]] | None = None,
    missing_date_policy: Literal["impute_zero", "exclude"] = "impute_zero",
    censor_confirmed_stockouts: bool = True,
    censor_suspected_stockouts: bool = False,
    product_id: str | None = None,
) -> WalkForwardEvaluationResult:
    """Run chronological walk-forward rolling-origin evaluation across candidate models.

    Parameters
    ----------
    series : ProductDemandSeries | DataFrame | Sequence | None
        Product demand observations.
    candidate_models : Sequence[str]
        List of model names to evaluate.
    eval_horizon_days : int
        Window size in days for each validation fold (default: 7).
    num_folds : int
        Desired number of folds (default: 3).
    min_train_days : int
        Minimum training span in calendar days required for the first fold.
    stockout_periods : Sequence[StockoutPeriod] | None
        Detected stockout periods from Task 4.
    missing_date_policy : 'impute_zero' | 'exclude'
        Handling of unrecorded days in validation actuals.
    """
    _validate_parameters(eval_horizon_days, num_folds, min_train_days, window_days)

    # 1. Regularize entire series into continuous daily UTC DataFrame
    reg_df = _regularized_dataframe
    if reg_df is None:
        reg_df = regularize_daily_series(
            series=series,
            product_id=product_id,
            missing_date_policy=missing_date_policy,
        )

    resolved_pid = str(reg_df["productId"].iloc[0]) if not reg_df.empty else (product_id or "unknown-product")
    notes: list[str] = []

    if reg_df.empty:
        return _empty_evaluation_result(resolved_pid, eval_horizon_days, num_folds, candidate_models, "No sales data available.")

    total_span_days = len(reg_df)

    # 2. Determine eligible fold count
    # Each fold requires eval_horizon_days for validation, and the earliest fold requires >= min_train_days
    max_possible_folds = (total_span_days - min_train_days) // eval_horizon_days

    if max_possible_folds < 1:
        min_required_span = min_train_days + eval_horizon_days
        reason = (
            f"Historical span ({total_span_days} days) is less than minimum required "
            f"({min_required_span} days = {min_train_days} train + {eval_horizon_days} validation)."
        )
        return _empty_evaluation_result(resolved_pid, eval_horizon_days, num_folds, candidate_models, reason)

    actual_folds_count = min(num_folds, max_possible_folds)

    if actual_folds_count < num_folds:
        notes.append(
            f"Requested {num_folds} folds, but history span ({total_span_days} days) supports {actual_folds_count} "
            f"chronological fold(s) with {eval_horizon_days}-day horizons and >= {min_train_days} train days."
        )

    # 3. Construct chronological validation windows and training origins
    # Folds are indexed from 0 (earliest) to actual_folds_count - 1 (most recent)
    fold_splits: list[dict[str, Any]] = []
    for k in range(actual_folds_count - 1, -1, -1):
        # Val start is (k + 1) * H days from end; val end is k * H days from end
        val_end_idx = total_span_days - 1 - (k * eval_horizon_days)
        val_start_idx = val_end_idx - eval_horizon_days + 1
        train_end_idx = val_start_idx - 1

        val_dates = reg_df.iloc[val_start_idx : val_end_idx + 1]["date"].tolist()
        val_actuals = reg_df.iloc[val_start_idx : val_end_idx + 1]["observed_quantity"].tolist()
        train_end_date = str(reg_df.iloc[train_end_idx]["date"])

        fold_splits.append({
            "foldIndex": len(fold_splits),
            "trainEndDate": train_end_date,
            "valStartDate": val_dates[0],
            "valEndDate": val_dates[-1],
            "valDates": val_dates,
            "valActuals": val_actuals,
            "trainSpanDays": train_end_idx + 1,
        })

    # Every candidate uses the same chronological training cut for a given
    # fold. Cache each slice and model input on first use for this request,
    # rather than copying and converting it independently for each candidate.
    # Lazy construction also avoids work when no candidates are requested or
    # every candidate is ineligible before reaching later folds.
    fold_training_data: dict[int, tuple[ProductDemandSeries, int]] = {}

    # Prepare stockout dates set if stockout censoring is requested
    stockout_dates = _extract_stockout_dates(stockout_periods, censor_confirmed_stockouts, censor_suspected_stockouts)

    # 4. Evaluate each candidate model across all identical folds
    model_evaluations: dict[str, CandidateModelEvaluation] = {}

    for model_name in candidate_models:
        model_eval = _evaluate_single_candidate(
            model_name=model_name,
            reg_df=reg_df,
            fold_splits=fold_splits,
            eval_horizon_days=eval_horizon_days,
            window_days=window_days,
            stockout_periods=stockout_periods,
            stockout_dates=stockout_dates,
            missing_date_policy=missing_date_policy,
            censor_confirmed_stockouts=censor_confirmed_stockouts,
            censor_suspected_stockouts=censor_suspected_stockouts,
            fold_training_data=fold_training_data,
        )
        model_evaluations[model_name] = model_eval

    eval_window_summaries = [
        {
            "foldIndex": str(f["foldIndex"]),
            "forecastOrigin": f["trainEndDate"],
            "validationStartDate": f["valStartDate"],
            "validationEndDate": f["valEndDate"],
        }
        for f in fold_splits
    ]

    return WalkForwardEvaluationResult(
        productId=resolved_pid,
        evalHorizonDays=eval_horizon_days,
        requestedFolds=num_folds,
        completedFolds=actual_folds_count,
        evaluationWindows=eval_window_summaries,
        models=model_evaluations,
        notes=notes,
    )


# ---------------------------------------------------------------------------
# Internal Candidate Evaluation Dispatcher
# ---------------------------------------------------------------------------

def _evaluate_single_candidate(
    model_name: str,
    reg_df: pd.DataFrame,
    fold_splits: list[dict[str, Any]],
    eval_horizon_days: int,
    window_days: int,
    stockout_periods: Sequence[StockoutPeriod | Mapping[str, Any]] | None,
    stockout_dates: set[str],
    missing_date_policy: Literal["impute_zero", "exclude"],
    censor_confirmed_stockouts: bool,
    censor_suspected_stockouts: bool,
    fold_training_data: dict[int, tuple[ProductDemandSeries, int]] | None = None,
) -> CandidateModelEvaluation:
    """Evaluate one model across all fold splits."""
    fold_metrics_list: list[FoldEvaluationMetrics] = []
    all_abs_errors: list[float] = []
    all_sq_errors: list[float] = []
    total_actual_sum: float = 0.0
    total_eval_count: int = 0

    for fold in fold_splits:
        train_end_date = fold["trainEndDate"]
        val_dates = fold["valDates"]
        raw_actuals = fold["valActuals"]

        # Slice training DataFrame strictly <= train_end_date (zero future data leakage)
        if fold_training_data is not None:
            cached_training_data = fold_training_data.get(fold["foldIndex"])
            if cached_training_data is None:
                train_slice_df = reg_df.loc[reg_df["date"] <= train_end_date]
                cached_training_data = (
                    _df_to_product_demand_series(train_slice_df),
                    len(train_slice_df),
                )
                fold_training_data[fold["foldIndex"]] = cached_training_data
                del train_slice_df
            train_series, train_span_days = cached_training_data
        else:
            train_slice_df = reg_df.loc[reg_df["date"] <= train_end_date].copy()
            train_series = _df_to_product_demand_series(train_slice_df)
            train_span_days = len(train_slice_df)

        # Check candidate minimum data requirements for this fold
        ineligible_reason = _check_model_eligibility(model_name, train_series, train_span_days)
        if ineligible_reason is not None:
            return CandidateModelEvaluation(
                modelName=model_name,
                status="insufficient_history",
                foldCount=len(fold_metrics_list),
                mae=None,
                rmse=None,
                wape=None,
                evaluatedObservations=0,
                actualDemandSum=0.0,
                folds=fold_metrics_list,
                reason=ineligible_reason,
            )

        # Run candidate prediction
        try:
            predictions = _dispatch_model_prediction(
                model_name=model_name,
                train_series=train_series,
                horizon_days=eval_horizon_days,
                window_days=window_days,
                stockout_periods=stockout_periods,
                missing_date_policy=missing_date_policy,
                censor_confirmed_stockouts=censor_confirmed_stockouts,
                censor_suspected_stockouts=censor_suspected_stockouts,
            )
        except Exception as e:
            return CandidateModelEvaluation(
                modelName=model_name,
                status="failed",
                foldCount=len(fold_metrics_list),
                mae=None,
                rmse=None,
                wape=None,
                evaluatedObservations=total_eval_count,
                actualDemandSum=total_actual_sum,
                folds=fold_metrics_list,
                reason=f"Model execution failed on fold {fold['foldIndex']}: {e}",
            )

        # Align validation actuals with predictions (handling stockout censoring and missing dates)
        fold_actuals: list[float] = []
        fold_predictions: list[float] = []
        fold_notes: list[str] = []

        pred_by_date = {p.date: p.predictedQuantityFloat for p in predictions}

        for d_str, y_val in zip(val_dates, raw_actuals):
            # Under stockout censoring, confirmed stockout days in validation are omitted
            # so the model is not penalized for zero observed sales caused by zero supply
            if d_str in stockout_dates:
                fold_notes.append(f"Date {d_str} was out of stock; omitted from validation metrics.")
                continue

            if pd.isna(y_val):
                if missing_date_policy == "impute_zero":
                    y_actual = 0.0
                else:
                    # exclude policy skips missing dates
                    continue
            else:
                y_actual = float(y_val)

            y_hat = pred_by_date.get(d_str, 0.0)
            fold_actuals.append(y_actual)
            fold_predictions.append(y_hat)

        if not fold_actuals:
            # All validation dates were skipped/censored
            continue

        f_mae, f_rmse, f_wape = compute_evaluation_metrics(fold_actuals, fold_predictions)
        f_actual_sum = float(sum(fold_actuals))
        f_pred_sum = float(sum(fold_predictions))

        fold_metrics_list.append(
            FoldEvaluationMetrics(
                foldIndex=fold["foldIndex"],
                forecastOrigin=train_end_date,
                validationStartDate=fold["valStartDate"],
                validationEndDate=fold["valEndDate"],
                mae=f_mae,
                rmse=f_rmse,
                wape=f_wape,
                evaluatedObservations=len(fold_actuals),
                actualDemandSum=round(f_actual_sum, 4),
                predictedDemandSum=round(f_pred_sum, 4),
                foldNotes=fold_notes,
                absoluteErrorSum=float(sum(abs(y - yh) for y, yh in zip(fold_actuals, fold_predictions))),
                squaredErrorSum=float(sum((y - yh) ** 2 for y, yh in zip(fold_actuals, fold_predictions))),
            )
        )

        abs_errs = [abs(y - yh) for y, yh in zip(fold_actuals, fold_predictions)]
        sq_errs = [(y - yh) ** 2 for y, yh in zip(fold_actuals, fold_predictions)]
        all_abs_errors.extend(abs_errs)
        all_sq_errors.extend(sq_errs)
        total_actual_sum += f_actual_sum
        total_eval_count += len(fold_actuals)

    if not fold_metrics_list or total_eval_count == 0:
        return CandidateModelEvaluation(
            modelName=model_name,
            status="insufficient_history",
            foldCount=0,
            mae=None,
            rmse=None,
            wape=None,
            evaluatedObservations=0,
            actualDemandSum=0.0,
            folds=[],
            reason="No observations were eligible for evaluation across folds.",
        )

    # Multi-fold Aggregation: sum of errors divided by total counts / total actuals
    # (avoiding the statistical fallacy of averaging percentages directly)
    agg_mae = round(float(sum(all_abs_errors) / total_eval_count), 4)
    agg_rmse = round(float(math.sqrt(sum(all_sq_errors) / total_eval_count)), 4)
    agg_wape = (
        round(float((sum(all_abs_errors) / total_actual_sum) * 100.0), 2)
        if total_actual_sum > 0
        else None
    )

    return CandidateModelEvaluation(
        modelName=model_name,
        status="evaluated",
        foldCount=len(fold_metrics_list),
        mae=agg_mae,
        rmse=agg_rmse,
        wape=agg_wape,
        evaluatedObservations=total_eval_count,
        actualDemandSum=round(total_actual_sum, 4),
        folds=fold_metrics_list,
        reason=None,
        absoluteErrorSum=float(sum(all_abs_errors)),
        squaredErrorSum=float(sum(all_sq_errors)),
        predictedDemandSum=round(sum(f.predictedDemandSum for f in fold_metrics_list), 4),
    )


# ---------------------------------------------------------------------------
# Dispatcher & Eligibility Helpers
# ---------------------------------------------------------------------------

def _dispatch_model_prediction(
    model_name: str,
    train_series: ProductDemandSeries,
    horizon_days: int,
    window_days: int,
    stockout_periods: Sequence[StockoutPeriod | Mapping[str, Any]] | None,
    missing_date_policy: Literal["impute_zero", "exclude"],
    censor_confirmed_stockouts: bool,
    censor_suspected_stockouts: bool,
) -> list[Any]:
    """Execute forecast for a given candidate model on the training slice."""
    if model_name == "moving_average":
        resp = forecast_demand(
            data=train_series,
            forecast_horizon_days=horizon_days,
            window_days=window_days,
            missing_date_policy=missing_date_policy,
            run_evaluation=False,
        )
        return resp.forecasts[0].predictions if resp.forecasts else []

    elif model_name == "seasonal_naive":
        res_sn = forecast_seasonal_naive(
            series=train_series,
            forecast_horizon_days=horizon_days,
            stockout_periods=stockout_periods,
            missing_date_policy=missing_date_policy,
            censor_confirmed_stockouts=censor_confirmed_stockouts,
            censor_suspected_stockouts=censor_suspected_stockouts,
        )
        return res_sn.predictions

    elif model_name == "simple_exponential_smoothing":
        res_ses = forecast_simple_exponential_smoothing(
            series=train_series,
            forecast_horizon_days=horizon_days,
            stockout_periods=stockout_periods,
            missing_date_policy=missing_date_policy,
            censor_confirmed_stockouts=censor_confirmed_stockouts,
            censor_suspected_stockouts=censor_suspected_stockouts,
        )
        return res_ses.predictions

    elif model_name == "holt_linear":
        res_holt = forecast_holt_linear(
            series=train_series,
            forecast_horizon_days=horizon_days,
            stockout_periods=stockout_periods,
            missing_date_policy=missing_date_policy,
            censor_confirmed_stockouts=censor_confirmed_stockouts,
            censor_suspected_stockouts=censor_suspected_stockouts,
        )
        return res_holt.predictions

    elif model_name == "random_forest":
        res_rf = forecast_random_forest(
            series=train_series,
            forecast_horizon_days=horizon_days,
            stockout_periods=stockout_periods,
            missing_date_policy=missing_date_policy,
            censor_confirmed_stockouts=censor_confirmed_stockouts,
            censor_suspected_stockouts=censor_suspected_stockouts,
            min_train_samples=10,
        )
        return res_rf.predictions

    else:
        raise ValueError(f"Unknown forecasting model: '{model_name}'")


def _check_model_eligibility(model_name: str, series: ProductDemandSeries, span_days: int) -> str | None:
    """Verify if a model satisfies minimum historical data requirements."""
    obs_count = series.observationCount
    if obs_count == 0 or span_days < 3:
        return f"Insufficient history ({span_days} days span, {obs_count} observations)."

    if model_name == "random_forest":
        # Random Forest requires 14 burn-in days + 10 minimum training samples = 24 days
        if span_days < 24:
            return f"Random Forest requires >= 24 days historical span for lag_14 and training samples, got {span_days} days."

    elif model_name == "seasonal_naive":
        if span_days < 7:
            return f"Seasonal Naive requires >= 7 days historical span for a full weekly cycle, got {span_days} days."

    elif model_name == "holt_linear":
        if obs_count < 2:
            return f"Holt's Linear Trend requires >= 2 observations to calculate initial trend, got {obs_count}."

    return None


def _df_to_product_demand_series(df: pd.DataFrame) -> ProductDemandSeries:
    """Convert a regularized slice back to ProductDemandSeries for model inputs."""
    if df.empty:
        return ProductDemandSeries(
            productId="unknown-product",
            firstObservedDate=None,
            lastObservedDate=None,
            historySpanDays=0,
            observationCount=0,
            totalObservedQuantity=0,
            missingDates=[],
            observations=[],
        )

    pid = str(df["productId"].iloc[0])
    valid_rows = df.loc[df["observed_quantity"].notna() & (~df["is_missing_date"])].copy()

    observations = [
        DemandObservation(
            date=str(observation_date),
            observedQuantity=int(round(float(quantity))),
            saleCount=1,
        )
        for observation_date, quantity in valid_rows[["date", "observed_quantity"]].itertuples(
            index=False, name=None
        )
    ]

    first_date = str(df["date"].iloc[0])
    last_date = str(df["date"].iloc[-1])
    span = len(df)
    obs_dates = {o.date for o in observations}
    missing_dates = df.loc[df["is_missing_date"], "date"].tolist()

    return ProductDemandSeries(
        productId=pid,
        firstObservedDate=first_date,
        lastObservedDate=last_date,
        historySpanDays=span,
        observationCount=len(observations),
        totalObservedQuantity=sum(o.observedQuantity for o in observations),
        missingDates=missing_dates,
        observations=observations,
    )


def _extract_stockout_dates(
    stockout_periods: Sequence[StockoutPeriod | Mapping[str, Any]] | None,
    censor_confirmed: bool,
    censor_suspected: bool,
) -> set[str]:
    """Collect set of calendar dates identified as censored stockouts."""
    if not stockout_periods:
        return set()

    stockout_dates: set[str] = set()
    for period in stockout_periods:
        p_class = getattr(period, "classification", None) or (
            period.get("classification") if isinstance(period, Mapping) else None
        )
        if not p_class:
            continue

        should_censor = (p_class == "confirmed_stockout" and censor_confirmed) or (
            p_class == "suspected_stockout" and censor_suspected
        )
        if not should_censor:
            continue

        p_start = getattr(period, "startDate", None) or (
            period.get("startDate") if isinstance(period, Mapping) else None
        )
        p_end = getattr(period, "endDate", None) or (
            period.get("endDate") if isinstance(period, Mapping) else None
        )
        if not p_start or not p_end:
            continue

        days = pd.date_range(start=p_start, end=p_end, freq="D").strftime("%Y-%m-%d")
        stockout_dates.update(days)

    return stockout_dates


def _empty_evaluation_result(
    product_id: str,
    eval_horizon: int,
    requested_folds: int,
    candidate_models: Sequence[str],
    reason: str,
) -> WalkForwardEvaluationResult:
    """Build an empty WalkForwardEvaluationResult when history is insufficient."""
    model_evals = {
        name: CandidateModelEvaluation(
            modelName=name,
            status="insufficient_history",
            foldCount=0,
            mae=None,
            rmse=None,
            wape=None,
            evaluatedObservations=0,
            actualDemandSum=0.0,
            folds=[],
            reason=reason,
        )
        for name in candidate_models
    }
    return WalkForwardEvaluationResult(
        productId=product_id,
        evalHorizonDays=eval_horizon,
        requestedFolds=requested_folds,
        completedFolds=0,
        evaluationWindows=[],
        models=model_evals,
        notes=[reason],
    )


def _validate_parameters(horizon: int, folds: int, min_train: int, window_days: int) -> None:
    if horizon < 1:
        raise ValueError(f"eval_horizon_days must be >= 1, got {horizon}")
    if folds < 1:
        raise ValueError(f"num_folds must be >= 1, got {folds}")
    if min_train < 1:
        raise ValueError(f"min_train_days must be >= 1, got {min_train}")
    if window_days < 1:
        raise ValueError(f"window_days must be >= 1, got {window_days}")


def _validate_metric_inputs(actuals: Sequence[float], predictions: Sequence[float]) -> None:
    if len(actuals) != len(predictions):
        raise ValueError(f"Actuals count ({len(actuals)}) must match predictions count ({len(predictions)})")
    if any(not math.isfinite(float(value)) for value in actuals):
        raise ValueError("Actual demand values must be finite")
    if any(not math.isfinite(float(value)) for value in predictions):
        raise ValueError("Predicted demand values must be finite")
    if any(value < 0 for value in actuals):
        raise ValueError("Actual demand values must be non-negative")
    if any(value < 0 for value in predictions):
        raise ValueError("Predicted demand values must be non-negative")
