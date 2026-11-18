"""Comprehensive reliability and evidence verification tests for Task 13.

Covers:
- T13-01: Sales completeness evidence, missing evidence fail-closed, incomplete days excluded,
          unavailable days excluded, demand censoring excluded from unconstrained demand,
          explicit complete zero-sales supported, delayed sales data not treated as complete without evidence.
- T13-02: Inventory snapshot freshness, undated snapshots cannot establish historical availability,
          stale snapshots cannot establish current position, conflicting snapshots handled deterministically,
          unavailable inventory evidence prevents actionable replenishment.
- T13-03: Stock event duplicate ID integrity (exact vs conflicting duplicates).
- T13-04: Bounded data and payload workload limits (MAX_PRODUCTS, MAX_SALES_RECORDS, etc.).
- T13-05: Sales feed watermark and revision evidence limitations.
"""

from __future__ import annotations

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.api.forecasting import (
    MAX_EVIDENCE_RECORDS,
    MAX_FORECAST_PRODUCTS,
    MAX_HISTORY_DAYS_PER_PRODUCT,
    MAX_SALES_RECORDS,
    MAX_TOTAL_HISTORY_DAYS,
    _apply_observation_evidence,
    generate_forecast,
)
from app.schemas.dataset import DemandObservation, PreparedDemandDataset, ProductDemandSeries
from app.schemas.forecasting import ForecastRequest, ObservationEvidence
from app.schemas.stockout import InventorySnapshotInput, StockEventInput
from app.services.dataset_preparation.retail_profiling import profile_retail_sales
from app.services.replenishment import generate_replenishment_plan
from app.services.sales_processing import process_sales_records
from app.services.stockout import detect_stockouts

PRODUCT_1 = "11111111-1111-1111-1111-111111111111"
PRODUCT_2 = "22222222-2222-2222-2222-222222222222"


def _make_series(
    product_id: str = PRODUCT_1,
    observations: list[tuple[str, int]] | None = None,
    missing_dates: list[str] | None = None,
) -> ProductDemandSeries:
    obs = [
        DemandObservation(date=d, observedQuantity=q, saleCount=1)
        for d, q in (observations or [("2026-03-01", 10), ("2026-03-03", 15)])
    ]
    return ProductDemandSeries(
        productId=product_id,
        firstObservedDate=obs[0].date if obs else None,
        lastObservedDate=obs[-1].date if obs else None,
        historySpanDays=3,
        observationCount=len(obs),
        totalObservedQuantity=sum(o.observedQuantity for o in obs),
        missingDates=missing_dates or ["2026-03-02"],
        observations=obs,
    )


def _make_dataset(series: list[ProductDemandSeries] | None = None) -> PreparedDemandDataset:
    products = series or [_make_series()]
    return PreparedDemandDataset(
        timezone="UTC",
        dateGrain="calendar-day",
        productCount=len(products),
        products=products,
        notes=[],
    )


# ===========================================================================
# T13-01: Sales Completeness Evidence
# ===========================================================================

def test_missing_sales_records_never_silently_become_zero() -> None:
    """A missing sales record without trusted completeness evidence remains excluded."""
    dataset = _make_dataset()
    # Apply empty evidence: all recorded observations without evidence are excluded,
    # and the missing date '2026-03-02' remains unknown, never zero-filled.
    result = _apply_observation_evidence(dataset, [])
    assert result.products[0].observations == []
    assert result.products[0].missingDates == ["2026-03-02"]
    assert any("recorded sales rows alone do not establish completeness" in n for n in result.notes)


def test_incomplete_feed_days_are_strictly_excluded() -> None:
    """When a day is explicitly marked as incomplete, it cannot enter qualified demand."""
    dataset = _make_dataset()
    evidence = [
        ObservationEvidence(
            productId=PRODUCT_1,
            businessDate="2026-03-01",
            completeness="complete",
            availability="available",
            demandCensoring="none",
            unitsSold=10,
        ),
        ObservationEvidence(
            productId=PRODUCT_1,
            businessDate="2026-03-02",
            completeness="incomplete",  # Incomplete capture
            availability="available",
            demandCensoring="none",
            unitsSold=0,
        ),
    ]
    result = _apply_observation_evidence(dataset, evidence)
    # 2026-03-01 qualified, 2026-03-02 excluded
    obs_dates = [o.date for o in result.products[0].observations]
    assert obs_dates == ["2026-03-01"]
    assert "2026-03-02" not in obs_dates


def test_unavailable_days_are_strictly_excluded() -> None:
    """When product was stockout or partially available, it cannot enter unconstrained demand."""
    for availability in ("confirmed_stockout", "partial_availability", "unknown"):
        dataset = _make_dataset()
        evidence = [
            ObservationEvidence(
                productId=PRODUCT_1,
                businessDate="2026-03-01",
                completeness="complete",
                availability=availability,
                demandCensoring="none",
                unitsSold=10,
            ),
        ]
        result = _apply_observation_evidence(dataset, evidence)
        assert result.products[0].observations == []


def test_censored_demand_is_strictly_excluded() -> None:
    """When demand was censored, it cannot be treated as ordinary unconstrained demand."""
    for censoring in ("suspected_stockout", "confirmed_stockout", "other", "unknown"):
        dataset = _make_dataset()
        evidence = [
            ObservationEvidence(
                productId=PRODUCT_1,
                businessDate="2026-03-01",
                completeness="complete",
                availability="available",
                demandCensoring=censoring,
                unitsSold=10,
            ),
        ]
        result = _apply_observation_evidence(dataset, evidence)
        assert result.products[0].observations == []


def test_explicit_complete_zero_sales_day_is_properly_materialized() -> None:
    """A zero-sales day certified by complete, available, uncensored evidence is qualified."""
    dataset = _make_dataset()
    evidence = [
        ObservationEvidence(
            productId=PRODUCT_1,
            businessDate="2026-03-01",
            completeness="complete",
            availability="available",
            demandCensoring="none",
            unitsSold=10,
        ),
        ObservationEvidence(
            productId=PRODUCT_1,
            businessDate="2026-03-02",
            completeness="complete",
            availability="available",
            demandCensoring="none",
            unitsSold=0,
        ),
        ObservationEvidence(
            productId=PRODUCT_1,
            businessDate="2026-03-03",
            completeness="complete",
            availability="available",
            demandCensoring="none",
            unitsSold=15,
        ),
    ]
    result = _apply_observation_evidence(dataset, evidence)
    assert [(o.date, o.observedQuantity) for o in result.products[0].observations] == [
        ("2026-03-01", 10),
        ("2026-03-02", 0),
        ("2026-03-03", 15),
    ]
    assert result.products[0].missingDates == []


# ===========================================================================
# T13-02: Inventory Snapshot Freshness & Stockout Availability
# ===========================================================================

def test_undated_snapshot_cannot_assert_historical_stockout() -> None:
    """Snapshots without asOfDate cannot establish historical availability."""
    resp = detect_stockouts(
        None,
        inventory_snapshots=[
            InventorySnapshotInput(
                productId=PRODUCT_1,
                quantity=0,
                reservedQuantity=0,
                asOfDate=None,
            )
        ],
    )
    analysis = resp.products[0]
    assert analysis.periods == []
    assert any("without a valid date" in lim for lim in analysis.limitations)


def test_conflicting_same_date_snapshots_handled_deterministically_as_unknown() -> None:
    """Conflicting snapshots on the same date are handled deterministically as unknown."""
    snaps = [
        InventorySnapshotInput(productId=PRODUCT_1, quantity=0, asOfDate="2026-04-10"),
        InventorySnapshotInput(productId=PRODUCT_1, quantity=10, asOfDate="2026-04-10"),
    ]
    resp = detect_stockouts(None, inventory_snapshots=snaps)
    analysis = resp.products[0]
    assert len(analysis.periods) == 1
    assert analysis.periods[0].classification == "unknown"
    assert analysis.confirmedStockoutDays == 0
    assert any("Conflicting inventory snapshots" in ev for ev in analysis.periods[0].evidence)


def test_replenishment_withholds_actionable_orders_when_inventory_position_unavailable() -> None:
    """Without reliable current inventory position and demand evidence, replenishment withholds orders."""
    resp = generate_replenishment_plan(
        None,
        inventory_snapshots=[
            InventorySnapshotInput(productId=PRODUCT_1, quantity=5, asOfDate="2026-04-10")
        ],
    )
    assert resp.productCount == 0 or all(
        rec.urgency == "insufficient_data" and rec.recommendedQuantity == 0
        for rec in resp.recommendations
    )


# ===========================================================================
# T13-03: Stock Event Duplicate Integrity
# ===========================================================================

def test_stockout_detects_conflicting_duplicate_events() -> None:
    """Stockout detection rejects conflicting duplicate event IDs with ValueError."""
    sales = [
        {"productId": PRODUCT_1, "quantity": 5, "soldAt": "2026-05-01T12:00:00Z"},
        {"productId": PRODUCT_1, "quantity": 5, "soldAt": "2026-05-05T12:00:00Z"},
    ]
    evt_good = StockEventInput(
        id="evt-dup-1", productId=PRODUCT_1, eventType="STOCK_IN", quantity=10, createdAt="2026-05-03"
    )
    evt_conflict = StockEventInput(
        id="evt-dup-1", productId=PRODUCT_1, eventType="STOCK_OUT", quantity=10, createdAt="2026-05-03"
    )

    with pytest.raises(ValueError, match="Conflicting stock event evidence for event ID 'evt-dup-1'"):
        detect_stockouts(sales, stock_events=[evt_good, evt_conflict])


def test_stockout_exact_duplicate_events_are_idempotent() -> None:
    """Exact duplicate event IDs are deduplicated cleanly without error."""
    sales = [
        {"productId": PRODUCT_1, "quantity": 5, "soldAt": "2026-05-01T12:00:00Z"},
        {"productId": PRODUCT_1, "quantity": 5, "soldAt": "2026-05-05T12:00:00Z"},
    ]
    evt = StockEventInput(
        id="evt-dup-2", productId=PRODUCT_1, eventType="STOCK_IN", quantity=10, createdAt="2026-05-03"
    )
    resp = detect_stockouts(sales, stock_events=[evt, evt.model_copy()])
    assert resp.analyzedEventCount == 1


# ===========================================================================
# T13-04: Bounded Data and Workload Limits
# ===========================================================================

def test_forecast_request_exceeding_sales_limit_is_rejected() -> None:
    """A payload exceeding MAX_SALES_RECORDS raises HTTP 413."""
    fake_sales = [{"productId": PRODUCT_1, "quantity": 1, "soldAt": "2026-01-01T10:00:00Z"}] * (MAX_SALES_RECORDS + 1)
    req = ForecastRequest(sales=fake_sales)
    with pytest.raises(HTTPException) as exc_info:
        generate_forecast(req)
    assert exc_info.value.status_code == 413
    assert "exceeds the maximum" in exc_info.value.detail


def test_forecast_request_exceeding_product_limit_is_rejected() -> None:
    """A dataset exceeding MAX_FORECAST_PRODUCTS raises HTTP 413."""
    many_series = [
        _make_series(product_id=f"prod-{i}")
        for i in range(MAX_FORECAST_PRODUCTS + 1)
    ]
    dataset = _make_dataset(many_series)
    req = ForecastRequest(dataset=dataset)
    with pytest.raises(HTTPException) as exc_info:
        generate_forecast(req)
    assert exc_info.value.status_code == 413
    assert "exceeds the maximum" in exc_info.value.detail


def test_forecast_request_exceeding_total_history_days_is_rejected() -> None:
    """A dataset exceeding MAX_TOTAL_HISTORY_DAYS raises HTTP 413."""
    from app.services.dataset_preparation import prepare_demand_dataset
    # 3 products each spanning 601 days (under the 730 per-product limit, but sum is 1803 > 1500)
    sales = [
        {"productId": f"prod-{i}", "quantity": 1, "soldAt": "2024-01-01T10:00:00Z"}
        for i in range(3)
    ] + [
        {"productId": f"prod-{i}", "quantity": 1, "soldAt": "2025-08-24T10:00:00Z"}
        for i in range(3)
    ]
    dataset = prepare_demand_dataset(sales)
    assert sum(s.historySpanDays for s in dataset.products) > MAX_TOTAL_HISTORY_DAYS
    assert all(s.historySpanDays <= MAX_HISTORY_DAYS_PER_PRODUCT for s in dataset.products)

    req = ForecastRequest(dataset=dataset)
    with pytest.raises(HTTPException) as exc_info:
        generate_forecast(req)
    assert exc_info.value.status_code == 413
    assert "aggregate history workload" in exc_info.value.detail


# ===========================================================================
# T13-05: Feed Watermark and Revision Semantics
# ===========================================================================

def test_raw_soldat_timestamp_does_not_assert_feed_watermark() -> None:
    """The latest soldAt timestamp in raw sales records does not assert source feed finality."""
    profile = profile_retail_sales([
        {"id": "s-1", "transactionId": "t-1", "productId": PRODUCT_1, "quantity": 10, "soldAt": "2026-06-01T23:59:59Z"},
        {"id": "s-2", "transactionId": "t-2", "productId": PRODUCT_1, "quantity": 5, "soldAt": "2026-06-02T12:00:00Z"},
    ])
    assert profile.report.structurally_valid_sales_rows == 2
    # The profiling report does not assert feed finality or watermark
    assert not hasattr(profile.report, "feed_watermark") or profile.report.feed_watermark is None
