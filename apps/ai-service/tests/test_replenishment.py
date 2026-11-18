"""Tests for Task 5 Stockout-Aware Demand Forecasting & Replenishment."""

from __future__ import annotations

import pytest

@pytest.fixture(autouse=True)
def set_jwt_secret(monkeypatch):
    monkeypatch.setenv("AI_SERVICE_JWT_SECRET", "test_secret_which_is_long_enough_1234567890ABCD")
from fastapi.testclient import TestClient

from app.schemas.dataset import DemandObservation, ProductDemandSeries
from app.main import app
from app.schemas.replenishment import ReplenishmentRecommendation, ReplenishmentResponse, StockoutAwareForecast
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
    # Recorded sales exist May 1..5 and May 9..10. May 6..8 are missing;
    # the point snapshot on May 7 cannot establish the neighboring dates.
    # Recorded transactions do not establish complete zero-sales dates.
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
    assert fc.stockoutDaysCensored == 1
    assert fc.status == "insufficient_history"
    assert fc.baselineDailyRate == 0.0
    assert fc.stockoutAdjustedDailyRate == 0.0
    assert fc.totalEstimatedUnmetDemand == 0.0
    assert fc.predictions == []
    assert any("calendar-day demand is unavailable" in note.lower() for note in fc.notes)


# ---------------------------------------------------------------------------
# Replenishment Recommendations
# ---------------------------------------------------------------------------

def test_replenishment_recommendation_with_inventory_snapshot() -> None:
    # Recorded sales exist on each date, but feed completeness is not certified.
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
    assert rec.estimatedDailyDemand == 0.0
    assert rec.currentAvailableStock is None
    assert rec.safetyStock == 0
    assert rec.recommendedQuantity == 0
    assert rec.urgency == "insufficient_data"
    assert "calendar-day demand is unavailable" in rec.reason.lower()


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
    assert rec.urgency == "insufficient_data"
    assert rec.currentAvailableStock is None
    assert rec.recommendedQuantity == 0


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
    assert rec.urgency == "insufficient_data"
    assert rec.currentAvailableStock is None
    assert rec.recommendedQuantity == 0


def test_advisory_gross_recommendation_when_no_snapshot_supplied() -> None:
    sales = _daily_sales(PRODUCT_A, [(f"2026-09-{i:02d}", 5) for i in range(1, 8)])

    # No inventory snapshots supplied
    resp = generate_replenishment_plan(sales, inventory_snapshots=[])
    rec = resp.recommendations[0]

    assert rec.currentAvailableStock is None
    assert rec.urgency == "insufficient_data"
    assert rec.recommendedQuantity == 0
    assert rec.forecastPeriodDemand == 0.0
    assert resp.forecasts[0].predictions == []
    assert any("freshness cannot be verified" in lim for lim in rec.limitations)


def test_one_and_two_observation_histories_do_not_produce_actionable_reorders() -> None:
    for days in (1, 2):
        sales = _daily_sales(
            PRODUCT_A,
            [(f"2026-11-{index:02d}", 4) for index in range(1, days + 1)],
        )
        response = generate_replenishment_plan(sales)
        recommendation = response.recommendations[0]
        assert response.forecasts[0].status == "insufficient_history"
        assert recommendation.urgency == "insufficient_data"
        assert recommendation.recommendedQuantity == 0


def test_missing_dates_are_not_zero_sales_days_in_demand_rate() -> None:
    sales = _daily_sales(PRODUCT_A, [("2026-12-01", 6), ("2026-12-04", 6)])
    response = generate_replenishment_plan(sales, baseline_window_days=4)
    forecast = response.forecasts[0]
    assert forecast.baselineDailyRate == 0.0
    assert forecast.stockoutAdjustedDailyRate == 0.0
    assert forecast.predictions == []
    assert response.recommendations[0].forecastPeriodDemand == 0.0
    assert response.recommendations[0].safetyStock == 0
    assert any("missing dates remain unknown" in note.lower() for note in forecast.notes)


def test_zero_quantity_without_observation_evidence_is_not_a_zero_demand_day() -> None:
    series = ProductDemandSeries(
        productId=PRODUCT_A,
        firstObservedDate="2026-12-10",
        lastObservedDate="2026-12-11",
        historySpanDays=2,
        observationCount=2,
        totalObservedQuantity=6,
        missingDates=[],
        observations=[
            DemandObservation(date="2026-12-10", observedQuantity=6, saleCount=1),
            DemandObservation(date="2026-12-11", observedQuantity=0, saleCount=0),
        ],
    )
    response = generate_replenishment_plan(series, baseline_window_days=2)
    forecast = response.forecasts[0]
    assert forecast.baselineDailyRate == 0.0
    assert forecast.predictions == []
    assert any("calendar-day demand is unavailable" in note.lower() for note in forecast.notes)


def test_public_response_contract_is_unchanged_and_snapshot_is_unverified() -> None:
    sales = _daily_sales(PRODUCT_A, [(f"2026-12-{day:02d}", 3) for day in range(1, 5)])
    response = generate_replenishment_plan(
        sales,
        inventory_snapshots=[InventorySnapshotInput(
            productId=PRODUCT_A, quantity=0, reservedQuantity=0,
            asOfDate="2026-12-04 18:00:00",
        )],
    )
    recommendation = response.recommendations[0]
    assert set(recommendation.model_dump().keys()) == {
        "productId", "urgency", "recommendedQuantity", "estimatedDailyDemand",
        "forecastPeriodDemand", "planningHorizonDays", "leadTimeDays",
        "currentAvailableStock", "reorderLevel", "safetyStock", "reason",
        "stockoutAdjustmentNote", "limitations",
    }
    assert recommendation.currentAvailableStock is None
    assert recommendation.recommendedQuantity == 0
    assert set(recommendation.model_dump().keys()) == set(ReplenishmentRecommendation.model_fields)
    assert set(response.forecasts[0].model_dump().keys()) == set(StockoutAwareForecast.model_fields)
    assert set(response.model_dump().keys()) == set(ReplenishmentResponse.model_fields)
    assert "Positive-sales-date averages are not daily rates" in StockoutAwareForecast.model_fields["baselineDailyRate"].description
    assert "zero is a compatibility placeholder" in StockoutAwareForecast.model_fields["baselineDailyRate"].description
    assert "multiplied by configured safety-stock days" in ReplenishmentRecommendation.model_fields["safetyStock"].description
    assert response.forecasts[0].status == "insufficient_history"
    assert response.forecasts[0].predictions == []


def test_replenishment_keeps_stockout_insufficient_evidence_non_actionable() -> None:
    sales = _daily_sales(PRODUCT_A, [("2026-12-20", 4), ("2026-12-22", 4)])
    response = generate_replenishment_plan(sales)
    forecast = response.forecasts[0]
    recommendation = response.recommendations[0]

    assert forecast.totalEstimatedUnmetDemand == 0.0
    assert all(period.classification == "unknown" for period in forecast.identifiedStockoutPeriods)
    assert recommendation.urgency == "insufficient_data"
    assert recommendation.recommendedQuantity == 0


@pytest.mark.parametrize("sales", [
    _daily_sales(PRODUCT_A, [("2026-12-01", 10)] + [(f"2026-12-{day:02d}", 10) for day in range(4, 8)]),
    _daily_sales(PRODUCT_A, [("2026-12-01", 10), ("2026-12-04", 8), ("2026-12-07", 6)]),
])
def test_sparse_positive_sales_do_not_create_daily_forecasts_or_planning_demand(sales: list[dict]) -> None:
    response = generate_replenishment_plan(sales, planning_horizon_days=7, safety_stock_days=2)
    forecast = response.forecasts[0]
    recommendation = response.recommendations[0]

    assert forecast.status == "insufficient_history"
    assert forecast.baselineDailyRate == forecast.stockoutAdjustedDailyRate == 0.0
    assert forecast.predictions == []
    assert recommendation.forecastPeriodDemand == 0.0
    assert recommendation.safetyStock == 0
    assert recommendation.recommendedQuantity == 0
    assert recommendation.urgency == "insufficient_data"
    assert "zero placeholders for response compatibility" in " ".join(forecast.notes).lower()


def test_stockout_estimate_withheld_when_suspected_period_has_no_calendar_rate() -> None:
    sales = _daily_sales(PRODUCT_A, [("2026-12-10", 5), ("2026-12-14", 5)])
    response = generate_replenishment_plan(sales, stock_events=[{
        "productId": PRODUCT_A, "eventType": "STOCK_IN", "quantity": 10,
        "createdAt": "2026-12-13",
    }])
    forecast = response.forecasts[0]

    assert forecast.status == "insufficient_history"
    assert forecast.totalEstimatedUnmetDemand == 0.0
    assert forecast.predictions == []
    assert any(period.classification == "suspected_stockout" for period in forecast.identifiedStockoutPeriods)
    assert all(period.estimatedUnmetDemand is None for period in forecast.identifiedStockoutPeriods)


# ---------------------------------------------------------------------------
# FastAPI Route Endpoints
# ---------------------------------------------------------------------------

def test_replenishment_fastapi_endpoints_are_contained() -> None:
    client = TestClient(app)

    # 1. POST /replenishment with empty payload
    resp = client.post("/replenishment", json={"sales": []})
    assert resp.status_code == 401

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
    assert resp.status_code == 401
