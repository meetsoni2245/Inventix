from __future__ import annotations

import pytest

from benchmarks.retail_data import make_dataset, make_raw_sales_records, make_series


def test_synthetic_generators_are_deterministic_and_well_formed():
    assert make_series(2, 30, seed=11) == make_series(2, 30, seed=11)
    assert make_dataset(3, 30, seed=11) == make_dataset(3, 30, seed=11)
    records = make_raw_sales_records(30, product_count=3, history_days=10)
    assert records == make_raw_sales_records(30, product_count=3, history_days=10)
    assert len({row["id"] for row in records}) == 30
    assert all(row["quantity"] >= 1 for row in records)
    assert all(row["totalPriceInCents"] == row["quantity"] * row["unitPriceInCents"] for row in records)
    assert all(row["productId"].startswith("synthetic-product-") for row in records)


def test_dataset_allows_zero_products_but_requires_valid_history():
    assert make_dataset(0, 1).products == []
    with pytest.raises(ValueError, match="history_days"):
        make_dataset(0, 0)


@pytest.mark.parametrize(
    "call",
    [
        lambda: make_series(0, 0),
        lambda: make_series(True, 2),
        lambda: make_series(-1, 2),
        lambda: make_dataset(True, 2),
        lambda: make_dataset(1, 2.5),
        lambda: make_raw_sales_records(-1),
        lambda: make_raw_sales_records(True),
        lambda: make_raw_sales_records(1, product_count=0),
        lambda: make_raw_sales_records(1, history_days=0),
    ],
)
def test_synthetic_generator_rejects_invalid_parameters(call):
    with pytest.raises(ValueError):
        call()


def test_new_product_pattern_has_only_recent_observed_history():
    series = make_series(0, 30, pattern="new_product")
    assert series.observationCount == 14
    assert series.historySpanDays == 14
    assert series.firstObservedDate == "2020-01-17"
    assert series.lastObservedDate == "2020-01-30"
    assert series.missingDates == []


def test_generated_zero_sales_are_marked_as_missing_not_verified_zero_demand():
    series = make_series(0, 30, pattern="long_zero_run")
    assert series.observationCount == 20
    assert all(observation.observedQuantity > 0 for observation in series.observations)
    assert len(series.missingDates) == 10
