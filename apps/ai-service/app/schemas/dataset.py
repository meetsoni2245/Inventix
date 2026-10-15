"""Prepared demand-dataset schemas.

This stage does not produce forecasts, confidence scores, or reorder quantities.
Observed sales are not treated as true demand.
"""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class DemandObservation(BaseModel):
    """One calendar day of aggregated observed sales for a product."""

    model_config = ConfigDict(extra="forbid")

    date: str = Field(description="UTC calendar date as YYYY-MM-DD")
    observedQuantity: int = Field(description="Sum of cleaned sale quantities on this date")
    saleCount: int = Field(description="Number of cleaned sale rows aggregated into this date")


class ProductDemandSeries(BaseModel):
    """Chronological observed-sales series for a single productId."""

    model_config = ConfigDict(extra="forbid")

    productId: str
    firstObservedDate: str | None
    lastObservedDate: str | None
    historySpanDays: int = Field(
        description="Inclusive day count from first to last observed date; 0 when empty"
    )
    observationCount: int
    totalObservedQuantity: int
    missingDates: list[str] = Field(
        description=(
            "UTC calendar dates with no observed sales between firstObservedDate and "
            "lastObservedDate. These are gaps, not zero demand."
        )
    )
    observations: list[DemandObservation]


class PreparedDemandDataset(BaseModel):
    """Per-product demand dataset derived from cleaned Inventix sales records."""

    model_config = ConfigDict(extra="forbid")

    timezone: Literal["UTC"]
    dateGrain: Literal["calendar-day"]
    productCount: int
    products: list[ProductDemandSeries]
    notes: list[str]
