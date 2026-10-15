"""Tests for Task 5 Stockout-Aware Demand Forecasting & Replenishment."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.schemas.replenishment import ReplenishmentResponse
from app.schemas.stockout import InventorySnapshotInput
from app.services.replenishment import generate_replenishment_plan

PRODUCT_A = "11111111-1111-1111-1111-111111111111"
PRODUCT_B = "22222222-2222-2222-2222-222222222222"


def _sale(
    *,
    sale_id: str = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    product_id: str = PRODUCT_A,
    quantity: int = 2,
    sold_at: str = "2026-01-02 10:00:00",
) -> dict:
    return {
        "id": sale_id,
        "productId": product_id,
        "quantity": quantity,
        "unitPriceInCents": 1000,
        "totalPriceInCents": 2000,
        "soldAt": sold_at,
        "createdAt": sold_at,
    }


def _daily_sales(product_id: str, dates_and_qtys: list[tuple[str, int]]) -> list[dict]:
    return [
        _sale(
            sale_id=f"{product_id}-{d}",
            product_id=product_id,
            quantity=qty,
            sold_at=f"{d} 10:00:00",
        )
        for d, qty in dates_and_qtys
    ]


# ---------------------------------------------------------------------------
# Empty & Edge Cases
# ---------------------------------------------------------------------------

def test_empty_input_returns_clean_response() -> None:
    for empty_val in ([], None):
        resp = generate_replenishment_plan(empty_val)
        assert isinstance(resp, ReplenishmentResponse)
        assert resp.productCount == 0
        assert resp.forecasts == []
        assert resp.recommendations == []
        assert resp.notes


def test_invalid_parameters_raise_value_error() -> None:
    with pytest.raises(ValueError, match="planning_horizon_days must be >= 1"):
        generate_replenishment_plan([], planning_horizon_days=0)

    with pytest.raises(ValueError, match="lead_time_days must be >= 0"):
        generate_replenishment_plan([], lead_time_days=-1)

    with pytest.raises(ValueError, match="safety_stock_days must be >= 0"):
        generate_replenishment_plan([], safety_stock_days=-1)

    with pytest.raises(ValueError, match="baseline_window_days must be >= 1"):
        generate_replenishment_plan([], baseline_window_days=0)


# ---------------------------------------------------------------------------
# Stockout-Aware Demand Adjustment
# ---------------------------------------------------------------------------

def test_stockout_aware_rate_censors_stockout_days() -> None:
    # 10 days history:
    # Days 1..5: 10 units/day (50 units)
    # Days 6..8: 0 sales (gap of 3 days with confirmed zero snapshot on Day 7)
    # Days 9..10: 10 units/day (20 units)
    # Total observed = 70 units over 10 days.
    # Unadjusted baseline rate = 70 / 10 = 7.0 units/day.
    sales = _daily_sales(
        PRODUCT_A,
        [
            ("2026-05-01", 10),
            ("2026-05-02", 10),
            ("2026-05-03", 10),
            ("2026-05-04", 10),
            ("2026-05-05", 10),
            ("2026-05-09", 10),
            ("2026-05-10", 10),
        ],
    )
    snapshots = [
        InventorySnapshotInput(
            productId=PRODUCT_A,
            quantity=0,
            reservedQuantity=0,
            asOfDate="2026-05-07 10:00:00",
        )
    ]

    resp = generate_replenishment_plan(
        sales,
        inventory_snapshots=snapshots,
        baseline_window_days=10,
        planning_horizon_days=7,
    )

    assert resp.productCount == 1
    fc = resp.forecasts[0]
    assert fc.stockoutDaysCensored == 3
    # Unadjusted rate was 7.0; adjusted rate is 70 / 7 in-stock days = 10.0 units/day
    assert fc.baselineDailyRate == 7.0
    assert fc.stockoutAdjustedDailyRate == 10.0
    # Estimated unmet demand = 3 stockout days * 10 units = 30.0 units
    assert fc.totalEstimatedUnmetDemand == 30.0
    # Future predictions use adjusted rate
    assert fc.predictions[0].predictedQuantity == 10


# ---------------------------------------------------------------------------
# Replenishment Recommendations
# ---------------------------------------------------------------------------

def test_replenishment_recommendation_with_inventory_snapshot() -> None:
    # Steady 10 units/day over 14 days
    sales = _daily_sales(PRODUCT_A, [(f"2026-06-{i:02d}", 10) for i in range(1, 15)])
    # On-hand = 50 units, reserved = 10 units -> available = 40 units
    snapshots = [
        InventorySnapshotInput(
            productId=PRODUCT_A,
            quantity=50,
            reservedQuantity=10,
            asOfDate="2026-06-14 18:00:00",
        )
    ]

    resp = generate_replenishment_plan(
        sales,
        inventory_snapshots=snapshots,
        planning_horizon_days=7,
        lead_time_days=3,
        safety_stock_days=2,
    )

    rec = resp.recommendations[0]
    # Daily demand = 10.0
    # Total cover days = 3 (lead) + 7 (plan) = 10 days -> 100 units
    # Safety stock = 2 days * 10 = 20 units
    # Gross requirement = 120 units
    # Available stock = 40 units
    # Recommended reorder = 120 - 40 = 80 units
    assert rec.estimatedDailyDemand == 10.0
    assert rec.currentAvailableStock == 40
    assert rec.safetyStock == 20
    assert rec.recommendedQuantity == 80
    assert rec.urgency == "reorder_needed"
    assert "reorder 80 units" in rec.reason.lower()


def test_critical_urgency_when_available_stock_is_zero() -> None:
    sales = _daily_sales(PRODUCT_A, [(f"2026-07-{i:02d}", 5) for i in range(1, 8)])
    snapshots = [
        InventorySnapshotInput(
            productId=PRODUCT_A,
            quantity=0,
            reservedQuantity=0,
            asOfDate="2026-07-07 18:00:00",
        )
    ]

    resp = generate_replenishment_plan(
        sales,
        inventory_snapshots=snapshots,
        planning_horizon_days=7,
        lead_time_days=3,
        safety_stock_days=2,
    )

    rec = resp.recommendations[0]
    assert rec.urgency == "critical"
    assert rec.currentAvailableStock == 0
    assert rec.recommendedQuantity > 0


def test_surplus_urgency_when_stock_is_excessive() -> None:
    sales = _daily_sales(PRODUCT_A, [(f"2026-08-{i:02d}", 2) for i in range(1, 8)])
    # Gross requirement is ~24 units; snapshot has 200 units
    snapshots = [
        InventorySnapshotInput(
            productId=PRODUCT_A,
            quantity=200,
            reservedQuantity=0,
            asOfDate="2026-08-07 18:00:00",
        )
    ]

    resp = generate_replenishment_plan(sales, inventory_snapshots=snapshots)
    rec = resp.recommendations[0]
    assert rec.urgency == "surplus"
    assert rec.recommendedQuantity == 0


def test_advisory_gross_recommendation_when_no_snapshot_supplied() -> None:
    sales = _daily_sales(PRODUCT_A, [(f"2026-09-{i:02d}", 5) for i in range(1, 8)])

    # No inventory snapshots supplied
    resp = generate_replenishment_plan(sales, inventory_snapshots=[])
    rec = resp.recommendations[0]

    assert rec.currentAvailableStock is None
    assert rec.urgency == "insufficient_data"
    assert rec.recommendedQuantity > 0
    assert any("No current on-hand inventory snapshot provided" in lim for lim in rec.limitations)


# ---------------------------------------------------------------------------
# FastAPI Route Endpoints
# ---------------------------------------------------------------------------

def test_replenishment_fastapi_endpoints() -> None:
    client = TestClient(app)

    # 1. POST /replenishment with empty payload
    resp = client.post("/replenishment", json={"sales": []})
    assert resp.status_code == 200
    data = resp.json()
    assert data["productCount"] == 0

    # 2. POST /replenishment/recommend with valid data
    sales = _daily_sales(PRODUCT_A, [(f"2026-10-{i:02d}", 10) for i in range(1, 8)])
    resp = client.post(
        "/replenishment/recommend",
        json={
            "sales": sales,
            "planningHorizonDays": 7,
            "leadTimeDays": 2,
            "safetyStockDays": 1,
            "inventorySnapshots": [
                {"productId": PRODUCT_A, "quantity": 15, "reservedQuantity": 0}
            ],
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["productCount"] == 1
    assert len(body["recommendations"]) == 1
    rec = body["recommendations"][0]
    assert rec["urgency"] == "reorder_needed"
    assert rec["recommendedQuantity"] > 0
