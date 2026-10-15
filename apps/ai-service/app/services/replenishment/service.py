"""Replenishment and stockout-aware demand forecasting service.

Implements Task 5:
- Integrates Task 4 stockout classifications with Task 3 demand forecasting.
- Keeps actual observed sales separate from estimated unmet demand.
- Avoids treating confirmed or suspected stockout days as ordinary zero-demand days by
  censoring them from in-stock rate calculations.
- Handles unknown and insufficient-evidence periods conservatively without inventing data.
- Produces explainable, advisory replenishment recommendations incorporating lead time,
  safety stock, and on-hand inventory when supplied.
- Never mutates business records and operates purely in-memory.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import Any, Literal

import pandas as pd

from app.schemas.dataset import PreparedDemandDataset, ProductDemandSeries
from app.schemas.forecasting import DailyForecastPoint
from app.schemas.replenishment import (
    ReplenishmentRecommendation,
    ReplenishmentResponse,
    StockoutAwareForecast,
)
from app.schemas.stockout import InventorySnapshotInput, StockEventInput, StockoutPeriod
from app.services.dataset_preparation import prepare_demand_dataset
from app.services.sales_processing import SalesProcessingResult
from app.services.stockout import detect_stockouts

DEFAULT_PLANNING_HORIZON_DAYS: int = 7
DEFAULT_LEAD_TIME_DAYS: int = 3
DEFAULT_SAFETY_STOCK_DAYS: int = 2
DEFAULT_BASELINE_WINDOW_DAYS: int = 14

GLOBAL_REPLENISHMENT_NOTES: tuple[str, ...] = (
    (
        "Replenishment recommendations are strictly advisory and do not modify inventory, "
        "sales, billing, purchase orders, or financial records."
    ),
    (
        "Stockout-aware demand forecasting censors confirmed and suspected stockout periods "
        "to prevent artificial downward bias on true customer demand estimates. "
        "Actual observed sales are strictly preserved and kept separate from estimated unmet demand."
    ),
    (
        "Periods categorized as 'unknown' or 'unlikely_stockout' are handled conservatively "
        "and not censored without physical corroboration; missing sales are never invented."
    ),
    (
        "When on-hand inventory snapshots are omitted, recommended quantities represent gross "
        "projected demand over lead time plus planning horizon without netting current stock."
    ),
)


def generate_replenishment_plan(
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
    planning_horizon_days: int = DEFAULT_PLANNING_HORIZON_DAYS,
    lead_time_days: int = DEFAULT_LEAD_TIME_DAYS,
    safety_stock_days: int = DEFAULT_SAFETY_STOCK_DAYS,
    baseline_window_days: int = DEFAULT_BASELINE_WINDOW_DAYS,
) -> ReplenishmentResponse:
    """Generate stockout-aware forecasts and advisory replenishment recommendations."""
    _validate_replenishment_params(
        planning_horizon_days, lead_time_days, safety_stock_days, baseline_window_days
    )

    dataset = _ensure_prepared_dataset(data)

    # 1. Run Task 4 Stockout Awareness
    stockout_res = detect_stockouts(
        data=dataset,
        stock_events=stock_events,
        inventory_snapshots=inventory_snapshots,
        baseline_window_days=baseline_window_days,
    )
    stockout_analysis_by_id = {p.productId: p for p in stockout_res.products}

    # Normalize inventory snapshots lookup
    latest_snapshot_by_product = _latest_snapshots(inventory_snapshots)

    forecasts: list[StockoutAwareForecast] = []
    recommendations: list[ReplenishmentRecommendation] = []

    for series in dataset.products:
        product_id = series.productId
        stockout_analysis = stockout_analysis_by_id.get(product_id)
        snapshot = latest_snapshot_by_product.get(product_id)

        # 2. Build Stockout-Aware Forecast
        forecast = _build_stockout_aware_forecast(
            series=series,
            stockout_analysis=stockout_analysis,
            planning_horizon_days=planning_horizon_days,
            baseline_window_days=baseline_window_days,
        )
        forecasts.append(forecast)

        # 3. Build Advisory Replenishment Recommendation
        recommendation = _build_replenishment_recommendation(
            forecast=forecast,
            snapshot=snapshot,
            planning_horizon_days=planning_horizon_days,
            lead_time_days=lead_time_days,
            safety_stock_days=safety_stock_days,
        )
        recommendations.append(recommendation)

    return ReplenishmentResponse(
        timezone="UTC",
        dateGrain="calendar-day",
        productCount=len(forecasts),
        planningHorizonDays=planning_horizon_days,
        forecasts=forecasts,
        recommendations=recommendations,
        notes=list(GLOBAL_REPLENISHMENT_NOTES),
    )


def _build_stockout_aware_forecast(
    series: ProductDemandSeries,
    stockout_analysis: Any | None,
    planning_horizon_days: int,
    baseline_window_days: int,
) -> StockoutAwareForecast:
    """Adjust demand rate by censoring confirmed and suspected stockout periods."""
    if series.observationCount == 0 or not series.firstObservedDate or not series.lastObservedDate:
        return StockoutAwareForecast(
            productId=series.productId,
            status="insufficient_history",
            baselineDailyRate=0.0,
            stockoutAdjustedDailyRate=0.0,
            stockoutDaysCensored=0,
            totalEstimatedUnmetDemand=0.0,
            forecastHorizonDays=planning_horizon_days,
            predictions=[],
            identifiedStockoutPeriods=[],
            notes=["No sales observations available to generate a stockout-aware forecast."],
        )

    # Collect stockout calendar dates
    stockout_periods: list[StockoutPeriod] = []
    stockout_dates: set[str] = set()
    total_unmet = 0.0

    if stockout_analysis is not None:
        stockout_periods = stockout_analysis.periods
        total_unmet = stockout_analysis.totalEstimatedUnmetDemand
        for period in stockout_periods:
            if period.classification in ("confirmed_stockout", "suspected_stockout"):
                cur = pd.Timestamp(period.startDate)
                end = pd.Timestamp(period.endDate)
                while cur <= end:
                    stockout_dates.add(cur.strftime("%Y-%m-%d"))
                    cur += pd.Timedelta(days=1)

    # Lookback window calculation
    end_ts = pd.Timestamp(series.lastObservedDate)
    first_ts = pd.Timestamp(series.firstObservedDate)
    start_ts = max(first_ts, end_ts - pd.Timedelta(days=baseline_window_days - 1))

    obs_by_date = {obs.date: obs.observedQuantity for obs in series.observations}

    total_observed_qty = 0
    in_stock_calendar_days = 0
    censored_days_count = 0
    total_window_calendar_days = (end_ts - start_ts).days + 1

    cur = start_ts
    while cur <= end_ts:
        d_str = cur.strftime("%Y-%m-%d")
        qty = obs_by_date.get(d_str, 0)
        total_observed_qty += qty

        if d_str in stockout_dates:
            censored_days_count += 1
        else:
            in_stock_calendar_days += 1
        cur += pd.Timedelta(days=1)

    # Standard unadjusted baseline rate (treating missing days under zero-fill)
    baseline_rate = total_observed_qty / max(1, total_window_calendar_days)

    # Stockout-adjusted rate: average across non-stockout (in-stock) days only
    if in_stock_calendar_days > 0:
        adjusted_rate = total_observed_qty / in_stock_calendar_days
    else:
        # All days in lookback were out-of-stock; preserve baseline rate
        adjusted_rate = baseline_rate

    # The adjusted rate should never fall below the depressed baseline
    adjusted_rate = max(baseline_rate, adjusted_rate)
    adjusted_rate = float(adjusted_rate) if math.isfinite(adjusted_rate) else 0.0

    # Generate future daily forecast points using adjusted rate
    predictions = _generate_future_forecast_points(
        last_observed_date=series.lastObservedDate,
        horizon_days=planning_horizon_days,
        daily_rate=adjusted_rate,
    )

    notes: list[str] = []
    if censored_days_count > 0:
        notes.append(
            f"Censored {censored_days_count} stockout days from the lookback window. "
            f"Demand rate adjusted from {baseline_rate:.2f} to {adjusted_rate:.2f} units/day."
        )
    else:
        notes.append("No stockout days detected in lookback window; demand rate matches observed baseline.")

    # Status classification
    status = _classify_series_status(series, baseline_window_days)

    return StockoutAwareForecast(
        productId=series.productId,
        status=status,
        baselineDailyRate=round(baseline_rate, 4),
        stockoutAdjustedDailyRate=round(adjusted_rate, 4),
        stockoutDaysCensored=censored_days_count,
        totalEstimatedUnmetDemand=round(total_unmet, 2),
        forecastHorizonDays=planning_horizon_days,
        predictions=predictions,
        identifiedStockoutPeriods=stockout_periods,
        notes=notes,
    )


def _build_replenishment_recommendation(
    forecast: StockoutAwareForecast,
    snapshot: InventorySnapshotInput | None,
    planning_horizon_days: int,
    lead_time_days: int,
    safety_stock_days: int,
) -> ReplenishmentRecommendation:
    """Generate advisory reorder quantity based on demand, lead time, and inventory."""
    limitations: list[str] = []
    daily_demand = forecast.stockoutAdjustedDailyRate
    total_cover_days = lead_time_days + planning_horizon_days

    # Demand over planning horizon and total cover period
    forecast_period_demand = round(daily_demand * planning_horizon_days, 2)
    cover_demand = daily_demand * total_cover_days
    safety_stock = int(math.ceil(daily_demand * safety_stock_days))
    gross_requirement = int(math.ceil(cover_demand + safety_stock))

    # Evaluate Available On-Hand Stock
    current_avail: int | None = None
    reorder_level: int | None = None

    if snapshot is not None:
        current_avail = max(0, snapshot.quantity - snapshot.reservedQuantity)
        reorder_level = getattr(snapshot, "reorderLevel", None)
    else:
        limitations.append(
            "No current on-hand inventory snapshot provided; recommended quantity represents "
            "gross projected demand without netting existing stock."
        )

    # Calculate Recommended Quantity and Urgency
    stockout_note = None
    if forecast.stockoutDaysCensored > 0:
        stockout_note = (
            f"Demand rate was adjusted from {forecast.baselineDailyRate:.2f} to "
            f"{forecast.stockoutAdjustedDailyRate:.2f} units/day by censoring "
            f"{forecast.stockoutDaysCensored} stockout days."
        )

    if forecast.status == "insufficient_history" or daily_demand == 0.0:
        return ReplenishmentRecommendation(
            productId=forecast.productId,
            urgency="insufficient_data",
            recommendedQuantity=0,
            estimatedDailyDemand=0.0,
            forecastPeriodDemand=0.0,
            planningHorizonDays=planning_horizon_days,
            leadTimeDays=lead_time_days,
            currentAvailableStock=current_avail,
            reorderLevel=reorder_level,
            safetyStock=0,
            reason="Insufficient sales history to compute a reliable demand rate or reorder quantity.",
            stockoutAdjustmentNote=stockout_note,
            limitations=limitations + ["Cannot establish demand velocity."],
        )

    if current_avail is None:
        # Gross demand recommendation
        return ReplenishmentRecommendation(
            productId=forecast.productId,
            urgency="insufficient_data",
            recommendedQuantity=max(1, gross_requirement),
            estimatedDailyDemand=round(daily_demand, 4),
            forecastPeriodDemand=forecast_period_demand,
            planningHorizonDays=planning_horizon_days,
            leadTimeDays=lead_time_days,
            currentAvailableStock=None,
            reorderLevel=reorder_level,
            safetyStock=safety_stock,
            reason=(
                f"Gross demand over {total_cover_days} days (lead time + planning horizon) plus "
                f"{safety_stock} safety units requires {gross_requirement} units."
            ),
            stockoutAdjustmentNote=stockout_note,
            limitations=limitations,
        )

    # Net Requirement Calculation
    net_deficit = gross_requirement - current_avail
    recommended_qty = max(0, net_deficit)

    # Classify Urgency
    if current_avail <= 0:
        urgency: Literal["critical", "reorder_needed", "adequate", "surplus", "insufficient_data"] = "critical"
        reason = (
            f"Stockout alert: Available inventory is {current_avail}. Reorder {recommended_qty} units "
            f"immediately to cover projected demand ({cover_demand:.1f} units) and buffer ({safety_stock} units)."
        )
    elif reorder_level is not None and current_avail <= reorder_level:
        urgency = "reorder_needed"
        reason = (
            f"Available stock ({current_avail}) is at or below reorder level ({reorder_level}). "
            f"Reorder {recommended_qty} units to maintain service level."
        )
    elif recommended_qty > 0:
        urgency = "reorder_needed"
        reason = (
            f"Current stock ({current_avail}) is insufficient to cover lead time ({lead_time_days}d) "
            f"plus planning horizon ({planning_horizon_days}d) demand and buffer. Reorder {recommended_qty} units."
        )
    elif current_avail > 2 * gross_requirement:
        urgency = "surplus"
        reason = (
            f"Available stock ({current_avail}) substantially exceeds projected requirement "
            f"({gross_requirement} units). No reorder needed."
        )
    else:
        urgency = "adequate"
        reason = (
            f"Available stock ({current_avail}) is adequate for the next {total_cover_days} days "
            f"(requirement: {gross_requirement} units). No reorder needed."
        )

    return ReplenishmentRecommendation(
        productId=forecast.productId,
        urgency=urgency,
        recommendedQuantity=recommended_qty,
        estimatedDailyDemand=round(daily_demand, 4),
        forecastPeriodDemand=forecast_period_demand,
        planningHorizonDays=planning_horizon_days,
        leadTimeDays=lead_time_days,
        currentAvailableStock=current_avail,
        reorderLevel=reorder_level,
        safetyStock=safety_stock,
        reason=reason,
        stockoutAdjustmentNote=stockout_note,
        limitations=limitations,
    )


def _generate_future_forecast_points(
    last_observed_date: str,
    horizon_days: int,
    daily_rate: float,
) -> list[DailyForecastPoint]:
    """Generate future daily forecast points starting after last_observed_date."""
    base_ts = pd.Timestamp(last_observed_date)
    finite_rate = max(0.0, float(daily_rate)) if math.isfinite(daily_rate) else 0.0
    rounded_quantity = max(0, int(round(finite_rate)))
    exact_rate = round(finite_rate, 4)

    points: list[DailyForecastPoint] = []
    for day_offset in range(1, horizon_days + 1):
        future_ts = base_ts + pd.Timedelta(days=day_offset)
        points.append(
            DailyForecastPoint(
                date=future_ts.strftime("%Y-%m-%d"),
                predictedQuantity=rounded_quantity,
                predictedQuantityFloat=exact_rate,
            )
        )
    return points


def _latest_snapshots(
    snapshots: Sequence[InventorySnapshotInput | Mapping[str, Any]] | None,
) -> dict[str, InventorySnapshotInput]:
    """Extract the most relevant snapshot per product."""
    if not snapshots:
        return {}
    res: dict[str, InventorySnapshotInput] = {}
    for item in snapshots:
        if isinstance(item, InventorySnapshotInput):
            res[item.productId] = item
        elif isinstance(item, Mapping):
            try:
                snap = InventorySnapshotInput(**dict(item))
                res[snap.productId] = snap
            except Exception:
                continue
    return res


def _classify_series_status(
    series: ProductDemandSeries,
    window_days: int,
) -> Literal["ready", "limited_history", "intermittent_demand", "insufficient_history"]:
    """Classify series depth matching Task 3."""
    if series.observationCount == 0 or not series.firstObservedDate or not series.lastObservedDate:
        return "insufficient_history"
    intermittent_ratio = len(series.missingDates) / max(1, series.historySpanDays)
    if intermittent_ratio > 0.5 and series.historySpanDays >= window_days:
        return "intermittent_demand"
    if series.observationCount < 3 or series.historySpanDays < window_days:
        return "limited_history"
    if intermittent_ratio > 0.5:
        return "intermittent_demand"
    return "ready"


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


def _validate_replenishment_params(
    planning_horizon: int, lead_time: int, safety_stock: int, baseline_window: int
) -> None:
    if planning_horizon < 1:
        raise ValueError("planning_horizon_days must be >= 1")
    if lead_time < 0:
        raise ValueError("lead_time_days must be >= 0")
    if safety_stock < 0:
        raise ValueError("safety_stock_days must be >= 0")
    if baseline_window < 1:
        raise ValueError("baseline_window_days must be >= 1")
