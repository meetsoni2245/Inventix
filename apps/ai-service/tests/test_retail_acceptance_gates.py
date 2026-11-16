"""Comprehensive test suite for Acceptance Gates & Integrated Validation (Task 9 Phase F)."""

from __future__ import annotations

import pytest

from benchmarks.retail_acceptance_gates import (
    IntegratedAcceptanceGatesReport,
    SingleGateResult,
    evaluate_acceptance_gates,
)
from benchmarks.retail_evaluation_aggregator import (
    AggregateMetricBlock,
    LevelEvaluationSummary,
    MultiLevelEvaluationReport,
)
from benchmarks.retail_statistical_validation import BootstrapConfidenceIntervalReport


def _make_mock_eval_report(
    wape_improvement: float = 8.5,
    overall_rel_bias: float = 2.1,
    cohort_rel_bias: float = 6.4,
) -> MultiLevelEvaluationReport:
    """Helper to construct a mock MultiLevelEvaluationReport."""
    overall_acc = AggregateMetricBlock(
        total_observations=100,
        evaluated_observations=100,
        total_actual_demand=1000.0,
        total_predicted_demand=1021.0,
        mae=2.0,
        rmse=3.0,
        pooled_wape=12.0,
        signed_bias=21.0,
        absolute_bias=21.0,
        relative_bias_pct=overall_rel_bias,
    )
    overall_sum = LevelEvaluationSummary(
        dimension_name="overall",
        dimension_value="all_products",
        model_name="selected_champion",
        product_count=10,
        accuracy=overall_acc,
    )

    cohort_acc = AggregateMetricBlock(
        total_observations=50,
        evaluated_observations=50,
        total_actual_demand=500.0,
        total_predicted_demand=532.0,
        mae=2.5,
        rmse=3.5,
        pooled_wape=14.0,
        signed_bias=32.0,
        absolute_bias=32.0,
        relative_bias_pct=cohort_rel_bias,
    )
    cohort_sum = LevelEvaluationSummary(
        dimension_name="category",
        dimension_value="dairy",
        model_name="selected_champion",
        product_count=5,
        accuracy=cohort_acc,
    )

    return MultiLevelEvaluationReport(
        total_products_evaluated=10,
        overall_pooled=[overall_sum],
        by_category=[cohort_sum],
        comparison_vs_baseline=[
            {
                "baseline_model": "moving_average",
                "baseline_pooled_wape": 20.5,
                "target_pooled_wape": 12.0,
                "wape_improvement_pct": wape_improvement,
            }
        ],
    )


def _make_mock_stat_report(
    ci_lower: float = 2.5,
    ci_upper: float = 14.0,
    is_usable: bool = True,
    confidence_level_pct: float = 95.0,
) -> BootstrapConfidenceIntervalReport:
    """Helper to construct a mock BootstrapConfidenceIntervalReport."""
    return BootstrapConfidenceIntervalReport(
        baseline_model="moving_average",
        candidate_model="selected_champion",
        number_of_paired_products=20,
        bootstrap_replicates_requested=2000,
        bootstrap_replicates_valid=2000,
        zero_demand_replicates_skipped=0,
        valid_replicate_pct=100.0,
        is_ci_usable=is_usable,
        bootstrap_seed=7308,
        confidence_level_pct=confidence_level_pct,
        ci_lower_bound=ci_lower,
        ci_upper_bound=ci_upper,
        ci_excludes_zero=(ci_lower > 0.0),
        is_statistically_significant=(ci_lower > 0.0),
        statistical_conclusion="Significant improvement.",
    )


# 1. All engineering gates pass (with and without business approvals)
def test_all_gates_pass():
    eval_rep = _make_mock_eval_report(wape_improvement=8.5, overall_rel_bias=3.0, cohort_rel_bias=5.0)
    stat_rep = _make_mock_stat_report(ci_lower=2.1, ci_upper=15.0)

    # Without business approvals: engineering passes, but production-ready remains False
    rep_eng = evaluate_acceptance_gates(
        evaluation_report=eval_rep,
        statistical_report=stat_rep,
        baseline_loss=100.0,
        target_loss=90.0,
        business_approvals_granted=False,
    )
    assert rep_eng.overall_status == "PASS"
    assert rep_eng.engineering_gates_passed is True
    assert rep_eng.business_approvals_complete is False
    assert rep_eng.is_production_ready is False
    assert "pending" in rep_eng.recommendation

    # With business approvals: production-ready becomes True
    rep_prod = evaluate_acceptance_gates(
        evaluation_report=eval_rep,
        statistical_report=stat_rep,
        baseline_loss=100.0,
        target_loss=90.0,
        business_approvals_granted=True,
    )
    assert rep_prod.overall_status == "PASS"
    assert rep_prod.is_production_ready is True
    assert "Approved for pilot production deployment" in rep_prod.recommendation


# 2. Gate 1 failure: WAPE improvement below threshold (< 5%)
def test_gate_1_wape_improvement_failure():
    eval_rep = _make_mock_eval_report(wape_improvement=3.2)  # < 5.0%
    stat_rep = _make_mock_stat_report(ci_lower=1.0)
    rep = evaluate_acceptance_gates(
        evaluation_report=eval_rep,
        statistical_report=stat_rep,
        baseline_loss=100.0,
        target_loss=90.0,
    )
    assert rep.overall_status == "FAIL"
    assert rep.gate_1_pooled_wape_improvement.status == "FAIL"
    assert rep.engineering_gates_passed is False
    assert "below the required" in rep.gate_1_pooled_wape_improvement.explanation


# 3. Gate 2 failure: Bootstrap confidence interval includes zero
def test_gate_2_confidence_interval_includes_zero():
    eval_rep = _make_mock_eval_report(wape_improvement=6.0)
    stat_rep = _make_mock_stat_report(ci_lower=-1.5, ci_upper=12.0)  # spans zero!
    rep = evaluate_acceptance_gates(
        evaluation_report=eval_rep,
        statistical_report=stat_rep,
        baseline_loss=100.0,
        target_loss=90.0,
    )
    assert rep.overall_status == "FAIL"
    assert rep.gate_2_bootstrap_confidence_interval.status == "FAIL"
    assert "fails to exclude zero" in rep.gate_2_bootstrap_confidence_interval.explanation


@pytest.mark.parametrize(("confidence", "expected_status"), [
    (90.0, "INSUFFICIENT_EVIDENCE"),
    (95.0, "PASS"),
    (99.0, "INSUFFICIENT_EVIDENCE"),
])
def test_gate_2_requires_and_reports_its_approved_95_percent_level(confidence, expected_status):
    report = _make_mock_stat_report(
        ci_lower=1.0, ci_upper=2.0, confidence_level_pct=confidence,
    )
    result = evaluate_acceptance_gates(
        evaluation_report=_make_mock_eval_report(),
        statistical_report=report,
        baseline_loss=100.0,
        target_loss=90.0,
    ).gate_2_bootstrap_confidence_interval
    assert result.status == expected_status
    if confidence == 95.0:
        assert "95% CI" in result.explanation
    else:
        assert f"{confidence:g}%" in result.gate_name
        assert f"{confidence:g}% confidence interval" in result.explanation
        assert "required 95%" in result.explanation


# 4. Gate 3 failure: Overall bias exceeds 5%
def test_gate_3_overall_bias_failure():
    eval_rep = _make_mock_eval_report(overall_rel_bias=7.5)  # > 5.0%
    stat_rep = _make_mock_stat_report(ci_lower=1.0)
    rep = evaluate_acceptance_gates(
        evaluation_report=eval_rep,
        statistical_report=stat_rep,
        baseline_loss=100.0,
        target_loss=90.0,
    )
    assert rep.overall_status == "FAIL"
    assert rep.gate_3_overall_bias.status == "FAIL"
    assert "exceeds" in rep.gate_3_overall_bias.explanation


# 5. Gate 4 failure: Material cohort bias exceeds 10%
def test_gate_4_cohort_bias_failure():
    eval_rep = _make_mock_eval_report(cohort_rel_bias=14.2)  # > 10.0%
    stat_rep = _make_mock_stat_report(ci_lower=1.0)
    rep = evaluate_acceptance_gates(
        evaluation_report=eval_rep,
        statistical_report=stat_rep,
        baseline_loss=100.0,
        target_loss=90.0,
    )
    assert rep.overall_status == "FAIL"
    assert rep.gate_4_cohort_bias.status == "FAIL"
    assert "exceeds" in rep.gate_4_cohort_bias.explanation


# 6. Gate 6 failure: Asymmetric inventory loss increase
def test_gate_6_loss_increase_failure():
    eval_rep = _make_mock_eval_report()
    stat_rep = _make_mock_stat_report(ci_lower=1.0)
    # Target loss is higher than baseline loss (e.g. 110 > 100) -> regression!
    rep = evaluate_acceptance_gates(
        evaluation_report=eval_rep,
        statistical_report=stat_rep,
        baseline_loss=100.0,
        target_loss=115.0,
    )
    assert rep.overall_status == "FAIL"
    assert rep.gate_6_asymmetric_inventory_loss.status == "FAIL"
    assert "increased" in rep.gate_6_asymmetric_inventory_loss.explanation


# 7. Insufficient evidence handling (missing inputs)
def test_insufficient_evidence_missing_inputs():
    rep = evaluate_acceptance_gates()
    assert rep.overall_status == "INSUFFICIENT_EVIDENCE"
    assert rep.engineering_gates_passed is False
    assert rep.gate_1_pooled_wape_improvement.status == "INSUFFICIENT_EVIDENCE"
    assert rep.gate_2_bootstrap_confidence_interval.status == "INSUFFICIENT_EVIDENCE"
    assert rep.gate_3_overall_bias.status == "INSUFFICIENT_EVIDENCE"
    assert rep.gate_6_asymmetric_inventory_loss.status == "INSUFFICIENT_EVIDENCE"


# 8. Privacy protection check
def test_privacy_acceptance_report():
    eval_rep = _make_mock_eval_report()
    stat_rep = _make_mock_stat_report()
    rep = evaluate_acceptance_gates(evaluation_report=eval_rep, statistical_report=stat_rep)
    dump_str = str(rep.model_dump())

    # Ensure no tenant, database, or confidential keys appear
    assert "tenant" not in dump_str.lower()
    assert "SECRET" not in dump_str
