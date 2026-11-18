"""Seasonal Naive demand forecasting model.

Predicts future demand using the corresponding weekday from the previous observed week (default 7-day cycle).
- For forecast horizons exceeding the seasonal period (e.g. H > 7), repeats the last available seasonal cycle.
- Gracefully handles insufficient history (< 7 days) via documented fallback to last-observation / average.
- Integrates with Stage 1 feature pipeline for calendar regularization and missing-date policies.
- Respects stockout censoring: replaces censored days with the last uncensored observation for that weekday.
- Guarantees finite, non-negative predictions with integer rounding and continuous rates.
- Strictly leak-free: never uses future actual values.
"""

from __future__ import annotations

import copy
import math
from dataclasses import dataclass
from collections.abc import Mapping, Sequence
from typing import Any, Literal

import pandas as pd

from app.schemas.dataset import ProductDemandSeries
from app.schemas.forecasting import DailyForecastPoint
from app.schemas.stockout import StockoutPeriod
from app.services.forecasting.features import (
    build_time_series_features,
    regularize_daily_series,
)

DEFAULT_SEASON_LENGTH: int = 7


@dataclass(frozen=True)
class SeasonalNaiveForecastResult:
    """Outcome of Seasonal Naive forecasting for a single product."""

    productId: str
    status: Literal["ready", "limited_history", "insufficient_history"]
    modelName: str
    seasonLength: int
    forecastHorizonDays: int
    predictions: list[DailyForecastPoint]
    seasonalCycle: list[float]
    notes: list[str]

    @property
    def has_predictions(self) -> bool:
        return len(self.predictions) > 0


class SeasonalNaiveModel:
    """Seasonal Naive forecaster.

    Projects the last complete seasonal cycle (length S) into the future.
    """

    def __init__(self, season_length: int = DEFAULT_SEASON_LENGTH) -> None:
        if season_length < 1:
            raise ValueError(f"season_length must be a positive integer (>= 1), got {season_length}")
        self.season_length = season_length
        self._fitted_cycle: list[float] = []
        self._last_observed_date: str | None = None
        self._product_id: str = "unknown-product"
        self._status: Literal["ready", "limited_history", "insufficient_history"] = "insufficient_history"
        self._notes: list[str] = []

    def fit(
        self,
        series: ProductDemandSeries | pd.DataFrame | Sequence[Mapping[str, Any]] | None,
        *,
        product_id: str | None = None,
        stockout_periods: Sequence[StockoutPeriod | Mapping[str, Any]] | None = None,
        missing_date_policy: Literal["impute_zero", "exclude"] = "impute_zero",
        censor_confirmed_stockouts: bool = True,
        censor_suspected_stockouts: bool = False,
    ) -> SeasonalNaiveModel:
        """Fit the seasonal naive model on historical data.

        Extracts the most recent seasonal cycle (S days), substituting any censored stockout
        observations with the previous uncensored cycle observation for that matching weekday.
        """
        self._notes = []
        self._fitted_cycle = []

        # Run Stage 1 feature pipeline to obtain regularized daily series with stockout metadata
        feature_res = build_time_series_features(
            series=series,
            product_id=product_id,
            stockout_periods=stockout_periods,
            missing_date_policy=missing_date_policy,
            censor_confirmed_stockouts=censor_confirmed_stockouts,
            censor_suspected_stockouts=censor_suspected_stockouts,
        )

        self._product_id = feature_res.productId
        df = feature_res.dataframe

        if df.empty or feature_res.row_count == 0:
            self._status = "insufficient_history"
            self._last_observed_date = None
            self._notes.append("No sales observations available to fit Seasonal Naive model.")
            return self

        self._last_observed_date = feature_res.last_date
        total_days = feature_res.row_count

        # Case 1: Insufficient data for a complete seasonal cycle (total_days < S)
        if total_days < self.season_length:
            self._status = "limited_history"
            # Fallback: use available observations. Take uncensored mean or last valid observation
            valid_obs = df.loc[~df["is_censored"], "observed_quantity"].dropna()
            if valid_obs.empty:
                # All available observations were censored; fall back to raw mean or 0.0
                raw_obs = df["observed_quantity"].dropna()
                fallback_rate = float(raw_obs.mean()) if not raw_obs.empty else 0.0
            else:
                fallback_rate = float(valid_obs.iloc[-1])

            fallback_rate = max(0.0, fallback_rate)
            # Fill cycle with constant fallback
            self._fitted_cycle = [fallback_rate] * self.season_length
            self._notes.append(
                f"History span ({total_days} days) is shorter than seasonal cycle ({self.season_length} days). "
                f"Fell back to constant rate ({fallback_rate:.2f}) across the seasonal cycle."
            )
            return self

        # Case 2: Complete seasonal cycle available (total_days >= S)
        self._status = "ready"
        # Extract the last S days: [T - S + 1, ..., T]
        last_s_df = df.iloc[-self.season_length:].copy().reset_index(drop=True)

        cycle_values: list[float] = []
        for i, row in last_s_df.iterrows():
            qty = row["observed_quantity"]
            is_censored = row["is_censored"]

            if not is_censored and pd.notna(qty) and math.isfinite(qty) and qty >= 0:
                cycle_values.append(float(qty))
            else:
                # Censored stockout or missing value: look back by S, 2S, 3S to find previous uncensored
                # observation for this exact seasonal position (same day of week)
                historical_idx = (total_days - self.season_length + i) - self.season_length
                found_val = None
                while historical_idx >= 0:
                    past_row = df.iloc[historical_idx]
                    if not past_row["is_censored"] and pd.notna(past_row["observed_quantity"]):
                        candidate_qty = float(past_row["observed_quantity"])
                        if math.isfinite(candidate_qty) and candidate_qty >= 0:
                            found_val = candidate_qty
                            break
                    historical_idx -= self.season_length

                if found_val is not None:
                    cycle_values.append(found_val)
                    self._notes.append(
                        f"Day {row['date']} was censored/missing; substituted uncensored observation ({found_val:.2f}) "
                        f"from previous cycle."
                    )
                else:
                    # No prior uncensored observation for this weekday; use uncensored average across series
                    uncensored_mean = df.loc[~df["is_censored"], "observed_quantity"].dropna().mean()
                    val = float(uncensored_mean) if pd.notna(uncensored_mean) and uncensored_mean >= 0 else 0.0
                    cycle_values.append(val)
                    self._notes.append(
                        f"Day {row['date']} was censored with no historical match; substituted series uncensored mean ({val:.2f})."
                    )

        self._fitted_cycle = cycle_values
        return self

    def predict(self, horizon_days: int = 7) -> list[DailyForecastPoint]:
        """Project future daily forecasts starting day after last observed date.

        Repeats the fitted seasonal cycle for arbitrary horizons (e.g. H > 7).
        """
        if horizon_days < 1:
            raise ValueError(f"horizon_days must be a positive integer (>= 1), got {horizon_days}")

        if not self._fitted_cycle or not self._last_observed_date:
            return []

        base_ts = pd.Timestamp(self._last_observed_date)
        points: list[DailyForecastPoint] = []

        for h in range(1, horizon_days + 1):
            future_ts = base_ts + pd.Timedelta(days=h)
            # Cycle index: (h - 1) % S maps future day 1 to cycle[0], day S to cycle[S-1], day S+1 to cycle[0]
            cycle_idx = (h - 1) % self.season_length
            raw_rate = self._fitted_cycle[cycle_idx]

            if not math.isfinite(raw_rate):
                raise ValueError("Seasonal naive model produced a non-finite fitted rate")
            if raw_rate < 0:
                raise ValueError("Seasonal naive model produced a negative fitted rate")
            finite_rate = float(raw_rate)
            exact_rate = round(finite_rate, 4)
            rounded_qty = max(0, int(round(finite_rate)))

            points.append(
                DailyForecastPoint(
                    date=future_ts.strftime("%Y-%m-%d"),
                    predictedQuantity=rounded_qty,
                    predictedQuantityFloat=exact_rate,
                )
            )

        return points


def forecast_seasonal_naive(
    series: ProductDemandSeries | pd.DataFrame | Sequence[Mapping[str, Any]] | None,
    *,
    forecast_horizon_days: int = 7,
    season_length: int = DEFAULT_SEASON_LENGTH,
    product_id: str | None = None,
    stockout_periods: Sequence[StockoutPeriod | Mapping[str, Any]] | None = None,
    missing_date_policy: Literal["impute_zero", "exclude"] = "impute_zero",
    censor_confirmed_stockouts: bool = True,
    censor_suspected_stockouts: bool = False,
) -> SeasonalNaiveForecastResult:
    """Convenience function to fit and forecast with Seasonal Naive in a single call."""
    model = SeasonalNaiveModel(season_length=season_length)
    model.fit(
        series=series,
        product_id=product_id,
        stockout_periods=stockout_periods,
        missing_date_policy=missing_date_policy,
        censor_confirmed_stockouts=censor_confirmed_stockouts,
        censor_suspected_stockouts=censor_suspected_stockouts,
    )
    predictions = model.predict(horizon_days=forecast_horizon_days)

    return SeasonalNaiveForecastResult(
        productId=model._product_id,
        status=model._status,
        modelName="seasonal_naive",
        seasonLength=season_length,
        forecastHorizonDays=forecast_horizon_days,
        predictions=predictions,
        seasonalCycle=copy.deepcopy(model._fitted_cycle),
        notes=copy.deepcopy(model._notes),
    )
