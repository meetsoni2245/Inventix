from fastapi import FastAPI

from app.api.sales_processing import router as sales_processing_router

app = FastAPI(title="Inventix AI Service")
app.include_router(sales_processing_router)


@app.get("/health")
def health_check():
    return {"status": "ok", "service": "inventix-ai-service"}
