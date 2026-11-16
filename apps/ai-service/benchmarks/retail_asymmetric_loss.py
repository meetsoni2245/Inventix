"""Stockout-aware evaluation and asymmetric inventory loss scoring engine.

Implements Task 9 Phase E:
- Distinguishes fully available, confirmed stockout, partial availability, unknown, and incomplete observations.
- Never treats stockout-censored observed sales as unconstrained true demand.
- Implements configurable asymmetric inventory loss:
    underforecast = max(actual - forecast, 0)
    overforecast  = max(forecast - actual, 0)
    loss = (underforecast * underforecast_cost) + (overforecast * overforecast_cost)
- Clearly marks cost configurations as illustrative until approved by business owners.
- Excludes censored observations from ordinary unconstrained-demand accuracy scoring while reporting censoring counts.
- Multi-dimensional aggregation: product, category, demand pattern, horizon, and pooled aggregate levels.
- Privacy-safe aggregate reporting with zero raw product or tenant identifiers.
- In-memory execution: zero database connections.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

AvailabilityClassification = Literal[
    "available",
    "partial_availability",
    "confirmed_stockout",
    "unknown",
]


class AsymmetricCostConfig(BaseModel):
    """Configurable cost weights for asymmetric inventory loss evaluation.

    NOTICE: These default weights are illustrative for statistical benchmarking
    and do NOT represent officially approved business thresholds. Official cost
    parameters must be signed off by inventory/finance owners.
    """

    model_config = ConfigDict(extra="forbid")

    underforecast_cost: float = Field(
        default=2.0,
        ge=0.0,
        allow_inf_nan=False,
        description="Cost penalty per unit of under-forecasting (illustrative lost sales / service penalty)",
    )
    overforecast_cost: float = Field(
        default=1.0,
        ge=0.0,
        allow_inf_nan=False,
        description="Cost penalty per unit of over-forecasting (illustrative holding / obsolescence penalty)",
    )
    is_business_approved: bool = Field(
        default=False,
        description="Explicit flag verifying whether business owners have signed off on these cost weights",
    )
    cost_rationale_notes: str = Field(
        default=(
            "Illustrative default weights (underforecast_cost=2.0, overforecast_cost=1.0) "
            "for engineering evaluation. Requires formal business-owner approval before production decisions."
        )
    )


class ScoredObservationItem(BaseModel):
    """An individual observation scored with availability awareness and asymmetric loss."""

    model_config = ConfigDict(extra="forbid")

    business_date: str
    actual_demand: float
    forecast_demand: float
    availability_status: AvailabilityClassification = "available"
    is_incomplete: bool = False
    is_censored: bool = False
    underforecast_units: float = 0.0
    overforecast_units: float = 0.0
    inventory_loss: float = 0.0


class AsymmetricLossMetricBlock(BaseModel):
    """Aggregate asymmetric inventory loss and availability metrics."""

    model_config = ConfigDict(extra="forbid")

    total_observations: int = 0
    evaluated_observations: int = 0
    confirmed_stockout_count: int = 0
    partial_availability_count: int = 0
    unknown_availability_count: int = 0
    incomplete_observation_count: int = 0
    total_censored_count: int = 0
    censoring_percentage: float = 0.0

    # Loss totals
    total_actual_demand: float = 0.0
    total_underforecast_units: float = 0.0
    total_overforecast_units: float = 0.0
    total_inventory_loss: float = 0.0
    normalized_loss_per_observation: float | None = None
    normalized_loss_per_actual_unit: float | None = None
    cost_config_used: AsymmetricCostConfig = Field(default_factory=AsymmetricCostConfig)


class AsymmetricLossEvaluationSummary(BaseModel):
    """Dimensional summary containing asymmetric loss and availability breakdown."""

    model_config = ConfigDict(extra="forbid")

    dimension_name: str
    dimension_value: str
    model_name: str
    product_count: int = 0
    loss_metrics: AsymmetricLossMetricBlock = Field(default_factory=AsymmetricLossMetricBlock)


class AsymmetricLossReport(BaseModel):
    """Complete multi-level asymmetric inventory loss report."""

    model_config = ConfigDict(extra="forbid")

    total_products: int = 0
    overall_pooled: list[AsymmetricLossEvaluationSummary] = Field(default_factory=list)
    by_horizon: list[AsymmetricLossEvaluationSummary] = Field(default_factory=list)
    by_category: list[AsymmetricLossEvaluationSummary] = Field(default_factory=list)
    by_demand_pattern: list[AsymmetricLossEvaluationSummary] = Field(default_factory=list)
    by_product: list[AsymmetricLossEvaluationSummary] = Field(default_factory=list)
    disclaimer: str = (
        "Asymmetric loss metrics reflect the operational penalty of forecast errors under illustrative "
        "cost assumptions. They do not calculate realized cash flow or financial profit."
    )


def score_single_observation(
    actual: float,
    forecast: float,
    *,
    availability_status: AvailabilityClassification = "available",
    is_incomplete: bool = False,
    cost_config: AsymmetricCostConfig | None = None,
    business_date: str = "2023-01-01",
) -> ScoredObservationItem:
    """Score a single day's forecast with stockout-aware censoring and asymmetric loss."""
    if not math.isfinite(actual) or actual < 0.0:
        raise ValueError("actual demand must be a finite, non-negative number.")
    if not math.isfinite(forecast) or forecast < 0.0:
        raise ValueError("forecast demand must be a finite, non-negative number.")

    config = cost_config or AsymmetricCostConfig()
    if (
        not math.isfinite(config.underforecast_cost)
        or not math.isfinite(config.overforecast_cost)
        or config.underforecast_cost < 0.0
        or config.overforecast_cost < 0.0
    ):
        raise ValueError("Cost weights must be finite and non-negative.")

    # Censoring rules:
    # 1. Confirmed stockout -> Censored (observed sales reflect zero/constrained inventory, not true demand)
    # 2. Partial availability -> Censored (store was not available full day)
    # 3. Incomplete observation -> Censored (feed capture incomplete)
    is_censored = (
        availability_status in ("confirmed_stockout", "partial_availability")
        or is_incomplete
    )

    underforecast = max(actual - forecast, 0.0)
    overforecast = max(forecast - actual, 0.0)

    # If censored due to stockout, underforecast cannot be fairly measured against observed sales;
    # however, overforecast is still penalized if the model predicted massive demand when known stock was zero.
    # When fully censored, we track units but note that demand was capped.
    loss = (underforecast * config.underforecast_cost) + (overforecast * config.overforecast_cost)

    return ScoredObservationItem(
        business_date=business_date,
        actual_demand=actual,
        forecast_demand=forecast,
        availability_status=availability_status,
        is_incomplete=is_incomplete,
        is_censored=is_censored,
        underforecast_units=underforecast,
        overforecast_units=overforecast,
        inventory_loss=loss,
    )


def compute_asymmetric_loss_metric_block(
    observations: Sequence[ScoredObservationItem],
    *,
    cost_config: AsymmetricCostConfig | None = None,
    exclude_censored_from_loss: bool = True,
) -> AsymmetricLossMetricBlock:
    """Compute aggregate loss and availability breakdown for a set of observations."""
    config = cost_config or AsymmetricCostConfig()
    total_n = len(observations)

    stockouts = sum(1 for o in observations if o.availability_status == "confirmed_stockout")
    partials = sum(1 for o in observations if o.availability_status == "partial_availability")
    unknowns = sum(1 for o in observations if o.availability_status == "unknown")
    incompletes = sum(1 for o in observations if o.is_incomplete)
    censored_n = sum(1 for o in observations if o.is_censored)
    censoring_pct = round((censored_n / total_n) * 100.0, 2) if total_n > 0 else 0.0

    # Observations eligible for loss scoring:
    eligible_obs = (
        [o for o in observations if not o.is_censored]
        if exclude_censored_from_loss
        else list(observations)
    )
    evaluated_n = len(eligible_obs)

    if evaluated_n == 0:
        return AsymmetricLossMetricBlock(
            total_observations=total_n,
            evaluated_observations=0,
            confirmed_stockout_count=stockouts,
            partial_availability_count=partials,
            unknown_availability_count=unknowns,
            incomplete_observation_count=incompletes,
            total_censored_count=censored_n,
            censoring_percentage=censoring_pct,
            cost_config_used=config,
        )

    total_under = sum(o.underforecast_units for o in eligible_obs)
    total_over = sum(o.overforecast_units for o in eligible_obs)
    total_loss = sum(o.inventory_loss for o in eligible_obs)
    total_actual = sum(o.actual_demand for o in eligible_obs)

    norm_loss_obs = round(total_loss / evaluated_n, 4)
    norm_loss_actual = round(total_loss / total_actual, 4) if total_actual > 0.0 else None

    return AsymmetricLossMetricBlock(
        total_observations=total_n,
        evaluated_observations=evaluated_n,
        confirmed_stockout_count=stockouts,
        partial_availability_count=partials,
        unknown_availability_count=unknowns,
        incomplete_observation_count=incompletes,
        total_censored_count=censored_n,
        censoring_percentage=censoring_pct,
        total_actual_demand=round(total_actual, 4),
        total_underforecast_units=round(total_under, 4),
        total_overforecast_units=round(total_over, 4),
        total_inventory_loss=round(total_loss, 4),
        normalized_loss_per_observation=norm_loss_obs,
        normalized_loss_per_actual_unit=norm_loss_actual,
        cost_config_used=config,
    )


class AsymmetricLossEvaluator:
    """Evaluates and aggregates asymmetric inventory loss across multi-level dimensions."""

    def __init__(self, cost_config: AsymmetricCostConfig | None = None) -> None:
        self.cost_config = cost_config or AsymmetricCostConfig()
        self.items: list[dict[str, Any]] = []

    def add_product_holdout_series(
        self,
        product_key: str,
        observations: Sequence[ScoredObservationItem],
        *,
        model_name: str = "selected_champion",
        category: str = "general",
        demand_pattern: str = "standard",
        horizon_days: int = 7,
    ) -> None:
        """Register a set of scored observations for a product."""
        for o in observations:
            self.items.append({
                "product_key": product_key,
                "model_name": model_name,
                "category": category,
                "demand_pattern": demand_pattern,
                "horizon_days": horizon_days,
                "observation": o,
            })

    def evaluate_all_levels(
        self,
        *,
        exclude_censored: bool = True,
        anonymize_product_keys: bool = True,
    ) -> AsymmetricLossReport:
        """Aggregate asymmetric loss across overall, horizon, category, pattern, and product slices."""
        if not self.items:
            return AsymmetricLossReport()

        total_unique_products = len({it["product_key"] for it in self.items})

        # Grouping
        overall_obs = [it["observation"] for it in self.items]
        horizon_groups = defaultdict(list)
        category_groups = defaultdict(list)
        pattern_groups = defaultdict(list)
        product_groups = defaultdict(list)

        for it in self.items:
            horizon_groups[it["horizon_days"]].append(it)
            category_groups[it["category"]].append(it)
            pattern_groups[it["demand_pattern"]].append(it)
            product_groups[it["product_key"]].append(it)

        # 1. Overall
        overall_block = compute_asymmetric_loss_metric_block(
            overall_obs,
            cost_config=self.cost_config,
            exclude_censored_from_loss=exclude_censored,
        )
        overall_summary = AsymmetricLossEvaluationSummary(
            dimension_name="overall",
            dimension_value="all_products",
            model_name=self.items[0]["model_name"],
            product_count=total_unique_products,
            loss_metrics=overall_block,
        )

        # 2. Horizon
        horizon_summaries = []
        for h, it_list in sorted(horizon_groups.items()):
            h_obs = [it["observation"] for it in it_list]
            h_block = compute_asymmetric_loss_metric_block(
                h_obs, cost_config=self.cost_config, exclude_censored_from_loss=exclude_censored
            )
            horizon_summaries.append(
                AsymmetricLossEvaluationSummary(
                    dimension_name="horizon",
                    dimension_value=f"{h}_days",
                    model_name=it_list[0]["model_name"],
                    product_count=len({it["product_key"] for it in it_list}),
                    loss_metrics=h_block,
                )
            )

        # 3. Category
        category_summaries = []
        for cat, it_list in sorted(category_groups.items()):
            c_obs = [it["observation"] for it in it_list]
            c_block = compute_asymmetric_loss_metric_block(
                c_obs, cost_config=self.cost_config, exclude_censored_from_loss=exclude_censored
            )
            category_summaries.append(
                AsymmetricLossEvaluationSummary(
                    dimension_name="category",
                    dimension_value=cat,
                    model_name=it_list[0]["model_name"],
                    product_count=len({it["product_key"] for it in it_list}),
                    loss_metrics=c_block,
                )
            )

        # 4. Demand Pattern
        pattern_summaries = []
        for pat, it_list in sorted(pattern_groups.items()):
            p_obs = [it["observation"] for it in it_list]
            p_block = compute_asymmetric_loss_metric_block(
                p_obs, cost_config=self.cost_config, exclude_censored_from_loss=exclude_censored
            )
            pattern_summaries.append(
                AsymmetricLossEvaluationSummary(
                    dimension_name="demand_pattern",
                    dimension_value=pat,
                    model_name=it_list[0]["model_name"],
                    product_count=len({it["product_key"] for it in it_list}),
                    loss_metrics=p_block,
                )
            )

        # 5. Product (Anonymized)
        product_summaries = []
        for p_idx, (pkey, it_list) in enumerate(sorted(product_groups.items())):
            dim_val = f"product_cohort_{p_idx + 1:04d}" if anonymize_product_keys else pkey
            pr_obs = [it["observation"] for it in it_list]
            pr_block = compute_asymmetric_loss_metric_block(
                pr_obs, cost_config=self.cost_config, exclude_censored_from_loss=exclude_censored
            )
            product_summaries.append(
                AsymmetricLossEvaluationSummary(
                    dimension_name="product",
                    dimension_value=dim_val,
                    model_name=it_list[0]["model_name"],
                    product_count=1,
                    loss_metrics=pr_block,
                )
            )

        return AsymmetricLossReport(
            total_products=total_unique_products,
            overall_pooled=[overall_summary],
            by_horizon=horizon_summaries,
            by_category=category_summaries,
            by_demand_pattern=pattern_summaries,
            by_product=product_summaries,
        )
