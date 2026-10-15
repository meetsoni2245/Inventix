"""Stockout detection FastAPI routes."""

from fastapi import APIRouter

from app.schemas.stockout import StockoutDetectionRequest, StockoutDetectionResponse
from app.services.stockout import detect_stockouts

router = APIRouter(prefix="/stockout", tags=["stockout"])


@router.post("", response_model=StockoutDetectionResponse)
@router.post("/detect", response_model=StockoutDetectionResponse)
def detect_stockout_periods(payload: StockoutDetectionRequest) -> StockoutDetectionResponse:
    """Analyze sales and stock movement records to detect stockout periods.

    Accepts sales (or pre-aggregated Task 2 dataset), stock movement events,
    and on-hand inventory snapshots. Keeps route handler thin by delegating
    all logic to the stockout service.
    """
    input_data = payload.dataset if payload.dataset is not None else payload.sales
    return detect_stockouts(
        data=input_data,
        stock_events=payload.stockEvents,
        inventory_snapshots=payload.inventorySnapshots,
        baseline_window_days=payload.baselineWindowDays,
    )
