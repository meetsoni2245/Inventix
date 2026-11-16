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
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.services.dataset_preparation.qualification import ProductQualificationSummary
from benchmarks.retail_backtest_engine import HoldoutFoldResult, ProductBacktestResult


class AggregateMetricBlock(BaseModel):
    """Statistical forecast accuracy metrics for an aggregated cohort or level."""

    model_config = ConfigDict(extra="forbid")

    total_observations: int = 0
    evaluated_observations: int = 0
    censored_observations_count: int = 0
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
    product_count: int = 0
    accuracy: AggregateMetricBlock = Field(default_factory=AggregateMetricBlock)
    operational: OperationalMetricBlock = Field(default_factory=OperationalMetricBlock)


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

    evaluated_n = len(actuals)
    total_n = evaluated_n + censored_count
    censoring_pct = round((censored_count / total_n) * 100.0, 2) if total_n > 0 else 0.0

    if evaluated_n == 0:
        return AggregateMetricBlock(
            total_observations=total_n,
            evaluated_observations=0,
            censored_observations_count=censored_count,
            censoring_percentage=censoring_pct,
        )

    abs_errors = [abs(p - a) for a, p in zip(actuals, predictions)]
    sq_errors = [(p - a) ** 2 for a, p in zip(actuals, predictions)]
    total_abs_err = sum(abs_errors)
    total_sq_err = sum(sq_errors)
    actual_sum = sum(actuals)
    pred_sum = sum(predictions)
    signed_bias = pred_sum - actual_sum
    abs_bias = abs(signed_bias)

    mae = total_abs_err / evaluated_n
    rmse = math.sqrt(total_sq_err / evaluated_n)

    # Pooled WAPE: Undefined if total actual demand is zero
    pooled_wape = (total_abs_err / actual_sum * 100.0) if actual_sum > 0 else None
    rel_bias = (signed_bias / actual_sum * 100.0) if actual_sum > 0 else None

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
        comparison_rows = self._build_baseline_comparison(overall_items, baseline_items)

        return MultiLevelEvaluationReport(
            total_products_evaluated=total_unique_products,
            overall_pooled=[overall_summary],
            by_horizon=horizon_summaries,
            by_category=category_summaries,
            by_demand_pattern=pattern_summaries,
            by_product=product_summaries,
            comparison_vs_baseline=comparison_rows,
        )

    def _extract_evaluation_items(self, model_spec: str) -> list[dict[str, Any]]:
        """Extract flat evaluation items from backtest results."""
        items: list[dict[str, Any]] = []

        for res in self.results:
            meta = self.product_metadata.get(res.product_key, {})
            cat = meta.get("category", "general")
            pat = meta.get("demand_pattern", "standard")

            # Resolve model name
            if model_spec == "selected":
                model_name = res.selected_model or res.fallback_model or "moving_average"
                is_selected = True
            else:
                model_name = model_spec
                is_selected = (res.selected_model == model_spec)

            is_eligible = (
                res.qualification_summary.is_seasonally_eligible
                if res.qualification_summary
                else True
            )
            is_fallback = (res.fallback_model == model_name)
            is_insufficient = (res.selection_status == "insufficient_evidence")

            holdout_fold = res.holdout_results.get(model_name)
            is_attempted = True
            is_failed = False
            actuals: list[float] = []
            predictions: list[float] = []
            censored_count = 0

            if holdout_fold:
                is_failed = (holdout_fold.evaluation_status == "failed")
                censored_count = holdout_fold.censored_observations_count
                if holdout_fold.predictions and holdout_fold.evaluation_status == "evaluated":
                    # Extract paired predictions from holdout result
                    for p in holdout_fold.predictions:
                        actuals.append(float(p.get("actual", 0.0) if "actual" in p else holdout_fold.actual_demand_sum / max(1, holdout_fold.evaluated_observations)))
                        predictions.append(float(p.get("predictedQuantityFloat", 0.0)))
            else:
                is_failed = True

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
                "actual_demand_sum": holdout_fold.actual_demand_sum if holdout_fold else 0.0,
                "predicted_demand_sum": holdout_fold.predicted_demand_sum if holdout_fold else 0.0,
                "mae": holdout_fold.mae if holdout_fold else None,
                "rmse": holdout_fold.rmse if holdout_fold else None,
                "wape": holdout_fold.wape if holdout_fold else None,
                "censored_count": censored_count,
                "evaluated_obs": holdout_fold.evaluated_observations if holdout_fold else 0,
                "total_obs": holdout_fold.total_horizon_observations if holdout_fold else res.horizon_days,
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
        attempts = len(items)
        failures = sum(1 for it in items if it["is_failed"])
        successes = attempts - failures
        eligible = sum(1 for it in items if it["is_eligible"])
        ineligible = attempts - eligible
        champions = sum(1 for it in items if it["is_selected"])
        fallbacks = sum(1 for it in items if it["is_fallback"])
        insufficient = sum(1 for it in items if it["is_insufficient"])

        success_rate = round((successes / attempts) * 100.0, 2) if attempts > 0 else 0.0
        failure_rate = round((failures / attempts) * 100.0, 2) if attempts > 0 else 0.0
        eligibility_rate = round((eligible / attempts) * 100.0, 2) if attempts > 0 else 0.0
        champ_rate = round((champions / attempts) * 100.0, 2) if attempts > 0 else 0.0
        fallback_rate = round((fallbacks / attempts) * 100.0, 2) if attempts > 0 else 0.0
        insufficient_rate = round((insufficient / attempts) * 100.0, 2) if attempts > 0 else 0.0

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
        valid_items = [it for it in items if not it["is_failed"] and it["evaluated_obs"] > 0]
        total_obs = sum(it["total_obs"] for it in items)
        evaluated_obs = sum(it["evaluated_obs"] for it in valid_items)
        censored_obs = sum(it["censored_count"] for it in items)
        censoring_pct = round((censored_obs / total_obs) * 100.0, 2) if total_obs > 0 else 0.0

        if evaluated_obs == 0:
            acc_block = AggregateMetricBlock(
                total_observations=total_obs,
                evaluated_observations=0,
                censored_observations_count=censored_obs,
                censoring_percentage=censoring_pct,
            )
        else:
            total_actual = sum(it["actual_demand_sum"] for it in valid_items)
            total_pred = sum(it["predicted_demand_sum"] for it in valid_items)
            # Reconstruct error totals from available fold metrics
            total_abs_err = sum(
                (it["mae"] or 0.0) * it["evaluated_obs"] for it in valid_items
            )
            total_sq_err = sum(
                ((it["rmse"] or 0.0) ** 2) * it["evaluated_obs"] for it in valid_items
            )
            signed_bias = total_pred - total_actual
            abs_bias = abs(signed_bias)

            mae = total_abs_err / evaluated_obs
            rmse = math.sqrt(total_sq_err / evaluated_obs)
            pooled_wape = (total_abs_err / total_actual * 100.0) if total_actual > 0 else None
            rel_bias = (signed_bias / total_actual * 100.0) if total_actual > 0 else None

            acc_block = AggregateMetricBlock(
                total_observations=total_obs,
                evaluated_observations=evaluated_obs,
                censored_observations_count=censored_obs,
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
            accuracy=acc_block,
            operational=op_block,
        )

    def _build_baseline_comparison(
        self,
        target_items: list[dict[str, Any]],
        baseline_items: list[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        """Build comparative metric differentials vs Moving Average baseline."""
        target_valid = [it for it in target_items if not it["is_failed"] and it["evaluated_obs"] > 0]
        base_valid = [it for it in baseline_items if not it["is_failed"] and it["evaluated_obs"] > 0]

        target_actual = sum(it["actual_demand_sum"] for it in target_valid)
        target_abs_err = sum((it["mae"] or 0.0) * it["evaluated_obs"] for it in target_valid)
        target_wape = (target_abs_err / target_actual * 100.0) if target_actual > 0 else None

        base_actual = sum(it["actual_demand_sum"] for it in base_valid)
        base_abs_err = sum((it["mae"] or 0.0) * it["evaluated_obs"] for it in base_valid)
        base_wape = (base_abs_err / base_actual * 100.0) if base_actual > 0 else None

        wape_improvement = None
        if base_wape is not None and target_wape is not None and base_wape > 0:
            wape_improvement = round(((base_wape - target_wape) / base_wape) * 100.0, 2)

        return [
            {
                "baseline_model": "moving_average",
                "baseline_pooled_wape": round(base_wape, 2) if base_wape is not None else None,
                "target_pooled_wape": round(target_wape, 2) if target_wape is not None else None,
                "wape_improvement_pct": wape_improvement,
            }
        ]
