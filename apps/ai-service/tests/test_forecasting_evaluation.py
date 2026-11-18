"""Tests for Walk-Forward Evaluation Engine (Task 6 Stage 4)."""

from __future__ import annotations

import copy
import math
import numpy as np
import pandas as pd
import pytest

from app.schemas.dataset import DemandObservation, ProductDemandSeries
from app.schemas.stockout import StockoutPeriod
from app.services.forecasting.evaluation import (
    CandidateModelEvaluation,
    FoldEvaluationMetrics,
    WalkForwardEvaluationResult,
    compute_evaluation_metrics,
    compute_mae,
    compute_rmse,
    compute_wape,
    evaluate_models_walk_forward,
)
from app.services.forecasting.features import build_time_series_features
from app.services.forecasting.service import _compute_metrics

PRODUCT_A = "11111111-1111-1111-1111-111111111111"
PRODUCT_B = "22222222-2222-2222-2222-222222222222"


def _make_series(
    dates_and_quantities: list[tuple[str, int]],
    product_id: str = PRODUCT_A,
) -> ProductDemandSeries:
    """Deterministic fixture helper to construct a ProductDemandSeries."""
    if not dates_and_quantities:
        return ProductDemandSeries(
            productId=product_id,
            firstObservedDate=None,
            lastObservedDate=None,
            historySpanDays=0,
            observationCount=0,
            totalObservedQuantity=0,
            missingDates=[],
            observations=[],
        )

    observations = [
        DemandObservation(date=d, observedQuantity=q, saleCount=1)
        for d, q in dates_and_quantities
    ]
    first_date = observations[0].date
    last_date = observations[-1].date
    obs_dates = {o.date for o in observations}
    span = (pd.Timestamp(last_date) - pd.Timestamp(first_date)).days + 1
    cal = pd.date_range(start=first_date, end=last_date, freq="D").strftime("%Y-%m-%d")
    missing = [d for d in cal if d not in obs_dates]

    return ProductDemandSeries(
        productId=product_id,
        firstObservedDate=first_date,
        lastObservedDate=last_date,
        historySpanDays=span,
        observationCount=len(observations),
        totalObservedQuantity=sum(o.observedQuantity for o in observations),
        missingDates=missing,
        observations=observations,
    )


# ---------------------------------------------------------------------------
# 1. Metric Calculation Primitives (MAE, RMSE, WAPE)
# ---------------------------------------------------------------------------

def test_metric_calculations() -> None:
    actuals = [10.0, 20.0, 30.0]
    preds = [12.0, 18.0, 33.0]

    # Absolute errors: |10-12|=2, |20-18|=2, |30-33|=3 -> sum = 7, mean = 7/3 = 2.3333
    # Squared errors: 4, 4, 9 -> sum = 17, mean = 17/3 = 5.6667, sqrt = 2.3805
    # Total actual = 60. WAPE = (7 / 60) * 100 = 11.67%
    assert compute_mae(actuals, preds) == 2.3333
    assert compute_rmse(actuals, preds) == 2.3805
    assert compute_wape(actuals, preds) == 11.67

    mae, rmse, wape = compute_evaluation_metrics(actuals, preds)
    assert mae == 2.3333
    assert rmse == 2.3805
    assert wape == 11.67


def test_wape_returns_none_when_actual_demand_is_zero() -> None:
    actuals = [0.0, 0.0, 0.0]
    preds = [5.0, 2.0, 3.0]

    mae, rmse, wape = compute_evaluation_metrics(actuals, preds)
    assert mae == 3.3333
    assert rmse == 3.559
    # WAPE must return None to avoid division by zero
    assert wape is None


def test_empty_validation_handling() -> None:
    mae, rmse, wape = compute_evaluation_metrics([], [])
    assert mae == 0.0
    assert rmse == 0.0
    assert wape is None


@pytest.mark.parametrize(
    "bad", [True, "1.0", 10**10000, float("nan"), float("inf"), -float("inf")],
    ids=["bool", "numeric-string", "oversized-int", "nan", "positive-infinity", "negative-infinity"],
)
def test_metric_inputs_reject_unsafe_numeric_values(bad):
    with pytest.raises(ValueError):
        compute_mae([bad], [0.0])


@pytest.mark.parametrize(
    ("actual", "prediction"),
    [
        (True, 0.0),
        (False, 0.0),
        (np.bool_(True), 0.0),
        (0.0, np.bool_(False)),
    ],
    ids=["python-true", "python-false", "numpy-true", "numpy-false"],
)
def test_metric_primitives_reject_python_and_numpy_booleans(actual, prediction):
    with pytest.raises(ValueError, match="finite numeric"):
        compute_evaluation_metrics([actual], [prediction])


def test_metric_primitives_accept_numpy_integer_and_float_scalars():
    assert compute_evaluation_metrics(
        [np.int64(10), np.float64(20)], [np.float32(12), np.int32(18)]
    ) == (2.0, 2.0, 13.33)


def test_evaluator_converts_each_original_input_once():
    class SingleConversionNumber:
        def __init__(self, value):
            self.value = value
            self.conversions = 0

        def __float__(self):
            self.conversions += 1
            if self.conversions > 1:
                raise TypeError("input was converted more than once")
            return float(self.value)

    actual = SingleConversionNumber(10)
    prediction = SingleConversionNumber(12)
    assert compute_evaluation_metrics([actual], [prediction]) == (2.0, 2.0, 20.0)
    assert actual.conversions == 1
    assert prediction.conversions == 1


@pytest.mark.parametrize(
    ("actual", "prediction"),
    [(True, 0.0), (False, 0.0), (np.bool_(True), 0.0), (0.0, np.bool_(False))],
    ids=["python-true", "python-false", "numpy-true", "numpy-false"],
)
def test_service_metrics_reject_python_and_numpy_booleans(actual, prediction):
    with pytest.raises(ValueError, match="finite numeric"):
        _compute_metrics([actual], prediction, 1)


def test_metric_arithmetic_rejects_unrepresentable_results():
    assert compute_mae([0.0], [1e308]) == 1e308
    assert compute_rmse([0.0], [1e308]) == 1e308
    with pytest.raises(ValueError, match="sum"):
        compute_mae([0.0, 0.0], [1e308, 1e308])
    with pytest.raises(ValueError, match="actual-demand sum"):
        compute_wape([1e308, 1e308], [0.0, 0.0])
    with pytest.raises(ValueError, match="WAPE"):
        compute_wape([1e-308], [1e308])


def test_metric_rmse_uses_scaled_squares_for_large_finite_errors():
    assert compute_rmse([0.0], [1e200]) == 1e200


def test_metric_mismatched_lengths_remains_value_error():
    with pytest.raises(ValueError, match="must match"):
        compute_mae([1.0], [])


def test_walk_forward_marks_metric_overflow_as_failed(monkeypatch):
    from app.services.forecasting import evaluation

    def huge_predictions(model_name, train_series, horizon_days, **kwargs):
        from app.schemas.forecasting import DailyForecastPoint
        start = pd.Timestamp(train_series.lastObservedDate)
        return [DailyForecastPoint(
            date=(start + pd.Timedelta(days=i + 1)).strftime("%Y-%m-%d"),
            predictedQuantity=1, predictedQuantityFloat=1e308,
        ) for i in range(horizon_days)]

    monkeypatch.setattr(evaluation, "_dispatch_model_prediction", huge_predictions)
    start = pd.Timestamp("2026-01-01")
    series = _make_series([((start + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 1) for i in range(14)])
    result = evaluate_models_walk_forward(
        series, eval_horizon_days=7, num_folds=1, candidate_models=("moving_average",)
    )
    assert result.models["moving_average"].status == "failed"
    assert result.models["moving_average"].mae is None


@pytest.mark.parametrize("output_count", [0, 1], ids=["empty", "partial"])
def test_walk_forward_missing_prediction_coverage_fails_candidate(monkeypatch, output_count):
    from app.services.forecasting import evaluation
    from app.schemas.forecasting import DailyForecastPoint

    def incomplete(model_name, train_series, horizon_days, **kwargs):
        start = pd.Timestamp(train_series.lastObservedDate)
        return [DailyForecastPoint(
            date=(start + pd.Timedelta(days=i + 1)).strftime("%Y-%m-%d"),
            predictedQuantity=0, predictedQuantityFloat=0.0,
        ) for i in range(output_count)]

    monkeypatch.setattr(evaluation, "_dispatch_model_prediction", incomplete)
    start = pd.Timestamp("2026-01-01")
    series = _make_series([((start + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 1) for i in range(14)])
    result = evaluate_models_walk_forward(
        series, eval_horizon_days=7, num_folds=1, candidate_models=("moving_average",)
    )
    assert result.models["moving_average"].status == "failed"
    assert result.models["moving_average"].mae is None


def test_walk_forward_accepts_explicit_zero_predictions(monkeypatch):
    from app.services.forecasting import evaluation
    from app.schemas.forecasting import DailyForecastPoint

    def zero_predictions(model_name, train_series, horizon_days, **kwargs):
        start = pd.Timestamp(train_series.lastObservedDate)
        return [DailyForecastPoint(
            date=(start + pd.Timedelta(days=i + 1)).strftime("%Y-%m-%d"),
            predictedQuantity=0, predictedQuantityFloat=0.0,
        ) for i in range(horizon_days)]

    monkeypatch.setattr(evaluation, "_dispatch_model_prediction", zero_predictions)
    start = pd.Timestamp("2026-01-01")
    series = _make_series([((start + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 0) for i in range(14)])
    result = evaluate_models_walk_forward(
        series, eval_horizon_days=7, num_folds=1, candidate_models=("moving_average",)
    )
    assert result.models["moving_average"].status == "evaluated"


def test_walk_forward_does_not_require_prediction_for_censored_date(monkeypatch):
    from app.services.forecasting import evaluation
    from app.schemas.forecasting import DailyForecastPoint

    start = pd.Timestamp("2026-01-01")
    series = _make_series([((start + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 1) for i in range(14)])
    censored_day = "2026-01-13"
    scorable_day = "2026-01-14"
    monkeypatch.setattr(evaluation, "_dispatch_model_prediction", lambda **kwargs: [
        DailyForecastPoint(date=scorable_day, predictedQuantity=0, predictedQuantityFloat=0.0)
    ])

    result = evaluate_models_walk_forward(
        series,
        candidate_models=("moving_average",),
        eval_horizon_days=2,
        num_folds=1,
        stockout_periods=[StockoutPeriod(
            startDate=censored_day,
            endDate=censored_day,
            durationDays=1,
            classification="confirmed_stockout",
            confidence=1.0,
            evidence=["confirmed test fixture"],
        )],
    )

    candidate = result.models["moving_average"]
    assert candidate.status == "evaluated"
    assert candidate.evaluatedObservations == 1
    assert candidate.folds[0].evaluatedObservations == 1


@pytest.mark.parametrize("prediction_dates", [
    ["2026-01-14", "2026-01-14"],
    ["2026-01-12", "2026-01-14"],
], ids=["duplicate", "outside-validation-window"])
def test_walk_forward_rejects_duplicate_or_out_of_window_prediction_dates(monkeypatch, prediction_dates):
    from app.services.forecasting import evaluation
    from app.schemas.forecasting import DailyForecastPoint

    start = pd.Timestamp("2026-01-01")
    series = _make_series([((start + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 1) for i in range(14)])
    monkeypatch.setattr(evaluation, "_dispatch_model_prediction", lambda **kwargs: [
        DailyForecastPoint(date=day, predictedQuantity=1, predictedQuantityFloat=1.0)
        for day in prediction_dates
    ])
    result = evaluate_models_walk_forward(
        series, candidate_models=("moving_average",), eval_horizon_days=2, num_folds=1
    )
    assert result.models["moving_average"].status == "failed"


@pytest.mark.parametrize(
    ("actuals", "predictions", "message"),
    [
        ([1.0, float("nan")], [1.0, 2.0], "Actual demand values must be finite"),
        ([1.0, 2.0], [1.0, float("inf")], "Predicted demand values must be finite"),
        ([1.0, -0.1], [1.0, 2.0], "Actual demand values must be non-negative"),
        ([1.0, 2.0], [1.0, -0.1], "Predicted demand values must be non-negative"),
    ],
)
def test_metric_primitives_reject_nonfinite_or_negative_demand(actuals, predictions, message):
    with pytest.raises(ValueError, match=message):
        compute_evaluation_metrics(actuals, predictions)


@pytest.mark.parametrize(
    ("kwargs", "message"),
    [
        ({"eval_horizon_days": True}, "eval_horizon_days"),
        ({"num_folds": 1.5}, "num_folds"),
        ({"min_train_days": True}, "min_train_days"),
        ({"window_days": 1.5}, "window_days"),
    ],
)
def test_walk_forward_rejects_non_integer_parameters(kwargs, message) -> None:
    series = _make_series(
        [(f"2026-01-{day:02d}", 1) for day in range(1, 15)]
    )

    with pytest.raises(ValueError, match=message):
        evaluate_models_walk_forward(series, **kwargs)


@pytest.mark.parametrize("field_value", [True, False])
def test_dataset_integer_metadata_rejects_booleans(field_value):
    from pydantic import ValidationError
    with pytest.raises(ValidationError):
        DemandObservation(date="2026-01-01", observedQuantity=field_value, saleCount=1)


def test_dataset_metadata_must_match_observations():
    from pydantic import ValidationError
    with pytest.raises(ValidationError, match="observationCount"):
        ProductDemandSeries(
            productId=PRODUCT_A, firstObservedDate="2026-01-01", lastObservedDate="2026-01-01",
            historySpanDays=1, observationCount=2, totalObservedQuantity=5, missingDates=[],
            observations=[DemandObservation(date="2026-01-01", observedQuantity=5, saleCount=1)],
        )


# ---------------------------------------------------------------------------
# 2. Three-Fold Chronological Walk-Forward Validation
# ---------------------------------------------------------------------------

def test_three_fold_chronological_validation() -> None:
    # 50 days of daily observations (enough for 3 folds of 7 days + 29 train days)
    start_ts = pd.Timestamp("2026-01-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 20 + (i % 7))
        for i in range(50)
    ]
    series = _make_series(dates_qtys)

    res = evaluate_models_walk_forward(
        series,
        eval_horizon_days=7,
        num_folds=3,
        candidate_models=("moving_average", "seasonal_naive", "simple_exponential_smoothing"),
    )

    assert isinstance(res, WalkForwardEvaluationResult)
    assert res.completedFolds == 3
    assert len(res.evaluationWindows) == 3

    # Check that windows are strictly chronological without overlap
    w0 = res.evaluationWindows[0]
    w1 = res.evaluationWindows[1]
    w2 = res.evaluationWindows[2]

    # Fold 0 is earliest, Fold 2 is most recent
    assert w0["validationEndDate"] < w1["validationStartDate"]
    assert w1["validationEndDate"] < w2["validationStartDate"]

    for model_name, eval_summary in res.models.items():
        assert eval_summary.status == "evaluated"
        assert eval_summary.foldCount == 3
        assert eval_summary.evaluatedObservations == 21  # 3 folds * 7 days
        assert eval_summary.mae is not None and eval_summary.mae >= 0.0
        assert eval_summary.rmse is not None and eval_summary.rmse >= 0.0
        assert eval_summary.wape is not None and eval_summary.wape >= 0.0


# ---------------------------------------------------------------------------
# 3. Two-Fold Validation When History is Limited & Exact Boundary Tests
# ---------------------------------------------------------------------------

def test_fold_sizing_boundary_n13_zero_folds() -> None:
    # N=13, min_train_days=7, horizon=7 -> (13 - 7) // 7 = 0 valid folds!
    start_ts = pd.Timestamp("2026-02-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 10)
        for i in range(13)
    ]
    series = _make_series(dates_qtys)

    res = evaluate_models_walk_forward(
        series,
        eval_horizon_days=7,
        num_folds=3,
        min_train_days=7,
    )
    assert res.completedFolds == 0
    assert len(res.evaluationWindows) == 0
    for eval_m in res.models.values():
        assert eval_m.status == "insufficient_history"
        assert eval_m.foldCount == 0
        assert eval_m.mae is None


def test_fold_sizing_boundary_n14_exactly_one_fold() -> None:
    # N=14, min_train_days=7, horizon=7 -> (14 - 7) // 7 = 1 valid fold!
    start_ts = pd.Timestamp("2026-02-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 10)
        for i in range(14)
    ]
    series = _make_series(dates_qtys)

    res = evaluate_models_walk_forward(
        series,
        eval_horizon_days=7,
        num_folds=3,
        min_train_days=7,
        candidate_models=("moving_average", "seasonal_naive"),
    )
    assert res.completedFolds == 1
    assert len(res.evaluationWindows) == 1
    # Validation window: days 8..14 (7 days). Training window: days 1..7 (7 days >= min_train_days).
    assert res.models["moving_average"].status == "evaluated"
    assert res.models["moving_average"].foldCount == 1


def test_fold_sizing_boundary_n25_exactly_two_folds() -> None:
    # N=25, min_train_days=7, horizon=7 -> (25 - 7) // 7 = 2 valid folds!
    start_ts = pd.Timestamp("2026-02-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 15)
        for i in range(25)
    ]
    series = _make_series(dates_qtys)

    res = evaluate_models_walk_forward(
        series,
        eval_horizon_days=7,
        num_folds=3,
        min_train_days=7,
        candidate_models=("moving_average", "seasonal_naive"),
    )

    assert res.requestedFolds == 3
    assert res.completedFolds == 2
    assert len(res.evaluationWindows) == 2
    assert any("supports 2 chronological fold(s)" in n for n in res.notes)


def test_every_generated_fold_satisfies_minimum_training_span() -> None:
    # Test across multiple history spans: 14, 21, 28, 35, 42, 50 days
    min_train = 7
    horizon = 7
    start_ts = pd.Timestamp("2026-03-01")

    for span in (14, 21, 28, 35, 42, 50):
        dates_qtys = [
            ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 10 + i % 5)
            for i in range(span)
        ]
        series = _make_series(dates_qtys)

        res = evaluate_models_walk_forward(
            series,
            eval_horizon_days=horizon,
            num_folds=3,
            min_train_days=min_train,
            candidate_models=("moving_average",),
        )

        expected_folds = min(3, (span - min_train) // horizon)
        assert res.completedFolds == expected_folds

        for window in res.evaluationWindows:
            origin_date = window["forecastOrigin"]
            start_date = series.firstObservedDate
            fold_train_span = (pd.Timestamp(origin_date) - pd.Timestamp(start_date)).days + 1
            assert fold_train_span >= min_train, f"Span {span}: fold train span {fold_train_span} < {min_train}"


def test_two_fold_validation_when_history_is_insufficient_for_three() -> None:
    # 25 days span.
    # min_train_days = 7.
    # 25 - 7 = 18 days available for validation.
    # 18 // 7 = 2 folds can fit (7 + 2*7 = 21 <= 25). 3 folds would need 28 days!
    start_ts = pd.Timestamp("2026-02-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 15)
        for i in range(25)
    ]
    series = _make_series(dates_qtys)

    res = evaluate_models_walk_forward(
        series,
        eval_horizon_days=7,
        num_folds=3,
        candidate_models=("moving_average", "seasonal_naive"),
    )

    assert res.requestedFolds == 3
    assert res.completedFolds == 2
    assert any("supports 2 chronological fold(s)" in n for n in res.notes)


# ---------------------------------------------------------------------------
# 4. Insufficient Training History
# ---------------------------------------------------------------------------

def test_insufficient_training_history() -> None:
    # Only 10 days span (less than min_train_days=7 + eval_horizon=7 = 14)
    start_ts = pd.Timestamp("2026-03-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 10)
        for i in range(10)
    ]
    series = _make_series(dates_qtys)

    res = evaluate_models_walk_forward(series, eval_horizon_days=7, num_folds=3)
    assert res.completedFolds == 0
    for eval_m in res.models.values():
        assert eval_m.status == "insufficient_history"
        assert eval_m.mae is None


# ---------------------------------------------------------------------------
# 5. Zero Future Data Leakage
# ---------------------------------------------------------------------------

def test_no_future_data_leakage() -> None:
    # Upward linear ramp: 1, 2, ..., 40
    start_ts = pd.Timestamp("2026-04-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), i + 1)
        for i in range(40)
    ]
    series = _make_series(dates_qtys)

    res = evaluate_models_walk_forward(
        series,
        eval_horizon_days=7,
        num_folds=1,
        candidate_models=("moving_average",),
    )

    # Fold validation covers days 34..40 (values 34..40).
    # Training window is days 1..33. Last 7 training days are 27..33 (mean = 30.0).
    # Moving average prediction must be exactly 30.0! (If future data leaked, it would be higher).
    fold_eval = res.models["moving_average"].folds[0]
    # Forecasted 30.0 for actuals 34..40.
    # Actuals: 34, 35, 36, 37, 38, 39, 40 -> mean actual = 37.0
    # Absolute errors: 4, 5, 6, 7, 8, 9, 10 -> mean = 49 / 7 = 7.0
    assert fold_eval.mae == 7.0


# ---------------------------------------------------------------------------
# 6. Identical Validation Windows Across Models
# ---------------------------------------------------------------------------

def test_identical_validation_windows_across_models() -> None:
    start_ts = pd.Timestamp("2026-05-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 25)
        for i in range(45)
    ]
    series = _make_series(dates_qtys)

    res = evaluate_models_walk_forward(
        series,
        eval_horizon_days=7,
        num_folds=2,
        candidate_models=("moving_average", "seasonal_naive", "simple_exponential_smoothing", "holt_linear"),
    )

    # Every model must have the exact same number of evaluated observations and actual demand sum
    first_model = list(res.models.values())[0]
    for m in res.models.values():
        assert m.evaluatedObservations == first_model.evaluatedObservations
        assert m.actualDemandSum == first_model.actualDemandSum
        for f1, f2 in zip(first_model.folds, m.folds):
            assert f1.forecastOrigin == f2.forecastOrigin
            assert f1.validationStartDate == f2.validationStartDate
            assert f1.validationEndDate == f2.validationEndDate


# ---------------------------------------------------------------------------
# 7. Individual Candidate Failure Isolation
# ---------------------------------------------------------------------------

def test_candidate_failure_isolation() -> None:
    # 35 days of history
    # Random Forest requires >= 24 days training.
    # On Fold 0 (earliest of 2 folds): train cutoff has 35 - 14 = 21 days (< 24).
    # Random Forest is ineligible on early fold, but SMA and Seasonal Naive succeed!
    start_ts = pd.Timestamp("2026-06-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 20)
        for i in range(35)
    ]
    series = _make_series(dates_qtys)

    res = evaluate_models_walk_forward(
        series,
        eval_horizon_days=7,
        num_folds=2,
        candidate_models=("moving_average", "random_forest"),
    )

    # SMA succeeded
    assert res.models["moving_average"].status == "evaluated"
    assert res.models["moving_average"].mae == 0.0

    # Random forest reported insufficient history without crashing evaluation
    assert res.models["random_forest"].status == "insufficient_history"
    assert "Random Forest requires >= 24 days" in str(res.models["random_forest"].reason)


# ---------------------------------------------------------------------------
# 8. Stockout-Aware Evaluation
# ---------------------------------------------------------------------------

def test_stockout_aware_evaluation_omits_out_of_stock_days() -> None:
    # 45 days. In the final validation window (days 39..45), days 42..43 were out of stock.
    start_ts = pd.Timestamp("2026-07-01")
    dates_qtys = []
    for i in range(45):
        d_str = (start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d")
        qty = 0 if i in (41, 42) else 50
        dates_qtys.append((d_str, qty))
    series = _make_series(dates_qtys)

    stockout = StockoutPeriod(
        startDate=(start_ts + pd.Timedelta(days=41)).strftime("%Y-%m-%d"),
        endDate=(start_ts + pd.Timedelta(days=42)).strftime("%Y-%m-%d"),
        durationDays=2,
        classification="confirmed_stockout",
        confidence=0.95,
        evidence=["Inventory 0"],
    )

    res = evaluate_models_walk_forward(
        series,
        eval_horizon_days=7,
        num_folds=1,
        candidate_models=("moving_average",),
        stockout_periods=[stockout],
        censor_confirmed_stockouts=True,
    )

    # Validation window has 7 calendar days, but 2 were out-of-stock.
    # Evaluated observations must be exactly 5!
    fold_eval = res.models["moving_average"].folds[0]
    assert fold_eval.evaluatedObservations == 5


# ---------------------------------------------------------------------------
# 9. Confirmed Stockout Contamination Regression Test (Step 2 Audit)
# ---------------------------------------------------------------------------

def test_confirmed_stockout_zero_does_not_poison_subsequent_features() -> None:
    # Day 1: 50
    # Day 2: 50
    # Day 3: 0 (confirmed stockout)
    # Day 4: 50
    # Day 5: 50
    dates_qtys = [
        ("2026-08-01", 50),
        ("2026-08-02", 50),
        ("2026-08-03", 0),  # stockout
        ("2026-08-04", 50),
        ("2026-08-05", 50),
    ]
    series = _make_series(dates_qtys)

    stockout = StockoutPeriod(
        startDate="2026-08-03",
        endDate="2026-08-03",
        durationDays=1,
        classification="confirmed_stockout",
        confidence=0.95,
        evidence=["Inventory 0"],
    )

    # When sanitize_stockout_features=True (default):
    features_clean = build_time_series_features(
        series,
        stockout_periods=[stockout],
        censor_confirmed_stockouts=True,
        sanitize_stockout_features=True,
    )
    df_clean = features_clean.dataframe

    # Day 4 (2026-08-04) is immediately following the stockout.
    # lag_1 on Day 4 must reflect the pre-stockout demand level (50.0), NOT the artificial stockout zero (0.0)!
    row_day4 = df_clean.loc[df_clean["date"] == "2026-08-04"].iloc[0]
    assert row_day4["lag_1"] == 50.0
    # And original observed_quantity on Day 3 remains strictly 0.0!
    assert df_clean.loc[df_clean["date"] == "2026-08-03", "observed_quantity"].iloc[0] == 0.0


# ---------------------------------------------------------------------------
# 10. Suspected Stockout Distinction in Evaluation
# ---------------------------------------------------------------------------

def test_suspected_stockout_not_censored_by_default() -> None:
    start_ts = pd.Timestamp("2026-09-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 20)
        for i in range(40)
    ]
    series = _make_series(dates_qtys)

    suspected = StockoutPeriod(
        startDate="2026-09-20",
        endDate="2026-09-22",
        durationDays=3,
        classification="suspected_stockout",
        confidence=0.7,
        evidence=["Circumstantial replenishment gap"],
    )

    res = evaluate_models_walk_forward(
        series,
        eval_horizon_days=7,
        num_folds=1,
        candidate_models=("moving_average",),
        stockout_periods=[suspected],
        censor_suspected_stockouts=False,
    )
    # Suspected stockouts are not censored by default
    assert res.models["moving_average"].folds[0].evaluatedObservations == 7


# ---------------------------------------------------------------------------
# 11. Deterministic Evaluation
# ---------------------------------------------------------------------------

def test_evaluation_engine_deterministic() -> None:
    start_ts = pd.Timestamp("2026-10-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), (i * 3 + 7) % 29)
        for i in range(50)
    ]
    series = _make_series(dates_qtys)

    res1 = evaluate_models_walk_forward(series, eval_horizon_days=7, num_folds=2)
    res2 = evaluate_models_walk_forward(series, eval_horizon_days=7, num_folds=2)

    for m_name in res1.models:
        m1 = res1.models[m_name]
        m2 = res2.models[m_name]
        assert m1.mae == m2.mae
        assert m1.rmse == m2.rmse
        assert m1.wape == m2.wape


# ---------------------------------------------------------------------------
# 12. Input Immutability
# ---------------------------------------------------------------------------

def test_evaluation_engine_preserves_input_immutability() -> None:
    start_ts = pd.Timestamp("2026-11-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 30)
        for i in range(35)
    ]
    series = _make_series(dates_qtys)
    series_clone = copy.deepcopy(series)

    _ = evaluate_models_walk_forward(series, eval_horizon_days=7, num_folds=2)

    assert series == series_clone
    for obs, obs_c in zip(series.observations, series_clone.observations):
        assert obs.date == obs_c.date
        assert obs.observedQuantity == obs_c.observedQuantity


# ---------------------------------------------------------------------------
# 13. Compatibility with All Five Standalone Models
# ---------------------------------------------------------------------------

def test_compatibility_with_all_five_candidate_models() -> None:
    # 60 days history allows all 5 models (including Random Forest) to evaluate across 3 folds
    start_ts = pd.Timestamp("2026-01-01")
    dates_qtys = [
        ((start_ts + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), 20 + (i % 7))
        for i in range(60)
    ]
    series = _make_series(dates_qtys)

    res = evaluate_models_walk_forward(
        series,
        eval_horizon_days=7,
        num_folds=3,
        candidate_models=(
            "moving_average",
            "seasonal_naive",
            "simple_exponential_smoothing",
            "holt_linear",
            "random_forest",
        ),
    )

    assert set(res.models.keys()) == {
        "moving_average",
        "seasonal_naive",
        "simple_exponential_smoothing",
        "holt_linear",
        "random_forest",
    }
    for m in res.models.values():
        assert m.status == "evaluated"
        assert m.foldCount == 3
        assert m.mae is not None and m.mae >= 0.0
        assert m.rmse is not None and m.rmse >= 0.0
        assert m.wape is not None and m.wape >= 0.0
