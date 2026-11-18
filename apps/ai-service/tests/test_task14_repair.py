from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.api import forecasting
from app.schemas.dataset import DemandObservation, PreparedDemandDataset, ProductDemandSeries
from app.schemas.forecasting import (
    DailyForecastPoint,
    DemandForecastResponse,
    EvaluationMetrics,
    ForecastRequest,
    ModelEvaluationComparison,
    ProductForecast,
)


def _run_series(days=14):
    start = datetime(2026, 1, 1).date()
    observations = [
        DemandObservation(
            date=(start + timedelta(days=offset)).isoformat(),
            observedQuantity=offset + 1,
            saleCount=1,
        )
        for offset in range(days)
    ]
    return ProductDemandSeries(
        productId="task14-product",
        firstObservedDate=observations[0].date,
        lastObservedDate=observations[-1].date,
        historySpanDays=days,
        observationCount=days,
        totalObservedQuantity=sum(row.observedQuantity for row in observations),
        missingDates=[],
        observations=observations,
    )


def _run_dataset(days=14):
    series = _run_series(days)
    return PreparedDemandDataset(
        timezone="UTC", dateGrain="calendar-day", productCount=1,
        products=[series], notes=[],
    )


def test_response_schema_generates_distinct_run_identity_and_aware_timestamp():
    first = DemandForecastResponse(productCount=0, forecastHorizonDays=7, windowDays=7,
                                   missingDatePolicy="exclude", forecasts=[])
    second = DemandForecastResponse(productCount=0, forecastHorizonDays=7, windowDays=7,
                                    missingDatePolicy="exclude", forecasts=[])
    assert first.forecast_run_id != second.forecast_run_id
    assert first.generation_timestamp.tzinfo is not None
    assert "forecast_run_id" not in first.model_dump(mode="json")
    assert "generation_timestamp" not in first.model_dump(mode="json")


def test_watermark_legacy_and_timezone_normalization(monkeypatch):
    monkeypatch.setattr(forecasting, "ENFORCE_WATERMARK", False)
    notes = []
    forecasting._validate_watermark(ForecastRequest(), notes)
    assert any("completeness is unknown" in note for note in notes)

    watermark = datetime.now(timezone(timedelta(hours=5, minutes=30))) - timedelta(minutes=1)
    request = ForecastRequest(
        watermark_timestamp=watermark,
        is_final=True,
        sales=[{"soldAt": (watermark.astimezone(timezone.utc) - timedelta(seconds=1)).isoformat()}],
    )
    forecasting._validate_watermark(request, [])


@pytest.mark.parametrize("finality", [False, None])
def test_nonfinal_or_unknown_metadata_never_claims_finality(monkeypatch, finality):
    monkeypatch.setattr(forecasting, "ENFORCE_WATERMARK", False)
    notes = []
    forecasting._validate_watermark(
        ForecastRequest(
            watermark_timestamp=datetime.now(timezone.utc) - timedelta(minutes=1),
            is_final=finality,
            sales=[],
        ),
        notes,
    )
    assert any("does not establish completeness" in note for note in notes)


@pytest.mark.parametrize("strict", [False, True])
def test_watermark_rejects_naive_even_in_legacy_mode(monkeypatch, strict):
    monkeypatch.setattr(forecasting, "ENFORCE_WATERMARK", strict)
    with pytest.raises(ValidationError, match="timezone-aware"):
        ForecastRequest(watermark_timestamp="2026-01-01T00:00:00")


@pytest.mark.parametrize("timestamp", ["not-a-timestamp", "2026-01-01T25:00:00Z"])
def test_watermark_rejects_malformed_timestamp(timestamp):
    with pytest.raises(ValidationError):
        ForecastRequest(watermark_timestamp=timestamp)


def test_invalid_finality_type_is_rejected():
    with pytest.raises(ValidationError):
        ForecastRequest(is_final="false")


def test_watermark_strict_requires_timestamp_and_finality(monkeypatch):
    monkeypatch.setattr(forecasting, "ENFORCE_WATERMARK", True)
    with pytest.raises(HTTPException, match="watermark_timestamp is required"):
        forecasting._validate_watermark(ForecastRequest(), [])
    with pytest.raises(HTTPException, match="is_final is required"):
        forecasting._validate_watermark(
            ForecastRequest(watermark_timestamp=datetime.now(timezone.utc)), []
        )


def test_watermark_rejects_future_and_later_sales(monkeypatch):
    monkeypatch.setattr(forecasting, "ENFORCE_WATERMARK", False)
    with pytest.raises(HTTPException, match="future"):
        forecasting._validate_watermark(
            ForecastRequest(watermark_timestamp=datetime.now(timezone.utc) + timedelta(hours=1)), []
        )


def test_watermark_rejects_naive_sales_timestamp_and_accepts_mixed_aware_zones(monkeypatch):
    monkeypatch.setattr(forecasting, "ENFORCE_WATERMARK", True)
    watermark = datetime.now(timezone.utc) - timedelta(minutes=1)
    with pytest.raises(HTTPException, match="sales record soldAt must be timezone-aware"):
        forecasting._validate_watermark(
            ForecastRequest(
                watermark_timestamp=watermark,
                is_final=True,
                sales=[{"soldAt": "2026-01-01T12:00:00"}],
            ), []
        )
    mixed_zone_watermark = watermark.astimezone(timezone(timedelta(hours=5, minutes=30)))
    forecasting._validate_watermark(
        ForecastRequest(
            watermark_timestamp=mixed_zone_watermark,
            is_final=True,
            sales=[{"soldAt": (watermark - timedelta(seconds=1)).isoformat()}],
        ), []
    )
    watermark = datetime.now(timezone.utc) - timedelta(minutes=1)
    with pytest.raises(HTTPException, match="after watermark"):
        forecasting._validate_watermark(
            ForecastRequest(
                watermark_timestamp=watermark,
                is_final=True,
                sales=[{"sold_at": (watermark + timedelta(seconds=1)).isoformat()}],
            ), []
        )


def test_watermark_finality_without_timestamp_is_inconsistent(monkeypatch):
    monkeypatch.setattr(forecasting, "ENFORCE_WATERMARK", False)
    with pytest.raises(HTTPException, match="cannot be true without"):
        forecasting._validate_watermark(ForecastRequest(is_final=True), [])


def test_forecast_service_propagates_unique_run_identity_through_evaluation(monkeypatch):
    from app.services.forecasting import service

    observed_ids = []

    def evaluate(*, forecast_run_id, **kwargs):
        observed_ids.append(forecast_run_id)
        return ModelEvaluationComparison(
            forecast_run_id=forecast_run_id,
            status="insufficient_history",
            evaluated=False,
        )

    monkeypatch.setattr(service, "evaluate_product_chronological", evaluate)
    first = service.forecast_demand(_run_series(), forecast_run_id=None)
    second = service.forecast_demand(_run_series(), forecast_run_id=None)

    assert first.forecast_run_id == observed_ids[0]
    assert second.forecast_run_id == observed_ids[1]
    assert first.forecast_run_id != second.forecast_run_id
    for response, run_id in ((first, observed_ids[0]), (second, observed_ids[1])):
        product = response.forecasts[0]
        assert product.forecast_run_id == run_id
        assert product.evaluation.forecast_run_id == run_id
        assert all(point.forecast_run_id == run_id for point in product.predictions)
        assert "forecast_run_id" not in response.model_dump(mode="json")
        assert "forecast_run_id" not in product.model_dump(mode="json")


def test_advanced_walk_forward_candidates_and_folds_keep_originating_run_id(monkeypatch):
    from app.services.forecasting import advanced_service
    from dataclasses import replace as dataclass_replace

    original_evaluator = advanced_service.evaluate_models_walk_forward
    observed = {}

    def capture_replace(value, **changes):
        updated = dataclass_replace(value, **changes)
        if hasattr(value, "selected_model"):
            observed["selection"] = updated
        return updated
    def evaluate(*args, **kwargs):
        kwargs["candidate_models"] = ("moving_average",)
        result = original_evaluator(*args, **kwargs)
        observed["evaluation"] = result
        return result

    monkeypatch.setattr(advanced_service, "evaluate_models_walk_forward", evaluate)
    monkeypatch.setattr(advanced_service, "replace", capture_replace)
    run_id = "task14-advanced-run"
    result = advanced_service.forecast_product_advanced(
        _run_series(35), horizon=3, eval_horizon_days=3,
        forecast_run_id=run_id,
    )

    assert observed["evaluation"].forecast_run_id == run_id
    assert observed["selection"].forecast_run_id == run_id
    assert all(item.forecast_run_id == run_id for item in observed["evaluation"].models.values())
    assert all(
        fold.forecast_run_id == run_id
        for item in observed["evaluation"].models.values()
        for fold in item.folds
    )
    assert result.forecast_run_id == run_id
    assert all(point.forecast_run_id == run_id for point in result.predictions)


def test_api_operation_shares_run_id_across_services_and_enrichment(monkeypatch):
    from app.api import forecasting as api
    from app.services.forecasting.advanced_service import AdvancedForecastResult

    service_ids = []
    advanced_ids = []

    def fake_forecast_demand(**kwargs):
        run_id = kwargs["forecast_run_id"]
        service_ids.append(run_id)
        predictions = [
            DailyForecastPoint(
                date=(datetime(2026, 1, 15).date() + timedelta(days=i)).isoformat(),
                predictedQuantity=1, predictedQuantityFloat=1.0,
                forecast_run_id=run_id,
            )
            for i in range(kwargs["forecast_horizon_days"])
        ]
        return DemandForecastResponse(
            forecast_run_id=run_id,
            timezone="UTC", dateGrain="calendar-day", productCount=1,
            forecastHorizonDays=kwargs["forecast_horizon_days"],
            windowDays=kwargs["window_days"], missingDatePolicy="exclude",
            forecasts=[ProductForecast(
                forecast_run_id=run_id, productId="task14-product",
                status="ready", modelName="moving_average",
                forecastHorizonDays=kwargs["forecast_horizon_days"],
                windowDays=kwargs["window_days"], missingDatePolicy="exclude",
                missingDatesCount=0, predictions=predictions,
                evaluation=ModelEvaluationComparison(
                    forecast_run_id=run_id, status="evaluated", evaluated=True,
                    modelMetrics=EvaluationMetrics(
                        forecast_run_id=run_id, mae=0.0, rmse=0.0, wape=0.0,
                        holdoutDays=1, evaluatedDateCount=1,
                    ),
                ),
            )], notes=[],
        )

    def fake_advanced(series, **kwargs):
        run_id = kwargs["forecast_run_id"]
        advanced_ids.append(run_id)
        return AdvancedForecastResult(
            product_id=series.productId, status="insufficient_evidence",
            champion_model=None, fallback_model="moving_average", primary_metric=None,
            aggregate_metrics={"mae": None, "rmse": None, "wape": None},
            comparable_fold_count=0, explanation="not enough folds", predictions=[],
            forecast_run_id=run_id,
        )

    monkeypatch.setattr(api, "forecast_demand", fake_forecast_demand)
    monkeypatch.setattr(api, "forecast_product_advanced", fake_advanced)
    series = _run_series()
    dataset = _run_dataset()
    evidence = [
        {"productId": series.productId, "businessDate": row.date,
         "completeness": "complete", "availability": "available",
         "demandCensoring": "none", "unitsSold": row.observedQuantity}
        for row in series.observations
    ]
    request = ForecastRequest(dataset=dataset, observationEvidence=evidence, forecastHorizonDays=3)

    first = api.generate_forecast(request)
    second = api.generate_forecast(request)

    assert first.forecast_run_id == service_ids[0] == advanced_ids[0]
    assert second.forecast_run_id == service_ids[1] == advanced_ids[1]
    assert first.forecast_run_id != second.forecast_run_id
    for response, run_id in ((first, service_ids[0]), (second, service_ids[1])):
        product = response.forecasts[0]
        assert product.forecast_run_id == run_id
        assert product.evaluation.forecast_run_id == run_id
        assert product.evaluation.modelMetrics.forecast_run_id == run_id
        assert all(point.forecast_run_id == run_id for point in product.predictions)
        assert "forecast_run_id" not in response.model_dump(mode="json")
        assert "generation_timestamp" not in response.model_dump(mode="json")
