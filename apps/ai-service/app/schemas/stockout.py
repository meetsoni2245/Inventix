"""Stockout detection and awareness schemas.

Adheres strictly to Task 4 specifications:
- Reuses actual backend stockEvent and inventory contracts.
- Categorizes stockout status into confirmed, suspected, unlikely, and unknown.
- Binds confidence and evidence explanations to each detected period.
- Estimates potential unmet customer demand without claiming certainty.
- Transparently documents architectural limitations of ledger reconstruction.
"""

from typing import Any, Literal
from pydantic import BaseModel, ConfigDict, Field

from app.schemas.dataset import PreparedDemandDataset


class StockEventInput(BaseModel):
    """A single stock movement event matching Express GET /api/stock-events shape."""

    model_config = ConfigDict(extra="ignore")

    id: Any = None
    productId: str = Field(description="UUID of the product")
    eventType: str = Field(
        description="Type of stock movement: 'STOCK_IN', 'STOCK_OUT', 'SALE', 'RETURN', etc."
    )
    quantity: int = Field(ge=1, description="Quantity moved (must be >= 1)")
    reason: str | None = Field(default=None, description="Optional description or note")
    createdAt: str | None = Field(
        default=None, description="UTC timestamp of the event (YYYY-MM-DD HH:MM:SS or ISO-8601)"
    )


class InventorySnapshotInput(BaseModel):
    """Point-in-time on-hand inventory snapshot matching Express GET /api/inventory shape."""

    model_config = ConfigDict(extra="ignore")

    productId: str
    quantity: int = Field(ge=0, description="On-hand stock quantity")
    reservedQuantity: int = Field(default=0, ge=0, description="Allocated or reserved stock")
    reorderLevel: int | None = Field(
        default=None,
        ge=0,
        description="Configured reorder point from Express inventory, if present",
    )
    asOfDate: str | None = Field(
        default=None, description="UTC calendar date or timestamp when snapshot was taken"
    )


class StockoutPeriod(BaseModel):
    """A discrete date range identified as a potential or confirmed stockout."""

    model_config = ConfigDict(extra="forbid")

    startDate: str = Field(description="First UTC calendar date of the stockout period (YYYY-MM-DD)")
    endDate: str = Field(description="Last UTC calendar date of the stockout period (YYYY-MM-DD)")
    durationDays: int = Field(ge=1, description="Inclusive number of calendar days in this period")
    classification: Literal[
        "confirmed_stockout",
        "suspected_stockout",
        "unlikely_stockout",
        "unknown",
    ] = Field(
        description=(
            "Degree of certainty: 'confirmed_stockout' (proven by zero-inventory snapshot or explicit log), "
            "'suspected_stockout' (sales gap corroborated by replenishment/stockout events), "
            "'unlikely_stockout' (evidence of positive stock on shelf), or "
            "'unknown' (gap without corroborating stock events)."
        )
    )
    confidence: float = Field(
        ge=0.0,
        le=1.0,
        description=(
            "Confidence score (0.0 to 1.0) reflecting the heuristic strength and corroboration "
            "of physical evidence, not a calibrated statistical probability."
        ),
    )
    evidence: list[str] = Field(
        default_factory=list,
        description="Explicit signals and reasons justifying this classification.",
    )
    estimatedUnmetDemand: float | None = Field(
        default=None,
        ge=0.0,
        description=(
            "Estimated lost customer demand during this stockout period based on historical sales rate. "
            "Null when baseline demand rate is unestablished or zero."
        ),
    )


class ProductStockoutAnalysis(BaseModel):
    """Stockout awareness evaluation for an individual product."""

    model_config = ConfigDict(extra="forbid")

    productId: str
    analyzedSpanDays: int = Field(
        description="Total calendar days spanned by sales and stock event history."
    )
    totalSalesGapDays: int = Field(
        description="Count of calendar days with no recorded sales in the analyzed span."
    )
    confirmedStockoutDays: int = Field(
        description="Count of days verified to have zero stock availability."
    )
    suspectedStockoutDays: int = Field(
        description="Count of days with corroborated circumstantial evidence of stockout."
    )
    totalEstimatedUnmetDemand: float = Field(
        default=0.0,
        ge=0.0,
        description="Sum of estimated unmet demand across all confirmed and suspected periods.",
    )
    periods: list[StockoutPeriod] = Field(
        default_factory=list,
        description="Discrete identified periods categorized by evidence.",
    )
    limitations: list[str] = Field(
        default_factory=list,
        description="Data limitations specific to this product's history.",
    )


class StockoutDetectionRequest(BaseModel):
    """Request payload for stockout awareness analysis."""

    model_config = ConfigDict(extra="ignore")

    dataset: PreparedDemandDataset | None = Field(
        default=None,
        description="Pre-aggregated dataset from Task 2. If omitted, 'sales' may be provided.",
    )
    sales: list[dict[str, Any]] | None = Field(
        default=None,
        description="Sales records to be aggregated via Task 2 dataset preparation.",
    )
    stockEvents: list[StockEventInput] = Field(
        default_factory=list,
        description="Chronological stock movement events from GET /api/stock-events.",
    )
    inventorySnapshots: list[InventorySnapshotInput] = Field(
        default_factory=list,
        description="Current or historical on-hand inventory snapshots from GET /api/inventory.",
    )
    baselineWindowDays: int = Field(
        default=14,
        ge=1,
        le=365,
        description="Lookback window in days used to determine normal baseline daily sales rate.",
    )


class StockoutDetectionResponse(BaseModel):
    """Complete multi-product stockout awareness response."""

    model_config = ConfigDict(extra="forbid")

    timezone: Literal["UTC"] = "UTC"
    dateGrain: Literal["calendar-day"] = "calendar-day"
    productCount: int
    analyzedEventCount: int
    products: list[ProductStockoutAnalysis]
    notes: list[str] = Field(
        default_factory=list,
        description="Systemic assumptions, architectural gaps, and interpretation guidance.",
    )
