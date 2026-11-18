"""Comprehensive test suite for Multi-Level Forecast Evaluation & Metrics Aggregation (Task 9 Phase C)."""

from __future__ import annotations

import math
import copy
import gc
import json
import weakref
from datetime import date, timedelta
from typing import Any

import pytest
from pydantic import ValidationError

from benchmarks.retail_backtest_engine import (
    HoldoutFoldResult,
    PartitionBoundaries,
    ProductBacktestResult,
)
from benchmarks.retail_acceptance_gates import evaluate_acceptance_gates
from benchmarks.retail_evaluation_aggregator import (
    AggregateMetricBlock,
    LevelEvaluationSummary,
    MultiLevelEvaluationEngine,
    MultiLevelEvaluationReport,
    OperationalMetricBlock,
    _REPORT_IDENTITY_REGISTRY,
    _remove_report_identity,
    compute_aggregate_metric_block,
)


def _make_dummy_backtest_result(
    product_key: str,
    horizon_days: int = 7,
    actual_demand: float = 100.0,
    pred_demand: float = 110.0,
    mae: float = 2.0,
    rmse: float = 3.0,
    wape: float = 14.0,
    evaluated_obs: int = 7,
    censored_obs: int = 0,
    selected_model: str = "seasonal_naive",
    is_failed: bool = False,
    selection_status: str = "selected",
) -> ProductBacktestResult:
    """Create a mock ProductBacktestResult for deterministic metric testing."""
    total_obs = evaluated_obs + censored_obs
    validation_start = date(2022, 7, 7)
    validation_end = validation_start + timedelta(days=max(total_obs - 1, 0))

    def split_total(total: float, count: int) -> list[float]:
        if count <= 0:
            return []
        values = [total / count] * (count - 1)
        values.append(total - math.fsum(values))
        return values

    actual_values = split_total(actual_demand, evaluated_obs)
    prediction_values = split_total(pred_demand, evaluated_obs)

    def prediction_details(pred_total: float) -> list[dict[str, Any]]:
        values = split_total(pred_total, evaluated_obs)
        details = [
            {
                "date": (validation_start + timedelta(days=i)).isoformat(),
                "actual": actual_values[i],
                "predictedQuantityFloat": values[i],
                "is_censored": False,
            }
            for i in range(evaluated_obs)
        ]
        details.extend(
            {
                "date": (validation_start + timedelta(days=i)).isoformat(),
                "actual": 0.0,
                "predictedQuantityFloat": 0.0,
                "is_censored": True,
            }
            for i in range(evaluated_obs, total_obs)
        )
        return details

    boundaries = PartitionBoundaries(
        total_start_date="2022-01-01",
        total_end_date="2022-08-31",
        total_span_days=243,
        tuning_start_date="2022-01-01",
        tuning_end_date="2022-07-06",
        tuning_span_days=187,
        holdout_start_date="2022-07-07",
        holdout_end_date="2022-08-31",
        holdout_days=56,
        is_holdout_sealed=True,
    )

    holdout_results = {}
    if not is_failed:
        holdout_results[selected_model] = HoldoutFoldResult(
            model_name=selected_model,
            horizon_days=horizon_days,
            forecast_origin="2022-07-06",
            validation_start_date="2022-07-07",
            validation_end_date=validation_end.isoformat(),
            mae=mae,
            rmse=rmse,
            wape=wape,
            bias=round(pred_demand - actual_demand, 4),
            total_horizon_observations=total_obs,
            evaluated_observations=evaluated_obs,
            censored_observations_count=censored_obs,
            censoring_percentage=round((censored_obs / (evaluated_obs + censored_obs)) * 100.0, 2)
            if (evaluated_obs + censored_obs) > 0
            else 0.0,
            actual_demand_sum=math.fsum(actual_values),
            predicted_demand_sum=math.fsum(prediction_values),
            absolute_error_sum=mae * evaluated_obs,
            squared_error_sum=(rmse ** 2) * evaluated_obs,
            evaluation_status="evaluated",
            predictions=prediction_details(pred_demand),
        )
        # Always provide moving_average baseline for comparisons
        holdout_results["moving_average"] = HoldoutFoldResult(
            model_name="moving_average",
            horizon_days=horizon_days,
            forecast_origin="2022-07-06",
            validation_start_date="2022-07-07",
            validation_end_date=validation_end.isoformat(),
            mae=mae * 1.5,
            rmse=rmse * 1.5,
            wape=wape * 1.5,
            bias=round((pred_demand * 1.1) - actual_demand, 4),
            total_horizon_observations=total_obs,
            evaluated_observations=evaluated_obs,
            censored_observations_count=censored_obs,
            censoring_percentage=0.0,
            actual_demand_sum=math.fsum(actual_values),
            predicted_demand_sum=math.fsum(split_total(pred_demand * 1.1, evaluated_obs)),
            absolute_error_sum=(mae * 1.5) * evaluated_obs,
            squared_error_sum=((rmse * 1.5) ** 2) * evaluated_obs,
            evaluation_status="evaluated",
            predictions=prediction_details(pred_demand * 1.1),
        )
    else:
        holdout_results[selected_model] = HoldoutFoldResult(
            model_name=selected_model,
            horizon_days=horizon_days,
            forecast_origin="2022-07-06",
            validation_start_date="2022-07-07",
            validation_end_date=validation_end.isoformat(),
            total_horizon_observations=horizon_days,
            evaluated_observations=0,
            censored_observations_count=0,
            censoring_percentage=0.0,
            evaluation_status="failed",
            reason="Simulated execution failure.",
        )

    return ProductBacktestResult(
        product_key=product_key,
        horizon_days=horizon_days,
        boundaries=boundaries,
        selected_model=selected_model,
        selection_status=selection_status,
        fallback_model="moving_average",
        holdout_results=holdout_results,
    )


@pytest.mark.parametrize("count_field", ["product_count", "evaluated_product_count"])
@pytest.mark.parametrize("invalid_value", [True, 1.0, 1.5, "2"])
def test_level_summary_count_fields_require_strict_integers(count_field, invalid_value):
    values = {
        "dimension_name": "category",
        "dimension_value": "strict-counts",
        "model_name": "candidate",
        "product_count": 2,
        "evaluated_product_count": 2,
    }
    values[count_field] = invalid_value
    with pytest.raises(ValidationError):
        LevelEvaluationSummary(**values)


def test_level_summary_rejects_both_boolean_count_fields():
    with pytest.raises(ValidationError):
        LevelEvaluationSummary(
            dimension_name="category",
            dimension_value="boolean-counts",
            model_name="candidate",
            product_count=True,
            evaluated_product_count=True,
        )


def test_level_summary_accepts_legitimate_integer_counts():
    summary = LevelEvaluationSummary(
        dimension_name="category",
        dimension_value="valid-counts",
        model_name="candidate",
        product_count=3,
        evaluated_product_count=2,
    )
    assert summary.product_count == 3
    assert summary.evaluated_product_count == 2
    assert type(summary.product_count) is int
    assert type(summary.evaluated_product_count) is int


# 1. Mathematical formula unit tests on compute_aggregate_metric_block
def test_compute_aggregate_metric_block_formulas():
    actuals = [10.0, 20.0, 30.0, 40.0]
    predictions = [12.0, 18.0, 35.0, 38.0]
    # Abs errors: [2, 2, 5, 2] -> sum = 11.0, mean MAE = 11/4 = 2.75
    # Sq errors: [4, 4, 25, 4] -> sum = 37.0, RMSE = sqrt(37/4) = sqrt(9.25) ~= 3.0414
    # Actual sum = 100.0, Pred sum = 103.0
    # Pooled WAPE = (11.0 / 100.0) * 100 = 11.0%
    # Signed bias = 103.0 - 100.0 = +3.0
    # Absolute bias = 3.0
    # Relative bias = (3.0 / 100.0) * 100 = 3.0%

    res = compute_aggregate_metric_block(actuals, predictions, censored_count=1)
    assert res.total_observations == 5
    assert res.evaluated_observations == 4
    assert res.censored_observations_count == 1
    assert res.censoring_percentage == 20.0
    assert res.mae == 2.75
    assert res.rmse == round(math.sqrt(9.25), 4)
    assert res.pooled_wape == 11.0
    assert res.signed_bias == 3.0
    assert res.absolute_bias == 3.0
    assert res.relative_bias_pct == 3.0


# 2. Zero-actual-demand edge case: WAPE and relative bias must be None (undefined)
def test_compute_aggregate_metric_block_zero_actual_demand():
    actuals = [0.0, 0.0, 0.0]
    predictions = [2.0, 1.0, 3.0]
    res = compute_aggregate_metric_block(actuals, predictions)
    assert res.total_actual_demand == 0.0
    assert res.total_predicted_demand == 6.0
    assert res.mae == 2.0
    assert res.pooled_wape is None  # Undefined by policy!
    assert res.relative_bias_pct is None  # Undefined by policy!
    assert res.signed_bias == 6.0
    assert res.absolute_bias == 6.0


# 3. Empty group handling
def test_compute_aggregate_metric_block_empty():
    res = compute_aggregate_metric_block([], [])
    assert res.evaluated_observations == 0
    assert res.mae is None
    assert res.rmse is None
    assert res.pooled_wape is None


@pytest.mark.parametrize(
    ("actuals", "predictions", "censored_count"),
    [
        ([1.0], [], 0),
        ([float("nan")], [1.0], 0),
        ([1.0], [float("inf")], 0),
        ([-1.0], [0.0], 0),
        ([1.0], [-0.1], 0),
        ([True], [1.0], 0),
        ([], [], -1),
        ([], [], True),
        ([], [], 1.5),
    ],
)
def test_compute_aggregate_metric_block_rejects_invalid_inputs(actuals, predictions, censored_count):
    with pytest.raises(ValueError):
        compute_aggregate_metric_block(actuals, predictions, censored_count=censored_count)


@pytest.mark.parametrize(
    ("actuals", "predictions"),
    [
        ([0.0], [1e200]),  # Squared error overflow.
        ([1e308, 1e308], [1e308, 1e308]),  # Aggregate demand sum overflow.
        ([1e-300], [1e308]),  # Finite terms, but WAPE overflows.
    ],
)
def test_compute_aggregate_metric_block_rejects_overflow(actuals, predictions):
    with pytest.raises(ValueError, match="overflow|non-finite"):
        compute_aggregate_metric_block(actuals, predictions)


# 4. Multi-level aggregation across all 5 dimensions
def test_multi_level_aggregation_engine():
    engine = MultiLevelEvaluationEngine()

    # Product 1: Category A, Pattern: weekly_seasonal, Horizon 7
    p1 = _make_dummy_backtest_result("P001", horizon_days=7, actual_demand=100.0, pred_demand=105.0, mae=2.0, rmse=3.0)
    engine.add_result(p1, category="dairy", demand_pattern="weekly_seasonal")

    # Product 2: Category A, Pattern: weekly_seasonal, Horizon 14
    p2 = _make_dummy_backtest_result("P002", horizon_days=14, actual_demand=200.0, pred_demand=190.0, mae=4.0, rmse=5.0)
    engine.add_result(p2, category="dairy", demand_pattern="weekly_seasonal")

    # Product 3: Category B, Pattern: intermittent, Horizon 7
    p3 = _make_dummy_backtest_result("P003", horizon_days=7, actual_demand=50.0, pred_demand=60.0, mae=3.0, rmse=4.0)
    engine.add_result(p3, category="bakery", demand_pattern="intermittent")

    report: MultiLevelEvaluationReport = engine.evaluate_all_levels()

    assert report.total_products_evaluated == 3

    # Level 1: Overall pooled
    assert len(report.overall_pooled) == 1
    overall = report.overall_pooled[0]
    assert overall.dimension_name == "overall"
    assert overall.product_count == 3
    # Total actual = 100 + 200 + 50 = 350.0
    assert overall.accuracy.total_actual_demand == 350.0

    # Level 2: By Horizon (7 and 14 days)
    assert len(report.by_horizon) == 2
    h_dims = {h.dimension_value: h for h in report.by_horizon}
    assert "7_days" in h_dims
    assert "14_days" in h_dims
    assert h_dims["7_days"].product_count == 2
    assert h_dims["14_days"].product_count == 1

    # Level 3: By Category (dairy, bakery)
    assert len(report.by_category) == 2
    cat_dims = {c.dimension_value: c for c in report.by_category}
    assert "dairy" in cat_dims
    assert "bakery" in cat_dims
    assert cat_dims["dairy"].product_count == 2
    assert cat_dims["bakery"].product_count == 1

    # Level 4: By Demand Pattern (weekly_seasonal, intermittent)
    assert len(report.by_demand_pattern) == 2
    pat_dims = {p.dimension_value: p for p in report.by_demand_pattern}
    assert "weekly_seasonal" in pat_dims
    assert "intermittent" in pat_dims
    assert pat_dims["weekly_seasonal"].product_count == 2
    assert pat_dims["intermittent"].product_count == 1

    # Level 5: By Product (3 products)
    assert len(report.by_product) == 3


# 5. Non-averaging of WAPEs verification (Mathematical proof test)
def test_wape_never_averages_percentages():
    """Verify pooled WAPE is (sum_abs_err / sum_actual) and NOT the mean of individual WAPEs."""
    engine = MultiLevelEvaluationEngine()

    # Product A: High volume (1000 units), Error = 50 units -> WAPE_A = 5.0%
    pA = _make_dummy_backtest_result("PA", horizon_days=7, actual_demand=1000.0, mae=(50.0 / 7), evaluated_obs=7)
    engine.add_result(pA)

    # Product B: Low volume (10 units), Error = 5 units -> WAPE_B = 50.0%
    pB = _make_dummy_backtest_result("PB", horizon_days=7, actual_demand=10.0, mae=(5.0 / 7), evaluated_obs=7)
    engine.add_result(pB)

    report = engine.evaluate_all_levels()
    overall = report.overall_pooled[0]

    # Arithmetic average of WAPEs: (5.0 + 50.0) / 2 = 27.5%
    # True Pooled WAPE: Total Error = 55.0, Total Actual = 1010.0 -> (55 / 1010) * 100 = 5.45%
    arithmetic_mean_wape = 27.5
    pooled_wape = overall.accuracy.pooled_wape

    assert pooled_wape == 5.45
    assert pooled_wape != arithmetic_mean_wape
    assert abs(pooled_wape - 5.45) < 0.05


# 6. Operational metric tracking: failure frequency, fallback frequency, eligibility
def test_operational_metrics_tracking():
    engine = MultiLevelEvaluationEngine()

    # 2 successful runs with champion selected
    p1 = _make_dummy_backtest_result("P1", selected_model="seasonal_naive")
    p2 = _make_dummy_backtest_result("P2", selected_model="random_forest")

    # 1 run with failure
    p3 = _make_dummy_backtest_result("P3", selected_model="seasonal_naive", is_failed=True)

    # 1 run with insufficient evidence (fallback)
    p4 = _make_dummy_backtest_result("P4", selected_model="moving_average", selection_status="insufficient_evidence")

    engine.add_result(p1)
    engine.add_result(p2)
    engine.add_result(p3)
    engine.add_result(p4)

    report = engine.evaluate_all_levels()
    op = report.overall_pooled[0].operational

    assert op.total_evaluation_attempts == 4
    assert op.successful_runs == 3
    assert op.failed_runs == 1
    assert op.failure_rate_pct == 25.0
    assert op.success_rate_pct == 75.0
    assert op.insufficient_evidence_count == 1
    assert op.insufficient_evidence_rate_pct == 25.0


# 7. Privacy check: Aggregate report does not expose raw product identifiers
def test_privacy_aggregate_report_anonymization():
    engine = MultiLevelEvaluationEngine()
    p1 = _make_dummy_backtest_result("SECRET_TENANT_UUID_99999", horizon_days=7)
    engine.add_result(p1)

    report = engine.evaluate_all_levels(anonymize_product_keys=True)
    report_dump_str = str(report.model_dump())

    # Raw secret product key must be absent from anonymized aggregate report
    assert "SECRET_TENANT_UUID_99999" not in report_dump_str
    assert "product_cohort_0001" in report_dump_str


def test_selected_fallback_is_not_reported_as_champion():
    engine = MultiLevelEvaluationEngine()
    result = _make_dummy_backtest_result(
        "P_FALLBACK", selected_model="moving_average", selection_status="insufficient_evidence"
    )
    engine.add_result(result)
    operational = engine.evaluate_all_levels().overall_pooled[0].operational
    assert operational.champion_selected_count == 0
    assert operational.fallback_selected_count == 1


def test_missing_holdout_result_is_unattempted_not_a_failure():
    engine = MultiLevelEvaluationEngine()
    result = _make_dummy_backtest_result("P_NOT_RUN")
    result.holdout_results = {}
    engine.add_result(result)
    operational = engine.evaluate_all_levels().overall_pooled[0].operational
    assert operational.total_evaluation_attempts == 0
    assert operational.successful_runs == 0
    assert operational.failed_runs == 0


def test_pooled_aggregation_uses_exact_error_totals_not_rounded_metrics():
    engine = MultiLevelEvaluationEngine()
    result = _make_dummy_backtest_result("P_EXACT", actual_demand=100.0, pred_demand=110.0)
    result.holdout_results["seasonal_naive"].absolute_error_sum = 1.23456
    result.holdout_results["seasonal_naive"].squared_error_sum = 2.34567
    engine.add_result(result)
    accuracy = engine.evaluate_all_levels().overall_pooled[0].accuracy
    assert accuracy.total_absolute_error == 1.2346
    assert accuracy.total_squared_error == 2.3457
    assert accuracy.mae == round(1.23456 / 7, 4)


def test_baseline_comparison_excludes_different_actual_population():
    engine = MultiLevelEvaluationEngine()
    result = _make_dummy_backtest_result("P_DIFFERENT")
    result.holdout_results["seasonal_naive"].predictions[0]["actual"] += 1.0
    result.holdout_results["seasonal_naive"].predictions[1]["actual"] -= 1.0
    engine.add_result(result)
    comparison = engine.evaluate_all_levels().comparison_vs_baseline[0]
    assert comparison["included_paired_products"] == 0
    assert comparison["excluded_paired_products"] == 1
    assert comparison["exclusion_reasons"] == {"different_actual_or_censoring_population": 1}


def test_baseline_comparison_accepts_exact_matching_actual_population():
    engine = MultiLevelEvaluationEngine()
    engine.add_result(_make_dummy_backtest_result("P_EXACT_PAIR"))
    comparison = engine.evaluate_all_levels().comparison_vs_baseline[0]
    assert comparison["included_paired_products"] == 1
    assert comparison["excluded_paired_products"] == 0


@pytest.mark.parametrize("actual_demand,delta", [(100.0, 1e-5), (0.0001, 0.00005)])
def test_baseline_comparison_rejects_exact_actual_mismatches(actual_demand, delta):
    engine = MultiLevelEvaluationEngine()
    result = _make_dummy_backtest_result("P_ACTUAL_MISMATCH", actual_demand=actual_demand)
    candidate = result.holdout_results["seasonal_naive"]
    candidate.predictions[0]["actual"] += delta
    candidate.actual_demand_sum += delta
    engine.add_result(result)
    comparison = engine.evaluate_all_levels().comparison_vs_baseline[0]
    assert comparison["included_paired_products"] == 0
    assert comparison["exclusion_reasons"] == {"different_actual_or_censoring_population": 1}


def test_baseline_comparison_rejects_holdout_summary_total_mismatch():
    engine = MultiLevelEvaluationEngine()
    result = _make_dummy_backtest_result("P_TOTAL_MISMATCH")
    result.holdout_results["seasonal_naive"].actual_demand_sum += 1e-8
    engine.add_result(result)
    comparison = engine.evaluate_all_levels().comparison_vs_baseline[0]
    assert comparison["included_paired_products"] == 0
    assert comparison["exclusion_reasons"] == {"holdout_summary_actual_total_mismatch": 1}


@pytest.mark.parametrize(
    ("mutation", "expected_reason"),
    [
        ("invalid_validation_date", "holdout_validation_dates_invalid"),
        ("noncanonical_validation_date", "holdout_date_range_count_mismatch"),
        ("invalid_detail_date", "holdout_detail_date_invalid"),
        ("noncanonical_detail_date", "holdout_detail_date_invalid"),
    ],
)
def test_malformed_dates_exclude_pair_from_gate5_evidence(mutation, expected_reason):
    engine = MultiLevelEvaluationEngine()
    result = _make_dummy_backtest_result(f"P_DATE_{mutation}")
    candidate = result.holdout_results["seasonal_naive"]
    baseline = result.holdout_results["moving_average"]
    if mutation == "invalid_validation_date":
        candidate.validation_start_date = "2022-02-30"
        baseline.validation_start_date = "2022-02-30"
    elif mutation == "noncanonical_validation_date":
        candidate.validation_start_date = baseline.validation_start_date = "20220707"
        candidate.validation_end_date = baseline.validation_end_date = "20220713"
    elif mutation == "invalid_detail_date":
        candidate.predictions[0]["date"] = "2022-02-30"
    else:
        candidate.predictions[0]["date"] = "20220707"
    engine.add_result(result)

    report = engine.evaluate_all_levels()
    comparison = report.comparison_vs_baseline[0]
    assert comparison["included_paired_products"] == 0
    assert comparison["exclusion_reasons"] == {expected_reason: 1}
    gate5 = evaluate_acceptance_gates(
        evaluation_report=report,
        minimum_cohort_products=1,
    ).gate_5_cohort_regression
    assert gate5.status == "INSUFFICIENT_EVIDENCE"


@pytest.mark.parametrize(
    ("mutation", "expected_reason"),
    [
        ("missing_row", "holdout_detail_date_coverage_mismatch"),
        ("duplicate_date", "holdout_detail_duplicate_date"),
        ("incorrect_flag", "holdout_detail_evaluated_count_mismatch"),
        ("summary_censored_count", "holdout_detail_evaluated_count_mismatch"),
    ],
)
def test_baseline_comparison_rejects_inconsistent_censor_evidence(mutation, expected_reason):
    engine = MultiLevelEvaluationEngine()
    result = _make_dummy_backtest_result(
        "P_CENSOR_EVIDENCE", evaluated_obs=6, censored_obs=1
    )
    candidate = result.holdout_results["seasonal_naive"]
    if mutation == "missing_row":
        candidate.predictions.pop()
    elif mutation == "duplicate_date":
        candidate.predictions[-1]["date"] = candidate.predictions[0]["date"]
    elif mutation == "incorrect_flag":
        candidate.predictions[-1]["is_censored"] = False
    else:
        candidate.censored_observations_count = 0
        candidate.evaluated_observations += 1
    engine.add_result(result)
    comparison = engine.evaluate_all_levels().comparison_vs_baseline[0]
    assert comparison["included_paired_products"] == 0
    assert comparison["exclusion_reasons"] == {expected_reason: 1}


def test_baseline_comparison_rejects_date_level_censoring_mismatch():
    engine = MultiLevelEvaluationEngine()
    result = _make_dummy_backtest_result(
        "P_CENSOR_MISMATCH", actual_demand=0.0, pred_demand=0.0,
        evaluated_obs=6, censored_obs=1,
    )
    baseline = result.holdout_results["moving_average"]
    baseline.predictions[0]["is_censored"] = True
    baseline.predictions[-1]["is_censored"] = False
    engine.add_result(result)
    comparison = engine.evaluate_all_levels().comparison_vs_baseline[0]
    assert comparison["included_paired_products"] == 0
    assert comparison["exclusion_reasons"] == {"different_actual_or_censoring_population": 1}


def test_baseline_comparison_reports_unrounded_paired_cohort_wape():
    engine = MultiLevelEvaluationEngine()
    result = _make_dummy_backtest_result(
        "P_COHORT", actual_demand=100.0, mae=1.23456, rmse=2.0, wape=1.23456
    )
    engine.add_result(result, category="grocery", demand_pattern="steady")
    comparison = engine.evaluate_all_levels().comparison_vs_baseline[0]
    cohorts = comparison["cohort_wape_comparisons"]
    category = next(row for row in cohorts if row["dimension_name"] == "category")
    pattern = next(row for row in cohorts if row["dimension_name"] == "demand_pattern")
    horizon = next(row for row in cohorts if row["dimension_name"] == "horizon_days")

    assert category["included_paired_products"] == 1
    assert category["baseline_pooled_wape"] == pytest.approx(12.96288)
    assert category["target_pooled_wape"] == pytest.approx(8.64192)
    assert pattern["target_pooled_wape"] == category["target_pooled_wape"]
    assert horizon["dimension_value"] == 7
    assert category["exclusion_reasons"] == {}


@pytest.mark.parametrize(
    ("candidate_error", "expected_status", "expected_exact"),
    [
        (95.004, "FAIL", pytest.approx(4.996)),
        (95.0, "PASS", pytest.approx(5.0)),
        (94.999, "PASS", pytest.approx(5.001)),
    ],
)
def test_gate_1_uses_unrounded_pooled_wape_improvement(
    candidate_error, expected_status, expected_exact
):
    result = _make_dummy_backtest_result(
        "P_PRECISION", actual_demand=1000.0, pred_demand=1095.004,
        mae=candidate_error, rmse=2.0, wape=9.5004,
    )
    candidate = result.holdout_results["seasonal_naive"]
    candidate.predicted_demand_sum = 1000.0 + candidate_error
    candidate.absolute_error_sum = candidate_error
    candidate.squared_error_sum = candidate_error ** 2
    candidate.predictions[0]["predictedQuantityFloat"] = 1000.0 + candidate_error
    baseline = result.holdout_results["moving_average"]
    baseline.predicted_demand_sum = 1100.0
    baseline.absolute_error_sum = 100.0
    baseline.squared_error_sum = 10000.0
    baseline.predictions[0]["predictedQuantityFloat"] = 1100.0

    engine = MultiLevelEvaluationEngine()
    engine.add_result(result)
    report = engine.evaluate_all_levels()
    comparison = report.comparison_vs_baseline[0]
    assert comparison["wape_improvement_pct"] == 5.0
    assert report._get_acceptance_precision_value("wape_improvement_pct") == expected_exact
    assert "_acceptance_precision" not in report.model_dump()

    gates = evaluate_acceptance_gates(evaluation_report=report)
    assert gates.gate_1_pooled_wape_improvement.status == expected_status


def test_precision_evidence_follows_report_lifecycle_without_staleness():
    result = _make_dummy_backtest_result(
        "P_COPY_PRECISION", actual_demand=1000.0, pred_demand=1090.0,
        mae=90.0, rmse=2.0, wape=9.0,
    )
    engine = MultiLevelEvaluationEngine()
    engine.add_result(result)
    report = engine.evaluate_all_levels()
    assert evaluate_acceptance_gates(evaluation_report=report).gate_1_pooled_wape_improvement.status == "PASS"

    plain_copy = report.model_copy()
    assert plain_copy._get_acceptance_precision_value("wape_improvement_pct") is None
    assert evaluate_acceptance_gates(evaluation_report=plain_copy).gate_1_pooled_wape_improvement.status == "INSUFFICIENT_EVIDENCE"

    deep_model_copy = report.model_copy(deep=True)
    assert deep_model_copy._get_acceptance_precision_value("wape_improvement_pct") is None
    assert evaluate_acceptance_gates(evaluation_report=deep_model_copy).gate_1_pooled_wape_improvement.status == "INSUFFICIENT_EVIDENCE"

    stale_copy = report.model_copy(update={"comparison_vs_baseline": [{
        "baseline_model": "moving_average", "baseline_pooled_wape": 10.0,
        "target_pooled_wape": 9.5004, "wape_improvement_pct": 5.0,
    }]})
    assert stale_copy._get_acceptance_precision_value("wape_improvement_pct") is None
    assert evaluate_acceptance_gates(evaluation_report=stale_copy).gate_1_pooled_wape_improvement.status == "INSUFFICIENT_EVIDENCE"

    deep_updated_copy = report.model_copy(
        deep=True,
        update={"total_products_evaluated": report.total_products_evaluated + 1},
    )
    assert deep_updated_copy._get_acceptance_precision_value("wape_improvement_pct") is None
    assert evaluate_acceptance_gates(evaluation_report=deep_updated_copy).gate_1_pooled_wape_improvement.status == "INSUFFICIENT_EVIDENCE"

    report.comparison_vs_baseline[0]["wape_improvement_pct"] = 99.0
    assert report._get_acceptance_precision_value("wape_improvement_pct") is None
    assert evaluate_acceptance_gates(evaluation_report=report).gate_1_pooled_wape_improvement.status == "INSUFFICIENT_EVIDENCE"


def test_precision_evidence_is_independent_for_copies_and_not_serialized():
    result = _make_dummy_backtest_result(
        "P_COPY_PRECISION", actual_demand=1000.0, pred_demand=1090.0,
        mae=90.0, rmse=2.0, wape=9.0,
    )
    engine = MultiLevelEvaluationEngine()
    engine.add_result(result)
    report = engine.evaluate_all_levels()
    shallow = copy.copy(report)
    deep = copy.deepcopy(report)

    assert shallow._acceptance_identity != report._acceptance_identity
    assert deep._acceptance_identity != report._acceptance_identity
    assert shallow._get_acceptance_precision_value("wape_improvement_pct") is None
    assert deep._get_acceptance_precision_value("wape_improvement_pct") is None
    assert evaluate_acceptance_gates(evaluation_report=shallow).gate_1_pooled_wape_improvement.status == "INSUFFICIENT_EVIDENCE"
    assert evaluate_acceptance_gates(evaluation_report=deep).gate_1_pooled_wape_improvement.status == "INSUFFICIENT_EVIDENCE"

    shallow._bind_acceptance_precision(
        wape_improvement_pct=4.9,
        overall_relative_bias_pct=0.0,
        cohort_relative_bias_pct={},
    )
    assert evaluate_acceptance_gates(evaluation_report=shallow).gate_1_pooled_wape_improvement.status == "FAIL"
    assert evaluate_acceptance_gates(evaluation_report=report).gate_1_pooled_wape_improvement.status == "PASS"
    assert evaluate_acceptance_gates(evaluation_report=deep).gate_1_pooled_wape_improvement.status == "INSUFFICIENT_EVIDENCE"

    dumped = report.model_dump(mode="json")
    assert "_acceptance_precision" not in dumped
    assert "_acceptance_identity" not in dumped
    rebuilt = MultiLevelEvaluationReport.model_validate(json.loads(json.dumps(dumped)))
    assert evaluate_acceptance_gates(evaluation_report=rebuilt).gate_1_pooled_wape_improvement.status == "INSUFFICIENT_EVIDENCE"


def test_identical_display_values_keep_precision_evidence_report_local():
    reports = []
    for exact in (4.996, 5.004):
        result = _make_dummy_backtest_result(
            f"P_EXACT_{exact}", actual_demand=1000.0, pred_demand=1095.0,
            mae=1.0, rmse=2.0, wape=9.5,
        )
        engine = MultiLevelEvaluationEngine()
        engine.add_result(result)
        report = engine.evaluate_all_levels()
        report.comparison_vs_baseline[0]["wape_improvement_pct"] = 5.0
        report._bind_acceptance_precision(
            wape_improvement_pct=exact,
            overall_relative_bias_pct=0.0,
            cohort_relative_bias_pct={},
        )
        reports.append(report)

    assert reports[0].comparison_vs_baseline == reports[1].comparison_vs_baseline
    assert evaluate_acceptance_gates(evaluation_report=reports[0]).gate_1_pooled_wape_improvement.status == "FAIL"
    assert evaluate_acceptance_gates(evaluation_report=reports[1]).gate_1_pooled_wape_improvement.status == "PASS"


def test_precision_binding_cannot_be_transferred_to_identical_report_instance():
    first = MultiLevelEvaluationReport()
    first._bind_acceptance_precision(
        wape_improvement_pct=5.1,
        overall_relative_bias_pct=0.0,
        cohort_relative_bias_pct={},
    )
    second = MultiLevelEvaluationReport()
    assert first.model_dump(mode="json") == second.model_dump(mode="json")
    assert first._acceptance_identity != second._acceptance_identity

    # Reproduce a complete private-state transfer, including the identity token.
    second._acceptance_precision = first._acceptance_precision
    second._acceptance_precision_fingerprint = first._acceptance_precision_fingerprint
    second._acceptance_identity = first._acceptance_identity
    assert second._get_acceptance_precision_value("wape_improvement_pct") is None
    assert evaluate_acceptance_gates(evaluation_report=second).gate_1_pooled_wape_improvement.status == "INSUFFICIENT_EVIDENCE"
    assert evaluate_acceptance_gates(evaluation_report=first).gate_1_pooled_wape_improvement.status == "PASS"


def test_report_identity_registry_tracks_unique_live_instances_and_weakrefs():
    first = MultiLevelEvaluationReport()
    second = MultiLevelEvaluationReport()
    assert first._acceptance_identity != second._acceptance_identity
    assert _REPORT_IDENTITY_REGISTRY[first._acceptance_identity]() is first
    assert _REPORT_IDENTITY_REGISTRY[second._acceptance_identity]() is second

    first._bind_acceptance_precision(
        wape_improvement_pct=5.1,
        overall_relative_bias_pct=0.0,
        cohort_relative_bias_pct={},
    )
    assert evaluate_acceptance_gates(evaluation_report=first).gate_1_pooled_wape_improvement.status == "PASS"
    identity = first._acceptance_identity
    evidence = first._acceptance_precision
    fingerprint = first._acceptance_precision_fingerprint
    first_ref = weakref.ref(first)
    del first
    gc.collect()

    assert first_ref() is None
    assert identity not in _REPORT_IDENTITY_REGISTRY

    # Simulate stale registry state plus an object-ID reuse scenario without relying
    # on allocator behavior. The dead weakref must never authorize a new report.
    second_identity = second._acceptance_identity
    stale_reference = weakref.ref(second)
    _REPORT_IDENTITY_REGISTRY[identity] = first_ref
    second._acceptance_identity = identity
    second._acceptance_precision = evidence
    second._acceptance_precision_fingerprint = fingerprint
    assert second._get_acceptance_precision_value("wape_improvement_pct") is None
    assert evaluate_acceptance_gates(evaluation_report=second).gate_1_pooled_wape_improvement.status == "INSUFFICIENT_EVIDENCE"
    assert identity not in _REPORT_IDENTITY_REGISTRY
    assert stale_reference() is second
    second._acceptance_identity = second_identity
    second._acceptance_precision = None
    second._acceptance_precision_fingerprint = None


def test_registry_cleanup_does_not_remove_a_newer_entry():
    class Owner:
        pass

    old_owner = Owner()
    newer_owner = Owner()
    old_reference = weakref.ref(old_owner)
    newer_reference = weakref.ref(newer_owner)
    identity = "controlled-cleanup-race-test"
    _REPORT_IDENTITY_REGISTRY[identity] = newer_reference
    try:
        _remove_report_identity(identity, old_reference)
        assert _REPORT_IDENTITY_REGISTRY[identity] is newer_reference
    finally:
        if _REPORT_IDENTITY_REGISTRY.get(identity) is newer_reference:
            del _REPORT_IDENTITY_REGISTRY[identity]


@pytest.mark.parametrize(
    ("prediction_total", "expected_overall", "expected_cohort"),
    [
        (1050.04, "FAIL", "PASS"),
        (1050.0, "PASS", "PASS"),
        (1100.01, "FAIL", "FAIL"),
    ],
)
def test_bias_gates_use_unrounded_aggregates(
    prediction_total, expected_overall, expected_cohort
):
    result = _make_dummy_backtest_result(
        "P_BIAS_PRECISION", actual_demand=1000.0, pred_demand=prediction_total,
        mae=1.0, rmse=2.0, wape=1.0,
    )
    result.holdout_results["seasonal_naive"].predicted_demand_sum = prediction_total
    result.holdout_results["moving_average"].predicted_demand_sum = prediction_total
    engine = MultiLevelEvaluationEngine()
    engine.add_result(result, category="grocery", demand_pattern="steady")
    report = engine.evaluate_all_levels()

    gates = evaluate_acceptance_gates(
        evaluation_report=report,
        proposed_max_overall_bias_pct=5.0,
        proposed_max_cohort_bias_pct=10.0,
        minimum_cohort_products=1,
    )
    assert gates.gate_3_overall_bias.status == expected_overall
    assert gates.gate_4_cohort_bias.status == expected_cohort


@pytest.mark.parametrize("duplicate_kind", ["identical", "horizon", "period"])
def test_engine_rejects_duplicate_product_results(duplicate_kind):
    engine = MultiLevelEvaluationEngine()
    first = _make_dummy_backtest_result("P_DUPLICATE")
    engine.add_result(first)
    if duplicate_kind == "identical":
        duplicate = first
    elif duplicate_kind == "horizon":
        duplicate = first.model_copy(update={"horizon_days": 14})
    else:
        duplicate_boundaries = first.boundaries.model_copy(update={
            "tuning_end_date": "2022-07-05",
            "holdout_start_date": "2022-07-06",
        })
        duplicate = first.model_copy(update={"boundaries": duplicate_boundaries})
    with pytest.raises(ValueError, match="Duplicate product result"):
        engine.add_result(duplicate)
