"""Acceptance gates and integrated validation orchestrator for Task 9 Phase F.

Implements the 6 proposed protocol acceptance gates:
1. At least 5% pooled WAPE improvement over moving-average baseline.
2. Paired product-level bootstrap 95% confidence interval excluding zero in the positive direction.
3. Overall absolute relative bias <= 5% of pooled actual demand.
4. Material cohort absolute relative bias <= 10%.
5. No material cohort regression > 10% without approved trade-off.
6. No increase in agreed asymmetric inventory loss.

Explicit Gate Logic:
- PASS: sufficient evidence and all applicable approved gates satisfied.
- FAIL: a valid measurement violates an applicable gate.
- INSUFFICIENT_EVIDENCE: required data, sample size, statistical significance, or business approval is unavailable.

Safety and Governance:
- Explicit distinction between proposed engineering benchmarks and approved business policy.
- Zero database access, pure in-memory execution.
- Privacy-safe aggregate reporting with no raw product, customer, or tenant keys.
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.services.dataset_preparation.qualification import RetailDataQualificationReport
from benchmarks.retail_asymmetric_loss import AsymmetricLossReport
from benchmarks.retail_evaluation_aggregator import MultiLevelEvaluationReport
from benchmarks.retail_statistical_validation import (
    MIN_PRODUCTS_FOR_BOOTSTRAP,
    BootstrapConfidenceIntervalReport,
)

GateStatus = Literal["PASS", "FAIL", "INSUFFICIENT_EVIDENCE"]


def _finite_number(value: Any) -> float | None:
    """Return a finite numeric value without accepting booleans or strings."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        number = float(value)
    except (OverflowError, TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _precision_value(report: MultiLevelEvaluationReport | None, key: str) -> Any:
    if report is None:
        return None
    getter = getattr(report, "_get_acceptance_precision_value", None)
    return getter(key) if callable(getter) else None


def _valid_bootstrap_report(report: BootstrapConfidenceIntervalReport) -> tuple[bool, str]:
    """Validate all numeric evidence needed before a bootstrap gate can pass."""
    confidence = _finite_number(report.confidence_level_pct)
    lower = _finite_number(report.ci_lower_bound)
    upper = _finite_number(report.ci_upper_bound)
    integer_fields = (
        report.number_of_paired_products,
        report.number_of_excluded_products,
        report.bootstrap_replicates_requested,
        report.bootstrap_replicates_valid,
        report.zero_demand_replicates_skipped,
    )
    if any(isinstance(value, bool) or not isinstance(value, int) for value in integer_fields):
        return False, "Bootstrap report contains invalid count values."
    if confidence is None or not (50.0 < confidence < 100.0):
        return False, "Bootstrap report contains an invalid confidence level."
    if confidence != 95.0:
        return False, "Bootstrap report does not use the required 95% confidence level."
    if lower is None or upper is None:
        return False, "Bootstrap confidence interval bounds are missing or non-finite."
    if lower > upper:
        return False, "Bootstrap confidence interval bounds are reversed."
    if report.is_ci_usable is not True:
        return False, "Bootstrap report does not mark the interval usable."
    requested = report.bootstrap_replicates_requested
    valid = report.bootstrap_replicates_valid
    skipped = report.zero_demand_replicates_skipped
    excluded = report.number_of_excluded_products
    exclusion_reasons = report.exclusion_reasons
    if (
        report.number_of_paired_products < MIN_PRODUCTS_FOR_BOOTSTRAP
        or excluded < 0
        or requested < 100
        or valid < 0
        or valid > requested
        or skipped < 0
        or valid < (requested + 1) // 2
        or valid + skipped != requested
        or not isinstance(exclusion_reasons, Mapping)
        or any(
            not isinstance(reason, str)
            or not reason
            or isinstance(count, bool)
            or not isinstance(count, int)
            or count <= 0
            for reason, count in exclusion_reasons.items()
        )
        or sum(exclusion_reasons.values()) != excluded
    ):
        return False, "Bootstrap report counts are insufficient or inconsistent."
    valid_pct = _finite_number(report.valid_replicate_pct)
    if (
        valid_pct is None
        or valid_pct < 0.0
        or valid_pct > 100.0
        or not math.isclose(valid_pct, valid / requested * 100.0, abs_tol=0.011)
    ):
        return False, "Bootstrap valid-replicate percentage is missing or inconsistent."
    return True, ""


class SingleGateResult(BaseModel):
    """Evaluation result for an individual acceptance gate."""

    model_config = ConfigDict(extra="forbid")

    gate_name: str
    proposed_threshold: float
    is_business_approved: bool = False
    observed_value: float | None = None
    status: GateStatus
    explanation: str
    remediation_guidance: str | None = None


class IntegratedAcceptanceGatesReport(BaseModel):
    """Unified Task 9 acceptance gates and governance report."""

    model_config = ConfigDict(extra="forbid")

    overall_status: GateStatus
    engineering_gates_passed: bool = False
    business_approvals_complete: bool = False
    is_production_ready: bool = False
    recommendation: str

    # 6 Individual Gates
    gate_1_pooled_wape_improvement: SingleGateResult
    gate_2_bootstrap_confidence_interval: SingleGateResult
    gate_3_overall_bias: SingleGateResult
    gate_4_cohort_bias: SingleGateResult
    gate_5_cohort_regression: SingleGateResult
    gate_6_asymmetric_inventory_loss: SingleGateResult

    # Aggregated Phase Summaries
    qualification_summary: RetailDataQualificationReport | None = None
    evaluation_summary: MultiLevelEvaluationReport | None = None
    statistical_summary: BootstrapConfidenceIntervalReport | None = None
    loss_summary: AsymmetricLossReport | None = None
    governance_notes: list[str] = Field(default_factory=list)


def evaluate_acceptance_gates(
    *,
    qualification_report: RetailDataQualificationReport | None = None,
    evaluation_report: MultiLevelEvaluationReport | None = None,
    statistical_report: BootstrapConfidenceIntervalReport | None = None,
    loss_report: AsymmetricLossReport | None = None,
    baseline_loss: float | None = None,
    target_loss: float | None = None,
    proposed_min_wape_improvement: float = 5.0,
    proposed_max_overall_bias_pct: float = 5.0,
    proposed_max_cohort_bias_pct: float = 10.0,
    proposed_max_cohort_regression_pct: float = 10.0,
    minimum_cohort_products: int | None = None,
    business_approvals_granted: bool = False,
) -> IntegratedAcceptanceGatesReport:
    """Evaluate candidate model performance against the 6 proposed protocol acceptance gates.

    Parameters
    ----------
    qualification_report : RetailDataQualificationReport | None
        Phase A qualification summary.
    evaluation_report : MultiLevelEvaluationReport | None
        Phase C multi-level metrics report.
    statistical_report : BootstrapConfidenceIntervalReport | None
        Phase D paired bootstrap confidence interval report.
    loss_report : AsymmetricLossReport | None
        Phase E asymmetric inventory loss report.
    baseline_loss : float | None
        Baseline asymmetric inventory loss for comparison.
    target_loss : float | None
        Candidate asymmetric inventory loss for comparison.
    business_approvals_granted : bool
        Flag indicating whether business/inventory owners have signed off on thresholds and costs.
    minimum_cohort_products : int | None
        Business-approved minimum product count for cohort materiality. The protocol
        does not set this value, so omission makes cohort gates insufficient evidence.
    """
    if minimum_cohort_products is not None and (
        isinstance(minimum_cohort_products, bool)
        or not isinstance(minimum_cohort_products, int)
        or minimum_cohort_products < 1
    ):
        raise ValueError("minimum_cohort_products must be a positive integer when provided.")
    for threshold_name, threshold in (
        ("proposed_min_wape_improvement", proposed_min_wape_improvement),
        ("proposed_max_overall_bias_pct", proposed_max_overall_bias_pct),
        ("proposed_max_cohort_bias_pct", proposed_max_cohort_bias_pct),
        ("proposed_max_cohort_regression_pct", proposed_max_cohort_regression_pct),
    ):
        if (
            isinstance(threshold, bool)
            or not isinstance(threshold, (int, float))
            or _finite_number(threshold) is None
            or threshold < 0
        ):
            raise ValueError(f"{threshold_name} must be a finite non-negative number.")
    if not isinstance(business_approvals_granted, bool):
        raise ValueError("business_approvals_granted must be a boolean.")
    notes: list[str] = [
        "Engineering thresholds (e.g. 5% WAPE improvement, 5% bias cap) represent proposed research targets.",
        "Production readiness requires signed-off business cost parameters and representative real-world data validation.",
    ]

    # --- Gate 1: Pooled WAPE Improvement >= 5% ---
    observed_wape_imp = _finite_number(
        _precision_value(evaluation_report, "wape_improvement_pct")
    )

    if observed_wape_imp is None:
        g1 = SingleGateResult(
            gate_name="Gate 1: Pooled WAPE Improvement (>= 5%)",
            proposed_threshold=proposed_min_wape_improvement,
            is_business_approved=business_approvals_granted,
            observed_value=None,
            status="INSUFFICIENT_EVIDENCE",
            explanation=(
                "Full-precision pooled WAPE improvement is unavailable or invalid; rounded presentation "
                "values cannot establish acceptance."
            ),
            remediation_guidance="Recompute the aggregate report with valid full-precision paired evidence.",
        )
    elif observed_wape_imp >= proposed_min_wape_improvement:
        g1 = SingleGateResult(
            gate_name="Gate 1: Pooled WAPE Improvement (>= 5%)",
            proposed_threshold=proposed_min_wape_improvement,
            is_business_approved=business_approvals_granted,
            observed_value=observed_wape_imp,
            status="PASS",
            explanation=f"Observed pooled WAPE improvement of {observed_wape_imp:.2f}% satisfies the >= {proposed_min_wape_improvement:.1f}% threshold.",
        )
    else:
        g1 = SingleGateResult(
            gate_name="Gate 1: Pooled WAPE Improvement (>= 5%)",
            proposed_threshold=proposed_min_wape_improvement,
            is_business_approved=business_approvals_granted,
            observed_value=observed_wape_imp,
            status="FAIL",
            explanation=f"Observed pooled WAPE improvement of {observed_wape_imp:.2f}% is below the required {proposed_min_wape_improvement:.1f}% threshold.",
            remediation_guidance="Retain baseline moving average as champion or investigate feature refinement.",
        )

    # This gate was approved specifically at 95%; another level is inconclusive.
    required_confidence_level = 95.0
    reported_confidence_level = (
        _finite_number(statistical_report.confidence_level_pct) if statistical_report else None
    )
    confidence_label = (
        f"{reported_confidence_level:g}%" if reported_confidence_level is not None else "unavailable"
    )
    gate_2_name = (
        f"Gate 2: Bootstrap CI (requires 95%; report is {confidence_label})"
        if reported_confidence_level is not None and reported_confidence_level != required_confidence_level
        else "Gate 2: Bootstrap 95% Confidence Interval Excludes Zero"
    )
    observed_ci_lower: float | None = None
    if statistical_report:
        observed_ci_lower = _finite_number(statistical_report.ci_lower_bound)

    bootstrap_valid, bootstrap_invalid_reason = (
        _valid_bootstrap_report(statistical_report)
        if statistical_report is not None else (False, "Bootstrap report is unavailable.")
    )
    if not bootstrap_valid:
        observed_ci_lower = None
    if statistical_report is not None and not bootstrap_valid:
        g2 = SingleGateResult(
            gate_name=gate_2_name,
            proposed_threshold=0.0,
            is_business_approved=business_approvals_granted,
            observed_value=observed_ci_lower,
            status="INSUFFICIENT_EVIDENCE",
            explanation=(
                (
                    f"The supplied {confidence_label} confidence interval does not satisfy this gate's "
                    "required 95% confidence level."
                    if reported_confidence_level is not None
                    and reported_confidence_level != required_confidence_level
                    else bootstrap_invalid_reason
                )
            ),
            remediation_guidance="Recompute the paired bootstrap with confidence_level=0.95.",
        )
    elif statistical_report is None or not bootstrap_valid or observed_ci_lower is None:
        g2 = SingleGateResult(
            gate_name=gate_2_name,
            proposed_threshold=0.0,
            is_business_approved=business_approvals_granted,
            observed_value=observed_ci_lower,
            status="INSUFFICIENT_EVIDENCE",
            explanation=(
                statistical_report.insufficient_evidence_reason
                if statistical_report and statistical_report.insufficient_evidence_reason
                else bootstrap_invalid_reason
            ),
            remediation_guidance="Ensure product sample size N >= 5 with valid holdout actuals.",
        )
    elif statistical_report.ci_lower_bound is not None and statistical_report.ci_lower_bound > 0.0:
        g2 = SingleGateResult(
            gate_name=gate_2_name,
            proposed_threshold=0.0,
            is_business_approved=business_approvals_granted,
            observed_value=statistical_report.ci_lower_bound,
            status="PASS",
            explanation=(
                f"Two-sided {confidence_label} CI [{statistical_report.ci_lower_bound:.17g}%, {statistical_report.ci_upper_bound:.17g}%] "
                f"strictly excludes zero in the positive direction."
            ),
        )
    else:
        g2 = SingleGateResult(
            gate_name=gate_2_name,
            proposed_threshold=0.0,
            is_business_approved=business_approvals_granted,
            observed_value=statistical_report.ci_lower_bound,
            status="FAIL",
            explanation=(
                f"{confidence_label} CI [{statistical_report.ci_lower_bound:.17g}%, {statistical_report.ci_upper_bound:.17g}%] "
                f"fails to exclude zero or indicates significant regression."
            ),
            remediation_guidance="Candidate improvement cannot be distinguished from chance; do not claim superiority.",
        )

    # --- Gate 3: Overall Absolute Relative Bias <= 5% ---
    overall_rel_bias = _finite_number(
        _precision_value(evaluation_report, "overall_relative_bias_pct")
    )

    if overall_rel_bias is None:
        g3 = SingleGateResult(
            gate_name="Gate 3: Overall Absolute Bias (<= 5%)",
            proposed_threshold=proposed_max_overall_bias_pct,
            is_business_approved=business_approvals_granted,
            observed_value=None,
            status="INSUFFICIENT_EVIDENCE",
            explanation=(
                "Full-precision overall relative bias is unavailable or invalid; rounded presentation "
                "values cannot establish acceptance."
            ),
        )
    elif abs(overall_rel_bias) <= proposed_max_overall_bias_pct:
        g3 = SingleGateResult(
            gate_name="Gate 3: Overall Absolute Bias (<= 5%)",
            proposed_threshold=proposed_max_overall_bias_pct,
            is_business_approved=business_approvals_granted,
            observed_value=abs(overall_rel_bias),
            status="PASS",
            explanation=f"Overall absolute relative bias of {abs(overall_rel_bias):.2f}% is within the <= {proposed_max_overall_bias_pct:.1f}% threshold.",
        )
    else:
        g3 = SingleGateResult(
            gate_name="Gate 3: Overall Absolute Bias (<= 5%)",
            proposed_threshold=proposed_max_overall_bias_pct,
            is_business_approved=business_approvals_granted,
            observed_value=abs(overall_rel_bias),
            status="FAIL",
            explanation=f"Overall absolute relative bias of {abs(overall_rel_bias):.2f}% exceeds the <= {proposed_max_overall_bias_pct:.1f}% threshold.",
            remediation_guidance="Calibrate forecast level to remove systematic over/under-forecasting bias.",
        )

    # --- Gate 4: Material Cohort Absolute Relative Bias <= 10% ---
    cohort_biases: list[tuple[str, float]] = []
    excluded_bias_cohorts: list[str] = []
    material_bias_data_missing = False
    if minimum_cohort_products is not None and evaluation_report:
        for slice_list in (evaluation_report.by_category, evaluation_report.by_demand_pattern):
            for summary in slice_list:
                label = f"{summary.dimension_name}={summary.dimension_value}"
                evaluated_products = summary.evaluated_product_count
                product_count = summary.product_count
                if (
                    isinstance(product_count, bool)
                    or not isinstance(product_count, int)
                    or product_count < 0
                    or isinstance(evaluated_products, bool)
                    or not isinstance(evaluated_products, int)
                    or evaluated_products < 0
                    or evaluated_products > product_count
                ):
                    excluded_bias_cohorts.append(
                        f"{label} (invalid product counts: total={product_count!r}, "
                        f"evaluated={evaluated_products!r})"
                    )
                    material_bias_data_missing = True
                    continue
                if evaluated_products < minimum_cohort_products:
                    excluded_bias_cohorts.append(
                        f"{label} (evaluated n={evaluated_products}, cohort n={summary.product_count}: "
                        f"below minimum {minimum_cohort_products})"
                    )
                else:
                    precise_biases = _precision_value(
                        evaluation_report, "cohort_relative_bias_pct"
                    )
                    precise_bias = (
                        _finite_number(precise_biases.get((summary.dimension_name, summary.dimension_value)))
                        if isinstance(precise_biases, Mapping) else None
                    )
                    if precise_bias is None:
                        excluded_bias_cohorts.append(
                            f"{label} (full-precision bias unavailable or invalid)"
                        )
                        material_bias_data_missing = True
                        continue
                    cohort_biases.append((label, abs(precise_bias)))

    max_cohort_bias = max((value for _, value in cohort_biases), default=None)
    cohort_bias_details = "; ".join(
        f"{label}={value:.17g}%" for label, value in cohort_biases
    ) or "none"
    cohort_bias_exclusions = "; ".join(excluded_bias_cohorts) or "none"
    bias_cohort_inventory = []
    if evaluation_report:
        for summaries in (evaluation_report.by_category, evaluation_report.by_demand_pattern):
            bias_cohort_inventory.extend(
                (
                    summary.dimension_name,
                    summary.dimension_value,
                    summary.product_count,
                    summary.evaluated_product_count,
                )
                for summary in summaries
            )

    if minimum_cohort_products is None:
        g4 = SingleGateResult(
            gate_name="Gate 4: Material Cohort Bias (<= 10%)",
            proposed_threshold=proposed_max_cohort_bias_pct,
            is_business_approved=business_approvals_granted,
            observed_value=None,
            status="INSUFFICIENT_EVIDENCE",
            explanation=(
                "Cohort materiality is undefined: the protocol requires a business-approved "
                "minimum product count. No cohort was classified as material. "
                f"Available cohort counts (dimension, value, total, evaluated)={bias_cohort_inventory}."
            ),
            remediation_guidance="Set the approved minimum_cohort_products value before using cohort gates.",
        )
    elif max_cohort_bias is not None and max_cohort_bias > proposed_max_cohort_bias_pct:
        g4 = SingleGateResult(
            gate_name="Gate 4: Material Cohort Bias (<= 10%)",
            proposed_threshold=proposed_max_cohort_bias_pct,
            is_business_approved=business_approvals_granted,
            observed_value=max_cohort_bias,
            status="FAIL",
            explanation=(
                f"Maximum material cohort bias={max_cohort_bias:.17g}% exceeds "
                f"threshold={proposed_max_cohort_bias_pct:.17g}%; "
                f"included={len(cohort_biases)}; excluded={len(excluded_bias_cohorts)} "
                f"({cohort_bias_exclusions}). Values: {cohort_bias_details}."
            ),
            remediation_guidance="Inspect high-error demand patterns (e.g. intermittent/spikes) for localized bias.",
        )
    elif max_cohort_bias is None or material_bias_data_missing:
        g4 = SingleGateResult(
            gate_name="Gate 4: Material Cohort Bias (<= 10%)",
            proposed_threshold=proposed_max_cohort_bias_pct,
            is_business_approved=business_approvals_granted,
            observed_value=max_cohort_bias,
            status="INSUFFICIENT_EVIDENCE",
            explanation=(
                f"Cohort bias evidence is incomplete. Minimum products={minimum_cohort_products}; "
                f"included={len(cohort_biases)}; excluded={len(excluded_bias_cohorts)} "
                f"({cohort_bias_exclusions}); observed maximum={max_cohort_bias!r}."
            ),
            remediation_guidance=(
                "Provide cohort evaluation evidence meeting the approved minimum product count."
                if not material_bias_data_missing else "Restore valid evaluation evidence for material cohorts."
            ),
        )
    else:
        g4 = SingleGateResult(
            gate_name="Gate 4: Material Cohort Bias (<= 10%)",
            proposed_threshold=proposed_max_cohort_bias_pct,
            is_business_approved=business_approvals_granted,
            observed_value=round(max_cohort_bias, 2),
            status="PASS",
            explanation=(
                f"Maximum material cohort bias={max_cohort_bias:.17g}% (threshold={proposed_max_cohort_bias_pct:.17g}%); "
                f"included={len(cohort_biases)}; excluded={len(excluded_bias_cohorts)} "
                f"({cohort_bias_exclusions}). Values: {cohort_bias_details}."
            ),
        )
    # --- Gate 5: Material Cohort Regression <= configured threshold ---
    comparison_row: Mapping[str, Any] = {}
    if evaluation_report and evaluation_report.comparison_vs_baseline:
        first_comparison = evaluation_report.comparison_vs_baseline[0]
        if isinstance(first_comparison, Mapping):
            comparison_row = first_comparison
        else:
            material_regression_data_missing = True
            excluded_regression_cohorts.append("baseline comparison row (malformed)")
    cohort_comparisons = comparison_row.get("cohort_wape_comparisons", [])
    cohort_regressions: list[tuple[str, float, float, float, int]] = []
    excluded_regression_cohorts: list[str] = []
    material_regression_data_missing = False
    if not isinstance(cohort_comparisons, list):
        cohort_comparisons = []
        excluded_regression_cohorts.append("cohort comparison records (malformed list)")
        material_regression_data_missing = True
    if minimum_cohort_products is not None:
        for cohort in cohort_comparisons:
            if not isinstance(cohort, Mapping):
                excluded_regression_cohorts.append("cohort record (not a mapping)")
                material_regression_data_missing = True
                continue
            dimension = cohort.get("dimension_name", "cohort")
            value = cohort.get("dimension_value", "unknown")
            label = "cohort=<invalid identity>"
            if isinstance(dimension, str) and dimension:
                if isinstance(value, str):
                    label = f"{dimension}={value}"
                elif (
                    not isinstance(value, bool)
                    and isinstance(value, (int, float))
                    and _finite_number(value) is not None
                ):
                    label = f"{dimension}={value}"
                else:
                    label = f"{dimension}=<invalid identity>"
            if (
                not isinstance(dimension, str)
                or not dimension
                or value is None
                or isinstance(value, bool)
                or not isinstance(value, (str, int, float))
                or (not isinstance(value, str) and _finite_number(value) is None)
            ):
                excluded_regression_cohorts.append(f"{label} (invalid cohort identity)")
                material_regression_data_missing = True
                continue
            count_fields = (
                cohort.get("product_count"),
                cohort.get("included_paired_products"),
                cohort.get("excluded_paired_products"),
            )
            if any(
                isinstance(count, bool) or not isinstance(count, int) or count < 0
                for count in count_fields
            ):
                excluded_regression_cohorts.append(f"{label} (invalid or missing cohort counts)")
                material_regression_data_missing = True
                continue
            product_count, included_count, excluded_count = count_fields
            exclusion_reasons = cohort.get("exclusion_reasons")
            if not isinstance(exclusion_reasons, Mapping):
                excluded_regression_cohorts.append(f"{label} (missing or invalid exclusion reasons)")
                material_regression_data_missing = True
                continue
            if any(
                not isinstance(reason, str)
                or not reason
                or isinstance(count, bool)
                or not isinstance(count, int)
                or count <= 0
                for reason, count in exclusion_reasons.items()
            ):
                excluded_regression_cohorts.append(f"{label} (invalid exclusion reason counts)")
                material_regression_data_missing = True
                continue
            if (
                product_count != included_count + excluded_count
                or sum(exclusion_reasons.values()) != excluded_count
            ):
                excluded_regression_cohorts.append(f"{label} (cohort counts and exclusion reasons do not reconcile)")
                material_regression_data_missing = True
                continue
            included_count = cohort.get("included_paired_products", 0)
            if included_count < minimum_cohort_products:
                details = exclusion_reasons
                reason = "below approved minimum"
                if details:
                    reason += f"; pair exclusions={details}"
                excluded_regression_cohorts.append(
                    f"{label} (paired n={included_count}, cohort n={product_count}: {reason})"
                )
                if product_count >= minimum_cohort_products:
                    material_regression_data_missing = True
                continue
            baseline_wape = cohort.get("baseline_pooled_wape")
            candidate_wape = cohort.get("target_pooled_wape")
            baseline_wape_value = _finite_number(baseline_wape)
            candidate_wape_value = _finite_number(candidate_wape)
            if (
                baseline_wape_value is None
                or candidate_wape_value is None
                or baseline_wape_value <= 0
                or candidate_wape_value < 0
            ):
                reason = "baseline or candidate WAPE unavailable/invalid"
                if baseline_wape_value == 0:
                    reason = "zero baseline WAPE"
                excluded_regression_cohorts.append(f"{label} (paired n={included_count}: {reason})")
                material_regression_data_missing = True
                continue
            regression_pct = (
                (candidate_wape_value - baseline_wape_value) / baseline_wape_value
            ) * 100.0
            if not math.isfinite(regression_pct):
                excluded_regression_cohorts.append(f"{label} (non-finite regression calculation)")
                material_regression_data_missing = True
                continue
            cohort_regressions.append(
                (label, baseline_wape, candidate_wape, regression_pct, included_count)
            )

    max_cohort_regression = max((row[3] for row in cohort_regressions), default=None)
    regression_details = "; ".join(
        f"{label} (n={count}, baseline WAPE={base:.17g}%, candidate WAPE={candidate:.17g}%, "
        f"regression={regression:.17g}%)"
        for label, base, candidate, regression, count in cohort_regressions
    ) or "none"
    regression_exclusions = "; ".join(excluded_regression_cohorts) or "none"
    global_exclusion_reasons = comparison_row.get("exclusion_reasons", {})

    if minimum_cohort_products is None:
        g5 = SingleGateResult(
            gate_name="Gate 5: Material Cohort Regression (<= 10%)",
            proposed_threshold=proposed_max_cohort_regression_pct,
            is_business_approved=business_approvals_granted,
            observed_value=None,
            status="INSUFFICIENT_EVIDENCE",
            explanation=(
                "Cohort materiality is undefined: the protocol requires a business-approved "
                "minimum product count. No cohort was classified as material. "
                f"Available cohort records={len(cohort_comparisons)}; global paired exclusions="
                f"{global_exclusion_reasons}."
            ),
            remediation_guidance="Set the approved minimum_cohort_products value before using cohort gates.",
        )
    elif max_cohort_regression is None:
        g5 = SingleGateResult(
            gate_name="Gate 5: Material Cohort Regression (<= 10%)",
            proposed_threshold=proposed_max_cohort_regression_pct,
            is_business_approved=business_approvals_granted,
            observed_value=max_cohort_regression,
            status="INSUFFICIENT_EVIDENCE",
            explanation=(
                f"Insufficient paired cohort WAPE evidence; threshold={proposed_max_cohort_regression_pct:.17g}%; "
                f"minimum paired products={minimum_cohort_products}; eligible={len(cohort_regressions)}; "
                f"excluded={len(excluded_regression_cohorts)} ({regression_exclusions}). "
                f"Global paired exclusions={global_exclusion_reasons}. "
                f"Measured cohorts: {regression_details}."
            ),
            remediation_guidance="Provide paired baseline and candidate WAPE for every material cohort.",
        )
    elif max_cohort_regression > proposed_max_cohort_regression_pct:
        g5 = SingleGateResult(
            gate_name="Gate 5: Material Cohort Regression (<= 10%)",
            proposed_threshold=proposed_max_cohort_regression_pct,
            is_business_approved=business_approvals_granted,
            observed_value=max_cohort_regression,
            status="FAIL",
            explanation=(
                f"Maximum relative cohort WAPE regression={max_cohort_regression:.17g}% "
                f"exceeds threshold={proposed_max_cohort_regression_pct:.17g}%; "
                f"eligible={len(cohort_regressions)}; excluded={len(excluded_regression_cohorts)} "
                f"({regression_exclusions}). Measured cohorts: {regression_details}."
            ),
            remediation_guidance="Retain the baseline or obtain explicit approval for the affected cohort trade-off.",
        )
    elif material_regression_data_missing:
        g5 = SingleGateResult(
            gate_name="Gate 5: Material Cohort Regression (<= 10%)",
            proposed_threshold=proposed_max_cohort_regression_pct,
            is_business_approved=business_approvals_granted,
            observed_value=max_cohort_regression,
            status="INSUFFICIENT_EVIDENCE",
            explanation=(
                f"Observed maximum regression={max_cohort_regression:.17g}% is within "
                f"threshold={proposed_max_cohort_regression_pct:.17g}%, but material cohort evidence is missing; "
                f"eligible={len(cohort_regressions)}; excluded={len(excluded_regression_cohorts)} "
                f"({regression_exclusions}). Measured cohorts: {regression_details}."
            ),
            remediation_guidance="Provide paired baseline and candidate WAPE for every material cohort.",
        )
    else:
        g5 = SingleGateResult(
            gate_name="Gate 5: Material Cohort Regression (<= 10%)",
            proposed_threshold=proposed_max_cohort_regression_pct,
            is_business_approved=business_approvals_granted,
            observed_value=max_cohort_regression,
            status="PASS",
            explanation=(
                f"Maximum relative cohort WAPE regression={max_cohort_regression:.17g}% "
                f"is within threshold={proposed_max_cohort_regression_pct:.17g}%; "
                f"eligible={len(cohort_regressions)}; excluded={len(excluded_regression_cohorts)} "
                f"({regression_exclusions}). Measured cohorts: {regression_details}."
            ),
        )

    # --- Gate 6: Asymmetric Inventory Loss Non-Increase ---
    baseline_loss_value = _finite_number(baseline_loss)
    target_loss_value = _finite_number(target_loss)
    if (
        baseline_loss_value is not None
        and target_loss_value is not None
        and baseline_loss_value >= 0.0
        and target_loss_value >= 0.0
    ):
        loss_diff = target_loss_value - baseline_loss_value
        if loss_diff <= 0.0:
            g6 = SingleGateResult(
                gate_name="Gate 6: Asymmetric Inventory Loss Non-Increase",
                proposed_threshold=0.0,
                is_business_approved=business_approvals_granted,
                observed_value=round(loss_diff, 4),
                status="PASS",
                explanation=f"Candidate inventory loss ({target_loss_value:.2f}) does not increase baseline loss ({baseline_loss_value:.2f}).",
            )
        else:
            g6 = SingleGateResult(
                gate_name="Gate 6: Asymmetric Inventory Loss Non-Increase",
                proposed_threshold=0.0,
                is_business_approved=business_approvals_granted,
                observed_value=round(loss_diff, 4),
                status="FAIL",
                explanation=f"Candidate inventory loss increased by {loss_diff:.2f} relative to baseline.",
                remediation_guidance="Evaluate trade-off between underage and overage penalties.",
            )
    else:
        # Check loss report directly if available
        g6 = SingleGateResult(
            gate_name="Gate 6: Asymmetric Inventory Loss Non-Increase",
            proposed_threshold=0.0,
            is_business_approved=business_approvals_granted,
            observed_value=None,
            status="INSUFFICIENT_EVIDENCE",
            explanation="Comparative asymmetric inventory loss values are unavailable or invalid.",
            remediation_guidance="Provide both baseline and candidate holdout inventory losses.",
        )

    # Overall Status Determination
    gates = [g1, g2, g3, g4, g5, g6]
    statuses = [g.status for g in gates]

    if "FAIL" in statuses:
        overall_status: GateStatus = "FAIL"
        engineering_passed = False
    elif "INSUFFICIENT_EVIDENCE" in statuses:
        overall_status = "INSUFFICIENT_EVIDENCE"
        engineering_passed = False
    else:
        overall_status = "PASS"
        engineering_passed = True

    # Production-ready requires engineering PASS *plus* business approvals granted
    is_production_ready = engineering_passed and business_approvals_granted

    if is_production_ready:
        rec = "Approved for pilot production deployment under active observability monitoring."
    elif engineering_passed and not business_approvals_granted:
        rec = (
            "Engineering thresholds satisfied, but business owner approvals for cost weights and "
            "deployment acceptance gates are pending. Production rollout must wait for sign-off."
        )
    elif overall_status == "FAIL":
        rec = "Candidate model failed one or more acceptance gates. Retain baseline Moving Average."
    else:
        rec = "Insufficient evidence to validate candidate superiority. Maintain fallback behavior."

    return IntegratedAcceptanceGatesReport(
        overall_status=overall_status,
        engineering_gates_passed=engineering_passed,
        business_approvals_complete=business_approvals_granted,
        is_production_ready=is_production_ready,
        recommendation=rec,
        gate_1_pooled_wape_improvement=g1,
        gate_2_bootstrap_confidence_interval=g2,
        gate_3_overall_bias=g3,
        gate_4_cohort_bias=g4,
        gate_5_cohort_regression=g5,
        gate_6_asymmetric_inventory_loss=g6,
        qualification_summary=qualification_report,
        evaluation_summary=evaluation_report,
        statistical_summary=statistical_report,
        loss_summary=loss_report,
        governance_notes=notes,
    )
