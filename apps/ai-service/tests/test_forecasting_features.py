"""Tests for time-series feature engineering in demand forecasting (Task 6 Stage 1)."""

from __future__ import annotations

import copy
import math
import numpy as np
import pandas as pd
import pytest

from app.schemas.dataset import DemandObservation, ProductDemandSeries
from app.schemas.stockout import StockoutPeriod
from app.services.forecasting.features import (
    FEATURE_COLUMNS,
    MODEL_FEATURE_NAMES,
    TimeSeriesFeaturesResult,
    add_calendar_features,
    add_lag_features,
    add_rolling_features,
    apply_stockout_metadata,
    build_time_series_features,
    regularize_daily_series,
)

PRODUCT_A = "11111111-1111-1111-1111-111111111111"
PRODUCT_B = "22222222-2222-2222-2222-222222222222"


def _make_series(
    dates_and_quantities: list[tuple[str, int]],
    product_id: str = PRODUCT_A,
) -> ProductDemandSeries:
    """Deterministic fixture helper to build a ProductDemandSeries."""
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
# 1. Continuous Daily Date Generation & Ordering
# ---------------------------------------------------------------------------

def test_continuous_daily_date_generation() -> None:
    # 5 consecutive calendar days
    series = _make_series([
        ("2026-05-01", 10),
        ("2026-05-02", 15),
        ("2026-05-03", 20),
        ("2026-05-04", 25),
        ("2026-05-05", 30),
    ])
    result = build_time_series_features(series)

    assert result.row_count == 5
    assert result.productId == PRODUCT_A
    assert result.first_date == "2026-05-01"
    assert result.last_date == "2026-05-05"

    expected_dates = [
        "2026-05-01",
        "2026-05-02",
        "2026-05-03",
        "2026-05-04",
        "2026-05-05",
    ]
    assert result.dataframe["date"].tolist() == expected_dates
    # Chronological ordering check
    assert result.dataframe["date"].is_monotonic_increasing


# ---------------------------------------------------------------------------
# 2. Missing Date Handling (impute_zero vs exclude)
# ---------------------------------------------------------------------------

def test_missing_date_handling_impute_zero() -> None:
    # Sales on Day 1 and Day 4; Days 2 and 3 are missing
    series = _make_series([
        ("2026-06-01", 10),
        ("2026-06-04", 20),
    ])
    result = build_time_series_features(series, missing_date_policy="impute_zero")

    df = result.dataframe
    assert len(df) == 4
    assert result.missing_dates_count == 2

    # Verify is_missing_date flag
    assert df["is_missing_date"].tolist() == [False, True, True, False]
    # Under impute_zero, missing dates get 0.0
    assert df["observed_quantity"].tolist() == [10.0, 0.0, 0.0, 20.0]


def test_missing_date_handling_exclude() -> None:
    series = _make_series([
        ("2026-06-01", 10),
        ("2026-06-03", 20),
    ])
    result = build_time_series_features(series, missing_date_policy="exclude")

    df = result.dataframe
    assert len(df) == 3
    assert df["is_missing_date"].tolist() == [False, True, False]
    # Under exclude, missing date gets NaN
    assert df.loc[df["date"] == "2026-06-01", "observed_quantity"].iloc[0] == 10.0
    assert math.isnan(df.loc[df["date"] == "2026-06-02", "observed_quantity"].iloc[0])
    assert df.loc[df["date"] == "2026-06-03", "observed_quantity"].iloc[0] == 20.0


# ---------------------------------------------------------------------------
# 3. Duplicate Date Handling
# ---------------------------------------------------------------------------

def test_duplicate_dates_are_aggregated() -> None:
    raw_records = [
        {"date": "2026-07-01", "observedQuantity": 5},
        {"date": "2026-07-01", "observedQuantity": 8},  # duplicate date
        {"date": "2026-07-02", "observedQuantity": 12},
    ]
    df = regularize_daily_series(raw_records, product_id=PRODUCT_A)

    assert len(df) == 2
    assert df["date"].tolist() == ["2026-07-01", "2026-07-02"]
    # 5 + 8 = 13
    assert df["observed_quantity"].iloc[0] == 13.0
    assert df["observed_quantity"].iloc[1] == 12.0


def test_mixed_product_dataframe_only_regularizes_first_product() -> None:
    df = pd.DataFrame([
        {"date": "2026-07-01", "productId": "product-a", "quantity": 5},
        {"date": "2026-07-01", "productId": "product-b", "quantity": 100},
        {"date": "2026-07-02", "productId": "product-a", "quantity": 7},
    ])

    result = regularize_daily_series(df)

    assert result["productId"].unique().tolist() == ["product-a"]
    assert result["observed_quantity"].tolist() == [5.0, 7.0]


def test_dataframe_regularization_honors_explicit_product_id() -> None:
    df = pd.DataFrame([
        {"date": "2026-07-01", "productId": "product-a", "quantity": 5},
        {"date": "2026-07-01", "productId": "product-b", "quantity": 100},
        {"date": "2026-07-02", "productId": "product-b", "quantity": 7},
    ])

    result = regularize_daily_series(df, product_id="product-b")

    assert result["productId"].unique().tolist() == ["product-b"]
    assert result["observed_quantity"].tolist() == [100.0, 7.0]


def test_mixed_product_sequence_rejects_ambiguous_identity() -> None:
    records = [
        {"date": "2026-07-01", "productId": "product-a", "quantity": 5},
        {"date": "2026-07-01", "productId": "product-b", "quantity": 100},
        {"date": "2026-07-02", "productId": "product-a", "quantity": 7},
    ]

    with pytest.raises(ValueError, match="Ambiguous sequence product identity"):
        regularize_daily_series(records)


def test_sequence_missing_product_before_identified_product_excludes_unidentified_row() -> None:
    records = [
        {"date": "2026-07-01", "quantity": 3},
        {"date": "2026-07-02", "productId": "product-a", "quantity": 5},
    ]

    result = regularize_daily_series(records)

    assert result["productId"].unique().tolist() == ["product-a"]
    assert result["observed_quantity"].tolist() == [5.0]


def test_sequence_missing_product_between_two_products_is_ambiguous() -> None:
    records = [
        {"date": "2026-07-01", "productId": "product-a", "quantity": 5},
        {"date": "2026-07-02", "quantity": 3},
        {"date": "2026-07-03", "productId": "product-b", "quantity": 7},
    ]

    with pytest.raises(ValueError, match="Ambiguous sequence product identity"):
        regularize_daily_series(records)


def test_sequence_explicit_default_overrides_product_resolution() -> None:
    records = [
        {"date": "2026-07-01", "productId": "product-a", "quantity": 5},
        {"date": "2026-07-02", "quantity": 3},
        {"date": "2026-07-03", "productId": "product-b", "quantity": 7},
    ]

    result = regularize_daily_series(records, product_id="product-b")

    assert result["productId"].unique().tolist() == ["product-b"]
    assert result["observed_quantity"].tolist() == [3.0, 7.0]


def test_sequence_with_all_missing_product_ids_remains_supported() -> None:
    records = [
        {"date": "2026-07-01", "quantity": 3},
        {"date": "2026-07-02", "quantity": 5},
    ]

    result = regularize_daily_series(records)

    assert result["observed_quantity"].tolist() == [3.0, 5.0]


def test_empty_sequence_returns_empty_regularized_dataframe() -> None:
    result = regularize_daily_series([])

    assert result.empty
    assert list(result.columns) == [
        "date",
        "productId",
        "observed_quantity",
        "is_missing_date",
    ]


@pytest.mark.parametrize(
    "bad_quantity",
    [True, 1.5, float("nan"), float("inf"), -1],
)
def test_regularization_rejects_invalid_observed_quantities(bad_quantity) -> None:
    series = [{"date": "2026-07-01", "quantity": bad_quantity}]

    with pytest.raises(ValueError):
        regularize_daily_series(series, product_id="product-a")


def test_regularization_rejects_invalid_calendar_dates() -> None:
    series = [{"date": "not-a-date", "quantity": 5}]

    result = regularize_daily_series(series, product_id="product-a")

    assert result.empty


def test_regularization_drops_missing_values_and_malformed_dates_but_keeps_valid_rows() -> None:
    series = [
        {"date": "2026-07-01", "quantity": 5},
        {"date": None, "quantity": 7},
        {"date": "not-a-date", "quantity": 9},
        {"date": "2026-07-02", "quantity": None},
        {"date": "2026-07-03", "quantity": 11},
    ]

    result = regularize_daily_series(
        series,
        product_id="product-a",
        missing_date_policy="exclude",
    )

    assert result["date"].tolist() == ["2026-07-01", "2026-07-02", "2026-07-03"]
    assert result["observed_quantity"].iloc[0] == 5.0
    assert pd.isna(result["observed_quantity"].iloc[1])
    assert result["observed_quantity"].iloc[2] == 11.0


def test_regularization_mixed_valid_and_negative_row_rejects_batch() -> None:
    series = [
        {"date": "2026-07-01", "quantity": 5},
        {"date": "2026-07-02", "quantity": -1},
    ]

    with pytest.raises(ValueError, match="cannot be negative"):
        regularize_daily_series(series, product_id="product-a")


# ---------------------------------------------------------------------------
# 4. UTC and Timezone-Aware Timestamps
# ---------------------------------------------------------------------------

def test_timezone_aware_and_utc_normalization() -> None:
    raw_records = [
        {"soldAt": "2026-08-01 10:00:00", "quantity": 3},  # naive UTC
        {"soldAt": "2026-08-02T01:30:00+05:30", "quantity": 7},  # IST (+05:30) -> Aug 1 in UTC (20:00 UTC)
        {"soldAt": "2026-08-03T18:00:00Z", "quantity": 4},  # explicit Z
    ]
    df = regularize_daily_series(raw_records, product_id=PRODUCT_A)

    # 2026-08-02 01:30:00+05:30 is 2026-08-01 20:00:00 UTC!
    # So 2026-08-01 gets 3 + 7 = 10 units!
    assert "2026-08-01" in df["date"].values
    assert df.loc[df["date"] == "2026-08-01", "observed_quantity"].iloc[0] == 10.0
    assert df.loc[df["date"] == "2026-08-03", "observed_quantity"].iloc[0] == 4.0
    # Day 2 was missing
    assert df.loc[df["date"] == "2026-08-02", "is_missing_date"].iloc[0] is True or df.loc[df["date"] == "2026-08-02", "is_missing_date"].iloc[0] == 1


# ---------------------------------------------------------------------------
# 5. Lag Features Correctness
# ---------------------------------------------------------------------------

def test_lag_features_correctness() -> None:
    # 20 consecutive days with daily quantity = index + 1
    # Day 1: 1, Day 2: 2, ..., Day 20: 20
    dates_qtys = [(f"2026-01-{i:02d}", i) for i in range(1, 21)]
    series = _make_series(dates_qtys)

    result = build_time_series_features(series)
    df = result.dataframe

    # Check Day 15 (index 14, quantity = 15)
    row_15 = df.iloc[14]
    assert row_15["date"] == "2026-01-15"
    assert row_15["observed_quantity"] == 15.0

    # Lags:
    # lag_1: Day 14 value (14.0)
    assert row_15["lag_1"] == 14.0
    # lag_2: Day 13 value (13.0)
    assert row_15["lag_2"] == 13.0
    # lag_7: Day 8 value (8.0)
    assert row_15["lag_7"] == 8.0
    # lag_14: Day 1 value (1.0)
    assert row_15["lag_14"] == 1.0


# ---------------------------------------------------------------------------
# 6. Rolling Mean Correctness (Strict Leakage Prevention)
# ---------------------------------------------------------------------------

def test_rolling_mean_correctness_and_shifting() -> None:
    # 10 days of constant 10 units
    dates_qtys = [(f"2026-02-{i:02d}", 10) for i in range(1, 11)]
    # On Day 8, a sudden spike of 999 occurs
    dates_qtys[7] = ("2026-02-08", 999)
    series = _make_series(dates_qtys)

    result = build_time_series_features(series)
    df = result.dataframe

    # On Day 8, row t should NOT have the 999 in its rolling mean!
    row_8 = df.loc[df["date"] == "2026-02-08"].iloc[0]
    assert row_8["observed_quantity"] == 999.0
    # The rolling_mean_7 on Day 8 aggregates Days 1..7 (all 10.0) -> mean = 10.0!
    assert row_8["rolling_mean_7"] == 10.0

    # On Day 9, the 999 is now in the past (historical), so rolling mean reflects it:
    # Days 2..7 (6 days of 10) + Day 8 (999) -> (60 + 999) / 7 = 151.2857
    row_9 = df.loc[df["date"] == "2026-02-09"].iloc[0]
    expected_mean = (6 * 10.0 + 999.0) / 7.0
    assert math.isclose(row_9["rolling_mean_7"], expected_mean, rel_tol=1e-4)


# ---------------------------------------------------------------------------
# 7. Rolling Standard Deviation Correctness
# ---------------------------------------------------------------------------

def test_rolling_std_correctness() -> None:
    # Alternating 10 and 20 for 10 days
    # Sample std of [10, 20] is 7.0710678
    dates_qtys = [(f"2026-03-{i:02d}", 10 if i % 2 == 1 else 20) for i in range(1, 11)]
    series = _make_series(dates_qtys)

    result = build_time_series_features(series)
    df = result.dataframe

    # Row 3 (2026-03-03): shifted window has [Day 1 (10), Day 2 (20)]
    row_3 = df.iloc[2]
    expected_std_2 = pd.Series([10.0, 20.0]).std()
    assert math.isclose(row_3["rolling_std_7"], expected_std_2, rel_tol=1e-4)

    # Row 8 (2026-03-08): shifted window has 7 elements: [10, 20, 10, 20, 10, 20, 10]
    row_8 = df.iloc[7]
    expected_std_7 = pd.Series([10.0, 20.0, 10.0, 20.0, 10.0, 20.0, 10.0]).std()
    assert math.isclose(row_8["rolling_std_7"], expected_std_7, rel_tol=1e-4)


# ---------------------------------------------------------------------------
# 8. First Rows Containing Insufficient Lag History
# ---------------------------------------------------------------------------

def test_first_rows_contain_expected_nans() -> None:
    dates_qtys = [(f"2026-04-{i:02d}", 5) for i in range(1, 16)]
    series = _make_series(dates_qtys)

    result = build_time_series_features(series)
    df = result.dataframe

    # First row (index 0, Day 1):
    row_0 = df.iloc[0]
    assert math.isnan(row_0["lag_1"])
    assert math.isnan(row_0["lag_2"])
    assert math.isnan(row_0["lag_7"])
    assert math.isnan(row_0["lag_14"])
    assert math.isnan(row_0["rolling_mean_7"])
    assert math.isnan(row_0["rolling_std_7"])

    # Row 1 (index 1, Day 2):
    row_1 = df.iloc[1]
    assert row_1["lag_1"] == 5.0
    assert math.isnan(row_1["lag_2"])
    assert math.isnan(row_1["lag_7"])
    assert math.isnan(row_1["lag_14"])
    # With min_periods=1, rolling mean can calculate mean of 1 item (5.0)
    assert row_1["rolling_mean_7"] == 5.0
    # But std with min_periods=2 requires 2 prior items -> still NaN
    assert math.isnan(row_1["rolling_std_7"])

    # Row 7 (index 7, Day 8): lag_7 is now available
    row_7 = df.iloc[7]
    assert not math.isnan(row_7["lag_7"])
    assert math.isnan(row_7["lag_14"])

    # Row 14 (index 14, Day 15): lag_14 is now available
    row_14 = df.iloc[14]
    assert not math.isnan(row_14["lag_14"])


# ---------------------------------------------------------------------------
# 9. Confirmed Stockout Masking & Metadata
# ---------------------------------------------------------------------------

def test_confirmed_stockout_masking() -> None:
    # 10 days series
    dates_qtys = [(f"2026-05-{i:02d}", 10) for i in range(1, 11)]
    series = _make_series(dates_qtys)

    # Confirmed stockout on Days 4..6
    stockout_period = StockoutPeriod(
        startDate="2026-05-04",
        endDate="2026-05-06",
        durationDays=3,
        classification="confirmed_stockout",
        confidence=0.95,
        evidence=["Inventory snapshot was 0"],
    )

    result = build_time_series_features(
        series,
        stockout_periods=[stockout_period],
        censor_confirmed_stockouts=True,
    )
    df = result.dataframe

    assert result.confirmed_stockout_days_count == 3
    assert result.censored_days_count == 3

    # Check Day 4, 5, 6
    for day in ("2026-05-04", "2026-05-05", "2026-05-06"):
        row = df.loc[df["date"] == day].iloc[0]
        assert row["stockout_classification"] == "confirmed_stockout"
        assert bool(row["is_confirmed_stockout"]) is True
        assert bool(row["is_censored"]) is True
        # Original observed sales values are preserved
        assert row["observed_quantity"] == 10.0

    # Non-stockout day
    row_1 = df.loc[df["date"] == "2026-05-01"].iloc[0]
    assert row_1["stockout_classification"] is None
    assert bool(row_1["is_confirmed_stockout"]) is False
    assert bool(row_1["is_censored"]) is False


# ---------------------------------------------------------------------------
# 10. Suspected Stockout Distinction (Not Automatically Censored)
# ---------------------------------------------------------------------------

def test_suspected_stockout_distinction() -> None:
    dates_qtys = [(f"2026-06-{i:02d}", 8) for i in range(1, 11)]
    series = _make_series(dates_qtys)

    suspected_period = StockoutPeriod(
        startDate="2026-06-03",
        endDate="2026-06-05",
        durationDays=3,
        classification="suspected_stockout",
        confidence=0.7,
        evidence=["Corroborated by replenishment stock-in"],
    )

    # Default: censor_suspected_stockouts is False
    result = build_time_series_features(
        series,
        stockout_periods=[suspected_period],
        censor_suspected_stockouts=False,
    )
    df = result.dataframe

    assert result.suspected_stockout_days_count == 3
    assert result.confirmed_stockout_days_count == 0
    # Must NOT be automatically censored
    assert result.censored_days_count == 0

    row_suspected = df.loc[df["date"] == "2026-06-04"].iloc[0]
    assert row_suspected["stockout_classification"] == "suspected_stockout"
    assert bool(row_suspected["is_confirmed_stockout"]) is False
    assert bool(row_suspected["is_suspected_stockout"]) is True
    assert bool(row_suspected["is_censored"]) is False

    # When censor_suspected_stockouts=True is explicitly requested
    result_censored = build_time_series_features(
        series,
        stockout_periods=[suspected_period],
        censor_suspected_stockouts=True,
    )
    assert result_censored.censored_days_count == 3
    assert bool(result_censored.dataframe.loc[
        result_censored.dataframe["date"] == "2026-06-04", "is_censored"
    ].iloc[0]) is True


# ---------------------------------------------------------------------------
# 11. Prevention of Future Data Leakage & Initial Stockout Causality
# ---------------------------------------------------------------------------

def test_series_beginning_with_confirmed_stockout_is_strictly_causal() -> None:
    # Series begins with 2 confirmed stockout days, followed by in-stock days:
    # Day 1: 0 (stockout)
    # Day 2: 0 (stockout)
    # Day 3: 50 (in-stock)
    # Day 4: 50 (in-stock)
    # Day 5: 50 (in-stock)
    dates_qtys = [
        ("2026-07-01", 0),
        ("2026-07-02", 0),
        ("2026-07-03", 50),
        ("2026-07-04", 50),
        ("2026-07-05", 50),
    ]
    series = _make_series(dates_qtys)

    stockout = StockoutPeriod(
        startDate="2026-07-01",
        endDate="2026-07-02",
        durationDays=2,
        classification="confirmed_stockout",
        confidence=0.95,
        evidence=["Zero inventory snapshot"],
    )

    result = build_time_series_features(
        series,
        stockout_periods=[stockout],
        censor_confirmed_stockouts=True,
        sanitize_stockout_features=True,
    )
    df = result.dataframe

    # 1. Original observed_quantity must remain unchanged (0.0 on Days 1 & 2)
    assert df.loc[df["date"] == "2026-07-01", "observed_quantity"].iloc[0] == 0.0
    assert df.loc[df["date"] == "2026-07-02", "observed_quantity"].iloc[0] == 0.0
    assert df.loc[df["date"] == "2026-07-03", "observed_quantity"].iloc[0] == 50.0

    # 2. Later observation (50.0 on Day 3) must NOT be propagated backwards into earlier days!
    # Day 2 lag_1 is from Day 1 (0.0, NOT 50.0!)
    row_day2 = df.loc[df["date"] == "2026-07-02"].iloc[0]
    assert row_day2["lag_1"] == 0.0

    # Day 3 lag_1 is from Day 2 (0.0, NOT 50.0!)
    row_day3 = df.loc[df["date"] == "2026-07-03"].iloc[0]
    assert row_day3["lag_1"] == 0.0

    # Day 4 lag_1 is from Day 3 (50.0)
    row_day4 = df.loc[df["date"] == "2026-07-04"].iloc[0]
    assert row_day4["lag_1"] == 50.0

    # 3. Rolling mean on Day 3 must NOT contain 50.0 (it only sees Days 1 & 2 which are 0.0)
    assert row_day3["rolling_mean_7"] == 0.0


def test_prevention_of_future_data_leakage() -> None:
    # Construct a series where values double every day: 1, 2, 4, 8, 16, 32, 64
    dates_qtys = [("2026-07-01", 1), ("2026-07-02", 2), ("2026-07-03", 4), ("2026-07-04", 8)]
    series = _make_series(dates_qtys)

    result = build_time_series_features(series)
    df = result.dataframe

    # For date 2026-07-03:
    # Actual value today is 4.
    # lag_1 should be yesterday's actual (2), NOT today's (4) and NOT tomorrow's (8).
    row_3 = df.loc[df["date"] == "2026-07-03"].iloc[0]
    assert row_3["lag_1"] == 2.0
    assert row_3["lag_2"] == 1.0

    # Ensure rolling stats at t do not include t:
    # rolling_mean_7 at row_3 can only see [1, 2] -> mean = 1.5. (If it included 4, mean would be 2.33)
    assert row_3["rolling_mean_7"] == 1.5


# ---------------------------------------------------------------------------
# 12. Source Dataset Immutability
# ---------------------------------------------------------------------------

def test_source_dataset_immutability() -> None:
    dates_qtys = [("2026-08-01", 10), ("2026-08-03", 20)]
    series = _make_series(dates_qtys)
    series_backup = copy.deepcopy(series)

    # Execute feature pipeline
    _ = build_time_series_features(series, missing_date_policy="impute_zero")

    # Source series must be 100% unchanged
    assert series == series_backup
    assert len(series.observations) == len(series_backup.observations)
    for obs, obs_b in zip(series.observations, series_backup.observations):
        assert obs.date == obs_b.date
        assert obs.observedQuantity == obs_b.observedQuantity


# ---------------------------------------------------------------------------
# 13. Empty Datasets Handling
# ---------------------------------------------------------------------------

def test_empty_datasets_handled_gracefully() -> None:
    for empty_input in (None, [], _make_series([]), pd.DataFrame()):
        result = build_time_series_features(empty_input)
        assert isinstance(result, TimeSeriesFeaturesResult)
        assert result.row_count == 0
        assert result.first_date is None
        assert result.last_date is None
        assert result.missing_dates_count == 0
        assert result.stockout_days_count == 0
        # Columns must be properly defined
        assert set(result.dataframe.columns) == set(FEATURE_COLUMNS)


# ---------------------------------------------------------------------------
# 14. Sparse Product Histories (Single & 2 Observations)
# ---------------------------------------------------------------------------

def test_sparse_product_histories() -> None:
    # 1 single observation
    single_series = _make_series([("2026-09-01", 7)])
    result = build_time_series_features(single_series)

    assert result.row_count == 1
    row = result.dataframe.iloc[0]
    assert row["date"] == "2026-09-01"
    assert row["observed_quantity"] == 7.0
    assert math.isnan(row["lag_1"])
    assert math.isnan(row["rolling_mean_7"])

    # 2 observations with a gap
    two_series = _make_series([("2026-09-01", 7), ("2026-09-03", 3)])
    result_two = build_time_series_features(two_series)
    assert result_two.row_count == 3  # Day 1, 2, 3
    assert result_two.missing_dates_count == 1


# ---------------------------------------------------------------------------
# 15. Non-Negative Demand Validation
# ---------------------------------------------------------------------------

def test_negative_demand_raises_value_error() -> None:
    invalid_records = [
        {"date": "2026-10-01", "observedQuantity": -5},
    ]
    with pytest.raises(ValueError, match="cannot be negative"):
        regularize_daily_series(invalid_records)


# ---------------------------------------------------------------------------
# 16. Calendar Features Validation
# ---------------------------------------------------------------------------

def test_calendar_features_correctness() -> None:
    # 2026-05-01 was a Friday (day_of_week = 4, day_of_month = 1, is_weekend = 0, day_of_year = 121)
    # 2026-05-02 was a Saturday (day_of_week = 5, day_of_month = 2, is_weekend = 1, day_of_year = 122)
    # 2026-05-03 was a Sunday (day_of_week = 6, day_of_month = 3, is_weekend = 1, day_of_year = 123)
    series = _make_series([
        ("2026-05-01", 10),
        ("2026-05-02", 15),
        ("2026-05-03", 20),
    ])
    result = build_time_series_features(series)
    df = result.dataframe

    fri = df.iloc[0]
    assert fri["day_of_week"] == 4
    assert fri["day_of_month"] == 1
    assert fri["is_weekend"] == 0
    assert fri["day_of_year"] == 121

    sat = df.iloc[1]
    assert sat["day_of_week"] == 5
    assert sat["day_of_month"] == 2
    assert sat["is_weekend"] == 1
    assert sat["day_of_year"] == 122

    sun = df.iloc[2]
    assert sun["day_of_week"] == 6
    assert sun["day_of_month"] == 3
    assert sun["is_weekend"] == 1
    assert sun["day_of_year"] == 123
