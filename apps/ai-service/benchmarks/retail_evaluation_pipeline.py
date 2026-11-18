"""End-to-end, in-memory qualified retail evaluation orchestration.

The pipeline qualifies raw daily rows before backtesting, selects models using
the existing tuning-only selector, then evaluates the selected model on the
untouched holdout. Paired holdout rows feed the product bootstrap and acceptance
gates. No database or public API contract is involved.
"""

from __future__ import annotations

from dataclasses import dataclass
import argparse
import json
import math
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from benchmarks.retail_acceptance_gates import IntegratedAcceptanceGatesReport, evaluate_acceptance_gates
from benchmarks.retail_evaluation_aggregator import MultiLevelEvaluationEngine, MultiLevelEvaluationReport
from benchmarks.retail_qualified_backtest import QualificationSafeBacktestReport, run_qualified_retail_backtests
from benchmarks.retail_statistical_validation import (
    BootstrapConfidenceIntervalReport,
    ModelObservationDetail,
    PairedProductObservation,
    calculate_paired_product_bootstrap_ci,
)


@dataclass(frozen=True)
class RetailEvaluationPipelineResult:
    qualification_backtest: QualificationSafeBacktestReport
    aggregate_evaluation: MultiLevelEvaluationReport
    statistical_evaluation: BootstrapConfidenceIntervalReport
    acceptance_gates: IntegratedAcceptanceGatesReport
    evaluation_settings: Mapping[str, Any]


def _paired_holdout_evidence(
    products: Sequence[Any], *, baseline_model: str,
) -> list[PairedProductObservation]:
    """Build paired holdout evidence without intersecting or fabricating rows."""
    pairs: list[PairedProductObservation] = []
    for product in products:
        candidate_model = product.selected_model
        baseline = product.holdout_results.get(baseline_model)
        candidate = product.holdout_results.get(candidate_model) if candidate_model else None
        reason: str | None = None
        if not candidate_model or candidate_model == baseline_model:
            reason = "selected_candidate_is_not_distinct_from_baseline"
        elif baseline is None or candidate is None:
            reason = "missing_baseline_or_selected_holdout"
        elif baseline.evaluation_status != "evaluated" or candidate.evaluation_status != "evaluated":
            reason = "baseline_or_selected_holdout_not_evaluated"
        elif (
            baseline.absolute_error_sum is None or baseline.squared_error_sum is None
            or candidate.absolute_error_sum is None or candidate.squared_error_sum is None
        ):
            reason = "missing_exact_holdout_error_evidence"
        elif (
            baseline.validation_start_date != candidate.validation_start_date
            or baseline.validation_end_date != candidate.validation_end_date
        ):
            reason = "holdout_windows_do_not_match"

        if reason is not None:
            pairs.append(PairedProductObservation(
                product_key=product.product_key,
                baseline_actual_demand=0.0,
                baseline_abs_error=0.0,
                candidate_actual_demand=0.0,
                candidate_abs_error=0.0,
                evaluated_observations=0,
                is_valid_pair=False,
                exclusion_reason=reason,
            ))
            continue

        assert baseline is not None and candidate is not None
        base_rows = {
            row.get("date"): row for row in baseline.predictions
            if row.get("actual") is not None and row.get("predictedQuantityFloat") is not None
            and not row.get("is_censored") and not row.get("is_excluded")
            and not row.get("is_candidate_unscored")
        }
        candidate_rows = {
            row.get("date"): row for row in candidate.predictions
            if row.get("actual") is not None and row.get("predictedQuantityFloat") is not None
            and not row.get("is_censored") and not row.get("is_excluded")
            and not row.get("is_candidate_unscored")
        }
        if base_rows.keys() != candidate_rows.keys() or len(base_rows) != baseline.evaluated_observations or len(candidate_rows) != candidate.evaluated_observations:
            pairs.append(PairedProductObservation(
                product_key=product.product_key,
                baseline_actual_demand=0.0,
                baseline_abs_error=0.0,
                candidate_actual_demand=0.0,
                candidate_abs_error=0.0,
                evaluated_observations=0,
                is_valid_pair=False,
                exclusion_reason="baseline_and_candidate_holdout_observations_do_not_pair",
            ))
            continue

        details: list[ModelObservationDetail] = []
        valid = True
        for day in sorted(base_rows):
            base_row, candidate_row = base_rows[day], candidate_rows[day]
            try:
                base_actual = float(base_row["actual"])
                candidate_actual = float(candidate_row["actual"])
                base_prediction = float(base_row["predictedQuantityFloat"])
                candidate_prediction = float(candidate_row["predictedQuantityFloat"])
            except (TypeError, ValueError, OverflowError, KeyError):
                valid = False
                break
            if (
                not all(math.isfinite(value) and value >= 0 for value in (
                    base_actual, candidate_actual, base_prediction, candidate_prediction,
                ))
                or not math.isclose(base_actual, candidate_actual, rel_tol=0.0, abs_tol=1e-12)
            ):
                valid = False
                break
            details.append(ModelObservationDetail(
                business_date=day,
                actual_demand=base_actual,
                prediction=base_prediction,
            ))
        if not valid:
            pairs.append(PairedProductObservation(
                product_key=product.product_key,
                baseline_actual_demand=0.0,
                baseline_abs_error=0.0,
                candidate_actual_demand=0.0,
                candidate_abs_error=0.0,
                evaluated_observations=0,
                is_valid_pair=False,
                exclusion_reason="invalid_or_divergent_paired_holdout_values",
            ))
            continue

        candidate_details = [
            ModelObservationDetail(
                business_date=day,
                actual_demand=float(candidate_rows[day]["actual"]),
                prediction=float(candidate_rows[day]["predictedQuantityFloat"]),
            )
            for day in sorted(candidate_rows)
        ]
        pairs.append(PairedProductObservation(
            product_key=product.product_key,
            baseline_actual_demand=baseline.actual_demand_sum,
            baseline_abs_error=baseline.absolute_error_sum,
            candidate_actual_demand=candidate.actual_demand_sum,
            candidate_abs_error=candidate.absolute_error_sum,
            evaluated_observations=len(details),
            censored_observations=0,
            baseline_observation_details=details,
            candidate_observation_details=candidate_details,
        ))
    return pairs


def evaluate_qualified_retail_models(
    records: Sequence[Mapping[str, Any]],
    *,
    horizon: int = 7,
    holdout_days: int = 56,
    candidate_models: Sequence[str] = (
        "moving_average", "seasonal_naive", "simple_exponential_smoothing",
        "holt_linear", "random_forest",
    ),
    min_successful_folds: int = 2,
    baseline_model: str = "moving_average",
    bootstrap_replicates: int = 2000,
    bootstrap_seed: int = 7308,
    confidence_level: float = 0.95,
    min_paired_products: int = 5,
) -> RetailEvaluationPipelineResult:
    """Run qualification, tuning/holdout backtesting, paired bootstrap and gates."""
    backtest = run_qualified_retail_backtests(
        records,
        horizon=horizon,
        holdout_days=holdout_days,
        candidate_models=candidate_models,
        min_successful_folds=min_successful_folds,
    )
    engine = MultiLevelEvaluationEngine()
    for result in backtest.product_results:
        engine.add_result(result)
    aggregate = engine.evaluate_all_levels(target_model="selected", baseline_model=baseline_model)
    paired = _paired_holdout_evidence(backtest.product_results, baseline_model=baseline_model)
    statistical = calculate_paired_product_bootstrap_ci(
        paired,
        baseline_model_name=baseline_model,
        candidate_model_name="tuning_selected_model",
        num_replicates=bootstrap_replicates,
        seed=bootstrap_seed,
        confidence_level=confidence_level,
        min_products=min_paired_products,
    )
    gates = evaluate_acceptance_gates(
        evaluation_report=aggregate,
        statistical_report=statistical,
    )
    settings = {
        "horizon": horizon,
        "holdout_days": holdout_days,
        "candidate_models": tuple(candidate_models),
        "min_successful_folds": min_successful_folds,
        "baseline_model": baseline_model,
        "bootstrap_replicates": bootstrap_replicates,
        "bootstrap_seed": bootstrap_seed,
        "confidence_level": confidence_level,
        "min_paired_products": min_paired_products,
        "selection_evidence": "chronological tuning partition only",
        "statistical_evidence": "paired frozen holdout product totals",
    }
    return RetailEvaluationPipelineResult(backtest, aggregate, statistical, gates, settings)


__all__ = ["RetailEvaluationPipelineResult", "evaluate_qualified_retail_models"]


def main(argv: Sequence[str] | None = None) -> int:
    """Run the offline evaluation pipeline on an explicitly qualified JSON input."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, help="JSON file containing a list of raw daily evidence rows")
    parser.add_argument("--output", required=True, help="New JSON report path; existing files are never overwritten")
    parser.add_argument("--horizon", type=int, default=7)
    parser.add_argument("--holdout-days", type=int, default=56)
    parser.add_argument("--candidate-models", nargs="+", default=["moving_average", "seasonal_naive"])
    parser.add_argument("--bootstrap-replicates", type=int, default=2000)
    parser.add_argument("--bootstrap-seed", type=int, default=7308)
    parser.add_argument("--confidence-level", type=float, default=0.95)
    parser.add_argument("--min-paired-products", type=int, default=5)
    args = parser.parse_args(argv)
    input_path, output_path = Path(args.input), Path(args.output)
    with input_path.open("r", encoding="utf-8") as source:
        records = json.load(source)
    if not isinstance(records, list) or any(not isinstance(row, dict) for row in records):
        parser.error("input JSON must be a list of daily evidence objects")
    result = evaluate_qualified_retail_models(
        records,
        horizon=args.horizon,
        holdout_days=args.holdout_days,
        candidate_models=tuple(args.candidate_models),
        bootstrap_replicates=args.bootstrap_replicates,
        bootstrap_seed=args.bootstrap_seed,
        confidence_level=args.confidence_level,
        min_paired_products=args.min_paired_products,
    )
    report = {
        "evaluation_settings": dict(result.evaluation_settings),
        "qualification_backtest": result.qualification_backtest.model_dump(mode="json"),
        "aggregate_evaluation": result.aggregate_evaluation.model_dump(mode="json"),
        "statistical_evaluation": result.statistical_evaluation.model_dump(mode="json"),
        "acceptance_gates": result.acceptance_gates.model_dump(mode="json"),
    }
    serialized = json.dumps(report, indent=2, sort_keys=True, allow_nan=False)
    # Exclusive creation protects user artifacts and makes each evidence output immutable.
    with output_path.open("x", encoding="utf-8", newline="\n") as destination:
        destination.write(serialized)
        destination.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
