"""Demand forecasting schemas.

Strictly adheres to Task 3 requirements:
- Forecast horizon is configurable (default: 7 days).
- Forecasts produce future UTC calendar dates.
- Returns finite, non-negative quantities.
- Fractional predicted quantities are documented and preserved in predictedQuantityFloat,
  while predictedQuantity provides rounded non-negative integers for backend/DB compatibility.
- Missing calendar dates are not silently treated as zero without documented assumptions.
- Evaluation compares the chosen forecasting method against a last-observation-naive baseline
  using chronological holdout dates.
"""

from datetime import date as CalendarDate, datetime, timezone
from typing import Any, Literal
from uuid import uuid4
from pydantic import BaseModel, ConfigDict, Field, FiniteFloat, StrictBool, StrictInt, field_validator

from app.schemas.dataset import PreparedDemandDataset


class ObservationEvidence(BaseModel):
    """Trusted per-product/day evidence; dimensions remain deliberately separate."""

    model_config = ConfigDict(extra="forbid", strict=True)

    productId: str = Field(min_length=1)
    businessDate: str
    completeness: Literal["complete", "incomplete", "unknown"]
    availability: Literal["available", "partial_availability", "confirmed_stockout", "unknown"]
    demandCensoring: Literal["none", "suspected_stockout", "confirmed_stockout", "other", "unknown"]
    unitsSold: StrictInt = Field(ge=0)

    @field_validator("businessDate")
    @classmethod
    def validate_business_date(cls, value: str) -> str:
        try:
            parsed = CalendarDate.fromisoformat(value)
        except ValueError as exc:
            raise ValueError("businessDate must be formatted as YYYY-MM-DD") from exc
        if parsed.isoformat() != value:
            raise ValueError("businessDate must be formatted as YYYY-MM-DD")
        return value


class DailyForecastPoint(BaseModel):
    """Daily forecast quantity for a single future calendar date."""

    model_config = ConfigDict(extra="forbid")

    forecast_run_id: str | None = Field(default=None, exclude=True)

    date: str = Field(description="Future UTC calendar date formatted as YYYY-MM-DD")
    predictedQuantity: int = Field(
        ge=0,
        description=(
            "Non-negative rounded integer predicted quantity, matching downstream "
            "database and inventory ordering constraints."
        ),
    )
    predictedQuantityFloat: FiniteFloat = Field(
        ge=0.0,
        description=(
            "Exact non-negative fractional predicted quantity, preserving continuous "
            "statistical rate before integer rounding."
        ),
    )

    @field_validator("date")
    @classmethod
    def validate_calendar_date(cls, value: str) -> str:
        try:
            parsed = CalendarDate.fromisoformat(value)
        except ValueError as exc:
            raise ValueError("date must be formatted as YYYY-MM-DD") from exc
        if parsed.isoformat() != value:
            raise ValueError("date must be formatted as YYYY-MM-DD")
        return value


class EvaluationMetrics(BaseModel):
    """Statistical accuracy metrics evaluated on chronological holdout actuals."""

    model_config = ConfigDict(extra="forbid")

    forecast_run_id: str | None = Field(default=None, exclude=True)

    mae: FiniteFloat = Field(ge=0.0, description="Mean Absolute Error")
    rmse: FiniteFloat = Field(ge=0.0, description="Root Mean Squared Error")
    wape: FiniteFloat | None = Field(
        default=None,
        ge=0.0,
        description=(
            "Weighted Absolute Percentage Error (sum of abs errors / sum of actuals). "
            "Null when actual demand in holdout is zero to avoid division by zero."
        ),
    )
    holdoutDays: int = Field(
        ge=1,
        description="Number of calendar days in the chronological holdout window.",
    )
    evaluatedDateCount: int = Field(
        ge=0,
        description="Number of dates evaluated under the specified missing-date policy.",
    )
    notes: list[str] = Field(
        default_factory=list,
        description="Explanatory notes regarding holdout evaluation and metric behavior.",
    )


class ModelEvaluationComparison(BaseModel):
    """Comparison between the selected model and the last-observation-naive baseline."""

    model_config = ConfigDict(extra="forbid")

    forecast_run_id: str | None = Field(default=None, exclude=True)

    status: Literal["evaluated", "insufficient_history", "no_holdout_observations"]
    evaluated: bool = Field(
        description="True if chronological holdout evaluation was completed; False otherwise."
    )
    reason: str | None = Field(
        default=None,
        description="Explanation when evaluation cannot be performed; never invents accuracy scores.",
    )
    holdoutStartDate: str | None = Field(
        default=None,
        description="First UTC calendar date of the chronological holdout period (YYYY-MM-DD).",
    )
    holdoutEndDate: str | None = Field(
        default=None,
        description="Last UTC calendar date of the chronological holdout period (YYYY-MM-DD).",
    )
    modelMetrics: EvaluationMetrics | None = Field(
        default=None,
        description="Metrics for the primary model (e.g. moving average).",
    )
    baselineMetrics: EvaluationMetrics | None = Field(
        default=None,
        description="Metrics for the last-observation-naive baseline.",
    )
    betterModel: Literal["moving_average", "last_observation_naive", "tie"] | None = Field(
        default=None,
        description="Model with lower MAE on the holdout period.",
    )
    maeImprovement: FiniteFloat | None = Field(
        default=None,
        description=(
            "baselineMetrics.mae minus modelMetrics.mae. "
            "Positive values indicate the selected model outperformed the naive baseline."
        ),
    )


class AdvancedEvaluationSummary(BaseModel):
    """Finite aggregate metrics from comparable walk-forward folds, when available."""

    model_config = ConfigDict(extra="forbid")

    forecast_run_id: str | None = Field(default=None, exclude=True)

    primaryMetric: Literal["wape", "mae", "rmse"] | None = None
    mae: FiniteFloat | None = Field(default=None, ge=0.0)
    rmse: FiniteFloat | None = Field(default=None, ge=0.0)
    wape: FiniteFloat | None = Field(default=None, ge=0.0)
    comparableFoldCount: int = Field(ge=0)
    explanation: str


class ProductForecast(BaseModel):
    """Per-product demand forecast and chronological evaluation."""

    model_config = ConfigDict(extra="forbid")

    forecast_run_id: str | None = Field(default=None, exclude=True)

    productId: str
    status: Literal["ready", "limited_history", "intermittent_demand", "insufficient_history"]
    modelName: str = Field(description="Name of the forecasting algorithm used")
    baselineModelName: str = Field(default="last_observation_naive")
    forecastHorizonDays: int = Field(
        ge=1,
        description="Number of future UTC calendar days forecasted",
    )
    windowDays: int = Field(
        ge=1,
        description="Lookback window size in calendar days used to calculate average daily sales",
    )
    missingDatePolicy: Literal["impute_zero", "exclude"] = Field(
        description=(
            "Policy used for missing calendar dates: 'impute_zero' assumes zero sales on "
            "unrecorded days within history span; 'exclude' averages only active sales days."
        )
    )
    missingDatesCount: int = Field(
        description="Count of missing calendar dates within the product's historical span."
    )
    firstObservedDate: str | None = None
    lastObservedDate: str | None = None
    predictions: list[DailyForecastPoint] = Field(
        default_factory=list,
        description="Chronological future daily predictions. Empty when history is insufficient.",
    )
    evaluation: ModelEvaluationComparison | None = Field(
        default=None,
        description="Chronological holdout validation results comparing model against naive baseline.",
    )
    selectionStatus: Literal[
        "selected", "insufficient_evidence", "no_eligible_candidate", "incomparable_evaluations"
    ] | None = Field(
        default=None,
        description="Advanced selector outcome; null when advanced selection could not run.",
    )
    selectedModel: str | None = Field(
        default=None,
        description="Advanced champion, only when the selector actually selected a model.",
    )
    advancedEvaluation: "AdvancedEvaluationSummary | None" = None
    fallbackUsed: bool = Field(
        default=False,
        description="True when predictions came from a selector fallback or basic moving average.",
    )
    warnings: list[str] = Field(
        default_factory=list,
        description="Warnings or explanation notes from advanced selection and fallback handling.",
    )
    notes: list[str] = Field(
        default_factory=list,
        description="Domain assumptions, stockout caveats, and limitation disclosures.",
    )


class ForecastRequest(BaseModel):
    """Request payload for demand forecasting, now with optional watermark evidence.

    The `watermark_timestamp` is a timezone‑aware UTC datetime supplied by the backend
    that marks the latest point in the sales feed considered complete.  The `is_final`
    flag indicates whether the feed is final (no further sales will be added).
    Both fields are optional and subject to validation when the feature flag
    `ENFORCE_WATERMARK` is enabled.
    """
    # Existing fields remain unchanged; new fields are inserted after `sales`.

    """Request payload for demand forecasting."""

    model_config = ConfigDict(extra="ignore")

    dataset: PreparedDemandDataset | None = Field(
        default=None,
        description="Pre-aggregated dataset from Task 2. If omitted, 'sales' must be provided.",
    )
    sales: list[dict[str, Any]] | None = Field(
        default=None,
        description="Raw or cleaned sales records to be prepared via Task 2 dataset preparation.",
    )

    # Watermark fields – optional evidence from backend about feed completeness.
    watermark_timestamp: datetime | None = Field(
        default=None,
        description="UTC timezone‑aware timestamp indicating the latest sales record considered complete.",
    )
    is_final: StrictBool | None = Field(
        default=None,
        description="Flag indicating whether the sales feed is final (no further records will arrive).",
    )

    stockEvents: list[dict[str, Any]] = Field(
        default_factory=list,
        description=(
            "Optional organization/product-scoped stock movement records for data profiling. "
            "They are partial movement signals and do not prove historical availability."
        ),
    )
    forecastHorizonDays: StrictInt = Field(
        default=7,
        ge=1,
        le=365,
        description="Number of future UTC calendar days to forecast. Default is 7 days.",
    )
    windowDays: StrictInt = Field(
        default=7,
        ge=1,
        le=365,
        description="Lookback window in days for moving average. Default is 7 days.",
    )
    missingDatePolicy: Literal["impute_zero", "exclude"] = Field(
        default="exclude",
        description=(
            "Legacy request option. The production endpoint enforces exclude unless "
            "trusted observationEvidence explicitly qualifies a calendar day."
        ),
    )
    observationEvidence: list[ObservationEvidence] | None = Field(
        default=None,
        description=(
            "Optional trusted per-product/day evidence. Absence means observations "
            "cannot be certified complete and must not be treated as zero demand."
        ),
    )
    runEvaluation: bool = Field(
        default=True,
        description="Whether to perform chronological holdout evaluation against naive baseline.",
    )
    evalHorizonDays: StrictInt = Field(
        default=7,
        ge=1,
        le=90,
        description="Holdout window size in calendar days for chronological evaluation.",
    )

    @field_validator("watermark_timestamp")
    @classmethod
    def require_aware_watermark(cls, value: datetime | None) -> datetime | None:
        if value is not None and (value.tzinfo is None or value.utcoffset() is None):
            raise ValueError("watermark_timestamp must be timezone-aware")
        return value




class DemandForecastResponse(BaseModel):
    """Complete multi-product forecast response for one generated run."""

    model_config = ConfigDict(extra="forbid")

    # Internal run identity preserves legacy wire serialization until an API
    # contract version explicitly exposes these additive fields.
    forecast_run_id: str = Field(default_factory=lambda: str(uuid4()), exclude=True)
    generation_timestamp: datetime = Field(
        default_factory=lambda: datetime.now(timezone.utc), exclude=True
    )
    timezone: Literal["UTC"] = "UTC"
    dateGrain: Literal["calendar-day"] = "calendar-day"
    productCount: int
    forecastHorizonDays: int
    windowDays: int
    missingDatePolicy: Literal["impute_zero", "exclude"]
    forecasts: list[ProductForecast]
    notes: list[str] = Field(
        default_factory=list,
        description="Global assumptions, stockout warnings, and fractional quantity disclosures.",
    )
