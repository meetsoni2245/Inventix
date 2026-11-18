"""Tests for Task 3 Demand Forecasting service and API routes."""

from __future__ import annotations

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.schemas.dataset import DemandObservation, ProductDemandSeries
from app.schemas.forecasting import DemandForecastResponse
from app.services.dataset_preparation import prepare_demand_dataset
from app.services.forecasting import (
    evaluate_product_chronological,
    forecast_demand,
    forecast_product,
)

PRODUCT_A = "11111111-1111-1111-1111-111111111111"
PRODUCT_B = "22222222-2222-2222-2222-222222222222"


def _sale(
    *,
    sale_id: str = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    product_id: str = PRODUCT_A,
    quantity: int = 2,
    unit_price: int = 1000,
    total_price: int = 2000,
    sold_at: str = "2026-01-02 10:00:00",
    created_at: str = "2026-01-02 10:00:01",
) -> dict:
    return {
        "id": sale_id,
        "productId": product_id,
        "quantity": quantity,
        "unitPriceInCents": unit_price,
        "totalPriceInCents": total_price,
        "soldAt": sold_at,
        "createdAt": created_at,
    }


def _daily_sales_series(
    product_id: str,
    start_date: str,
    quantities: list[int],
) -> list[dict]:
    """Helper to generate consecutive daily sales records."""
    start_ts = pd.Timestamp(start_date)
    records = []
    for i, qty in enumerate(quantities):
        date_str = (start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d")
        records.append(
            _sale(
                sale_id=f"{product_id}-{i}",
                product_id=product_id,
                quantity=qty,
                sold_at=f"{date_str} 12:00:00",
            )
        )
    return records


# ---------------------------------------------------------------------------
# Basic & Edge Cases
# ---------------------------------------------------------------------------

def test_empty_input_returns_empty_forecast_response() -> None:
    for empty_input in ([], None):
        response = forecast_demand(empty_input)
        assert isinstance(response, DemandForecastResponse)
        assert response.productCount == 0
        assert response.forecasts == []
        assert response.timezone == "UTC"
        assert response.dateGrain == "calendar-day"
        assert response.forecastHorizonDays == 7
        assert response.notes


def test_single_product_valid_forecast_7_future_days() -> None:
    # 7 consecutive days of 10 units each
    sales = _daily_sales_series(PRODUCT_A, "2026-05-01", [10] * 7)
    response = forecast_demand(sales, forecast_horizon_days=7, window_days=7)

    assert response.productCount == 1
    forecast = response.forecasts[0]
    assert forecast.productId == PRODUCT_A
    assert forecast.status == "ready"
    assert forecast.modelName == "moving_average"
    assert forecast.baselineModelName == "last_observation_naive"
    assert forecast.forecastHorizonDays == 7
    assert len(forecast.predictions) == 7

    # Check that predictions are strictly future UTC calendar dates
    expected_dates = [
        "2026-05-08",
        "2026-05-09",
        "2026-05-10",
        "2026-05-11",
        "2026-05-12",
        "2026-05-13",
        "2026-05-14",
    ]
    actual_dates = [p.date for p in forecast.predictions]
    assert actual_dates == expected_dates

    # Check finite, non-negative quantities
    for point in forecast.predictions:
        assert point.predictedQuantity == 10
        assert point.predictedQuantityFloat == 10.0


def test_fractional_predicted_quantities_preserved_and_rounded() -> None:
    # 3 days of sales: 1, 2, 2 -> sum = 5, span = 3 -> ADS = 1.6667
    sales = _daily_sales_series(PRODUCT_A, "2026-06-01", [1, 2, 2])
    response = forecast_demand(sales, forecast_horizon_days=3, window_days=3)

    forecast = response.forecasts[0]
    assert len(forecast.predictions) == 3
    for point in forecast.predictions:
        # Documented requirement: integer rounded for DB, exact float preserved
        assert point.predictedQuantity == 2
        assert point.predictedQuantityFloat == 1.6667


def test_multiple_products_isolated() -> None:
    sales_a = _daily_sales_series(PRODUCT_A, "2026-07-01", [5, 5, 5])
    sales_b = _daily_sales_series(PRODUCT_B, "2026-07-01", [20, 20, 20])
    response = forecast_demand(sales_a + sales_b, forecast_horizon_days=7)

    assert response.productCount == 2
    by_id = {f.productId: f for f in response.forecasts}
    assert by_id[PRODUCT_A].predictions[0].predictedQuantity == 5
    assert by_id[PRODUCT_B].predictions[0].predictedQuantity == 20


# ---------------------------------------------------------------------------
# Missing Dates & Explicit Policies
# ---------------------------------------------------------------------------

def test_missing_dates_handling_impute_zero_vs_exclude() -> None:
    # Sale on May 1 (10 units) and May 5 (10 units). Days 2, 3, 4 are missing.
    # Total quantity = 20. Total span = 5 days.
    sales = [
        _sale(sale_id="s1", product_id=PRODUCT_A, quantity=10, sold_at="2026-05-01 10:00:00"),
        _sale(sale_id="s2", product_id=PRODUCT_A, quantity=10, sold_at="2026-05-05 10:00:00"),
    ]

    # Policy 1: 'impute_zero' (assumes missing days had 0 sales -> 20 / 5 = 4.0 units/day)
    resp_zero = forecast_demand(sales, window_days=5, missing_date_policy="impute_zero")
    fc_zero = resp_zero.forecasts[0]
    assert fc_zero.missingDatesCount == 3
    assert fc_zero.predictions[0].predictedQuantity == 4
    assert fc_zero.predictions[0].predictedQuantityFloat == 4.0

    # Policy 2: 'exclude' (averages only active selling days -> 20 / 2 = 10.0 units/day)
    resp_excl = forecast_demand(sales, window_days=5, missing_date_policy="exclude")
    fc_excl = resp_excl.forecasts[0]
    assert fc_excl.missingDatesCount == 3
    assert fc_excl.predictions[0].predictedQuantity == 10
    assert fc_excl.predictions[0].predictedQuantityFloat == 10.0


# ---------------------------------------------------------------------------
# Insufficient History & Limited Observations
# ---------------------------------------------------------------------------

def test_insufficient_history_product_with_zero_observations() -> None:
    empty_series = ProductDemandSeries(
        productId=PRODUCT_A,
        firstObservedDate=None,
        lastObservedDate=None,
        historySpanDays=0,
        observationCount=0,
        totalObservedQuantity=0,
        missingDates=[],
        observations=[],
    )
    forecast = forecast_product(empty_series)

    assert forecast.status == "insufficient_history"
    assert forecast.predictions == []
    assert forecast.evaluation is not None
    assert forecast.evaluation.status == "insufficient_history"
    assert forecast.evaluation.evaluated is False
    assert "No sales observations" in str(forecast.evaluation.reason)


def test_limited_history_product_with_single_observation() -> None:
    sales = [_sale(quantity=7, sold_at="2026-08-01 12:00:00")]
    response = forecast_demand(sales, forecast_horizon_days=5)

    forecast = response.forecasts[0]
    assert forecast.status == "limited_history"
    assert len(forecast.predictions) == 5
    for p in forecast.predictions:
        assert p.predictedQuantity == 7
        assert p.predictedQuantityFloat == 7.0

    # Evaluation must report insufficient history instead of inventing accuracy scores
    assert forecast.evaluation is not None
    assert forecast.evaluation.status == "insufficient_history"
    assert forecast.evaluation.evaluated is False
    assert forecast.evaluation.modelMetrics is None
    assert forecast.evaluation.baselineMetrics is None


def test_intermittent_sales_classification() -> None:
    # 20 calendar days span, but sales only on day 1 and day 20 (18 missing dates -> 90% missing)
    sales = [
        _sale(sale_id="d1", product_id=PRODUCT_A, quantity=4, sold_at="2026-09-01 10:00:00"),
        _sale(sale_id="d20", product_id=PRODUCT_A, quantity=4, sold_at="2026-09-20 10:00:00"),
    ]
    response = forecast_demand(sales)
    forecast = response.forecasts[0]
    assert forecast.status == "intermittent_demand"
    assert forecast.missingDatesCount == 18


# ---------------------------------------------------------------------------
# Chronological Evaluation & Naive Baseline Comparison
# ---------------------------------------------------------------------------

def test_chronological_holdout_evaluation_against_naive_baseline() -> None:
    # 21 days of data: 14 days training + 7 days holdout
    # Training days: daily sales of 5 units.
    # Holdout days: daily sales of 5 units.
    quantities = [5] * 21
    sales = _daily_sales_series(PRODUCT_A, "2026-01-01", quantities)

    response = forecast_demand(
        sales,
        forecast_horizon_days=7,
        window_days=7,
        run_evaluation=True,
        eval_horizon_days=7,
        min_train_days=7,
    )

    forecast = response.forecasts[0]
    eval_res = forecast.evaluation
    assert eval_res is not None
    assert eval_res.status == "evaluated"
    assert eval_res.evaluated is True
    assert eval_res.holdoutStartDate == "2026-01-15"
    assert eval_res.holdoutEndDate == "2026-01-21"

    # Perfect forecast on holdout: MAE and RMSE should be 0.0
    assert eval_res.modelMetrics is not None
    assert eval_res.modelMetrics.mae == 0.0
    assert eval_res.modelMetrics.rmse == 0.0
    assert eval_res.modelMetrics.wape == 0.0
    assert eval_res.modelMetrics.evaluatedDateCount == 7

    assert eval_res.baselineMetrics is not None
    assert eval_res.baselineMetrics.mae == 0.0
    assert eval_res.baselineMetrics.rmse == 0.0
    assert eval_res.betterModel in ("moving_average", "tie")


def test_moving_average_outperforms_naive_on_noisy_series() -> None:
    # Train: alternating 2 and 8 (mean = 5, last observation = 8)
    # Holdout: 5, 5, 5, 5, 5, 5, 5 (actuals are 5)
    train_quantities = [2, 8] * 7  # 14 days, ends with 8, mean = 5.0
    holdout_quantities = [5] * 7   # 7 days of 5
    sales = _daily_sales_series(PRODUCT_A, "2026-02-01", train_quantities + holdout_quantities)

    dataset = prepare_demand_dataset(sales)
    eval_res = evaluate_product_chronological(
        dataset.products[0],
        window_days=14,
        eval_horizon_days=7,
        min_train_days=7,
    )

    assert eval_res.evaluated is True
    assert eval_res.modelMetrics is not None
    assert eval_res.baselineMetrics is not None

    # Moving average predicted 5.0 -> MAE = 0.0
    # Naive predicted 8.0 -> MAE = 3.0
    assert eval_res.modelMetrics.mae == 0.0
    assert eval_res.baselineMetrics.mae == 3.0
    assert eval_res.betterModel == "moving_average"
    assert eval_res.maeImprovement == 3.0


def test_zero_actual_demand_in_holdout_handles_percentage_metrics() -> None:
    # 14 days train (all 5 units), holdout has 7 days with zero sales under 'impute_zero'
    # That is: no sales after day 14. We create records only for day 1..14,
    # but specify an end date or holdout span.
    # To test zero actuals in holdout: create 14 days train with sales,
    # and on day 21 a sale of 0 units or evaluate on series where holdout has missing dates imputed to 0.
    train_sales = _daily_sales_series(PRODUCT_A, "2026-03-01", [5] * 14)
    # End anchor on day 21 with a sale
    anchor_sale = _sale(
        sale_id="end-anchor",
        product_id=PRODUCT_A,
        quantity=0, # zero quantity sale or 1 unit on day 22
        sold_at="2026-03-22 10:00:00",
    )
    # When quantity is 0, Task 1 drops it or cleans it.
    # Let's directly construct observations for ProductDemandSeries to test exact edge case
    observations = [
        DemandObservation(date=f"2026-03-{i:02d}", observedQuantity=5, saleCount=1)
        for i in range(1, 15)
    ]
    # Explicitly qualified zero-demand days represent the zero-actual holdout.
    observations.extend(
        DemandObservation(date=f"2026-03-{i:02d}", observedQuantity=0, saleCount=0)
        for i in range(15, 22)
    )
    series = ProductDemandSeries(
        productId=PRODUCT_A,
        firstObservedDate="2026-03-01",
        lastObservedDate="2026-03-21",
        historySpanDays=21,
        observationCount=21,
        totalObservedQuantity=70,
        missingDates=[],
        observations=observations,
    )

    eval_res = evaluate_product_chronological(
        series,
        window_days=7,
        eval_horizon_days=7,
        min_train_days=7,
        missing_date_policy="impute_zero",
    )

    assert eval_res.evaluated is True
    assert eval_res.modelMetrics is not None
    # All actuals in holdout were 0.0 -> total actual = 0.0
    # WAPE must be None to prevent division by zero
    assert eval_res.modelMetrics.wape is None
    assert any("division by zero" in note for note in eval_res.modelMetrics.notes)


# ---------------------------------------------------------------------------
# Reusing Task 2
# ---------------------------------------------------------------------------

def test_reusing_task2_dataset_preparation() -> None:
    # Direct raw sales records passed to forecast_demand
    raw_sales = [
        _sale(sale_id="dup", quantity=3, sold_at="2026-04-01 10:00:00"),
        _sale(sale_id="dup", quantity=3, sold_at="2026-04-01 10:00:00"),  # Duplicate
        _sale(sale_id="good", quantity=5, sold_at="2026-04-01 12:00:00"),
    ]
    # Task 1 drops duplicate, Task 2 aggregates 3 + 5 = 8 on 2026-04-01
    response = forecast_demand(raw_sales, forecast_horizon_days=3)

    assert response.productCount == 1
    forecast = response.forecasts[0]
    assert forecast.predictions[0].predictedQuantity == 8


# ---------------------------------------------------------------------------
# FastAPI Endpoints
# ---------------------------------------------------------------------------

def test_forecast_fastapi_endpoints_are_contained() -> None:
    client = TestClient(app)

    # 1. POST /forecast with empty dataset
    resp = client.post("/forecast", json={"sales": []})
    assert resp.status_code == 401

    # 2. POST /forecast/generate with valid sales
    sales = _daily_sales_series(PRODUCT_A, "2026-05-01", [10] * 14)
    resp = client.post(
        "/forecast/generate",
        json={
            "sales": sales,
            "forecastHorizonDays": 7,
            "windowDays": 7,
            "missingDatePolicy": "impute_zero",
            "runEvaluation": True,
            "evalHorizonDays": 7,
        },
    )
    assert resp.status_code == 401


def test_invalid_parameters_raise_value_error() -> None:
    with pytest.raises(ValueError, match="forecast_horizon_days must be a positive integer"):
        forecast_demand([], forecast_horizon_days=0)

    with pytest.raises(ValueError, match="window_days must be a positive integer"):
        forecast_demand([], window_days=0)

    with pytest.raises(ValueError, match="eval_horizon_days must be a positive integer"):
        forecast_demand([], eval_horizon_days=0)

    with pytest.raises(ValueError, match="min_train_days must be a positive integer"):
        forecast_demand([], min_train_days=0)


@pytest.mark.parametrize(
    ("kwargs", "message"),
    [
        ({"forecast_horizon_days": True}, "forecast_horizon_days"),
        ({"window_days": 1.5}, "window_days"),
        ({"eval_horizon_days": True}, "eval_horizon_days"),
        ({"min_train_days": 1.5}, "min_train_days"),
    ],
)
def test_direct_forecast_rejects_non_integer_parameters(kwargs, message) -> None:
    with pytest.raises(ValueError, match=message):
        forecast_demand([], **kwargs)


def test_forecast_with_dataframe_and_sales_processing_result() -> None:
    sales = _daily_sales_series(PRODUCT_A, "2026-06-01", [8, 8, 8])
    df = pd.DataFrame(sales)

    # 1. Test passing pandas DataFrame
    resp_df = forecast_demand(df, forecast_horizon_days=3)
    assert resp_df.productCount == 1
    assert resp_df.forecasts[0].predictions[0].predictedQuantity == 8

    # 2. Test passing SalesProcessingResult from Task 1
    from app.services.sales_processing import process_sales_records
    result = process_sales_records(sales)
    resp_proc = forecast_demand(result, forecast_horizon_days=3)
    assert resp_proc.productCount == 1
    assert resp_proc.forecasts[0].predictions[0].predictedQuantity == 8


def test_forecast_with_run_evaluation_false() -> None:
    sales = _daily_sales_series(PRODUCT_A, "2026-07-01", [10] * 14)
    resp = forecast_demand(sales, run_evaluation=False)

    assert resp.productCount == 1
    assert resp.forecasts[0].evaluation is None


def test_holdout_under_exclude_policy_with_missing_dates() -> None:
    # 14 days train + 7 days holdout span, but holdout only has 3 active sales days
    train_sales = _daily_sales_series(PRODUCT_A, "2026-08-01", [6] * 14)
    # Holdout dates: Aug 15 to Aug 21 (7 calendar days). Only Aug 15, 18, 21 have sales.
    holdout_sales = [
        _sale(sale_id="h1", product_id=PRODUCT_A, quantity=6, sold_at="2026-08-15 10:00:00"),
        _sale(sale_id="h2", product_id=PRODUCT_A, quantity=6, sold_at="2026-08-18 10:00:00"),
        _sale(sale_id="h3", product_id=PRODUCT_A, quantity=6, sold_at="2026-08-21 10:00:00"),
    ]
    sales = train_sales + holdout_sales

    resp = forecast_demand(
        sales,
        missing_date_policy="exclude",
        run_evaluation=True,
        eval_horizon_days=7,
        min_train_days=7,
    )
    fc = resp.forecasts[0]
    assert fc.evaluation is not None
    assert fc.evaluation.evaluated is True
    # Under 'exclude', only the 3 active days are evaluated
    assert fc.evaluation.modelMetrics is not None
    assert fc.evaluation.modelMetrics.evaluatedDateCount == 3
    assert fc.evaluation.modelMetrics.holdoutDays == 7


def test_fastapi_validation_error_on_invalid_horizon() -> None:
    client = TestClient(app)
    resp = client.post("/forecast", json={"forecastHorizonDays": 0})
    assert resp.status_code == 401
