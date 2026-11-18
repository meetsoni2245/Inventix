"""Tests for the sales data processing layer."""

from __future__ import annotations

from decimal import Decimal

import numpy as np
import pytest

@pytest.fixture(autouse=True)
def set_jwt_secret(monkeypatch):
    # Ensure a valid JWT secret for endpoint tests that require authentication.
    monkeypatch.setenv("AI_SERVICE_JWT_SECRET", "test_secret_which_is_long_enough_1234567890ABCD")

from fastapi.testclient import TestClient

from app.main import app
from app.services.sales_processing import (
    SALES_COLUMNS,
    dataframe_to_records,
    process_sales_records,
)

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


def test_valid_sales_records_are_normalized() -> None:
    result = process_sales_records(
        [
            _sale(quantity=3, sold_at="2026-03-01 08:00:00"),
            _sale(
                sale_id="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
                product_id=PRODUCT_B,
                quantity=1,
                unit_price=500,
                total_price=500,
                sold_at="2026-03-02 09:30:00",
            ),
        ]
    )

    assert result.received_count == 2
    assert result.valid_count == 2
    assert result.dropped_invalid_count == 0
    assert result.duplicate_count == 0
    assert list(result.dataframe.columns) == list(SALES_COLUMNS)
    assert result.dataframe["quantity"].tolist() == [3, 1]
    assert result.dataframe["productId"].tolist() == [PRODUCT_A, PRODUCT_B]


def test_empty_input_returns_empty_dataframe() -> None:
    result = process_sales_records([])

    assert result.received_count == 0
    assert result.valid_count == 0
    assert result.dataframe.empty
    assert list(result.dataframe.columns) == list(SALES_COLUMNS)


def test_sales_integer_precision_is_preserved_within_json_safe_range():
    exact = 2_147_483_647
    result = process_sales_records([_sale(quantity=exact, unit_price=exact, total_price=exact)])
    assert result.dataframe.iloc[0]["quantity"] == exact
    assert result.dataframe.iloc[0]["unitPriceInCents"] == exact
    assert result.dataframe.iloc[0]["totalPriceInCents"] == exact


def test_sales_integers_outside_json_safe_range_are_rejected():
    result = process_sales_records([_sale(quantity=2_147_483_648)])
    assert result.valid_count == 0


@pytest.mark.parametrize(
    "value", [True, np.bool_(True), float("nan"), float("inf"), float("-inf"), [1], 2_147_483_648],
    ids=["python-bool", "numpy-bool", "nan", "positive-infinity", "negative-infinity", "unsupported-type", "above-int32"],
)
def test_sales_quantities_reject_boolean_nonfinite_unsupported_and_out_of_range_values(value):
    result = process_sales_records([_sale(quantity=value)])
    assert result.valid_count == 0
    assert result.dropped_invalid_count == 1


def test_decimal_string_quantity_and_signed_integer_price_boundaries_are_exact():
    result = process_sales_records([_sale(
        quantity="2147483647.000", unit_price=-2_147_483_648, total_price=2_147_483_647,
    )])
    assert result.valid_count == 1
    row = result.dataframe.iloc[0]
    assert row["quantity"] == 2_147_483_647
    assert row["unitPriceInCents"] == -2_147_483_648
    assert row["totalPriceInCents"] == 2_147_483_647


def test_invalid_optional_prices_remain_missing_without_dropping_valid_sale():
    result = process_sales_records([_sale(quantity=2, unit_price=None, total_price=2_147_483_648)])
    assert result.valid_count == 1
    record = dataframe_to_records(result.dataframe)[0]
    assert record["unitPriceInCents"] is None
    assert record["totalPriceInCents"] is None


def test_none_input_is_treated_as_empty() -> None:
    result = process_sales_records(None)

    assert result.received_count == 0
    assert result.dataframe.empty


def test_missing_required_values_are_dropped() -> None:
    result = process_sales_records(
        [
            _sale(),
            _sale(sale_id="missing-product", product_id=""),
            _sale(sale_id="missing-qty", quantity=None),  # type: ignore[arg-type]
            {"id": "no-sold-at", "productId": PRODUCT_A, "quantity": 1},
        ]
    )

    assert result.received_count == 4
    assert result.valid_count == 1
    assert result.dropped_invalid_count == 3
    assert result.dataframe["id"].tolist() == ["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"]


def test_invalid_dates_are_dropped() -> None:
    result = process_sales_records(
        [
            _sale(sold_at="not-a-date"),
            _sale(sale_id="valid-date", sold_at="2026-04-01"),
            _sale(sale_id="blank-date", sold_at=""),
        ]
    )

    assert result.valid_count == 1
    assert result.dropped_invalid_count == 2
    assert result.dataframe["id"].tolist() == ["valid-date"]


def test_invalid_quantity_values_are_dropped() -> None:
    result = process_sales_records(
        [
            _sale(sale_id="ok", quantity=4),
            _sale(sale_id="zero", quantity=0),
            _sale(sale_id="negative", quantity=-2),
            _sale(sale_id="fraction", quantity=1.5),  # type: ignore[arg-type]
            _sale(sale_id="text", quantity="abc"),  # type: ignore[arg-type]
        ]
    )

    assert result.valid_count == 1
    assert result.dropped_invalid_count == 4
    assert result.dataframe["quantity"].tolist() == [4]


def test_exact_duplicate_records_are_removed() -> None:
    duplicate = _sale()
    result = process_sales_records([duplicate, dict(duplicate), _sale(sale_id="other")])

    assert result.received_count == 3
    assert result.duplicate_count == 1
    assert result.valid_count == 2
    assert sorted(result.dataframe["id"].tolist()) == [
        "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        "other",
    ]


def test_records_are_sorted_chronologically_by_sold_at() -> None:
    result = process_sales_records(
        [
            _sale(sale_id="later", sold_at="2026-06-03 12:00:00"),
            _sale(sale_id="earlier", sold_at="2026-06-01 08:00:00"),
            _sale(sale_id="middle", sold_at="2026-06-02 09:00:00"),
        ]
    )

    assert result.dataframe["id"].tolist() == ["earlier", "middle", "later"]


def test_process_sales_endpoint_is_contained() -> None:
    client = TestClient(app)
    response = client.post(
        "/sales/process",
        json={
            "sales": [
                _sale(sold_at="2026-07-02 00:00:00"),
                _sale(sold_at="not-a-date"),
                _sale(sale_id="earlier", sold_at="2026-07-01 00:00:00"),
            ]
        },
    )

    assert response.status_code == 401


def test_process_sales_endpoint_rejects_invalid_payload() -> None:
    client = TestClient(app)
    response = client.post("/sales/process", json={"sales": "not-a-list"})

    assert response.status_code == 401
