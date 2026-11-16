"""Comprehensive test suite for Temporal Backtesting & Untouched Holdout Engine (Task 9 Phase B)."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any

import pandas as pd
import pytest

from app.schemas.dataset import DemandObservation, ProductDemandSeries
from app.schemas.stockout import StockoutPeriod
from app.services.dataset_preparation.qualification import (
    MIN_DAYS_SEASONAL_ELIGIBILITY,
    ProductQualificationSummary,
    QualifiedDailyRecord,
    qualify_retail_data,
)
from benchmarks.retail_backtest_engine import (
    DEFAULT_HOLDOUT_DAYS,
    HoldoutFoldResult,
    PartitionBoundaries,
    ProductBacktestResult,
    create_chronological_partitions,
    run_product_temporal_backtest,
)


def _make_daily_df(product_id: str, days: int, start_date: str = "2022-01-01") -> pd.DataFrame:
    """Generate a clean continuous regularized daily DataFrame."""
    start = date.fromisoformat(start_date)
    rows = []
    for i in range(days):
        d = start + timedelta(days=i)
        # Weekly pattern: higher on weekends
        qty = 20.0 if d.weekday() >= 5 else 10.0
        rows.append({
            "productId": product_id,
            "date": d.isoformat(),
            "observed_quantity": qty,
        })
    return pd.DataFrame(rows)


def _make_series(product_id: str, days: int, start_date: str = "2022-01-01") -> ProductDemandSeries:
    """Generate a clean ProductDemandSeries."""
    df = _make_daily_df(product_id, days, start_date)
    obs = [
        DemandObservation(date=r["date"], observedQuantity=int(r["observed_quantity"]), saleCount=1)
        for _, r in df.iterrows()
    ]
    return ProductDemandSeries(
        productId=product_id,
        firstObservedDate=obs[0].date,
        lastObservedDate=obs[-1].date,
        historySpanDays=len(obs),
        observationCount=len(obs),
        totalObservedQuantity=sum(o.observedQuantity for o in obs),
        missingDates=[],
        observations=obs,
    )


# 1. Test chronological partition management
def test_create_chronological_partitions_56_days():
    # 26 weeks tuning (182 days) + 56 days holdout = 238 days
    total_days = 238
    df = _make_daily_df("prod-1", total_days, start_date="2022-01-01")
    tuning_df, holdout_df, boundaries = create_chronological_partitions(df, holdout_days=56)

    assert len(tuning_df) == 182
    assert len(holdout_df) == 56
    assert boundaries.total_span_days == 238
    assert boundaries.tuning_span_days == 182
    assert boundaries.holdout_days == 56

    # Verify chronological continuity: tuning_end and holdout_start are consecutive days
    tuning_end = date.fromisoformat(boundaries.tuning_end_date)
    holdout_start = date.fromisoformat(boundaries.holdout_start_date)
    assert (holdout_start - tuning_end).days == 1
    assert boundaries.is_holdout_sealed is True


def test_create_chronological_partitions_84_days():
    # 26 weeks tuning (182 days) + 84 days holdout (12 weeks) = 266 days
    total_days = 266
    df = _make_daily_df("prod-2", total_days, start_date="2022-01-01")
    tuning_df, holdout_df, boundaries = create_chronological_partitions(df, holdout_days=84)

    assert len(tuning_df) == 182
    assert len(holdout_df) == 84
    assert boundaries.tuning_span_days == 182
    assert boundaries.holdout_days == 84

    tuning_end = date.fromisoformat(boundaries.tuning_end_date)
    holdout_start = date.fromisoformat(boundaries.holdout_start_date)
    assert (holdout_start - tuning_end).days == 1


# 2. Test partition edge cases
def test_partition_insufficient_total_days():
    df = _make_daily_df("prod-short", 50, start_date="2022-01-01")
    with pytest.raises(ValueError, match="is less than or equal to holdout_days"):
        create_chronological_partitions(df, holdout_days=56)


def test_partition_empty_dataframe():
    with pytest.raises(ValueError, match="Cannot partition an empty DataFrame"):
        create_chronological_partitions(pd.DataFrame(), holdout_days=56)


# 3. Test multi-horizon backtest (1, 7, 14 days)
@pytest.mark.parametrize("h", [1, 7, 14])
def test_temporal_backtest_horizons(h: int):
    # 240 days total span: 184 tuning days + 56 holdout days
    series = _make_series(f"prod-h{h}", 240, start_date="2022-01-01")
    result: ProductBacktestResult = run_product_temporal_backtest(
        series,
        horizon=h,
        holdout_days=56,
        candidate_models=("moving_average", "seasonal_naive"),
    )

    assert result.horizon_days == h
    assert result.selection_status == "selected"
    assert result.selected_model is not None
    assert result.boundaries.holdout_days == 56

    # Verify holdout results were generated for the requested horizon
    assert "moving_average" in result.holdout_results
    assert result.holdout_results["moving_average"].horizon_days == h
    assert result.holdout_results["moving_average"].evaluated_observations == h


# 4. Test invalid horizon rejection
def test_temporal_backtest_invalid_horizon():
    series = _make_series("prod-inv", 240)
    with pytest.raises(ValueError, match="horizon must be one of"):
        run_product_temporal_backtest(series, horizon=30)


# 5. Holdout isolation guarantee: Tuning selection is completely sealed from holdout data
def test_holdout_isolation_and_no_leakage():
    # Create a 240-day series where tuning has normal sales, but holdout has a sudden massive demand spike
    start = date(2022, 1, 1)
    obs = []
    for i in range(240):
        d = start + timedelta(days=i)
        if i >= 184:  # Holdout region (last 56 days)
            qty = 1000  # Massive spike in holdout
        else:
            qty = 20 if d.weekday() >= 5 else 10  # Standard weekly seasonal in tuning
        obs.append(DemandObservation(date=d.isoformat(), observedQuantity=qty, saleCount=1))

    series = ProductDemandSeries(
        productId="prod-leakage-test",
        firstObservedDate=obs[0].date,
        lastObservedDate=obs[-1].date,
        historySpanDays=240,
        observationCount=240,
        totalObservedQuantity=sum(o.observedQuantity for o in obs),
        missingDates=[],
        observations=obs,
    )

    # Run temporal backtest
    result = run_product_temporal_backtest(
        series,
        horizon=7,
        holdout_days=56,
        candidate_models=("moving_average", "seasonal_naive"),
    )

    # In tuning phase, seasonal_naive captures the weekly pattern cleanly.
    # The tuning evaluation windows must strictly precede the holdout start date.
    holdout_start_date = result.boundaries.holdout_start_date
    for window in result.tuning_evaluation["evaluationWindows"]:
        assert window["validationEndDate"] < holdout_start_date
        assert window["forecastOrigin"] < holdout_start_date

    # The champion selected during tuning must not know about the 1000-unit holdout spike
    assert result.selection_status == "selected"
    assert result.selected_model == "seasonal_naive"


# 6. Test rolling-origin consistency: identical origins across all candidates
def test_identical_forecast_origins_across_candidates():
    series = _make_series("prod-origins", 240)
    result = run_product_temporal_backtest(
        series,
        horizon=7,
        holdout_days=56,
        candidate_models=("moving_average", "seasonal_naive", "simple_exponential_smoothing"),
    )

    # Holdout fold results must share the exact same forecast origin
    origins = {hr.forecast_origin for hr in result.holdout_results.values()}
    assert len(origins) == 1
    assert list(origins)[0] == result.boundaries.tuning_end_date


# 7. Test integration with Phase A data qualification & stockout censoring
def test_temporal_backtest_with_stockout_censoring():
    # 240 days series with a confirmed stockout during the first 2 days of the holdout window
    series = _make_series("prod-stockout", 240, start_date="2022-01-01")
    tuning_df, holdout_df, boundaries = create_chronological_partitions(
        _make_daily_df("prod-stockout", 240, start_date="2022-01-01"),
        holdout_days=56,
    )

    # Holdout starts at boundaries.holdout_start_date
    h_start = date.fromisoformat(boundaries.holdout_start_date)
    stockout_period = StockoutPeriod(
        startDate=h_start.isoformat(),
        endDate=(h_start + timedelta(days=1)).isoformat(),
        durationDays=2,
        classification="confirmed_stockout",
        confidence=1.0,
        evidence=["Zero inventory confirmed."],
    )

    result = run_product_temporal_backtest(
        series,
        horizon=7,
        holdout_days=56,
        candidate_models=("moving_average", "seasonal_naive"),
        stockout_periods=[stockout_period],
        censor_confirmed_stockouts=True,
    )

    # 7-day horizon minus 2 censored stockout days = 5 evaluated observations
    for hr in result.holdout_results.values():
        assert hr.censored_observations_count == 2
        assert hr.evaluated_observations == 5


def test_temporal_backtest_censors_suspected_stockout_only_when_enabled():
    series = _make_series("prod-suspected-stockout", 240, start_date="2022-01-01")
    _, _, boundaries = create_chronological_partitions(
        _make_daily_df("prod-suspected-stockout", 240, start_date="2022-01-01"),
        holdout_days=56,
    )
    start = date.fromisoformat(boundaries.holdout_start_date)
    period = StockoutPeriod(
        startDate=start.isoformat(),
        endDate=(start + timedelta(days=1)).isoformat(),
        durationDays=2,
        classification="suspected_stockout",
        confidence=0.7,
        evidence=["Sales gap with corroborating event."],
    )
    result = run_product_temporal_backtest(
        series,
        horizon=7,
        holdout_days=56,
        candidate_models=("moving_average",),
        stockout_periods=[period],
        censor_suspected_stockouts=True,
    )
    fold = result.holdout_results["moving_average"]
    assert fold.total_horizon_observations == 7
    assert fold.censored_observations_count == 2
    assert fold.evaluated_observations == 5
    assert sum(point["is_censored"] for point in fold.predictions) == 2


# 8. Test insufficient history handling
def test_temporal_backtest_insufficient_history():
    # Total history 60 days, but holdout is 56 days -> only 4 days of tuning (< 14 days required)
    series = _make_series("prod-too-short", 60)
    result = run_product_temporal_backtest(
        series,
        horizon=7,
        holdout_days=56,
    )
    assert result.selection_status == "insufficient_evidence"
    assert result.selected_model is None
    assert any("insufficient for 56-day holdout" in note for note in result.notes)


# 9. Boundary tests for seasonal model eligibility: 181 days vs 182 days (26 weeks)
def test_seasonal_eligibility_boundary_181_vs_182_days():
    # 181 days tuning + 56 days holdout = 237 days total
    # At 181 days tuning (< 182 days), seasonal candidates (seasonal_naive, random_forest)
    # cannot enter seasonal evaluation. Only non-seasonal models (e.g. moving_average, ses) can enter.
    series_181 = _make_series("prod-181", 237)
    res_181 = run_product_temporal_backtest(
        series_181,
        horizon=7,
        holdout_days=56,
        candidate_models=("moving_average", "seasonal_naive", "simple_exponential_smoothing"),
    )
    # seasonal_naive should have been filtered out of the tuning evaluation models
    assert "seasonal_naive" not in res_181.tuning_evaluation["models"]
    assert "moving_average" in res_181.tuning_evaluation["models"]

    # 182 days tuning (exactly 26 weeks) + 56 days holdout = 238 days total
    # At exactly 182 days tuning, seasonal candidates ARE permitted into evaluation.
    series_182 = _make_series("prod-182", 238)
    res_182 = run_product_temporal_backtest(
        series_182,
        horizon=7,
        holdout_days=56,
        candidate_models=("moving_average", "seasonal_naive", "simple_exponential_smoothing"),
    )
    assert "seasonal_naive" in res_182.tuning_evaluation["models"]
    assert res_182.selection_status == "selected"


# 10. Censored observation percentage & insufficient eligible observations failure test
def test_censored_percentage_and_insufficient_holdout_observations():
    # 240 days series with ALL 7 days of the evaluated holdout censored by a confirmed stockout
    series = _make_series("prod-all-censored", 240, start_date="2022-01-01")
    tuning_df, holdout_df, boundaries = create_chronological_partitions(
        _make_daily_df("prod-all-censored", 240, start_date="2022-01-01"),
        holdout_days=56,
    )
    h_start = date.fromisoformat(boundaries.holdout_start_date)
    all_7_days_stockout = StockoutPeriod(
        startDate=h_start.isoformat(),
        endDate=(h_start + timedelta(days=6)).isoformat(),
        durationDays=7,
        classification="confirmed_stockout",
        confidence=1.0,
        evidence=["Complete out of stock."],
    )

    res = run_product_temporal_backtest(
        series,
        horizon=7,
        holdout_days=56,
        candidate_models=("moving_average",),
        stockout_periods=[all_7_days_stockout],
        censor_confirmed_stockouts=True,
    )

    ma_res = res.holdout_results["moving_average"]
    assert ma_res.total_horizon_observations == 7
    assert ma_res.censored_observations_count == 7
    assert ma_res.censoring_percentage == 100.0
    assert ma_res.evaluated_observations == 0
    # Must NOT appear as a successful evaluation
    assert ma_res.evaluation_status == "insufficient_observations"
    assert ma_res.mae is None
    assert ma_res.wape is None
    assert "censored or unavailable" in (ma_res.reason or "")
