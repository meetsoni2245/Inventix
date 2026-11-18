from __future__ import annotations

from dataclasses import FrozenInstanceError
import json

import pytest

from benchmarks.retail_inventory_scenarios import (
    SyntheticMovement,
    build_synthetic_scenario,
    scenario_evidence_report,
)


def test_scenario_ground_truth_is_deterministic_and_independent_of_service_outputs():
    kwargs = {
        "scenario_id": "scenario_stockout_01",
        "latent_demand": [3, 4, 1],
        "opening_stock": 5,
        "movements": [
            SyntheticMovement("2026-01-02", "STOCK_OUT", 2),
            SyntheticMovement("2026-01-03", "RETURN", 5),
        ],
        "snapshot_day_offsets": [0, 1],
    }
    first = build_synthetic_scenario(**kwargs)
    second = build_synthetic_scenario(**kwargs)

    assert first == second
    assert [(day.latent_demand, day.gross_sales, day.unmet_demand) for day in first.daily_truth] == [
        (3, 3, 0), (4, 0, 4), (1, 1, 0),
    ]
    assert [day.availability for day in first.daily_truth] == [
        "available", "confirmed_stockout", "available",
    ]
    assert [day.ending_stock for day in first.daily_truth] == [2, 0, 4]
    assert [event.eventType for event in first.stock_events] == ["STOCK_OUT", "RETURN"]
    assert [snapshot.quantity for snapshot in first.inventory_snapshots] == [5, 2]
    assert all(day.gross_sales + day.unmet_demand == day.latent_demand for day in first.daily_truth)
    with pytest.raises(FrozenInstanceError):
        first.daily_truth = ()


def test_complete_zero_is_explicit_truth_while_incomplete_sales_remain_unknown():
    scenario = build_synthetic_scenario(
        scenario_id="scenario_feed_01",
        latent_demand=[0, 3, 2, 4],
        opening_stock=20,
        feed_completeness={1: "incomplete", 2: "unknown"},
    )

    zero_day, incomplete_day, unknown_day, positive_complete_day = scenario.daily_truth
    assert zero_day.observed_gross_sales == 0
    assert zero_day.demand_eligible is True
    assert incomplete_day.gross_sales == 3
    assert incomplete_day.observed_gross_sales is None
    assert incomplete_day.demand_eligible is False
    assert unknown_day.gross_sales == 2
    assert unknown_day.observed_gross_sales is None
    assert unknown_day.demand_eligible is False
    assert positive_complete_day.observed_gross_sales == 4
    assert positive_complete_day.demand_eligible is True

    # Zero sales do not create a transaction; incomplete/unknown totals are withheld.
    assert [sale.quantity for sale in scenario.sales_records] == [4]
    assert [day.business_date for day in scenario.daily_truth] == [
        "2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04",
    ]


def test_daily_truth_separates_available_partial_and_zero_stockout_days():
    scenario = build_synthetic_scenario(
        scenario_id="scenario_availability_01",
        latent_demand=[2, 5, 3],
        opening_stock=4,
        movements=[SyntheticMovement("2026-01-03", "STOCK_IN", 3)],
    )

    assert [day.availability for day in scenario.daily_truth] == [
        "available", "partial_availability", "available",
    ]
    assert [(day.gross_sales, day.unmet_demand) for day in scenario.daily_truth] == [
        (2, 0), (2, 3), (3, 0),
    ]


def test_snapshot_is_a_point_in_time_value_with_explicit_simulator_timing():
    scenario = build_synthetic_scenario(
        scenario_id="scenario_snapshot_01",
        latent_demand=[2, 3],
        opening_stock=6,
        movements=[SyntheticMovement("2026-01-02", "STOCK_IN", 4)],
        snapshot_day_offsets=[1],
    )

    snapshot = scenario.inventory_snapshots[0]
    assert snapshot.asOfDate == "2026-01-02T00:00:00Z"
    # Snapshot captures opening stock before the same-day synthetic movement.
    assert snapshot.quantity == scenario.daily_truth[1].available_stock_before_demand - 4
    assert scenario.daily_truth[1].available_stock_before_demand == 8


@pytest.mark.parametrize("bad_demand", [True, -1, 1.5])
def test_scenario_rejects_invalid_demand_quantities(bad_demand):
    with pytest.raises(ValueError, match="non-negative integer"):
        build_synthetic_scenario(
            scenario_id="scenario_invalid_01",
            latent_demand=[bad_demand],
            opening_stock=2,
        )


def test_scenario_rejects_stock_out_movement_larger_than_available_balance():
    with pytest.raises(ValueError, match="cannot exceed"):
        build_synthetic_scenario(
            scenario_id="scenario_invalid_02",
            latent_demand=[1],
            opening_stock=2,
            movements=[SyntheticMovement("2026-01-01", "STOCK_OUT", 3)],
        )


def test_scenario_identifiers_are_synthetic_and_service_inputs_use_only_aliases():
    with pytest.raises(ValueError, match="synthetic scenario_"):
        build_synthetic_scenario(
            scenario_id="real-product-uuid-123",
            latent_demand=[1],
            opening_stock=2,
        )
    with pytest.raises(ValueError, match="synthetic_product_"):
        build_synthetic_scenario(
            scenario_id="scenario_privacy_02",
            product_alias="synthetic_product_11111111-1111-1111-1111-111111111111",
            latent_demand=[1],
            opening_stock=2,
        )

    scenario = build_synthetic_scenario(
        scenario_id="scenario_privacy_01",
        latent_demand=[1],
        opening_stock=2,
        movements=[SyntheticMovement("2026-01-01", "STOCK_IN", 1)],
        snapshot_day_offsets=[0],
    )
    assert {sale["productId"] for sale in scenario.sales_mappings()} == {scenario.product_alias}
    assert {event.productId for event in scenario.stock_events} == {scenario.product_alias}
    assert {snapshot.productId for snapshot in scenario.inventory_snapshots} == {scenario.product_alias}
    assert scenario.product_alias.startswith("synthetic_product_")


def test_scenario_evidence_report_reconciles_reasons_and_separates_sales_quantities():
    scenario = build_synthetic_scenario(
        scenario_id="scenario_report_01",
        latent_demand=[2, 5, 1, 2, 3],
        opening_stock=4,
        movements=[SyntheticMovement("2026-01-04", "STOCK_IN", 5)],
        feed_completeness={3: "incomplete", 4: "unknown"},
        snapshot_day_offsets=[0, 2],
    )
    report = scenario_evidence_report([scenario])

    assert report["synthetic_only"] is True
    assert report["scenario_count"] == 1
    assert report["total_expected_dates"] == 5
    assert report["demand_scored_dates"] == 1
    assert report["demand_unscorable_dates"] == 2
    assert report["demand_excluded_dates"] == 2
    assert report["unscorable_reason_counts"] == {
        "incomplete_feed": 1,
        "unknown_completeness": 1,
    }
    assert report["excluded_reason_counts"] == {
        "censored_demand": 1,
        "partial_availability": 1,
    }
    assert report["observed_gross_sales_known_total"] == 4
    assert report["observed_gross_sales_unknown_dates"] == 2
    assert report["synthetic_true_gross_sales_total"] == 9
    assert report["latent_demand_total"] == 13
    assert report["actual_unmet_demand_total"] == 4
    coverage = report["coverage"]
    assert coverage["scored_dates"] + coverage["unscorable_dates"] + coverage["excluded_dates"] == 5
    assert coverage["inventory_evidence_dates"] == 3
    assert coverage["snapshot_evidence_dates"] == 2
    assert coverage["snapshot_only_dates"] == 2
    encoded = json.dumps(report, sort_keys=True)
    assert scenario.product_alias in encoded
    assert all(event.id not in encoded for event in scenario.stock_events)
    assert all(sale.id not in encoded for sale in scenario.sales_records)
