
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
from dataclasses import dataclass, field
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

    mae_vals = [
        f.mae
        for f in folds
        if f.mae is not None and f.mae >= 0 and math.isfinite(f.mae)
    ]
    rmse_vals = [
        f.rmse
        for f in folds
        if f.rmse is not None and f.rmse >= 0 and math.isfinite(f.rmse)
    ]
    has_exact_errors = all(f.absoluteErrorSum is not None and f.squaredErrorSum is not None for f in folds)
    total_abs_error = 0.0
    total_actual = 0.0
    if has_exact_errors:
        total_abs_error = sum(
            f.absoluteErrorSum for f in folds
            if f.absoluteErrorSum is not None and math.isfinite(f.absoluteErrorSum) and f.absoluteErrorSum >= 0
        )
        total_actual = sum(
            f.actualDemandSum for f in folds
            if math.isfinite(f.actualDemandSum) and f.actualDemandSum >= 0
        )
    else:
        # Compatibility for callers/tests constructing pre-diagnostic fold records.
        for f in folds:
            if (
                f.wape is not None
                and f.wape >= 0
                and math.isfinite(f.wape)
                and f.actualDemandSum is not None
                and f.actualDemandSum > 0
            ):
                total_abs_error += (f.wape / 100.0) * f.actualDemandSum
                total_actual += f.actualDemandSum
    if total_actual > 0:
        wape_agg = round((total_abs_error / total_actual) * 100.0, 2)
    else:
        wape_agg = None

    observations = sum(
        f.evaluatedObservations for f in folds if f.evaluatedObservations >= 0
    )

    def _mean(vals: Sequence[float]) -> float | None:
        return round(sum(vals) / len(vals), 4) if vals else None

    if has_exact_errors and observations > 0:
        absolute_error = total_abs_error
        squared_error = sum(
            f.squaredErrorSum for f in folds
            if f.squaredErrorSum is not None and math.isfinite(f.squaredErrorSum) and f.squaredErrorSum >= 0
        )
        mae = round(absolute_error / observations, 4)
        rmse = round(math.sqrt(squared_error / observations), 4)
    else:
        mae = _mean(mae_vals)
        rmse = _mean(rmse_vals)
    return (mae, rmse, wape_agg, observations)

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
    3. **Metric validation** – individual fold metrics that are NaN, infinite,
       or negative are ignored.  If no valid metric remains for a candidate, the
       candidate is treated as having ``None`` for that aggregate.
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


    # ---------------------------------------------------------------------
    # 1. Determine eligibility and validate folds
    # ---------------------------------------------------------------------
    eligible: list[CandidateModelEvaluation] = []
    ineligible: list[CandidateModelEvaluation] = []
    # Mapping from candidate to its list of validated, unique folds
    _valid_folds_by_candidate: dict[str, list[FoldEvaluationMetrics]] = {}
    for cm in evaluation.models.values():
        # Basic status and fold count check
        if cm.status != "evaluated" or cm.foldCount < min_successful_folds:
            ineligible.append(cm)
            continue
        # Validate each fold record
        seen_windows: set[tuple[str, str]] = set()
        valid_folds: list[FoldEvaluationMetrics] = []
        invalid_candidate = False
        for f in cm.folds:
            # Detect duplicate validation windows within the same candidate
            window = (f.validationStartDate, f.validationEndDate)
            if window in seen_windows:
                invalid_candidate = True
                break
            seen_windows.add(window)
            # Observation count must be positive integer
            if f.evaluatedObservations is None or f.evaluatedObservations <= 0:
                invalid_candidate = True
                break
            # MAE and RMSE must be present
            if f.mae is None or f.rmse is None:
                invalid_candidate = True
                break
            # MAE validation
            if f.mae is not None and (f.mae < 0 or not math.isfinite(f.mae)):
                invalid_candidate = True
                break
            # RMSE validation
            if f.rmse is not None and (f.rmse < 0 or not math.isfinite(f.rmse)):
                invalid_candidate = True
                break
            # WAPE validation – allow None for zero actual demand
            if f.wape is not None:
                if f.wape < 0 or not math.isfinite(f.wape):
                    invalid_candidate = True
                    break
                # Must have a positive actual demand sum to be meaningful
                if f.actualDemandSum is None or f.actualDemandSum <= 0:
                    invalid_candidate = True
                    break
            # If WAPE is None, actualDemandSum may be zero or None – that's permissible
            valid_folds.append(f)
        # Candidate must have at least the required number of **valid** folds
        if invalid_candidate or len(valid_folds) < min_successful_folds:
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
