"""Active forecast API integration tests for the advanced selector contract."""

from datetime import date, datetime, timedelta, timezone

import jwt
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.schemas.forecasting import DailyForecastPoint
from app.services.forecasting.advanced_service import AdvancedForecastResult

SECRET = "isolated-api-forecast-secret-at-least-32-bytes-long"
PRODUCT_ID = "11111111-1111-1111-1111-111111111111"
ORG = "forecast-api-org"
client = TestClient(app)


@pytest.fixture(autouse=True)
def service_auth(monkeypatch):
    monkeypatch.setenv("AI_SERVICE_JWT_SECRET", SECRET)
    monkeypatch.setenv("AI_SERVICE_JWT_ISSUER", "inventix-api")
    monkeypatch.setenv("AI_SERVICE_JWT_AUDIENCE", "inventix-ai-service")


def auth_headers(organization_id=ORG):
    now = datetime.now(timezone.utc)
    token = jwt.encode({
        "sub": "inventix-api", "iss": "inventix-api", "aud": "inventix-ai-service",
        "iat": int(now.timestamp()), "exp": int((now + timedelta(seconds=30)).timestamp()),
        "organization_id": organization_id,
    }, SECRET, algorithm="HS256")
    return {"Authorization": f"Bearer {token}", "X-Organization-ID": organization_id}


def sales(days=30):
    start = datetime(2026, 1, 1, tzinfo=timezone.utc)
    return [{
        "productId": PRODUCT_ID,
        "quantity": 4 + index % 3,
        "soldAt": (start + timedelta(days=index)).isoformat(),
    } for index in range(days)]


def observation_evidence(rows):
    """Explicitly qualify synthetic test observations; sales alone prove no coverage."""
    return [{
        "productId": row["productId"],
        "businessDate": datetime.fromisoformat(row["soldAt"].replace("Z", "+00:00")).astimezone(timezone.utc).date().isoformat(),
        "completeness": "complete", "availability": "available",
        "demandCensoring": "none", "unitsSold": row["quantity"],
    } for row in rows]


def advanced_result(status="selected", champion="seasonal_naive", fallback="moving_average", points=None):
    points = points if points is not None else [
        DailyForecastPoint(date=(date(2026, 1, 31) + timedelta(days=offset)).isoformat(),
                           predictedQuantity=5, predictedQuantityFloat=4.5)
        for offset in range(3)
    ]
    return AdvancedForecastResult(
        product_id=PRODUCT_ID,
        status=status,
        champion_model=champion,
        fallback_model=fallback,
        primary_metric="mae" if status == "selected" else None,
        aggregate_metrics={"mae": 1.25, "rmse": 1.5, "wape": None} if status == "selected" else {"mae": None, "rmse": None, "wape": None},
        comparable_fold_count=3 if status == "selected" else 0,
        explanation=f"selection status: {status}",
        predictions=points,
        notes=[f"selection status: {status}"],
    )


def test_active_forecast_paths_invoke_advanced_service_and_preserve_contract(monkeypatch):
    from app.api import forecasting

    calls = []

    def selected(series, **kwargs):
        calls.append((series, kwargs))
        return advanced_result()

    monkeypatch.setattr(forecasting, "forecast_product_advanced", selected)
    for path in ("/forecast", "/forecast/generate"):
        response = client.post(path, headers=auth_headers(), json={
            "sales": sales(), "observationEvidence": observation_evidence(sales()), "forecastHorizonDays": 3, "evalHorizonDays": 2,
            "windowDays": 4, "missingDatePolicy": "exclude",
        })
        assert response.status_code == 200, response.text
        body = response.json()
        forecast = body["forecasts"][0]
        assert body["timezone"] == "UTC"
        assert forecast["modelName"] == "seasonal_naive"
        assert forecast["selectedModel"] == "seasonal_naive"
        assert forecast["selectionStatus"] == "selected"
        assert forecast["fallbackUsed"] is False
        assert forecast["advancedEvaluation"]["mae"] == 1.25
        assert [point["date"] for point in forecast["predictions"]] == [
            "2026-01-31", "2026-02-01", "2026-02-02"
        ]
        assert all(point["predictedQuantityFloat"] >= 0 for point in forecast["predictions"])

    assert len(calls) == 2
    assert calls[0][1]["forecast_run_id"]
    assert calls[1][1]["forecast_run_id"]
    assert calls[0][1]["forecast_run_id"] != calls[1][1]["forecast_run_id"]
    assert {key: value for key, value in calls[0][1].items() if key != "forecast_run_id"} == {
        "horizon": 3, "eval_horizon_days": 2, "window_days": 4,
        "missing_date_policy": "exclude",
    }


@pytest.mark.parametrize("status", [
    "insufficient_evidence", "no_eligible_candidate", "incomparable_evaluations",
])
def test_nonselected_status_uses_explicit_basic_fallback(monkeypatch, status):
    from app.api import forecasting

    monkeypatch.setattr(
        forecasting, "forecast_product_advanced",
        lambda *_args, **_kwargs: advanced_result(status, champion=None, points=[]),
    )
    response = client.post("/forecast", headers=auth_headers(), json={
        "sales": sales(), "observationEvidence": observation_evidence(sales()), "forecastHorizonDays": 3,
    })
    assert response.status_code == 200
    forecast = response.json()["forecasts"][0]
    assert forecast["selectionStatus"] == status
    assert forecast["selectedModel"] is None
    assert forecast["fallbackUsed"] is True
    assert forecast["modelName"] == "moving_average"
    assert len(forecast["predictions"]) == 3
    assert forecast["advancedEvaluation"] is None
    assert any("fallback was used" in warning for warning in forecast["warnings"])


def test_invalid_advanced_points_fall_back_without_returning_nonfinite_values(monkeypatch):
    from app.api import forecasting

    invalid_points = [
        {"date": "2026-01-31", "predictedQuantity": 1, "predictedQuantityFloat": float("inf")},
        {"date": "2026-02-01", "predictedQuantity": 1, "predictedQuantityFloat": 1.0},
        {"date": "2026-02-02", "predictedQuantity": 1, "predictedQuantityFloat": 1.0},
    ]
    monkeypatch.setattr(
        forecasting, "forecast_product_advanced",
        lambda *_args, **_kwargs: advanced_result(points=invalid_points),
    )
    response = client.post("/forecast", headers=auth_headers(), json={
        "sales": sales(), "observationEvidence": observation_evidence(sales()), "forecastHorizonDays": 3,
    })
    assert response.status_code == 200
    forecast = response.json()["forecasts"][0]
    assert forecast["fallbackUsed"] is True
    assert forecast["modelName"] == "moving_average"
    assert all(point["predictedQuantityFloat"] >= 0 for point in forecast["predictions"])
    assert any("invalid forecast points" in warning for warning in forecast["warnings"])


def test_advanced_exception_uses_transparent_basic_fallback(monkeypatch):
    from app.api import forecasting

    def broken(*_args, **_kwargs):
        raise RuntimeError("internal model detail")

    monkeypatch.setattr(forecasting, "forecast_product_advanced", broken)
    response = client.post("/forecast", headers=auth_headers(), json={
        "sales": sales(), "observationEvidence": observation_evidence(sales()), "forecastHorizonDays": 3,
    })
    assert response.status_code == 200
    forecast = response.json()["forecasts"][0]
    assert forecast["fallbackUsed"] is True
    assert forecast["selectionStatus"] is None
    assert any("Advanced forecasting failed" in warning for warning in forecast["warnings"])
    assert "internal model detail" not in response.text


def test_timezone_and_missing_date_preparation_is_preserved(monkeypatch):
    from app.api import forecasting

    observed = {}

    def no_forecast(series, **_kwargs):
        observed["series"] = series
        return advanced_result("insufficient_evidence", champion=None, points=[])

    monkeypatch.setattr(forecasting, "forecast_product_advanced", no_forecast)
    timezone_sales = [
            {"productId": PRODUCT_ID, "quantity": 2, "soldAt": "2026-01-01T23:00:00-05:00"},
            {"productId": PRODUCT_ID, "quantity": 3, "soldAt": "2026-01-04T10:00:00Z"},
        ]
    response = client.post("/forecast", headers=auth_headers(), json={
        "sales": timezone_sales,
        "observationEvidence": observation_evidence(timezone_sales),
        "forecastHorizonDays": 2,
    })
    assert response.status_code == 200
    series = observed["series"]
    assert series.firstObservedDate == "2026-01-02"
    assert series.lastObservedDate == "2026-01-04"
    assert series.missingDates == ["2026-01-03"]
    assert [p["date"] for p in response.json()["forecasts"][0]["predictions"]] == [
        "2026-01-05", "2026-01-06"
    ]


def test_authentication_and_input_validation_remain_enforced():
    unauthenticated = client.post("/forecast", json={"sales": sales()})
    assert unauthenticated.status_code == 401
    invalid = client.post("/forecast", headers=auth_headers(), json={
        "sales": sales(), "forecastHorizonDays": 0,
    })
    assert invalid.status_code == 422


def test_empty_history_reports_no_candidate_and_empty_response(monkeypatch):
    from app.api import forecasting

    monkeypatch.setattr(
        forecasting, "forecast_product_advanced",
        lambda *_args, **_kwargs: advanced_result(
            "no_eligible_candidate", champion=None, points=[]
        ),
    )
    response = client.post("/forecast", headers=auth_headers(), json={"sales": []})
    assert response.status_code == 200
    assert response.json()["productCount"] == 0
    assert response.json()["forecasts"] == []


def test_short_history_returns_explicit_basic_fallback():
    response = client.post("/forecast", headers=auth_headers(), json={
        "sales": [{
            "productId": PRODUCT_ID,
            "quantity": 6,
            "soldAt": "2026-01-01T10:00:00Z",
        }],
        "observationEvidence": [{
            "productId": PRODUCT_ID, "businessDate": "2026-01-01",
            "completeness": "complete", "availability": "available",
            "demandCensoring": "none", "unitsSold": 6,
        }],
        "forecastHorizonDays": 2,
        "evalHorizonDays": 2,
    })
    assert response.status_code == 200, response.text
    forecast = response.json()["forecasts"][0]
    assert forecast["selectionStatus"] in {
        "insufficient_evidence", "no_eligible_candidate", "incomparable_evaluations"
    }
    assert forecast["selectedModel"] is None
    assert forecast["fallbackUsed"] is True
    assert forecast["modelName"] == "moving_average"
    assert len(forecast["predictions"]) == 2


def test_unqualified_history_returns_no_demand_forecast():
    response = client.post("/forecast", headers=auth_headers(), json={
        "sales": sales(3), "forecastHorizonDays": 2,
    })

    assert response.status_code == 200, response.text
    forecast = response.json()["forecasts"][0]
    assert forecast["status"] == "insufficient_history"
    assert forecast["predictions"] == []
    assert forecast["fallbackUsed"] is False
    assert any("excluded 3 recorded or evidenced product-days" in note for note in response.json()["notes"])
    assert "no qualified sales observations" in forecast["notes"][0].lower()
