from __future__ import annotations

import json

from app.services.replenishment import generate_replenishment_plan
from benchmarks.retail_inventory_scenarios import (
    build_synthetic_scenario,
    scenario_evidence_report,
)
from benchmarks.retail_replenishment_validation import arithmetic_report
from benchmarks.retail_stockout_validation import evaluate_stockout_scenarios


def test_task11e_cross_phase_reports_reconcile_without_merging_targets():
    scenario_args = {
        "scenario_id": "scenario_integrated_01",
        "latent_demand": [2, 0, 3, 4],
        "opening_stock": 7,
        "start_date": "2026-02-01",
    }
    first = build_synthetic_scenario(**scenario_args)
    second = build_synthetic_scenario(**scenario_args)
    assert first == second
    assert all(day.gross_sales + day.unmet_demand == day.latent_demand for day in first.daily_truth)

    scenario_report = scenario_evidence_report([first])
    stockout_report = evaluate_stockout_scenarios([first])
    demand_coverage = scenario_report["coverage"]
    classification_coverage = stockout_report.evidence_coverage

    assert scenario_report["synthetic_only"] is True
    assert stockout_report.synthetic_only is True
    assert scenario_report["scenario_count"] == stockout_report.scenario_count == 1
    assert scenario_report["total_expected_dates"] == stockout_report.ground_truth_dates == 4
    assert (
        demand_coverage["scored_dates"],
        demand_coverage["unscorable_dates"],
        demand_coverage["excluded_dates"],
    ) == (3, 0, 1)
    assert (
        classification_coverage["scored_dates"],
        classification_coverage["unscorable_dates"],
        classification_coverage["excluded_dates"],
    ) == (3, 0, 1)
    assert demand_coverage["scored_dates"] + demand_coverage["unscorable_dates"] + demand_coverage["excluded_dates"] == 4
    assert classification_coverage["scored_dates"] + classification_coverage["unscorable_dates"] + classification_coverage["excluded_dates"] == 4
    assert stockout_report.true_negative == 3
    assert stockout_report.true_positive + stockout_report.false_positive + stockout_report.true_negative + stockout_report.false_negative == stockout_report.scored_dates

    # Independent truth quantities and observed feed totals retain separate meanings.
    assert scenario_report["observed_gross_sales_known_total"] == 7
    assert scenario_report["synthetic_true_gross_sales_total"] == 7
    assert scenario_report["latent_demand_total"] == 9
    assert scenario_report["actual_unmet_demand_total"] == 2
    assert sum(day.actual_unmet_demand for day in stockout_report.scenarios[0].daily_results) == 2
    assert all(day.observed_gross_sales == day.synthetic_true_gross_sales for day in stockout_report.scenarios[0].daily_results)

    serialized = json.dumps({"scenario": scenario_report, "stockout": stockout_report.to_dict()})
    assert first.product_alias in serialized
    assert all(event.id not in serialized for event in first.stock_events)
    assert all(sale.id not in serialized for sale in first.sales_records)

    # Recorded sales have no completeness evidence, so no calendar demand estimate is emitted.
    replenishment = generate_replenishment_plan(first.sales_mappings())
    recommendation = replenishment.recommendations[0]
    assert recommendation.urgency == "insufficient_data"
    assert recommendation.recommendedQuantity == 0
    assert recommendation.forecastPeriodDemand == 0.0
    assert recommendation.safetyStock == 0
    assert replenishment.forecasts[0].predictions == []
    assert replenishment.forecasts[0].status == "insufficient_history"

    # Replenishment arithmetic cases remain a separate validation population, not date metrics.
    arithmetic = arithmetic_report()
    assert arithmetic["synthetic_only"] is True
    assert arithmetic["total_expected_dates"] == 0
    assert arithmetic["coverage"]["scored_dates"] == 0
    assert arithmetic["arithmetic_validation"]["expected_case_count"] == 8
    assert arithmetic["arithmetic_validation"]["passed_case_count"] == 8
