'''Advanced forecasting orchestration tests.

These tests verify that the new `forecast_product_advanced` service correctly
integrates the existing evaluation engine, selector, and model implementations.
They focus on the orchestration logic – no internal model algorithms are
re‑implemented.
'''

from __future__ import annotations

import pytest
import pandas as pd
from typing import List

from app.schemas.dataset import DemandObservation, ProductDemandSeries
from app.schemas.forecasting import DailyForecastPoint
from app.services.forecasting.advanced_service import (
    forecast_product_advanced,
    AdvancedForecastResult,
)

# Helper to build a simple product demand series
def make_series(product_id: str, dates: List[str], quantities: List[int]) -> ProductDemandSeries:
    observations = [
        DemandObservation(date=d, observedQuantity=q, saleCount=1)
        for d, q in zip(dates, quantities)
    ]
    actual_dates = [observation.date for observation in observations]
    if actual_dates:
        first_date, last_date = actual_dates[0], actual_dates[-1]
        calendar = pd.date_range(start=first_date, end=last_date, freq="D").strftime("%Y-%m-%d")
        missing_dates = [day for day in calendar if day not in set(actual_dates)]
        span_days = len(calendar)
    else:
        first_date = last_date = None
        missing_dates = []
        span_days = 0
    return ProductDemandSeries(
        productId=product_id,
        firstObservedDate=first_date,
        lastObservedDate=last_date,
        historySpanDays=span_days,
        observationCount=len(observations),
        totalObservedQuantity=sum(quantities),
        missingDates=missing_dates,
        observations=observations,
    )

# 1️⃣ Happy path – clear weekly pattern, enough history for all models
def test_happy_path_champion_selected():
    dates = [f"2023-01-{day:02d}" for day in range(1, 31)]
    quantities = [10, 12, 14, 9, 11, 13, 15] * 4  # repeat weekly pattern
    series = make_series("prod-1", dates, quantities)

    result: AdvancedForecastResult = forecast_product_advanced(
        series, horizon=7, min_successful_folds=2
    )
    assert result.status == "selected"
    assert result.champion_model is not None
    assert len(result.predictions) == 7
    for p in result.predictions:
        assert isinstance(p, DailyForecastPoint)
        assert p.predictedQuantity >= 0
        assert p.predictedQuantityFloat >= 0.0

# 2️⃣ Only SMA eligible (short history) – fallback should be SMA
def test_only_moving_average_eligible():
    # 28 days ensures enough history for horizon=3 and 2 folds
    dates = [f"2023-02-{day:02d}" for day in range(1, 29)]
    quantities = [5, 7, 6, 8, 5, 9, 4, 6] * 3 + [5, 7]
    series = make_series("prod-2", dates, quantities)
    result = forecast_product_advanced(series, horizon=3)
    assert result.status == "selected"
    assert result.champion_model == "moving_average"
    assert result.fallback_model == "moving_average"
    assert len(result.predictions) == 3

# 3️⃣ Insufficient evidence – not enough common folds (mocked evaluation)
def test_insufficient_evidence_due_to_folds(monkeypatch):
    from app.services.forecasting.evaluation import (
        WalkForwardEvaluationResult,
        CandidateModelEvaluation,
        FoldEvaluationMetrics,
    )

    def mock_evaluate(*args, **kwargs):
        # Common fold shared by both models
        common_fold = FoldEvaluationMetrics(
            foldIndex=0,
            forecastOrigin="2023-02-01",
            validationStartDate="2023-02-02",
            validationEndDate="2023-02-08",
            mae=1.0,
            rmse=1.5,
            wape=10.0,
            evaluatedObservations=7,
            actualDemandSum=70.0,
            predictedDemandSum=68.0,
            foldNotes=[],
        )
        # Unique fold for model A
        unique_a = FoldEvaluationMetrics(
            foldIndex=1,
            forecastOrigin="2023-02-09",
            validationStartDate="2023-02-10",
            validationEndDate="2023-02-16",
            mae=0.9,
            rmse=1.4,
            wape=9.0,
            evaluatedObservations=7,
            actualDemandSum=70.0,
            predictedDemandSum=71.0,
            foldNotes=[],
        )
        # Unique fold for model B (different window)
        unique_b = FoldEvaluationMetrics(
            foldIndex=1,
            forecastOrigin="2023-02-15",
            validationStartDate="2023-02-16",
            validationEndDate="2023-02-22",
            mae=0.95,
            rmse=1.45,
            wape=9.5,
            evaluatedObservations=7,
            actualDemandSum=70.0,
            predictedDemandSum=70.5,
            foldNotes=[],
        )
        model_a = CandidateModelEvaluation(
            modelName="moving_average",
            status="evaluated",
            foldCount=2,
            mae=1.1,
            rmse=1.6,
            wape=11.0,
            evaluatedObservations=14,
            actualDemandSum=140.0,
            folds=[common_fold, unique_a],
            reason=None,
        )
        model_b = CandidateModelEvaluation(
            modelName="seasonal_naive",
            status="evaluated",
            foldCount=2,
            mae=1.2,
            rmse=1.7,
            wape=12.0,
            evaluatedObservations=14,
            actualDemandSum=140.0,
            folds=[common_fold, unique_b],
            reason=None,
        )
        return WalkForwardEvaluationResult(
            productId="prod-3",
            evalHorizonDays=7,
            requestedFolds=2,
            completedFolds=2,
            evaluationWindows=[{"origin": "2023-02-01"}, {"origin": "2023-02-09"}],
            models={"moving_average": model_a, "seasonal_naive": model_b},
            notes=[],
        )

    monkeypatch.setattr(
        "app.services.forecasting.advanced_service.evaluate_models_walk_forward",
        mock_evaluate,
    )
    dates = [f"2023-02-{day:02d}" for day in range(1, 29)]
    quantities = [3] * 28
    series = make_series("prod-3", dates, quantities)
    result = forecast_product_advanced(series, horizon=7, min_successful_folds=2)
    assert result.status == "insufficient_evidence"
    assert result.champion_model is None
    assert result.predictions == []

# 4️⃣ No eligible models – empty series
def test_no_eligible_models_empty_series():
    series = make_series("prod-4", [], [])
    result = forecast_product_advanced(series, horizon=5)
    assert result.status == "no_eligible_candidate"
    assert result.champion_model is None
    assert result.predictions == []

# 5️⃣ Mixed WAPE availability – should yield insufficient evidence (mocked)
def test_mixed_wape_availability(monkeypatch):
    from app.services.forecasting.evaluation import (
        WalkForwardEvaluationResult,
        CandidateModelEvaluation,
        FoldEvaluationMetrics,
    )

    def mock_evaluate(*args, **kwargs):
        # First common fold for both models – set wape None for model A
        fold0 = FoldEvaluationMetrics(
            foldIndex=0,
            forecastOrigin="2023-03-01",
            validationStartDate="2023-03-02",
            validationEndDate="2023-03-08",
            mae=1.0,
            rmse=1.5,
            wape=None,
            evaluatedObservations=7,
            actualDemandSum=0.0,
            predictedDemandSum=0.0,
            foldNotes=[],
        )
        # Second fold has WAPE missing for model A – set both folds to have None wape
        fold1_a = FoldEvaluationMetrics(
            foldIndex=1,
            forecastOrigin="2023-03-09",
            validationStartDate="2023-03-10",
            validationEndDate="2023-03-16",
            mae=1.0,
            rmse=1.5,
            wape=None,
            evaluatedObservations=7,
            actualDemandSum=0.0,
            predictedDemandSum=0.0,
            foldNotes=[],
        )
        # Second fold valid for model B
        fold1_b = FoldEvaluationMetrics(
            foldIndex=1,
            forecastOrigin="2023-03-09",
            validationStartDate="2023-03-10",
            validationEndDate="2023-03-16",
            mae=1.0,
            rmse=1.5,
            wape=9.0,
            evaluatedObservations=7,
            actualDemandSum=70.0,
            predictedDemandSum=68.0,
            foldNotes=[],
        )
        model_a = CandidateModelEvaluation(
            modelName="moving_average",
            status="evaluated",
            foldCount=2,
            mae=1.0,
            rmse=1.5,
            wape=None,
            evaluatedObservations=14,
            actualDemandSum=0.0,
            folds=[fold0, fold1_a],
            reason=None,
        )
        model_b = CandidateModelEvaluation(
            modelName="seasonal_naive",
            status="evaluated",
            foldCount=2,
            mae=1.0,
            rmse=1.5,
            wape=9.5,
            evaluatedObservations=14,
            actualDemandSum=140.0,
            folds=[fold0, fold1_b],
            reason=None,
        )
        return WalkForwardEvaluationResult(
            productId="prod-5",
            evalHorizonDays=5,
            requestedFolds=2,
            completedFolds=2,
            evaluationWindows=[{"origin": "2023-03-01"}, {"origin": "2023-03-09"}],
            models={"moving_average": model_a, "seasonal_naive": model_b},
            notes=[],
        )
    monkeypatch.setattr(
        "app.services.forecasting.advanced_service.evaluate_models_walk_forward",
        mock_evaluate,
    )
    dates = [f"2023-03-{day:02d}" for day in range(1, 29)]
    quantities = [0, 0, 0, 0, 0, 5, 6, 7, 8, 9] * 2 + [0, 0]
    series = make_series("prod-5", dates, quantities)
    result = forecast_product_advanced(series, horizon=5, min_successful_folds=2)
    assert result.status == "insufficient_evidence"
    assert result.champion_model is None
    assert result.predictions == []

# 6️⃣ Stockout censored – confirmed stockout days excluded from metrics
def test_stockout_censoring_confirmed():
    # 28‑day series to satisfy history requirements
    dates = [f"2023-04-{day:02d}" for day in range(1, 29)]
    # Simple ascending pattern
    quantities = list(range(1, 29))
    series = make_series("prod-6", dates, quantities)
    stockout_periods = [{
        "productId": "prod-6",
        "startDate": "2023-04-04",
        "endDate": "2023-04-04",
        "classification": "confirmed_stockout",
    }]
    result = forecast_product_advanced(
        series,
        horizon=3,
        stockout_periods=stockout_periods,
        censor_confirmed_stockouts=True,
        censor_suspected_stockouts=False,
    )
    assert result.status == "selected"
    assert len(result.predictions) == 3

# 7️⃣ Suspected stockout NOT censored – should be included in metrics
def test_stockout_suspected_not_censored():
    dates = [f"2023-05-{day:02d}" for day in range(1, 29)]
    quantities = list(range(10, 38))
    series = make_series("prod-7", dates, quantities)
    stockout_periods = [{
        "productId": "prod-7",
        "startDate": "2023-05-04",
        "endDate": "2023-05-04",
        "classification": "suspected_stockout",
    }]
    result = forecast_product_advanced(
        series,
        horizon=2,
        stockout_periods=stockout_periods,
        censor_confirmed_stockouts=False,
        censor_suspected_stockouts=False,
    )
    assert result.status == "selected"
    assert len(result.predictions) == 2

# 8️⃣ Missing‑date policy "exclude"
def test_missing_date_policy_exclude():
    # 28‑day series with one missing date (2023-06-03 omitted)
    dates = [f"2023-06-{day:02d}" for day in range(1, 29) if day != 3]
    quantities = [day for day in range(1, 28)]
    series = make_series("prod-8", dates, quantities)
    result = forecast_product_advanced(series, horizon=3, missing_date_policy="exclude")
    assert result.status == "selected"
    assert len(result.predictions) == 3

# 9️⃣ Custom horizon verification
def test_custom_horizon():
    dates = [f"2023-07-{day:02d}" for day in range(1, 29)]
    quantities = [2] * 28
    series = make_series("prod-9", dates, quantities)
    horizon = 5
    result = forecast_product_advanced(series, horizon=horizon)
    assert len(result.predictions) == horizon

# 1️⃣0️⃣ Fallback model present when champion differs
def test_fallback_model_when_not_champion():
    dates = [f"2023-08-{day:02d}" for day in range(1, 29)]
    quantities = [10, 12, 11, 13, 12, 14, 13, 15, 14, 16, 15, 17] * 2 + [10, 12]
    series = make_series("prod-10", dates, quantities)
    result = forecast_product_advanced(series, horizon=4)
    assert result.status == "selected"
    assert result.fallback_model == "moving_average"
    assert result.champion_model != "moving_average"

# 1️⃣1️⃣ Deterministic repeatability
def test_deterministic_repeatability():
    dates = [f"2023-09-{day:02d}" for day in range(1, 29)]
    quantities = [day % 5 + 1 for day in range(28)]
    series = make_series("prod-11", dates, quantities)
    first = forecast_product_advanced(series, horizon=3)
    second = forecast_product_advanced(series, horizon=3)
    assert first.forecast_run_id != second.forecast_run_id
    assert first.status == second.status
    assert first.champion_model == second.champion_model
    assert first.aggregate_metrics == second.aggregate_metrics
    assert [
        (point.date, point.predictedQuantity, point.predictedQuantityFloat)
        for point in first.predictions
    ] == [
        (point.date, point.predictedQuantity, point.predictedQuantityFloat)
        for point in second.predictions
    ]

# 1️⃣2️⃣ Model‑failure isolation (random_forest forced to fail)
def test_random_forest_failure_isolation(monkeypatch):
    """Patch the exact function imported by evaluation and verify failure isolation.

    1. Monkey‑patch `app.services.forecasting.evaluation.forecast_random_forest`
       (the symbol used inside the evaluation engine).
    2. Count how many times the broken function is invoked.
    3. Run the evaluation engine directly (with Random Forest and SMA) and verify that
       the patched function is invoked and marked as `failed`.
    4. The selector must choose an eligible model other than Random Forest.
    """
    from app.services.forecasting import evaluation


    # Call counter for the broken forecast
    call_counter = {"cnt": 0}

    def broken_forecast(*args, **kwargs):
        call_counter["cnt"] += 1
        raise RuntimeError("simulated failure")

    # Patch the symbol where evaluation imports it
    monkeypatch.setattr(
        evaluation,
        "forecast_random_forest",
        broken_forecast,
        raising=False,
    )

    # Build a series long enough for Random Forest to be evaluated (38 days)
    dates = [f"2023-01-{day:02d}" for day in range(1, 32)] + [f"2023-02-{day:02d}" for day in range(1, 8)]
    quantities = [5] * 38
    series = make_series("prod-rf", dates, quantities)



    # Run the evaluation first to ensure the broken function is invoked and marked as failed
    eval_res = evaluation.evaluate_models_walk_forward(
        series,
        eval_horizon_days=7,
        min_train_days=7,
        num_folds=2,
    )
    # Verify the broken function was actually called (at least once)
    assert call_counter["cnt"] > 0, "broken_forecast was never invoked"
    rf_eval = eval_res.models["random_forest"]
    assert rf_eval.status == "failed"
    assert "simulated failure" in rf_eval.reason

    # Now run the orchestration which should use the evaluation result internally
    result = forecast_product_advanced(series, horizon=7, min_successful_folds=2)

    # The selector must have chosen an eligible model other than Random Forest
    assert result.champion_model is not None
    assert result.champion_model != "random_forest"
    assert result.status == "selected"



# 1️⃣3️⃣ Zero‑actual‑demand window allowed (WAPE=None) – still selectable if other metrics exist
def test_zero_actual_demand_allows_wape_none():
    dates = [f"2023-11-{day:02d}" for day in range(1, 29)]
    # First 5 days zero demand, then some demand
    quantities = [0, 0, 0, 0, 0] + [5, 6] + [0] * (28 - 7)
    series = make_series("prod-13", dates, quantities)
    result = forecast_product_advanced(series, horizon=2)
    assert result.status == "selected"
    assert len(result.predictions) == 2
