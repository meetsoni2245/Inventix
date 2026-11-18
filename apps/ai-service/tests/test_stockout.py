"""Tests for Task 4 Stockout Detection & Awareness service and routes."""

from __future__ import annotations

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.schemas.stockout import (
    InventorySnapshotInput,
    StockEventInput,
    StockoutDetectionResponse,
)
from app.services.stockout import detect_stockouts

@pytest.fixture(autouse=True)
def set_jwt_secret(monkeypatch):
    monkeypatch.setenv(
        "AI_SERVICE_JWT_SECRET",
        "test_secret_which_is_long_enough_1234567890ABCD",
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
) -> dict:
    return {
        "id": sale_id,
        "productId": product_id,
        "quantity": quantity,
        "unitPriceInCents": unit_price,
        "totalPriceInCents": total_price,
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
        resp = detect_stockouts(empty_val)
        assert isinstance(resp, StockoutDetectionResponse)
        assert resp.productCount == 0
        assert resp.analyzedEventCount == 0
        assert resp.products == []
        assert resp.notes


def test_invalid_parameters_raise_value_error() -> None:
    with pytest.raises(ValueError, match="baseline_window_days must be a positive integer"):
        detect_stockouts([], baseline_window_days=0)


# ---------------------------------------------------------------------------
# Confirmed Stockout
# ---------------------------------------------------------------------------

def test_confirmed_stockout_via_zero_inventory_snapshot() -> None:
    # Sales on Day 1..3, gap on Day 4..6, sales on Day 7
    sales = _daily_sales(
        PRODUCT_A,
        [
            ("2026-05-01", 5),
            ("2026-05-02", 5),
            ("2026-05-03", 5),
            ("2026-05-07", 5),
        ],
    )
    # Explicit snapshot verifying 0 available stock on Day 5
    snapshots = [
        InventorySnapshotInput(
            productId=PRODUCT_A,
            quantity=0,
            reservedQuantity=0,
            asOfDate="2026-05-05 12:00:00",
        )
    ]

    resp = detect_stockouts(sales, inventory_snapshots=snapshots)
    assert resp.productCount == 1
    analysis = resp.products[0]
    assert [(p.startDate, p.endDate, p.classification) for p in analysis.periods] == [
        ("2026-05-04", "2026-05-04", "unknown"),
        ("2026-05-05", "2026-05-05", "confirmed_stockout"),
        ("2026-05-06", "2026-05-06", "unknown"),
    ]
    assert analysis.confirmedStockoutDays == 1
    assert analysis.totalEstimatedUnmetDemand == 0.0
    assert analysis.periods[1].estimatedUnmetDemand is None
    assert any("0 available units" in ev for ev in analysis.periods[1].evidence)
    assert all(p.estimatedUnmetDemand is None for p in (analysis.periods[0], analysis.periods[2]))


@pytest.mark.parametrize("reason", ["Zero inventory - stockout reached", "Product depleted"])
def test_free_text_stockout_reason_is_diagnostic_not_confirmation(reason: str) -> None:
    sales = _daily_sales(
        PRODUCT_A,
        [
            ("2026-06-01", 10),
            ("2026-06-05", 10),
        ],
    )
    # Stock event explicitly noting stockout
    events = [
        StockEventInput(
            id="evt-stockout-1",
            productId=PRODUCT_A,
            eventType="STOCK_OUT",
            quantity=2,
            reason=reason,
            createdAt="2026-06-02 09:00:00",
        )
    ]

    resp = detect_stockouts(sales, stock_events=events)
    period = resp.products[0].periods[0]
    assert period.classification == "unknown"
    assert period.estimatedUnmetDemand is None
    assert any("free text is unverified" in ev for ev in period.evidence)
    assert reason not in " ".join(period.evidence)


def test_partial_stock_movements_do_not_establish_historical_availability() -> None:
    sales = _daily_sales(PRODUCT_A, [("2026-06-10", 5), ("2026-06-14", 5)])
    events = [
        StockEventInput(productId=PRODUCT_A, eventType="STOCK_OUT", quantity=3, createdAt="2026-06-11"),
        StockEventInput(productId=PRODUCT_A, eventType="SALE", quantity=1, createdAt="2026-06-12"),
        StockEventInput(productId=PRODUCT_A, eventType="RETURN", quantity=1, createdAt="2026-06-12"),
    ]
    response = detect_stockouts(sales, stock_events=events)
    assert len(response.products[0].periods) == 1
    assert response.products[0].periods[0].durationDays == 3
    assert response.products[0].periods[0].classification == "unknown"
    assert response.products[0].totalEstimatedUnmetDemand == 0.0


# ---------------------------------------------------------------------------
# Suspected Stockout
# ---------------------------------------------------------------------------

def test_suspected_stockout_via_replenishment_event() -> None:
    # Sales on Day 1..5 (5 units/day), gap on Day 6..9, sales resume on Day 10
    sales = _daily_sales(
        PRODUCT_A,
        [
            ("2026-07-01", 5),
            ("2026-07-02", 5),
            ("2026-07-03", 5),
            ("2026-07-04", 5),
            ("2026-07-05", 5),
            ("2026-07-10", 5),
        ],
    )
    # Replenishment STOCK_IN event logged on Day 9 (or Day 10)
    events = [
        StockEventInput(
            id="po-rec-1",
            productId=PRODUCT_A,
            eventType="STOCK_IN",
            quantity=50,
            reason="Purchase order po-123 received",
            createdAt="2026-07-09 14:00:00",
        )
    ]

    resp = detect_stockouts(sales, stock_events=events)
    period = resp.products[0].periods[0]
    assert period.classification == "suspected_stockout"
    assert 0.60 <= period.confidence <= 0.85
    assert any("Replenishment STOCK_IN of 50 units" in ev for ev in period.evidence)
    assert period.estimatedUnmetDemand is None
    assert any("calendar-day demand denominator" in ev for ev in period.evidence)
    assert resp.products[0].totalEstimatedUnmetDemand == 0.0
    assert any("calendar-day demand rates" in limitation.lower() for limitation in resp.products[0].limitations)


def test_suspected_stockout_via_preceding_stockout_deduction() -> None:
    sales = _daily_sales(
        PRODUCT_A,
        [
            ("2026-08-01", 8),
            ("2026-08-05", 8),
        ],
    )
    # Significant STOCK_OUT right before gap on Day 1
    events = [
        StockEventInput(
            productId=PRODUCT_A,
            eventType="STOCK_OUT",
            quantity=20,
            reason="Damaged goods written off",
            createdAt="2026-08-01 23:00:00",
        )
    ]

    resp = detect_stockouts(sales, stock_events=events)
    period = resp.products[0].periods[0]
    assert period.classification == "suspected_stockout"
    assert period.confidence == 0.55
    assert any("partial STOCK_OUT movement" in ev for ev in period.evidence)
    assert period.estimatedUnmetDemand is None


# ---------------------------------------------------------------------------
# Unlikely Stockout
# ---------------------------------------------------------------------------

def test_unlikely_stockout_when_snapshot_shows_positive_stock() -> None:
    # Slow mover with a 3-day gap
    sales = _daily_sales(
        PRODUCT_A,
        [
            ("2026-09-01", 1),
            ("2026-09-05", 1),
        ],
    )
    # Snapshot on Day 3 shows 25 units in stock
    snapshots = [
        InventorySnapshotInput(
            productId=PRODUCT_A,
            quantity=25,
            reservedQuantity=2,
            asOfDate="2026-09-03 10:00:00",
        )
    ]

    resp = detect_stockouts(sales, inventory_snapshots=snapshots)
    periods = resp.products[0].periods
    assert [period.classification for period in periods] == ["unknown", "unlikely_stockout", "unknown"]
    assert periods[1].confidence >= 0.80
    assert any("23 available units" in ev for ev in periods[1].evidence)
    assert all(period.estimatedUnmetDemand is None for period in periods)


def test_no_history_positive_snapshot_is_reported_for_its_date() -> None:
    response = detect_stockouts(None, inventory_snapshots=[InventorySnapshotInput(
        productId=PRODUCT_A, quantity=8, reservedQuantity=2, asOfDate="2026-09-03 10:00:00",
    )])
    analysis = response.products[0]
    assert [(period.startDate, period.classification) for period in analysis.periods] == [
        ("2026-09-03", "unlikely_stockout"),
    ]
    assert analysis.confirmedStockoutDays == 0
    assert analysis.periods[0].estimatedUnmetDemand is None


def test_no_history_conflicting_same_date_snapshots_are_unknown() -> None:
    response = detect_stockouts(None, inventory_snapshots=[
        InventorySnapshotInput(productId=PRODUCT_A, quantity=0, asOfDate="2026-09-03"),
        InventorySnapshotInput(productId=PRODUCT_A, quantity=5, asOfDate="2026-09-03"),
    ])
    analysis = response.products[0]
    assert len(analysis.periods) == 1
    assert analysis.periods[0].classification == "unknown"
    assert analysis.confirmedStockoutDays == 0


def test_no_history_identical_zero_snapshots_count_once() -> None:
    snapshot = InventorySnapshotInput(
        productId=PRODUCT_A, quantity=0, reservedQuantity=0, asOfDate="2026-09-03",
    )
    response = detect_stockouts(None, inventory_snapshots=[snapshot, snapshot.model_copy()])
    analysis = response.products[0]
    assert len(analysis.periods) == 1
    assert analysis.periods[0].classification == "confirmed_stockout"
    assert analysis.confirmedStockoutDays == 1


def test_no_history_multiple_conflicts_produce_one_unknown_day() -> None:
    response = detect_stockouts(None, inventory_snapshots=[
        InventorySnapshotInput(productId=PRODUCT_A, quantity=0, asOfDate="2026-09-03"),
        InventorySnapshotInput(productId=PRODUCT_A, quantity=0, asOfDate="2026-09-03"),
        InventorySnapshotInput(productId=PRODUCT_A, quantity=5, asOfDate="2026-09-03"),
        InventorySnapshotInput(productId=PRODUCT_A, quantity=5, asOfDate="2026-09-03"),
    ])
    analysis = response.products[0]
    assert len(analysis.periods) == 1
    assert analysis.periods[0].classification == "unknown"
    assert analysis.confirmedStockoutDays == 0


def test_snapshot_outside_observed_span_does_not_classify_gap() -> None:
    sales = _daily_sales(PRODUCT_A, [("2026-09-10", 5), ("2026-09-12", 5)])
    response = detect_stockouts(sales, inventory_snapshots=[
        InventorySnapshotInput(productId=PRODUCT_A, quantity=0, asOfDate="2026-09-09"),
        InventorySnapshotInput(productId=PRODUCT_A, quantity=9, asOfDate="2026-09-13"),
    ])
    analysis = response.products[0]
    assert len(analysis.periods) == 1
    assert analysis.periods[0].startDate == "2026-09-11"
    assert analysis.periods[0].classification == "unknown"
    assert analysis.confirmedStockoutDays == 0


def test_snapshot_period_days_and_confirmed_count_reconcile_by_unique_date() -> None:
    sales = _daily_sales(PRODUCT_A, [("2026-09-01", 5), ("2026-09-05", 5)])
    same_day_zero = InventorySnapshotInput(
        productId=PRODUCT_A, quantity=0, reservedQuantity=0, asOfDate="2026-09-03",
    )
    response = detect_stockouts(sales, inventory_snapshots=[
        same_day_zero, same_day_zero.model_copy(),
    ])
    analysis = response.products[0]
    assert len(analysis.periods) == analysis.totalSalesGapDays == 3
    assert sum(p.durationDays for p in analysis.periods) == 3
    assert sum(p.classification == "confirmed_stockout" for p in analysis.periods) == 1
    assert analysis.confirmedStockoutDays == 1


# ---------------------------------------------------------------------------
# Unknown Classification
# ---------------------------------------------------------------------------

def test_unknown_classification_when_no_corroborating_evidence_exists() -> None:
    # 2 sales dates separated by 2 missing days with no stock events or snapshots
    sales = _daily_sales(
        PRODUCT_A,
        [
            ("2026-10-01", 2),
            ("2026-10-04", 2),
        ],
    )
    resp = detect_stockouts(sales, stock_events=[], inventory_snapshots=[])
    period = resp.products[0].periods[0]
    assert period.classification == "unknown"
    assert period.confidence <= 0.40
    assert period.estimatedUnmetDemand is None
    assert any("No authoritative inventory evidence" in ev for ev in period.evidence)


# ---------------------------------------------------------------------------
# Product without Sales History but Zero Snapshot
# ---------------------------------------------------------------------------

def test_product_with_zero_snapshot_only() -> None:
    snapshots = [
        InventorySnapshotInput(
            productId=PRODUCT_B,
            quantity=0,
            reservedQuantity=0,
            asOfDate="2026-11-01",
        )
    ]
    resp = detect_stockouts(None, inventory_snapshots=snapshots)
    assert resp.productCount == 1
    analysis = resp.products[0]
    assert analysis.productId == PRODUCT_B
    assert analysis.confirmedStockoutDays == 1
    assert any("No historical sales records available" in lim for lim in analysis.limitations)


# ---------------------------------------------------------------------------
# Multi-Product Isolation
# ---------------------------------------------------------------------------

def test_multi_product_stockout_isolation() -> None:
    sales_a = _daily_sales(PRODUCT_A, [("2026-12-01", 5), ("2026-12-05", 5)])
    sales_b = _daily_sales(PRODUCT_B, [("2026-12-01", 10), ("2026-12-02", 10)])

    # Event only applies to Product A
    events = [
        StockEventInput(
            productId=PRODUCT_A,
            eventType="STOCK_IN",
            quantity=100,
            createdAt="2026-12-04 12:00:00",
        )
    ]

    resp = detect_stockouts(sales_a + sales_b, stock_events=events)
    assert resp.productCount == 2
    by_id = {p.productId: p for p in resp.products}

    assert by_id[PRODUCT_A].suspectedStockoutDays == 3
    assert by_id[PRODUCT_B].suspectedStockoutDays == 0
    assert by_id[PRODUCT_B].periods == []


# ---------------------------------------------------------------------------
# FastAPI Route Endpoints
# ---------------------------------------------------------------------------

def test_stockout_fastapi_endpoints_are_contained() -> None:
    client = TestClient(app)

    # 1. POST /stockout with empty payload
    resp = client.post("/stockout", json={"sales": [], "stockEvents": []})
    assert resp.status_code == 401

    # 2. POST /stockout/detect with valid data
    sales = _daily_sales(PRODUCT_A, [("2026-05-01", 10), ("2026-05-05", 10)])
    events = [
        {
            "productId": PRODUCT_A,
            "eventType": "STOCK_IN",
            "quantity": 50,
            "createdAt": "2026-05-04 10:00:00",
        }
    ]
    resp = client.post(
        "/stockout/detect",
        json={"sales": sales, "stockEvents": events, "baselineWindowDays": 7},
    )
    assert resp.status_code == 401

    # 3. Unauthenticated request with invalid baselineWindowDays
    resp_err = client.post("/stockout", json={"baselineWindowDays": 0})
    assert resp_err.status_code == 401


def test_current_snapshot_without_asofdate_does_not_assert_historical_stockout() -> None:
    # A product with no historical sales and a current snapshot without asOfDate
    snapshots = [
        InventorySnapshotInput(
            productId=PRODUCT_B,
            quantity=0,
            reservedQuantity=0,
            asOfDate=None,  # current snapshot
        )
    ]
    resp = detect_stockouts(None, inventory_snapshots=snapshots)
    assert resp.productCount == 1
    analysis = resp.products[0]
    # Must NOT create a period with startDate="current"
    assert all(p.startDate != "current" for p in analysis.periods)
    assert analysis.periods == []
    assert any("without a valid date" in lim for lim in analysis.limitations)


def test_normal_sales_event_does_not_falsely_trigger_suspected_stockout() -> None:
    # Steady sales: 2 units/day. Day 1 has sale, gap on Day 2..3, sale on Day 4.
    sales = _daily_sales(
        PRODUCT_A,
        [
            ("2026-05-01", 2),
            ("2026-05-04", 2),
        ],
    )
    # A normal SALE event occurred on Day 1 (as generated by sales module)
    normal_sale_event = [
        StockEventInput(
            id="sale-evt-1",
            productId=PRODUCT_A,
            eventType="SALE",
            quantity=2,
            reason="Inventory deducted for sale",
            createdAt="2026-05-01 10:00:00",
        )
    ]
    resp = detect_stockouts(sales, stock_events=normal_sale_event)
    period = resp.products[0].periods[0]
    # Normal sale must NOT be treated as exhaustion event triggering suspected_stockout
    assert period.classification == "unknown"


def test_duplicate_stock_events_are_deduplicated() -> None:
    sales = _daily_sales(PRODUCT_A, [("2026-06-01", 5), ("2026-06-05", 5)])
    dup_event = StockEventInput(
        id="dup-evt-1",
        productId=PRODUCT_A,
        eventType="STOCK_IN",
        quantity=50,
        createdAt="2026-06-04 12:00:00",
    )
    resp = detect_stockouts(sales, stock_events=[dup_event, dup_event])
    # Analyzed event count must be 1, not 2
    assert resp.analyzedEventCount == 1
    period = resp.products[0].periods[0]
    # Evidence must mention the event only once
    matching_evidence = [ev for ev in period.evidence if "dup-evt-1" in ev]
    assert len(matching_evidence) == 1


def test_malformed_stock_event_evidence_is_not_silently_skipped():
    import pytest
    with pytest.raises(ValueError, match="Malformed stock event evidence"):
        detect_stockouts([], stock_events=[{"productId": PRODUCT_A, "eventType": "STOCK_IN", "quantity": True}])
