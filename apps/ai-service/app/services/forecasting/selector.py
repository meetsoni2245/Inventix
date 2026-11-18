
"""Automated champion model selection for demand forecasting.

This module provides a deterministic, evaluation‑driven selector that ingests a
:class:`~app.services.forecasting.evaluation.WalkForwardEvaluationResult` and
returns a :class:`ModelSelectionResult` describing the chosen model, the
reasoning, and fallback recommendations.

The selector is **read‑only** – it does not modify the supplied evaluation
object and introduces no new runtime dependencies.
"""

from __future__ import annotations

import json
import math
import numbers
from dataclasses import dataclass, field, replace
from typing import Literal, Mapping, Sequence

from app.services.forecasting.evaluation import (
    WalkForwardEvaluationResult,
    CandidateModelEvaluation,
    FoldEvaluationMetrics,
)

# ---------------------------------------------------------------------------
# Public data structures
# ---------------------------------------------------------------------------

ModelName = Literal[
    "moving_average",
    "seasonal_naive",
    "simple_exponential_smoothing",
    "holt_linear",
    "random_forest",
]

Status = Literal[
    "selected",
    "no_eligible_candidate",
    "insufficient_evidence",
    "incomparable_evaluations",
]

@dataclass(frozen=True)
class ModelEligibilityInfo:
    """Eligibility details for a candidate model.

    Attributes
    ----------
    model_name: ModelName
        Identifier used throughout the evaluation engine.
    status: str
        One of ``evaluated``, ``insufficient_history``, ``failed`` or ``skipped``
        as defined in :class:`CandidateModelEvaluation`.
    fold_count: int
        Number of successful folds for the model.
    """

    model_name: ModelName
    status: str
    fold_count: int

@dataclass(frozen=True)
class ModelRankingEntry:
    """Ranking entry for a model after aggregation over comparable folds.

    ``aggregate_*`` fields are computed only over the *common* validation
    windows shared by all eligible candidates.
    """

    model_name: ModelName
    aggregate_mae: float | None
    aggregate_rmse: float | None
    aggregate_wape: float | None
    fold_count: int

    def _sort_key(self) -> tuple:
        """Key used for deterministic ranking when all candidates share the same primary metric.

        The caller must ensure the appropriate primary metric is selected before
        using this key.
        """
        def none_to_inf(v):
            return float("inf") if v is None else v

        return (
            none_to_inf(self.aggregate_wape),
            none_to_inf(self.aggregate_mae),
            none_to_inf(self.aggregate_rmse),
            self.model_name,
        )

@dataclass(frozen=True)
class ModelSelectionResult:
    """Result of the champion‑model selection process.

    Attributes
    ----------
    product_id: str
        Identifier of the product for which the selection was performed.
    status: Status
        Overall outcome of the selection routine.
    selected_model: ModelName | None
        The winning model when ``status == "selected"``.
    primary_metric: Literal["wape", "mae", "rmse"] | None
        Metric used to decide the winner.
    aggregate_metrics: dict[str, float | None]
        Aggregated ``mae``, ``rmse`` and ``wape`` over the comparable folds.
    comparable_fold_count: int
        Number of validation windows that were common to all eligible models.
    eligible_models: Sequence[ModelEligibilityInfo]
        Details of every model that satisfied the ``min_successful_folds``
        requirement.
    ineligible_models: Sequence[ModelEligibilityInfo]
        Models that were filtered out (insufficient folds, failed, etc.).
    ranking: Sequence[ModelRankingEntry]
        Full deterministic ranking of the eligible models.
    explanation: str
        Human‑readable description of the decision process.
    fallback_model: ModelName | None
        A safe fallback (currently always SMA when it is eligible).
    """

    product_id: str
    status: Status
    selected_model: ModelName | None
    primary_metric: Literal["wape", "mae", "rmse"] | None
    aggregate_metrics: dict[str, float | None]
    comparable_fold_count: int
    eligible_models: Sequence[ModelEligibilityInfo]
    ineligible_models: Sequence[ModelEligibilityInfo]
    ranking: Sequence[ModelRankingEntry]
    explanation: str
    fallback_model: ModelName | None
    forecast_run_id: str | None = None

# ---------------------------------------------------------------------------
# Helper functions
# ---------------------------------------------------------------------------

def _common_validation_windows(
    eligible: Sequence[CandidateModelEvaluation],
) -> set[tuple[str, str]]:
    """Return the intersection of validation windows (start & end dates) across all eligible models.

    Each ``FoldEvaluationMetrics`` records both ``validationStartDate`` and
    ``validationEndDate``.  A window is considered common only when *both* dates
    match for every candidate.
    """

    if not eligible:
        return set()
    common: set[tuple[str, str]] = {
        (f.validationStartDate, f.validationEndDate) for f in eligible[0].folds
    }
    for cm in eligible[1:]:
        common &= {(f.validationStartDate, f.validationEndDate) for f in cm.folds}
        if not common:
            break
    return common


def _aggregate_over_folds(
    folds: Sequence[FoldEvaluationMetrics],
) -> tuple[float | None, float | None, float | None, int]:
    """Aggregate MAE, RMSE, WAPE over a list of folds.

    When exact error sums are present, MAE and RMSE are observation-weighted
    across the comparable folds and WAPE uses the exact cross-fold absolute
    error sum. Legacy manually constructed folds without error sums retain the
    historical mean/per-fold-WAPE approximation.
    """

    if not folds:
        return (None, None, None, 0)

    values = [_validated_fold_values(fold) for fold in folds]
    has_exact_errors = all(value[5] is not None and value[6] is not None for value in values)
    if not has_exact_errors and any(value[5] is not None or value[6] is not None for value in values):
        raise ValueError("Exact error evidence must be present for every fold or omitted for every fold")

    observations = sum(value[3] for value in values)
    if observations <= 0:
        raise ValueError("Aggregated observation count must be positive")
    mae_vals = [value[0] for value in values]
    rmse_vals = [value[1] for value in values]

    if has_exact_errors:
        absolute_error = _finite_sum([value[5] for value in values], "Absolute-error total")
        squared_error = _finite_sum([value[6] for value in values], "Squared-error total")
        total_actual = _finite_sum([value[4] for value in values], "Actual-demand total")
        mae = _finite_metric(absolute_error / _finite_denominator(observations), "Aggregate MAE", 4)
        rmse = _finite_metric(
            math.sqrt(squared_error / _finite_denominator(observations)), "Aggregate RMSE", 4
        )
        wape_agg = (
            _finite_metric((absolute_error / total_actual) * 100.0, "Aggregate WAPE", 2)
            if total_actual > 0 else None
        )
        return (mae, rmse, wape_agg, observations)

    # Compatibility for legacy folds that omit exact-error diagnostics entirely.
    total_actual = _finite_sum(
        [value[4] for value in values if value[2] is not None and value[4] > 0],
        "Legacy WAPE actual-demand total",
    )
    total_abs_error = _finite_sum(
        [(value[2] / 100.0) * value[4] for value in values if value[2] is not None and value[4] > 0],
        "Legacy WAPE absolute-error total",
    )
    wape_agg = (
        _finite_metric((total_abs_error / total_actual) * 100.0, "Aggregate WAPE", 2)
        if total_actual > 0 else None
    )
    mae = _finite_metric(math.fsum(mae_vals) / len(mae_vals), "Aggregate MAE", 4)
    rmse = _finite_metric(math.fsum(rmse_vals) / len(rmse_vals), "Aggregate RMSE", 4)
    return (mae, rmse, wape_agg, observations)


def _finite_nonnegative(value: object, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, numbers.Real):
        raise ValueError(f"{label} must be a non-negative real number")
    try:
        number = float(value)
    except (OverflowError, TypeError, ValueError):
        raise ValueError(f"{label} must be a finite real number") from None
    if not math.isfinite(number) or number < 0:
        raise ValueError(f"{label} must be finite and non-negative")
    return number


def _finite_denominator(value: int) -> float:
    try:
        denominator = float(value)
    except OverflowError:
        raise ValueError("Observation denominator is not representable") from None
    if not math.isfinite(denominator) or denominator <= 0:
        raise ValueError("Observation denominator must be finite and positive")
    return denominator


def _finite_sum(values: Sequence[float], label: str) -> float:
    try:
        total = math.fsum(values)
    except (OverflowError, ValueError):
        raise ValueError(f"{label} is not representable as a finite value") from None
    if not math.isfinite(total):
        raise ValueError(f"{label} is not representable as a finite value")
    return total


def _finite_metric(value: float, label: str, digits: int) -> float:
    if not math.isfinite(value):
        raise ValueError(f"{label} is not representable as a finite value")
    rounded = round(value, digits)
    if not math.isfinite(rounded):
        raise ValueError(f"{label} is not representable as a finite value")
    return float(rounded)


def _validated_fold_values(
    fold: FoldEvaluationMetrics,
) -> tuple[float, float, float | None, int, float, float | None, float | None, float]:
    mae = _finite_nonnegative(fold.mae, "Fold MAE")
    rmse = _finite_nonnegative(fold.rmse, "Fold RMSE")
    wape = None if fold.wape is None else _finite_nonnegative(fold.wape, "Fold WAPE")
    count = fold.evaluatedObservations
    if isinstance(count, bool) or not isinstance(count, numbers.Integral) or count <= 0:
        raise ValueError("Fold observation count must be a positive integer")
    count = int(count)
    _finite_denominator(count)
    actual = _finite_nonnegative(fold.actualDemandSum, "Fold actual-demand sum")
    predicted = _finite_nonnegative(fold.predictedDemandSum, "Fold predicted-demand sum")
    if wape is not None and actual <= 0:
        raise ValueError("Fold WAPE requires positive actual demand")
    absolute = None if fold.absoluteErrorSum is None else _finite_nonnegative(
        fold.absoluteErrorSum, "Fold absolute-error sum"
    )
    squared = None if fold.squaredErrorSum is None else _finite_nonnegative(
        fold.squaredErrorSum, "Fold squared-error sum"
    )
    if (absolute is None) != (squared is None):
        raise ValueError("Fold exact error evidence is incomplete")
    if absolute is not None and squared is not None:
        denominator = _finite_denominator(count)
        if _finite_metric(absolute / denominator, "Fold exact MAE", 4) != round(mae, 4):
            raise ValueError("Fold MAE conflicts with exact absolute-error evidence")
        if _finite_metric(math.sqrt(squared / denominator), "Fold exact RMSE", 4) != round(rmse, 4):
            raise ValueError("Fold RMSE conflicts with exact squared-error evidence")
        if actual > 0:
            exact_wape = _finite_metric((absolute / actual) * 100.0, "Fold exact WAPE", 2)
            if wape is None or round(wape, 2) != exact_wape:
                raise ValueError("Fold WAPE conflicts with exact absolute-error evidence")
    return mae, rmse, wape, count, actual, absolute, squared, predicted

# ---------------------------------------------------------------------------
# Core selection routine
# ---------------------------------------------------------------------------

def select_champion(
    evaluation: WalkForwardEvaluationResult,
    *,
    min_successful_folds: int = 2,
) -> ModelSelectionResult:
    """Select the best forecasting model for a product.

    The algorithm follows the policy described in the task specification:

    1. **Eligibility** – a model must be ``"evaluated"`` and have at least
       ``min_successful_folds`` successful folds.
    2. **Comparable folds** – only validation windows that appear for *all*
       eligible candidates (matching both start and end dates) are considered.
    3. **Metric validation** – malformed, non-finite, negative, incomplete, or
       internally inconsistent fold evidence makes the entire candidate ineligible.
    4. **Ranking policy** –
       * If **all** eligible candidates have a valid aggregated WAPE, ranking is
         by WAPE → RMSE → alphabetical name.
       * If **all** have ``None`` WAPE, ranking is by MAE → RMSE → alphabetical
         name.
       * If the set is mixed, the evaluation is considered insufficient
         evidence and no champion is selected.
    5. **Fallback** – SMA ("moving_average") is offered as a deterministic
       fallback only when it satisfies eligibility and its aggregated metrics
       are valid.
    """

    if (
        isinstance(min_successful_folds, bool)
        or not isinstance(min_successful_folds, numbers.Integral)
        or min_successful_folds <= 0
    ):
        raise ValueError("min_successful_folds must be a positive integer")
    min_successful_folds = int(min_successful_folds)

    # ---------------------------------------------------------------------
    # 1. Determine eligibility and validate folds
    # ---------------------------------------------------------------------
    eligible: list[CandidateModelEvaluation] = []
    ineligible: list[CandidateModelEvaluation] = []
    # Mapping from candidate to its list of validated, unique folds
    _valid_folds_by_candidate: dict[str, list[FoldEvaluationMetrics]] = {}
    for cm in evaluation.models.values():
        # Candidate-level fold declarations must reconcile with the supplied evidence.
        if (
            cm.status != "evaluated"
            or isinstance(cm.foldCount, bool)
            or not isinstance(cm.foldCount, numbers.Integral)
            or cm.foldCount < min_successful_folds
            or not isinstance(cm.folds, Sequence)
            or cm.foldCount != len(cm.folds)
        ):
            ineligible.append(cm)
            continue
        # Validate each fold record
        seen_windows: set[tuple[str, str]] = set()
        valid_folds: list[FoldEvaluationMetrics] = []
        invalid_candidate = False
        for f in cm.folds:
            if not isinstance(f, FoldEvaluationMetrics):
                invalid_candidate = True
                break
            # Detect duplicate validation windows within the same candidate
            window = (f.validationStartDate, f.validationEndDate)
            if window in seen_windows:
                invalid_candidate = True
                break
            seen_windows.add(window)
            try:
                normalized = _validated_fold_values(f)
            except ValueError:
                invalid_candidate = True
                break
            valid_folds.append(replace(
                f,
                mae=normalized[0],
                rmse=normalized[1],
                wape=normalized[2],
                evaluatedObservations=normalized[3],
                actualDemandSum=normalized[4],
                absoluteErrorSum=normalized[5],
                squaredErrorSum=normalized[6],
                predictedDemandSum=normalized[7],
            ))
        # Candidate must have at least the required number of **valid** folds
        if invalid_candidate or len(valid_folds) < min_successful_folds:
            ineligible.append(cm)
            continue
        # Reject evidence whose required aggregate cannot be represented.
        try:
            _aggregate_over_folds(valid_folds)
        except ValueError:
            ineligible.append(cm)
            continue
        # Record the validated folds for later aggregation
        _valid_folds_by_candidate[cm.modelName] = valid_folds
        eligible.append(cm)

    eligible_info = [
        ModelEligibilityInfo(cm.modelName, cm.status, cm.foldCount) for cm in eligible
    ]
    ineligible_info = [
        ModelEligibilityInfo(cm.modelName, cm.status, cm.foldCount) for cm in ineligible
    ]

    if not eligible:
        explanation = (
            f"No eligible models for product {evaluation.productId}. "
            f"All candidates failed eligibility (required {min_successful_folds} folds)."
        )
        return ModelSelectionResult(
            product_id=evaluation.productId,
            status="no_eligible_candidate",
            selected_model=None,
            primary_metric=None,
            aggregate_metrics={"mae": None, "rmse": None, "wape": None},
            comparable_fold_count=0,
            eligible_models=eligible_info,
            ineligible_models=ineligible_info,
            ranking=[],
            explanation=explanation,
            fallback_model=None,
        )


    # ---------------------------------------------------------------------
    # 2. Find common validation windows (start & end) across validated folds
    # ---------------------------------------------------------------------
    common_windows: set[tuple[str, str]] = set()
    first = True
    for cm in eligible:
        folds = _valid_folds_by_candidate.get(cm.modelName, [])
        windows = {(f.validationStartDate, f.validationEndDate) for f in folds}
        if first:
            common_windows = windows
            first = False
        else:
            common_windows &= windows
        if not common_windows:
            break
    comparable_fold_count = len(common_windows)

    if comparable_fold_count == 0:
        explanation = (
            f"Eligible models exist but their validation windows do not overlap "
            f"for product {evaluation.productId}. Cannot compare fairly."
        )
        return ModelSelectionResult(
            product_id=evaluation.productId,
            status="incomparable_evaluations",
            selected_model=None,
            primary_metric=None,
            aggregate_metrics={"mae": None, "rmse": None, "wape": None},
            comparable_fold_count=0,
            eligible_models=eligible_info,
            ineligible_models=ineligible_info,
            ranking=[],
            explanation=explanation,
            fallback_model=None,
        )

    if comparable_fold_count < min_successful_folds:
        explanation = (
            f"Common validation windows ({comparable_fold_count}) are fewer than the "
            f"required {min_successful_folds} folds for product {evaluation.productId}."
        )
        return ModelSelectionResult(
            product_id=evaluation.productId,
            status="insufficient_evidence",
            selected_model=None,
            primary_metric=None,
            aggregate_metrics={"mae": None, "rmse": None, "wape": None},
            comparable_fold_count=comparable_fold_count,
            eligible_models=eligible_info,
            ineligible_models=ineligible_info,
            ranking=[],
            explanation=explanation,
            fallback_model=None,
        )

    # ---------------------------------------------------------------------
    # 3. Aggregate metrics over the common windows
    # ---------------------------------------------------------------------
    ranking_entries: list[ModelRankingEntry] = []
    for cm in eligible:
        # Use only the validated folds that belong to the common windows
        common_folds = [
            f for f in _valid_folds_by_candidate.get(cm.modelName, [])
            if (f.validationStartDate, f.validationEndDate) in common_windows
        ]
        mae, rmse, wape, _ = _aggregate_over_folds(common_folds)
        ranking_entries.append(
            ModelRankingEntry(
                model_name=cm.modelName,
                aggregate_mae=mae,
                aggregate_rmse=rmse,
                aggregate_wape=wape,
                fold_count=len(common_folds),
            )
        )

    any_wape = any(e.aggregate_wape is not None for e in ranking_entries)
    all_wape = all(e.aggregate_wape is not None for e in ranking_entries)

    if any_wape and not all_wape:
        explanation = (
            f"Mixed WAPE availability among eligible models for product {evaluation.productId}. "
            "No champion can be selected without consistent primary metrics."
        )
        return ModelSelectionResult(
            product_id=evaluation.productId,
            status="insufficient_evidence",
            selected_model=None,
            primary_metric=None,
            aggregate_metrics={"mae": None, "rmse": None, "wape": None},
            comparable_fold_count=comparable_fold_count,
            eligible_models=eligible_info,
            ineligible_models=ineligible_info,
            ranking=[],
            explanation=explanation,
            fallback_model=None,
        )

    def none_to_inf(v):
        return float('inf') if v is None else v

    if all_wape:
        ranking_entries.sort(key=lambda e: (none_to_inf(e.aggregate_wape), none_to_inf(e.aggregate_rmse), e.model_name))
        primary_metric = "wape"
    else:
        ranking_entries.sort(key=lambda e: (none_to_inf(e.aggregate_mae), none_to_inf(e.aggregate_rmse), e.model_name))
        primary_metric = "mae"

    champion = ranking_entries[0]

    # ---------------------------------------------------------------------
    # 4. Build explanation string
    # ---------------------------------------------------------------------
    explanation_parts = [
        f"Product {evaluation.productId}: {len(eligible)} eligible models, ",
        f"{comparable_fold_count} comparable folds.",
        f"Ranking (best → worst): " + ", ".join(e.model_name for e in ranking_entries),
        f"Winner selected by {primary_metric.upper()} (lower is better).",
    ]
    explanation = " ".join(explanation_parts)

    # ---------------------------------------------------------------------
    # 5. Fallback recommendation – SMA if it is eligible and its metrics are valid
    # ---------------------------------------------------------------------
    fallback_model: ModelName | None = None
    for entry in ranking_entries:
        if entry.model_name == "moving_average":
            if (
                entry.aggregate_wape is not None
                or entry.aggregate_mae is not None
                or entry.aggregate_rmse is not None
            ):
                fallback_model = "moving_average"
            break

    return ModelSelectionResult(
        product_id=evaluation.productId,
        status="selected",
        selected_model=champion.model_name,
        primary_metric=primary_metric,
        aggregate_metrics={
            "mae": champion.aggregate_mae,
            "rmse": champion.aggregate_rmse,
            "wape": champion.aggregate_wape,
        },
        comparable_fold_count=comparable_fold_count,
        eligible_models=eligible_info,
        ineligible_models=ineligible_info,
        ranking=ranking_entries,
        explanation=explanation,
        fallback_model=fallback_model,
    )

# ---------------------------------------------------------------------------
# Convenience JSON serialisation for debugging / downstream consumption
# ---------------------------------------------------------------------------

def selection_result_to_json(result: ModelSelectionResult) -> str:
    """Serialise a :class:`ModelSelectionResult` to a JSON string.

    The function is deliberately lightweight – it converts the dataclasses to
    ``dict`` using ``vars`` and ``json.dumps`` with sorted keys for stable
    output.
    """

    def _as_dict(obj):
        if isinstance(obj, (list, tuple)):
            return [_as_dict(i) for i in obj]
        if hasattr(obj, "__dict__"):
            return {k: _as_dict(v) for k, v in vars(obj).items()}
        return obj

    return json.dumps(_as_dict(result), indent=2, sort_keys=True)

__all__ = [
    "ModelSelectionResult",
    "ModelEligibilityInfo",
    "ModelRankingEntry",
    "select_champion",
    "selection_result_to_json",
]
