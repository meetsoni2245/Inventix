"""Replenishment and stockout-aware forecasting FastAPI routes."""

from fastapi import APIRouter

from app.schemas.replenishment import ReplenishmentRequest, ReplenishmentResponse
from app.services.replenishment import generate_replenishment_plan

router = APIRouter(prefix="/replenishment", tags=["replenishment"])


@router.post("", response_model=ReplenishmentResponse)
@router.post("/recommend", response_model=ReplenishmentResponse)
def get_replenishment_recommendations(payload: ReplenishmentRequest) -> ReplenishmentResponse:
    """Generate advisory stockout-aware replenishment recommendations.

    Accepts sales (or pre-aggregated dataset), stock events, and inventory snapshots.
    Keeps route handler thin by delegating all logic to the replenishment service.
    """
    input_data = payload.dataset if payload.dataset is not None else payload.sales
    return generate_replenishment_plan(
        data=input_data,
        stock_events=payload.stockEvents,
        inventory_snapshots=payload.inventorySnapshots,
        planning_horizon_days=payload.planningHorizonDays,
        lead_time_days=payload.leadTimeDays,
        safety_stock_days=payload.safetyStockDays,
        baseline_window_days=payload.baselineWindowDays,
    )
