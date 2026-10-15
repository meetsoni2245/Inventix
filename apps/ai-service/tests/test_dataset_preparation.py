"""Tests for the dataset-preparation service."""

from __future__ import annotations

import copy

from fastapi.testclient import TestClient

from app.main import app
from app.services.dataset_preparation import prepare_demand_dataset
from app.services.sales_processing import process_sales_records

PRODUCT_A = "11111111-1111-1111-1111-111111111111"
PRODUCT_B = "22222222-2222-2222-2222-222222222222"


def _sale(
    *,
    sale_id: str = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    product_id: str = PRODUCT_A,
    quantity: int = 2,
    unit_price: int = 1000,
    total_price: int = 2000,
    sold_at: str = "2026-01-02 10:00:00",
    created_at: str = "2026-01-02 10:00:01",
) -> dict:
    return {
        "id": sale_id,
        "productId": product_id,
        "quantity": quantity,
        "unitPriceInCents": unit_price,
        "totalPriceInCents": total_price,
        "soldAt": sold_at,
        "createdAt": created_at,
    }


def test_empty_input_returns_empty_dataset() -> None:
    dataset = prepare_demand_dataset([])

    assert dataset.productCount == 0
    assert dataset.products == []
    assert dataset.timezone == "UTC"
    assert dataset.dateGrain == "calendar-day"
    assert dataset.notes


def test_none_input_is_treated_as_empty() -> None:
    dataset = prepare_demand_dataset(None)

    assert dataset.productCount == 0
    assert dataset.products == []


def test_one_product_with_one_sale() -> None:
    dataset = prepare_demand_dataset([_sale(quantity=3, sold_at="2026-03-01 08:00:00")])

    assert dataset.productCount == 1
    series = dataset.products[0]
    assert series.productId == PRODUCT_A
    assert series.observationCount == 1
    assert series.totalObservedQuantity == 3
    assert series.firstObservedDate == "2026-03-01"
    assert series.lastObservedDate == "2026-03-01"
    assert series.historySpanDays == 1
    assert series.missingDates == []
    assert series.observations[0].date == "2026-03-01"
    assert series.observations[0].observedQuantity == 3
    assert series.observations[0].saleCount == 1


def test_multiple_sales_same_product_same_date_are_aggregated() -> None:
    dataset = prepare_demand_dataset(
        [
            _sale(sale_id="first", quantity=2, sold_at="2026-04-01 09:00:00"),
            _sale(sale_id="second", quantity=5, sold_at="2026-04-01 18:30:00"),
        ]
    )

    series = dataset.products[0]
    assert series.observationCount == 1
    assert series.observations[0].date == "2026-04-01"
    assert series.observations[0].observedQuantity == 7
    assert series.observations[0].saleCount == 2
    assert series.totalObservedQuantity == 7


def test_multiple_products_are_kept_separate() -> None:
    dataset = prepare_demand_dataset(
        [
            _sale(sale_id="a", product_id=PRODUCT_A, quantity=2, sold_at="2026-05-01 10:00:00"),
            _sale(sale_id="b", product_id=PRODUCT_B, quantity=4, sold_at="2026-05-01 11:00:00"),
            _sale(sale_id="c", product_id=PRODUCT_A, quantity=1, sold_at="2026-05-02 09:00:00"),
        ]
    )

    assert dataset.productCount == 2
    by_id = {item.productId: item for item in dataset.products}
    assert set(by_id) == {PRODUCT_A, PRODUCT_B}
    assert by_id[PRODUCT_A].totalObservedQuantity == 3
    assert by_id[PRODUCT_A].observationCount == 2
    assert by_id[PRODUCT_B].totalObservedQuantity == 4
    assert by_id[PRODUCT_B].observationCount == 1
    assert [item.productId for item in dataset.products] == [PRODUCT_A, PRODUCT_B]


def test_observations_are_ordered_chronologically() -> None:
    dataset = prepare_demand_dataset(
        [
            _sale(sale_id="later", quantity=1, sold_at="2026-06-03 12:00:00"),
            _sale(sale_id="earlier", quantity=2, sold_at="2026-06-01 08:00:00"),
            _sale(sale_id="middle", quantity=3, sold_at="2026-06-02 09:00:00"),
        ]
    )

    dates = [item.date for item in dataset.products[0].observations]
    quantities = [item.observedQuantity for item in dataset.products[0].observations]
    assert dates == ["2026-06-01", "2026-06-02", "2026-06-03"]
    assert quantities == [2, 3, 1]


def test_missing_dates_are_listed_not_zero_filled() -> None:
    dataset = prepare_demand_dataset(
        [
            _sale(sale_id="start", quantity=4, sold_at="2026-07-01 08:00:00"),
            _sale(sale_id="end", quantity=5, sold_at="2026-07-04 09:00:00"),
        ]
    )

    series = dataset.products[0]
    assert series.missingDates == ["2026-07-02", "2026-07-03"]
    assert series.historySpanDays == 4
    assert [item.date for item in series.observations] == ["2026-07-01", "2026-07-04"]
    assert [item.observedQuantity for item in series.observations] == [4, 5]
    assert all(item.observedQuantity != 0 or item.saleCount > 0 for item in series.observations)


def test_invalid_and_missing_timestamps_follow_task1_contract() -> None:
    records = [
        _sale(sale_id="bad", sold_at="not-a-date"),
        _sale(sale_id="blank", sold_at=""),
        {"id": "missing", "productId": PRODUCT_A, "quantity": 1},
        _sale(sale_id="valid", quantity=6, sold_at="2026-08-01 00:00:00"),
        _sale(sale_id="zero-qty", quantity=0, sold_at="2026-08-02 00:00:00"),
    ]
    processed = process_sales_records(records)
    dataset = prepare_demand_dataset(records)

    assert processed.valid_count == 1
    assert processed.dropped_invalid_count == 4
    assert dataset.productCount == 1
    assert dataset.products[0].observations[0].observedQuantity == 6
    assert dataset.products[0].totalObservedQuantity == 6


def test_input_records_and_dataframe_are_not_mutated() -> None:
    records = [
        _sale(sale_id="one", quantity=2, sold_at="2026-09-01 10:00:00"),
        _sale(sale_id="two", quantity=3, sold_at="2026-09-01 11:00:00"),
    ]
    original_records = copy.deepcopy(records)
    processed = process_sales_records(records)
    original_frame = processed.dataframe.copy(deep=True)

    prepare_demand_dataset(records)
    prepare_demand_dataset(processed.dataframe)
    prepare_demand_dataset(processed)

    assert records == original_records
    assert processed.dataframe.equals(original_frame)
    assert list(processed.dataframe["quantity"]) == [2, 3]


def test_quantities_are_summed_across_days_and_products() -> None:
    dataset = prepare_demand_dataset(
        [
            _sale(sale_id="a1", product_id=PRODUCT_A, quantity=1, sold_at="2026-10-01 01:00:00"),
            _sale(sale_id="a2", product_id=PRODUCT_A, quantity=2, sold_at="2026-10-01 02:00:00"),
            _sale(sale_id="a3", product_id=PRODUCT_A, quantity=10, sold_at="2026-10-02 03:00:00"),
            _sale(sale_id="b1", product_id=PRODUCT_B, quantity=7, sold_at="2026-10-01 04:00:00"),
        ]
    )

    by_id = {item.productId: item for item in dataset.products}
    assert by_id[PRODUCT_A].observations[0].observedQuantity == 3
    assert by_id[PRODUCT_A].observations[1].observedQuantity == 10
    assert by_id[PRODUCT_A].totalObservedQuantity == 13
    assert by_id[PRODUCT_B].observations[0].observedQuantity == 7


def test_timezone_aware_timestamps_are_converted_to_utc_dates() -> None:
    dataset = prepare_demand_dataset(
        [
            _sale(sale_id="naive", quantity=1, sold_at="2026-07-01 23:00:00"),
            _sale(sale_id="offset", quantity=2, sold_at="2026-07-01T23:00:00-05:00"),
        ]
    )

    series = dataset.products[0]
    by_date = {item.date: item for item in series.observations}
    assert set(by_date) == {"2026-07-01", "2026-07-02"}
    assert by_date["2026-07-01"].observedQuantity == 1
    assert by_date["2026-07-02"].observedQuantity == 2
    assert series.missingDates == []


def test_product_with_limited_history_has_no_inferred_past() -> None:
    dataset = prepare_demand_dataset(
        [_sale(quantity=9, sold_at="2026-11-15 12:00:00")]
    )

    series = dataset.products[0]
    assert series.historySpanDays == 1
    assert series.observationCount == 1
    assert series.missingDates == []
    assert series.firstObservedDate == series.lastObservedDate == "2026-11-15"


def test_existing_health_and_sales_endpoints_still_respond() -> None:
    client = TestClient(app)

    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    processed = client.post("/sales/process", json={"sales": [_sale()]})
    assert processed.status_code == 200
    assert processed.json()["validCount"] == 1
