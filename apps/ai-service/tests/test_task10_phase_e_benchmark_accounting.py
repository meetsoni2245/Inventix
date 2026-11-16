from benchmarks.forecasting_benchmark import (
    _completed_warmup_count,
    _excluded_product_records,
    _measured_product_timing_samples,
    benchmark_scenario,
)
from benchmarks.retail_data import make_series


def test_timing_accounting_uses_completed_calls_not_input_product_count():
    warmup_samples = [{"product_id": f"warm-{i}", "duration_ms": 1.0, "returned": True}
                      for i in range(497)]
    measured_samples = [{"product_id": f"measured-{i}", "duration_ms": 2.0, "returned": True}
                         for i in range(497)]
    calls = [
        {"phase": "warmup", "route_completed": True, "per_product_samples": warmup_samples},
        {"phase": "measured", "route_completed": True, "per_product_samples": measured_samples},
    ]

    assert _completed_warmup_count(calls) == 1
    measured = _measured_product_timing_samples(calls)
    assert len(measured) == 497
    assert all(sample["product_id"].startswith("measured-") for sample in measured)


def test_failed_warmup_is_not_reported_as_a_completed_warmup():
    calls = [
        {"phase": "warmup", "route_completed": False, "per_product_samples": []},
        {"phase": "measured", "route_completed": True, "per_product_samples": [
            {"product_id": "p1", "duration_ms": 1.0, "returned": True},
        ]},
    ]
    assert _completed_warmup_count(calls) == 0
    assert len(_measured_product_timing_samples(calls)) == 1


def test_exclusion_accounting_only_assigns_zero_observation_reason_when_supported():
    products = [
        make_series(0, 30, pattern="stable"),
        make_series(1, 30, pattern="stable").model_copy(update={
            "productId": "empty-product", "observations": [], "observationCount": 0,
            "firstObservedDate": None, "lastObservedDate": None, "historySpanDays": 0,
        }),
    ]
    excluded = _excluded_product_records(products, {products[0].productId})
    assert excluded == [{"product_id": "empty-product", "reason": "zero_observations"}]


def test_small_benchmark_reconciles_warmup_timing_and_selection_counts():
    result = benchmark_scenario(5, 30, repeats=1)
    accounting = result["product_accounting"]
    assert accounting["completed_warmup_calls"] == 1
    assert accounting["completed_measured_calls"] == 1
    assert accounting["input_equals_prepared_plus_excluded"]
    assert accounting["prepared_equals_response_plus_missing"]
    assert accounting["selection_outcomes_reconcile_with_response"]
    assert accounting["timing_samples_match_prepared_count"]
    assert result["per_product_advanced_ms"]["samples"] == accounting["prepared_products"]
