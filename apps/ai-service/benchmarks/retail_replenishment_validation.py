"""Controlled arithmetic checks for replenishment calculations.

This benchmark validates deterministic mechanics only. It does not establish
retail accuracy, inventory freshness, or a service-level target.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass

from app.services.replenishment.service import calculate_replenishment_arithmetic
from benchmarks.retail_evidence_reporting import summarize_evidence_coverage


@dataclass(frozen=True)
class ArithmeticScenario:
    scenario_id: str
    daily_demand: float
    planning_horizon_days: int
    lead_time_days: int
    safety_stock_days: int
    current_available_stock: int | None
    expected_forecast_period_demand: float
    expected_gross_requirement: int
    expected_net_reorder_quantity: int | None


@dataclass(frozen=True)
class ArithmeticScenarioResult:
    scenario_id: str
    passed: bool
    actual_forecast_period_demand: float
    actual_gross_requirement: int
    actual_net_reorder_quantity: int | None


def controlled_arithmetic_scenarios() -> tuple[ArithmeticScenario, ...]:
    """Independent hand-calculated cases with synthetic, non-source identifiers."""
    return (
        ArithmeticScenario("scenario_exact_coverage", 2.0, 3, 2, 1, 12, 6.0, 12, 0),
        ArithmeticScenario("scenario_one_unit_deficit", 2.0, 3, 2, 1, 11, 6.0, 12, 1),
        ArithmeticScenario("scenario_zero_inventory", 2.0, 3, 2, 1, 0, 6.0, 12, 12),
        ArithmeticScenario("scenario_zero_demand", 0.0, 7, 3, 2, 0, 0.0, 0, 0),
        ArithmeticScenario("scenario_zero_lead_time", 1.2, 2, 0, 1, 0, 2.4, 5, 5),
        ArithmeticScenario("scenario_ceiling_boundary", 0.01, 1, 0, 0, 0, 0.01, 1, 1),
        ArithmeticScenario(
            "scenario_large_quantity", 1_000_000_000.0, 2, 1, 1,
            1_000_000_001, 2_000_000_000.0, 4_000_000_000, 2_999_999_999,
        ),
        # Gross demand remains measurable while a net order cannot be computed.
        ArithmeticScenario("scenario_unknown_inventory", 1.5, 2, 1, 1, None, 3.0, 7, None),
    )


def validate_replenishment_arithmetic() -> list[ArithmeticScenarioResult]:
    """Run controlled cases against the same arithmetic used by the service."""
    results: list[ArithmeticScenarioResult] = []
    for scenario in controlled_arithmetic_scenarios():
        actual = calculate_replenishment_arithmetic(
            daily_demand=scenario.daily_demand,
            planning_horizon_days=scenario.planning_horizon_days,
            lead_time_days=scenario.lead_time_days,
            safety_stock_days=scenario.safety_stock_days,
            current_available_stock=scenario.current_available_stock,
        )
        results.append(ArithmeticScenarioResult(
            scenario_id=scenario.scenario_id,
            passed=(
                actual.forecast_period_demand == scenario.expected_forecast_period_demand
                and actual.gross_requirement == scenario.expected_gross_requirement
                and actual.net_reorder_quantity == scenario.expected_net_reorder_quantity
            ),
            actual_forecast_period_demand=actual.forecast_period_demand,
            actual_gross_requirement=actual.gross_requirement,
            actual_net_reorder_quantity=actual.net_reorder_quantity,
        ))
    return results


def arithmetic_report() -> dict:
    """Return JSON-ready synthetic results; no product or organization IDs exist here."""
    scenarios = controlled_arithmetic_scenarios()
    results = validate_replenishment_arithmetic()
    passed_cases = sum(result.passed for result in results)
    failed_cases = sum(not result.passed for result in results)
    if passed_cases + failed_cases != len(scenarios):
        raise AssertionError("arithmetic validation cases do not reconcile")
    return {
        "synthetic_only": True,
        "report_scope": "controlled deterministic arithmetic; not stockout classification",
        "scenario_count": len(scenarios),
        "passed_count": passed_cases,
        "total_expected_dates": 0,
        "coverage": summarize_evidence_coverage(
            scenario_count=len(scenarios), date_records=[]
        ),
        "arithmetic_validation": {
            "expected_case_count": len(scenarios),
            "passed_case_count": passed_cases,
            "failed_case_count": failed_cases,
            "synthetic_inventory_position_cases": sum(
                scenario.current_available_stock is not None for scenario in scenarios
            ),
            "missing_inventory_position_cases": sum(
                scenario.current_available_stock is None for scenario in scenarios
            ),
            "snapshot_evidence_cases": 0,
            "snapshot_only_cases": 0,
        },
        "results": [asdict(result) for result in results],
    }


__all__ = [
    "ArithmeticScenario",
    "ArithmeticScenarioResult",
    "arithmetic_report",
    "controlled_arithmetic_scenarios",
    "validate_replenishment_arithmetic",
]
