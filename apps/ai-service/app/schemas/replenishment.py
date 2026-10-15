"""Replenishment and stockout-aware demand forecasting schemas."""

from typing import Any, Literal
from pydantic import BaseModel, ConfigDict, Field

from app.schemas.dataset import PreparedDemandDataset
from app.schemas.forecasting import DailyForecastPoint
from app.schemas.stockout import InventorySnapshotInput, StockEventInput, StockoutPeriod


class StockoutAwareForecast(BaseModel):
    """Product demand forecast adjusted for stockout periods."""

    model_config = ConfigDict(extra="forbid")

    productId: str
    status: Literal["ready", "limited_history", "intermittent_demand", "insufficient_history"]
    baselineDailyRate: float = Field(
        ge=0.0,
        description="Standard unadjusted daily sales rate (treating missing dates under policy).",
    )
    stockoutAdjustedDailyRate: float = Field(
        ge=0.0,
        description="Demand rate after censoring confirmed and suspected stockout periods.",
    )
    stockoutDaysCensored: int = Field(
        ge=0,
        description="Number of stockout days excluded from the in-stock demand denominator.",
    )
    totalEstimatedUnmetDemand: float = Field(
        ge=0.0,
        description="Estimated uncaptured demand during stockouts (kept separate from actual sales).",
    )
    forecastHorizonDays: int = Field(ge=1)
    predictions: list[DailyForecastPoint] = Field(default_factory=list)
    identifiedStockoutPeriods: list[StockoutPeriod] = Field(default_factory=list)
    notes: list[str] = Field(default_factory=list)


class ReplenishmentRecommendation(BaseModel):
    """Advisory reorder recommendation for an individual product."""

    model_config = ConfigDict(extra="forbid")

    productId: str
    urgency: Literal["critical", "reorder_needed", "adequate", "surplus", "insufficient_data"]
    recommendedQuantity: int = Field(
        ge=0,
        description="Suggested order units (integer >= 0 matching backend recommendedQuantity).",
    )
    estimatedDailyDemand: float = Field(
        ge=0.0,
        description="Stockout-aware estimated daily customer demand rate.",
    )
    forecastPeriodDemand: float = Field(
        ge=0.0,
        description="Total projected demand over the replenishment planning horizon.",
    )
    planningHorizonDays: int = Field(ge=1, description="Planning window in days (e.g. 7 or 14).")
    leadTimeDays: int = Field(ge=0, description="Assumed or configured supplier lead time in days.")
    currentAvailableStock: int | None = Field(
        default=None,
        description="On-hand minus reserved stock if snapshot provided; None if omitted.",
    )
    reorderLevel: int | None = Field(
        default=None,
        description="Configured inventory reorder point threshold if provided.",
    )
    safetyStock: int = Field(
        ge=0,
        description="Calculated safety buffer units for lead time and demand variability.",
    )
    reason: str = Field(description="Human-readable explanation of the replenishment calculation.")
    stockoutAdjustmentNote: str | None = Field(
        default=None,
        description="Details on how stockout awareness adjusted the recommendation.",
    )
    limitations: list[str] = Field(
        default_factory=list,
        description="Disclosures of missing inventory snapshots, lead time assumptions, etc.",
    )


class ReplenishmentRequest(BaseModel):
    """Payload for stockout-aware forecasting and replenishment recommendations."""

    model_config = ConfigDict(extra="ignore")

    dataset: PreparedDemandDataset | None = None
    sales: list[dict[str, Any]] | None = None
    stockEvents: list[StockEventInput] = Field(default_factory=list)
    inventorySnapshots: list[InventorySnapshotInput] = Field(default_factory=list)
    planningHorizonDays: int = Field(default=7, ge=1, le=90)
    leadTimeDays: int = Field(default=3, ge=0, le=60)
    safetyStockDays: int = Field(default=2, ge=0, le=30)
    baselineWindowDays: int = Field(default=14, ge=1, le=365)


class ReplenishmentResponse(BaseModel):
    """Complete advisory replenishment and stockout-aware forecast response."""

    model_config = ConfigDict(extra="forbid")

    timezone: Literal["UTC"] = "UTC"
    dateGrain: Literal["calendar-day"] = "calendar-day"
    productCount: int
    planningHorizonDays: int
    forecasts: list[StockoutAwareForecast]
    recommendations: list[ReplenishmentRecommendation]
    notes: list[str] = Field(
        default_factory=list,
        description="Advisory disclaimers and architectural notices.",
    )
