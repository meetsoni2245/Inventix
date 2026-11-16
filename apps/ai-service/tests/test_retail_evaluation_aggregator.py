"""Comprehensive test suite for Multi-Level Forecast Evaluation & Metrics Aggregation (Task 9 Phase C)."""

from __future__ import annotations

import math
from datetime import date, timedelta
from typing import Any

import pytest

from benchmarks.retail_backtest_engine import (
    HoldoutFoldResult,
    PartitionBoundaries,
    ProductBacktestResult,
)
from benchmarks.retail_evaluation_aggregator import (
    AggregateMetricBlock,
    LevelEvaluationSummary,
    MultiLevelEvaluationEngine,
    MultiLevelEvaluationReport,
    OperationalMetricBlock,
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
            validation_end_date="2022-07-13",
            mae=mae,
            rmse=rmse,
            wape=wape,
            bias=round(pred_demand - actual_demand, 4),
            total_horizon_observations=evaluated_obs + censored_obs,
            evaluated_observations=evaluated_obs,
            censored_observations_count=censored_obs,
            censoring_percentage=round((censored_obs / (evaluated_obs + censored_obs)) * 100.0, 2)
            if (evaluated_obs + censored_obs) > 0
            else 0.0,
            actual_demand_sum=actual_demand,
            predicted_demand_sum=pred_demand,
            absolute_error_sum=mae * evaluated_obs,
            squared_error_sum=(rmse ** 2) * evaluated_obs,
            evaluation_status="evaluated",
            predictions=[
                {
                    "date": (date(2022, 7, 7) + timedelta(days=i)).isoformat(),
                    "actual": actual_demand / evaluated_obs,
                    "predictedQuantityFloat": pred_demand / evaluated_obs,
                    "is_censored": False,
                }
                for i in range(evaluated_obs)
            ] if evaluated_obs else [],
        )
        # Always provide moving_average baseline for comparisons
        holdout_results["moving_average"] = HoldoutFoldResult(
            model_name="moving_average",
            horizon_days=horizon_days,
            forecast_origin="2022-07-06",
            validation_start_date="2022-07-07",
            validation_end_date="2022-07-13",
            mae=mae * 1.5,
            rmse=rmse * 1.5,
            wape=wape * 1.5,
            bias=round((pred_demand * 1.1) - actual_demand, 4),
            total_horizon_observations=evaluated_obs + censored_obs,
            evaluated_observations=evaluated_obs,
            censored_observations_count=censored_obs,
            censoring_percentage=0.0,
            actual_demand_sum=actual_demand,
            predicted_demand_sum=pred_demand * 1.1,
            absolute_error_sum=(mae * 1.5) * evaluated_obs,
            squared_error_sum=((rmse * 1.5) ** 2) * evaluated_obs,
            evaluation_status="evaluated",
            predictions=[
                {
                    "date": (date(2022, 7, 7) + timedelta(days=i)).isoformat(),
                    "actual": actual_demand / evaluated_obs,
                    "predictedQuantityFloat": (pred_demand * 1.1) / evaluated_obs,
                    "is_censored": False,
                }
                for i in range(evaluated_obs)
            ] if evaluated_obs else [],
        )
    else:
        holdout_results[selected_model] = HoldoutFoldResult(
            model_name=selected_model,
            horizon_days=horizon_days,
            forecast_origin="2022-07-06",
            validation_start_date="2022-07-07",
            validation_end_date="2022-07-13",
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
    assert comparison["exclusion_reasons"] == {"different_actual_demand_population": 1}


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
