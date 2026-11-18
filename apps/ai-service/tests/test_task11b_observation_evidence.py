from __future__ import annotations

import pytest
from fastapi import HTTPException

from app.api.forecasting import _apply_observation_evidence, generate_forecast
from app.schemas.dataset import DemandObservation, PreparedDemandDataset, ProductDemandSeries
from app.schemas.forecasting import ForecastRequest, ObservationEvidence
from app.services.dataset_preparation import prepare_demand_dataset
from app.services.dataset_preparation.retail_profiling import profile_retail_sales
from app.services.sales_processing import process_sales_records

PRODUCT = "product-1"


def _dataset() -> PreparedDemandDataset:
    observations = [
        DemandObservation(date="2026-01-01", observedQuantity=5, saleCount=1),
        DemandObservation(date="2026-01-03", observedQuantity=7, saleCount=1),
    ]
    return PreparedDemandDataset(
        timezone="UTC", dateGrain="calendar-day", productCount=1,
        products=[ProductDemandSeries(
            productId=PRODUCT, firstObservedDate="2026-01-01",
            lastObservedDate="2026-01-03", historySpanDays=3,
            observationCount=2, totalObservedQuantity=12,
            missingDates=["2026-01-02"], observations=observations,
        )], notes=[],
    )


def _evidence(**overrides) -> ObservationEvidence:
    values = {
        "productId": PRODUCT, "businessDate": "2026-01-02",
        "completeness": "complete", "availability": "available",
        "demandCensoring": "none", "unitsSold": 0,
    }
    values.update(overrides)
    return ObservationEvidence.model_validate(values)


def test_old_request_format_defaults_to_conservative_exclusion() -> None:
    request = ForecastRequest(sales=[])
    assert request.observationEvidence is None
    assert request.missingDatePolicy == "exclude"


def test_old_explicit_impute_zero_request_remains_parseable_for_compatibility() -> None:
    request = ForecastRequest(sales=[], missingDatePolicy="impute_zero")
    assert request.missingDatePolicy == "impute_zero"
    assert request.observationEvidence is None


def test_confirmed_complete_available_uncensored_zero_day_is_added() -> None:
    evidence = [
        _evidence(businessDate="2026-01-01", unitsSold=5),
        _evidence(unitsSold=0),
        _evidence(businessDate="2026-01-03", unitsSold=7),
    ]
    result = _apply_observation_evidence(_dataset(), evidence)
    series = result.products[0]
    assert [(row.date, row.observedQuantity) for row in series.observations] == [
        ("2026-01-01", 5), ("2026-01-02", 0), ("2026-01-03", 7),
    ]
    assert series.observations[1].saleCount == 0
    assert series.missingDates == []


def test_profiled_sales_footprint_allows_legitimate_zero_gap_only() -> None:
    profile = profile_retail_sales([
        {
            "id": "sale-jan-1", "transactionId": "tx-jan-1", "productId": PRODUCT,
            "quantity": 5, "soldAt": "2026-01-01T10:00:00Z",
        },
        {
            "id": "sale-jan-3", "transactionId": "tx-jan-3", "productId": PRODUCT,
            "quantity": 7, "soldAt": "2026-01-03T10:00:00Z",
        },
    ])
    dataset = prepare_demand_dataset(process_sales_records(profile.sales_for_preparation))
    evidence = [
        _evidence(businessDate="2026-01-01", unitsSold=5),
        _evidence(unitsSold=0),
        _evidence(businessDate="2026-01-03", unitsSold=7),
    ]

    result = _apply_observation_evidence(dataset, evidence, profile)
    assert [(row.date, row.observedQuantity) for row in result.products[0].observations] == [
        ("2026-01-01", 5), ("2026-01-02", 0), ("2026-01-03", 7),
    ]


def test_positive_sale_evidence_still_qualifies_a_single_unidentified_row() -> None:
    profile = profile_retail_sales([{
        "transactionId": "tx-jan-2", "productId": PRODUCT,
        "quantity": 5, "soldAt": "2026-01-02T10:00:00Z",
    }])
    dataset = prepare_demand_dataset(process_sales_records(profile.sales_for_preparation))

    result = _apply_observation_evidence(
        dataset, [_evidence(unitsSold=5)], profile
    )
    assert [(row.date, row.observedQuantity) for row in result.products[0].observations] == [
        ("2026-01-02", 5),
    ]


def test_repeated_sale_item_day_cannot_be_inserted_as_zero_or_reach_forecasting(monkeypatch) -> None:
    import app.api.forecasting as forecasting_api
    from app.schemas.forecasting import DemandForecastResponse, ProductForecast

    captured = {}
    events = []

    def fake_forecast_demand(**kwargs):
        captured["dataset"] = kwargs["data"]
        return DemandForecastResponse(
            timezone="UTC", dateGrain="calendar-day", productCount=1,
            forecastHorizonDays=7, windowDays=7, missingDatePolicy="exclude",
            forecasts=[ProductForecast(
                productId=PRODUCT, status="limited_history", modelName="moving_average",
                forecastHorizonDays=7, windowDays=7, missingDatePolicy="exclude",
                missingDatesCount=0, predictions=[],
            )],
            notes=[],
        )

    monkeypatch.setattr(forecasting_api, "forecast_demand", fake_forecast_demand)
    monkeypatch.setattr(
        forecasting_api, "forecast_product_advanced",
        lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError("not enough history")),
    )
    monkeypatch.setattr(
        forecasting_api, "_emit_forecast_event",
        lambda event_name, **fields: events.append((event_name, fields)),
    )

    request = ForecastRequest(
        sales=[
            {
                "id": "sale-jan-1", "transactionId": "tx-jan-1", "productId": PRODUCT,
                "quantity": 5, "soldAt": "2026-01-01T10:00:00Z",
            },
            {
                "id": "reused-item", "transactionId": "tx-jan-2a", "productId": PRODUCT,
                "quantity": 2, "soldAt": "2026-01-02T10:00:00Z",
            },
            {
                "id": "reused-item", "transactionId": "tx-jan-2b", "productId": PRODUCT,
                "quantity": 3, "soldAt": "2026-01-02T11:00:00Z",
            },
        ],
        observationEvidence=[
            _evidence(businessDate="2026-01-01", unitsSold=5),
            _evidence(unitsSold=0),
        ],
    )

    response = generate_forecast(request)
    series = captured["dataset"].products[0]
    assert [(row.date, row.observedQuantity) for row in series.observations] == [
        ("2026-01-01", 5),
    ]
    assert all(row.date != "2026-01-02" for row in series.observations)
    assert not response.forecasts[0].predictions
    # Confirm the exclusion note generated by _apply_observation_evidence indicates one excluded product‑day
    assert any("excluded 1" in note.lower() for note in response.notes), "Expected exclusion note with count 1"
    qualification = next(fields for name, fields in events if name == "forecast.data_qualification")
    assert qualification["zero_evidence_blocked_by_raw_sales_product_days"] == 1
    assert qualification["raw_sales_rows_received"] == 3
    assert qualification["structurally_valid_sales_rows"] == 3
    assert qualification["valid_rows_excluded_for_repeated_sale_item_id"] == 2
    assert qualification["rows_submitted_to_preparation"] == 1
    assert qualification["rows_retained_after_processor_deduplication"] == 1
    assert qualification["processor_duplicate_rows_count"] == 0
    assert qualification["prepared_sale_count"] == 1


def test_invalid_raw_sale_day_cannot_be_certified_as_zero() -> None:
    profile = profile_retail_sales([
        {
            "id": "sale-jan-1", "transactionId": "tx-jan-1", "productId": PRODUCT,
            "quantity": 5, "soldAt": "2026-01-01T10:00:00Z",
        },
        {
            "id": "invalid-sale", "transactionId": "tx-jan-2", "productId": PRODUCT,
            "quantity": -2, "soldAt": "2026-01-02T10:00:00Z",
        },
    ])
    dataset = prepare_demand_dataset(process_sales_records(profile.sales_for_preparation))
    result = _apply_observation_evidence(dataset, [
        _evidence(businessDate="2026-01-01", unitsSold=5),
        _evidence(unitsSold=0),
    ], profile)

    assert [row.date for row in result.products[0].observations] == ["2026-01-01"]
    assert any("raw sale rows were present" in note for note in result.notes)
    assert profile.report.invalid_sales_rows_count == 1


def test_missing_date_without_evidence_remains_unknown_and_unqualified() -> None:
    result = _apply_observation_evidence(_dataset(), None)
    series = result.products[0]
    assert series.observations == []
    assert series.observationCount == 0
    assert series.missingDates == ["2026-01-02"]
    assert series.firstObservedDate == "2026-01-01"
    assert series.lastObservedDate == "2026-01-03"
    assert series.historySpanDays == 3
    assert any("excluded 2 recorded or evidenced product-days" in note for note in result.notes)


@pytest.mark.parametrize("completeness", ["incomplete", "unknown"])
def test_incomplete_or_unknown_feed_never_creates_zero(completeness: str) -> None:
    result = _apply_observation_evidence(_dataset(), [_evidence(completeness=completeness)])
    assert "2026-01-02" in result.products[0].missingDates
    assert all(row.date != "2026-01-02" for row in result.products[0].observations)


def test_unknown_availability_does_not_certify_zero_sales() -> None:
    result = _apply_observation_evidence(_dataset(), [_evidence(availability="unknown")])
    assert "2026-01-02" in result.products[0].missingDates


def test_partial_availability_remains_distinct_and_does_not_certify_zero() -> None:
    result = _apply_observation_evidence(
        _dataset(), [_evidence(availability="partial_availability")]
    )
    assert "2026-01-02" in result.products[0].missingDates


def test_confirmed_stockout_censoring_excludes_recorded_sales_day() -> None:
    evidence = [
        _evidence(businessDate="2026-01-01", unitsSold=5),
        _evidence(businessDate="2026-01-03", unitsSold=7,
                  availability="confirmed_stockout", demandCensoring="confirmed_stockout"),
    ]
    result = _apply_observation_evidence(_dataset(), evidence)
    assert [row.date for row in result.products[0].observations] == ["2026-01-01"]
    assert result.products[0].lastObservedDate == "2026-01-01"
    assert result.products[0].historySpanDays == 1


def test_demand_censoring_is_independent_of_completeness_and_availability() -> None:
    result = _apply_observation_evidence(
        _dataset(), [_evidence(demandCensoring="suspected_stockout")]
    )
    assert "2026-01-02" in result.products[0].missingDates


@pytest.mark.parametrize("kwargs", [
    {"completeness": "probably_complete"},
    {"availability": "maybe"},
    {"demandCensoring": "perhaps"},
    {"businessDate": "2026-02-30"},
    {"unitsSold": -1},
    {"unitsSold": 1.5},
])
def test_invalid_evidence_is_rejected(kwargs) -> None:
    with pytest.raises(ValueError):
        _evidence(**kwargs)


def test_duplicate_product_date_evidence_is_rejected() -> None:
    item = _evidence()
    with pytest.raises(HTTPException) as error:
        _apply_observation_evidence(_dataset(), [item, item])
    assert error.value.status_code == 422


def test_evidence_units_must_match_recorded_sales() -> None:
    with pytest.raises(HTTPException) as error:
        _apply_observation_evidence(_dataset(), [_evidence(businessDate="2026-01-01", unitsSold=0)])
    assert error.value.status_code == 422


def test_positive_evidence_without_sales_row_is_rejected() -> None:
    with pytest.raises(HTTPException) as error:
        _apply_observation_evidence(_dataset(), [_evidence(unitsSold=3)])
    assert error.value.status_code == 422


def test_evidence_for_unknown_product_is_rejected() -> None:
    with pytest.raises(HTTPException) as error:
        _apply_observation_evidence(_dataset(), [_evidence(productId="unknown")])
    assert error.value.status_code == 422


def test_sales_rows_alone_do_not_create_completeness_evidence() -> None:
    request = ForecastRequest(sales=[{
        "productId": PRODUCT, "quantity": 4, "soldAt": "2026-01-02T10:00:00Z",
    }])
    assert request.observationEvidence is None


def test_fastapi_route_forces_exclude_even_for_legacy_impute_zero(monkeypatch) -> None:
    import app.api.forecasting as forecasting_api
    from app.schemas.forecasting import DemandForecastResponse

    captured = {}

    def fake_forecast_demand(**kwargs):
        captured.update(kwargs)
        return DemandForecastResponse(
            timezone="UTC", dateGrain="calendar-day", productCount=0,
            forecastHorizonDays=7, windowDays=7,
            missingDatePolicy=kwargs["missing_date_policy"], forecasts=[], notes=[],
        )

    monkeypatch.setattr(forecasting_api, "forecast_demand", fake_forecast_demand)
    response = generate_forecast(ForecastRequest(sales=[], missingDatePolicy="impute_zero"))
    assert captured["missing_date_policy"] == "exclude"
    assert response.missingDatePolicy == "exclude"


def test_fastapi_pipeline_does_not_treat_sales_rows_as_complete(monkeypatch) -> None:
    import app.api.forecasting as forecasting_api
    from app.schemas.forecasting import DemandForecastResponse

    captured = {}

    def fake_forecast_demand(**kwargs):
        captured.update(kwargs)
        return DemandForecastResponse(
            timezone="UTC", dateGrain="calendar-day", productCount=1,
            forecastHorizonDays=7, windowDays=7,
            missingDatePolicy=kwargs["missing_date_policy"], forecasts=[], notes=[],
        )

    monkeypatch.setattr(forecasting_api, "forecast_demand", fake_forecast_demand)
    generate_forecast(ForecastRequest(sales=[
        {"productId": PRODUCT, "quantity": 5, "soldAt": "2026-01-01T10:00:00Z"},
        {"productId": PRODUCT, "quantity": 7, "soldAt": "2026-01-03T10:00:00Z"},
    ]))
    assert captured["missing_date_policy"] == "exclude"
    assert captured["data"].products[0].observations == []
    assert captured["data"].products[0].observationCount == 0


def test_fastapi_pipeline_accepts_additive_evidence_without_response_contract_change(monkeypatch) -> None:
    import app.api.forecasting as forecasting_api
    from app.schemas.forecasting import DemandForecastResponse

    captured = {}

    def fake_forecast_demand(**kwargs):
        captured.update(kwargs)
        return DemandForecastResponse(
            timezone="UTC", dateGrain="calendar-day", productCount=1,
            forecastHorizonDays=7, windowDays=7,
            missingDatePolicy=kwargs["missing_date_policy"], forecasts=[], notes=[],
        )

    monkeypatch.setattr(forecasting_api, "forecast_demand", fake_forecast_demand)
    request = ForecastRequest(
        sales=[
            {"productId": PRODUCT, "quantity": 5, "soldAt": "2026-01-01T10:00:00Z"},
            {"productId": PRODUCT, "quantity": 7, "soldAt": "2026-01-03T10:00:00Z"},
        ],
        observationEvidence=[
            _evidence(businessDate="2026-01-01", unitsSold=5),
            _evidence(unitsSold=0),
            _evidence(businessDate="2026-01-03", unitsSold=7),
        ],
    )
    response = generate_forecast(request)
    assert [row.observedQuantity for row in captured["data"].products[0].observations] == [5, 0, 7]
    assert set(response.model_dump()) == {
        "timezone", "dateGrain", "productCount", "forecastHorizonDays",
        "windowDays", "missingDatePolicy", "forecasts", "notes",
    }


def test_fastapi_http_pipeline_preserves_legacy_request_compatibility(monkeypatch) -> None:
    """Exercise request parsing, service auth boundary, qualification, and response schema."""
    import app.api.forecasting as forecasting_api
    import app.main as main_module
    from fastapi.testclient import TestClient
    from app.schemas.forecasting import DemandForecastResponse

    captured = {}

    monkeypatch.setattr(main_module, "verify_service_jwt", lambda authorization, organization_id: organization_id)

    def fake_forecast_demand(**kwargs):
        captured.update(kwargs)
        return DemandForecastResponse(
            timezone="UTC", dateGrain="calendar-day", productCount=len(kwargs["data"].products),
            forecastHorizonDays=7, windowDays=7,
            missingDatePolicy=kwargs["missing_date_policy"], forecasts=[], notes=[],
        )

    monkeypatch.setattr(forecasting_api, "forecast_demand", fake_forecast_demand)
    client = TestClient(main_module.app)
    response = client.post(
        "/forecast",
        headers={"Authorization": "Bearer test-token", "X-Organization-ID": "org-1"},
        json={"sales": [
            {"productId": PRODUCT, "quantity": 5, "soldAt": "2026-01-01T10:00:00Z"},
            {"productId": PRODUCT, "quantity": 7, "soldAt": "2026-01-03T10:00:00Z"},
        ], "missingDatePolicy": "impute_zero"},
    )

    assert response.status_code == 200
    assert response.json()["missingDatePolicy"] == "exclude"
    assert captured["missing_date_policy"] == "exclude"
    assert captured["data"].products[0].observations == []
    assert set(response.json()) == {
        "timezone", "dateGrain", "productCount", "forecastHorizonDays",
        "windowDays", "missingDatePolicy", "forecasts", "notes",
    }
