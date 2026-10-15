"""Pydantic request and response schemas."""

from app.schemas.dataset import (
    DemandObservation,
    PreparedDemandDataset,
    ProductDemandSeries,
)
from app.schemas.forecasting import (
    DailyForecastPoint,
    DemandForecastResponse,
    EvaluationMetrics,
    ForecastRequest,
    ModelEvaluationComparison,
    ProductForecast,
)
from app.schemas.replenishment import (
    ReplenishmentRecommendation,
    ReplenishmentRequest,
    ReplenishmentResponse,
    StockoutAwareForecast,
)
from app.schemas.sales import (
    ProcessSalesRequest,
    ProcessSalesResponse,
    SaleRecord,
)
from app.schemas.stockout import (
    InventorySnapshotInput,
    ProductStockoutAnalysis,
    StockEventInput,
    StockoutDetectionRequest,
    StockoutDetectionResponse,
    StockoutPeriod,
)

__all__ = [
    "DailyForecastPoint",
    "DemandForecastResponse",
    "DemandObservation",
    "EvaluationMetrics",
    "ForecastRequest",
    "InventorySnapshotInput",
    "ModelEvaluationComparison",
    "PreparedDemandDataset",
    "ProcessSalesRequest",
    "ProcessSalesResponse",
    "ProductDemandSeries",
    "ProductForecast",
    "ProductStockoutAnalysis",
    "ReplenishmentRecommendation",
    "ReplenishmentRequest",
    "ReplenishmentResponse",
    "SaleRecord",
    "StockEventInput",
    "StockoutAwareForecast",
    "StockoutDetectionRequest",
    "StockoutDetectionResponse",
    "StockoutPeriod",
]
