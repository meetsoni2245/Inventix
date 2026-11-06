"""Leakage-free walk-forward quality validation on deterministic synthetic retail patterns."""

from __future__ import annotations

import argparse
import csv
import json
import math
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

from benchmarks.retail_data import PATTERNS, make_series
from app.services.forecasting.evaluation import evaluate_models_walk_forward
from app.services.forecasting.selector import select_champion

MODELS = (
    "moving_average", "seasonal_naive", "simple_exponential_smoothing", "holt_linear", "random_forest"
)
OUTPUT_DIR = Path(__file__).resolve().parent / "results"


def evaluate(patterns=PATTERNS, horizons=(1, 7, 14), history_days=180, repeats=1):
    rows = []
    for pattern_index, pattern in enumerate(patterns):
        for horizon in horizons:
            for repeat in range(repeats):
                series = make_series(
                    pattern_index, history_days, seed=7308 + repeat,
                    pattern=pattern,
                )
                series = series.model_copy(update={"productId": f"synthetic-{pattern}-{repeat:03d}"})
                result = evaluate_models_walk_forward(
                    series,
                    candidate_models=MODELS,
                    eval_horizon_days=horizon,
                    num_folds=3,
                    min_train_days=7,
                    window_days=7,
                    missing_date_policy="impute_zero",
                )
                selection = select_champion(result, min_successful_folds=2)
                for model_name in MODELS:
                    candidate = result.models[model_name]
                    count = candidate.evaluatedObservations
                    mae = candidate.mae
                    rmse = candidate.rmse
                    wape = candidate.wape
                    bias = (
                        (candidate.predictedDemandSum - candidate.actualDemandSum) / count
                        if count > 0 else None
                    )
                    rows.append({
                        "pattern": pattern,
                        "product_id": series.productId,
                        "repeat": repeat,
                        "history_days": history_days,
                        "horizon_days": horizon,
                        "model": model_name,
                        "candidate_status": candidate.status,
                        "fold_count": candidate.foldCount,
                        "evaluated_observations": count,
                        "mae": mae,
                        "rmse": rmse,
                        "wape": wape,
                        "bias": bias,
                        "mape": None,
                        "mape_note": "Undefined when any evaluated actual is zero; omitted by policy.",
                        "absolute_error_sum": candidate.absoluteErrorSum,
                        "squared_error_sum": candidate.squaredErrorSum,
                        "actual_demand_sum": candidate.actualDemandSum,
                        "predicted_demand_sum": candidate.predictedDemandSum,
                        "selection_status": selection.status,
                        "selected_model": selection.selected_model,
                        "baseline_mae": result.models["moving_average"].mae,
                        "baseline_wape": result.models["moving_average"].wape,
                        "walk_forward_windows": result.evaluationWindows,
                        "selection_explanation": selection.explanation,
                    })
    return rows


def summarize(rows):
    grouped = defaultdict(list)
    for row in rows:
        grouped[(row["pattern"], row["horizon_days"], row["model"])].append(row)
    summaries = []
    for (pattern, horizon, model), products in sorted(grouped.items()):
        valid = [row for row in products if row["candidate_status"] == "evaluated"]
        observations = sum(row["evaluated_observations"] for row in valid)
        abs_error = sum(row["absolute_error_sum"] or 0.0 for row in valid)
        squared_error = sum(row["squared_error_sum"] or 0.0 for row in valid)
        actual_sum = sum(row["actual_demand_sum"] for row in valid)
        bias_sum = sum(row["predicted_demand_sum"] - row["actual_demand_sum"] for row in valid)
        summaries.append({
            "pattern": pattern,
            "horizon_days": horizon,
            "model": model,
            "product_sample_count": len(products),
            "eligible_product_count": len(valid),
            "evaluated_observations": observations,
            "mae": abs_error / observations if observations else None,
            "rmse": math.sqrt(squared_error / observations) if observations else None,
            "wape": abs_error / actual_sum * 100 if actual_sum else None,
            "bias": bias_sum / observations if observations else None,
            "mape": None,
            "mape_note": "Undefined when any evaluated actual is zero; omitted by policy.",
            "selection_status_counts": _counts(row["selection_status"] for row in products),
            "selected_model_counts": _counts(row["selected_model"] or "none" for row in products),
        })
    return summaries


def _counts(values):
    result = {}
    for value in values:
        result[value] = result.get(value, 0) + 1
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--history-days", type=int, default=180)
    parser.add_argument("--horizons", default="1,7,14")
    parser.add_argument("--patterns", default=",".join(PATTERNS))
    parser.add_argument("--repeats", type=int, default=1)
    args = parser.parse_args()
    rows = evaluate(
        patterns=tuple(value for value in args.patterns.split(",") if value),
        horizons=tuple(int(value) for value in args.horizons.split(",") if value),
        history_days=args.history_days,
        repeats=args.repeats,
    )
    summaries = summarize(rows)
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    output = {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "data": "deterministic synthetic retail demand; no customer data",
        "method": "Three time-ordered walk-forward folds, min 7 training days; existing evaluator and selector; no shuffling.",
        "seed": 7308,
        "history_days": args.history_days,
        "horizons": [int(value) for value in args.horizons.split(",") if value],
        "per_product_results": rows,
        "aggregate_by_pattern_horizon_model": summaries,
    }
    OUTPUT_DIR.joinpath("forecast_quality.json").write_text(
        json.dumps(output, indent=2, allow_nan=False), encoding="utf-8"
    )
    with OUTPUT_DIR.joinpath("forecast_quality.csv").open("w", newline="", encoding="utf-8") as handle:
        fields = list(summaries[0]) if summaries else []
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        for row in summaries:
            writer.writerow({key: json.dumps(value, sort_keys=True) if isinstance(value, dict) else value
                             for key, value in row.items()})
    print(f"Products evaluated: {len(rows) // (len(MODELS) or 1)}")
    print(f"Wrote {OUTPUT_DIR / 'forecast_quality.json'}")


if __name__ == "__main__":
    main()
