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
        # Reconcile point observations by date. Repeated identical balances are
        # one observation; conflicting balances cannot establish availability.
        snapshots_by_date = _unique_snapshots_by_date(snapshots)
        periods: list[StockoutPeriod] = []
        for snap_date, dated_snapshots in sorted(snapshots_by_date.items()):
            if len(dated_snapshots) > 1:
                periods.append(_make_daily_period(
                    snap_date, "unknown", 0.25,
                    ["Conflicting inventory snapshots exist for this date; availability is unknown."],
                ))
                continue
            snapshot = dated_snapshots[0]
            available = snapshot.quantity - snapshot.reservedQuantity
            if available <= 0:
                periods.append(
                    StockoutPeriod(
                        startDate=snap_date,
                        endDate=snap_date,
                        durationDays=1,
                        classification="confirmed_stockout",
                        confidence=0.95,
                        evidence=[f"Inventory snapshot on {snap_date} reported 0 available units."],
                        estimatedUnmetDemand=None,
                    )
                )
            else:
                periods.append(_make_daily_period(
                    snap_date, "unlikely_stockout", 0.85,
                    [f"Inventory snapshot on {snap_date} reported {available} available units."],
                ))
        if len(periods) < len(snapshots):
            limitations.append(
                "Snapshots without a valid date or additional same-date snapshots were not counted as separate dates."
            )
        limitations.append(
            "No historical sales observations establish a calendar-day demand rate; unmet-demand estimates are unavailable."
        )
        limitations.append("No historical sales records available to evaluate sales gaps or estimate unmet demand.")
        return ProductStockoutAnalysis(
            productId=product_id,
            analyzedSpanDays=len(periods),
            totalSalesGapDays=0,
            confirmedStockoutDays=sum(p.classification == "confirmed_stockout" for p in periods),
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
    snapshots_by_date = _unique_snapshots_by_date(snapshots)

    # Identify contiguous sales gap intervals from Task 2 missingDates
    gap_intervals = _group_contiguous_dates(series.missingDates)
    periods: list[StockoutPeriod] = []

    confirmed_days = 0
    suspected_days = 0
    total_unmet = 0.0

    for start_str, end_str, gap_days in gap_intervals:
        # Point-in-time snapshots are scoped to their own dates. Preserve
        # the legacy event-based period grouping when no snapshot intersects.
        gap_days_list = _date_strings_in_range(start_str, end_str)
        has_gap_snapshot = any(snapshots_by_date.get(day) for day in gap_days_list)
        gap_periods: list[StockoutPeriod] = []
        if not has_gap_snapshot:
            gap_periods.append(_classify_gap_period(
                start_str=start_str,
                end_str=end_str,
                gap_days=gap_days,
                events_by_date=events_by_date,
            ))
        else:
            # A point snapshot supports only its own date. The other dates in
            # the same gap remain unknown; event fragments cannot extend it.
            gap_start_ts = pd.Timestamp(start_str)
            for offset in range(gap_days):
                day = (gap_start_ts + pd.Timedelta(days=offset)).strftime("%Y-%m-%d")
                date_snapshots = snapshots_by_date.get(day, [])
                if date_snapshots:
                    if len(date_snapshots) == 1:
                        snapshot = date_snapshots[0]
                        available = snapshot.quantity - snapshot.reservedQuantity
                        classification = "confirmed_stockout" if available <= 0 else "unlikely_stockout"
                        description = (
                            f"Inventory snapshot on {day} reported 0 available units "
                            f"(on-hand: {snapshot.quantity}, reserved: {snapshot.reservedQuantity})."
                            if available <= 0
                            else f"Inventory snapshot on {day} reported {available} available units."
                        )
                        period = _make_daily_period(day, classification, 0.95 if available <= 0 else 0.85, [description])
                    else:
                        period = _make_daily_period(
                            day, "unknown", 0.25,
                            ["Conflicting inventory snapshots exist for this date; availability is unknown."],
                        )
                else:
                    period = _make_daily_period(
                        day, "unknown", 0.25,
                        ["A point-in-time inventory snapshot on another date does not establish availability for this date."],
                    )
                gap_periods.append(period)

        for period in gap_periods:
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
    if gap_intervals:
        limitations.append(
            "Calendar-day demand rates cannot be established without explicit completeness evidence; "
            "period unmet-demand estimates are unavailable and the aggregate zero is a compatibility placeholder."
        )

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
    events_by_date: dict[str, list[StockEventInput]],
) -> StockoutPeriod:
    """Classify a single contiguous zero-sales gap using available physical evidence."""
    evidence: list[str] = []
    classification: Literal["confirmed_stockout", "suspected_stockout", "unlikely_stockout", "unknown"] = "unknown"
    confidence: float = 0.3

    gap_start_ts = pd.Timestamp(start_str)
    gap_end_ts = pd.Timestamp(end_str)

    # Free-text descriptions are diagnostic only; event reason text is not
    # authoritative inventory evidence and can never confirm a stockout.
    for offset in range((gap_end_ts - gap_start_ts).days + 1):
        cur_date = (gap_start_ts + pd.Timedelta(days=offset)).strftime("%Y-%m-%d")
        if any(_has_stockout_language(evt.reason) for evt in events_by_date.get(cur_date, [])):
            evidence.append(
                f"An event description on {cur_date} contains stockout-related wording; "
                "free text is unverified and was not used as proof."
            )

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

        if restock_events:
            # This movement pattern is a heuristic signal only; event history
            # does not establish a running inventory balance.
            classification = "suspected_stockout"
            confidence = 0.60
            for r_evt in restock_events:
                evidence.append(
                    f"Replenishment {r_evt.eventType} of {r_evt.quantity} units logged on "
                    f"{_utc_date_str(r_evt.createdAt)} (Event ID: {r_evt.id or 'N/A'}); "
                    "this partial movement is heuristic and does not establish historical availability."
                )

    # 4. Check for Exhaustion Event immediately preceding gap
    if classification == "unknown":
        pre_gap_date = (gap_start_ts - pd.Timedelta(days=1)).strftime("%Y-%m-%d")
        exhaustion_events = [
            evt
            for evt in events_by_date.get(pre_gap_date, [])
            if evt.eventType.upper().replace("-", "_") == "STOCK_OUT"
        ]
        if exhaustion_events:
            classification = "suspected_stockout"
            confidence = 0.55
            for ex_evt in exhaustion_events:
                evidence.append(
                    f"A partial STOCK_OUT movement of {ex_evt.quantity} units occurred immediately "
                    f"before the gap on {pre_gap_date}; it does not establish a zero balance."
                )

    # 5. Default Unknown when no corroboration exists
    if classification == "unknown":
        confidence = 0.25
        evidence.append(
            f"No authoritative inventory evidence establishes availability around {start_str} to {end_str}; "
            "the gap remains unknown."
        )

    # Calculate estimated unmet demand
    estimated_unmet: float | None = None
    if classification in ("confirmed_stockout", "suspected_stockout"):
        evidence.append(
            "Unmet demand was not estimated because the request lacks evidence for a complete calendar-day demand denominator."
        )

    return StockoutPeriod(
        startDate=start_str,
        endDate=end_str,
        durationDays=gap_days,
        classification=classification,
        confidence=round(confidence, 2),
        evidence=evidence,
        estimatedUnmetDemand=estimated_unmet,
    )


def _unique_snapshots_by_date(
    snapshots: Sequence[InventorySnapshotInput],
) -> dict[str, list[InventorySnapshotInput]]:
    """Deduplicate identical point balances and retain distinct same-day balances as conflicts."""
    grouped: dict[str, dict[tuple[int, int], InventorySnapshotInput]] = defaultdict(dict)
    for snapshot in snapshots:
        snapshot_date = _utc_date_str(snapshot.asOfDate)
        if snapshot_date is None:
            continue
        balance = (snapshot.quantity, snapshot.reservedQuantity)
        grouped[snapshot_date].setdefault(balance, snapshot)
    return {snapshot_date: list(balances.values()) for snapshot_date, balances in grouped.items()}


def _make_daily_period(
    day: str,
    classification: Literal["confirmed_stockout", "suspected_stockout", "unlikely_stockout", "unknown"],
    confidence: float,
    evidence: list[str],
) -> StockoutPeriod:
    return StockoutPeriod(
        startDate=day, endDate=day, durationDays=1,
        classification=classification, confidence=confidence,
        evidence=evidence, estimatedUnmetDemand=None,
    )


def _date_strings_in_range(start_str: str, end_str: str) -> list[str]:
    start, end = pd.Timestamp(start_str), pd.Timestamp(end_str)
    return [(start + pd.Timedelta(days=offset)).strftime("%Y-%m-%d") for offset in range((end - start).days + 1)]


def _has_stockout_language(reason: str | None) -> bool:
    reason_lower = (reason or "").lower()
    return any(keyword in reason_lower for keyword in ("stockout", "out of stock", "zero inventory", "depleted"))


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


def _canonical_event_type(event_type: Any) -> str | None:
    """Normalize event type canonically matching existing stockout heuristics."""
    if not isinstance(event_type, str):
        return None
    return event_type.strip().upper().replace("-", "_")


def _timestamps_conflict(val1: Any, val2: Any) -> bool:
    """Compare two timestamps for duplicate integrity.

    Returns True if timestamps conflict (represent different instants or incompatible
    timezone awareness), False if identical or both None.
    """
    if (val1 is None) != (val2 is None):
        return True
    if val1 is None and val2 is None:
        return False
    try:
        ts1 = pd.Timestamp(val1)
        ts2 = pd.Timestamp(val2)
        if pd.isna(ts1) or pd.isna(ts2):
            return True
        # If timezone awareness differs (one naive, one aware), do not assume a timezone
        if (ts1.tzinfo is None) != (ts2.tzinfo is None):
            return True
        if ts1.tzinfo is not None:
            return ts1.tz_convert("UTC") != ts2.tz_convert("UTC")
        return ts1 != ts2
    except Exception:
        return val1 != val2


def _is_conflicting_stock_event(evt: StockEventInput, existing: StockEventInput) -> bool:
    """Determine whether two stock events sharing an ID have conflicting attributes."""
    if evt.productId != existing.productId:
        return True
    if _canonical_event_type(evt.eventType) != _canonical_event_type(existing.eventType):
        return True
    if evt.quantity != existing.quantity:
        return True
    if _timestamps_conflict(evt.createdAt, existing.createdAt):
        return True
    if evt.reason != existing.reason:
        return True
    return False


def _normalize_stock_events(
    events: Sequence[StockEventInput | Mapping[str, Any]] | None,
) -> list[StockEventInput]:
    """Parse all supplied evidence; malformed records fail the request explicitly.

    Exact duplicate event IDs are handled idempotently. Conflicting duplicate event IDs
    (differing in product, event type, quantity, timestamp, or other material fields)
    are rejected explicitly to ensure deterministic, order-independent processing.
    """
    if not events:
        return []
    normalized: list[StockEventInput] = []
    seen_events_by_id: dict[str, StockEventInput] = {}
    for item in events:
        evt: StockEventInput | None = None
        if isinstance(item, StockEventInput):
            evt = item
        elif isinstance(item, Mapping):
            try:
                evt = StockEventInput(**dict(item))
            except (TypeError, ValueError) as exc:
                raise ValueError("Malformed stock event evidence") from exc
        else:
            raise ValueError("Stock event evidence must be a mapping or StockEventInput")
        if evt.createdAt is not None and _utc_date_str(evt.createdAt) is None:
            raise ValueError("Stock event evidence contains an invalid timestamp")
        if evt.id is not None:
            evt_id_str = str(evt.id)
            if evt_id_str in seen_events_by_id:
                existing = seen_events_by_id[evt_id_str]
                if _is_conflicting_stock_event(evt, existing):
                    raise ValueError(
                        f"Conflicting stock event evidence for event ID '{evt_id_str}'"
                    )
                continue
            seen_events_by_id[evt_id_str] = evt
        normalized.append(evt)
    return normalized


def _normalize_inventory_snapshots(
    snapshots: Sequence[InventorySnapshotInput | Mapping[str, Any]] | None,
) -> list[InventorySnapshotInput]:
    """Parse all supplied snapshots; malformed records fail explicitly."""
    if not snapshots:
        return []
    normalized: list[InventorySnapshotInput] = []
    for item in snapshots:
        if isinstance(item, InventorySnapshotInput):
            snapshot = item
        elif isinstance(item, Mapping):
            try:
                snapshot = InventorySnapshotInput(**dict(item))
            except (TypeError, ValueError) as exc:
                raise ValueError("Malformed inventory snapshot evidence") from exc
        else:
            raise ValueError("Inventory snapshot evidence must be a mapping or InventorySnapshotInput")
        if snapshot.asOfDate is not None and _utc_date_str(snapshot.asOfDate) is None:
            raise ValueError("Inventory snapshot evidence contains an invalid timestamp")
        normalized.append(snapshot)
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
