"""Metric functions shared by quality validation and their tests."""

from __future__ import annotations

import math
from collections.abc import Sequence


def forecast_metrics(actuals: Sequence[float], predictions: Sequence[float]) -> dict[str, float | None]:
    if len(actuals) != len(predictions):
        raise ValueError("actuals and predictions must have equal lengths")
    if not actuals:
        return {"mae": None, "rmse": None, "wape": None, "bias": None, "mape": None}
    pairs = [(float(actual), float(predicted)) for actual, predicted in zip(actuals, predictions)]
    if any(not math.isfinite(value) for pair in pairs for value in pair):
        raise ValueError("metric inputs must be finite")
    if any(actual < 0 for actual, _ in pairs):
        raise ValueError("actual demand must be nonnegative")
    if any(predicted < 0 for _, predicted in pairs):
        raise ValueError("predicted demand must be nonnegative")
    errors = [predicted - actual for actual, predicted in pairs]
    absolute_errors = [abs(error) for error in errors]
    actual_magnitude = sum(abs(actual) for actual, _ in pairs)
    mape = (
        sum(error / abs(actual) for error, (actual, _) in zip(absolute_errors, pairs))
        / len(pairs)
        * 100.0
        if all(abs(actual) > 0 for actual, _ in pairs)
        else None
    )
    return {
        "mae": sum(absolute_errors) / len(pairs),
        "rmse": math.sqrt(sum(error * error for error in errors) / len(pairs)),
        "wape": sum(absolute_errors) / actual_magnitude * 100.0 if actual_magnitude else None,
        "bias": sum(errors) / len(pairs),
        "mape": mape,
    }


def aggregate_fold_metrics(folds: Sequence[dict]) -> dict[str, float | None]:
    """Aggregate raw fold observations; never average percentages across folds."""
    actuals = [float(value) for fold in folds for value in fold["actuals"]]
    predictions = [float(value) for fold in folds for value in fold["predictions"]]
    return forecast_metrics(actuals, predictions)
