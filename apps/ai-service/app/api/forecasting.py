"""Demand forecasting FastAPI routes."""

from fastapi import APIRouter

from app.schemas.forecasting import DemandForecastResponse, ForecastRequest
from app.services.forecasting import forecast_demand

router = APIRouter(prefix="/forecast", tags=["forecasting"])


@router.post("", response_model=DemandForecastResponse)
@router.post("/generate", response_model=DemandForecastResponse)
def generate_forecast(payload: ForecastRequest) -> DemandForecastResponse:
    """Generate per-product demand forecasts and chronological holdout evaluation.

    Accepts pre-aggregated Task 2 dataset or raw sales records.
    Keeps route handler thin by delegating all logic to the forecasting service.
    """
    input_data = payload.dataset if payload.dataset is not None else payload.sales
    return forecast_demand(
        data=input_data,
        forecast_horizon_days=payload.forecastHorizonDays,
        window_days=payload.windowDays,
        missing_date_policy=payload.missingDatePolicy,
        run_evaluation=payload.runEvaluation,
        eval_horizon_days=payload.evalHorizonDays,
    )
