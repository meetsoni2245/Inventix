"""Comprehensive test suite for Acceptance Gates & Integrated Validation (Task 9 Phase F)."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from benchmarks.retail_acceptance_gates import (
    IntegratedAcceptanceGatesReport,
    SingleGateResult,
    evaluate_acceptance_gates,
)
from benchmarks.retail_evaluation_aggregator import (
    AggregateMetricBlock,
    LevelEvaluationSummary,
    MultiLevelEvaluationReport,
    OperationalMetricBlock,
)
from benchmarks.retail_statistical_validation import BootstrapConfidenceIntervalReport


def _make_mock_eval_report(
    wape_improvement: float = 8.5,
    overall_rel_bias: float = 2.1,
    cohort_rel_bias: float = 6.4,
    cohort_wape_comparisons: list[dict] | None = None,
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
        evaluated_product_count=5,
        accuracy=cohort_acc,
        operational=OperationalMetricBlock(
            total_evaluation_attempts=5,
            successful_runs=5,
            failed_runs=0,
        ),
    )

    report = MultiLevelEvaluationReport(
        total_products_evaluated=10,
        overall_pooled=[overall_sum],
        by_category=[cohort_sum],
        comparison_vs_baseline=[
            {
                "baseline_model": "moving_average",
                "baseline_pooled_wape": 20.5,
                "target_pooled_wape": 12.0,
                "wape_improvement_pct": wape_improvement,
                "cohort_wape_comparisons": cohort_wape_comparisons if cohort_wape_comparisons is not None else [
                    {
                        "dimension_name": "category",
                        "dimension_value": "dairy",
                        "product_count": 5,
                        "included_paired_products": 5,
                        "excluded_paired_products": 0,
                        "exclusion_reasons": {},
                        "baseline_pooled_wape": 20.0,
                        "target_pooled_wape": 12.0,
                    }
                ],
            }
        ],
    )
    report._bind_acceptance_precision(
        wape_improvement_pct=wape_improvement,
        overall_relative_bias_pct=overall_rel_bias,
        cohort_relative_bias_pct={
            ("category", "dairy"): cohort_rel_bias,
            ("demand_pattern", "standard"): cohort_rel_bias,
        },
    )
    return report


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
        ci_excludes_zero=(ci_lower is not None and ci_lower > 0.0),
        is_statistically_significant=(ci_lower is not None and ci_lower > 0.0),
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
        minimum_cohort_products=5,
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
        minimum_cohort_products=5,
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
        minimum_cohort_products=5,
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
        minimum_cohort_products=5,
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
        minimum_cohort_products=5,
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


def _gate5(report, *, minimum=3, threshold=10.0):
    return evaluate_acceptance_gates(
        evaluation_report=report,
        proposed_max_cohort_regression_pct=threshold,
        minimum_cohort_products=minimum,
    ).gate_5_cohort_regression


def _cohort(name, baseline=10.0, candidate=10.0, count=3, **updates):
    row = {
        "dimension_name": "category",
        "dimension_value": name,
        "product_count": count,
        "included_paired_products": count,
        "excluded_paired_products": 0,
        "exclusion_reasons": {},
        "baseline_pooled_wape": baseline,
        "target_pooled_wape": candidate,
    }
    row.update(updates)
    return row


def test_gate_5_candidate_cohort_wape_improvement_passes():
    result = _gate5(_make_mock_eval_report(cohort_wape_comparisons=[_cohort("improved", 20, 18)]))
    assert result.status == "PASS"
    assert result.observed_value == pytest.approx(-10.0)


def test_gate_5_regression_within_threshold_passes():
    result = _gate5(_make_mock_eval_report(cohort_wape_comparisons=[_cohort("within", 100, 110)]))
    assert result.status == "PASS"
    assert result.observed_value == pytest.approx(10.0)
    assert "threshold=10%" in result.explanation


def test_gate_5_regression_above_threshold_fails():
    result = _gate5(_make_mock_eval_report(cohort_wape_comparisons=[_cohort("regressed", 100, 110.01)]))
    assert result.status == "FAIL"
    assert result.observed_value > 10.0
    assert "regressed" in result.explanation


@pytest.mark.parametrize(
    ("baseline", "candidate", "expected_reason"),
    [(None, 12.0, "unavailable/invalid"), (10.0, None, "unavailable/invalid"), (0.0, 1.0, "zero baseline WAPE")],
)
def test_gate_5_missing_or_zero_wape_is_insufficient(baseline, candidate, expected_reason):
    result = _gate5(_make_mock_eval_report(
        cohort_wape_comparisons=[_cohort("missing", baseline, candidate)]
    ))
    assert result.status == "INSUFFICIENT_EVIDENCE"
    assert expected_reason in result.explanation


def test_gate_5_tiny_cohort_is_explicitly_excluded():
    result = _gate5(_make_mock_eval_report(
        cohort_wape_comparisons=[_cohort("tiny", 10, 30, count=2)]
    ), minimum=3)
    assert result.status == "INSUFFICIENT_EVIDENCE"
    assert "below approved minimum" in result.explanation
    assert "paired n=2" in result.explanation


def test_gate_5_multiple_cohorts_fail_if_any_material_cohort_regresses():
    result = _gate5(_make_mock_eval_report(cohort_wape_comparisons=[
        _cohort("improved", 10, 8),
        _cohort("regressed", 10, 12),
    ]))
    assert result.status == "FAIL"
    assert result.observed_value == pytest.approx(20.0)
    assert "improved" in result.explanation and "regressed" in result.explanation


def test_gate_5_unrounded_regression_controls_decision():
    # A display rounded to 10.00% would conceal that the raw value breaches 10%.
    result = _gate5(_make_mock_eval_report(
        cohort_wape_comparisons=[_cohort("precision", 100, 110.004)]
    ))
    assert result.status == "FAIL"
    assert result.observed_value == pytest.approx(10.004)
    assert "10.004" in result.explanation


def test_missing_cohort_materiality_configuration_is_not_a_pass():
    result = evaluate_acceptance_gates(
        evaluation_report=_make_mock_eval_report(),
    )
    assert result.gate_4_cohort_bias.status == "INSUFFICIENT_EVIDENCE"
    assert result.gate_5_cohort_regression.status == "INSUFFICIENT_EVIDENCE"
    assert "business-approved" in result.gate_4_cohort_bias.explanation
    assert "business-approved" in result.gate_5_cohort_regression.explanation


def test_gate_4_excludes_tiny_cohorts_transparently():
    result = evaluate_acceptance_gates(
        evaluation_report=_make_mock_eval_report(),
        minimum_cohort_products=6,
    ).gate_4_cohort_bias
    assert result.status == "INSUFFICIENT_EVIDENCE"
    assert "below minimum 6" in result.explanation


@pytest.mark.parametrize(
    ("product_count", "evaluated_product_count"),
    [(-1, 0), (3, -1), (2, 3)],
)
def test_gate_4_malformed_cohort_counts_cannot_be_excluded_as_tiny(
    product_count, evaluated_product_count
):
    report = _make_mock_eval_report()
    malformed = report.by_category[0].model_copy(update={
        "dimension_value": "malformed",
        "product_count": product_count,
        "evaluated_product_count": evaluated_product_count,
        "accuracy": report.by_category[0].accuracy.model_copy(
            update={"relative_bias_pct": 90.0}
        ),
    })
    report.by_category.append(malformed)

    result = evaluate_acceptance_gates(
        evaluation_report=report,
        minimum_cohort_products=3,
    ).gate_4_cohort_bias
    assert result.status == "INSUFFICIENT_EVIDENCE"
    assert "invalid product counts" in result.explanation
    assert "malformed" in result.explanation


def test_gate_4_boolean_counts_cannot_produce_pass_even_if_model_validation_is_bypassed():
    report = _make_mock_eval_report()
    boolean_summary = LevelEvaluationSummary.model_construct(
        dimension_name="category",
        dimension_value="boolean-counts",
        model_name="selected_champion",
        product_count=True,
        evaluated_product_count=True,
        accuracy=AggregateMetricBlock(relative_bias_pct=0.0),
    )
    report.by_category.append(boolean_summary)

    result = evaluate_acceptance_gates(
        evaluation_report=report,
        minimum_cohort_products=1,
    ).gate_4_cohort_bias
    assert result.status == "INSUFFICIENT_EVIDENCE"
    assert "invalid product counts" in result.explanation
    assert "boolean-counts" in result.explanation


def test_gate_4_valid_small_cohort_is_excluded_without_blocking_other_cohorts():
    report = _make_mock_eval_report()
    tiny = report.by_category[0].model_copy(update={
        "dimension_value": "tiny",
        "product_count": 2,
        "evaluated_product_count": 2,
        "accuracy": report.by_category[0].accuracy.model_copy(
            update={"relative_bias_pct": 90.0}
        ),
    })
    report.by_category.append(tiny)
    report._bind_acceptance_precision(
        wape_improvement_pct=8.5,
        overall_relative_bias_pct=2.1,
        cohort_relative_bias_pct={
            ("category", "dairy"): 6.4,
            ("demand_pattern", "standard"): 6.4,
        },
    )

    result = evaluate_acceptance_gates(
        evaluation_report=report,
        minimum_cohort_products=5,
    ).gate_4_cohort_bias
    assert result.status == "PASS"
    assert "included=1; excluded=1" in result.explanation
    assert "tiny" in result.explanation
    assert "below minimum 5" in result.explanation


def test_gate_4_nonfinite_observed_bias_is_insufficient():
    report = _make_mock_eval_report(cohort_rel_bias=float("nan"))
    result = evaluate_acceptance_gates(
        evaluation_report=report,
        minimum_cohort_products=5,
    ).gate_4_cohort_bias
    assert result.status == "INSUFFICIENT_EVIDENCE"
    assert "bias unavailable" in result.explanation


@pytest.mark.parametrize("bad_threshold", [float("nan"), float("inf"), float("-inf")])
@pytest.mark.parametrize(
    "threshold_name",
    ["proposed_max_cohort_bias_pct", "proposed_max_cohort_regression_pct"],
)
def test_cohort_gates_reject_nonfinite_thresholds(bad_threshold, threshold_name):
    with pytest.raises(ValueError, match=f"{threshold_name} must be a finite"):
        evaluate_acceptance_gates(**{threshold_name: bad_threshold})


@pytest.mark.parametrize(
    "metadata_update",
    [
        {"included_paired_products": 4, "excluded_paired_products": 0},
        {"included_paired_products": 4, "excluded_paired_products": 1,
         "exclusion_reasons": {"evaluation_failed": 2}},
        {"included_paired_products": 4, "excluded_paired_products": 1,
         "exclusion_reasons": None},
    ],
)
def test_gate_5_rejects_inconsistent_exclusion_metadata(metadata_update):
    cohort = _cohort("inconsistent", 10.0, 10.0, count=5, **metadata_update)
    result = _gate5(_make_mock_eval_report(cohort_wape_comparisons=[cohort]), minimum=3)
    assert result.status == "INSUFFICIENT_EVIDENCE"
    assert "inconsistent" in result.explanation


def test_gate_5_rejects_missing_exclusion_reasons():
    cohort = _cohort("missing_reasons", 10.0, 10.0, count=5,
                     included_paired_products=4, excluded_paired_products=1)
    del cohort["exclusion_reasons"]
    result = _gate5(_make_mock_eval_report(cohort_wape_comparisons=[cohort]), minimum=3)
    assert result.status == "INSUFFICIENT_EVIDENCE"
    assert "missing or invalid exclusion reasons" in result.explanation


@pytest.mark.parametrize(
    ("improvement", "expected"),
    [(4.999999, "FAIL"), (5.0, "PASS"), (5.000001, "PASS")],
)
def test_gate_1_uses_full_precision_at_threshold(improvement, expected):
    report = _make_mock_eval_report(wape_improvement=improvement)
    # Simulate a report producer binding exact evidence to its rounded public snapshot.
    report.comparison_vs_baseline[0]["wape_improvement_pct"] = round(improvement, 2)
    report._bind_acceptance_precision(
        wape_improvement_pct=improvement,
        overall_relative_bias_pct=2.1,
        cohort_relative_bias_pct={
            ("category", "dairy"): 6.4,
            ("demand_pattern", "standard"): 6.4,
        },
    )
    result = evaluate_acceptance_gates(evaluation_report=report).gate_1_pooled_wape_improvement
    assert result.status == expected


def test_gate_1_missing_or_nonfinite_exact_precision_fails_closed():
    for invalid in (None, float("nan"), float("inf"), float("-inf"), "5.1", True):
        report = _make_mock_eval_report()
        report._bind_acceptance_precision(
            wape_improvement_pct=invalid,
            overall_relative_bias_pct=2.1,
            cohort_relative_bias_pct={
                ("category", "dairy"): 6.4,
                ("demand_pattern", "standard"): 6.4,
            },
        )
        result = evaluate_acceptance_gates(evaluation_report=report).gate_1_pooled_wape_improvement
        assert result.status == "INSUFFICIENT_EVIDENCE"
        assert result.observed_value is None


@pytest.mark.parametrize(
    ("bias", "threshold", "expected"),
    [
        (4.999999, 5.0, "PASS"),
        (5.0, 5.0, "PASS"),
        (5.000001, 5.0, "FAIL"),
        (9.999999, 10.0, "PASS"),
        (10.0, 10.0, "PASS"),
        (10.000001, 10.0, "FAIL"),
    ],
)
def test_bias_gates_use_full_precision_at_threshold(bias, threshold, expected):
    report = _make_mock_eval_report(overall_rel_bias=bias, cohort_rel_bias=bias)
    result = evaluate_acceptance_gates(
        evaluation_report=report,
        proposed_max_overall_bias_pct=5.0,
        proposed_max_cohort_bias_pct=10.0,
        minimum_cohort_products=5,
    )
    if threshold == 5.0:
        assert result.gate_3_overall_bias.status == expected
    else:
        assert result.gate_4_cohort_bias.status == expected


@pytest.mark.parametrize("invalid", [float("nan"), float("inf"), float("-inf"), "5", True])
def test_overall_and_cohort_bias_malformed_precision_fails_closed(invalid):
    report = _make_mock_eval_report()
    report._bind_acceptance_precision(
        wape_improvement_pct=8.5,
        overall_relative_bias_pct=invalid,
        cohort_relative_bias_pct={
            ("category", "dairy"): invalid,
            ("demand_pattern", "standard"): invalid,
        },
    )
    result = evaluate_acceptance_gates(evaluation_report=report, minimum_cohort_products=5)
    assert result.gate_3_overall_bias.status == "INSUFFICIENT_EVIDENCE"
    assert result.gate_4_cohort_bias.status == "INSUFFICIENT_EVIDENCE"


@pytest.mark.parametrize(
    ("lower", "upper", "confidence"),
    [
        (float("nan"), 2.0, 95.0),
        (float("inf"), 2.0, 95.0),
        (float("-inf"), 2.0, 95.0),
        (None, 2.0, 95.0),
        (1.0, float("nan"), 95.0),
        (1.0, float("inf"), 95.0),
        (1.0, float("-inf"), 95.0),
        (1.0, None, 95.0),
        (2.0, 1.0, 95.0),
        (1.0, 2.0, float("nan")),
        (1.0, 2.0, float("inf")),
        (1.0, 2.0, float("-inf")),
        (1.0, 2.0, 90.0),
        (1.0, 2.0, "malformed"),
    ],
)
def test_gate_2_malformed_confidence_evidence_fails_closed(lower, upper, confidence):
    report = _make_mock_stat_report().model_copy(update={
        "ci_lower_bound": lower,
        "ci_upper_bound": upper,
        "confidence_level_pct": confidence,
    })
    result = evaluate_acceptance_gates(statistical_report=report).gate_2_bootstrap_confidence_interval
    assert result.status == "INSUFFICIENT_EVIDENCE"
    assert result.observed_value is None


@pytest.mark.parametrize("field_name", ["ci_lower_bound", "ci_upper_bound", "confidence_level_pct"])
def test_bootstrap_model_rejects_boolean_numeric_evidence(field_name):
    values = {
        "baseline_model": "moving_average",
        "candidate_model": "candidate",
        "number_of_paired_products": 5,
        "bootstrap_replicates_requested": 100,
        "bootstrap_replicates_valid": 100,
        "bootstrap_seed": 1,
        "is_ci_usable": True,
        "confidence_level_pct": 95.0,
        "ci_lower_bound": 1.0,
        "ci_upper_bound": 2.0,
        field_name: True,
    }
    with pytest.raises(ValidationError):
        BootstrapConfidenceIntervalReport(**values)


def test_bootstrap_model_rejects_malformed_numeric_string_and_boolean_flag():
    values = {
        "baseline_model": "moving_average",
        "candidate_model": "candidate",
        "number_of_paired_products": 5,
        "bootstrap_replicates_requested": 100,
        "bootstrap_replicates_valid": 100,
        "bootstrap_seed": 1,
        "is_ci_usable": True,
        "confidence_level_pct": 95.0,
        "ci_lower_bound": "not-a-number",
        "ci_upper_bound": 2.0,
    }
    with pytest.raises(ValidationError):
        BootstrapConfidenceIntervalReport(**values)
    values["ci_lower_bound"] = 1.0
    values["is_ci_usable"] = 1
    with pytest.raises(ValidationError, match="must be a boolean"):
        BootstrapConfidenceIntervalReport(**values)


@pytest.mark.parametrize(
    ("field_name", "bad_value"),
    [
        ("confidence_level_pct", "95"),
        ("ci_lower_bound", "1.0"),
        ("ci_upper_bound", "2.0"),
        ("valid_replicate_pct", "100"),
        ("bootstrap_replicates_requested", "2000"),
        ("bootstrap_replicates_valid", "2000"),
        ("zero_demand_replicates_skipped", "0"),
        ("number_of_paired_products", "20"),
        ("number_of_excluded_products", "0"),
        ("baseline_pooled_wape", "10.0"),
    ],
)
def test_bootstrap_report_rejects_numeric_strings_before_coercion(field_name, bad_value):
    values = _make_mock_stat_report().model_dump()
    values[field_name] = bad_value
    with pytest.raises(ValidationError):
        BootstrapConfidenceIntervalReport(**values)


@pytest.mark.parametrize(
    ("field_name", "bad_value"),
    [
        ("bootstrap_replicates_requested", True),
        ("bootstrap_replicates_valid", False),
        ("valid_replicate_pct", True),
        ("confidence_level_pct", float("nan")),
        ("ci_lower_bound", float("inf")),
        ("ci_upper_bound", float("-inf")),
    ],
)
def test_bootstrap_report_rejects_boolean_and_nonfinite_evidence(field_name, bad_value):
    values = _make_mock_stat_report().model_dump()
    values[field_name] = bad_value
    with pytest.raises(ValidationError):
        BootstrapConfidenceIntervalReport(**values)


def test_bootstrap_report_accepts_declared_numeric_types_and_gate_rejects_mutated_counts():
    values = _make_mock_stat_report().model_dump()
    values.update(
        confidence_level_pct=95,
        ci_lower_bound=1,
        ci_upper_bound=2.5,
        valid_replicate_pct=100,
        bootstrap_replicates_requested=2000,
        bootstrap_replicates_valid=2000,
    )
    valid = BootstrapConfidenceIntervalReport(**values)
    assert evaluate_acceptance_gates(statistical_report=valid).gate_2_bootstrap_confidence_interval.status == "PASS"

    malformed = valid.model_copy(update={
        "bootstrap_replicates_valid": 101,
        "zero_demand_replicates_skipped": -1,
        "valid_replicate_pct": 101.0,
    })
    result = evaluate_acceptance_gates(statistical_report=malformed).gate_2_bootstrap_confidence_interval
    assert result.status == "INSUFFICIENT_EVIDENCE"
    assert result.observed_value is None


def test_gate_thresholds_reject_nonfinite_and_boolean_configuration():
    for name in (
        "proposed_min_wape_improvement",
        "proposed_max_overall_bias_pct",
    ):
        for invalid in (float("nan"), float("inf"), float("-inf"), True, "5"):
            with pytest.raises(ValueError, match=f"{name} must be a finite"):
                evaluate_acceptance_gates(**{name: invalid})


def test_oversized_integer_threshold_raises_controlled_configuration_error():
    with pytest.raises(ValueError, match="proposed_min_wape_improvement must be a finite"):
        evaluate_acceptance_gates(proposed_min_wape_improvement=10**10000)


def test_oversized_integer_loss_fails_closed_without_overflow():
    result = evaluate_acceptance_gates(
        baseline_loss=10**10000,
        target_loss=1.0,
    ).gate_6_asymmetric_inventory_loss
    assert result.status == "INSUFFICIENT_EVIDENCE"
    assert result.observed_value is None


@pytest.mark.parametrize(
    "field_name",
    ["ci_lower_bound", "ci_upper_bound", "confidence_level_pct", "valid_replicate_pct"],
)
def test_oversized_integer_bootstrap_evidence_fails_closed(field_name):
    report = _make_mock_stat_report().model_copy(update={field_name: 10**10000})
    result = evaluate_acceptance_gates(statistical_report=report).gate_2_bootstrap_confidence_interval
    assert result.status == "INSUFFICIENT_EVIDENCE"
    assert result.observed_value is None


@pytest.mark.parametrize("evidence_kind", ["improvement", "overall_bias", "cohort_bias"])
def test_oversized_integer_precision_evidence_fails_closed(evidence_kind):
    report = _make_mock_eval_report()
    oversized = 10**10000
    report._bind_acceptance_precision(
        wape_improvement_pct=oversized if evidence_kind == "improvement" else 8.5,
        overall_relative_bias_pct=oversized if evidence_kind == "overall_bias" else 2.1,
        cohort_relative_bias_pct={
            ("category", "dairy"): oversized if evidence_kind == "cohort_bias" else 6.4,
            ("demand_pattern", "standard"): 6.4,
        },
    )
    result = evaluate_acceptance_gates(
        evaluation_report=report,
        minimum_cohort_products=5,
    )
    gate = {
        "improvement": result.gate_1_pooled_wape_improvement,
        "overall_bias": result.gate_3_overall_bias,
        "cohort_bias": result.gate_4_cohort_bias,
    }[evidence_kind]
    assert gate.status == "INSUFFICIENT_EVIDENCE"
    assert gate.observed_value is None


def test_oversized_cohort_wape_fails_closed_without_overflow():
    cohort = _cohort("huge", 10**10000, 1.0, count=5)
    result = _gate5(_make_mock_eval_report(cohort_wape_comparisons=[cohort]), minimum=3)
    assert result.status == "INSUFFICIENT_EVIDENCE"


def test_oversized_numeric_cohort_identity_fails_closed_without_formatting_overflow():
    cohort = _cohort(10**10000, 10.0, 9.0, count=5)
    result = _gate5(_make_mock_eval_report(cohort_wape_comparisons=[cohort]), minimum=3)
    assert result.status == "INSUFFICIENT_EVIDENCE"


def test_rounded_report_without_private_precision_is_insufficient():
    report = MultiLevelEvaluationReport(
        comparison_vs_baseline=[{"wape_improvement_pct": 99.0}],
        overall_pooled=[
            LevelEvaluationSummary(
                dimension_name="overall",
                dimension_value="all",
                model_name="candidate",
                accuracy=AggregateMetricBlock(relative_bias_pct=0.0),
            )
        ],
    )
    result = evaluate_acceptance_gates(evaluation_report=report)
    assert result.gate_1_pooled_wape_improvement.status == "INSUFFICIENT_EVIDENCE"
    assert result.gate_3_overall_bias.status == "INSUFFICIENT_EVIDENCE"
    assert "_acceptance_precision" not in report.model_dump()


def test_gate_6_malformed_losses_fail_closed_without_exception():
    for baseline, target in (
        (float("nan"), 1.0),
        (float("inf"), 1.0),
        (float("-inf"), 1.0),
        (1.0, float("nan")),
        (1.0, float("inf")),
        (1.0, float("-inf")),
        ("1", 0.0),
        (True, 0.0),
    ):
        result = evaluate_acceptance_gates(
            baseline_loss=baseline, target_loss=target
        ).gate_6_asymmetric_inventory_loss
        assert result.status == "INSUFFICIENT_EVIDENCE"


def test_gate_6_exact_boundary_semantics_remain_non_increase():
    equal = evaluate_acceptance_gates(baseline_loss=10.0, target_loss=10.0)
    above = evaluate_acceptance_gates(baseline_loss=10.0, target_loss=10.000001)
    assert equal.gate_6_asymmetric_inventory_loss.status == "PASS"
    assert above.gate_6_asymmetric_inventory_loss.status == "FAIL"
