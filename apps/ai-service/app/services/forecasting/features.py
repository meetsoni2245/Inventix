"""Time-series feature engineering for demand forecasting.

Provides leakage-safe, regularized daily time-series feature generation:
- Continuous calendar day regularization preserving UTC calendar alignment.
- Explicit missing-date and stockout awareness metadata.
- Historical lag features (lag_1, lag_2, lag_7, lag_14).
- Shifted rolling window statistics (rolling_mean_7, rolling_mean_14, rolling_std_7).
- Timezone-safe calendar features (day_of_week, day_of_month, is_weekend, day_of_year).
- Strict data leakage prevention (target observations are never included in their own features).
"""

from __future__ import annotations

import copy
import math
from dataclasses import dataclass
from collections.abc import Mapping, Sequence
from typing import Any, Literal

import numpy as np
import pandas as pd

from app.schemas.dataset import DemandObservation, ProductDemandSeries
from app.schemas.stockout import StockoutPeriod

FEATURE_COLUMNS: tuple[str, ...] = (
    "date",
    "productId",
    "observed_quantity",
    "is_missing_date",
    "stockout_classification",
    "is_confirmed_stockout",
    "is_suspected_stockout",
    "is_censored",
    "lag_1",
    "lag_2",
    "lag_7",
    "lag_14",
    "rolling_mean_7",
    "rolling_mean_14",
    "rolling_std_7",
    "day_of_week",
    "day_of_month",
    "is_weekend",
    "day_of_year",
)

MODEL_FEATURE_NAMES: tuple[str, ...] = (
    "lag_1",
    "lag_2",
    "lag_7",
    "lag_14",
    "rolling_mean_7",
    "rolling_mean_14",
    "rolling_std_7",
    "day_of_week",
    "day_of_month",
    "is_weekend",
    "day_of_year",
    "is_censored",
)


@dataclass(frozen=True)
class TimeSeriesFeaturesResult:
    """Outcome of feature engineering on a product's demand series."""

    productId: str
    dataframe: pd.DataFrame
    feature_names: list[str]
    missing_dates_count: int
    stockout_days_count: int
    confirmed_stockout_days_count: int
    suspected_stockout_days_count: int
    censored_days_count: int
    first_date: str | None
    last_date: str | None

    @property
    def row_count(self) -> int:
        return int(len(self.dataframe))


def regularize_daily_series(
    series: ProductDemandSeries | pd.DataFrame | Sequence[Mapping[str, Any]] | None,
    *,
    product_id: str | None = None,
    missing_date_policy: Literal["impute_zero", "exclude"] = "impute_zero",
    start_date: str | None = None,
    end_date: str | None = None,
) -> pd.DataFrame:
    """Convert product sales observations into a continuous daily time series.

    - Ensures chronological ordering.
    - Resolves duplicate observations on the same calendar day by aggregating quantities.
    - Preserves unrecorded calendar dates with an explicit `is_missing_date` flag.
    - Under 'impute_zero', missing dates receive `observed_quantity = 0.0`.
    - Under 'exclude', missing dates receive `observed_quantity = np.nan`.
    - Operates purely on copies; never modifies input data.
    """
    resolved_product_id, raw_records = _extract_raw_observations(series, product_id)

    if not raw_records:
        return _empty_regularized_dataframe(resolved_product_id)

    cleaned_raw_records: list[dict[str, Any]] = []
    for raw_record in raw_records:
        raw_value = raw_record.get("observedQuantity")
        if raw_value is None:
            continue
        if isinstance(raw_value, (bool, np.bool_)):
            raise ValueError("Observed sales quantities must be finite, non-negative whole numbers.")
        if isinstance(raw_value, (str, bytes)):
            if not str(raw_value).strip():
                continue
            raise ValueError("Observed sales quantities must be finite, non-negative whole numbers.")
        try:
            numeric_value = float(raw_value)
        except (TypeError, ValueError, OverflowError):
            raise ValueError("Observed sales quantities must be finite, non-negative whole numbers.") from None
        if not math.isfinite(numeric_value):
            raise ValueError("Observed sales quantities must be finite, non-negative whole numbers.")
        if numeric_value < 0:
            raise ValueError("Observed sales quantities cannot be negative.")
        if not numeric_value.is_integer():
            raise ValueError("Observed sales quantities must be whole numbers.")
        cleaned_raw_records.append({
            "date": raw_record.get("date"),
            "observedQuantity": numeric_value,
        })

    if not cleaned_raw_records:
        return _empty_regularized_dataframe(resolved_product_id)

    raw_records = cleaned_raw_records

    # Convert to DataFrame and normalize dates to UTC calendar strings (YYYY-MM-DD)
    df_raw = pd.DataFrame(raw_records)
    if "observedQuantity" not in df_raw.columns:
        return _empty_regularized_dataframe(resolved_product_id)

    df_raw["date"] = _normalize_date_column(df_raw["date"])
    df_raw["observedQuantity"] = pd.to_numeric(df_raw["observedQuantity"], errors="coerce")

    # Drop invalid rows
    valid_mask = df_raw["date"].notna() & df_raw["observedQuantity"].notna()
    df_valid = df_raw.loc[valid_mask].copy()

    if df_valid.empty:
        return _empty_regularized_dataframe(resolved_product_id)

    # Validate non-negative quantities
    if (df_valid["observedQuantity"] < 0).any():
        raise ValueError("Observed sales quantities cannot be negative.")

    # Deduplicate / aggregate by calendar day
    daily_agg = (
        df_valid.groupby("date", as_index=False)
        .agg(observed_quantity=("observedQuantity", "sum"))
        .sort_values("date", kind="mergesort")
        .reset_index(drop=True)
    )

    # Determine series bounds
    first_observed = str(daily_agg["date"].iloc[0])
    last_observed = str(daily_agg["date"].iloc[-1])

    grid_start = str(start_date) if start_date is not None else first_observed
    grid_end = str(end_date) if end_date is not None else last_observed

    # Handle inverted date range
    if pd.Timestamp(grid_start) > pd.Timestamp(grid_end):
        raise ValueError(f"start_date ({grid_start}) cannot be after end_date ({grid_end}).")

    # Construct complete calendar date range
    full_calendar = pd.date_range(start=grid_start, end=grid_end, freq="D")
    calendar_df = pd.DataFrame({"date": full_calendar.strftime("%Y-%m-%d")})

    # Left join observed quantities into full calendar
    merged = pd.merge(calendar_df, daily_agg, on="date", how="left")
    merged["productId"] = resolved_product_id or "unknown-product"
    merged["is_missing_date"] = merged["observed_quantity"].isna()

    if missing_date_policy == "impute_zero":
        merged["observed_quantity"] = merged["observed_quantity"].fillna(0.0)
    else:
        # Policy: exclude (preserves NaN for missing dates)
        merged["observed_quantity"] = merged["observed_quantity"].astype(float)

    # Ensure float representation for numerical consistency
    merged["observed_quantity"] = merged["observed_quantity"].astype(float)

    return merged[["date", "productId", "observed_quantity", "is_missing_date"]].copy()


def apply_stockout_metadata(
    df: pd.DataFrame,
    stockout_periods: Sequence[StockoutPeriod | Mapping[str, Any]] | None = None,
    *,
    censor_confirmed: bool = True,
    censor_suspected: bool = False,
) -> pd.DataFrame:
    """Annotate a regularized daily time series with stockout awareness metadata.

    Requirements:
    - Confirmed stockouts are explicitly identified (`is_confirmed_stockout=True`).
    - Suspected stockouts remain distinguishable (`is_suspected_stockout=True`).
    - Suspected stockouts are NOT censored by default (`censor_suspected=False`).
    - Original observed quantities are strictly preserved.
    - Produces `stockout_classification` and `is_censored` metadata.
    """
    result = df.copy()

    if result.empty:
        result["stockout_classification"] = pd.Series(dtype=object)
        result["is_confirmed_stockout"] = pd.Series(dtype=bool)
        result["is_suspected_stockout"] = pd.Series(dtype=bool)
        result["is_censored"] = pd.Series(dtype=bool)
        return result

    # Default metadata columns
    result["stockout_classification"] = None
    result["is_confirmed_stockout"] = False
    result["is_suspected_stockout"] = False
    result["is_censored"] = False

    if not stockout_periods:
        return result

    # Parse and categorize stockout date maps
    # Priority order if overlapping: confirmed > suspected > unlikely > unknown
    date_to_classification: dict[str, str] = {}
    severity_rank = {
        "confirmed_stockout": 4,
        "suspected_stockout": 3,
        "unlikely_stockout": 2,
        "unknown": 1,
    }

    current_product_id = str(result["productId"].iloc[0]) if "productId" in result.columns else None

    for period in stockout_periods:
        p_prod_id = getattr(period, "productId", None) or (
            period.get("productId") if isinstance(period, Mapping) else None
        )
        if p_prod_id is not None and current_product_id is not None and str(p_prod_id) != current_product_id:
            continue

        p_start = getattr(period, "startDate", None) or (
            period.get("startDate") if isinstance(period, Mapping) else None
        )
        p_end = getattr(period, "endDate", None) or (
            period.get("endDate") if isinstance(period, Mapping) else None
        )
        p_class = getattr(period, "classification", None) or (
            period.get("classification") if isinstance(period, Mapping) else None
        )

        if not p_start or not p_end or not p_class:
            continue

        p_start_norm = _normalize_date_str(p_start)
        p_end_norm = _normalize_date_str(p_end)
        if not p_start_norm or not p_end_norm:
            continue

        period_days = pd.date_range(start=p_start_norm, end=p_end_norm, freq="D").strftime("%Y-%m-%d")
        for day_str in period_days:
            existing = date_to_classification.get(day_str)
            if existing is None or severity_rank.get(p_class, 0) > severity_rank.get(existing, 0):
                date_to_classification[day_str] = p_class

    # Apply mappings preserving None for unclassified days
    classifications = pd.Series(
        [date_to_classification.get(d) for d in result["date"]],
        index=result.index,
        dtype=object,
    )
    result["stockout_classification"] = classifications
    result["is_confirmed_stockout"] = (classifications == "confirmed_stockout").astype(bool)
    result["is_suspected_stockout"] = (classifications == "suspected_stockout").astype(bool)

    is_censored = pd.Series(False, index=result.index, dtype=bool)
    if censor_confirmed:
        is_censored = is_censored | result["is_confirmed_stockout"]
    if censor_suspected:
        is_censored = is_censored | result["is_suspected_stockout"]

    result["is_censored"] = is_censored.astype(bool)
    return result


def add_lag_features(
    df: pd.DataFrame,
    lags: Sequence[int] = (1, 2, 7, 14),
    *,
    target_col: str = "observed_quantity",
) -> pd.DataFrame:
    """Compute strictly historical lag features.

    Lag k at row t represents the observed quantity at t - k days.
    Data Leakage Prevention:
    - Relies on continuous daily indexing.
    - Shifts target forward in time by k steps, ensuring row t never observes actuals at t or later.
    """
    result = df.copy()
    if result.empty:
        for lag in lags:
            result[f"lag_{lag}"] = pd.Series(dtype=float)
        return result

    for lag in lags:
        if lag < 1:
            raise ValueError(f"Lag must be a positive integer (>= 1), got {lag}")
        result[f"lag_{lag}"] = result[target_col].shift(lag).astype(float)

    return result


def add_rolling_features(
    df: pd.DataFrame,
    windows: Sequence[int] = (7, 14),
    std_windows: Sequence[int] = (7,),
    *,
    target_col: str = "observed_quantity",
    min_periods_mean: int = 1,
    min_periods_std: int = 2,
) -> pd.DataFrame:
    """Compute rolling window mean and standard deviation features.

    Data Leakage Prevention:
    - The target series is strictly shifted by 1 step BEFORE applying the rolling window.
      For row t, the rolling statistics aggregate historical observations from [t-W, t-1].
      Row t is NEVER included in its own rolling statistics.
    """
    result = df.copy()

    if result.empty:
        for w in windows:
            result[f"rolling_mean_{w}"] = pd.Series(dtype=float)
        for sw in std_windows:
            result[f"rolling_std_{sw}"] = pd.Series(dtype=float)
        return result

    # Shifted series ensures row t is excluded
    shifted_target = result[target_col].shift(1)

    for w in windows:
        if w < 1:
            raise ValueError(f"Rolling mean window must be >= 1, got {w}")
        col_name = f"rolling_mean_{w}"
        result[col_name] = shifted_target.rolling(window=w, min_periods=min_periods_mean).mean().astype(float)

    for sw in std_windows:
        if sw < 1:
            raise ValueError(f"Rolling std window must be >= 1, got {sw}")
        col_name = f"rolling_std_{sw}"
        result[col_name] = shifted_target.rolling(window=sw, min_periods=min_periods_std).std().astype(float)

    return result


def add_calendar_features(
    df: pd.DataFrame,
    *,
    date_col: str = "date",
) -> pd.DataFrame:
    """Extract calendar features from UTC calendar dates.

    Features:
    - `day_of_week`: 0 (Monday) through 6 (Sunday)
    - `day_of_month`: 1 through 31
    - `is_weekend`: 1 for Saturday/Sunday, 0 otherwise
    - `day_of_year`: 1 through 366
    """
    result = df.copy()

    if result.empty:
        result["day_of_week"] = pd.Series(dtype=int)
        result["day_of_month"] = pd.Series(dtype=int)
        result["is_weekend"] = pd.Series(dtype=int)
        result["day_of_year"] = pd.Series(dtype=int)
        return result

    dt_series = pd.to_datetime(result[date_col], format="%Y-%m-%d", errors="coerce")

    # Timezone-safe calendar features
    result["day_of_week"] = dt_series.dt.day_of_week.astype("Int64")
    result["day_of_month"] = dt_series.dt.day.astype("Int64")
    result["is_weekend"] = (dt_series.dt.day_of_week >= 5).astype(int)
    result["day_of_year"] = dt_series.dt.day_of_year.astype("Int64")

    return result


def build_time_series_features(
    series: ProductDemandSeries | pd.DataFrame | Sequence[Mapping[str, Any]] | None,
    *,
    product_id: str | None = None,
    stockout_periods: Sequence[StockoutPeriod | Mapping[str, Any]] | None = None,
    missing_date_policy: Literal["impute_zero", "exclude"] = "impute_zero",
    censor_confirmed_stockouts: bool = True,
    censor_suspected_stockouts: bool = False,
    sanitize_stockout_features: bool = True,
    start_date: str | None = None,
    end_date: str | None = None,
) -> TimeSeriesFeaturesResult:
    """End-to-end pipeline to build a leakage-safe time-series feature DataFrame.

    Pipeline stages:
    1. Daily continuous regularization (handling missing dates and duplicates).
    2. Stockout awareness metadata annotation.
    3. Historical lag feature generation (lag_1, lag_2, lag_7, lag_14).
    4. Shifted rolling statistics (rolling_mean_7, rolling_mean_14, rolling_std_7).
    5. Timezone-safe calendar features.

    Stockout Contamination Prevention:
    When `sanitize_stockout_features=True` and confirmed stockout days are censored,
    the lag and rolling features for subsequent days are computed on a causal forward-filled
    series where stockout zeroes are replaced by the pre-stockout demand level.
    The original `observed_quantity` column is strictly preserved for ground truth.

    Note on Recursive Multi-Step Forecasting:
    When forecasting h steps into the future (h > 1), future actuals are unobserved.
    A recursive forecaster must iteratively populate `lag_1` with the model's own
    prediction from step h-1, recomputing rolling statistics over past actuals +
    previously generated predictions.
    """
    # 1. Regularize
    reg_df = regularize_daily_series(
        series=series,
        product_id=product_id,
        missing_date_policy=missing_date_policy,
        start_date=start_date,
        end_date=end_date,
    )

    resolved_pid = str(reg_df["productId"].iloc[0]) if not reg_df.empty else (product_id or "unknown-product")

    if reg_df.empty:
        empty_df = pd.DataFrame(columns=list(FEATURE_COLUMNS))
        return TimeSeriesFeaturesResult(
            productId=resolved_pid,
            dataframe=empty_df,
            feature_names=list(MODEL_FEATURE_NAMES),
            missing_dates_count=0,
            stockout_days_count=0,
            confirmed_stockout_days_count=0,
            suspected_stockout_days_count=0,
            censored_days_count=0,
            first_date=None,
            last_date=None,
        )

    # 2. Stockout Metadata
    with_stockout = apply_stockout_metadata(
        reg_df,
        stockout_periods=stockout_periods,
        censor_confirmed=censor_confirmed_stockouts,
        censor_suspected=censor_suspected_stockouts,
    )

    # Stockout Contamination Guard:
    # If confirmed stockouts are censored, prevent artificial 0s from polluting subsequent lags & rolling stats
    feature_source_col = "observed_quantity"
    if sanitize_stockout_features and with_stockout["is_censored"].any():
        sanitized = with_stockout["observed_quantity"].copy()
        sanitized_masked = sanitized.mask(with_stockout["is_censored"])
        # Causal forward-fill uses only historical uncensored observations strictly <= t-1; no future lookahead (bfill avoided)
        sanitized_filled = sanitized_masked.ffill().fillna(0.0)
        with_stockout["_feature_quantity"] = sanitized_filled
        feature_source_col = "_feature_quantity"

    # 3. Lags
    with_lags = add_lag_features(with_stockout, lags=(1, 2, 7, 14), target_col=feature_source_col)

    # 4. Rolling Statistics
    with_rolling = add_rolling_features(
        with_lags,
        windows=(7, 14),
        std_windows=(7,),
        target_col=feature_source_col,
        min_periods_mean=1,
        min_periods_std=2,
    )

    # 5. Calendar Features
    final_df = add_calendar_features(with_rolling, date_col="date")

    # Drop temporary column if present
    if "_feature_quantity" in final_df.columns:
        final_df = final_df.drop(columns=["_feature_quantity"])

    # Order columns
    ordered_cols = [c for c in FEATURE_COLUMNS if c in final_df.columns]
    final_df = final_df[ordered_cols].copy()

    # Calculate summaries
    missing_count = int(final_df["is_missing_date"].sum())
    confirmed_count = int(final_df["is_confirmed_stockout"].sum())
    suspected_count = int(final_df["is_suspected_stockout"].sum())
    censored_count = int(final_df["is_censored"].sum())
    stockout_total_count = int(final_df["stockout_classification"].notna().sum())

    return TimeSeriesFeaturesResult(
        productId=resolved_pid,
        dataframe=final_df,
        feature_names=list(MODEL_FEATURE_NAMES),
        missing_dates_count=missing_count,
        stockout_days_count=stockout_total_count,
        confirmed_stockout_days_count=confirmed_count,
        suspected_stockout_days_count=suspected_count,
        censored_days_count=censored_count,
        first_date=str(final_df["date"].iloc[0]),
        last_date=str(final_df["date"].iloc[-1]),
    )


# ---------------------------------------------------------------------------
# Internal Helpers
# ---------------------------------------------------------------------------

def _extract_raw_observations(
    series: ProductDemandSeries | pd.DataFrame | Sequence[Mapping[str, Any]] | None,
    default_product_id: str | None,
) -> tuple[str | None, list[dict[str, Any]]]:
    """Extract raw observations without modifying source objects."""
    if series is None:
        return default_product_id, []

    if isinstance(series, ProductDemandSeries):
        pid = series.productId or default_product_id
        records = [
            {"date": obs.date, "observedQuantity": obs.observedQuantity}
            for obs in series.observations
        ]
        return pid, records

    if isinstance(series, pd.DataFrame):
        if series.empty:
            return default_product_id, []
        pid = default_product_id
        if (
            pid is None
            and "productId" in series.columns
            and not series["productId"].dropna().empty
        ):
            pid = str(series["productId"].dropna().iloc[0])

        date_col = "date" if "date" in series.columns else ("demandDate" if "demandDate" in series.columns else "soldAt")
        qty_col = "observedQuantity" if "observedQuantity" in series.columns else "quantity"

        if date_col not in series.columns or qty_col not in series.columns:
            return pid, []

        working = series
        if "productId" in working.columns:
            if pid is not None:
                working = working.loc[working["productId"].map(
                    lambda value: value is not None and str(value) == str(pid)
                )]
        records = [
            {"date": row[date_col], "observedQuantity": row[qty_col]}
            for row in working.to_dict(orient="records")
        ]
        return pid, records

    if isinstance(series, Sequence):
        mappings = [item for item in series if isinstance(item, Mapping)]
        explicit_pid = default_product_id
        pid = explicit_pid
        if pid is None:
            identities = {
                str(item.get("productId") or item.get("product_id"))
                for item in mappings
                if item.get("productId") is not None or item.get("product_id") is not None
            }
            if len(identities) == 1:
                pid = next(iter(identities))
            elif len(identities) > 1:
                raise ValueError("Ambiguous sequence product identity: multiple product IDs are present.")

        records = []
        for item in mappings:
            item_pid = item.get("productId") or item.get("product_id")
            d = item.get("date") or item.get("demandDate") or item.get("soldAt")
            q = item.get("observedQuantity") if "observedQuantity" in item else item.get("quantity")

            if pid is not None:
                if item_pid is not None and str(item_pid) != str(pid):
                    continue
                if item_pid is None and explicit_pid is None and identities:
                    continue
            records.append({"date": d, "observedQuantity": q})
        return pid, records

    return default_product_id, []


def _empty_regularized_dataframe(product_id: str | None) -> pd.DataFrame:
    return pd.DataFrame(
        columns=["date", "productId", "observed_quantity", "is_missing_date"]
    ).astype({
        "date": object,
        "productId": object,
        "observed_quantity": float,
        "is_missing_date": bool,
    })


def _normalize_date_column(col: pd.Series) -> pd.Series:
    """Normalize any date/timestamp representation to UTC YYYY-MM-DD."""
    parsed = pd.to_datetime(col, utc=True, errors="coerce", format="mixed")
    return parsed.dt.strftime("%Y-%m-%d")


def _normalize_date_str(val: Any) -> str | None:
    if val is None or (isinstance(val, float) and math.isnan(val)):
        return None
    try:
        ts = pd.Timestamp(val)
        if pd.isna(ts):
            return None
        if ts.tzinfo is not None:
            ts = ts.tz_convert("UTC")
        return ts.strftime("%Y-%m-%d")
    except Exception:
        return None
