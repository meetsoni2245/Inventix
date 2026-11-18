"""Multi-level forecast evaluation and metrics aggregation engine.

Implements Task 9 Phase C:
- Aggregates performance across 5 retail dimensions:
  1. Individual product level.
  2. Product category / macro-product level.
  3. Overall pooled aggregate level.
  4. Demand-pattern cohort level.
  5. Forecast horizon level (1, 7, 14 days).
- Computes pooled WAPE, MAE, RMSE, signed bias, absolute bias, and relative bias.
- Mathematically rigorous: NEVER averages percentages across products or folds.
- Tracks operational metrics: candidate attempts, failures, eligibility, fallback frequency.
- Integrates stockout censoring metrics: total, evaluated, censored, and censoring percentage.
- Privacy-safe: aggregate reports omit raw product identifiers.
- In-memory processing: zero database dependencies.
"""

from __future__ import annotations

import math
import hashlib
import json
import secrets
import threading
import weakref
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, StrictInt

from app.services.dataset_preparation.qualification import ProductQualificationSummary
from benchmarks.retail_backtest_engine import HoldoutFoldResult, ProductBacktestResult


def _checked_fsum(values: Sequence[float], label: str) -> float:
    try:
        total = math.fsum(values)
    except OverflowError as exc:
        raise ValueError(f"{label} overflowed during aggregation.") from exc
    if not math.isfinite(total):
        raise ValueError(f"{label} overflowed during aggregation.")
    return total


_REPORT_IDENTITY_LOCK = threading.RLock()
_REPORT_IDENTITY_REGISTRY: dict[str, weakref.ReferenceType[Any]] = {}


def _remove_report_identity(
    identity: str, reference: weakref.ReferenceType[Any]
) -> None:
    """Remove only the registry entry whose exact weakref triggered cleanup."""
    with _REPORT_IDENTITY_LOCK:
        if _REPORT_IDENTITY_REGISTRY.get(identity) is reference:
            del _REPORT_IDENTITY_REGISTRY[identity]


def _register_report_identity(report: Any, *, fresh: bool = False) -> str:
    """Associate a random token with this exact live object without retaining it."""
    identity = secrets.token_hex(32) if fresh else report._acceptance_identity
    while True:
        with _REPORT_IDENTITY_LOCK:
            current = _REPORT_IDENTITY_REGISTRY.get(identity)
            current_report = current() if current is not None else None
            if current_report is None or current_report is report:
                reference = weakref.ref(
                    report,
                    lambda dead_ref, token=identity: _remove_report_identity(
                        token, dead_ref
                    ),
                )
                report._acceptance_identity = identity
                _REPORT_IDENTITY_REGISTRY[identity] = reference
                return identity
        # A live report already owns this token. Generate another outside the lock.
        identity = secrets.token_hex(32)


def _report_identity_is_live(report: Any) -> bool:
    """Verify that the registry token resolves to this exact live report."""
    identity = getattr(report, "_acceptance_identity", None)
    if not isinstance(identity, str) or not identity:
        return False
    with _REPORT_IDENTITY_LOCK:
        reference = _REPORT_IDENTITY_REGISTRY.get(identity)
        if reference is None:
            return False
        registered_report = reference()
        if registered_report is None:
            if _REPORT_IDENTITY_REGISTRY.get(identity) is reference:
                del _REPORT_IDENTITY_REGISTRY[identity]
            return False
        return registered_report is report


class AggregateMetricBlock(BaseModel):
    """Statistical forecast accuracy metrics for an aggregated cohort or level."""

    model_config = ConfigDict(extra="forbid")

    total_observations: int = 0
    evaluated_observations: int = 0
    censored_observations_count: int = 0
    excluded_observations_count: int = 0
    candidate_unscored_observations_count: int = 0
    censoring_percentage: float = 0.0
    total_actual_demand: float = 0.0
    total_predicted_demand: float = 0.0
    total_absolute_error: float = 0.0
    total_squared_error: float = 0.0
    mae: float | None = None
    rmse: float | None = None
    pooled_wape: float | None = None
    signed_bias: float = 0.0
    absolute_bias: float = 0.0
    relative_bias_pct: float | None = None


class OperationalMetricBlock(BaseModel):
    """Operational reliability metrics for model execution and selection."""

    model_config = ConfigDict(extra="forbid")

    total_evaluation_attempts: int = 0
    successful_runs: int = 0
    failed_runs: int = 0
    success_rate_pct: float = 0.0
    failure_rate_pct: float = 0.0
    eligible_count: int = 0
    ineligible_count: int = 0
    eligibility_rate_pct: float = 0.0
    champion_selected_count: int = 0
    champion_selection_rate_pct: float = 0.0
    fallback_selected_count: int = 0
    fallback_selection_rate_pct: float = 0.0
    insufficient_evidence_count: int = 0
    insufficient_evidence_rate_pct: float = 0.0


class LevelEvaluationSummary(BaseModel):
    """Comprehensive evaluation summary for a specific dimension / slice."""

    model_config = ConfigDict(extra="forbid")

    dimension_name: str
    dimension_value: str
    model_name: str
    horizon_days: int | None = None
    product_count: StrictInt = 0
    evaluated_product_count: StrictInt = 0
    accuracy: AggregateMetricBlock = Field(default_factory=AggregateMetricBlock)
    operational: OperationalMetricBlock = Field(default_factory=OperationalMetricBlock)


@dataclass(frozen=True)
class _AcceptancePrecisionEvidence:
    """Immutable, non-serialized exact metrics paired with one report snapshot."""

    wape_improvement_pct: float | None
    overall_relative_bias_pct: float | None
    cohort_relative_bias_pct: tuple[tuple[str, str, float | None], ...]


class MultiLevelEvaluationReport(BaseModel):
    """Complete multi-level evaluation report across all required retail dimensions."""

    model_config = ConfigDict(extra="forbid")

    total_products_evaluated: int = 0
    overall_pooled: list[LevelEvaluationSummary] = Field(default_factory=list)
    by_horizon: list[LevelEvaluationSummary] = Field(default_factory=list)
    by_category: list[LevelEvaluationSummary] = Field(default_factory=list)
    by_demand_pattern: list[LevelEvaluationSummary] = Field(default_factory=list)
    by_product: list[LevelEvaluationSummary] = Field(default_factory=list)
    comparison_vs_baseline: list[dict[str, Any]] = Field(default_factory=list)
    # Exact values used only by in-process acceptance gates. PrivateAttr keeps
    # these decision values out of the existing serialized report contract.
    _acceptance_precision: _AcceptancePrecisionEvidence | None = PrivateAttr(default=None)
    _acceptance_precision_fingerprint: str | None = PrivateAttr(default=None)
    _acceptance_identity: str = PrivateAttr(default_factory=lambda: secrets.token_hex(32))

    def _precision_fingerprint(self, evidence: _AcceptancePrecisionEvidence) -> str:
        public_state = self.model_dump(mode="json")
        exact_state = {
            "report_identity": self._acceptance_identity,
            "wape_improvement_pct": evidence.wape_improvement_pct,
            "overall_relative_bias_pct": evidence.overall_relative_bias_pct,
            "cohort_relative_bias_pct": evidence.cohort_relative_bias_pct,
        }
        canonical = json.dumps(
            {"public": public_state, "exact": exact_state},
            sort_keys=True,
            separators=(",", ":"),
            allow_nan=True,
        )
        return hashlib.sha256(canonical.encode("utf-8")).hexdigest()

    def model_post_init(self, context: Any) -> None:
        """Register each Pydantic-constructed report after private attrs initialize."""
        _register_report_identity(self)

    def _bind_acceptance_precision(
        self,
        *,
        wape_improvement_pct: float | None,
        overall_relative_bias_pct: float | None,
        cohort_relative_bias_pct: Mapping[tuple[str, str], float | None],
    ) -> None:
        if not _report_identity_is_live(self):
            self._invalidate_copied_precision_binding()
            return
        evidence = _AcceptancePrecisionEvidence(
            wape_improvement_pct=wape_improvement_pct,
            overall_relative_bias_pct=overall_relative_bias_pct,
            cohort_relative_bias_pct=tuple(
                sorted(
                    (dimension, value, bias)
                    for (dimension, value), bias in cohort_relative_bias_pct.items()
                )
            ),
        )
        self._acceptance_precision = evidence
        try:
            fingerprint = self._precision_fingerprint(evidence)
        except (TypeError, ValueError, OverflowError):
            # Malformed or non-serializable evidence is unavailable, never usable.
            self._acceptance_precision = None
            self._acceptance_precision_fingerprint = None
            return
        self._acceptance_precision_fingerprint = fingerprint

    def _invalidate_copied_precision_binding(self) -> None:
        """Give a copied report a new identity and require precision to be recomputed."""
        self._acceptance_precision = None
        self._acceptance_precision_fingerprint = None
        _register_report_identity(self, fresh=True)

    def __copy__(self) -> MultiLevelEvaluationReport:
        copied = super().__copy__()
        copied._invalidate_copied_precision_binding()
        return copied

    def __deepcopy__(self, memo: dict[int, Any] | None = None) -> MultiLevelEvaluationReport:
        copied = super().__deepcopy__(memo)
        if memo is not None:
            memo[id(self)] = copied
        copied._invalidate_copied_precision_binding()
        return copied

    def _get_acceptance_precision_value(self, key: str) -> Any:
        evidence = self._acceptance_precision
        fingerprint = self._acceptance_precision_fingerprint
        if (
            evidence is None
            or fingerprint is None
            or not _report_identity_is_live(self)
        ):
            return None
        try:
            if self._precision_fingerprint(evidence) != fingerprint:
                return None
        except (TypeError, ValueError, OverflowError):
            return None

        if key == "wape_improvement_pct":
            return evidence.wape_improvement_pct
        if key == "overall_relative_bias_pct":
            return evidence.overall_relative_bias_pct
        if key == "cohort_relative_bias_pct":
            return {
                (dimension, value): bias
                for dimension, value, bias in evidence.cohort_relative_bias_pct
            }
        return None


def _evaluation_population(
    holdout_fold: HoldoutFoldResult | None,
) -> tuple[list[tuple[str, float | None, bool]] | None, str | None]:
    """Return complete validated (date, actual, censored) detail or a reason for rejection."""
    if holdout_fold is None or not holdout_fold.predictions:
        return None, "holdout_detail_rows_missing"
    if (
        isinstance(holdout_fold.total_horizon_observations, bool)
        or not isinstance(holdout_fold.total_horizon_observations, int)
        or holdout_fold.total_horizon_observations <= 0
        or isinstance(holdout_fold.evaluated_observations, bool)
        or not isinstance(holdout_fold.evaluated_observations, int)
        or holdout_fold.evaluated_observations < 0
        or isinstance(holdout_fold.censored_observations_count, bool)
        or not isinstance(holdout_fold.censored_observations_count, int)
        or holdout_fold.censored_observations_count < 0
        or isinstance(holdout_fold.excluded_observations_count, bool)
        or not isinstance(holdout_fold.excluded_observations_count, int)
        or holdout_fold.excluded_observations_count < 0
        or isinstance(holdout_fold.candidate_unscored_observations_count, bool)
        or not isinstance(holdout_fold.candidate_unscored_observations_count, int)
        or holdout_fold.candidate_unscored_observations_count < 0
        or holdout_fold.total_horizon_observations
        != holdout_fold.evaluated_observations + holdout_fold.censored_observations_count + holdout_fold.excluded_observations_count + holdout_fold.candidate_unscored_observations_count
    ):
        return None, "holdout_summary_observation_counts_invalid"
    if not holdout_fold.validation_start_date or not holdout_fold.validation_end_date:
        return None, "holdout_validation_dates_missing"
    try:
        start = date.fromisoformat(holdout_fold.validation_start_date)
        end = date.fromisoformat(holdout_fold.validation_end_date)
    except (TypeError, ValueError):
        return None, "holdout_validation_dates_invalid"
    expected_days = (end - start).days + 1
    if (
        start.isoformat() != holdout_fold.validation_start_date
        or end.isoformat() != holdout_fold.validation_end_date
        or expected_days != holdout_fold.total_horizon_observations
    ):
        return None, "holdout_date_range_count_mismatch"

    population: list[tuple[str, float | None, bool]] = []
    seen_dates: set[str] = set()
    censored_count = 0
    evaluated_count = 0
    excluded_count = 0
    candidate_unscored_count = 0
    for point in holdout_fold.predictions:
        if not isinstance(point, Mapping) or "actual" not in point:
            return None, "holdout_detail_row_invalid"
        business_date = point.get("date")
        if not isinstance(business_date, str):
            return None, "holdout_detail_date_invalid"
        try:
            parsed_date = date.fromisoformat(business_date)
        except ValueError:
            return None, "holdout_detail_date_invalid"
        if parsed_date.isoformat() != business_date:
            return None, "holdout_detail_date_invalid"
        if business_date in seen_dates:
            return None, "holdout_detail_duplicate_date"
        seen_dates.add(business_date)
        if "is_censored" not in point or not isinstance(point["is_censored"], bool):
            return None, "holdout_detail_censor_flag_invalid"
        is_censored = point["is_censored"]
        is_excluded = point.get("is_excluded", False)
        is_candidate_unscored = point.get("is_candidate_unscored", False)
        if (
            not isinstance(is_excluded, bool)
            or not isinstance(is_candidate_unscored, bool)
            or sum((is_censored, is_excluded, is_candidate_unscored)) > 1
        ):
            return None, "holdout_detail_exclusion_flag_invalid"
        if is_excluded:
            if point["actual"] is not None:
                return None, "excluded_holdout_actual_must_be_missing"
            excluded_count += 1
            continue
        if is_censored:
            censored_count += 1
            actual_value = point["actual"]
            if actual_value is not None:
                try:
                    actual_value = float(actual_value)
                except (TypeError, ValueError, OverflowError):
                    return None, "holdout_detail_actual_invalid"
                if isinstance(point["actual"], bool) or not math.isfinite(actual_value) or actual_value < 0:
                    return None, "holdout_detail_actual_invalid"
            population.append((business_date, actual_value, True))
            continue
        if is_candidate_unscored:
            try:
                actual = float(point["actual"])
            except (TypeError, ValueError, OverflowError):
                return None, "candidate_unscored_actual_invalid"
            if isinstance(point["actual"], bool) or not math.isfinite(actual) or actual < 0:
                return None, "candidate_unscored_actual_invalid"
            candidate_unscored_count += 1
            continue
        try:
            actual = float(point["actual"])
        except (TypeError, ValueError, OverflowError):
            return None, "holdout_detail_actual_invalid"
        if isinstance(point["actual"], bool) or not math.isfinite(actual) or actual < 0:
            return None, "holdout_detail_actual_invalid"
        evaluated_count += 1
        population.append((business_date, actual, False))

    expected_dates = {
        (start + timedelta(days=offset)).isoformat()
        for offset in range(holdout_fold.total_horizon_observations)
    }
    if len(population) + excluded_count + candidate_unscored_count != holdout_fold.total_horizon_observations or seen_dates != expected_dates:
        return None, "holdout_detail_date_coverage_mismatch"
    if evaluated_count != holdout_fold.evaluated_observations:
        return None, "holdout_detail_evaluated_count_mismatch"
    if censored_count != holdout_fold.censored_observations_count:
        return None, "holdout_detail_censored_count_mismatch"
    if excluded_count != holdout_fold.excluded_observations_count:
        return None, "holdout_detail_excluded_count_mismatch"
    if candidate_unscored_count != holdout_fold.candidate_unscored_observations_count:
        return None, "holdout_detail_candidate_unscored_count_mismatch"
    uncensored_actuals = [actual for _, actual, is_censored in population if not is_censored and actual is not None]
    try:
        detail_actual_total = _checked_fsum(uncensored_actuals, "holdout detail actual demand")
    except ValueError:
        return None, "holdout_detail_actual_total_invalid"
    if holdout_fold.actual_demand_sum != detail_actual_total:
        return None, "holdout_summary_actual_total_mismatch"
    return sorted(population, key=lambda item: item[0]), None


def compute_aggregate_metric_block(
    actuals: Sequence[float],
    predictions: Sequence[float],
    *,
    censored_count: int = 0,
) -> AggregateMetricBlock:
    """Calculate aggregated forecast metrics from pooled actuals and predictions.

    Mathematical Invariant:
    - MAE = sum(abs(actual - forecast)) / N
    - RMSE = sqrt(sum((actual - forecast)^2) / N)
    - Pooled WAPE = (sum(abs(actual - forecast)) / sum(abs(actual))) * 100
    - Signed Bias = sum(forecast - actual)
    - Absolute Bias = abs(signed_bias)
    - Relative Bias = (signed_bias / sum(actual)) * 100, when sum(actual) > 0.
    """
    if len(actuals) != len(predictions):
        raise ValueError("actuals and predictions must have identical lengths.")
    if isinstance(censored_count, bool) or not isinstance(censored_count, int) or censored_count < 0:
        raise ValueError("censored_count must be a non-negative integer.")

    normalized_actuals: list[float] = []
    normalized_predictions: list[float] = []
    for label, values, output in (
        ("actuals", actuals, normalized_actuals),
        ("predictions", predictions, normalized_predictions),
    ):
        for value in values:
            if isinstance(value, bool):
                raise ValueError(f"{label} must contain finite non-negative numbers.")
            try:
                number = float(value)
            except (TypeError, ValueError, OverflowError) as exc:
                raise ValueError(f"{label} must contain finite non-negative numbers.") from exc
            if not math.isfinite(number) or number < 0.0:
                raise ValueError(f"{label} must contain finite non-negative numbers.")
            output.append(number)

    evaluated_n = len(normalized_actuals)
    total_n = evaluated_n + censored_count
    censoring_pct = round((censored_count / total_n) * 100.0, 2) if total_n > 0 else 0.0

    if evaluated_n == 0:
        return AggregateMetricBlock(
            total_observations=total_n,
            evaluated_observations=0,
            censored_observations_count=censored_count,
            censoring_percentage=censoring_pct,
        )

    abs_errors: list[float] = []
    sq_errors: list[float] = []
    for actual, prediction in zip(normalized_actuals, normalized_predictions):
        error = prediction - actual
        absolute_error = abs(error)
        squared_error = error * error
        if not math.isfinite(error) or not math.isfinite(absolute_error) or not math.isfinite(squared_error):
            raise ValueError("metric calculation overflowed for finite demand inputs.")
        abs_errors.append(absolute_error)
        sq_errors.append(squared_error)

    total_abs_err = _checked_fsum(abs_errors, "absolute error sum")
    total_sq_err = _checked_fsum(sq_errors, "squared error sum")
    actual_sum = _checked_fsum(normalized_actuals, "actual demand sum")
    pred_sum = _checked_fsum(normalized_predictions, "predicted demand sum")
    signed_bias = pred_sum - actual_sum
    abs_bias = abs(signed_bias)
    if not math.isfinite(signed_bias) or not math.isfinite(abs_bias):
        raise ValueError("bias calculation overflowed for finite demand inputs.")

    mae = total_abs_err / evaluated_n
    rmse = math.sqrt(total_sq_err / evaluated_n)

    # Pooled WAPE: Undefined if total actual demand is zero
    actual_abs_sum = _checked_fsum([abs(a) for a in normalized_actuals], "absolute actual demand sum")
    pooled_wape = (total_abs_err / actual_abs_sum * 100.0) if actual_abs_sum > 0 else None
    rel_bias = (signed_bias / actual_sum * 100.0) if actual_sum > 0 else None
    if any(value is not None and not math.isfinite(value) for value in (mae, rmse, pooled_wape, rel_bias)):
        raise ValueError("metric calculation produced a non-finite result.")

    return AggregateMetricBlock(
        total_observations=total_n,
        evaluated_observations=evaluated_n,
        censored_observations_count=censored_count,
        censoring_percentage=censoring_pct,
        total_actual_demand=round(actual_sum, 4),
        total_predicted_demand=round(pred_sum, 4),
        total_absolute_error=round(total_abs_err, 4),
        total_squared_error=round(total_sq_err, 4),
        mae=round(mae, 4),
        rmse=round(rmse, 4),
        pooled_wape=round(pooled_wape, 2) if pooled_wape is not None else None,
        signed_bias=round(signed_bias, 4),
        absolute_bias=round(abs_bias, 4),
        relative_bias_pct=round(rel_bias, 2) if rel_bias is not None else None,
    )


class MultiLevelEvaluationEngine:
    """Aggregates ProductBacktestResult instances across 5 retail dimensions."""

    def __init__(self) -> None:
        self.results: list[ProductBacktestResult] = []
        self.product_metadata: dict[str, dict[str, Any]] = {}

    def add_result(
        self,
        result: ProductBacktestResult,
        *,
        category: str = "general",
        demand_pattern: str = "standard",
    ) -> None:
        """Register a single product backtest result with metadata."""
        if any(existing.product_key == result.product_key for existing in self.results):
            raise ValueError(
                "Duplicate product result; the evaluation engine accepts "
                "one backtest result per product."
            )
        self.results.append(result)
        self.product_metadata[result.product_key] = {
            "category": category,
            "demand_pattern": demand_pattern,
        }

    def evaluate_all_levels(
        self,
        *,
        target_model: str = "selected",
        baseline_model: str = "moving_average",
        anonymize_product_keys: bool = True,
    ) -> MultiLevelEvaluationReport:
        """Run aggregation across all 5 dimensions.

        Parameters
        ----------
        target_model : str
            Model to evaluate ("selected" for dynamically selected champion, or specific model name).
        baseline_model : str
            Baseline model for relative improvement comparison (default: "moving_average").
        anonymize_product_keys : bool
            If True, product keys are replaced with random ordinal pseudonyms in report.
        """
        if not self.results:
            return MultiLevelEvaluationReport()

        total_unique_products = len({r.product_key for r in self.results})

        # 1. Group records across dimensions
        overall_items = self._extract_evaluation_items(target_model)
        baseline_items = self._extract_evaluation_items(baseline_model)

        # Dimension groupings:
        # by_horizon: (horizon_days) -> items
        horizon_groups = defaultdict(list)
        category_groups = defaultdict(list)
        pattern_groups = defaultdict(list)
        product_groups = defaultdict(list)

        for it in overall_items:
            horizon_groups[it["horizon_days"]].append(it)
            category_groups[it["category"]].append(it)
            pattern_groups[it["demand_pattern"]].append(it)
            product_groups[it["product_key"]].append(it)

        # 2. Build summaries for each dimension
        overall_summary = self._summarize_group(
            "overall", "all_products", target_model, overall_items
        )
        horizon_summaries = [
            self._summarize_group("horizon", f"{h}_days", target_model, items, horizon_days=h)
            for h, items in sorted(horizon_groups.items())
        ]
        category_summaries = [
            self._summarize_group("category", cat, target_model, items)
            for cat, items in sorted(category_groups.items())
        ]
        pattern_summaries = [
            self._summarize_group("demand_pattern", pat, target_model, items)
            for pat, items in sorted(pattern_groups.items())
        ]

        # Product summaries (anonymized if requested)
        product_summaries = []
        for p_idx, (pkey, items) in enumerate(sorted(product_groups.items())):
            dim_val = f"product_cohort_{p_idx + 1:04d}" if anonymize_product_keys else pkey
            product_summaries.append(
                self._summarize_group("product", dim_val, target_model, items)
            )

        # 3. Pairwise comparison against baseline
        comparison_rows, exact_wape_improvement = self._build_baseline_comparison(
            overall_items, baseline_items, baseline_model=baseline_model
        )

        exact_cohort_bias: dict[tuple[str, str], float | None] = {}
        for dimension_name, groups in (
            ("category", category_groups),
            ("demand_pattern", pattern_groups),
        ):
            for dimension_value, items in groups.items():
                exact_cohort_bias[(dimension_name, str(dimension_value))] = (
                    self._exact_relative_bias(items)
                )

        report = MultiLevelEvaluationReport(
            total_products_evaluated=total_unique_products,
            overall_pooled=[overall_summary],
            by_horizon=horizon_summaries,
            by_category=category_summaries,
            by_demand_pattern=pattern_summaries,
            by_product=product_summaries,
            comparison_vs_baseline=comparison_rows,
        )
        report._bind_acceptance_precision(
            wape_improvement_pct=exact_wape_improvement,
            overall_relative_bias_pct=self._exact_relative_bias(overall_items),
            cohort_relative_bias_pct=exact_cohort_bias,
        )
        return report

    @staticmethod
    def _exact_relative_bias(items: list[dict[str, Any]]) -> float | None:
        """Return unrounded pooled relative bias for in-process gate decisions."""
        valid_items = [
            item for item in items
            if item["evaluated_obs"] > 0 and item["absolute_error_sum"] is not None
        ]
        if not valid_items:
            return None
        actual = _checked_fsum(
            [item["actual_demand_sum"] for item in valid_items],
            "acceptance actual demand",
        )
        predicted = _checked_fsum(
            [item["predicted_demand_sum"] for item in valid_items],
            "acceptance predicted demand",
        )
        if actual <= 0.0:
            return None
        bias = ((predicted - actual) / actual) * 100.0
        if not math.isfinite(bias):
            raise ValueError("acceptance relative bias is non-finite.")
        return bias

    def _extract_evaluation_items(self, model_spec: str) -> list[dict[str, Any]]:
        """Extract flat evaluation items from backtest results."""
        items: list[dict[str, Any]] = []

        for res in self.results:
            meta = self.product_metadata.get(res.product_key, {})
            cat = meta.get("category", "general")
            pat = meta.get("demand_pattern", "standard")

            # Resolve model name
            if model_spec == "selected":
                model_name = res.selected_model or res.fallback_model or "selected"
                is_selected = res.selection_status == "selected" and res.selected_model == model_name
            else:
                model_name = model_spec
                is_selected = res.selection_status == "selected" and res.selected_model == model_spec

            is_eligible = (
                res.qualification_summary.is_seasonally_eligible
                if res.qualification_summary
                else True
            )
            is_fallback = (
                res.selection_status != "selected"
                and bool(res.fallback_model)
                and res.fallback_model == model_name
            )
            is_insufficient = (res.selection_status == "insufficient_evidence")

            holdout_fold = res.holdout_results.get(model_name)
            is_attempted = holdout_fold is not None
            is_failed = bool(holdout_fold and holdout_fold.evaluation_status == "failed")
            is_successful = bool(holdout_fold and holdout_fold.evaluation_status == "evaluated")
            censored_count = holdout_fold.censored_observations_count if holdout_fold else 0
            excluded_count = holdout_fold.excluded_observations_count if holdout_fold else 0
            candidate_unscored_count = holdout_fold.candidate_unscored_observations_count if holdout_fold else 0
            evaluated_obs = holdout_fold.evaluated_observations if holdout_fold else 0
            total_obs = holdout_fold.total_horizon_observations if holdout_fold else 0
            exact_errors_available = bool(
                holdout_fold
                and holdout_fold.evaluation_status == "evaluated"
                and holdout_fold.absolute_error_sum is not None
                and holdout_fold.squared_error_sum is not None
                and math.isfinite(holdout_fold.absolute_error_sum)
                and math.isfinite(holdout_fold.squared_error_sum)
                and holdout_fold.absolute_error_sum >= 0
                and holdout_fold.squared_error_sum >= 0
                and evaluated_obs > 0
                and total_obs == evaluated_obs + censored_count + excluded_count + candidate_unscored_count
            )
            evaluation_population, population_error = _evaluation_population(holdout_fold)
            accuracy_total_obs = total_obs if holdout_fold and population_error is None else 0
            accuracy_censored_count = censored_count if accuracy_total_obs else 0
            accuracy_excluded_count = excluded_count if accuracy_total_obs else 0
            accuracy_candidate_unscored_count = candidate_unscored_count if accuracy_total_obs else 0

            items.append({
                "product_key": res.product_key,
                "horizon_days": res.horizon_days,
                "category": cat,
                "demand_pattern": pat,
                "model_name": model_name,
                "is_selected": is_selected,
                "is_fallback": is_fallback,
                "is_eligible": is_eligible,
                "is_insufficient": is_insufficient,
                "is_attempted": is_attempted,
                "is_failed": is_failed,
                "is_successful": is_successful,
                "is_inconclusive": bool(
                    holdout_fold
                    and holdout_fold.evaluation_status == "insufficient_observations"
                ),
                "actual_demand_sum": holdout_fold.actual_demand_sum if holdout_fold else 0.0,
                "predicted_demand_sum": holdout_fold.predicted_demand_sum if holdout_fold else 0.0,
                "absolute_error_sum": holdout_fold.absolute_error_sum if exact_errors_available else None,
                "squared_error_sum": holdout_fold.squared_error_sum if exact_errors_available else None,
                "mae": holdout_fold.mae if holdout_fold else None,
                "rmse": holdout_fold.rmse if holdout_fold else None,
                "wape": holdout_fold.wape if holdout_fold else None,
                "censored_count": accuracy_censored_count,
                "excluded_count": accuracy_excluded_count,
                "candidate_unscored_count": accuracy_candidate_unscored_count,
                "evaluated_obs": evaluated_obs if exact_errors_available else 0,
                "total_obs": accuracy_total_obs,
                "validation_start_date": holdout_fold.validation_start_date if holdout_fold else None,
                "validation_end_date": holdout_fold.validation_end_date if holdout_fold else None,
                "evaluation_population": evaluation_population,
                "evaluation_population_error": population_error,
            })

        return items

    def _summarize_group(
        self,
        dimension_name: str,
        dimension_value: str,
        model_name: str,
        items: list[dict[str, Any]],
        horizon_days: int | None = None,
    ) -> LevelEvaluationSummary:
        """Compute aggregate accuracy and operational stats for a group of items."""
        if not items:
            return LevelEvaluationSummary(
                dimension_name=dimension_name,
                dimension_value=dimension_value,
                model_name=model_name,
                horizon_days=horizon_days,
            )

        unique_pkeys = {it["product_key"] for it in items}
        product_count = len(unique_pkeys)

        # Operational metrics
        attempts = sum(1 for it in items if it["is_attempted"])
        failures = sum(1 for it in items if it["is_failed"])
        successes = sum(1 for it in items if it["is_successful"])
        eligible = sum(1 for it in items if it["is_eligible"])
        ineligible = product_count - eligible
        champions = sum(1 for it in items if it["is_selected"])
        fallbacks = sum(1 for it in items if it["is_fallback"])
        insufficient = sum(1 for it in items if it["is_insufficient"])

        success_rate = round((successes / attempts) * 100.0, 2) if attempts > 0 else 0.0
        failure_rate = round((failures / attempts) * 100.0, 2) if attempts > 0 else 0.0
        eligibility_rate = round((eligible / product_count) * 100.0, 2) if product_count > 0 else 0.0
        champ_rate = round((champions / product_count) * 100.0, 2) if product_count > 0 else 0.0
        fallback_rate = round((fallbacks / product_count) * 100.0, 2) if product_count > 0 else 0.0
        insufficient_rate = round((insufficient / product_count) * 100.0, 2) if product_count > 0 else 0.0

        op_block = OperationalMetricBlock(
            total_evaluation_attempts=attempts,
            successful_runs=successes,
            failed_runs=failures,
            success_rate_pct=success_rate,
            failure_rate_pct=failure_rate,
            eligible_count=eligible,
            ineligible_count=ineligible,
            eligibility_rate_pct=eligibility_rate,
            champion_selected_count=champions,
            champion_selection_rate_pct=champ_rate,
            fallback_selected_count=fallbacks,
            fallback_selection_rate_pct=fallback_rate,
            insufficient_evidence_count=insufficient,
            insufficient_evidence_rate_pct=insufficient_rate,
        )

        # Accuracy metrics pooled across all valid items
        valid_items = [
            it for it in items
            if it["evaluated_obs"] > 0 and it["absolute_error_sum"] is not None
        ]
        evaluated_product_count = len({it["product_key"] for it in valid_items})
        total_obs = sum(it["total_obs"] for it in items)
        evaluated_obs = sum(it["evaluated_obs"] for it in valid_items)
        censored_obs = sum(it["censored_count"] for it in items)
        excluded_obs = sum(it.get("excluded_count", 0) for it in items)
        candidate_unscored_obs = sum(it.get("candidate_unscored_count", 0) for it in items)
        censoring_pct = round((censored_obs / total_obs) * 100.0, 2) if total_obs > 0 else 0.0

        if evaluated_obs == 0:
            acc_block = AggregateMetricBlock(
                total_observations=total_obs,
                evaluated_observations=0,
                censored_observations_count=censored_obs,
                excluded_observations_count=excluded_obs,
                candidate_unscored_observations_count=candidate_unscored_obs,
                censoring_percentage=censoring_pct,
            )
        else:
            total_actual = _checked_fsum([it["actual_demand_sum"] for it in valid_items], "pooled actual demand")
            total_pred = _checked_fsum([it["predicted_demand_sum"] for it in valid_items], "pooled predicted demand")
            # Reconstruct error totals from available fold metrics
            total_abs_err = _checked_fsum([it["absolute_error_sum"] for it in valid_items], "pooled absolute error")
            total_sq_err = _checked_fsum([it["squared_error_sum"] for it in valid_items], "pooled squared error")
            signed_bias = total_pred - total_actual
            abs_bias = abs(signed_bias)

            mae = total_abs_err / evaluated_obs
            rmse = math.sqrt(total_sq_err / evaluated_obs)
            pooled_wape = (total_abs_err / total_actual * 100.0) if total_actual > 0 else None
            rel_bias = (signed_bias / total_actual * 100.0) if total_actual > 0 else None
            if any(value is not None and not math.isfinite(value) for value in (mae, rmse, pooled_wape, rel_bias)):
                raise ValueError("pooled metric calculation produced a non-finite result.")

            acc_block = AggregateMetricBlock(
                total_observations=total_obs,
                evaluated_observations=evaluated_obs,
                censored_observations_count=censored_obs,
                excluded_observations_count=excluded_obs,
                candidate_unscored_observations_count=candidate_unscored_obs,
                censoring_percentage=censoring_pct,
                total_actual_demand=round(total_actual, 4),
                total_predicted_demand=round(total_pred, 4),
                total_absolute_error=round(total_abs_err, 4),
                total_squared_error=round(total_sq_err, 4),
                mae=round(mae, 4),
                rmse=round(rmse, 4),
                pooled_wape=round(pooled_wape, 2) if pooled_wape is not None else None,
                signed_bias=round(signed_bias, 4),
                absolute_bias=round(abs_bias, 4),
                relative_bias_pct=round(rel_bias, 2) if rel_bias is not None else None,
            )

        return LevelEvaluationSummary(
            dimension_name=dimension_name,
            dimension_value=dimension_value,
            model_name=model_name,
            horizon_days=horizon_days,
            product_count=product_count,
            evaluated_product_count=evaluated_product_count,
            accuracy=acc_block,
            operational=op_block,
        )

    def _build_baseline_comparison(
        self,
        target_items: list[dict[str, Any]],
        baseline_items: list[dict[str, Any]],
        *,
        baseline_model: str,
    ) -> tuple[list[dict[str, Any]], float | None]:
        """Compare candidate and baseline only on verified paired holdout populations."""
        target_by_product = {it["product_key"]: it for it in target_items}
        baseline_by_product = {it["product_key"]: it for it in baseline_items}
        paired: list[tuple[dict[str, Any], dict[str, Any]]] = []
        excluded: dict[str, int] = {}
        pair_exclusion_by_product: dict[str, str] = {}
        for product_key in sorted(set(target_by_product) | set(baseline_by_product)):
            target = target_by_product.get(product_key)
            baseline = baseline_by_product.get(product_key)
            reason = None
            if target is None or baseline is None:
                reason = "missing_model_record"
            elif not target["is_attempted"] or not baseline["is_attempted"]:
                reason = "evaluation_not_attempted"
            elif target["is_failed"] or baseline["is_failed"]:
                reason = "evaluation_failed"
            elif target["evaluated_obs"] <= 0 or baseline["evaluated_obs"] <= 0:
                reason = "zero_or_unavailable_evaluated_observations"
            elif target["absolute_error_sum"] is None or baseline["absolute_error_sum"] is None:
                reason = "exact_error_totals_unavailable"
            elif (
                target["horizon_days"] != baseline["horizon_days"]
                or target["validation_start_date"] != baseline["validation_start_date"]
                or target["validation_end_date"] != baseline["validation_end_date"]
            ):
                reason = "incompatible_holdout_period_or_horizon"
            elif target["evaluation_population"] is None or baseline["evaluation_population"] is None:
                reason = (
                    target["evaluation_population_error"]
                    or baseline["evaluation_population_error"]
                    or "actual_population_details_unavailable"
                )
            elif len(target["evaluation_population"]) != len(baseline["evaluation_population"]):
                reason = "different_actual_demand_population"
            elif any(
                target_date != baseline_date
                or target_actual != baseline_actual
                or target_censored != baseline_censored
                for (target_date, target_actual, target_censored), (baseline_date, baseline_actual, baseline_censored)
                in zip(target["evaluation_population"], baseline["evaluation_population"])
            ):
                reason = "different_actual_or_censoring_population"
            elif target["evaluated_obs"] != baseline["evaluated_obs"]:
                reason = "different_evaluated_observation_count"
            if reason:
                excluded[reason] = excluded.get(reason, 0) + 1
                pair_exclusion_by_product[product_key] = reason
            else:
                paired.append((target, baseline))

        target_actual = _checked_fsum([t["actual_demand_sum"] for t, _ in paired], "paired target actual demand")
        baseline_actual = _checked_fsum([b["actual_demand_sum"] for _, b in paired], "paired baseline actual demand")
        target_abs_err = _checked_fsum([t["absolute_error_sum"] for t, _ in paired], "paired target absolute error")
        baseline_abs_err = _checked_fsum([b["absolute_error_sum"] for _, b in paired], "paired baseline absolute error")
        target_wape = (target_abs_err / target_actual * 100.0) if target_actual > 0 else None
        base_wape = (baseline_abs_err / baseline_actual * 100.0) if baseline_actual > 0 else None
        if any(value is not None and not math.isfinite(value) for value in (target_wape, base_wape)):
            raise ValueError("paired comparison produced a non-finite WAPE.")

        # Preserve exact, paired cohort totals for acceptance gates. The public
        # accuracy summaries above are rounded for display and cannot support
        # cohort regression decisions without losing threshold precision.
        cohort_wape_comparisons: list[dict[str, Any]] = []
        cohort_dimensions = ("category", "demand_pattern", "horizon_days")
        target_by_product = {it["product_key"]: it for it in target_items}
        baseline_by_product = {it["product_key"]: it for it in baseline_items}
        paired_by_product = {t["product_key"]: (t, b) for t, b in paired}
        for dimension in cohort_dimensions:
            cohort_products: dict[Any, set[str]] = defaultdict(set)
            for product_key in sorted(set(target_by_product) | set(baseline_by_product)):
                item = target_by_product.get(product_key) or baseline_by_product[product_key]
                cohort_products[item[dimension]].add(product_key)
            for dimension_value, product_keys in sorted(cohort_products.items(), key=lambda item: str(item[0])):
                cohort_pairs = [
                    paired_by_product[key]
                    for key in sorted(product_keys)
                    if key in paired_by_product
                ]
                cohort_exclusions: dict[str, int] = {}
                for key in sorted(product_keys):
                    reason = pair_exclusion_by_product.get(key)
                    if reason:
                        cohort_exclusions[reason] = cohort_exclusions.get(reason, 0) + 1
                cohort_target_actual = _checked_fsum(
                    [t["actual_demand_sum"] for t, _ in cohort_pairs], "cohort target actual demand"
                )
                cohort_baseline_actual = _checked_fsum(
                    [b["actual_demand_sum"] for _, b in cohort_pairs], "cohort baseline actual demand"
                )
                cohort_target_error = _checked_fsum(
                    [t["absolute_error_sum"] for t, _ in cohort_pairs], "cohort target absolute error"
                )
                cohort_baseline_error = _checked_fsum(
                    [b["absolute_error_sum"] for _, b in cohort_pairs], "cohort baseline absolute error"
                )
                candidate_cohort_wape = (
                    cohort_target_error / cohort_target_actual * 100.0
                    if cohort_target_actual > 0 else None
                )
                baseline_cohort_wape = (
                    cohort_baseline_error / cohort_baseline_actual * 100.0
                    if cohort_baseline_actual > 0 else None
                )
                cohort_wape_comparisons.append({
                    "dimension_name": dimension,
                    "dimension_value": dimension_value,
                    "product_count": len(product_keys),
                    "included_paired_products": len(cohort_pairs),
                    "excluded_paired_products": len(product_keys) - len(cohort_pairs),
                    "exclusion_reasons": cohort_exclusions,
                    "baseline_pooled_wape": baseline_cohort_wape,
                    "target_pooled_wape": candidate_cohort_wape,
                })

        wape_improvement = None
        if base_wape is not None and target_wape is not None and base_wape > 0:
            wape_improvement = ((base_wape - target_wape) / base_wape) * 100.0
            if not math.isfinite(wape_improvement):
                raise ValueError("paired WAPE improvement is non-finite.")

        return [
            {
                "baseline_model": baseline_model,
                "baseline_pooled_wape": round(base_wape, 2) if base_wape is not None else None,
                "target_pooled_wape": round(target_wape, 2) if target_wape is not None else None,
                "wape_improvement_pct": round(wape_improvement, 2) if wape_improvement is not None else None,
                "included_paired_products": len(paired),
                "excluded_paired_products": sum(excluded.values()),
                "exclusion_reasons": excluded,
                "cohort_wape_comparisons": cohort_wape_comparisons,
            }
        ], wape_improvement
