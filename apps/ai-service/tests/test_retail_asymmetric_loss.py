"""Comprehensive test suite for Stockout-Aware Evaluation & Asymmetric Inventory Loss Scoring (Task 9 Phase E)."""

from __future__ import annotations

import math
import pytest

from benchmarks.retail_asymmetric_loss import (
    AsymmetricCostConfig,
    AsymmetricLossEvaluator,
    AsymmetricLossMetricBlock,
    AsymmetricLossReport,
    ScoredObservationItem,
    compute_asymmetric_loss_metric_block,
    score_single_observation,
)


# 1. Underforecast penalty test
def test_underforecast_penalty():
    # Actual = 100, Forecast = 80 -> Underforecast = 20, Overforecast = 0
    # Cost: under=3.0, over=1.0 -> Loss = 20 * 3.0 = 60.0
    config = AsymmetricCostConfig(underforecast_cost=3.0, overforecast_cost=1.0)
    item = score_single_observation(100.0, 80.0, cost_config=config)

    assert item.underforecast_units == 20.0
    assert item.overforecast_units == 0.0
    assert item.inventory_loss == 60.0
    assert item.is_censored is False


# 2. Overforecast penalty test
def test_overforecast_penalty():
    # Actual = 50, Forecast = 70 -> Underforecast = 0, Overforecast = 20
    # Cost: under=2.0, over=1.5 -> Loss = 20 * 1.5 = 30.0
    config = AsymmetricCostConfig(underforecast_cost=2.0, overforecast_cost=1.5)
    item = score_single_observation(50.0, 70.0, cost_config=config)

    assert item.underforecast_units == 0.0
    assert item.overforecast_units == 20.0
    assert item.inventory_loss == 30.0


# 3. Symmetric vs Asymmetric cost configurations
def test_symmetric_and_asymmetric_loss():
    obs = [
        score_single_observation(100.0, 80.0),  # Under: 20
        score_single_observation(80.0, 100.0),  # Over: 20
    ]
    # Symmetric: under=1.0, over=1.0 -> Loss = 20*1 + 20*1 = 40.0
    sym_config = AsymmetricCostConfig(underforecast_cost=1.0, overforecast_cost=1.0)
    sym_block = compute_asymmetric_loss_metric_block(obs, cost_config=sym_config)
    # Re-score with symmetric
    obs_sym = [
        score_single_observation(100.0, 80.0, cost_config=sym_config),
        score_single_observation(80.0, 100.0, cost_config=sym_config),
    ]
    sym_block = compute_asymmetric_loss_metric_block(obs_sym, cost_config=sym_config)
    assert sym_block.total_inventory_loss == 40.0

    # Asymmetric: under=4.0, over=1.0 -> Loss = 20*4 + 20*1 = 100.0
    asym_config = AsymmetricCostConfig(underforecast_cost=4.0, overforecast_cost=1.0)
    obs_asym = [
        score_single_observation(100.0, 80.0, cost_config=asym_config),
        score_single_observation(80.0, 100.0, cost_config=asym_config),
    ]
    asym_block = compute_asymmetric_loss_metric_block(obs_asym, cost_config=asym_config)
    assert asym_block.total_inventory_loss == 100.0


# 4. Zero cost weights and negative weight rejection
def test_zero_and_negative_cost_weights():
    zero_config = AsymmetricCostConfig(underforecast_cost=0.0, overforecast_cost=0.0)
    item = score_single_observation(100.0, 50.0, cost_config=zero_config)
    assert item.inventory_loss == 0.0

    # Negative costs are forbidden
    with pytest.raises(ValueError):
        AsymmetricCostConfig(underforecast_cost=-1.0, overforecast_cost=1.0)

    with pytest.raises(ValueError):
        AsymmetricCostConfig(underforecast_cost=1.0, overforecast_cost=-0.5)


# 5. Non-finite values handling
def test_non_finite_values_rejection():
    with pytest.raises(ValueError, match="finite, non-negative"):
        score_single_observation(float("nan"), 50.0)

    with pytest.raises(ValueError, match="finite, non-negative"):
        score_single_observation(50.0, float("inf"))

    with pytest.raises(ValueError, match="finite, non-negative"):
        score_single_observation(-10.0, 50.0)


# 6. Stockout-censored observations and partial availability
def test_stockout_censoring_and_partial_availability():
    obs = [
        score_single_observation(100.0, 95.0, availability_status="available"),
        score_single_observation(0.0, 20.0, availability_status="confirmed_stockout"),
        score_single_observation(15.0, 25.0, availability_status="partial_availability"),
        score_single_observation(50.0, 48.0, availability_status="unknown"),
        score_single_observation(30.0, 30.0, is_incomplete=True),
    ]

    # Exclude censored from loss (default)
    block = compute_asymmetric_loss_metric_block(obs, exclude_censored_from_loss=True)
    assert block.total_observations == 5
    assert block.confirmed_stockout_count == 1
    assert block.partial_availability_count == 1
    assert block.unknown_availability_count == 1
    assert block.incomplete_observation_count == 1
    assert block.total_censored_count == 3  # stockout, partial, incomplete
    assert block.evaluated_observations == 2  # available + unknown
    assert block.censoring_percentage == 60.0


# 7. Zero actual demand and normalized loss
def test_zero_actual_demand_normalization():
    obs = [
        score_single_observation(0.0, 10.0),
        score_single_observation(0.0, 20.0),
    ]
    block = compute_asymmetric_loss_metric_block(obs)
    assert block.total_actual_demand == 0.0
    assert block.total_overforecast_units == 30.0
    assert block.normalized_loss_per_actual_unit is None  # Undefined when actual is 0
    assert block.normalized_loss_per_observation == 15.0  # (30.0 * 1.0) / 2 = 15.0


def test_asymmetric_loss_rejects_non_finite_cost_weights():
    with pytest.raises(Exception):
        AsymmetricCostConfig(underforecast_cost=float("inf"))
    config = AsymmetricCostConfig()
    config = config.model_copy(update={"overforecast_cost": float("inf")})
    with pytest.raises(ValueError, match="finite and non-negative"):
        score_single_observation(1.0, 1.0, cost_config=config)


def test_asymmetric_loss_aggregates_unrounded_observation_values():
    observations = [
        score_single_observation(0.00003, 0.0),
        score_single_observation(0.00003, 0.0),
    ]
    assert observations[0].inventory_loss == pytest.approx(0.00006)
    block = compute_asymmetric_loss_metric_block(observations)
    # Raw losses sum to 0.00012, rounded once to the public four-decimal report.
    # Rounding each row first would produce 0.0002 instead.
    assert block.total_inventory_loss == 0.0001
    assert block.total_underforecast_units == 0.0001


# 8. Empty cohorts handling
def test_empty_cohort_handling():
    block = compute_asymmetric_loss_metric_block([])
    assert block.total_observations == 0
    assert block.evaluated_observations == 0
    assert block.total_inventory_loss == 0.0
    assert block.normalized_loss_per_observation is None


# 9. Multi-level aggregation across dimensions
def test_asymmetric_loss_evaluator_multi_level():
    evaluator = AsymmetricLossEvaluator()

    # Product 1: dairy, weekly_seasonal, 7 days
    obs_p1 = [
        score_single_observation(100.0, 90.0),  # under 10 -> loss = 20
        score_single_observation(80.0, 85.0),   # over 5   -> loss = 5
    ]
    evaluator.add_product_holdout_series("P1", obs_p1, category="dairy", demand_pattern="weekly_seasonal", horizon_days=7)

    # Product 2: bakery, intermittent, 14 days
    obs_p2 = [
        score_single_observation(50.0, 60.0),   # over 10 -> loss = 10
    ]
    evaluator.add_product_holdout_series("P2", obs_p2, category="bakery", demand_pattern="intermittent", horizon_days=14)

    report: AsymmetricLossReport = evaluator.evaluate_all_levels()

    assert report.total_products == 2

    # Overall: 3 observations, total loss = 20 + 5 + 10 = 35.0
    assert len(report.overall_pooled) == 1
    assert report.overall_pooled[0].loss_metrics.total_inventory_loss == 35.0

    # Horizon: 7 days and 14 days
    assert len(report.by_horizon) == 2

    # Category: dairy and bakery
    assert len(report.by_category) == 2

    # Demand Pattern: weekly_seasonal and intermittent
    assert len(report.by_demand_pattern) == 2

    # Product: 2 anonymized cohorts
    assert len(report.by_product) == 2


# 10. Privacy protection check
def test_privacy_protection_asymmetric_report():
    evaluator = AsymmetricLossEvaluator()
    obs = [score_single_observation(100.0, 90.0)]
    evaluator.add_product_holdout_series("SECRET_ORGANIZATION_UUID_9999", obs)

    rep = evaluator.evaluate_all_levels(anonymize_product_keys=True)
    rep_str = str(rep.model_dump())

    assert "SECRET_ORGANIZATION_UUID_9999" not in rep_str
    assert "product_cohort_0001" in rep_str
