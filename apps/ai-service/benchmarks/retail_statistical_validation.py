"""Statistical confidence and paired product-level bootstrap engine.

Implements Task 9 Phase D:
- Paired product-level bootstrap resampling preserving identical product evaluation pairs.
- Evaluates candidate models against the moving-average baseline on identical populations.
- Recalculates pooled WAPE strictly from aggregated absolute errors and actual demand per replicate.
- Configurable replicates (default >= 2,000) and deterministic random seed.
- Computes configurable two-sided percentile confidence intervals [CI_lower, CI_upper].
- Robust handling of insufficient product sample sizes (minimum N >= 5 for bootstrap inference).
- Safe zero-actual-demand and non-finite error handling without silent drops.
- Privacy-safe aggregate reporting with zero raw product or tenant identifiers.
"""

from __future__ import annotations

import math
import random
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

DEFAULT_BOOTSTRAP_REPLICATES: int = 2000
DEFAULT_BOOTSTRAP_SEED: int = 7308
MIN_PRODUCTS_FOR_BOOTSTRAP: int = 5


def _finite_fsum(values: Sequence[float], label: str) -> float:
    """Sum finite numeric evidence without allowing overflow into a report."""
    try:
        total = math.fsum(values)
    except (OverflowError, ValueError):
        raise ValueError(f"{label} is not representable as a finite value") from None
    if not math.isfinite(total):
        raise ValueError(f"{label} is not representable as a finite value")
    return total


def _finite_nonnegative(value: Any, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{label} must be a non-negative numeric value")
    try:
        number = float(value)
    except (OverflowError, TypeError, ValueError):
        raise ValueError(f"{label} must be finite") from None
    if not math.isfinite(number) or number < 0:
        raise ValueError(f"{label} must be finite and non-negative")
    return number


def _finite_percent(numerator: float, denominator: float, label: str) -> float:
    if denominator <= 0 or not math.isfinite(denominator):
        raise ValueError(f"{label} denominator must be finite and positive")
    result = (numerator / denominator) * 100.0
    if not math.isfinite(result):
        raise ValueError(f"{label} is not representable as a finite value")
    return result


def _detail_totals(
    actuals: Sequence[float], baseline_predictions: Sequence[float], candidate_predictions: Sequence[float]
) -> tuple[float, float, float]:
    actual_total = _finite_fsum(actuals, "Detailed actual-demand total")
    baseline_error = _finite_fsum(
        [abs(prediction - actual) for actual, prediction in zip(actuals, baseline_predictions)],
        "Detailed baseline absolute-error total",
    )
    candidate_error = _finite_fsum(
        [abs(prediction - actual) for actual, prediction in zip(actuals, candidate_predictions)],
        "Detailed candidate absolute-error total",
    )
    return actual_total, baseline_error, candidate_error


def _totals_match(left: float, right: float) -> bool:
    """Allow floating-point representation error when checking large detail totals."""
    return math.isclose(left, right, rel_tol=1e-12, abs_tol=1e-4)


class PairedObservationDetail(BaseModel):
    """Detailed observation alignment item for strict date-level pairing verification."""

    model_config = ConfigDict(extra="forbid")

    business_date: str
    actual_demand: float
    baseline_prediction: float
    candidate_prediction: float
    is_censored: bool = False


class ModelObservationDetail(BaseModel):
    """One model's independently observed holdout row, used to verify pairing."""

    model_config = ConfigDict(extra="forbid")

    business_date: str
    actual_demand: float
    prediction: float
    is_censored: bool = False


class PairedProductObservation(BaseModel):
    """Paired holdout performance totals for a single product between baseline and candidate."""

    model_config = ConfigDict(extra="forbid")

    product_key: str
    baseline_actual_demand: float
    baseline_abs_error: float
    candidate_actual_demand: float
    candidate_abs_error: float
    evaluated_observations: int = Field(strict=True, ge=0)
    censored_observations: int = Field(default=0, strict=True, ge=0)
    is_valid_pair: bool = True
    exclusion_reason: str | None = None
    observation_details: list[PairedObservationDetail] = Field(default_factory=list)
    baseline_observation_details: list[ModelObservationDetail] = Field(default_factory=list)
    candidate_observation_details: list[ModelObservationDetail] = Field(default_factory=list)


class BootstrapConfidenceIntervalReport(BaseModel):
    """Privacy-safe aggregate statistical confidence report."""

    model_config = ConfigDict(extra="forbid")

    baseline_model: str
    candidate_model: str
    number_of_paired_products: int
    number_of_excluded_products: int = 0
    exclusion_reasons: dict[str, int] = Field(default_factory=dict)
    bootstrap_replicates_requested: int
    bootstrap_replicates_valid: int
    zero_demand_replicates_skipped: int = 0
    valid_replicate_pct: float = 0.0
    is_ci_usable: bool = False
    bootstrap_seed: int
    confidence_level_pct: float = 95.0

    # Point estimates on full sample
    baseline_pooled_wape: float | None = None
    candidate_pooled_wape: float | None = None
    absolute_wape_improvement: float | None = None
    relative_wape_improvement_pct: float | None = None

    # Bootstrap distribution percentile confidence interval
    ci_lower_bound: float | None = None
    ci_upper_bound: float | None = None
    ci_excludes_zero: bool = False
    is_statistically_significant: bool = False
    statistical_conclusion: str
    insufficient_evidence_reason: str | None = None
    methodological_notes: list[str] = Field(
        default_factory=lambda: [
            (
                "Product-level bootstrap resampling measures uncertainty across sampled products. "
                "It does not automatically model or capture temporal autocorrelation / dependence within "
                "each product's chronological series."
            ),
            (
                "The percentile interval is conditional on the frozen holdout observations and the observed "
                "paired product population. Its interpretation relies on products being exchangeable draws "
                "from the product population of interest; shared calendar shocks and future-time uncertainty "
                "are not estimated."
            ),
            (
                "The estimand is the difference between candidate and baseline pooled WAPE, recomputed from "
                "resampled paired absolute-error and actual-demand totals. A confidence interval is not the "
                "probability that a model is better, and statistical significance is not a calibrated probability."
            ),
        ]
    )

    @model_validator(mode="before")
    @classmethod
    def reject_boolean_numeric_evidence(cls, values: Any) -> Any:
        """Reject malformed numeric evidence before Pydantic can coerce it."""
        if isinstance(values, dict):
            integer_fields = (
                "number_of_paired_products",
                "number_of_excluded_products",
                "bootstrap_replicates_requested",
                "bootstrap_replicates_valid",
                "zero_demand_replicates_skipped",
                "bootstrap_seed",
            )
            float_fields = (
                "confidence_level_pct",
                "valid_replicate_pct",
                "baseline_pooled_wape",
                "candidate_pooled_wape",
                "absolute_wape_improvement",
                "relative_wape_improvement_pct",
                "ci_lower_bound",
                "ci_upper_bound",
            )
            for field_name in integer_fields:
                if field_name not in values:
                    continue
                value = values[field_name]
                if isinstance(value, bool) or isinstance(value, str) or not isinstance(value, int):
                    raise ValueError(f"{field_name} must be an integer numeric value.")
            for field_name in float_fields:
                if field_name not in values:
                    continue
                value = values[field_name]
                if value is None:
                    continue
                if isinstance(value, bool) or isinstance(value, str) or not isinstance(value, (int, float)):
                    raise ValueError(f"{field_name} must be a numeric value, not a string or boolean.")
                if isinstance(value, float) and not math.isfinite(value):
                    raise ValueError(f"{field_name} must be finite.")
            for field_name in (
                "is_ci_usable",
                "ci_excludes_zero",
                "is_statistically_significant",
            ):
                if field_name in values and not isinstance(values[field_name], bool):
                    raise ValueError(f"{field_name} must be a boolean.")
        return values


def calculate_paired_product_bootstrap_ci(
    paired_products: Sequence[PairedProductObservation],
    *,
    baseline_model_name: str = "moving_average",
    candidate_model_name: str = "selected_champion",
    num_replicates: int = DEFAULT_BOOTSTRAP_REPLICATES,
    seed: int = DEFAULT_BOOTSTRAP_SEED,
    confidence_level: float = 0.95,
    min_products: int = MIN_PRODUCTS_FOR_BOOTSTRAP,
) -> BootstrapConfidenceIntervalReport:
    """Run paired product-level bootstrap resampling for pooled WAPE improvement.

    Parameters
    ----------
    paired_products : Sequence[PairedProductObservation]
        Paired product metrics containing both baseline and candidate holdout totals.
    baseline_model_name : str
        Name of the reference baseline (default: 'moving_average').
    candidate_model_name : str
        Name of the candidate model (default: 'selected_champion').
    num_replicates : int
        Number of bootstrap resampling iterations (default: 2,000).
    seed : int
        Reproducible pseudorandom seed.
    confidence_level : float
        Target two-sided confidence level (default: 0.95).
    min_products : int
        Minimum number of valid paired products required for statistical inference.
    """
    if isinstance(num_replicates, bool) or not isinstance(num_replicates, int) or num_replicates < 100:
        raise ValueError("num_replicates must be at least 100 for percentile bootstrap.")
    if isinstance(min_products, bool) or not isinstance(min_products, int) or min_products < 1:
        raise ValueError("min_products must be a positive integer.")
    if isinstance(seed, bool) or not isinstance(seed, int):
        raise ValueError("seed must be an integer.")
    if isinstance(confidence_level, bool) or not isinstance(confidence_level, (int, float)):
        raise ValueError("confidence_level must be between 0.5 and 1.0.")

    try:
        normalized_confidence_level = float(confidence_level)
    except (OverflowError, TypeError, ValueError):
        raise ValueError("confidence_level must be between 0.5 and 1.0.") from None
    if not math.isfinite(normalized_confidence_level) or not (
        0.5 < normalized_confidence_level < 1.0
    ):
        raise ValueError("confidence_level must be between 0.5 and 1.0.")

    confidence_level = normalized_confidence_level

    # 1. Filter and validate paired products
    valid_pairs: list[PairedProductObservation] = []
    exclusion_counts: dict[str, int] = {}

    product_key_counts: dict[str, int] = {}
    for pair in paired_products:
        product_key_counts[pair.product_key] = product_key_counts.get(pair.product_key, 0) + 1

    for p in paired_products:
        if not p.product_key.strip():
            reason = "missing_product_key"
            exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
            continue
        if product_key_counts[p.product_key] > 1:
            reason = "duplicate_product_key"
            exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
            continue
        if not p.is_valid_pair:
            reason = p.exclusion_reason or "flagged_invalid_pair"
            exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
            continue

        # Check for non-finite values
        vals = [
            p.baseline_actual_demand,
            p.baseline_abs_error,
            p.candidate_actual_demand,
            p.candidate_abs_error,
        ]
        if any(not math.isfinite(v) or v < 0 for v in vals):
            reason = "non_finite_or_negative_metric_values"
            exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
            continue

        if (
            isinstance(p.evaluated_observations, bool)
            or not isinstance(p.evaluated_observations, int)
            or p.evaluated_observations < 0
            or isinstance(p.censored_observations, bool)
            or not isinstance(p.censored_observations, int)
            or p.censored_observations < 0
        ):
            reason = "invalid_observation_counts"
            exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
            continue

        if bool(p.baseline_observation_details) != bool(p.candidate_observation_details):
            reason = "incomplete_model_observation_details"
            exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
            continue

        if not p.observation_details and not p.baseline_observation_details:
            reason = "missing_observation_details"
            exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
            continue

        if p.observation_details:
            # Check for duplicate dates, missing dates, or non-finite values in details
            dates_seen = set()
            alignment_valid = True
            for det in p.observation_details:
                if det.business_date in dates_seen:
                    alignment_valid = False
                    reason = "duplicate_observation_dates_in_pair"
                    exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
                    break
                dates_seen.add(det.business_date)

                try:
                    parsed_date = date.fromisoformat(det.business_date)
                except (TypeError, ValueError):
                    alignment_valid = False
                    reason = "invalid_observation_date"
                    exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
                    break
                if parsed_date.isoformat() != det.business_date:
                    alignment_valid = False
                    reason = "invalid_observation_date"
                    exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
                    break

                if (
                    not math.isfinite(det.actual_demand)
                    or not math.isfinite(det.baseline_prediction)
                    or not math.isfinite(det.candidate_prediction)
                    or det.actual_demand < 0
                    or det.baseline_prediction < 0
                    or det.candidate_prediction < 0
                ):
                    alignment_valid = False
                    reason = "non_finite_or_negative_observation_values_in_pair"
                    exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
                    break

            if not alignment_valid:
                continue

            # Check that observation_details count matches evaluated_observations
            uncensored_count = sum(1 for det in p.observation_details if not det.is_censored)
            detail_censored_count = len(p.observation_details) - uncensored_count
            if (
                uncensored_count != p.evaluated_observations
                or detail_censored_count != p.censored_observations
                or len(p.observation_details)
                != p.evaluated_observations + p.censored_observations
            ):
                reason = "mismatched_observation_detail_count"
                exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
                continue

            evaluated_details = [d for d in p.observation_details if not d.is_censored]
            try:
                detail_actual, baseline_error, candidate_error = _detail_totals(
                    [d.actual_demand for d in evaluated_details],
                    [d.baseline_prediction for d in evaluated_details],
                    [d.candidate_prediction for d in evaluated_details],
                )
            except ValueError:
                reason = "unrepresentable_detailed_metric_total"
                exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
                continue
            if (
                not _totals_match(detail_actual, p.baseline_actual_demand)
                or not _totals_match(detail_actual, p.candidate_actual_demand)
            ):
                reason = "mismatched_detailed_actual_demand_total"
                exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
                continue
            if (
                not _totals_match(baseline_error, p.baseline_abs_error)
                or not _totals_match(candidate_error, p.candidate_abs_error)
            ):
                reason = "mismatched_detailed_error_total"
                exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
                continue

        else:
            def validate_model_details(details: list[ModelObservationDetail]) -> tuple[bool, str | None]:
                seen: set[str] = set()
                for detail in details:
                    try:
                        parsed_date = date.fromisoformat(detail.business_date)
                    except (TypeError, ValueError):
                        return False, "invalid_observation_date"
                    if parsed_date.isoformat() != detail.business_date:
                        return False, "invalid_observation_date"
                    if detail.business_date in seen:
                        return False, "duplicate_observation_dates_in_pair"
                    seen.add(detail.business_date)
                    if (
                        not math.isfinite(detail.actual_demand)
                        or not math.isfinite(detail.prediction)
                        or detail.actual_demand < 0
                        or detail.prediction < 0
                    ):
                        return False, "non_finite_or_negative_observation_values_in_pair"
                return True, None

            baseline_ok, baseline_reason = validate_model_details(p.baseline_observation_details)
            candidate_ok, candidate_reason = validate_model_details(p.candidate_observation_details)
            if not baseline_ok or not candidate_ok:
                reason = baseline_reason or candidate_reason or "invalid_observation_details"
                exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
                continue

            baseline_rows = {d.business_date: d for d in p.baseline_observation_details}
            candidate_rows = {d.business_date: d for d in p.candidate_observation_details}
            if baseline_rows.keys() != candidate_rows.keys():
                reason = "different_observation_dates_between_models"
                exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
                continue
            if any(
                baseline_rows[day].is_censored != candidate_rows[day].is_censored
                or not math.isclose(
                    baseline_rows[day].actual_demand,
                    candidate_rows[day].actual_demand,
                    rel_tol=0.0,
                    abs_tol=1e-4,
                )
                for day in baseline_rows
            ):
                reason = "different_actual_demand_population"
                exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
                continue

            baseline_eval = [d for d in p.baseline_observation_details if not d.is_censored]
            candidate_eval = [d for d in p.candidate_observation_details if not d.is_censored]
            if (
                len(baseline_eval) != p.evaluated_observations
                or len(candidate_eval) != p.evaluated_observations
                or len(p.baseline_observation_details) - len(baseline_eval) != p.censored_observations
                or len(p.candidate_observation_details) - len(candidate_eval) != p.censored_observations
            ):
                reason = "mismatched_observation_detail_count"
                exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
                continue

            try:
                baseline_actual, baseline_error, _ = _detail_totals(
                    [d.actual_demand for d in baseline_eval],
                    [d.prediction for d in baseline_eval],
                    [d.prediction for d in baseline_eval],
                )
                candidate_actual, _, candidate_error = _detail_totals(
                    [d.actual_demand for d in candidate_eval],
                    [d.prediction for d in candidate_eval],
                    [d.prediction for d in candidate_eval],
                )
            except ValueError:
                reason = "unrepresentable_detailed_metric_total"
                exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
                continue
            if (
                not _totals_match(baseline_actual, p.baseline_actual_demand)
                or not _totals_match(candidate_actual, p.candidate_actual_demand)
            ):
                reason = "mismatched_detailed_actual_demand_total"
                exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
                continue
            if (
                not _totals_match(baseline_error, p.baseline_abs_error)
                or not _totals_match(candidate_error, p.candidate_abs_error)
            ):
                reason = "mismatched_detailed_error_total"
                exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
                continue

        # Check that actual demand is identical between baseline and candidate on the same product
        if abs(p.baseline_actual_demand - p.candidate_actual_demand) > 1e-4:
            reason = "divergent_actual_demand_between_models"
            exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
            continue

        if p.evaluated_observations == 0:
            reason = "zero_evaluated_observations"
            exclusion_counts[reason] = exclusion_counts.get(reason, 0) + 1
            continue

        valid_pairs.append(p)

    n_valid = len(valid_pairs)
    n_excluded = sum(exclusion_counts.values())

    # Check for insufficient product sample size
    if n_valid < min_products:
        return BootstrapConfidenceIntervalReport(
            baseline_model=baseline_model_name,
            candidate_model=candidate_model_name,
            number_of_paired_products=n_valid,
            number_of_excluded_products=n_excluded,
            exclusion_reasons=exclusion_counts,
            bootstrap_replicates_requested=num_replicates,
            bootstrap_replicates_valid=0,
            zero_demand_replicates_skipped=0,
            valid_replicate_pct=0.0,
            is_ci_usable=False,
            bootstrap_seed=seed,
            confidence_level_pct=confidence_level * 100.0,
            statistical_conclusion="Inconclusive: Insufficient sample size for bootstrap inference.",
            insufficient_evidence_reason=(
                f"Valid paired product count ({n_valid}) is less than minimum required ({min_products})."
            ),
        )

    # 2. Compute full-sample point estimates
    try:
        total_actual = _finite_fsum([p.baseline_actual_demand for p in valid_pairs], "Total actual demand")
        baseline_total_err = _finite_fsum([p.baseline_abs_error for p in valid_pairs], "Baseline error total")
        candidate_total_err = _finite_fsum([p.candidate_abs_error for p in valid_pairs], "Candidate error total")
    except ValueError:
        return BootstrapConfidenceIntervalReport(
            baseline_model=baseline_model_name,
            candidate_model=candidate_model_name,
            number_of_paired_products=n_valid,
            number_of_excluded_products=n_excluded,
            exclusion_reasons=exclusion_counts,
            bootstrap_replicates_requested=num_replicates,
            bootstrap_replicates_valid=0,
            bootstrap_seed=seed,
            confidence_level_pct=confidence_level * 100.0,
            statistical_conclusion="Inconclusive: Aggregate metric evidence is not representable.",
            insufficient_evidence_reason="A full-sample numerator or denominator overflowed finite numeric range.",
        )

    # Check for zero total actual demand
    if total_actual <= 0.0:
        return BootstrapConfidenceIntervalReport(
            baseline_model=baseline_model_name,
            candidate_model=candidate_model_name,
            number_of_paired_products=n_valid,
            number_of_excluded_products=n_excluded,
            exclusion_reasons=exclusion_counts,
            bootstrap_replicates_requested=num_replicates,
            bootstrap_replicates_valid=0,
            zero_demand_replicates_skipped=0,
            valid_replicate_pct=0.0,
            is_ci_usable=False,
            bootstrap_seed=seed,
            confidence_level_pct=confidence_level * 100.0,
            statistical_conclusion="Inconclusive: Total actual demand is zero; WAPE is undefined.",
            insufficient_evidence_reason="Total evaluated actual demand across all products is 0.",
        )

    try:
        baseline_wape = _finite_percent(baseline_total_err, total_actual, "Baseline pooled WAPE")
        candidate_wape = _finite_percent(candidate_total_err, total_actual, "Candidate pooled WAPE")
    except ValueError:
        return BootstrapConfidenceIntervalReport(
            baseline_model=baseline_model_name,
            candidate_model=candidate_model_name,
            number_of_paired_products=n_valid,
            number_of_excluded_products=n_excluded,
            exclusion_reasons=exclusion_counts,
            bootstrap_replicates_requested=num_replicates,
            bootstrap_replicates_valid=0,
            bootstrap_seed=seed,
            confidence_level_pct=confidence_level * 100.0,
            statistical_conclusion="Inconclusive: A pooled WAPE is not representable.",
            insufficient_evidence_reason="A full-sample WAPE calculation exceeded finite numeric range.",
        )
    abs_improvement = baseline_wape - candidate_wape
    if not math.isfinite(abs_improvement):
        rel_improvement = None
    elif baseline_wape > 0:
        try:
            rel_improvement = _finite_percent(abs_improvement, baseline_wape, "Relative WAPE improvement")
        except ValueError:
            rel_improvement = None
    else:
        rel_improvement = None
    if not math.isfinite(abs_improvement) or (baseline_wape > 0 and rel_improvement is None):
        return BootstrapConfidenceIntervalReport(
            baseline_model=baseline_model_name,
            candidate_model=candidate_model_name,
            number_of_paired_products=n_valid,
            number_of_excluded_products=n_excluded,
            exclusion_reasons=exclusion_counts,
            bootstrap_replicates_requested=num_replicates,
            bootstrap_replicates_valid=0,
            bootstrap_seed=seed,
            confidence_level_pct=confidence_level * 100.0,
            statistical_conclusion="Inconclusive: A derived improvement is not representable.",
            insufficient_evidence_reason="A full-sample improvement calculation exceeded finite numeric range.",
        )

    # 3. Paired Product-Level Bootstrap Resampling
    rng = random.Random(seed)
    bootstrap_improvements: list[float] = []
    zero_demand_skipped = 0
    numerically_invalid_replicates = 0

    for _ in range(num_replicates):
        # Sample products with replacement
        sample = rng.choices(valid_pairs, k=n_valid)

        try:
            sample_actual = _finite_fsum([p.baseline_actual_demand for p in sample], "Replicate actual demand")
        except ValueError:
            numerically_invalid_replicates += 1
            continue
        if sample_actual <= 0.0:
            zero_demand_skipped += 1
            continue

        try:
            sample_base_err = _finite_fsum([p.baseline_abs_error for p in sample], "Replicate baseline error")
            sample_cand_err = _finite_fsum([p.candidate_abs_error for p in sample], "Replicate candidate error")
            sample_base_wape = _finite_percent(sample_base_err, sample_actual, "Replicate baseline WAPE")
            sample_cand_wape = _finite_percent(sample_cand_err, sample_actual, "Replicate candidate WAPE")
        except ValueError:
            numerically_invalid_replicates += 1
            continue
        sample_diff = sample_base_wape - sample_cand_wape
        if not math.isfinite(sample_diff):
            numerically_invalid_replicates += 1
            continue
        bootstrap_improvements.append(sample_diff)

    valid_replicates = len(bootstrap_improvements)
    valid_replicate_pct = round((valid_replicates / num_replicates) * 100.0, 2) if num_replicates > 0 else 0.0

    if numerically_invalid_replicates:
        return BootstrapConfidenceIntervalReport(
            baseline_model=baseline_model_name,
            candidate_model=candidate_model_name,
            number_of_paired_products=n_valid,
            number_of_excluded_products=n_excluded,
            exclusion_reasons=exclusion_counts,
            bootstrap_replicates_requested=num_replicates,
            bootstrap_replicates_valid=valid_replicates,
            zero_demand_replicates_skipped=zero_demand_skipped,
            valid_replicate_pct=valid_replicate_pct,
            is_ci_usable=False,
            bootstrap_seed=seed,
            confidence_level_pct=confidence_level * 100.0,
            baseline_pooled_wape=round(baseline_wape, 2),
            candidate_pooled_wape=round(candidate_wape, 2),
            absolute_wape_improvement=round(abs_improvement, 2),
            relative_wape_improvement_pct=round(rel_improvement, 2) if rel_improvement is not None else None,
            statistical_conclusion="Inconclusive: Bootstrap replicates produced unrepresentable metrics.",
            insufficient_evidence_reason=(
                f"{numerically_invalid_replicates} bootstrap replicates had unrepresentable aggregate or derived metrics."
            ),
        )

    minimum_usable_replicates = math.ceil(num_replicates * 0.5)
    if valid_replicates < minimum_usable_replicates:
        return BootstrapConfidenceIntervalReport(
            baseline_model=baseline_model_name,
            candidate_model=candidate_model_name,
            number_of_paired_products=n_valid,
            number_of_excluded_products=n_excluded,
            exclusion_reasons=exclusion_counts,
            bootstrap_replicates_requested=num_replicates,
            bootstrap_replicates_valid=valid_replicates,
            zero_demand_replicates_skipped=zero_demand_skipped,
            valid_replicate_pct=valid_replicate_pct,
            is_ci_usable=False,
            bootstrap_seed=seed,
            confidence_level_pct=confidence_level * 100.0,
            baseline_pooled_wape=round(baseline_wape, 2),
            candidate_pooled_wape=round(candidate_wape, 2),
            absolute_wape_improvement=round(abs_improvement, 2),
            relative_wape_improvement_pct=round(rel_improvement, 2) if rel_improvement is not None else None,
            statistical_conclusion="Inconclusive: More than 50% of bootstrap samples had zero actual demand.",
            insufficient_evidence_reason="Excessive zero-demand bootstrap samples.",
        )

    # 4. Percentile Confidence Interval Calculation
    bootstrap_improvements.sort()
    alpha = (1.0 - confidence_level) / 2.0
    # Type-7 linear sample quantiles (NumPy's default "linear" convention).
    ci_lower = _linear_percentile(bootstrap_improvements, alpha * 100.0)
    ci_upper = _linear_percentile(bootstrap_improvements, (1.0 - alpha) * 100.0)

    # Two-sided test: Excludes zero if lower > 0 (candidate significantly better)
    # or upper < 0 (candidate significantly worse)
    ci_excludes_zero = (ci_lower > 0.0) or (ci_upper < 0.0)
    is_significant_improvement = ci_lower > 0.0

    if is_significant_improvement:
        conclusion = (
            f"Statistically significant improvement: Candidate '{candidate_model_name}' "
            f"outperforms Baseline '{baseline_model_name}' ({confidence_level * 100:g}% CI: [{ci_lower:.17g}%, {ci_upper:.17g}%], excludes zero)."
        )
    elif ci_upper < 0.0:
        conclusion = (
            f"Statistically significant regression: Candidate '{candidate_model_name}' "
            f"performs worse than Baseline '{baseline_model_name}' ({confidence_level * 100:g}% CI: [{ci_lower:.17g}%, {ci_upper:.17g}%], excludes zero)."
        )
    else:
        conclusion = (
            f"No statistically significant difference: {confidence_level * 100:g}% CI [{ci_lower:.17g}%, {ci_upper:.17g}%] "
            f"includes zero. Candidate improvement is not statistically distinguishable from baseline."
        )

    return BootstrapConfidenceIntervalReport(
        baseline_model=baseline_model_name,
        candidate_model=candidate_model_name,
        number_of_paired_products=n_valid,
        number_of_excluded_products=n_excluded,
        exclusion_reasons=exclusion_counts,
        bootstrap_replicates_requested=num_replicates,
        bootstrap_replicates_valid=valid_replicates,
        zero_demand_replicates_skipped=zero_demand_skipped,
        valid_replicate_pct=valid_replicate_pct,
        is_ci_usable=True,
        bootstrap_seed=seed,
        confidence_level_pct=confidence_level * 100.0,
        baseline_pooled_wape=round(baseline_wape, 2),
        candidate_pooled_wape=round(candidate_wape, 2),
        absolute_wape_improvement=round(abs_improvement, 2),
        relative_wape_improvement_pct=round(rel_improvement, 2) if rel_improvement is not None else None,
        ci_lower_bound=ci_lower,
        ci_upper_bound=ci_upper,
        ci_excludes_zero=ci_excludes_zero,
        is_statistically_significant=ci_excludes_zero,
        statistical_conclusion=conclusion,
        insufficient_evidence_reason=None,
    )


def _linear_percentile(sorted_values: Sequence[float], percentile: float) -> float:
    """Type-7 linear percentile: h=(n-1)p with interpolation between neighbors."""
    if not sorted_values:
        raise ValueError("At least one value is required to calculate a percentile.")
    if not math.isfinite(percentile) or not 0.0 <= percentile <= 100.0:
        raise ValueError("Percentile must be finite and between 0 and 100.")
    if any(not math.isfinite(value) for value in sorted_values):
        raise ValueError("Percentile values must all be finite.")
    probability = percentile / 100.0
    position = (len(sorted_values) - 1) * probability
    lower = math.floor(position)
    upper = math.ceil(position)
    if lower == upper:
        return float(sorted_values[lower])
    weight = position - lower
    result = float(sorted_values[lower] * (1.0 - weight) + sorted_values[upper] * weight)
    if not math.isfinite(result):
        raise ValueError("Percentile result is not representable as a finite value.")
    return result
