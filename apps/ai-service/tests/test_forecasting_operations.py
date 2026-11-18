"""Operational request-bound and privacy-safe observability tests."""

from datetime import datetime, timedelta, timezone
import logging

import jwt
import pytest
from fastapi.testclient import TestClient

from app.main import app
from benchmarks.retail_data import make_dataset
from app.schemas.forecasting import DailyForecastPoint
from app.services.forecasting.advanced_service import AdvancedForecastResult

SECRET = "isolated-operations-test-secret-at-least-32-bytes"
ORG = "operations-org-sensitive"
PRODUCT_ID = "11111111-1111-1111-1111-111111111111"
client = TestClient(app)


@pytest.fixture(autouse=True)
def configure_auth(monkeypatch):
    monkeypatch.setenv("AI_SERVICE_JWT_SECRET", SECRET)
    monkeypatch.setenv("AI_SERVICE_JWT_ISSUER", "inventix-api")
    monkeypatch.setenv("AI_SERVICE_JWT_AUDIENCE", "inventix-ai-service")


def headers():
    now = datetime.now(timezone.utc)
    token = jwt.encode({
        "sub": "inventix-api", "iss": "inventix-api", "aud": "inventix-ai-service",
        "iat": int(now.timestamp()), "exp": int((now + timedelta(seconds=30)).timestamp()),
        "organization_id": ORG,
    }, SECRET, algorithm="HS256")
    return {"Authorization": f"Bearer {token}", "X-Organization-ID": ORG}


def sales(count=15):
    start = datetime(2026, 1, 1, tzinfo=timezone.utc)
    return [{
        "productId": PRODUCT_ID,
        "quantity": 4,
        "soldAt": (start + timedelta(days=i)).isoformat(),
    } for i in range(count)]


def observation_evidence(rows):
    return [{
        "productId": row["productId"], "businessDate": row["soldAt"][:10],
        "completeness": "complete", "availability": "available",
        "demandCensoring": "none", "unitsSold": row["quantity"],
    } for row in rows]


def test_oversized_product_and_history_workloads_are_rejected_without_truncation(monkeypatch):
    monkeypatch.setattr("app.api.forecasting.MAX_FORECAST_PRODUCTS", 1)
    too_many_products = make_dataset(2, 10).model_dump(mode="json")
    response = client.post("/forecast", headers=headers(), json={"dataset": too_many_products})
    assert response.status_code == 413
    assert "maximum of 1 products" in response.json()["detail"]

    monkeypatch.setattr("app.api.forecasting.MAX_FORECAST_PRODUCTS", 50)
    monkeypatch.setattr("app.api.forecasting.MAX_HISTORY_DAYS_PER_PRODUCT", 10)
    too_much_history = make_dataset(1, 11).model_dump(mode="json")
    response = client.post("/forecast", headers=headers(), json={"dataset": too_much_history})
    assert response.status_code == 413
    assert "maximum of 10 days per product" in response.json()["detail"]


def test_aggregate_workload_and_sales_record_limits_are_rejected(monkeypatch, caplog):
    from app.api import forecasting

    monkeypatch.setattr(forecasting, "MAX_TOTAL_HISTORY_DAYS", 10)
    payload = make_dataset(2, 6).model_dump(mode="json")
    with caplog.at_level(logging.INFO, logger="inventix.ai.forecasting"):
        response = client.post("/forecast", headers=headers(), json={"dataset": payload})
    assert response.status_code == 413
    assert "aggregate history workload of 10 product-days" in response.json()["detail"]
    assert any(record.event_name == "forecast.rejected_oversized" for record in caplog.records)

    monkeypatch.setattr(forecasting, "MAX_SALES_RECORDS", 2)
    response = client.post("/forecast", headers=headers(), json={"sales": sales(3)})
    assert response.status_code == 413
    assert "maximum of 2 sales records" in response.json()["detail"]


def test_forecast_logs_bounded_results_and_never_log_tenant_or_sales_payload(monkeypatch, caplog):
    from app.api import forecasting

    # Short history guarantees a safe fallback without expensive model fitting.
    with caplog.at_level(logging.INFO, logger="inventix.ai.forecasting"):
        response = client.post("/forecast", headers=headers(), json={
            "sales": sales(1), "observationEvidence": observation_evidence(sales(1)), "forecastHorizonDays": 2,
        })
    assert response.status_code == 200
    completed = [record for record in caplog.records if getattr(record, "event_name", None) == "forecast.completed"]
    assert len(completed) == 1
    record = completed[0]
    assert record.product_count == 1
    assert record.fallback_count == 1
    assert record.duration_ms >= 0
    assert ORG not in caplog.text
    assert SECRET not in caplog.text
    assert "synthetic-product" not in caplog.text
    assert "soldAt" not in caplog.text


def test_monitoring_failure_does_not_break_forecast(monkeypatch):
    monkeypatch.setattr("app.api.forecasting.logger.info", lambda *_args, **_kwargs: (_ for _ in ()).throw(RuntimeError()))
    response = client.post("/forecast", headers=headers(), json={
            "sales": sales(1), "observationEvidence": observation_evidence(sales(1)), "forecastHorizonDays": 2,
    })
    assert response.status_code == 200


def test_candidate_failures_are_reported_as_bounded_counts(monkeypatch, caplog):
    from app.api import forecasting

    monkeypatch.setattr(forecasting, "forecast_product_advanced", lambda *_args, **_kwargs: AdvancedForecastResult(
        product_id=PRODUCT_ID,
        status="selected",
        champion_model="seasonal_naive",
        fallback_model="moving_average",
        primary_metric="mae",
        aggregate_metrics={"mae": 0.5, "rmse": 0.75, "wape": None},
        comparable_fold_count=2,
        explanation="test selection",
        predictions=[
            DailyForecastPoint(date="2026-01-16", predictedQuantity=1, predictedQuantityFloat=1.0),
            DailyForecastPoint(date="2026-01-17", predictedQuantity=2, predictedQuantityFloat=2.0),
        ],
        candidate_failure_count=2,
    ))
    with caplog.at_level(logging.INFO, logger="inventix.ai.forecasting"):
        response = client.post("/forecast", headers=headers(), json={
            "sales": sales(15), "observationEvidence": observation_evidence(sales(15)), "forecastHorizonDays": 2,
        })
    assert response.status_code == 200
    record = next(record for record in caplog.records
                  if getattr(record, "event_name", None) == "forecast.completed")
    assert record.candidate_failure_count == 2
    assert record.evaluation_failure_count == 2
    assert record.model_counts == {"seasonal_naive": 1}


def test_invalid_horizon_is_rejected_by_request_schema():
    response = client.post("/forecast", headers=headers(), json={
        "sales": sales(1), "forecastHorizonDays": 366,
    })
    assert response.status_code == 422
