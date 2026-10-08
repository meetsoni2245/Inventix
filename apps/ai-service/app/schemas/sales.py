"""Sales record schemas matching the Express GET /api/sales JSON shape."""

from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class SaleRecord(BaseModel):
    """A single sale as stored and returned by the Node.js backend.

    Field names follow the Drizzle/Express camelCase JSON contract.
    Value types are intentionally loose so invalid rows can be dropped
    in the sales-processing service rather than rejecting the whole request.
    """

    model_config = ConfigDict(extra="ignore")

    id: Any = None
    productId: Any = None
    quantity: Any = None
    unitPriceInCents: Any = None
    totalPriceInCents: Any = None
    soldAt: Any = None
    createdAt: Any = None


class ProcessSalesRequest(BaseModel):
    """Payload for the sales-processing endpoint."""

    sales: list[SaleRecord] = Field(default_factory=list)


class ProcessSalesResponse(BaseModel):
    """Structured processing result. Does not include forecasts or predictions."""

    receivedCount: int
    validCount: int
    droppedInvalidCount: int
    duplicateCount: int
    records: list[dict[str, Any]]
