"""Replenishment and stockout-aware forecasting FastAPI routes."""

from fastapi import APIRouter, HTTPException

from app.schemas.replenishment import ReplenishmentRequest, ReplenishmentResponse
from app.services.replenishment import generate_replenishment_plan
from app.services.dataset_preparation import prepare_demand_dataset

router = APIRouter(prefix="/replenishment", tags=["replenishment"])
MAX_PRODUCTS = 25
MAX_HISTORY_DAYS_PER_PRODUCT = 730
MAX_TOTAL_HISTORY_DAYS = 1_500
MAX_EVIDENCE_RECORDS = 100_000
MAX_SALES_RECORDS = 100_000


@router.post("", response_model=ReplenishmentResponse)
@router.post("/recommend", response_model=ReplenishmentResponse)
def get_replenishment_recommendations(payload: ReplenishmentRequest) -> ReplenishmentResponse:
    """Generate advisory stockout-aware replenishment recommendations.

    Accepts sales (or pre-aggregated dataset), stock events, and inventory snapshots.
    Keeps route handler thin by delegating all logic to the replenishment service.
    """
    if len(payload.sales or []) > MAX_SALES_RECORDS:
        raise HTTPException(status_code=413, detail="Replenishment request exceeds the sales record limit.")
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
        raise HTTPException(status_code=413, detail="Replenishment request exceeds the evidence record limit.")
    input_data = payload.dataset if payload.dataset is not None else prepare_demand_dataset(payload.sales)
    if hasattr(input_data, "products"):
        spans = [product.historySpanDays for product in input_data.products]
        if len(spans) > MAX_PRODUCTS or any(span > MAX_HISTORY_DAYS_PER_PRODUCT for span in spans) or sum(spans) > MAX_TOTAL_HISTORY_DAYS:
            raise HTTPException(status_code=413, detail="Replenishment request exceeds the supported product-history workload.")
        evidence_count = len(payload.sales or []) + sum(
            len(product.observations) for product in input_data.products
        )
    else:
        evidence_count = len(payload.sales or [])
    evidence_count += len(payload.stockEvents) + len(payload.inventorySnapshots)
    if evidence_count > MAX_EVIDENCE_RECORDS:
        raise HTTPException(status_code=413, detail="Replenishment request exceeds the evidence record limit.")
    try:
        return generate_replenishment_plan(
            data=input_data,
            stock_events=payload.stockEvents,
            inventory_snapshots=payload.inventorySnapshots,
            planning_horizon_days=payload.planningHorizonDays,
            lead_time_days=payload.leadTimeDays,
            safety_stock_days=payload.safetyStockDays,
            baseline_window_days=payload.baselineWindowDays,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Replenishment evidence or dataset values are invalid.") from exc
