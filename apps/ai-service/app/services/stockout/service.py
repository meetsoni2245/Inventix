"""Stockout detection and awareness service.

Implements Task 4: Stockout Detection & Awareness.
- Reuses Task 2 dataset preparation and Task 3 demand rate baselines.
- Analyzes sales gaps, stock movement events (STOCK_IN, STOCK_OUT, SALE, RETURN),
  and inventory snapshots to detect stockout periods.
- Distinguishes 'confirmed_stockout', 'suspected_stockout', 'unlikely_stockout',
  and 'unknown' based on available evidence.
- Never claims confirmed stockouts without verifiable proof.
- Transparently discloses architectural limitations regarding historical balance reconstruction.
- Does not modify business inventory, sales, or financial records.
- Operates in-memory without direct SQLite or Drizzle database access.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Mapping, Sequence
from typing import Any, Literal

import pandas as pd

from app.schemas.dataset import PreparedDemandDataset, ProductDemandSeries
from app.schemas.stockout import (
    InventorySnapshotInput,
    ProductStockoutAnalysis,
    StockEventInput,
    StockoutDetectionResponse,
    StockoutPeriod,
)
from app.services.dataset_preparation import prepare_demand_dataset
from app.services.sales_processing import SalesProcessingResult

GLOBAL_STOCKOUT_LIMITATIONS: tuple[str, ...] = (
    (
        "Inventory records in Inventix represent current point-in-time snapshots. "
        "True historical inventory availability cannot be reconstructed with mathematical certainty "
        "because stock events do not record post-transaction running balances (balance_after)."
    ),
    (
        "Direct updates to inventory via updateInventory bypass the stock_events table, "
        "allowing untracked stock level adjustments in the historical record."
    ),
    (
        "Sales records and stock events may have asynchronous timestamps when sales are recorded "
        "with historical soldAt dates while stock_events default to server creation time."
    ),
    (
        "Periods classified as 'suspected_stockout' represent strong circumstantial inferences "
        "(such as multi-day sales halts immediately resolved by recorded STOCK_IN replenishments), "
        "not guaranteed factual certainty. Gaps lacking evidence are reported as 'unknown'."
    ),
)


def detect_stockouts(
    data: (
        PreparedDemandDataset
        | ProductDemandSeries
        | pd.DataFrame
        | SalesProcessingResult
        | Sequence[Mapping[str, Any]]
        | None
    ) = None,
    *,
    stock_events: Sequence[StockEventInput | Mapping[str, Any]] | None = None,
    inventory_snapshots: Sequence[InventorySnapshotInput | Mapping[str, Any]] | None = None,
    baseline_window_days: int = 14,
) -> StockoutDetectionResponse:
    """Analyze sales observations, stock movements, and inventory snapshots for stockouts.

    Parameters
    ----------
    data : PreparedDemandDataset | ProductDemandSeries | DataFrame | Sequence | None
        Sales dataset or raw sales records (reusing Task 2).
    stock_events : Sequence[StockEventInput | Mapping] | None
        Chronological stock movement records from GET /api/stock-events.
    inventory_snapshots : Sequence[InventorySnapshotInput | Mapping] | None
        Current or historical inventory snapshot records from GET /api/inventory.
    baseline_window_days : int
        Lookback window in calendar days to calculate expected baseline daily sales rate.
    """
    if baseline_window_days < 1:
        raise ValueError("baseline_window_days must be a positive integer (>= 1)")

    dataset = _ensure_prepared_dataset(data)
    normalized_events = _normalize_stock_events(stock_events)
    normalized_snapshots = _normalize_inventory_snapshots(inventory_snapshots)

    # Group events and snapshots by productId
    events_by_product = defaultdict(list)
    for evt in normalized_events:
        events_by_product[evt.productId].append(evt)

    snapshots_by_product = defaultdict(list)
    for snap in normalized_snapshots:
        snapshots_by_product[snap.productId].append(snap)

    # Collect all unique product IDs
    all_product_ids = sorted(
        set(p.productId for p in dataset.products)
        | set(events_by_product.keys())
        | set(snapshots_by_product.keys())
    )

    product_series_by_id = {p.productId: p for p in dataset.products}
    product_analyses: list[ProductStockoutAnalysis] = []

    for product_id in all_product_ids:
        series = product_series_by_id.get(product_id)
        prod_events = events_by_product.get(product_id, [])
        prod_snapshots = snapshots_by_product.get(product_id, [])

        analysis = analyze_product_stockouts(
            product_id=product_id,
            series=series,
            events=prod_events,
            snapshots=prod_snapshots,
            baseline_window_days=baseline_window_days,
        )
        product_analyses.append(analysis)

    return StockoutDetectionResponse(
        timezone="UTC",
        dateGrain="calendar-day",
        productCount=len(product_analyses),
        analyzedEventCount=len(normalized_events),
        products=product_analyses,
        notes=list(GLOBAL_STOCKOUT_LIMITATIONS),
    )


def analyze_product_stockouts(
    product_id: str,
    series: ProductDemandSeries | None,
    events: list[StockEventInput],
    snapshots: list[InventorySnapshotInput],
    baseline_window_days: int = 14,
) -> ProductStockoutAnalysis:
    """Analyze stockout evidence for a single product."""
    limitations: list[str] = []

    # If no sales history exists
    if series is None or series.observationCount == 0 or not series.firstObservedDate:
        # Check if we have an inventory snapshot of 0 with a valid asOfDate
        zero_snapshots = [s for s in snapshots if s.quantity <= 0]
        periods: list[StockoutPeriod] = []
        for s in zero_snapshots:
            snap_date = _utc_date_str(s.asOfDate)
            if snap_date:
                periods.append(
                    StockoutPeriod(
                        startDate=snap_date,
                        endDate=snap_date,
                        durationDays=1,
                        classification="confirmed_stockout",
                        confidence=0.95,
                        evidence=[f"Inventory snapshot explicitly reported 0 quantity on {snap_date}."],
                        estimatedUnmetDemand=None,
                    )
                )
            else:
                limitations.append(
                    f"Current inventory snapshot shows {s.quantity} units on hand, but lacks a historical "
                    "asOfDate timestamp; historical stockout periods cannot be asserted."
                )
        limitations.append("No historical sales records available to evaluate sales gaps or estimate unmet demand.")
        return ProductStockoutAnalysis(
            productId=product_id,
            analyzedSpanDays=len(periods),
            totalSalesGapDays=0,
            confirmedStockoutDays=len(periods) if periods and periods[0].classification == "confirmed_stockout" else 0,
            suspectedStockoutDays=0,
            totalEstimatedUnmetDemand=0.0,
            periods=periods,
            limitations=limitations,
        )

    # Map events by UTC calendar date
    events_by_date = defaultdict(list)
    for evt in events:
        evt_date = _utc_date_str(evt.createdAt)
        if evt_date:
            events_by_date[evt_date].append(evt)

    # Map snapshots by UTC calendar date
    snapshots_by_date = {}
    for snap in snapshots:
        snap_date = _utc_date_str(snap.asOfDate)
        if snap_date:
            snapshots_by_date[snap_date] = snap

    # Identify contiguous sales gap intervals from Task 2 missingDates
    gap_intervals = _group_contiguous_dates(series.missingDates)
    periods: list[StockoutPeriod] = []

    confirmed_days = 0
    suspected_days = 0
    total_unmet = 0.0

    # Build observation quantity lookup
    obs_by_date = {obs.date: obs.observedQuantity for obs in series.observations}

    for start_str, end_str, gap_days in gap_intervals:
        # 1. Calculate baseline daily rate prior to this gap
        baseline_rate = _calculate_prior_velocity(
            obs_by_date=obs_by_date,
            gap_start=start_str,
            window_days=baseline_window_days,
            first_observed_date=series.firstObservedDate,
        )

        # 2. Evaluate Evidence for this gap
        period = _classify_gap_period(
            start_str=start_str,
            end_str=end_str,
            gap_days=gap_days,
            baseline_rate=baseline_rate,
            events_by_date=events_by_date,
            snapshots_by_date=snapshots_by_date,
        )
        periods.append(period)

        if period.classification == "confirmed_stockout":
            confirmed_days += period.durationDays
            if period.estimatedUnmetDemand:
                total_unmet += period.estimatedUnmetDemand
        elif period.classification == "suspected_stockout":
            suspected_days += period.durationDays
            if period.estimatedUnmetDemand:
                total_unmet += period.estimatedUnmetDemand

    # Add product-level limitation disclosures
    if len(events) == 0:
        limitations.append("No stock movement events provided; gaps evaluated without replenishment context.")
    if len(snapshots) == 0:
        limitations.append("No on-hand inventory snapshots provided; periods cannot be confirmed via direct balance verification.")

    return ProductStockoutAnalysis(
        productId=product_id,
        analyzedSpanDays=series.historySpanDays,
        totalSalesGapDays=len(series.missingDates),
        confirmedStockoutDays=confirmed_days,
        suspectedStockoutDays=suspected_days,
        totalEstimatedUnmetDemand=round(total_unmet, 2),
        periods=periods,
        limitations=limitations,
    )


def _classify_gap_period(
    start_str: str,
    end_str: str,
    gap_days: int,
    baseline_rate: float,
    events_by_date: dict[str, list[StockEventInput]],
    snapshots_by_date: dict[str, InventorySnapshotInput],
) -> StockoutPeriod:
    """Classify a single contiguous zero-sales gap using available physical evidence."""
    evidence: list[str] = []
    classification: Literal["confirmed_stockout", "suspected_stockout", "unlikely_stockout", "unknown"] = "unknown"
    confidence: float = 0.3

    gap_start_ts = pd.Timestamp(start_str)
    gap_end_ts = pd.Timestamp(end_str)

    # 1. Check for Confirmatory Proof (Inventory Snapshot == 0 during or at start of gap)
    confirmed_snapshot = False
    for snap_date, snap in snapshots_by_date.items():
        snap_ts = pd.Timestamp(snap_date)
        if gap_start_ts <= snap_ts <= gap_end_ts:
            available = snap.quantity - snap.reservedQuantity
            if available <= 0:
                classification = "confirmed_stockout"
                confidence = 0.95
                evidence.append(
                    f"Inventory snapshot on {snap_date} verified 0 available units "
                    f"(on-hand: {snap.quantity}, reserved: {snap.reservedQuantity})."
                )
                confirmed_snapshot = True
                break
            elif available > 0:
                # Stock was demonstrably on the shelf!
                classification = "unlikely_stockout"
                confidence = 0.85
                evidence.append(
                    f"Inventory snapshot on {snap_date} verified {available} available units in stock; "
                    "lack of sales represents genuine zero customer demand."
                )
                break

    # 2. Check for Explicit Stock Event Reasons during the gap
    if not confirmed_snapshot and classification != "unlikely_stockout":
        for offset in range((gap_end_ts - gap_start_ts).days + 1):
            cur_date = (gap_start_ts + pd.Timedelta(days=offset)).strftime("%Y-%m-%d")
            for evt in events_by_date.get(cur_date, []):
                reason_lower = (evt.reason or "").lower()
                if any(kw in reason_lower for kw in ("stockout", "out of stock", "zero inventory", "depleted")):
                    classification = "confirmed_stockout"
                    confidence = 0.95
                    evidence.append(
                        f"Stock event {evt.id or ''} on {cur_date} explicitly reported stockout: '{evt.reason}'."
                    )
                    break

    # 3. Check for Corroborating Circumstantial Signals (Replenishment Event ending the gap)
    if classification == "unknown":
        # Check for STOCK_IN or RETURN on gap_end or gap_end + 1 day
        resumption_date_1 = gap_end_ts.strftime("%Y-%m-%d")
        resumption_date_2 = (gap_end_ts + pd.Timedelta(days=1)).strftime("%Y-%m-%d")

        restock_events = [
            evt
            for d in (resumption_date_1, resumption_date_2)
            for evt in events_by_date.get(d, [])
            if evt.eventType.upper().replace("-", "_") in ("STOCK_IN", "RETURN")
        ]

        if restock_events and baseline_rate > 0.2:
            # Significant prior demand abruptly halted and only resumed when stock arrived
            classification = "suspected_stockout"
            confidence = min(0.85, 0.60 + 0.05 * min(5, gap_days))
            for r_evt in restock_events:
                evidence.append(
                    f"Replenishment {r_evt.eventType} of {r_evt.quantity} units logged on "
                    f"{_utc_date_str(r_evt.createdAt)} (Event ID: {r_evt.id or 'N/A'}), "
                    "ending the zero-sales gap."
                )
            evidence.append(f"Preceding daily sales velocity was {baseline_rate:.2f} units/day.")

    # 4. Check for Exhaustion Event immediately preceding gap
    if classification == "unknown":
        pre_gap_date = (gap_start_ts - pd.Timedelta(days=1)).strftime("%Y-%m-%d")
        exhaustion_events = [
            evt
            for evt in events_by_date.get(pre_gap_date, [])
            if evt.eventType.upper().replace("-", "_") == "STOCK_OUT"
        ]
        if exhaustion_events and baseline_rate > 0.5:
            classification = "suspected_stockout"
            confidence = 0.70
            for ex_evt in exhaustion_events:
                evidence.append(
                    f"Significant stock deduction STOCK_OUT of {ex_evt.quantity} units "
                    f"occurred immediately before gap on {pre_gap_date}."
                )

    # 5. Default Unknown when no corroboration exists
    if classification == "unknown":
        if baseline_rate >= 2.0 and gap_days >= 3:
            # High historical velocity making prolonged inactivity suspicious, but unconfirmed
            confidence = 0.50
            evidence.append(
                f"Prolonged {gap_days}-day sales halt is statistically suspicious given prior sales rate "
                f"of {baseline_rate:.2f} units/day, but lacks recorded stock movement events to verify."
            )
        else:
            confidence = 0.25
            evidence.append(
                f"No stock movement events or inventory snapshots available around {start_str} to {end_str}. "
                "Gap could represent natural customer inactivity or an unrecorded stockout."
            )

    # Calculate estimated unmet demand
    estimated_unmet: float | None = None
    if classification in ("confirmed_stockout", "suspected_stockout") and baseline_rate > 0.0:
        estimated_unmet = round(baseline_rate * gap_days, 2)

    return StockoutPeriod(
        startDate=start_str,
        endDate=end_str,
        durationDays=gap_days,
        classification=classification,
        confidence=round(confidence, 2),
        evidence=evidence,
        estimatedUnmetDemand=estimated_unmet,
    )


def _calculate_prior_velocity(
    obs_by_date: dict[str, int],
    gap_start: str,
    window_days: int,
    first_observed_date: str,
) -> float:
    """Calculate moving average daily rate in the lookback window immediately before gap_start."""
    gap_start_ts = pd.Timestamp(gap_start)
    first_ts = pd.Timestamp(first_observed_date)

    lookback_end_ts = gap_start_ts - pd.Timedelta(days=1)
    if lookback_end_ts < first_ts:
        return 0.0

    lookback_start_ts = max(first_ts, lookback_end_ts - pd.Timedelta(days=window_days - 1))
    calendar_days = (lookback_end_ts - lookback_start_ts).days + 1
    if calendar_days < 1:
        return 0.0

    total_qty = 0
    cur = lookback_start_ts
    while cur <= lookback_end_ts:
        d_str = cur.strftime("%Y-%m-%d")
        total_qty += obs_by_date.get(d_str, 0)
        cur += pd.Timedelta(days=1)

    rate = total_qty / calendar_days
    return float(rate) if math.isfinite(rate) and rate >= 0.0 else 0.0


def _group_contiguous_dates(dates: list[str]) -> list[tuple[str, str, int]]:
    """Group sorted calendar date strings into contiguous (start, end, duration) intervals."""
    if not dates:
        return []

    sorted_dates = sorted(set(dates))
    intervals: list[tuple[str, str, int]] = []

    current_start = pd.Timestamp(sorted_dates[0])
    current_end = current_start

    for d_str in sorted_dates[1:]:
        ts = pd.Timestamp(d_str)
        if (ts - current_end).days == 1:
            current_end = ts
        else:
            span = (current_end - current_start).days + 1
            intervals.append(
                (current_start.strftime("%Y-%m-%d"), current_end.strftime("%Y-%m-%d"), span)
            )
            current_start = ts
            current_end = ts

    span = (current_end - current_start).days + 1
    intervals.append(
        (current_start.strftime("%Y-%m-%d"), current_end.strftime("%Y-%m-%d"), span)
    )
    return intervals


def _utc_date_str(value: Any) -> str | None:
    """Normalize any timestamp or date value to UTC YYYY-MM-DD string."""
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return None
    try:
        ts = pd.Timestamp(value)
        if pd.isna(ts):
            return None
        if ts.tzinfo is not None:
            ts = ts.tz_convert("UTC")
        return ts.strftime("%Y-%m-%d")
    except Exception:
        return None


def _normalize_stock_events(
    events: Sequence[StockEventInput | Mapping[str, Any]] | None,
) -> list[StockEventInput]:
    """Parse and validate incoming stock events safely without raising on minor discrepancies."""
    if not events:
        return []
    normalized: list[StockEventInput] = []
    seen_ids: set[str] = set()
    for item in events:
        evt: StockEventInput | None = None
        if isinstance(item, StockEventInput):
            evt = item
        elif isinstance(item, Mapping):
            try:
                evt = StockEventInput(**dict(item))
            except Exception:
                continue
        if evt is not None:
            if evt.id is not None:
                evt_id_str = str(evt.id)
                if evt_id_str in seen_ids:
                    continue
                seen_ids.add(evt_id_str)
            normalized.append(evt)
    return normalized


def _normalize_inventory_snapshots(
    snapshots: Sequence[InventorySnapshotInput | Mapping[str, Any]] | None,
) -> list[InventorySnapshotInput]:
    """Parse and validate incoming inventory snapshots safely."""
    if not snapshots:
        return []
    normalized: list[InventorySnapshotInput] = []
    for item in snapshots:
        if isinstance(item, InventorySnapshotInput):
            normalized.append(item)
        elif isinstance(item, Mapping):
            try:
                normalized.append(InventorySnapshotInput(**dict(item)))
            except Exception:
                continue
    return normalized


def _ensure_prepared_dataset(
    data: (
        PreparedDemandDataset
        | ProductDemandSeries
        | pd.DataFrame
        | SalesProcessingResult
        | Sequence[Mapping[str, Any]]
        | None
    ),
) -> PreparedDemandDataset:
    """Normalize input into a PreparedDemandDataset, reusing Task 2."""
    if data is None:
        return prepare_demand_dataset([])
    if isinstance(data, PreparedDemandDataset):
        return data
    if isinstance(data, ProductDemandSeries):
        return PreparedDemandDataset(
            timezone="UTC",
            dateGrain="calendar-day",
            productCount=1,
            products=[data],
            notes=[f"Single product series for {data.productId}."],
        )
    return prepare_demand_dataset(data)
