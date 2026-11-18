"""Exponential Smoothing demand forecasting models.

Implements:
1. Simple Exponential Smoothing (SES) for level-only series.
2. Holt's Linear Trend Method for series with direction/drift.

Key characteristics:
- Deterministic, configurable smoothing parameters (alpha, beta).
- Graceful handling of short histories (0, 1, or 2 observations).
- Exact handling of constant demand and zero demand.
- Stockout awareness: censors out-of-stock periods during state updates so artificial
  zeroes do not drag down the smoothed level and trend.
- Clamps projections to non-negative, finite numbers.
- Generates future UTC calendar dates matching the Inventix DailyForecastPoint contract.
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
from app.services.forecasting.features import build_time_series_features

DEFAULT_SES_ALPHA: float = 0.3
DEFAULT_HOLT_ALPHA: float = 0.3
DEFAULT_HOLT_BETA: float = 0.1


@dataclass(frozen=True)
class ExponentialSmoothingForecastResult:
    """Outcome of Exponential Smoothing forecasting for a single product."""

    productId: str
    status: Literal["ready", "limited_history", "insufficient_history"]
    modelName: str
    method: Literal["ses", "holt"]
    alpha: float
    beta: float | None
    forecastHorizonDays: int
    predictions: list[DailyForecastPoint]
    finalLevel: float
    finalTrend: float | None
    notes: list[str]

    @property
    def has_predictions(self) -> bool:
        return len(self.predictions) > 0


class SimpleExponentialSmoothingModel:
    """Simple Exponential Smoothing (SES) forecaster.

    Equations:
        ell_t = alpha * y_t + (1 - alpha) * ell_{t-1}
        hat_y_{T+h} = ell_T
    """

    def __init__(self, alpha: float = DEFAULT_SES_ALPHA) -> None:
        if not (0.0 < alpha <= 1.0):
            raise ValueError(f"alpha must be in (0.0, 1.0], got {alpha}")
        self.alpha = float(alpha)
        self.final_level: float = 0.0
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
    ) -> SimpleExponentialSmoothingModel:
        """Fit SES model on historical demand series."""
        self._notes = []
        self.final_level = 0.0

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
            self._notes.append("No observations available to fit Simple Exponential Smoothing.")
            return self

        self._last_observed_date = feature_res.last_date
        total_days = feature_res.row_count

        # Identify valid, uncensored observations
        is_censored = df["is_censored"].to_numpy()
        quantities = df["observed_quantity"].to_numpy()

        valid_indices = [
            i for i, (c, q) in enumerate(zip(is_censored, quantities))
            if not c and pd.notna(q) and math.isfinite(q) and q >= 0
        ]

        if not valid_indices:
            # All observations were censored or missing
            self._status = "limited_history"
            self.final_level = 0.0
            self._notes.append("All observations in history were censored or missing; final level set to 0.0.")
            return self

        # Initialize level at the first valid uncensored observation
        first_valid_idx = valid_indices[0]
        level = float(quantities[first_valid_idx])

        # Step forward through time
        for i in range(first_valid_idx + 1, total_days):
            if is_censored[i] or pd.isna(quantities[i]):
                # Stockout day or missing observation: coast without updating level
                continue
            y_t = float(quantities[i])
            level = self.alpha * y_t + (1.0 - self.alpha) * level

        if not math.isfinite(level):
            raise ValueError("Exponential smoothing fit produced a non-finite level")
        self.final_level = max(0.0, float(level))

        if len(valid_indices) < 3:
            self._status = "limited_history"
            self._notes.append(f"History contains only {len(valid_indices)} valid observations; fit marked as limited_history.")
        else:
            self._status = "ready"

        return self

    def predict(self, horizon_days: int = 7) -> list[DailyForecastPoint]:
        """Generate flat future projections from the final smoothed level."""
        if horizon_days < 1:
            raise ValueError(f"horizon_days must be a positive integer (>= 1), got {horizon_days}")

        if not self._last_observed_date or self._status == "insufficient_history":
            return []

        base_ts = pd.Timestamp(self._last_observed_date)
        if not math.isfinite(self.final_level):
            raise ValueError("Exponential smoothing model has a non-finite fitted level")
        finite_level = max(0.0, float(self.final_level))
        exact_rate = round(finite_level, 4)
        rounded_qty = max(0, int(round(finite_level)))

        points: list[DailyForecastPoint] = []
        for h in range(1, horizon_days + 1):
            future_ts = base_ts + pd.Timedelta(days=h)
            points.append(
                DailyForecastPoint(
                    date=future_ts.strftime("%Y-%m-%d"),
                    predictedQuantity=rounded_qty,
                    predictedQuantityFloat=exact_rate,
                )
            )

        return points


class HoltLinearTrendModel:
    """Holt's Linear Trend forecaster.

    Equations:
        ell_t = alpha * y_t + (1 - alpha) * (ell_{t-1} + b_{t-1})
        b_t = beta * (ell_t - ell_{t-1}) + (1 - beta) * b_{t-1}
        hat_y_{T+h} = max(0.0, ell_T + h * b_T)
    """

    def __init__(
        self,
        alpha: float = DEFAULT_HOLT_ALPHA,
        beta: float = DEFAULT_HOLT_BETA,
    ) -> None:
        if not (0.0 < alpha <= 1.0):
            raise ValueError(f"alpha must be in (0.0, 1.0], got {alpha}")
        if not (0.0 < beta <= 1.0):
            raise ValueError(f"beta must be in (0.0, 1.0], got {beta}")
        self.alpha = float(alpha)
        self.beta = float(beta)
        self.final_level: float = 0.0
        self.final_trend: float = 0.0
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
    ) -> HoltLinearTrendModel:
        """Fit Holt's linear trend model on historical demand series."""
        self._notes = []
        self.final_level = 0.0
        self.final_trend = 0.0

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
            self._notes.append("No observations available to fit Holt's Linear Trend model.")
            return self

        self._last_observed_date = feature_res.last_date
        total_days = feature_res.row_count

        is_censored = df["is_censored"].to_numpy()
        quantities = df["observed_quantity"].to_numpy()

        valid_indices = [
            i for i, (c, q) in enumerate(zip(is_censored, quantities))
            if not c and pd.notna(q) and math.isfinite(q) and q >= 0
        ]

        if not valid_indices:
            self._status = "limited_history"
            self.final_level = 0.0
            self.final_trend = 0.0
            self._notes.append("All observations were censored or missing; level and trend set to 0.0.")
            return self

        if len(valid_indices) == 1:
            # Single observation: cannot establish trend; fallback to flat level
            self._status = "limited_history"
            self.final_level = float(quantities[valid_indices[0]])
            self.final_trend = 0.0
            self._notes.append("Only 1 valid observation available; trend assumed 0.0.")
            return self

        # Initialize level and trend with first two valid observations
        idx0, idx1 = valid_indices[0], valid_indices[1]
        step_diff = max(1, idx1 - idx0)
        level = float(quantities[idx0])
        trend = (float(quantities[idx1]) - float(quantities[idx0])) / step_diff

        # Step forward through time starting after the first observation
        for i in range(idx0 + 1, total_days):
            if is_censored[i] or pd.isna(quantities[i]):
                # Coast level and trend through censored / missing periods
                level = level + trend
                continue

            y_t = float(quantities[i])
            prev_level = level
            level = self.alpha * y_t + (1.0 - self.alpha) * (prev_level + trend)
            trend = self.beta * (level - prev_level) + (1.0 - self.beta) * trend

        if not math.isfinite(level) or not math.isfinite(trend):
            raise ValueError("Holt fit produced non-finite fitted state")
        self.final_level = float(level)
        self.final_trend = float(trend)

        if len(valid_indices) < 4:
            self._status = "limited_history"
            self._notes.append(f"History contains only {len(valid_indices)} valid observations; fit marked as limited_history.")
        else:
            self._status = "ready"

        return self

    def predict(self, horizon_days: int = 7) -> list[DailyForecastPoint]:
        """Project future linear trend forecasts clamped to non-negative quantities."""
        if horizon_days < 1:
            raise ValueError(f"horizon_days must be a positive integer (>= 1), got {horizon_days}")

        if not self._last_observed_date or self._status == "insufficient_history":
            return []

        base_ts = pd.Timestamp(self._last_observed_date)
        points: list[DailyForecastPoint] = []

        for h in range(1, horizon_days + 1):
            future_ts = base_ts + pd.Timedelta(days=h)
            raw_val = self.final_level + h * self.final_trend

            if not math.isfinite(raw_val):
                raise ValueError("Holt model produced a non-finite prediction")
            finite_val = max(0.0, float(raw_val))
            exact_rate = round(finite_val, 4)
            rounded_qty = max(0, int(round(finite_val)))

            points.append(
                DailyForecastPoint(
                    date=future_ts.strftime("%Y-%m-%d"),
                    predictedQuantity=rounded_qty,
                    predictedQuantityFloat=exact_rate,
                )
            )

        return points


def forecast_simple_exponential_smoothing(
    series: ProductDemandSeries | pd.DataFrame | Sequence[Mapping[str, Any]] | None,
    *,
    forecast_horizon_days: int = 7,
    alpha: float = DEFAULT_SES_ALPHA,
    product_id: str | None = None,
    stockout_periods: Sequence[StockoutPeriod | Mapping[str, Any]] | None = None,
    missing_date_policy: Literal["impute_zero", "exclude"] = "impute_zero",
    censor_confirmed_stockouts: bool = True,
    censor_suspected_stockouts: bool = False,
) -> ExponentialSmoothingForecastResult:
    """Convenience function for Simple Exponential Smoothing."""
    model = SimpleExponentialSmoothingModel(alpha=alpha)
    model.fit(
        series=series,
        product_id=product_id,
        stockout_periods=stockout_periods,
        missing_date_policy=missing_date_policy,
        censor_confirmed_stockouts=censor_confirmed_stockouts,
        censor_suspected_stockouts=censor_suspected_stockouts,
    )
    predictions = model.predict(horizon_days=forecast_horizon_days)

    return ExponentialSmoothingForecastResult(
        productId=model._product_id,
        status=model._status,
        modelName="simple_exponential_smoothing",
        method="ses",
        alpha=model.alpha,
        beta=None,
        forecastHorizonDays=forecast_horizon_days,
        predictions=predictions,
        finalLevel=round(model.final_level, 4),
        finalTrend=None,
        notes=copy.deepcopy(model._notes),
    )


def forecast_holt_linear(
    series: ProductDemandSeries | pd.DataFrame | Sequence[Mapping[str, Any]] | None,
    *,
    forecast_horizon_days: int = 7,
    alpha: float = DEFAULT_HOLT_ALPHA,
    beta: float = DEFAULT_HOLT_BETA,
    product_id: str | None = None,
    stockout_periods: Sequence[StockoutPeriod | Mapping[str, Any]] | None = None,
    missing_date_policy: Literal["impute_zero", "exclude"] = "impute_zero",
    censor_confirmed_stockouts: bool = True,
    censor_suspected_stockouts: bool = False,
) -> ExponentialSmoothingForecastResult:
    """Convenience function for Holt's Linear Trend Forecasting."""
    model = HoltLinearTrendModel(alpha=alpha, beta=beta)
    model.fit(
        series=series,
        product_id=product_id,
        stockout_periods=stockout_periods,
        missing_date_policy=missing_date_policy,
        censor_confirmed_stockouts=censor_confirmed_stockouts,
        censor_suspected_stockouts=censor_suspected_stockouts,
    )
    predictions = model.predict(horizon_days=forecast_horizon_days)

    return ExponentialSmoothingForecastResult(
        productId=model._product_id,
        status=model._status,
        modelName="holt_linear",
        method="holt",
        alpha=model.alpha,
        beta=model.beta,
        forecastHorizonDays=forecast_horizon_days,
        predictions=predictions,
        finalLevel=round(model.final_level, 4),
        finalTrend=round(model.final_trend, 4),
        notes=copy.deepcopy(model._notes),
    )


def forecast_exponential_smoothing(
    series: ProductDemandSeries | pd.DataFrame | Sequence[Mapping[str, Any]] | None,
    *,
    method: Literal["ses", "holt"] = "ses",
    forecast_horizon_days: int = 7,
    alpha: float = DEFAULT_SES_ALPHA,
    beta: float = DEFAULT_HOLT_BETA,
    product_id: str | None = None,
    stockout_periods: Sequence[StockoutPeriod | Mapping[str, Any]] | None = None,
    missing_date_policy: Literal["impute_zero", "exclude"] = "impute_zero",
    censor_confirmed_stockouts: bool = True,
    censor_suspected_stockouts: bool = False,
) -> ExponentialSmoothingForecastResult:
    """Unified entrypoint for Exponential Smoothing (SES or Holt)."""
    if method == "ses":
        return forecast_simple_exponential_smoothing(
            series=series,
            forecast_horizon_days=forecast_horizon_days,
            alpha=alpha,
            product_id=product_id,
            stockout_periods=stockout_periods,
            missing_date_policy=missing_date_policy,
            censor_confirmed_stockouts=censor_confirmed_stockouts,
            censor_suspected_stockouts=censor_suspected_stockouts,
        )
    elif method == "holt":
        return forecast_holt_linear(
            series=series,
            forecast_horizon_days=forecast_horizon_days,
            alpha=alpha,
            beta=beta,
            product_id=product_id,
            stockout_periods=stockout_periods,
            missing_date_policy=missing_date_policy,
            censor_confirmed_stockouts=censor_confirmed_stockouts,
            censor_suspected_stockouts=censor_suspected_stockouts,
        )
    else:
        raise ValueError(f"Unknown exponential smoothing method: {method}. Must be 'ses' or 'holt'.")
