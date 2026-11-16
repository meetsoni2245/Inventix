"""Tests for deterministic benchmark fixtures and forecast-quality metrics."""

import math

import pytest

from benchmarks.metrics import aggregate_fold_metrics, forecast_metrics
from benchmarks.retail_data import make_dataset, make_raw_sales_records, make_series
from benchmarks.forecasting_benchmark import measured_call


def test_synthetic_data_generation_is_reproducible_and_shaped():
    first = make_dataset(3, 45, seed=42)
    second = make_dataset(3, 45, seed=42)
    assert first.model_dump() == second.model_dump()
    assert all(0 < series.historySpanDays <= 45 for series in first.products)
    assert any(series.missingDates for series in first.products)
    assert all(series.productId.startswith("synthetic-product-") for series in first.products)


def test_pattern_fixtures_cover_sparse_zero_and_new_product_history():
    patterns = [make_series(i, 90, pattern=name) for i, name in enumerate((
        "stable", "weekly_seasonal", "intermittent", "sparse", "high_volume",
        "spikes", "growth", "decline", "new_product", "long_zero_run",
    ))]
    assert patterns[2].missingDates
    assert patterns[3].missingDates
    assert patterns[8].historySpanDays == 14
    assert any(item.observedQuantity == 0 for item in patterns[9].observations) is False


def test_raw_sales_payload_fixture_is_reproducible_and_bounded():
    first = make_raw_sales_records(20, product_count=2, history_days=5)
    assert first == make_raw_sales_records(20, product_count=2, history_days=5)
    assert len(first) == 20
    assert len({record["id"] for record in first}) == 20


def test_metric_definitions_and_zero_denominator_behavior():
    metrics = forecast_metrics([1, 3], [2, 1])
    assert metrics["mae"] == 1.5
    assert metrics["rmse"] == pytest.approx(math.sqrt(2.5))
    assert metrics["wape"] == 75.0
    assert metrics["bias"] == -0.5
    assert metrics["mape"] == pytest.approx((100.0 + 200 / 3) / 2)

    zero_actuals = forecast_metrics([0, 0], [2, 0])
    assert zero_actuals["wape"] is None
    assert zero_actuals["mape"] is None
    assert zero_actuals["mae"] == 1.0


def test_metrics_reject_invalid_or_misaligned_inputs():
    with pytest.raises(ValueError, match="equal lengths"):
        forecast_metrics([1], [])
    with pytest.raises(ValueError, match="finite"):
        forecast_metrics([1], [float("nan")])
    with pytest.raises(ValueError, match="nonnegative"):
        forecast_metrics([-1], [1])
    with pytest.raises(ValueError, match="predicted demand must be nonnegative"):
        forecast_metrics([1], [-1])


def test_fold_aggregation_weights_observations_not_fold_percentages():
    aggregated = aggregate_fold_metrics([
        {"actuals": [100], "predictions": [0]},
        {"actuals": [1, 1, 1], "predictions": [1, 1, 1]},
    ])
    # Exact total absolute error is 100 over total absolute actual 103.
    assert aggregated["wape"] == pytest.approx(100 / 103 * 100)
    assert aggregated["wape"] != pytest.approx((100.0 + 0.0) / 2)


def test_benchmark_timing_reports_samples_and_p95_only_with_enough_repeats():
    result = measured_call(lambda: sum(range(10)), repeats=3, warmups=0)
    assert result["successful_samples"] == 3
    assert result["mean_ms"] >= 0
    assert result["median_ms"] >= 0
    assert result["p95_ms"] is None

    enough = measured_call(lambda: None, repeats=20, warmups=0)
    assert enough["p95_ms"] is not None


def test_benchmark_records_failed_samples_without_raising():
    result = measured_call(
        lambda: (_ for _ in ()).throw(RuntimeError("controlled benchmark failure")),
        repeats=1,
        warmups=0,
    )
    assert result["successful_samples"] == 0
    assert result["failures"] == ["RuntimeError: controlled benchmark failure"]


def test_warmup_failure_does_not_reduce_measured_success_count():
    calls = 0

    def operation():
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("warmup failure")

    result = measured_call(operation, repeats=2, warmups=1)
    assert result["samples"] == 2
    assert result["successful_samples"] == 2
    assert result["successful_warmups"] == 0
    assert result["warmup_failures"] == ["RuntimeError: warmup failure"]
    assert result["measured_failures"] == []
