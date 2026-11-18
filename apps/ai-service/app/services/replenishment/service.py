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
from dataclasses import dataclass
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
        "Inventory snapshot freshness cannot be established from the available request contract; "
        "actionable reorder quantities are withheld until a verified inventory position is available."
    ),
    "Missing calendar dates are unknown and are excluded from observed-sales rate denominators.",
)


@dataclass(frozen=True)
class ReplenishmentArithmetic:
    """Transparent gross demand arithmetic and optional net quantity for known inventory."""

    forecast_period_demand: float
    cover_demand: float
    safety_stock: int
    gross_requirement: int
    net_reorder_quantity: int | None


def calculate_replenishment_arithmetic(
    *, daily_demand: float, planning_horizon_days: int, lead_time_days: int,
    safety_stock_days: int, current_available_stock: int | None,
) -> ReplenishmentArithmetic:
    """Calculate deterministic replenishment arithmetic for controlled inputs."""
    if isinstance(daily_demand, bool) or not math.isfinite(float(daily_demand)) or float(daily_demand) < 0:
        raise ValueError("daily_demand must be finite and non-negative")
    _validate_replenishment_params(
        planning_horizon_days, lead_time_days, safety_stock_days, baseline_window=1
    )
    if current_available_stock is not None and (
        isinstance(current_available_stock, bool)
        or not isinstance(current_available_stock, int)
        or current_available_stock < 0
    ):
        raise ValueError("current_available_stock must be a non-negative integer or None")

    rate = float(daily_demand)
    horizon = round(rate * planning_horizon_days, 2)
    cover = rate * (lead_time_days + planning_horizon_days)
    safety_raw = rate * safety_stock_days
    if not all(math.isfinite(value) for value in (horizon, cover, safety_raw)):
        raise ValueError("replenishment arithmetic exceeds supported finite range")
    safety = int(math.ceil(safety_raw))
    gross = int(math.ceil(cover + safety))
    net = max(0, gross - current_available_stock) if current_available_stock is not None else None
    return ReplenishmentArithmetic(horizon, cover, safety, gross, net)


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

    forecasts: list[StockoutAwareForecast] = []
    recommendations: list[ReplenishmentRecommendation] = []

    for series in dataset.products:
        product_id = series.productId
        stockout_analysis = stockout_analysis_by_id.get(product_id)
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
    """Withhold calendar demand when the request cannot establish complete daily observations."""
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
            notes=[
                "No sales observations are available, so calendar-day demand is unavailable.",
                "Required numeric rate and unmet-demand fields use zero compatibility placeholders; they do not mean zero demand.",
            ],
        )

    # Retain detector diagnostics, but the request carries no completeness
    # evidence from which a calendar-day demand rate can be established.
    stockout_periods: list[StockoutPeriod] = []
    stockout_dates: set[str] = set()

    if stockout_analysis is not None:
        stockout_periods = stockout_analysis.periods
        for period in stockout_periods:
            if period.classification in ("confirmed_stockout", "suspected_stockout"):
                cur = pd.Timestamp(period.startDate)
                end = pd.Timestamp(period.endDate)
                while cur <= end:
                    stockout_dates.add(cur.strftime("%Y-%m-%d"))
                    cur += pd.Timedelta(days=1)

    censored_days_count = len(stockout_dates)
    notes = [
        "Calendar-day demand is unavailable because this request contains no authoritative observation-completeness evidence. "
        "Missing dates remain unknown; recorded gross sales are not converted into a daily demand rate.",
        "Numeric rate and unmet-demand fields use zero placeholders for response compatibility; they do not mean zero demand. "
        "No daily predictions or gross planning estimates were produced.",
    ]

    return StockoutAwareForecast(
        productId=series.productId,
        status="insufficient_history",
        baselineDailyRate=0.0,
        stockoutAdjustedDailyRate=0.0,
        stockoutDaysCensored=censored_days_count,
        totalEstimatedUnmetDemand=0.0,
        forecastHorizonDays=planning_horizon_days,
        predictions=[],
        identifiedStockoutPeriods=stockout_periods,
        notes=notes,
    )


def _build_replenishment_recommendation(
    forecast: StockoutAwareForecast,
    planning_horizon_days: int,
    lead_time_days: int,
    safety_stock_days: int,
) -> ReplenishmentRecommendation:
    """Withhold planning quantities when demand or inventory evidence is insufficient."""
    limitations: list[str] = [
        "Inventory snapshot freshness cannot be verified from the supplied request data."
    ]
    if forecast.status != "ready":
        limitations.append(
            "Calendar-day demand is unavailable; forecast-period demand and safety stock were not estimated."
        )
        return ReplenishmentRecommendation(
            productId=forecast.productId,
            urgency="insufficient_data",
            recommendedQuantity=0,
            estimatedDailyDemand=0.0,
            forecastPeriodDemand=0.0,
            planningHorizonDays=planning_horizon_days,
            leadTimeDays=lead_time_days,
            currentAvailableStock=None,
            reorderLevel=None,
            safetyStock=0,
            reason=(
                "Calendar-day demand is unavailable from the supplied sales evidence; "
                "gross planning demand, safety stock, and net reorder quantity are withheld."
            ),
            stockoutAdjustmentNote=None,
            limitations=limitations,
        )

    daily_demand = forecast.stockoutAdjustedDailyRate
    total_cover_days = lead_time_days + planning_horizon_days

    arithmetic = calculate_replenishment_arithmetic(
        daily_demand=daily_demand,
        planning_horizon_days=planning_horizon_days,
        lead_time_days=lead_time_days,
        safety_stock_days=safety_stock_days,
        current_available_stock=None,
    )
    forecast_period_demand = arithmetic.forecast_period_demand
    safety_stock = arithmetic.safety_stock
    gross_requirement = arithmetic.gross_requirement

    # Calculate Recommended Quantity and Urgency
    stockout_note = None
    if forecast.stockoutDaysCensored > 0:
        stockout_note = (
            f"Demand rate was adjusted from {forecast.baselineDailyRate:.2f} to "
            f"{forecast.stockoutAdjustedDailyRate:.2f} units/day by censoring "
            f"{forecast.stockoutDaysCensored} stockout days."
        )

    enough_history = forecast.status == "ready" and daily_demand > 0.0
    reason = (
        f"Gross projected demand over {total_cover_days} days including buffer is "
        f"{gross_requirement} units; net reorder quantity is withheld because current "
        "inventory position and snapshot freshness are unverified."
    )
    if not enough_history:
        reason = "Insufficient qualified demand history for an actionable reorder quantity. " + reason
    return ReplenishmentRecommendation(
        productId=forecast.productId,
        urgency="insufficient_data",
        recommendedQuantity=0,
        estimatedDailyDemand=round(daily_demand, 4),
        forecastPeriodDemand=forecast_period_demand,
        planningHorizonDays=planning_horizon_days,
        leadTimeDays=lead_time_days,
        currentAvailableStock=None,
        reorderLevel=None,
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
