from fastapi import FastAPI

from app.api.forecasting import router as forecasting_router
from app.api.replenishment import router as replenishment_router
from app.api.sales_processing import router as sales_processing_router
from app.api.stockout import router as stockout_router

app = FastAPI(title="Inventix AI Service")
app.include_router(sales_processing_router)
app.include_router(forecasting_router)
app.include_router(stockout_router)
app.include_router(replenishment_router)


@app.get("/health")
def health_check():
    return {"status": "ok", "service": "inventix-ai-service"}
