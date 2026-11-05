"""Tests for Stage 2 statistical forecasting models (Seasonal Naive and Exponential Smoothing)."""

from __future__ import annotations

import copy
import math
import numpy as np
import pandas as pd
import pytest

from app.schemas.dataset import DemandObservation, ProductDemandSeries
from app.schemas.stockout import StockoutPeriod
from app.services.forecasting.models import (
    HoltLinearTrendModel,
    SeasonalNaiveModel,
    SimpleExponentialSmoothingModel,
    forecast_exponential_smoothing,
    forecast_holt_linear,
    forecast_seasonal_naive,
    forecast_simple_exponential_smoothing,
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


# ===========================================================================
# PART 1: SEASONAL NAIVE FORECASTING TESTS
# ===========================================================================

def test_seasonal_naive_seven_day_pattern() -> None:
    # 7 distinct daily sales representing Monday through Sunday:
    # Mon: 10, Tue: 20, Wed: 30, Thu: 40, Fri: 50, Sat: 60, Sun: 70
    daily_pattern = [10, 20, 30, 40, 50, 60, 70]
    dates = [f"2026-05-{i:02d}" for i in range(1, 8)]
    series = _make_series(list(zip(dates, daily_pattern)))

    res = forecast_seasonal_naive(series, forecast_horizon_days=7)

    assert res.status == "ready"
    assert res.modelName == "seasonal_naive"
    assert res.seasonLength == 7
    assert len(res.predictions) == 7

    # Check future dates: May 8 to May 14
    expected_dates = [f"2026-05-{i:02d}" for i in range(8, 15)]
    assert [p.date for p in res.predictions] == expected_dates

    # Next 7 days should replicate the previous 7 days exactly
    predicted_floats = [p.predictedQuantityFloat for p in res.predictions]
    assert predicted_floats == [10.0, 20.0, 30.0, 40.0, 50.0, 60.0, 70.0]
    assert [p.predictedQuantity for p in res.predictions] == daily_pattern


def test_seasonal_naive_repeated_weekly_pattern_long_horizon() -> None:
    # Horizon is 21 days (3 full cycles)
    pattern = [5, 10, 15, 20, 25, 30, 35]
    dates = [f"2026-06-{i:02d}" for i in range(1, 8)]
    series = _make_series(list(zip(dates, pattern)))

    res = forecast_seasonal_naive(series, forecast_horizon_days=21)

    assert len(res.predictions) == 21
    predicted_floats = [p.predictedQuantityFloat for p in res.predictions]

    # Cycle 1 (h=1..7), Cycle 2 (h=8..14), Cycle 3 (h=15..21) all match
    assert predicted_floats[0:7] == [5.0, 10.0, 15.0, 20.0, 25.0, 30.0, 35.0]
    assert predicted_floats[7:14] == [5.0, 10.0, 15.0, 20.0, 25.0, 30.0, 35.0]
    assert predicted_floats[14:21] == [5.0, 10.0, 15.0, 20.0, 25.0, 30.0, 35.0]


def test_seasonal_naive_insufficient_history_fallback() -> None:
    # Case 1: Empty series (0 observations)
    empty_series = _make_series([])
    res_empty = forecast_seasonal_naive(empty_series)
    assert res_empty.status == "insufficient_history"
    assert res_empty.predictions == []
    assert any("No sales observations" in n for n in res_empty.notes)

    # Case 2: Only 3 days of observations (< 7 days)
    short_series = _make_series([
        ("2026-07-01", 12),
        ("2026-07-02", 14),
        ("2026-07-03", 16),
    ])
    res_short = forecast_seasonal_naive(short_series, forecast_horizon_days=7)
    assert res_short.status == "limited_history"
    assert len(res_short.predictions) == 7
    # Falls back to constant rate across horizon
    for p in res_short.predictions:
        assert p.predictedQuantityFloat == 16.0
        assert p.predictedQuantity == 16
    assert any("shorter than seasonal cycle" in n for n in res_short.notes)


def test_seasonal_naive_missing_dates_handling() -> None:
    # 7-day span from Aug 1 to Aug 7, but Aug 3 and Aug 5 are missing
    series = _make_series([
        ("2026-08-01", 10),
        ("2026-08-02", 20),
        ("2026-08-04", 40),
        ("2026-08-06", 60),
        ("2026-08-07", 70),
    ])
    # Under impute_zero, missing dates become 0.0
    res_zero = forecast_seasonal_naive(series, missing_date_policy="impute_zero")
    assert res_zero.status == "ready"
    assert [p.predictedQuantityFloat for p in res_zero.predictions] == [
        10.0, 20.0, 0.0, 40.0, 0.0, 60.0, 70.0
    ]


def test_seasonal_naive_zero_demand() -> None:
    # 7 days of 0 units
    series = _make_series([(f"2026-09-{i:02d}", 0) for i in range(1, 8)])
    res = forecast_seasonal_naive(series, forecast_horizon_days=5)

    assert res.status == "ready"
    assert len(res.predictions) == 5
    for p in res.predictions:
        assert p.predictedQuantityFloat == 0.0
        assert p.predictedQuantity == 0


def test_seasonal_naive_stockout_censoring_substitution() -> None:
    # 14 days of history (2 weeks).
    # Week 1: Mon 10, Tue 20, Wed 30, Thu 40, Fri 50, Sat 60, Sun 70
    # Week 2: Mon 10, Tue 20, Wed 0 (STOCKOUT!), Thu 40, Fri 50, Sat 60, Sun 70
    week_1 = [10, 20, 30, 40, 50, 60, 70]
    week_2 = [10, 20, 0, 40, 50, 60, 70]

    dates_w1 = [f"2026-10-{i:02d}" for i in range(1, 8)]
    dates_w2 = [f"2026-10-{i:02d}" for i in range(8, 15)]

    series = _make_series(list(zip(dates_w1 + dates_w2, week_1 + week_2)))

    # Wed of Week 2 (2026-10-10) is a confirmed stockout!
    stockout = StockoutPeriod(
        startDate="2026-10-10",
        endDate="2026-10-10",
        durationDays=1,
        classification="confirmed_stockout",
        confidence=0.95,
        evidence=["Inventory snapshot was 0"],
    )

    res = forecast_seasonal_naive(
        series,
        stockout_periods=[stockout],
        censor_confirmed_stockouts=True,
    )

    assert res.status == "ready"
    predictions = [p.predictedQuantityFloat for p in res.predictions]

    # Wed of Week 3 (prediction index 2) should NOT be 0.0!
    # It must substitute the uncensored Wed from Week 1 (30.0)!
    assert predictions == [10.0, 20.0, 30.0, 40.0, 50.0, 60.0, 70.0]
    assert any("substituted uncensored observation" in n for n in res.notes)


def test_seasonal_naive_non_negative_predictions() -> None:
    series = _make_series([(f"2026-11-{i:02d}", i * 5) for i in range(1, 8)])
    res = forecast_seasonal_naive(series, forecast_horizon_days=10)

    for p in res.predictions:
        assert p.predictedQuantity >= 0
        assert p.predictedQuantityFloat >= 0.0
        assert math.isfinite(p.predictedQuantityFloat)


# ===========================================================================
# PART 2: EXPONENTIAL SMOOTHING TESTS
# ===========================================================================

def test_ses_constant_demand() -> None:
    # 10 days of constant 15 units
    series = _make_series([(f"2026-01-{i:02d}", 15) for i in range(1, 11)])
    res = forecast_simple_exponential_smoothing(series, alpha=0.3, forecast_horizon_days=5)

    assert res.status == "ready"
    assert res.method == "ses"
    assert res.finalLevel == 15.0
    assert len(res.predictions) == 5

    for p in res.predictions:
        assert p.predictedQuantityFloat == 15.0
        assert p.predictedQuantity == 15


def test_ses_changing_demand() -> None:
    # Demand jumps from 10 to 30: [10, 10, 10, 30, 30, 30]
    series = _make_series([
        ("2026-02-01", 10),
        ("2026-02-02", 10),
        ("2026-02-03", 10),
        ("2026-02-04", 30),
        ("2026-02-05", 30),
        ("2026-02-06", 30),
    ])
    # With alpha=0.5:
    # t=1: ell=10
    # t=2: 0.5*10 + 0.5*10 = 10
    # t=3: 10
    # t=4: 0.5*30 + 0.5*10 = 20
    # t=5: 0.5*30 + 0.5*20 = 25
    # t=6: 0.5*30 + 0.5*25 = 27.5
    res = forecast_simple_exponential_smoothing(series, alpha=0.5, forecast_horizon_days=3)

    assert res.status == "ready"
    assert math.isclose(res.finalLevel, 27.5, rel_tol=1e-3)
    for p in res.predictions:
        assert p.predictedQuantityFloat == 27.5
        assert p.predictedQuantity == 28  # rounded


def test_holt_increasing_trend() -> None:
    # Clear increasing trend: 10, 20, 30, 40, 50, 60
    series = _make_series([(f"2026-03-{i:02d}", i * 10) for i in range(1, 7)])
    res = forecast_holt_linear(series, alpha=0.5, beta=0.5, forecast_horizon_days=4)

    assert res.status == "ready"
    assert res.method == "holt"
    assert res.finalTrend is not None
    assert res.finalTrend > 0.0  # trend must be positive

    # Forecasts must increase into the future
    floats = [p.predictedQuantityFloat for p in res.predictions]
    for i in range(len(floats) - 1):
        assert floats[i + 1] > floats[i]


def test_holt_decreasing_trend_clamps_non_negative() -> None:
    # Steep downward trend: 100, 80, 60, 40, 20, 5
    series = _make_series([
        ("2026-04-01", 100),
        ("2026-04-02", 80),
        ("2026-04-03", 60),
        ("2026-04-04", 40),
        ("2026-04-05", 20),
        ("2026-04-06", 5),
    ])
    res = forecast_holt_linear(series, alpha=0.5, beta=0.5, forecast_horizon_days=10)

    assert res.status == "ready"
    assert res.finalTrend is not None
    assert res.finalTrend < 0.0  # negative slope

    # Future predictions should decrease and clamp cleanly to 0.0 (NEVER negative!)
    floats = [p.predictedQuantityFloat for p in res.predictions]
    for f in floats:
        assert f >= 0.0
        assert math.isfinite(f)
    for p in res.predictions:
        assert p.predictedQuantity >= 0

    # Distant steps must hit 0.0
    assert floats[-1] == 0.0
    assert res.predictions[-1].predictedQuantity == 0


def test_exponential_smoothing_zero_demand() -> None:
    series = _make_series([(f"2026-05-{i:02d}", 0) for i in range(1, 8)])

    # 1. SES on zero demand
    res_ses = forecast_simple_exponential_smoothing(series, forecast_horizon_days=5)
    assert res_ses.finalLevel == 0.0
    for p in res_ses.predictions:
        assert p.predictedQuantityFloat == 0.0
        assert p.predictedQuantity == 0

    # 2. Holt on zero demand
    res_holt = forecast_holt_linear(series, forecast_horizon_days=5)
    assert res_holt.finalLevel == 0.0
    assert res_holt.finalTrend == 0.0
    for p in res_holt.predictions:
        assert p.predictedQuantityFloat == 0.0
        assert p.predictedQuantity == 0


def test_exponential_smoothing_insufficient_history() -> None:
    # 0 observations
    res_0 = forecast_simple_exponential_smoothing(_make_series([]))
    assert res_0.status == "insufficient_history"
    assert res_0.predictions == []

    # 1 observation
    series_1 = _make_series([("2026-06-01", 18)])
    res_ses_1 = forecast_simple_exponential_smoothing(series_1, forecast_horizon_days=3)
    assert res_ses_1.status == "limited_history"
    assert res_ses_1.finalLevel == 18.0
    assert len(res_ses_1.predictions) == 3
    assert res_ses_1.predictions[0].predictedQuantityFloat == 18.0

    res_holt_1 = forecast_holt_linear(series_1, forecast_horizon_days=3)
    assert res_holt_1.status == "limited_history"
    assert res_holt_1.finalLevel == 18.0
    assert res_holt_1.finalTrend == 0.0
    assert res_holt_1.predictions[0].predictedQuantityFloat == 18.0


def test_exponential_smoothing_missing_observations() -> None:
    # Missing dates: Day 1 (10), Day 4 (20). Under impute_zero, Days 2 and 3 are 0.
    series = _make_series([
        ("2026-07-01", 10),
        ("2026-07-04", 20),
    ])
    res = forecast_simple_exponential_smoothing(series, missing_date_policy="impute_zero")
    assert res.status == "ready"
    assert len(res.predictions) == 7


def test_exponential_smoothing_stockout_censoring() -> None:
    # 5 days: Day 1 (50), Day 2 (50), Days 3..4 (0 sales during confirmed stockout), Day 5 (50)
    series = _make_series([
        ("2026-08-01", 50),
        ("2026-08-02", 50),
        ("2026-08-03", 0),
        ("2026-08-04", 0),
        ("2026-08-05", 50),
    ])
    stockout = StockoutPeriod(
        startDate="2026-08-03",
        endDate="2026-08-04",
        durationDays=2,
        classification="confirmed_stockout",
        confidence=0.95,
        evidence=["Inventory 0"],
    )

    # When censored, Days 3 and 4 must not update the level with 0!
    res_censored = forecast_simple_exponential_smoothing(
        series,
        alpha=0.5,
        stockout_periods=[stockout],
        censor_confirmed_stockouts=True,
    )
    # The level should remain exactly 50.0!
    assert res_censored.finalLevel == 50.0

    # When NOT censored, the 0s would pull the level down
    res_uncensored = forecast_simple_exponential_smoothing(
        series,
        alpha=0.5,
        stockout_periods=[stockout],
        censor_confirmed_stockouts=False,
    )
    assert res_uncensored.finalLevel < 50.0


def test_exponential_smoothing_deterministic_predictions() -> None:
    series = _make_series([(f"2026-09-{i:02d}", i * 3) for i in range(1, 10)])

    res1 = forecast_holt_linear(series, alpha=0.3, beta=0.1, forecast_horizon_days=7)
    res2 = forecast_holt_linear(series, alpha=0.3, beta=0.1, forecast_horizon_days=7)

    assert res1.finalLevel == res2.finalLevel
    assert res1.finalTrend == res2.finalTrend
    for p1, p2 in zip(res1.predictions, res2.predictions):
        assert p1.date == p2.date
        assert p1.predictedQuantity == p2.predictedQuantity
        assert p1.predictedQuantityFloat == p2.predictedQuantityFloat


def test_unified_forecast_exponential_smoothing_entrypoint() -> None:
    series = _make_series([(f"2026-10-{i:02d}", 25) for i in range(1, 8)])

    # Test method="ses"
    res_ses = forecast_exponential_smoothing(series, method="ses")
    assert res_ses.method == "ses"
    assert res_ses.modelName == "simple_exponential_smoothing"

    # Test method="holt"
    res_holt = forecast_exponential_smoothing(series, method="holt")
    assert res_holt.method == "holt"
    assert res_holt.modelName == "holt_linear"

    # Test invalid method raises ValueError
    with pytest.raises(ValueError, match="Unknown exponential smoothing method"):
        forecast_exponential_smoothing(series, method="invalid_method")  # type: ignore


# ===========================================================================
# PART 3: INPUT IMMUTABILITY TESTS
# ===========================================================================

def test_statistical_models_preserve_input_immutability() -> None:
    dates_qtys = [("2026-11-01", 10), ("2026-11-02", 20), ("2026-11-03", 30)]
    series = _make_series(dates_qtys)
    series_clone = copy.deepcopy(series)

    # Run Seasonal Naive
    _ = forecast_seasonal_naive(series)
    assert series == series_clone

    # Run SES
    _ = forecast_simple_exponential_smoothing(series)
    assert series == series_clone

    # Run Holt
    _ = forecast_holt_linear(series)
    assert series == series_clone
