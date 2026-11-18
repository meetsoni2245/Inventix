"""Temporal backtesting and untouched holdout orchestration engine.

Implements Task 9 Phase B:
- Chronological partitioning into historical training/tuning region and an untouched holdout (56-84 days).
- Multi-horizon evaluation (1, 7, 14 days) via rolling-origin chronological folds.
- Strict holdout isolation: holdout data is strictly sealed during candidate evaluation and champion selection.
- Preprocessing and model fitting are strictly chronological with zero future data leakage.
- Integrates Phase A data qualification and respects stockout/censoring policies.
- Clean in-memory architecture: no database connections, no API changes.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any, Literal

import pandas as pd
from pydantic import BaseModel, ConfigDict, Field

from app.schemas.dataset import DemandObservation, ProductDemandSeries
from app.schemas.forecasting import DailyForecastPoint
from app.schemas.stockout import StockoutPeriod
from app.services.dataset_preparation.qualification import (
    MIN_DAYS_SEASONAL_ELIGIBILITY,
    ProductQualificationSummary,
    QualifiedDailyRecord,
    RetailDataQualificationResult,
    qualify_retail_data,
)
from app.services.forecasting.advanced_service import (
    AdvancedForecastResult,
    _dispatch_full_model,
)
from app.services.forecasting.evaluation import (
    CandidateModelEvaluation,
    DEFAULT_MIN_TRAIN_DAYS,
    DEFAULT_WINDOW_DAYS,
    FoldEvaluationMetrics,
    WalkForwardEvaluationResult,
    _df_to_product_demand_series,
    compute_evaluation_metrics,
    evaluate_models_walk_forward,
)
from app.services.forecasting.features import regularize_daily_series
from app.services.forecasting.selector import (
    ModelSelectionResult,
    select_champion,
)


def _checked_finite_sum(values: Sequence[float], label: str) -> float:
    try:
        total = math.fsum(values)
    except OverflowError as exc:
        raise ValueError(f"{label} overflowed during holdout evaluation.") from exc
    if not math.isfinite(total):
        raise ValueError(f"{label} is non-finite during holdout evaluation.")
    return total


def _choose_holdout_winner(holdout_results: Mapping[str, "HoldoutFoldResult"]) -> str | None:
    """Return a descriptive holdout winner only from successfully measured candidates."""
    ranked: list[tuple[float, float, float, str]] = []
    for model_name, result in holdout_results.items():
        if result.evaluation_status != "evaluated":
            continue
        scores = (result.wape, result.mae, result.rmse)
        if not any(score is not None and math.isfinite(score) for score in scores):
            continue
        ranked.append((
            result.wape if result.wape is not None and math.isfinite(result.wape) else float("inf"),
            result.mae if result.mae is not None and math.isfinite(result.mae) else float("inf"),
            result.rmse if result.rmse is not None and math.isfinite(result.rmse) else float("inf"),
            model_name,
        ))
    return min(ranked)[-1] if ranked else None


DEFAULT_HOLDOUT_DAYS: int = 56
VALID_HORIZONS: tuple[int, ...] = (1, 7, 14)


class PartitionBoundaries(BaseModel):
    """Chronological boundaries defining training, evaluation, and holdout regions."""

    model_config = ConfigDict(extra="forbid")

    total_start_date: str
    total_end_date: str
    total_span_days: int
    tuning_start_date: str
    tuning_end_date: str
    tuning_span_days: int
    holdout_start_date: str
    holdout_end_date: str
    holdout_days: int
    is_holdout_sealed: bool = True


class HoldoutFoldResult(BaseModel):
    """Evaluation result of a single candidate on the untouched final holdout."""

    model_config = ConfigDict(extra="forbid")

    model_name: str
    horizon_days: int
    forecast_origin: str
    validation_start_date: str
    validation_end_date: str
    mae: float | None = None
    rmse: float | None = None
    wape: float | None = None
    bias: float | None = None
    total_horizon_observations: int = 0
    evaluated_observations: int = 0
    censored_observations_count: int = 0
    excluded_observations_count: int = 0
    candidate_unscored_observations_count: int = 0
    candidate_prediction_omissions_count: int = 0
    candidate_invalid_predictions_count: int = 0
    censoring_percentage: float = 0.0
    actual_demand_sum: float = 0.0
    predicted_demand_sum: float = 0.0
    absolute_error_sum: float | None = None
    squared_error_sum: float | None = None
    evaluation_status: Literal["evaluated", "insufficient_observations", "failed"] = "evaluated"
    reason: str | None = None
    predictions: list[dict[str, Any]] = Field(default_factory=list)


class ProductBacktestResult(BaseModel):
    """Product-level temporal backtest result containing tuning and holdout outcomes."""

    model_config = ConfigDict(extra="forbid")

    product_key: str
    horizon_days: int
    boundaries: PartitionBoundaries
    qualification_summary: ProductQualificationSummary | None = None
    tuning_evaluation: dict[str, Any] = Field(default_factory=dict)
    tuning_selection: dict[str, Any] = Field(default_factory=dict)
    selected_model: str | None = None
    selection_status: str
    fallback_model: str | None = None
    holdout_results: dict[str, HoldoutFoldResult] = Field(default_factory=dict)
    holdout_winner: str | None = None
    baseline_holdout_wape: float | None = None
    selected_holdout_wape: float | None = None
    wape_improvement_pct: float | None = None
    notes: list[str] = Field(default_factory=list)
    qualification_accounting: dict[str, Any] = Field(default_factory=dict)


def create_chronological_partitions(
    reg_df: pd.DataFrame,
    *,
    holdout_days: int = DEFAULT_HOLDOUT_DAYS,
    min_tuning_days: int = MIN_DAYS_SEASONAL_ELIGIBILITY,
) -> tuple[pd.DataFrame, pd.DataFrame, PartitionBoundaries]:
    """Partition a continuous regularized daily series into tuning and holdout slices.

    Parameters
    ----------
    reg_df : pd.DataFrame
        Continuous regularized daily DataFrame sorted chronologically.
    holdout_days : int
        Number of days reserved for untouched final holdout (recommended 56-84).
    min_tuning_days : int
        Minimum historical span required for tuning region (default: 182 days / 26 weeks).

    Returns
    -------
    tuning_df, holdout_df, boundaries
    """
    if reg_df.empty:
        raise ValueError("Cannot partition an empty DataFrame.")
    if holdout_days < 1:
        raise ValueError("holdout_days must be a positive integer.")

    total_days = len(reg_df)
    if total_days <= holdout_days:
        raise ValueError(
            f"Total history span ({total_days} days) is less than or equal to holdout_days ({holdout_days})."
        )

    tuning_days = total_days - holdout_days
    if tuning_days < min_tuning_days:
        # We record that tuning span is less than ideal 26 weeks, but still partition strictly
        pass

    tuning_df = reg_df.iloc[:tuning_days].copy()
    holdout_df = reg_df.iloc[tuning_days:].copy()

    total_start = str(reg_df.iloc[0]["date"])
    total_end = str(reg_df.iloc[-1]["date"])
    tuning_start = str(tuning_df.iloc[0]["date"])
    tuning_end = str(tuning_df.iloc[-1]["date"])
    holdout_start = str(holdout_df.iloc[0]["date"])
    holdout_end = str(holdout_df.iloc[-1]["date"])

    # Strict chronological assertion: tuning_end must precede holdout_start
    tuning_end_date = date.fromisoformat(tuning_end)
    holdout_start_date = date.fromisoformat(holdout_start)
    if (holdout_start_date - tuning_end_date).days != 1:
        raise AssertionError(
            f"Chronological continuity breach: tuning ends {tuning_end}, holdout begins {holdout_start}"
        )

    boundaries = PartitionBoundaries(
        total_start_date=total_start,
        total_end_date=total_end,
        total_span_days=total_days,
        tuning_start_date=tuning_start,
        tuning_end_date=tuning_end,
        tuning_span_days=tuning_days,
        holdout_start_date=holdout_start,
        holdout_end_date=holdout_end,
        holdout_days=holdout_days,
        is_holdout_sealed=True,
    )

    return tuning_df, holdout_df, boundaries


def run_product_temporal_backtest(
    product_series: ProductDemandSeries | Sequence[QualifiedDailyRecord] | pd.DataFrame,
    *,
    horizon: int = 7,
    holdout_days: int = DEFAULT_HOLDOUT_DAYS,
    candidate_models: Sequence[str] = (
        "moving_average",
        "seasonal_naive",
        "simple_exponential_smoothing",
        "holt_linear",
        "random_forest",
    ),
    qualification_summary: ProductQualificationSummary | None = None,
    stockout_periods: Sequence[StockoutPeriod | Mapping[str, Any]] | None = None,
    censor_confirmed_stockouts: bool = True,
    censor_suspected_stockouts: bool = False,
    missing_date_policy: Literal["impute_zero", "exclude"] = "impute_zero",
    min_successful_folds: int = 2,
    evaluate_holdout_candidates: bool = True,
    product_alias: str | None = None,
    qualification_date_statuses: Mapping[str, str] | None = None,
    qualification_date_bounds: tuple[str | None, str | None] | None = None,
    qualification_accounting: Mapping[str, Any] | None = None,
) -> ProductBacktestResult:
    """Execute leakage-free temporal backtest for a single product across tuning and holdout.

    Workflow
    --------
    1. Regularize the complete series into daily calendar rows.
    2. Chronologically partition into:
       - Tuning slice (ends strictly at `tuning_end_date`)
       - Untouched holdout slice (starts strictly at `holdout_start_date`)
    3. Tuning Phase (Holdout Sealed):
       - Walk-forward evaluation on tuning slice ONLY.
       - Champion selection using `select_champion`.
       - Holdout is strictly unvisited during this step.
    4. Holdout Evaluation Phase (After Model Selection is Frozen):
       - Fit candidate models strictly on data available up to `tuning_end_date`.
       - Generate predictions over holdout window for the requested horizon.
       - Score actual holdout performance (with stockout censoring awareness).
       - Compare baseline Moving Average against Selected Champion.
    """
    if horizon not in VALID_HORIZONS:
        raise ValueError(f"horizon must be one of {VALID_HORIZONS}, got {horizon}")

    # 1. Regularize full series
    if qualification_date_bounds and qualification_date_bounds[0] and qualification_date_bounds[1]:
        reg_df = regularize_daily_series(
            series=product_series,
            missing_date_policy=missing_date_policy,
            start_date=qualification_date_bounds[0],
            end_date=qualification_date_bounds[1],
        )
    else:
        reg_df = regularize_daily_series(
            series=product_series,
            missing_date_policy=missing_date_policy,
        )
    product_id = product_alias or (str(reg_df["productId"].iloc[0]) if not reg_df.empty else "unknown-product")
    if qualification_date_statuses is not None and not reg_df.empty:
        eligible_mask = reg_df["date"].astype(str).map(
            lambda day: qualification_date_statuses.get(day) == "demand_eligible"
        )
        reg_df.loc[~eligible_mask, "observed_quantity"] = float("nan")
        reg_df.loc[~eligible_mask, "is_missing_date"] = True

    # Check minimum span to support holdout + tuning
    min_required_total_days = holdout_days + 14  # At least 14 days of tuning
    if len(reg_df) < min_required_total_days:
        return ProductBacktestResult(
            product_key=product_id,
            horizon_days=horizon,
            boundaries=PartitionBoundaries(
                total_start_date=str(reg_df.iloc[0]["date"]) if not reg_df.empty else "",
                total_end_date=str(reg_df.iloc[-1]["date"]) if not reg_df.empty else "",
                total_span_days=len(reg_df),
                tuning_start_date="",
                tuning_end_date="",
                tuning_span_days=0,
                holdout_start_date="",
                holdout_end_date="",
                holdout_days=holdout_days,
                is_holdout_sealed=True,
            ),
            qualification_summary=qualification_summary,
            selection_status="insufficient_evidence",
            qualification_accounting=dict(qualification_accounting or {}),
            notes=[
                f"History span ({len(reg_df)} days) is insufficient for {holdout_days}-day holdout + tuning."
            ],
        )

    # 2. Chronological partition
    tuning_df, holdout_df, boundaries = create_chronological_partitions(
        reg_df, holdout_days=holdout_days
    )

    # Seasonal candidate evaluation eligibility rule (Task 9 Section 4 & Protocol):
    # If tuning history span is less than 26 weeks (182 days) or qualification marks as ineligible,
    # seasonal candidates (seasonal_naive, random_forest) cannot enter seasonal candidate evaluation.
    effective_candidate_models = list(candidate_models)
    if boundaries.tuning_span_days < MIN_DAYS_SEASONAL_ELIGIBILITY:
        # Filter out models requiring full seasonality if history is < 182 days
        filtered_candidates = [
            m for m in effective_candidate_models if m not in ("seasonal_naive", "random_forest")
        ]
        # Always preserve baseline moving_average
        if "moving_average" not in filtered_candidates and "moving_average" in candidate_models:
            filtered_candidates.append("moving_average")
        effective_candidate_models = filtered_candidates

    # 3. Tuning Phase: Holdout is completely SEALED
    # Convert tuning_df to ProductDemandSeries to guarantee zero holdout leakage
    tuning_series = _df_to_product_demand_series(tuning_df)

    tuning_eval_res: WalkForwardEvaluationResult = evaluate_models_walk_forward(
        tuning_series,
        candidate_models=effective_candidate_models,
        eval_horizon_days=horizon,
        num_folds=3,
        min_train_days=DEFAULT_MIN_TRAIN_DAYS,
        window_days=DEFAULT_WINDOW_DAYS,
        stockout_periods=stockout_periods,
        missing_date_policy=missing_date_policy,
        censor_confirmed_stockouts=censor_confirmed_stockouts,
        censor_suspected_stockouts=censor_suspected_stockouts,
        product_id=product_id,
        sanitize_exception_reasons=product_alias is not None,
        require_complete_predictions=product_alias is not None,
    )

    tuning_selection: ModelSelectionResult = select_champion(
        tuning_eval_res,
        min_successful_folds=min_successful_folds,
    )

    selected_model = tuning_selection.selected_model
    fallback_model = tuning_selection.fallback_model
    selection_status = tuning_selection.status

    # 4. Holdout Evaluation Phase: Model selections are now frozen
    # Evaluate candidates on the holdout window
    holdout_results: dict[str, HoldoutFoldResult] = {}
    baseline_holdout_wape: float | None = None
    selected_holdout_wape: float | None = None
    wape_improvement: float | None = None

    if evaluate_holdout_candidates and not holdout_df.empty:
        # Determine holdout slice to evaluate (e.g. first `horizon` days of holdout from tuning_end origin)
        # Note: holdout represents untouched real period following tuning_end_date
        val_slice = holdout_df.iloc[:horizon].copy()
        val_dates = val_slice["date"].tolist()
        val_actuals = val_slice["observed_quantity"].astype(float).tolist()

        # Extract stockout dates during holdout for censoring
        holdout_stockout_dates: set[str] = set()
        if stockout_periods and (censor_confirmed_stockouts or censor_suspected_stockouts):
            for sp in stockout_periods:
                classification = (
                    sp.classification if hasattr(sp, "classification") else sp.get("classification")
                )
                start_d = sp.startDate if hasattr(sp, "startDate") else sp.get("startDate")
                end_d = sp.endDate if hasattr(sp, "endDate") else sp.get("endDate")
                should_censor = (
                    classification == "confirmed_stockout" and censor_confirmed_stockouts
                ) or (
                    classification == "suspected_stockout" and censor_suspected_stockouts
                )
                if should_censor and start_d and end_d:
                    curr = date.fromisoformat(start_d)
                    end_dt = date.fromisoformat(end_d)
                    while curr <= end_dt:
                        holdout_stockout_dates.add(curr.isoformat())
                        curr = date.fromordinal(curr.toordinal() + 1)

        def holdout_date_kind(day: str, actual: float) -> str:
            status = (qualification_date_statuses or {}).get(day)
            if day in holdout_stockout_dates or status == "censored":
                return "censored"
            eligible = not pd.isna(actual) and (
                qualification_date_statuses is None or status == "demand_eligible"
            )
            return "eligible" if eligible else "excluded"

        # Candidates to evaluate on holdout: baseline + selected (or all requested candidates)
        candidates_to_score = list(effective_candidate_models)
        for model_name in candidates_to_score:
            # Generate predictions using tuning_series ONLY (zero future training leakage)
            try:
                preds: list[DailyForecastPoint] = _dispatch_full_model(
                    model_name=model_name,
                    series=tuning_series,
                    horizon_days=horizon,
                    window_days=DEFAULT_WINDOW_DAYS,
                    stockout_periods=stockout_periods,
                    missing_date_policy=missing_date_policy,
                    censor_confirmed_stockouts=censor_confirmed_stockouts,
                    censor_suspected_stockouts=censor_suspected_stockouts,
                )
            except Exception as e:
                failed_censored_count = 0
                failed_excluded_count = 0
                failed_unscored_count = 0
                failed_details: list[dict[str, Any]] = []
                for day, actual in zip(val_dates, val_actuals):
                    kind = holdout_date_kind(day, actual)
                    if kind == "censored":
                        failed_censored_count += 1
                        failed_details.append({
                            "date": day, "predictedQuantityFloat": None, "actual": None,
                            "is_censored": True, "is_excluded": False,
                            "is_candidate_unscored": False,
                        })
                    elif kind == "excluded":
                        failed_excluded_count += 1
                        failed_details.append({
                            "date": day, "predictedQuantityFloat": None, "actual": None,
                            "is_censored": False, "is_excluded": True,
                            "is_candidate_unscored": False,
                        })
                    else:
                        failed_unscored_count += 1
                        failed_details.append({
                            "date": day, "predictedQuantityFloat": None, "actual": float(actual),
                            "is_censored": False, "is_excluded": False,
                            "is_candidate_unscored": True,
                        })
                holdout_results[model_name] = HoldoutFoldResult(
                    model_name=model_name,
                    horizon_days=horizon,
                    forecast_origin=boundaries.tuning_end_date,
                    validation_start_date=val_dates[0],
                    validation_end_date=val_dates[-1],
                    total_horizon_observations=len(val_dates),
                    evaluated_observations=0,
                    censored_observations_count=failed_censored_count,
                    excluded_observations_count=failed_excluded_count,
                    candidate_unscored_observations_count=failed_unscored_count,
                    censoring_percentage=round((failed_censored_count / len(val_dates)) * 100.0, 2)
                    if val_dates else 0.0,
                    evaluation_status="failed",
                    reason="Model execution failed on holdout." if product_alias else f"Model execution failed on holdout: {e}",
                    predictions=failed_details,
                )
                continue

            pred_by_date: dict[str, float | None] = {}
            invalid_prediction_dates: set[str] = set()
            if product_alias is None:
                # Preserve the established Task 9 engine behavior for its existing callers.
                pred_by_date = {p.date: float(p.predictedQuantityFloat) for p in preds}
            else:
                for prediction_point in preds:
                    prediction_date = getattr(prediction_point, "date", None)
                    if not isinstance(prediction_date, str):
                        continue
                    if prediction_date in pred_by_date:
                        invalid_prediction_dates.add(prediction_date)
                        continue
                    raw_prediction = getattr(prediction_point, "predictedQuantityFloat", None)
                    try:
                        prediction = float(raw_prediction)
                    except (TypeError, ValueError, OverflowError):
                        pred_by_date[prediction_date] = None
                        invalid_prediction_dates.add(prediction_date)
                        continue
                    if not math.isfinite(prediction) or prediction < 0:
                        pred_by_date[prediction_date] = None
                        invalid_prediction_dates.add(prediction_date)
                    else:
                        pred_by_date[prediction_date] = prediction

            filtered_actuals: list[float] = []
            filtered_preds: list[float] = []
            censored_count = 0
            excluded_count = 0
            candidate_unscored_count = 0
            total_obs = len(val_dates)
            detail_rows: list[dict[str, Any]] = []
            candidate_prediction_invalid = False
            prediction_omissions = 0
            invalid_prediction_count = 0

            for d_str, actual_val in zip(val_dates, val_actuals):
                kind = holdout_date_kind(d_str, actual_val)
                if kind == "censored":
                    censored_count += 1
                    detail_rows.append({"date": d_str, "predictedQuantityFloat": None, "actual": None, "is_censored": True, "is_excluded": False, "is_candidate_unscored": False})
                    continue
                if kind == "excluded":
                    excluded_count += 1
                    detail_rows.append({"date": d_str, "predictedQuantityFloat": None, "actual": None, "is_censored": False, "is_excluded": True, "is_candidate_unscored": False})
                    continue
                prediction = pred_by_date.get(d_str)
                if product_alias is None:
                    prediction = pred_by_date.get(d_str, 0.0)
                    filtered_actuals.append(actual_val)
                    filtered_preds.append(prediction)
                    detail_rows.append({"date": d_str, "predictedQuantityFloat": prediction, "actual": float(actual_val), "is_censored": False, "is_excluded": False, "is_candidate_unscored": False})
                    continue
                if d_str not in pred_by_date or prediction is None or d_str in invalid_prediction_dates:
                    candidate_prediction_invalid = True
                    prediction_omissions += int(d_str not in pred_by_date)
                    invalid_prediction_count += int(d_str in pred_by_date)
                    candidate_unscored_count += 1
                    detail_rows.append({"date": d_str, "predictedQuantityFloat": None, "actual": float(actual_val), "is_censored": False, "is_excluded": False, "is_candidate_unscored": True})
                    continue
                filtered_actuals.append(actual_val)
                filtered_preds.append(prediction)
                detail_rows.append({"date": d_str, "predictedQuantityFloat": prediction, "actual": float(actual_val), "is_censored": False, "is_excluded": False, "is_candidate_unscored": False})

            if candidate_prediction_invalid:
                for row in detail_rows:
                    if not row["is_censored"] and not row["is_excluded"]:
                        if not row["is_candidate_unscored"]:
                            candidate_unscored_count += 1
                        row["predictedQuantityFloat"] = None
                        row["is_candidate_unscored"] = True
                holdout_results[model_name] = HoldoutFoldResult(
                    model_name=model_name, horizon_days=horizon,
                    forecast_origin=boundaries.tuning_end_date,
                    validation_start_date=val_dates[0], validation_end_date=val_dates[-1],
                    total_horizon_observations=total_obs,
                    evaluated_observations=0, censored_observations_count=censored_count,
                    excluded_observations_count=excluded_count,
                    candidate_unscored_observations_count=candidate_unscored_count,
                    candidate_prediction_omissions_count=prediction_omissions,
                    candidate_invalid_predictions_count=invalid_prediction_count,
                    evaluation_status="failed",
                    reason="Candidate omitted or returned an invalid prediction for an eligible holdout date.",
                    predictions=detail_rows,
                )
                continue

            censoring_pct = round((censored_count / total_obs) * 100.0, 2) if total_obs > 0 else 0.0

            # Rule: If all observations in the validation window are censored or insufficient,
            # it cannot appear as a successful evaluation.
            if not filtered_actuals:
                holdout_results[model_name] = HoldoutFoldResult(
                    model_name=model_name,
                    horizon_days=horizon,
                    forecast_origin=boundaries.tuning_end_date,
                    validation_start_date=val_dates[0],
                    validation_end_date=val_dates[-1],
                    total_horizon_observations=total_obs,
                    evaluated_observations=0,
                    censored_observations_count=censored_count,
                    excluded_observations_count=excluded_count,
                    censoring_percentage=censoring_pct,
                    evaluation_status="insufficient_observations",
                    reason="All holdout dates were censored or unavailable/unqualified after missing-date exclusion.",
                    predictions=detail_rows,
                )
                continue

            errors = [pred - actual for actual, pred in zip(filtered_actuals, filtered_preds)]
            if any(not math.isfinite(error) for error in errors):
                raise ValueError("Holdout prediction error is non-finite.")
            absolute_errors = [abs(error) for error in errors]
            squared_errors = [error * error for error in errors]
            if any(not math.isfinite(value) for value in (*absolute_errors, *squared_errors)):
                raise ValueError("Holdout error totals overflowed.")
            actual_sum = _checked_finite_sum(filtered_actuals, "actual demand sum")
            pred_sum = _checked_finite_sum(filtered_preds, "predicted demand sum")
            absolute_error_sum = _checked_finite_sum(absolute_errors, "absolute error sum")
            squared_error_sum = _checked_finite_sum(squared_errors, "squared error sum")
            f_mae, f_rmse, f_wape = compute_evaluation_metrics(filtered_actuals, filtered_preds)
            if any(value is not None and not math.isfinite(value) for value in (f_mae, f_rmse, f_wape)):
                raise ValueError("Holdout metric calculation produced a non-finite result.")
            bias = round(pred_sum - actual_sum, 4)

            holdout_fold = HoldoutFoldResult(
                model_name=model_name,
                horizon_days=horizon,
                forecast_origin=boundaries.tuning_end_date,
                validation_start_date=val_dates[0],
                validation_end_date=val_dates[-1],
                mae=f_mae,
                rmse=f_rmse,
                wape=f_wape,
                bias=bias,
                total_horizon_observations=total_obs,
                evaluated_observations=len(filtered_actuals),
                censored_observations_count=censored_count,
                excluded_observations_count=excluded_count,
                censoring_percentage=censoring_pct,
                actual_demand_sum=actual_sum,
                predicted_demand_sum=pred_sum,
                absolute_error_sum=absolute_error_sum,
                squared_error_sum=squared_error_sum,
                evaluation_status="evaluated",
                predictions=detail_rows,
            )
            holdout_results[model_name] = holdout_fold

        if "moving_average" in holdout_results:
            baseline_holdout_wape = holdout_results["moving_average"].wape

        if selected_model and selected_model in holdout_results:
            selected_holdout_wape = holdout_results[selected_model].wape
            if baseline_holdout_wape is not None and selected_holdout_wape is not None:
                if baseline_holdout_wape > 0:
                    wape_improvement = round(
                        ((baseline_holdout_wape - selected_holdout_wape) / baseline_holdout_wape)
                        * 100.0,
                        2,
                    )

    # Descriptive only: failed or insufficient candidates cannot "win" a holdout.
    holdout_winner = _choose_holdout_winner(holdout_results)

    # Convert tuning evaluation into dictionary summary for serializability
    tuning_eval_dict = {
        "productId": product_id,
        "completedFolds": tuning_eval_res.completedFolds,
        "evaluationWindows": tuning_eval_res.evaluationWindows,
        "models": {k: v.status for k, v in tuning_eval_res.models.items()},
    }

    tuning_sel_dict = {
        "status": tuning_selection.status,
        "selected_model": tuning_selection.selected_model,
        "primary_metric": tuning_selection.primary_metric,
        "explanation": tuning_selection.explanation.replace(tuning_eval_res.productId, product_id),
        "fallback_model": tuning_selection.fallback_model,
    }

    result_accounting = dict(qualification_accounting or {})
    if qualification_date_statuses is not None:
        tuning_actuals = tuning_df["observed_quantity"].astype(float)
        result_accounting["eligible_tuning_observations"] = int(tuning_actuals.notna().sum())
        scored_holdout = holdout_df.iloc[:horizon]
        scored_dates = scored_holdout["date"].astype(str).tolist()
        statuses = [qualification_date_statuses.get(day) for day in scored_dates]
        actuals_present = scored_holdout["observed_quantity"].notna().tolist()
        eligible_holdout_count = sum(
            1 for status, present in zip(statuses, actuals_present)
            if status == "demand_eligible" and present
        )
        censored_holdout_count = sum(1 for status in statuses if status == "censored")
        missing_holdout_count = sum(1 for status in statuses if status is None)
        unqualified_holdout_count = sum(
            1 for status in statuses if status not in (None, "demand_eligible", "censored")
        )
        result_accounting.update({
            "eligible_holdout_observations": eligible_holdout_count,
            "missing_holdout_dates": missing_holdout_count,
            "censored_holdout_dates": censored_holdout_count,
            "unqualified_holdout_dates": unqualified_holdout_count,
            "excluded_holdout_dates": missing_holdout_count + unqualified_holdout_count,
            "candidate_prediction_omissions": sum(
                fold.candidate_prediction_omissions_count for fold in holdout_results.values()
            ),
            "candidate_invalid_predictions": sum(
                fold.candidate_invalid_predictions_count for fold in holdout_results.values()
            ),
            "candidate_unscored_observations": sum(
                fold.candidate_unscored_observations_count for fold in holdout_results.values()
            ),
            "candidate_execution_failures": sum(
                1 for fold in holdout_results.values()
                if fold.evaluation_status == "failed"
                and fold.reason == "Model execution failed on holdout."
            ),
            "final_scored_observations": (
                holdout_results[selected_model].evaluated_observations
                if selected_model in holdout_results
                and holdout_results[selected_model].evaluation_status == "evaluated"
                else 0
            ),
        })

    return ProductBacktestResult(
        product_key=product_id,
        horizon_days=horizon,
        boundaries=boundaries,
        qualification_summary=qualification_summary,
        tuning_evaluation=tuning_eval_dict,
        tuning_selection=tuning_sel_dict,
        selected_model=selected_model,
        selection_status=selection_status,
        fallback_model=fallback_model,
        holdout_results=holdout_results,
        holdout_winner=holdout_winner,
        baseline_holdout_wape=baseline_holdout_wape,
        selected_holdout_wape=selected_holdout_wape,
        wape_improvement_pct=wape_improvement,
        notes=["Qualification-safe benchmark results use pseudonymous product aliases."] if product_alias else tuning_eval_res.notes,
        qualification_accounting=result_accounting,
    )
