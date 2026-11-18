import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.api import replenishment as replenishment_api
from app.api import sales_processing as sales_api
from app.api import stockout as stockout_api
from app.api import forecasting as forecasting_api
from app.schemas.forecasting import ForecastRequest, ObservationEvidence
from app.schemas.replenishment import ReplenishmentRequest
from app.schemas.stockout import InventorySnapshotInput, StockEventInput, StockoutDetectionRequest
from app.schemas.dataset import DemandObservation, PreparedDemandDataset, ProductDemandSeries
from app.services.stockout.service import _normalize_inventory_snapshots
from app.services.forecasting.models.seasonal_naive import SeasonalNaiveModel
from app.services.forecasting.models.exponential_smoothing import (
    HoltLinearTrendModel,
    SimpleExponentialSmoothingModel,
)
from app.services.forecasting.models.random_forest import RandomForestDemandModel


@pytest.mark.parametrize(
    "factory",
    [
        lambda: ForecastRequest(forecastHorizonDays=True),
        lambda: ForecastRequest(windowDays=True),
        lambda: ReplenishmentRequest(planningHorizonDays=True),
        lambda: ReplenishmentRequest(leadTimeDays=True),
        lambda: StockEventInput(productId="p", eventType="SALE", quantity=True),
        lambda: InventorySnapshotInput(productId="p", quantity=True),
        lambda: ObservationEvidence(
            productId="p", businessDate="2026-01-01", unitsSold=True,
            completeness="complete", availability="available", demandCensoring="none",
        ),
    ],
    ids=["forecast-horizon", "forecast-window", "replenishment-horizon", "lead-time", "stock-event", "snapshot", "observation-evidence"],
)
def test_semantic_integer_inputs_reject_booleans(factory):
    with pytest.raises(ValidationError):
        factory()


def test_malformed_snapshot_evidence_fails_instead_of_disappearing():
    with pytest.raises(ValueError, match="Malformed inventory snapshot"):
        _normalize_inventory_snapshots([{"productId": "p", "quantity": True}])


def test_invalid_stock_event_timestamp_returns_controlled_422():
    request = StockoutDetectionRequest(stockEvents=[{
        "productId": "p", "eventType": "STOCK_IN", "quantity": 1,
        "createdAt": "not-a-timestamp",
    }])
    with pytest.raises(HTTPException) as exc:
        stockout_api.detect_stockout_periods(request)
    assert exc.value.status_code == 422


def test_sales_endpoint_has_explicit_record_cap(monkeypatch):
    from app.schemas.sales import ProcessSalesRequest
    monkeypatch.setattr(sales_api, "MAX_SALES_RECORDS", 0)
    with pytest.raises(HTTPException) as exc:
        sales_api.process_sales(ProcessSalesRequest(sales=[{"productId": "p"}]))
    assert exc.value.status_code == 413


def test_replenishment_endpoint_checks_nested_workload(monkeypatch):
    series = ProductDemandSeries(
        productId="p", firstObservedDate="2026-01-01", lastObservedDate="2026-01-03",
        historySpanDays=3, observationCount=2, totalObservedQuantity=2,
        missingDates=["2026-01-02"],
        observations=[
            DemandObservation(date="2026-01-01", observedQuantity=1, saleCount=1),
            DemandObservation(date="2026-01-03", observedQuantity=1, saleCount=1),
        ],
    )
    dataset = PreparedDemandDataset(timezone="UTC", dateGrain="calendar-day", productCount=1, products=[series], notes=[])
    monkeypatch.setattr(replenishment_api, "MAX_PRODUCTS", 0)
    with pytest.raises(HTTPException) as exc:
        replenishment_api.get_replenishment_recommendations(ReplenishmentRequest(dataset=dataset))
    assert exc.value.status_code == 413


@pytest.mark.parametrize("route,request_type,limit_name", [
    (stockout_api.detect_stockout_periods, StockoutDetectionRequest, "stockout"),
    (replenishment_api.get_replenishment_recommendations, ReplenishmentRequest, "replenishment"),
])
def test_business_routes_reject_raw_sales_over_limit_before_preparation(monkeypatch, route, request_type, limit_name):
    module = stockout_api if limit_name == "stockout" else replenishment_api
    monkeypatch.setattr(module, "MAX_SALES_RECORDS", 0)
    request = request_type(sales=[{
        "productId": "p", "quantity": 1, "soldAt": "2026-01-01T12:00:00Z",
    }])
    with pytest.raises(HTTPException) as exc:
        route(request)
    assert exc.value.status_code == 413


@pytest.mark.parametrize("route,request_type,module,service_name", [
    (stockout_api.detect_stockout_periods, StockoutDetectionRequest, stockout_api, "detect_stockouts"),
    (replenishment_api.get_replenishment_recommendations, ReplenishmentRequest, replenishment_api, "generate_replenishment_plan"),
])
def test_raw_combined_evidence_limit_is_checked_before_preparation(
    monkeypatch, route, request_type, module, service_name,
):
    monkeypatch.setattr(module, "MAX_SALES_RECORDS", 10)
    monkeypatch.setattr(module, "MAX_EVIDENCE_RECORDS", 1)
    monkeypatch.setattr(module, "prepare_demand_dataset", lambda _sales: pytest.fail("preparation should not run"))
    request = request_type(
        sales=[{"productId": "p", "quantity": 1, "soldAt": "2026-01-01T12:00:00Z"}],
        stockEvents=[{"productId": "p", "eventType": "STOCK_IN", "quantity": 1}],
    )
    with pytest.raises(HTTPException) as exc:
        route(request)
    assert exc.value.status_code == 413


@pytest.mark.parametrize("route,request_type,module,service_name", [
    (stockout_api.detect_stockout_periods, StockoutDetectionRequest, stockout_api, "detect_stockouts"),
    (replenishment_api.get_replenishment_recommendations, ReplenishmentRequest, replenishment_api, "generate_replenishment_plan"),
])
def test_product_history_workload_accepts_exact_limit_and_rejects_above(
    monkeypatch, route, request_type, module, service_name,
):
    series_a = _series()
    series_b = _series(productId="q")
    dataset = PreparedDemandDataset(
        timezone="UTC", dateGrain="calendar-day", productCount=2,
        products=[series_a, series_b], notes=[],
    )
    monkeypatch.setattr(module, "MAX_PRODUCTS", 2)
    monkeypatch.setattr(module, "MAX_HISTORY_DAYS_PER_PRODUCT", 3)
    monkeypatch.setattr(module, "MAX_TOTAL_HISTORY_DAYS", 6)
    monkeypatch.setattr(module, "MAX_EVIDENCE_RECORDS", 10)
    sentinel = object()
    monkeypatch.setattr(module, service_name, lambda **_kwargs: sentinel)
    request = request_type(dataset=dataset)
    assert route(request) is sentinel

    monkeypatch.setattr(module, "MAX_TOTAL_HISTORY_DAYS", 5)
    with pytest.raises(HTTPException) as exc:
        route(request)
    assert exc.value.status_code == 413


@pytest.mark.parametrize("route,request_type,module", [
    (stockout_api.detect_stockout_periods, StockoutDetectionRequest, stockout_api),
    (replenishment_api.get_replenishment_recommendations, ReplenishmentRequest, replenishment_api),
])
def test_raw_sales_limit_applies_even_when_prepared_dataset_is_also_supplied(
    monkeypatch, route, request_type, module,
):
    monkeypatch.setattr(module, "MAX_SALES_RECORDS", 0)
    dataset = PreparedDemandDataset(
        timezone="UTC", dateGrain="calendar-day", productCount=1,
        products=[_series()], notes=[],
    )
    request = request_type(dataset=dataset, sales=[{
        "productId": "p", "quantity": 1, "soldAt": "2026-01-01T12:00:00Z",
    }])
    with pytest.raises(HTTPException) as exc:
        route(request)
    assert exc.value.status_code == 413


def test_forecast_raw_sales_limit_applies_alongside_prepared_dataset(monkeypatch):
    monkeypatch.setattr(forecasting_api, "MAX_SALES_RECORDS", 0)
    dataset = PreparedDemandDataset(
        timezone="UTC", dateGrain="calendar-day", productCount=1,
        products=[_series()], notes=[],
    )
    request = ForecastRequest(dataset=dataset, sales=[{
        "productId": "p", "quantity": 1, "soldAt": "2026-01-01T12:00:00Z",
    }])
    with pytest.raises(HTTPException) as exc:
        forecasting_api.generate_forecast(request)
    assert exc.value.status_code == 413


def test_seasonal_naive_nonfinite_fitted_rate_is_model_failure():
    model = object.__new__(SeasonalNaiveModel)
    model._fitted_cycle = [float("nan")]
    model._last_observed_date = "2026-01-01"
    model.season_length = 1
    with pytest.raises(ValueError, match="non-finite fitted rate"):
        model.predict(1)


@pytest.mark.parametrize("model_type", [SimpleExponentialSmoothingModel, HoltLinearTrendModel])
def test_exponential_model_nonfinite_fitted_state_is_model_failure(model_type):
    model = object.__new__(model_type)
    model._last_observed_date = "2026-01-01"
    model._status = "ready"
    if model_type is SimpleExponentialSmoothingModel:
        model.final_level = float("nan")
    else:
        model.final_level = 1e308
        model.final_trend = 1e308
    with pytest.raises(ValueError):
        model.predict(2)


def test_random_forest_nonfinite_prediction_is_model_failure(monkeypatch):
    import app.services.forecasting.models.random_forest as random_forest

    class InvalidModel:
        def predict(self, _features):
            return [float("inf")]

    model = object.__new__(RandomForestDemandModel)
    model._model = InvalidModel()
    model._last_observed_date = "2026-01-01"
    model._status = "ready"
    model._working_history_dates = []
    model._working_history_quantities = []
    model._feature_names = ()
    monkeypatch.setattr(random_forest, "_extract_single_step_features", lambda **_kwargs: [])
    with pytest.raises(ValueError, match="non-finite prediction"):
        model.predict(1)


def _series(**overrides):
    values = {
        "productId": "p",
        "firstObservedDate": "2026-01-01",
        "lastObservedDate": "2026-01-03",
        "historySpanDays": 3,
        "observationCount": 2,
        "totalObservedQuantity": 2,
        "missingDates": ["2026-01-02"],
        "observations": [
            DemandObservation(date="2026-01-01", observedQuantity=1, saleCount=1),
            DemandObservation(date="2026-01-03", observedQuantity=1, saleCount=1),
        ],
    }
    values.update(overrides)
    return ProductDemandSeries(**values)


def test_dataset_accepts_empty_series_with_null_bounds_and_zero_span():
    series = _series(
        firstObservedDate=None, lastObservedDate=None, historySpanDays=0,
        observationCount=0, totalObservedQuantity=0, missingDates=[], observations=[],
    )
    assert series.observationCount == 0


def test_dataset_accepts_empty_series_with_valid_retained_source_window():
    series = _series(
        observationCount=0, totalObservedQuantity=0,
        missingDates=["2026-01-01", "2026-01-02", "2026-01-03"], observations=[],
    )
    assert series.historySpanDays == 3
    assert ProductDemandSeries.model_validate(series.model_dump()) == series


def test_dataset_rejects_incomplete_missing_dates_for_empty_retained_window():
    with pytest.raises(ValidationError, match="empty-series source gap metadata"):
        _series(
            observationCount=0, totalObservedQuantity=0,
            missingDates=["2026-01-02"], observations=[],
        )


@pytest.mark.parametrize("overrides", [
    {"firstObservedDate": "2026-01-03", "lastObservedDate": "2026-01-01"},
    {"firstObservedDate": "20260101", "lastObservedDate": "2026-01-03"},
], ids=["reversed", "noncanonical"])
def test_dataset_rejects_invalid_empty_source_bounds(overrides):
    values = {
        "firstObservedDate": "2026-01-01", "lastObservedDate": "2026-01-03",
        "historySpanDays": 3, "observationCount": 0, "totalObservedQuantity": 0,
        "missingDates": ["2026-01-01", "2026-01-02", "2026-01-03"], "observations": [],
    }
    values.update(overrides)
    with pytest.raises(ValidationError):
        ProductDemandSeries(productId="p", **values)


@pytest.mark.parametrize("overrides", [
    {"firstObservedDate": "2025-12-31"},
    {"lastObservedDate": "2026-01-02"},
    {"historySpanDays": 4},
    {"missingDates": []},
    {"observationCount": 3},
    {"totalObservedQuantity": 3},
    {"observations": [
        DemandObservation(date="2026-01-03", observedQuantity=1, saleCount=1),
        DemandObservation(date="2026-01-01", observedQuantity=1, saleCount=1),
    ]},
    {"observations": [
        DemandObservation(date="2026-01-01", observedQuantity=1, saleCount=1),
        DemandObservation(date="2026-01-01", observedQuantity=1, saleCount=1),
    ]},
], ids=["wrong-start", "wrong-end", "wrong-span", "wrong-gaps", "wrong-count", "wrong-total", "unordered", "duplicate-date"])
def test_dataset_rejects_inconsistent_nonempty_metadata(overrides):
    values = {
        "productId": "p", "firstObservedDate": "2026-01-01", "lastObservedDate": "2026-01-03",
        "historySpanDays": 3, "observationCount": 2, "totalObservedQuantity": 2,
        "missingDates": ["2026-01-02"],
        "observations": [
            DemandObservation(date="2026-01-01", observedQuantity=1, saleCount=1),
            DemandObservation(date="2026-01-03", observedQuantity=1, saleCount=1),
        ],
    }
    values.update(overrides)
    with pytest.raises(ValidationError):
        ProductDemandSeries(**values)


def test_dataset_rejects_duplicate_product_ids_and_boolean_counts():
    series = _series()
    with pytest.raises(ValidationError, match="unique productId"):
        PreparedDemandDataset(
            timezone="UTC", dateGrain="calendar-day", productCount=2,
            products=[series, series], notes=[],
        )
    with pytest.raises(ValidationError):
        _series(observationCount=True)
    with pytest.raises(ValidationError):
        PreparedDemandDataset(timezone="UTC", dateGrain="calendar-day", productCount=True, products=[], notes=[])
