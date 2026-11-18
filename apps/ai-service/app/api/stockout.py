"""Stockout detection FastAPI routes."""

from fastapi import APIRouter, HTTPException

from app.schemas.stockout import StockoutDetectionRequest, StockoutDetectionResponse
from app.services.stockout import detect_stockouts
from app.services.dataset_preparation import prepare_demand_dataset

router = APIRouter(prefix="/stockout", tags=["stockout"])
MAX_PRODUCTS = 25
MAX_HISTORY_DAYS_PER_PRODUCT = 730
MAX_TOTAL_HISTORY_DAYS = 1_500
MAX_EVIDENCE_RECORDS = 100_000
MAX_SALES_RECORDS = 100_000


@router.post("", response_model=StockoutDetectionResponse)
@router.post("/detect", response_model=StockoutDetectionResponse)
def detect_stockout_periods(payload: StockoutDetectionRequest) -> StockoutDetectionResponse:
    """Analyze sales and stock movement records to detect stockout periods.

    Accepts sales (or pre-aggregated Task 2 dataset), stock movement events,
    and on-hand inventory snapshots. Keeps route handler thin by delegating
    all logic to the stockout service.
    """
    if len(payload.sales or []) > MAX_SALES_RECORDS:
        raise HTTPException(status_code=413, detail="Stockout request exceeds the sales record limit.")
    submitted_evidence_count = (
        len(payload.sales or [])
        + len(payload.stockEvents)
        + len(payload.inventorySnapshots)
        + (
            sum(len(product.observations) for product in payload.dataset.products)
            if payload.dataset is not None
            else 0
        )
    )
    if submitted_evidence_count > MAX_EVIDENCE_RECORDS:
        raise HTTPException(status_code=413, detail="Stockout request exceeds the evidence record limit.")
    input_data = payload.dataset if payload.dataset is not None else prepare_demand_dataset(payload.sales)
    _check_workload(payload, input_data)
    try:
        return detect_stockouts(
            data=input_data,
            stock_events=payload.stockEvents,
            inventory_snapshots=payload.inventorySnapshots,
            baseline_window_days=payload.baselineWindowDays,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Stockout evidence or dataset values are invalid.") from exc


def _check_workload(payload: StockoutDetectionRequest, input_data) -> None:
    products = len(input_data.products) if hasattr(input_data, "products") else None
    if products is not None:
        spans = [product.historySpanDays for product in input_data.products]
        if products > MAX_PRODUCTS or any(span > MAX_HISTORY_DAYS_PER_PRODUCT for span in spans) or sum(spans) > MAX_TOTAL_HISTORY_DAYS:
            raise HTTPException(status_code=413, detail="Stockout request exceeds the supported product-history workload.")
    evidence_count = len(payload.sales or [])
    if payload.dataset is not None:
        evidence_count += sum(len(product.observations) for product in payload.dataset.products)
    evidence_count += len(payload.stockEvents) + len(payload.inventorySnapshots)
    if evidence_count > MAX_EVIDENCE_RECORDS:
        raise HTTPException(status_code=413, detail="Stockout request exceeds the evidence record limit.")
