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
import numbers
from dataclasses import dataclass, field, replace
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
    forecast_run_id: str | None = None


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
    forecast_run_id: str | None = None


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
    forecast_run_id: str | None = None

    def get_model(self, model_name: str) -> CandidateModelEvaluation | None:
        return self.models.get(model_name)


# ---------------------------------------------------------------------------
# Metric Calculation Primitives
# ---------------------------------------------------------------------------

def compute_mae(actuals: Sequence[float], predictions: Sequence[float]) -> float:
    """Calculate Mean Absolute Error (MAE)."""
    actual_values, predicted_values = _validate_metric_inputs(actuals, predictions)
    return _compute_mae_from_normalized(actual_values, predicted_values)


def compute_rmse(actuals: Sequence[float], predictions: Sequence[float]) -> float:
    """Calculate Root Mean Squared Error (RMSE)."""
    actual_values, predicted_values = _validate_metric_inputs(actuals, predictions)
    return _compute_rmse_from_normalized(actual_values, predicted_values)


def _compute_rmse_from_normalized(actuals: list[float], predictions: list[float]) -> float:
    if not actuals:
        return 0.0
    errors = _absolute_errors(actuals, predictions)
    scale = max(errors, default=0.0)
    if scale == 0.0:
        return 0.0
    # Scaled sum of squares avoids overflowing solely because errors are large.
    rms = scale * math.sqrt(math.fsum((error / scale) ** 2 for error in errors) / len(errors))
    return _finite_metric(rms, "RMSE")


def compute_wape(actuals: Sequence[float], predictions: Sequence[float]) -> float | None:
    """Calculate Weighted Absolute Percentage Error (WAPE).

    Formula: (sum(|actual - predicted|) / sum(actual)) * 100
    Returns None if sum(actuals) == 0 to prevent division by zero.
    Never uses MAPE.
    """
    actual_values, predicted_values = _validate_metric_inputs(actuals, predictions)
    return _compute_wape_from_normalized(actual_values, predicted_values)


def _compute_mae_from_normalized(actuals: list[float], predictions: list[float]) -> float:
    if not actuals:
        return 0.0
    abs_errors = _absolute_errors(actuals, predictions)
    return _finite_metric(_finite_sum(abs_errors, "MAE absolute-error sum") / len(actuals), "MAE")


def _compute_wape_from_normalized(actuals: list[float], predictions: list[float]) -> float | None:
    if not actuals:
        return None
    actual_sum = _finite_sum(actuals, "WAPE actual-demand sum")
    if actual_sum <= 0.0:
        return None
    abs_sum = _finite_sum(_absolute_errors(actuals, predictions), "WAPE absolute-error sum")
    # Divide before multiplying where possible to avoid an avoidable intermediate overflow.
    ratio = abs_sum / actual_sum
    wape = ratio * 100.0
    return _finite_metric(wape, "WAPE", digits=2)


def compute_evaluation_metrics(
    actuals: Sequence[float],
    predictions: Sequence[float],
) -> tuple[float, float, float | None]:
    """Calculate MAE, RMSE, and WAPE together in a single pass."""
    actual_values, predicted_values = _validate_metric_inputs(actuals, predictions)
    return (
        _compute_mae_from_normalized(actual_values, predicted_values),
        _compute_rmse_from_normalized(actual_values, predicted_values),
        _compute_wape_from_normalized(actual_values, predicted_values),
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
    sanitize_exception_reasons: bool = False,
    require_complete_predictions: bool = True,
    forecast_run_id: str | None = None,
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
        return _empty_evaluation_result(resolved_pid, eval_horizon_days, num_folds, candidate_models, "No sales data available.", forecast_run_id)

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
        return _empty_evaluation_result(resolved_pid, eval_horizon_days, num_folds, candidate_models, reason, forecast_run_id)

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
            sanitize_exception_reasons=sanitize_exception_reasons,
            require_complete_predictions=require_complete_predictions,
            forecast_run_id=forecast_run_id,
        )
        model_evaluations[model_name] = replace(
            model_eval, forecast_run_id=forecast_run_id
        )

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
        forecast_run_id=forecast_run_id,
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
    sanitize_exception_reasons: bool = False,
    require_complete_predictions: bool = True,
    forecast_run_id: str | None = None,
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
                forecast_run_id=forecast_run_id,
            )
        except Exception as exc:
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
                reason=(
                    f"Model execution failed on fold {fold['foldIndex']}."
                    if sanitize_exception_reasons
                    else f"Model execution failed on fold {fold['foldIndex']}: {exc}"
                ),
            )

        # Align validation actuals with predictions (handling stockout censoring and missing dates)
        fold_actuals: list[float] = []
        fold_predictions: list[float] = []
        fold_notes: list[str] = []

        pred_by_date = {p.date: p.predictedQuantityFloat for p in predictions}
        validation_date_set = set(val_dates)
        required_prediction_dates = {
            day
            for day, actual in zip(val_dates, raw_actuals)
            if day not in stockout_dates
            and not (pd.isna(actual) and missing_date_policy == "exclude")
        }
        if require_complete_predictions and (
            len(pred_by_date) != len(predictions)
            or not required_prediction_dates.issubset(pred_by_date)
            or not set(pred_by_date).issubset(validation_date_set)
        ):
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
                reason="Candidate omitted or returned an invalid prediction; coverage was incomplete, duplicated, or outside the validation window.",
            )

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

            y_hat = pred_by_date.get(d_str)
            try:
                valid_prediction = (
                    y_hat is not None
                    and math.isfinite(float(y_hat))
                    and not isinstance(y_hat, bool)
                    and float(y_hat) >= 0
                )
            except (TypeError, ValueError, OverflowError):
                valid_prediction = False
            if require_complete_predictions and not valid_prediction:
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
                    reason="Candidate omitted or returned an invalid prediction for an eligible tuning date.",
                )
            # Missing values are only permissible for explicit legacy callers that
            # opted out of complete coverage. Production evaluation always fails closed.
            y_hat = float(y_hat) if y_hat is not None else 0.0
            fold_actuals.append(y_actual)
            fold_predictions.append(y_hat)

        if not fold_actuals:
            # All validation dates were skipped/censored
            continue

        try:
            f_mae, f_rmse, f_wape = compute_evaluation_metrics(fold_actuals, fold_predictions)
            f_actual_sum = _finite_sum(fold_actuals, "Actual-demand sum")
            f_pred_sum = _finite_sum(fold_predictions, "Predicted-demand sum")
            fold_abs = _absolute_errors(fold_actuals, fold_predictions)
            fold_abs_sum = _finite_sum(fold_abs, "Absolute-error sum")
            fold_sq_sum = _finite_sum([error * error for error in fold_abs], "Squared-error sum")
        except ValueError as exc:
            return CandidateModelEvaluation(
                modelName=model_name, status="failed", foldCount=len(fold_metrics_list),
                mae=None, rmse=None, wape=None, evaluatedObservations=total_eval_count,
                actualDemandSum=total_actual_sum, folds=fold_metrics_list,
                reason=f"Metric calculation failed on fold {fold['foldIndex']}: {exc}",
            )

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
                absoluteErrorSum=fold_abs_sum,
                squaredErrorSum=fold_sq_sum,
                forecast_run_id=forecast_run_id,
            )
        )

        abs_errs = fold_abs
        sq_errs = [error * error for error in fold_abs]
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
    try:
        agg_abs_sum = _finite_sum(all_abs_errors, "Aggregated absolute-error sum")
        agg_sq_sum = _finite_sum(all_sq_errors, "Aggregated squared-error sum")
        agg_actual_sum = _finite_sum([total_actual_sum], "Aggregated actual-demand sum")
        agg_mae = _finite_metric(agg_abs_sum / total_eval_count, "Aggregated MAE")
        agg_rmse = _finite_metric(math.sqrt(agg_sq_sum / total_eval_count), "Aggregated RMSE")
        agg_wape = (
            _finite_metric((agg_abs_sum / agg_actual_sum) * 100.0, "Aggregated WAPE", digits=2)
            if agg_actual_sum > 0 else None
        )
    except ValueError as exc:
        return CandidateModelEvaluation(
            modelName=model_name, status="failed", foldCount=len(fold_metrics_list),
            mae=None, rmse=None, wape=None, evaluatedObservations=total_eval_count,
            actualDemandSum=total_actual_sum, folds=fold_metrics_list,
            reason=f"Metric aggregation failed: {exc}",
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
    forecast_run_id: str | None = None,
) -> list[Any]:
    """Execute forecast for a given candidate model on the training slice."""
    if model_name == "moving_average":
        resp = forecast_demand(
            data=train_series,
            forecast_horizon_days=horizon_days,
            window_days=window_days,
            missing_date_policy=missing_date_policy,
            run_evaluation=False,
            forecast_run_id=forecast_run_id,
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
    forecast_run_id: str | None = None,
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
            forecast_run_id=forecast_run_id,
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
        forecast_run_id=forecast_run_id,
    )


def _validate_parameters(horizon: int, folds: int, min_train: int, window_days: int) -> None:
    for name, value in (
        ("eval_horizon_days", horizon),
        ("num_folds", folds),
        ("min_train_days", min_train),
        ("window_days", window_days),
    ):
        if isinstance(value, (bool, np.bool_)) or not isinstance(value, numbers.Integral):
            raise ValueError(f"{name} must be a positive integer")
    if horizon < 1:
        raise ValueError(f"eval_horizon_days must be >= 1, got {horizon}")
    if folds < 1:
        raise ValueError(f"num_folds must be >= 1, got {folds}")
    if min_train < 1:
        raise ValueError(f"min_train_days must be >= 1, got {min_train}")
    if window_days < 1:
        raise ValueError(f"window_days must be >= 1, got {window_days}")


def _validate_metric_inputs(
    actuals: Sequence[float], predictions: Sequence[float]
) -> tuple[list[float], list[float]]:
    if len(actuals) != len(predictions):
        raise ValueError(f"Actuals count ({len(actuals)}) must match predictions count ({len(predictions)})")
    actual_values = [_metric_number(value, "Actual demand values") for value in actuals]
    predicted_values = [_metric_number(value, "Predicted demand values") for value in predictions]
    if any(value < 0 for value in actual_values):
        raise ValueError("Actual demand values must be non-negative")
    if any(value < 0 for value in predicted_values):
        raise ValueError("Predicted demand values must be non-negative")
    return actual_values, predicted_values


def _metric_number(value: Any, label: str) -> float:
    if isinstance(value, (bool, np.bool_)) or isinstance(value, (str, bytes)):
        raise ValueError(f"{label} must be finite numeric values")
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        raise ValueError(f"{label} must be finite numeric values") from None
    if not math.isfinite(number):
        raise ValueError(f"{label} must be finite")
    return number


def _finite_metric(value: float, label: str, digits: int = 4) -> float:
    if not math.isfinite(value):
        raise ValueError(f"{label} is not representable as a finite value")
    rounded = round(value, digits)
    if not math.isfinite(rounded):
        raise ValueError(f"{label} is not representable as a finite value")
    return float(rounded)


def _finite_sum(values: Sequence[float], label: str) -> float:
    try:
        result = math.fsum(values)
    except (OverflowError, ValueError):
        raise ValueError(f"{label} is not representable as a finite value") from None
    if not math.isfinite(result):
        raise ValueError(f"{label} is not representable as a finite value")
    return result


def _absolute_errors(actuals: Sequence[float], predictions: Sequence[float]) -> list[float]:
    errors: list[float] = []
    for actual, predicted in zip(actuals, predictions):
        error = abs(actual - predicted)
        if not math.isfinite(error):
            raise ValueError("Absolute error is not representable as a finite value")
        errors.append(error)
    return errors
