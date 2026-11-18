"""Quality-preserving tests for shared regularization and DataFrame conversion."""

from app.services.forecasting.advanced_service import forecast_product_advanced
from app.services.forecasting.evaluation import (
    _df_to_product_demand_series,
    evaluate_models_walk_forward,
)
from app.services.forecasting.features import regularize_daily_series
from app.services.forecasting.selector import select_champion
from benchmarks.retail_data import make_series


def test_shared_regularized_history_preserves_walk_forward_results():
    series = make_series(0, 90, pattern="weekly_seasonal")
    regularized = regularize_daily_series(series, missing_date_policy="impute_zero")

    regularized_before = regularized.copy(deep=True)
    independent = evaluate_models_walk_forward(
        series,
        eval_horizon_days=7,
        num_folds=3,
        window_days=7,
    )
    shared = evaluate_models_walk_forward(
        series,
        eval_horizon_days=7,
        num_folds=3,
        window_days=7,
        _regularized_dataframe=regularized,
    )

    assert shared.evaluationWindows == independent.evaluationWindows
    assert shared.completedFolds == independent.completedFolds
    assert shared.models == independent.models
    assert regularized.equals(regularized_before)


def test_walk_forward_reuses_one_training_conversion_per_fold(monkeypatch):
    import app.services.forecasting.evaluation as evaluation

    series = make_series(0, 90, pattern="weekly_seasonal")
    original = evaluation._df_to_product_demand_series
    conversions = []

    def counted(frame):
        conversions.append(len(frame))
        return original(frame)

    monkeypatch.setattr(evaluation, "_df_to_product_demand_series", counted)
    result = evaluate_models_walk_forward(
        series,
        candidate_models=(
            "moving_average",
            "seasonal_naive",
            "simple_exponential_smoothing",
            "holt_linear",
            "random_forest",
        ),
        eval_horizon_days=7,
        num_folds=3,
        window_days=7,
    )

    assert result.completedFolds == 3
    assert len(conversions) == result.completedFolds
    assert set(result.models) == {
        "moving_average",
        "seasonal_naive",
        "simple_exponential_smoothing",
        "holt_linear",
        "random_forest",
    }
    assert all(model.status == "evaluated" for model in result.models.values())


def test_advanced_path_regularizes_full_history_once_and_keeps_forecast_semantics(monkeypatch):
    import app.services.forecasting.advanced_service as advanced

    series = make_series(0, 90, pattern="weekly_seasonal")
    original = advanced.regularize_daily_series
    calls = []

    def counted(*args, **kwargs):
        calls.append(1)
        return original(*args, **kwargs)

    monkeypatch.setattr(advanced, "regularize_daily_series", counted)
    optimized = forecast_product_advanced(series, horizon=7, eval_horizon_days=7)

    # Recreate the pre-optimization evaluation and final full-history fit path.
    reference_evaluation = evaluate_models_walk_forward(
        series, eval_horizon_days=7, window_days=7
    )
    reference_selection = select_champion(reference_evaluation)
    reference_frame = original(
        series, missing_date_policy="impute_zero", product_id=reference_evaluation.productId
    )
    reference_series = _df_to_product_demand_series(reference_frame)
    reference_model = reference_selection.selected_model or reference_selection.fallback_model
    reference_predictions = (
        advanced._dispatch_full_model(
            model_name=reference_model,
            series=reference_series,
            horizon_days=7,
            window_days=7,
            stockout_periods=None,
            missing_date_policy="impute_zero",
            censor_confirmed_stockouts=True,
            censor_suspected_stockouts=False,
        )
        if reference_model is not None else []
    )

    assert len(calls) == 1
    assert optimized.status == reference_selection.status
    assert optimized.champion_model == reference_selection.selected_model
    assert optimized.fallback_model == reference_selection.fallback_model
    assert optimized.aggregate_metrics == reference_selection.aggregate_metrics
    assert optimized.comparable_fold_count == reference_selection.comparable_fold_count
    assert [
        (point.date, point.predictedQuantity, point.predictedQuantityFloat)
        for point in optimized.predictions
    ] == [
        (point.date, point.predictedQuantity, point.predictedQuantityFloat)
        for point in reference_predictions
    ]
