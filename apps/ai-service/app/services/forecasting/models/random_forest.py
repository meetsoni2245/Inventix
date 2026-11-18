"""Random Forest demand forecasting model.

Implements supervised machine learning demand forecasting using scikit-learn's RandomForestRegressor.
- Trains on leakage-free historical lag, rolling, and calendar features.
- Excludes confirmed stockout rows from supervised training targets to avoid treating
  zero inventory availability as genuine zero demand.
- Supports recursive multi-step forecasting across configurable horizons.
- Guarantees finite, non-negative predictions.
- Preserves full immutability of input datasets.
"""

from __future__ import annotations

import copy
import math
from dataclasses import dataclass
from collections.abc import Mapping, Sequence
from typing import Any, Literal

import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestRegressor

from app.schemas.dataset import ProductDemandSeries
from app.schemas.forecasting import DailyForecastPoint
from app.schemas.stockout import StockoutPeriod
from app.services.forecasting.features import build_time_series_features

DEFAULT_RF_FEATURE_NAMES: tuple[str, ...] = (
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

DEFAULT_N_ESTIMATORS: int = 50
DEFAULT_MAX_DEPTH: int = 5
DEFAULT_MIN_SAMPLES_LEAF: int = 2
DEFAULT_RANDOM_STATE: int = 42
DEFAULT_N_JOBS: int = 1
DEFAULT_MIN_TRAIN_SAMPLES: int = 10


@dataclass(frozen=True)
class RandomForestForecastResult:
    """Outcome of Random Forest demand forecasting for a single product."""

    productId: str
    status: Literal["ready", "limited_history", "insufficient_history"]
    modelName: str
    forecastHorizonDays: int
    predictions: list[DailyForecastPoint]
    featureNames: list[str]
    trainingSampleCount: int
    censoredTrainingRowCount: int
    featureImportances: dict[str, float]
    notes: list[str]

    @property
    def has_predictions(self) -> bool:
        return len(self.predictions) > 0


class RandomForestDemandModel:
    """Random Forest regressor tailored for retail demand time-series forecasting."""

    def __init__(
        self,
        *,
        n_estimators: int = DEFAULT_N_ESTIMATORS,
        max_depth: int | None = DEFAULT_MAX_DEPTH,
        min_samples_leaf: int = DEFAULT_MIN_SAMPLES_LEAF,
        random_state: int = DEFAULT_RANDOM_STATE,
        n_jobs: int = DEFAULT_N_JOBS,
        min_train_samples: int = DEFAULT_MIN_TRAIN_SAMPLES,
    ) -> None:
        if n_estimators < 1:
            raise ValueError(f"n_estimators must be >= 1, got {n_estimators}")
        if max_depth is not None and max_depth < 1:
            raise ValueError(f"max_depth must be >= 1, got {max_depth}")
        if min_samples_leaf < 1:
            raise ValueError(f"min_samples_leaf must be >= 1, got {min_samples_leaf}")
        if min_train_samples < 1:
            raise ValueError(f"min_train_samples must be >= 1, got {min_train_samples}")

        self.n_estimators = n_estimators
        self.max_depth = max_depth
        self.min_samples_leaf = min_samples_leaf
        self.random_state = random_state
        self.n_jobs = n_jobs
        self.min_train_samples = min_train_samples

        self._model: RandomForestRegressor | None = None
        self._feature_names: list[str] = list(DEFAULT_RF_FEATURE_NAMES)
        self._last_observed_date: str | None = None
        self._product_id: str = "unknown-product"
        self._status: Literal["ready", "limited_history", "insufficient_history"] = "insufficient_history"
        self._training_sample_count: int = 0
        self._censored_row_count: int = 0
        self._feature_importances: dict[str, float] = {}
        self._notes: list[str] = []
        self._working_history_dates: list[str] = []
        self._working_history_quantities: list[float] = []

    def fit(
        self,
        series: ProductDemandSeries | pd.DataFrame | Sequence[Mapping[str, Any]] | None,
        *,
        product_id: str | None = None,
        stockout_periods: Sequence[StockoutPeriod | Mapping[str, Any]] | None = None,
        missing_date_policy: Literal["impute_zero", "exclude"] = "impute_zero",
        censor_confirmed_stockouts: bool = True,
        censor_suspected_stockouts: bool = False,
    ) -> RandomForestDemandModel:
        """Fit Random Forest on historical feature-engineered dataset."""
        self._notes = []
        self._model = None
        self._feature_importances = {}
        self._training_sample_count = 0
        self._censored_row_count = 0
        self._working_history_dates = []
        self._working_history_quantities = []

        # 1. Feature Engineering (Stage 1 pipeline)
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
            self._notes.append("No sales observations available to train Random Forest.")
            return self

        self._last_observed_date = feature_res.last_date
        total_rows = feature_res.row_count

        # 2. Exclude confirmed stockout rows and rows with missing/NaN features
        # Training target row t must not be a confirmed stockout (zero availability is not zero demand)
        is_censored = df["is_censored"].to_numpy(dtype=bool)
        self._censored_row_count = int(np.sum(is_censored))

        # Check feature presence and non-nullity
        feature_cols = [col for col in self._feature_names if col in df.columns]
        features_valid = df[feature_cols].notna().all(axis=1).to_numpy()
        target_valid = df["observed_quantity"].notna().to_numpy() & (df["observed_quantity"] >= 0).to_numpy()

        # Usable training mask: uncensored, all features non-null, target non-null and non-negative
        train_mask = (~is_censored) & features_valid & target_valid
        train_df = df.loc[train_mask]
        self._training_sample_count = len(train_df)

        # 3. Assess training sufficiency
        if self._training_sample_count < self.min_train_samples:
            self._status = "insufficient_history"
            self._notes.append(
                f"Insufficient valid training samples ({self._training_sample_count} < {self.min_train_samples}) "
                f"after excluding burn-in and stockout rows."
            )
            return self

        # 4. Fit scikit-learn RandomForestRegressor
        X = train_df[feature_cols].to_numpy(dtype=np.float64)
        y = train_df["observed_quantity"].to_numpy(dtype=np.float64)

        rf = RandomForestRegressor(
            n_estimators=self.n_estimators,
            max_depth=self.max_depth,
            min_samples_leaf=self.min_samples_leaf,
            random_state=self.random_state,
            n_jobs=self.n_jobs,
        )
        rf.fit(X, y)
        self._model = rf

        # Store feature importances
        self._feature_importances = {
            name: round(float(imp), 4)
            for name, imp in zip(feature_cols, rf.feature_importances_)
        }

        # 5. Prepare sanitized working history for recursive forecasting
        # For historical days that were censored, substitute with recent uncensored level
        # to prevent artificial stockout zeroes from poisoning future lag features
        uncensored_mean = float(y.mean()) if len(y) > 0 else 0.0
        working_dates = df["date"].tolist()
        working_quantities: list[float] = []

        last_valid_qty = uncensored_mean
        for _, row in df.iterrows():
            q = row["observed_quantity"]
            c = row["is_censored"]
            if not c and pd.notna(q) and q >= 0:
                val = float(q)
                last_valid_qty = val
                working_quantities.append(val)
            else:
                # Censored stockout or missing: use last valid uncensored observation or uncensored mean
                working_quantities.append(last_valid_qty)

        self._working_history_dates = working_dates
        self._working_history_quantities = working_quantities

        if total_rows < 30:
            self._status = "limited_history"
            self._notes.append(
                f"History span ({total_rows} days) is limited for Random Forest (< 30 days). "
                f"Model trained on {self._training_sample_count} samples."
            )
        else:
            self._status = "ready"

        return self

    def predict(self, horizon_days: int = 7) -> list[DailyForecastPoint]:
        """Generate multi-step demand predictions recursively.

        At each step h:
        1. Derives lag, rolling, and calendar features from historical actuals + previously predicted values.
        2. Predicts demand for step h.
        3. Appends predicted demand to working history to serve as lags for subsequent steps h+1...H.
        4. Guarantees predictions are non-negative and finite.
        """
        if horizon_days < 1:
            raise ValueError(f"horizon_days must be a positive integer (>= 1), got {horizon_days}")

        if self._model is None or not self._last_observed_date or self._status == "insufficient_history":
            return []

        base_ts = pd.Timestamp(self._last_observed_date)
        points: list[DailyForecastPoint] = []

        # Local copies of working history for recursive updates
        curr_dates = list(self._working_history_dates)
        curr_quantities = list(self._working_history_quantities)

        for h in range(1, horizon_days + 1):
            future_ts = base_ts + pd.Timedelta(days=h)
            future_date_str = future_ts.strftime("%Y-%m-%d")

            # Extract features for this single future step
            feature_vector = _extract_single_step_features(
                working_dates=curr_dates,
                working_quantities=curr_quantities,
                target_date=future_date_str,
                feature_names=self._feature_names,
            )

            # Predict next day demand
            pred_raw = self._model.predict(feature_vector)[0]

            # Guarantee finite, non-negative prediction
            if not math.isfinite(pred_raw):
                raise ValueError("Random forest model produced a non-finite prediction")
            finite_val = max(0.0, float(pred_raw))
            exact_rate = round(finite_val, 4)
            rounded_qty = max(0, int(round(finite_val)))

            points.append(
                DailyForecastPoint(
                    date=future_date_str,
                    predictedQuantity=rounded_qty,
                    predictedQuantityFloat=exact_rate,
                )
            )

            # Recursive step: append prediction to working history for subsequent lags
            curr_dates.append(future_date_str)
            curr_quantities.append(finite_val)

        return points


def forecast_random_forest(
    series: ProductDemandSeries | pd.DataFrame | Sequence[Mapping[str, Any]] | None,
    *,
    forecast_horizon_days: int = 7,
    product_id: str | None = None,
    stockout_periods: Sequence[StockoutPeriod | Mapping[str, Any]] | None = None,
    missing_date_policy: Literal["impute_zero", "exclude"] = "impute_zero",
    censor_confirmed_stockouts: bool = True,
    censor_suspected_stockouts: bool = False,
    n_estimators: int = DEFAULT_N_ESTIMATORS,
    max_depth: int | None = DEFAULT_MAX_DEPTH,
    min_samples_leaf: int = DEFAULT_MIN_SAMPLES_LEAF,
    random_state: int = DEFAULT_RANDOM_STATE,
    n_jobs: int = DEFAULT_N_JOBS,
    min_train_samples: int = DEFAULT_MIN_TRAIN_SAMPLES,
) -> RandomForestForecastResult:
    """Convenience function to fit and forecast with Random Forest in a single call."""
    model = RandomForestDemandModel(
        n_estimators=n_estimators,
        max_depth=max_depth,
        min_samples_leaf=min_samples_leaf,
        random_state=random_state,
        n_jobs=n_jobs,
        min_train_samples=min_train_samples,
    )
    model.fit(
        series=series,
        product_id=product_id,
        stockout_periods=stockout_periods,
        missing_date_policy=missing_date_policy,
        censor_confirmed_stockouts=censor_confirmed_stockouts,
        censor_suspected_stockouts=censor_suspected_stockouts,
    )
    predictions = model.predict(horizon_days=forecast_horizon_days)

    return RandomForestForecastResult(
        productId=model._product_id,
        status=model._status,
        modelName="random_forest",
        forecastHorizonDays=forecast_horizon_days,
        predictions=predictions,
        featureNames=list(model._feature_names),
        trainingSampleCount=model._training_sample_count,
        censoredTrainingRowCount=model._censored_row_count,
        featureImportances=copy.deepcopy(model._feature_importances),
        notes=copy.deepcopy(model._notes),
    )


# ---------------------------------------------------------------------------
# Internal Recursive Feature Extractor
# ---------------------------------------------------------------------------

def _extract_single_step_features(
    working_dates: list[str],
    working_quantities: list[float],
    target_date: str,
    feature_names: Sequence[str],
) -> np.ndarray:
    """Derive lag, rolling, and calendar features for a future date step."""
    dt = pd.Timestamp(target_date)

    # Calendar features
    dow = float(dt.day_of_week)
    dom = float(dt.day)
    is_weekend = float(1 if dt.day_of_week >= 5 else 0)
    doy = float(dt.day_of_year)

    # Lags relative to target date (working_quantities ends at target_date - 1)
    n = len(working_quantities)
    lag_1 = working_quantities[-1] if n >= 1 else 0.0
    lag_2 = working_quantities[-2] if n >= 2 else lag_1
    lag_7 = working_quantities[-7] if n >= 7 else lag_1
    lag_14 = working_quantities[-14] if n >= 14 else lag_7

    # Rolling window statistics
    w7 = working_quantities[-7:] if n >= 7 else working_quantities
    rolling_mean_7 = float(np.mean(w7)) if len(w7) > 0 else lag_1
    rolling_std_7 = float(np.std(w7, ddof=1)) if len(w7) >= 2 else 0.0

    w14 = working_quantities[-14:] if n >= 14 else working_quantities
    rolling_mean_14 = float(np.mean(w14)) if len(w14) > 0 else lag_1

    # Feature mapping dict
    feat_map: dict[str, float] = {
        "lag_1": lag_1,
        "lag_2": lag_2,
        "lag_7": lag_7,
        "lag_14": lag_14,
        "rolling_mean_7": rolling_mean_7,
        "rolling_mean_14": rolling_mean_14,
        "rolling_std_7": rolling_std_7,
        "day_of_week": dow,
        "day_of_month": dom,
        "is_weekend": is_weekend,
        "day_of_year": doy,
    }

    feature_values = [feat_map.get(name, 0.0) for name in feature_names]
    return np.array([feature_values], dtype=np.float64)
