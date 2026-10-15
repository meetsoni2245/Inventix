"""FastAPI acceptance of Express-assembled Task 6 payloads."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.main import app

PRODUCT_ID = "11111111-1111-1111-1111-111111111111"

client = TestClient(app)


def _express_sales() -> list[dict]:
    return [
        {
            "productId": PRODUCT_ID,
            "quantity": 4,
            "soldAt": "2026-01-02 10:00:00",
            "unitPriceInCents": 1000,
            "totalPriceInCents": 4000,
        },
        {
            "productId": PRODUCT_ID,
            "quantity": 2,
            "soldAt": "2026-01-03 10:00:00",
            "unitPriceInCents": 1000,
            "totalPriceInCents": 2000,
        },
    ]


def _express_stock_events() -> list[dict]:
    return [
        {
            "id": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
            "productId": PRODUCT_ID,
            "eventType": "STOCK_IN",
            "quantity": 10,
            "reason": "receiving",
            "createdAt": "2026-01-01 09:00:00",
        }
    ]


def _express_inventory() -> list[dict]:
    return [
        {
            "productId": PRODUCT_ID,
            "quantity": 6,
            "reservedQuantity": 1,
            "reorderLevel": 4,
        }
    ]


def test_forecast_accepts_express_sales_payload() -> None:
    response = client.post("/forecast", json={"sales": _express_sales()})
    assert response.status_code == 200
    body = response.json()
    assert body["productCount"] == 1
    assert body["forecasts"][0]["productId"] == PRODUCT_ID


def test_stockout_accepts_express_ledger_payload() -> None:
    response = client.post(
        "/stockout",
        json={
            "sales": _express_sales(),
            "stockEvents": _express_stock_events(),
            "inventorySnapshots": _express_inventory(),
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["productCount"] == 1


def test_replenishment_is_advisory_and_keeps_reorder_level() -> None:
    response = client.post(
        "/replenishment",
        json={
            "sales": _express_sales(),
            "stockEvents": _express_stock_events(),
            "inventorySnapshots": _express_inventory(),
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["recommendations"][0]["reorderLevel"] == 4
    assert any("advisory" in note.lower() for note in body["notes"])


def test_empty_express_sales_returns_empty_forecast() -> None:
    response = client.post("/forecast", json={"sales": []})
    assert response.status_code == 200
    body = response.json()
    assert body["productCount"] == 0
    assert body["forecasts"] == []
