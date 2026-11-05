"""Tests for Random Forest demand forecasting model (Task 6 Stage 3)."""

from __future__ import annotations

import copy
import math
import numpy as np
import pandas as pd
import pytest

from app.schemas.dataset import DemandObservation, ProductDemandSeries
from app.schemas.stockout import StockoutPeriod
from app.services.forecasting.models.random_forest import (
    RandomForestDemandModel,
    RandomForestForecastResult,
    forecast_random_forest,
)

PRODUCT_A = "11111111-1111-1111-1111-111111111111"
PRODUCT_B = "22222222-2222-2222-2222-222222222222"


def _make_series(
    dates_and_quantities: list[tuple[str, int]],
    product_id: str = PRODUCT_A,
) -> ProductDemandSeries:
    """Fixture helper to construct a ProductDemandSeries."""
    if not dates_and_quantities:
        return ProductDemandSeries(
            productId=product_id,
            firstObservedDate=None,
            lastObservedDate=None,
            historySpanDays=0,
            observationCount=0,
            totalObservedQuantity=0,
            missingDates=[],
            observations=[],
        )

    observations = [
        DemandObservation(date=d, observedQuantity=q, saleCount=1)
        for d, q in dates_and_quantities
    ]
    first_date = observations[0].date
    last_date = observations[-1].date
    obs_dates = {o.date for o in observations}
    span = (pd.Timestamp(last_date) - pd.Timestamp(first_date)).days + 1
    cal = pd.date_range(start=first_date, end=last_date, freq="D").strftime("%Y-%m-%d")
    missing = [d for d in cal if d not in obs_dates]

    return ProductDemandSeries(
        productId=product_id,
        firstObservedDate=first_date,
        lastObservedDate=last_date,
        historySpanDays=span,
        observationCount=len(observations),
        totalObservedQuantity=sum(o.observedQuantity for o in observations),
        missingDates=missing,
        observations=observations,
    )


# ---------------------------------------------------------------------------
# 1. Basic Model Fitting
# ---------------------------------------------------------------------------

def test_random_forest_basic_fitting() -> None:
    # 35 days of synthetic data (enough for burn-in of 14 lags + > 10 training samples)
    start_ts = pd.Timestamp("2026-01-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 10 + (i % 7))
        for i in range(35)
    ]
    series = _make_series(dates_qtys)

    res = forecast_random_forest(series, forecast_horizon_days=7)

    assert isinstance(res, RandomForestForecastResult)
    assert res.status == "ready"
    assert res.modelName == "random_forest"
    assert res.forecastHorizonDays == 7
    assert len(res.predictions) == 7
    assert res.trainingSampleCount >= 10
    assert len(res.featureNames) == 11
    assert set(res.featureImportances.keys()) == set(res.featureNames)


# ---------------------------------------------------------------------------
# 2. Increasing Demand Pattern
# ---------------------------------------------------------------------------

def test_random_forest_increasing_demand() -> None:
    start_ts = pd.Timestamp("2026-02-01")
    # Upward trajectory: 10, 11, ..., 44
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 10 + i)
        for i in range(35)
    ]
    series = _make_series(dates_qtys)

    res = forecast_random_forest(series, forecast_horizon_days=7)
    assert res.has_predictions
    floats = [p.predictedQuantityFloat for p in res.predictions]

    # Predictions should reflect high demand (above the historical average of 27)
    for f in floats:
        assert f >= 25.0
        assert math.isfinite(f)


# ---------------------------------------------------------------------------
# 3. Decreasing Demand Pattern
# ---------------------------------------------------------------------------

def test_random_forest_decreasing_demand() -> None:
    start_ts = pd.Timestamp("2026-03-01")
    # Downward trajectory: 50 down to 16
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), max(1, 50 - i))
        for i in range(35)
    ]
    series = _make_series(dates_qtys)

    res = forecast_random_forest(series, forecast_horizon_days=7)
    assert res.has_predictions
    floats = [p.predictedQuantityFloat for p in res.predictions]

    for f in floats:
        assert f <= 35.0
        assert f >= 0.0
        assert math.isfinite(f)


# ---------------------------------------------------------------------------
# 4. Constant Demand
# ---------------------------------------------------------------------------

def test_random_forest_constant_demand() -> None:
    start_ts = pd.Timestamp("2026-04-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 20)
        for i in range(35)
    ]
    series = _make_series(dates_qtys)

    res = forecast_random_forest(series, forecast_horizon_days=7)
    assert res.status == "ready"

    for p in res.predictions:
        assert math.isclose(p.predictedQuantityFloat, 20.0, rel_tol=1e-3)
        assert p.predictedQuantity == 20


# ---------------------------------------------------------------------------
# 5. Zero Demand
# ---------------------------------------------------------------------------

def test_random_forest_zero_demand() -> None:
    start_ts = pd.Timestamp("2026-05-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 0)
        for i in range(35)
    ]
    series = _make_series(dates_qtys)

    res = forecast_random_forest(series, forecast_horizon_days=5)
    assert res.status == "ready"

    for p in res.predictions:
        assert p.predictedQuantityFloat == 0.0
        assert p.predictedQuantity == 0


# ---------------------------------------------------------------------------
# 6. Sparse Historical Data
# ---------------------------------------------------------------------------

def test_random_forest_sparse_historical_data() -> None:
    # 25 total days span (enough for 11 valid samples with min_train_samples=10)
    start_ts = pd.Timestamp("2026-06-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 15)
        for i in range(25)
    ]
    series = _make_series(dates_qtys)

    # With total_rows < 30, it should fit but flag as 'limited_history'
    res = forecast_random_forest(series, forecast_horizon_days=5)
    assert res.status == "limited_history"
    assert res.has_predictions
    assert any("limited for Random Forest" in n for n in res.notes)


# ---------------------------------------------------------------------------
# 7. Insufficient History Fallback
# ---------------------------------------------------------------------------

def test_random_forest_insufficient_history() -> None:
    # 1. Empty series
    res_empty = forecast_random_forest(_make_series([]))
    assert res_empty.status == "insufficient_history"
    assert res_empty.predictions == []

    # 2. Only 10 days of history (cannot even produce lag_14, 0 valid training rows)
    start_ts = pd.Timestamp("2026-07-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 10)
        for i in range(10)
    ]
    res_short = forecast_random_forest(_make_series(dates_qtys))
    assert res_short.status == "insufficient_history"
    assert res_short.predictions == []
    assert any("Insufficient valid training samples" in n for n in res_short.notes)


# ---------------------------------------------------------------------------
# 8. Missing Lag Features Handling
# ---------------------------------------------------------------------------

def test_random_forest_burn_in_missing_lags_are_dropped() -> None:
    # 20 consecutive days. Rows 0..13 will have NaN for lag_14.
    # Only rows 14..19 (6 rows) have full features.
    start_ts = pd.Timestamp("2026-08-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 10)
        for i in range(20)
    ]
    # With min_train_samples=5, 6 valid rows are sufficient!
    res = forecast_random_forest(
        _make_series(dates_qtys),
        min_train_samples=5,
        forecast_horizon_days=3,
    )
    assert res.status == "limited_history"
    assert res.trainingSampleCount == 6
    assert len(res.predictions) == 3


# ---------------------------------------------------------------------------
# 9. Stockout-Censored Training Rows
# ---------------------------------------------------------------------------

def test_random_forest_stockout_censored_training_rows() -> None:
    # 40 days of history. Days 20..24 are confirmed stockout (0 units).
    start_ts = pd.Timestamp("2026-09-01")
    dates_qtys = []
    for i in range(40):
        d_str = (start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d")
        qty = 0 if 20 <= i <= 24 else 50
        dates_qtys.append((d_str, qty))
    series = _make_series(dates_qtys)

    stockout = StockoutPeriod(
        startDate="2026-09-21",
        endDate="2026-09-25",
        durationDays=5,
        classification="confirmed_stockout",
        confidence=0.95,
        evidence=["Inventory snapshot was 0"],
    )

    res = forecast_random_forest(
        series,
        stockout_periods=[stockout],
        censor_confirmed_stockouts=True,
        forecast_horizon_days=5,
    )

    assert res.status == "ready"
    assert res.censoredTrainingRowCount == 5
    # Because confirmed stockout days were excluded from training targets,
    # the model learned genuine demand (50), not artificial zeros!
    for p in res.predictions:
        assert math.isclose(p.predictedQuantityFloat, 50.0, rel_tol=1e-2)
        assert p.predictedQuantity == 50


# ---------------------------------------------------------------------------
# 10. Suspected Stockout Handling
# ---------------------------------------------------------------------------

def test_random_forest_suspected_stockout_handling() -> None:
    start_ts = pd.Timestamp("2026-10-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 30)
        for i in range(35)
    ]
    series = _make_series(dates_qtys)

    suspected = StockoutPeriod(
        startDate="2026-10-15",
        endDate="2026-10-17",
        durationDays=3,
        classification="suspected_stockout",
        confidence=0.7,
        evidence=["Circumstantial replenishment gap"],
    )

    # Default: censor_suspected_stockouts is False -> not censored
    res_not_censored = forecast_random_forest(
        series,
        stockout_periods=[suspected],
        censor_suspected_stockouts=False,
    )
    assert res_not_censored.censoredTrainingRowCount == 0

    # Explicit: censor_suspected_stockouts is True -> censored
    res_censored = forecast_random_forest(
        series,
        stockout_periods=[suspected],
        censor_suspected_stockouts=True,
    )
    assert res_censored.censoredTrainingRowCount == 3


# ---------------------------------------------------------------------------
# 11. Recursive 7-Day Forecasts
# ---------------------------------------------------------------------------

def test_random_forest_recursive_7_day_forecast() -> None:
    start_ts = pd.Timestamp("2026-11-01")
    # Weekly periodic demand: high on weekends (Sat, Sun), low on weekdays
    dates_qtys = []
    for i in range(42):
        ts = start_ts + pd.Timedelta(days=i)
        qty = 40 if ts.day_of_week >= 5 else 10
        dates_qtys.append((ts.strftime("%Y-%m-%d"), qty))
    series = _make_series(dates_qtys)

    res = forecast_random_forest(series, forecast_horizon_days=7)
    assert len(res.predictions) == 7

    # Check future dates are consecutive
    expected_dates = [
        (start_ts + pd.Timedelta(days=42 + i)).strftime("%Y-%m-%d")
        for i in range(7)
    ]
    assert [p.date for p in res.predictions] == expected_dates


# ---------------------------------------------------------------------------
# 12. Recursive 14-Day Forecasts
# ---------------------------------------------------------------------------

def test_random_forest_recursive_14_day_forecast() -> None:
    start_ts = pd.Timestamp("2026-12-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 25)
        for i in range(45)
    ]
    series = _make_series(dates_qtys)

    res = forecast_random_forest(series, forecast_horizon_days=14)
    assert len(res.predictions) == 14

    for p in res.predictions:
        assert math.isclose(p.predictedQuantityFloat, 25.0, rel_tol=1e-2)
        assert p.predictedQuantity == 25


# ---------------------------------------------------------------------------
# 13. Prevention of Future Data Leakage
# ---------------------------------------------------------------------------

def test_random_forest_no_future_data_leakage() -> None:
    # 40 days history ending on 2026-05-10
    start_ts = pd.Timestamp("2026-04-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 10)
        for i in range(40)
    ]
    series = _make_series(dates_qtys)

    model = RandomForestDemandModel(random_state=42)
    model.fit(series)

    # Forecast for 7 future days (2026-05-11 to 2026-05-17)
    preds = model.predict(horizon_days=7)

    # Verify that future dates never appeared in working history during fit
    fit_dates = set(model._working_history_dates)
    for p in preds:
        assert p.date not in fit_dates


# ---------------------------------------------------------------------------
# 14. Non-Negative Predictions
# ---------------------------------------------------------------------------

def test_random_forest_non_negative_predictions() -> None:
    start_ts = pd.Timestamp("2026-01-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), max(0, 5 - i))
        for i in range(35)
    ]
    series = _make_series(dates_qtys)

    res = forecast_random_forest(series, forecast_horizon_days=10)
    for p in res.predictions:
        assert p.predictedQuantity >= 0
        assert p.predictedQuantityFloat >= 0.0


# ---------------------------------------------------------------------------
# 15. Finite Predictions
# ---------------------------------------------------------------------------

def test_random_forest_finite_predictions() -> None:
    start_ts = pd.Timestamp("2026-02-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 100)
        for i in range(35)
    ]
    series = _make_series(dates_qtys)

    res = forecast_random_forest(series, forecast_horizon_days=7)
    for p in res.predictions:
        assert math.isfinite(p.predictedQuantityFloat)
        assert not math.isnan(p.predictedQuantityFloat)


# ---------------------------------------------------------------------------
# 16. Deterministic Results with Fixed Random State
# ---------------------------------------------------------------------------

def test_random_forest_deterministic_with_fixed_seed() -> None:
    start_ts = pd.Timestamp("2026-03-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), (i * 7) % 23)
        for i in range(40)
    ]
    series = _make_series(dates_qtys)

    res1 = forecast_random_forest(series, random_state=42, forecast_horizon_days=7)
    res2 = forecast_random_forest(series, random_state=42, forecast_horizon_days=7)

    assert res1.trainingSampleCount == res2.trainingSampleCount
    assert res1.featureImportances == res2.featureImportances
    for p1, p2 in zip(res1.predictions, res2.predictions):
        assert p1.date == p2.date
        assert p1.predictedQuantity == p2.predictedQuantity
        assert p1.predictedQuantityFloat == p2.predictedQuantityFloat


# ---------------------------------------------------------------------------
# 17. Input Immutability
# ---------------------------------------------------------------------------

def test_random_forest_preserves_input_immutability() -> None:
    start_ts = pd.Timestamp("2026-04-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 15)
        for i in range(35)
    ]
    series = _make_series(dates_qtys)
    series_clone = copy.deepcopy(series)

    _ = forecast_random_forest(series, forecast_horizon_days=7)

    assert series == series_clone
    assert len(series.observations) == len(series_clone.observations)
    for obs, obs_c in zip(series.observations, series_clone.observations):
        assert obs.date == obs_c.date
        assert obs.observedQuantity == obs_c.observedQuantity


# ---------------------------------------------------------------------------
# 18. Invalid Parameter Handling
# ---------------------------------------------------------------------------

def test_random_forest_invalid_parameters_raise_value_error() -> None:
    with pytest.raises(ValueError, match="n_estimators must be >= 1"):
        RandomForestDemandModel(n_estimators=0)

    with pytest.raises(ValueError, match="max_depth must be >= 1"):
        RandomForestDemandModel(max_depth=0)

    with pytest.raises(ValueError, match="min_samples_leaf must be >= 1"):
        RandomForestDemandModel(min_samples_leaf=0)

    with pytest.raises(ValueError, match="min_train_samples must be >= 1"):
        RandomForestDemandModel(min_train_samples=0)

    model = RandomForestDemandModel()
    with pytest.raises(ValueError, match="horizon_days must be a positive integer"):
        model.predict(horizon_days=0)
