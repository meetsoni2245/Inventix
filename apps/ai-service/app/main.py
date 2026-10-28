from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app.api.forecasting import router as forecasting_router
from app.api.replenishment import router as replenishment_router
from app.api.sales_processing import router as sales_processing_router
from app.api.stockout import router as stockout_router

BUSINESS_ROUTERS = (
    sales_processing_router,
    forecasting_router,
    stockout_router,
    replenishment_router,
)
BUSINESS_ACCESS_UNAVAILABLE_MESSAGE = (
    "Business access is unavailable until authentication and tenant authorization are enabled"
)

app = FastAPI(title="Inventix AI Service")


@app.middleware("http")
async def contain_business_access(request: Request, call_next):
    path = request.url.path.rstrip("/") or "/"
    if any(
        path == router.prefix or path.startswith(f"{router.prefix}/")
        for router in BUSINESS_ROUTERS
    ):
        return JSONResponse(
            status_code=503,
            content={"detail": BUSINESS_ACCESS_UNAVAILABLE_MESSAGE},
        )
    return await call_next(request)


for business_router in BUSINESS_ROUTERS:
    app.include_router(business_router)


@app.get("/health")
def health_check():
    return {"status": "ok", "service": "inventix-ai-service"}
