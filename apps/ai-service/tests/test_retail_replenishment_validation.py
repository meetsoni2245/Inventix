from __future__ import annotations

import pytest

from app.services.replenishment.service import calculate_replenishment_arithmetic
from benchmarks.retail_replenishment_validation import (
    arithmetic_report,
    controlled_arithmetic_scenarios,
    validate_replenishment_arithmetic,
)


def test_controlled_arithmetic_cases_match_independent_expected_results() -> None:
    results = validate_replenishment_arithmetic()
    assert len(results) == len(controlled_arithmetic_scenarios())
    assert all(result.passed for result in results)


@pytest.mark.parametrize(
    ("daily", "horizon", "lead", "safety_days", "stock", "gross", "net"),
    [
        (2, 3, 2, 1, 12, 12, 0),       # exact coverage
        (2, 3, 2, 1, 11, 12, 1),       # one-unit deficit
        (2, 3, 2, 1, 0, 12, 12),        # verified synthetic zero inventory
        (0, 7, 3, 2, 0, 0, 0),
        (1.2, 2, 0, 1, 0, 5, 5),        # zero lead time
        (0.01, 1, 0, 0, 0, 1, 1),       # ceil boundary
        (1_000_000_000, 2, 1, 1, 1_000_000_001, 4_000_000_000, 2_999_999_999),
    ],
)
def test_hand_calculated_mechanics(
    daily: float, horizon: int, lead: int, safety_days: int,
    stock: int, gross: int, net: int,
) -> None:
    value = calculate_replenishment_arithmetic(
        daily_demand=daily,
        planning_horizon_days=horizon,
        lead_time_days=lead,
        safety_stock_days=safety_days,
        current_available_stock=stock,
    )
    assert value.gross_requirement == gross
    assert value.net_reorder_quantity == net
    assert value.net_reorder_quantity >= 0


def test_unknown_inventory_keeps_gross_demand_and_has_no_net_quantity() -> None:
    result = calculate_replenishment_arithmetic(
        daily_demand=1.5,
        planning_horizon_days=2,
        lead_time_days=1,
        safety_stock_days=1,
        current_available_stock=None,
    )
    assert result.forecast_period_demand == 3.0
    assert result.gross_requirement == 7
    assert result.net_reorder_quantity is None


def test_invalid_arithmetic_inputs_are_rejected() -> None:
    for quantity in (-1, float("nan"), float("inf")):
        with pytest.raises(ValueError):
            calculate_replenishment_arithmetic(
                daily_demand=quantity,
                planning_horizon_days=1,
                lead_time_days=0,
                safety_stock_days=0,
                current_available_stock=0,
            )
    with pytest.raises(ValueError):
        calculate_replenishment_arithmetic(
            daily_demand=1,
            planning_horizon_days=1,
            lead_time_days=0,
            safety_stock_days=0,
            current_available_stock=-1,
        )


def test_report_is_deterministic_and_synthetic_only() -> None:
    assert arithmetic_report() == arithmetic_report()
    report = arithmetic_report()
    assert report["synthetic_only"] is True
    assert report["scenario_count"] == report["arithmetic_validation"]["expected_case_count"]
    assert report["passed_count"] == report["arithmetic_validation"]["passed_case_count"]
    assert report["total_expected_dates"] == 0
    assert report["coverage"]["scored_dates"] == 0
    assert report["arithmetic_validation"]["passed_case_count"] == report["scenario_count"]
    assert report["arithmetic_validation"]["failed_case_count"] == 0
    assert report["arithmetic_validation"]["synthetic_inventory_position_cases"] == 7
    assert report["arithmetic_validation"]["missing_inventory_position_cases"] == 1
    assert report["arithmetic_validation"]["snapshot_evidence_cases"] == 0
