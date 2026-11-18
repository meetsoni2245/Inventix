"""Prepared demand-dataset schemas.

This stage does not produce forecasts, confidence scores, or reorder quantities.
Observed sales are not treated as true demand.
"""

from datetime import date, timedelta
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator, model_validator


class DemandObservation(BaseModel):
    """One calendar day of aggregated observed sales for a product."""

    model_config = ConfigDict(extra="forbid")

    date: str = Field(description="UTC calendar date as YYYY-MM-DD")
    observedQuantity: StrictInt = Field(ge=0, description="Sum of cleaned sale quantities on this date")
    saleCount: StrictInt = Field(ge=0, description="Number of cleaned sale rows aggregated into this date")

    @model_validator(mode="after")
    def validate_date(self):
        try:
            if date.fromisoformat(self.date).isoformat() != self.date:
                raise ValueError
        except (TypeError, ValueError):
            raise ValueError("date must be a canonical YYYY-MM-DD calendar date") from None
        return self


class ProductDemandSeries(BaseModel):
    """Chronological observed-sales series for a single productId."""

    model_config = ConfigDict(extra="forbid")

    productId: str
    firstObservedDate: str | None
    lastObservedDate: str | None
    historySpanDays: StrictInt = Field(ge=0,
        description="Inclusive day count from first to last observed date; 0 when empty"
    )
    observationCount: StrictInt = Field(ge=0)
    totalObservedQuantity: StrictInt = Field(ge=0)
    missingDates: list[str] = Field(
        description=(
            "UTC calendar dates with no observed sales between firstObservedDate and "
            "lastObservedDate. These are gaps, not zero demand."
        )
    )
    observations: list[DemandObservation]

    @field_validator("productId")
    @classmethod
    def validate_product_identity(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("productId must be non-empty")
        return value

    @model_validator(mode="after")
    def validate_observation_metadata(self):
        observations = self.observations
        dates = [row.date for row in observations]
        if dates != sorted(set(dates)):
            raise ValueError("observations must have unique dates in chronological order")
        expected_count = len(observations)
        expected_total = sum(row.observedQuantity for row in observations)
        if self.observationCount != expected_count:
            raise ValueError("observationCount must match observations")
        if self.totalObservedQuantity != expected_total:
            raise ValueError("totalObservedQuantity must match observations")
        if not observations:
            if self.firstObservedDate is None or self.lastObservedDate is None:
                if self.firstObservedDate is not None or self.lastObservedDate is not None or self.historySpanDays != 0 or self.missingDates:
                    raise ValueError("empty observations require either null bounds and zero span or a consistent empty source span")
                return self
            try:
                first = date.fromisoformat(self.firstObservedDate)
                last = date.fromisoformat(self.lastObservedDate)
            except (TypeError, ValueError):
                raise ValueError("history bounds must be canonical calendar dates") from None
            if first.isoformat() != self.firstObservedDate or last.isoformat() != self.lastObservedDate:
                raise ValueError("history bounds must be canonical calendar dates")
            expected_span = (last - first).days + 1
            if expected_span < 1 or self.historySpanDays != expected_span:
                raise ValueError("empty-series source span metadata is inconsistent")
            expected_missing = [
                (first + timedelta(days=offset)).isoformat()
                for offset in range(expected_span)
            ]
            if self.missingDates != expected_missing:
                raise ValueError("empty-series source gap metadata is inconsistent")
            return self
        if self.firstObservedDate is None or self.lastObservedDate is None:
            raise ValueError("non-empty observations require source history bounds")
        try:
            first = date.fromisoformat(self.firstObservedDate)
            last = date.fromisoformat(self.lastObservedDate)
        except (TypeError, ValueError):
            raise ValueError("history bounds must be canonical calendar dates") from None
        if first.isoformat() != self.firstObservedDate or last.isoformat() != self.lastObservedDate:
            raise ValueError("history bounds must be canonical calendar dates")
        if dates[0] < first.isoformat() or dates[-1] > last.isoformat():
            raise ValueError("observations must fall within the declared source history bounds")
        expected_span = (last - first).days + 1
        expected_missing = []
        observed_set = set(dates)
        cursor = first
        end = last
        while cursor <= end:
            day = cursor.isoformat()
            if day not in observed_set:
                expected_missing.append(day)
            cursor += timedelta(days=1)
        if self.historySpanDays != expected_span or self.missingDates != expected_missing:
            raise ValueError("historySpanDays and missingDates must match observation dates")
        return self


class PreparedDemandDataset(BaseModel):
    """Per-product demand dataset derived from cleaned Inventix sales records."""

    model_config = ConfigDict(extra="forbid")

    timezone: Literal["UTC"]
    dateGrain: Literal["calendar-day"]
    productCount: StrictInt = Field(ge=0)
    products: list[ProductDemandSeries]
    notes: list[str]

    @model_validator(mode="after")
    def validate_products(self):
        ids = [product.productId for product in self.products]
        if self.productCount != len(self.products):
            raise ValueError("productCount must match products")
        if len(ids) != len(set(ids)):
            raise ValueError("products must have unique productId values")
        return self
