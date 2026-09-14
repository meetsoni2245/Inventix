from fastapi import FastAPI

app = FastAPI(title="Inventix AI Service")

@app.get("/health")
def health_check():
    return {"status": "ok", "service": "inventix-ai-service"}
