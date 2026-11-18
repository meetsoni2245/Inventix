from __future__ import annotations

from datetime import date, timedelta
from types import SimpleNamespace

import pytest
import pandas as pd

import benchmarks.retail_qualified_backtest as adapter
from app.services.dataset_preparation.qualification import QualifiedDailyRecord
from benchmarks.retail_backtest_engine import (
    HoldoutFoldResult,
    PartitionBoundaries,
    ProductBacktestResult,
    _choose_holdout_winner,
)
from benchmarks.retail_evaluation_aggregator import _evaluation_population
from app.services.forecasting.evaluation import _evaluate_single_candidate


def _row(day: str, quantity: float, **overrides):
    row = {
        "product_key": "sensitive-product-77",
        "business_date": day,
        "units_sold": quantity,
        "observation_completeness": "complete",
        "availability_status": "available",
        "demand_censoring_status": "none",
        "demand_eligible": True,
        "is_censored": False,
    }
    row.update(overrides)
    return row


def _stub_result(alias: str) -> ProductBacktestResult:
    return ProductBacktestResult(
        product_key=alias,
        horizon_days=1,
        boundaries=PartitionBoundaries(
            total_start_date="2024-01-01", total_end_date="2024-01-03", total_span_days=3,
            tuning_start_date="", tuning_end_date="", tuning_span_days=0,
            holdout_start_date="", holdout_end_date="", holdout_days=56,
        ),
        selection_status="insufficient_evidence",
    )


def _capture_product_accounting(monkeypatch, rows):
    captured = {}

    def capture(series, **kwargs):
        captured[kwargs["product_alias"]] = dict(kwargs["qualification_accounting"])
        return _stub_result(kwargs["product_alias"])

    monkeypatch.setattr(adapter, "run_product_temporal_backtest", capture)
    report = adapter.run_qualified_retail_backtests(rows, horizon=1, holdout_days=56)
    return report, captured


def test_duplicate_product_date_group_is_excluded_but_explicit_zero_survives(monkeypatch):
    submitted = []

    def capture(series, **kwargs):
        submitted.append(series.copy())
        assert kwargs["missing_date_policy"] == "exclude"
        return _stub_result(kwargs["product_alias"])

    monkeypatch.setattr(adapter, "run_product_temporal_backtest", capture)
    rows = [
        _row("2024-01-01", 3),
        _row("2024-01-02", 2),
        _row("2024-01-02", 2),  # identical values still conflict by product/date
        _row("2024-01-03", 0),  # explicit, qualified zero
    ]

    report = adapter.run_qualified_retail_backtests(rows, horizon=1, holdout_days=56)

    assert report.duplicate_product_date_groups_excluded == 1
    assert report.duplicate_daily_rows_excluded == 2
    assert report.demand_qualified_rows == 2
    assert submitted[0]["date"].tolist() == ["2024-01-01", "2024-01-03"]
    assert submitted[0]["observedQuantity"].tolist() == [3, 0]
    assert report.product_results[0].product_key == "product_0001"
    assert "sensitive-product-77" not in report.model_dump_json()


def test_conflicting_product_date_rows_are_all_excluded(monkeypatch):
    captured = []
    monkeypatch.setattr(
        adapter,
        "run_product_temporal_backtest",
        lambda series, **kwargs: (captured.append(series.copy()) or _stub_result(kwargs["product_alias"])),
    )
    report = adapter.run_qualified_retail_backtests(
        [_row("2024-01-01", 2), _row("2024-01-01", 9), _row("2024-01-02", 4)],
        horizon=1,
        holdout_days=56,
    )
    assert report.duplicate_product_date_groups_excluded == 1
    assert report.duplicate_daily_rows_excluded == 2
    assert report.demand_qualified_rows == 1
    assert captured[0]["date"].tolist() == ["2024-01-02"]


def test_unknown_evidence_never_enters_targets_or_becomes_zero(monkeypatch):
    captured = []
    monkeypatch.setattr(
        adapter,
        "run_product_temporal_backtest",
        lambda series, **kwargs: (captured.append(series.copy()) or _stub_result(kwargs["product_alias"])),
    )
    rows = [
        _row("2024-01-01", 5),
        _row("2024-01-02", 0, observation_completeness="unknown", demand_eligible=False),
        _row("2024-01-04", 0),
    ]

    report = adapter.run_qualified_retail_backtests(rows, horizon=1, holdout_days=56)

    assert captured[0]["date"].tolist() == ["2024-01-01", "2024-01-04"]
    assert captured[0]["observedQuantity"].tolist() == [5, 0]
    from app.services.forecasting.features import regularize_daily_series
    calendar = regularize_daily_series(
        captured[0], missing_date_policy="exclude", start_date="2024-01-01", end_date="2024-01-04"
    )
    assert pd.isna(calendar.loc[calendar["date"] == "2024-01-02", "observed_quantity"]).all()
    assert pd.isna(calendar.loc[calendar["date"] == "2024-01-03", "observed_quantity"]).all()
    assert report.demand_qualified_rows == 2
    assert "sensitive-product-77" not in report.model_dump_json()


def test_inconsistent_flag_is_excluded_and_missing_contract_fails_closed(monkeypatch):
    captured = []
    monkeypatch.setattr(
        adapter,
        "run_product_temporal_backtest",
        lambda series, **kwargs: (captured.append(series.copy()) or _stub_result(kwargs["product_alias"])),
    )
    report = adapter.run_qualified_retail_backtests(
        [_row("2024-01-01", 7, demand_eligible=False)], horizon=1, holdout_days=56
    )
    assert report.demand_qualified_rows == 0
    assert captured[0].empty

    with pytest.raises(ValueError, match="missing required fields"):
        adapter.run_qualified_retail_backtests(
            [{"product_key": "private", "business_date": "2024-01-01", "units_sold": 1}]
        )


def test_pydantic_record_requires_explicit_evidence_fields():
    record = QualifiedDailyRecord(
        product_key="private", business_date="2024-01-01", units_sold=1,
    )
    with pytest.raises(ValueError, match="explicitly supplied fields"):
        adapter.run_qualified_retail_backtests([record])


@pytest.mark.parametrize(
    "overrides",
    [
        {"observation_completeness": "unknown", "demand_eligible": False},
        {"observation_completeness": "incomplete", "demand_eligible": False, "is_censored": True},
        {"availability_status": "unknown", "demand_eligible": False},
        {"availability_status": "partial_availability", "demand_eligible": False, "is_censored": True},
        {"availability_status": "confirmed_stockout", "demand_eligible": False, "is_censored": True},
        {"demand_censoring_status": "suspected_stockout", "demand_eligible": False, "is_censored": True},
        {"demand_censoring_status": "unknown", "demand_eligible": False},
    ],
)
def test_unknown_incomplete_partial_or_censored_evidence_is_excluded(monkeypatch, overrides):
    captured = []
    monkeypatch.setattr(
        adapter,
        "run_product_temporal_backtest",
        lambda series, **kwargs: (captured.append(series.copy()) or _stub_result(kwargs["product_alias"])),
    )
    report = adapter.run_qualified_retail_backtests(
        [_row("2024-01-01", 4, **overrides)], horizon=1, holdout_days=56
    )
    assert report.demand_qualified_rows == 0
    assert captured[0].empty


def test_invalid_date_and_quantity_are_excluded(monkeypatch):
    captured = []
    monkeypatch.setattr(
        adapter,
        "run_product_temporal_backtest",
        lambda series, **kwargs: (captured.append(series.copy()) or _stub_result(kwargs["product_alias"])),
    )
    rows = [
        _row("not-a-date", 3),
        _row("2024-01-01", -1),
        _row("2024-01-02", float("nan")),
    ]
    report = adapter.run_qualified_retail_backtests(rows, horizon=1, holdout_days=56)
    assert report.demand_qualified_rows == 0
    assert captured[0].empty
    assert report.structurally_invalid_rows == 3


def test_invalid_date_reasons_count_each_row_once(monkeypatch):
    monkeypatch.setattr(
        adapter,
        "run_product_temporal_backtest",
        lambda series, **kwargs: _stub_result(kwargs["product_alias"]),
    )
    one = adapter.run_qualified_retail_backtests(
        [_row("bad-date", 1)], horizon=1, holdout_days=56
    )
    several = adapter.run_qualified_retail_backtests(
        [_row("bad-date-a", 1), _row("bad-date-b", 2)], horizon=1, holdout_days=56
    )
    assert one.unqualified_reasons["invalid_business_date"] == 1
    assert several.unqualified_reasons["invalid_business_date"] == 2
    assert several.structurally_invalid_rows == 2
    assert several.raw_daily_rows_received == several.structurally_invalid_rows


def test_mixed_invalid_reasons_and_duplicate_rows_reconcile(monkeypatch):
    monkeypatch.setattr(
        adapter,
        "run_product_temporal_backtest",
        lambda series, **kwargs: _stub_result(kwargs["product_alias"]),
    )
    mixed = adapter.run_qualified_retail_backtests(
        [_row("bad-a", 1), _row("bad-b", 2), _row("2024-01-01", -3)],
        horizon=1,
        holdout_days=56,
    )
    assert mixed.structurally_invalid_rows == 3
    assert mixed.unqualified_reasons["invalid_business_date"] == 2
    assert mixed.unqualified_reasons["invalid_quantity"] == 1
    assert mixed.raw_daily_rows_received == mixed.structurally_invalid_rows

    duplicate_invalid = adapter.run_qualified_retail_backtests(
        [_row("2024-01-01", -3), _row("2024-01-01", 2)],
        horizon=1,
        holdout_days=56,
    )
    assert duplicate_invalid.duplicate_product_date_groups_excluded == 1
    assert duplicate_invalid.duplicate_daily_rows_excluded == 2
    assert duplicate_invalid.structurally_invalid_rows == 0
    assert duplicate_invalid.unqualified_reasons == {"duplicate_product_date_rows": 2}


def test_product_accounting_counts_invalid_row_at_index_zero_once(monkeypatch):
    report, accounts = _capture_product_accounting(monkeypatch, [
        _row("bad-date", 5),
        _row("2024-01-01", 7),
    ])
    account = accounts["product_0001"]
    assert account["raw_daily_rows_received"] == 2
    assert account["structurally_invalid_rows"] == 1
    assert account["structurally_valid_rows"] == 1
    assert account["demand_qualified_rows"] == 1
    assert account["unqualified_rows"] == 0
    assert report.structurally_invalid_rows == 1
    assert report.demand_qualified_rows == 1
    assert account["raw_daily_rows_received"] == (
        account["duplicate_daily_rows_excluded"]
        + account["structurally_invalid_rows"]
        + account["demand_qualified_rows"]
        + account["unqualified_rows"]
    )


def test_product_accounting_counts_later_invalid_row_once_not_by_index(monkeypatch):
    report, accounts = _capture_product_accounting(monkeypatch, [
        _row("2024-01-01", 7),
        _row("2024-01-02", 8),
        _row("2024-01-03", -1),
    ])
    account = accounts["product_0001"]
    assert account["structurally_invalid_rows"] == 1
    assert account["structurally_valid_rows"] == 2
    assert account["demand_qualified_rows"] == 2
    assert account["unqualified_rows"] == 0
    assert report.structurally_invalid_rows == 1
    assert report.demand_qualified_rows == 2


def test_product_accounting_counts_multiple_invalid_rows_exactly(monkeypatch):
    report, accounts = _capture_product_accounting(monkeypatch, [
        _row("bad-date-a", 1),
        _row("2024-01-01", 7),
        _row("bad-date-b", 2),
        _row("2024-01-02", float("inf")),
    ])
    account = accounts["product_0001"]
    assert account["raw_daily_rows_received"] == 4
    assert account["structurally_invalid_rows"] == 3
    assert account["structurally_valid_rows"] == 1
    assert account["demand_qualified_rows"] == 1
    assert account["unqualified_rows"] == 0
    assert report.structurally_invalid_rows == 3
    assert report.raw_daily_rows_received == 4
    assert account["raw_daily_rows_received"] == (
        account["duplicate_daily_rows_excluded"]
        + account["structurally_invalid_rows"]
        + account["demand_qualified_rows"]
        + account["unqualified_rows"]
    )


def test_product_accounting_is_independent_across_products(monkeypatch):
    report, accounts = _capture_product_accounting(monkeypatch, [
        _row("bad-a", 1, product_key="product-a"),
        _row("2024-01-01", 3, product_key="product-a"),
        _row("2024-01-01", 4, product_key="product-b"),
        _row("bad-b", 2, product_key="product-b"),
        _row("2024-01-02", 5, product_key="product-b"),
    ])
    first, second = accounts["product_0001"], accounts["product_0002"]
    assert (first["raw_daily_rows_received"], first["structurally_invalid_rows"],
            first["demand_qualified_rows"], first["unqualified_rows"]) == (2, 1, 1, 0)
    assert (second["raw_daily_rows_received"], second["structurally_invalid_rows"],
            second["demand_qualified_rows"], second["unqualified_rows"]) == (3, 1, 2, 0)
    assert report.structurally_invalid_rows == 2
    assert report.demand_qualified_rows == 3
    assert sum(item["structurally_invalid_rows"] for item in accounts.values()) == report.structurally_invalid_rows
    assert sum(item["demand_qualified_rows"] for item in accounts.values()) == report.demand_qualified_rows


def test_product_accounting_reconciles_invalid_duplicate_qualified_and_unqualified_rows(monkeypatch):
    report, accounts = _capture_product_accounting(monkeypatch, [
        _row("2024-01-01", 1, observation_completeness="unknown", demand_eligible=False),
        _row("2024-01-02", 2),
        _row("2024-01-02", 9),
        _row("bad-date", 3),
        _row("2024-01-03", 4),
    ])
    account = accounts["product_0001"]
    assert account["raw_daily_rows_received"] == 5
    assert account["duplicate_daily_rows_excluded"] == 2
    assert account["structurally_invalid_rows"] == 1
    assert account["structurally_valid_rows"] == 2
    assert account["demand_qualified_rows"] == 1
    assert account["unqualified_rows"] == 1
    assert report.raw_daily_rows_received == 5
    assert report.duplicate_daily_rows_excluded == 2
    assert report.structurally_invalid_rows == 1
    assert report.demand_qualified_rows == 1
    assert report.unqualified_rows == 1
    assert account["raw_daily_rows_received"] == (
        account["duplicate_daily_rows_excluded"]
        + account["structurally_invalid_rows"]
        + account["demand_qualified_rows"]
        + account["unqualified_rows"]
    )


def test_aliases_are_deterministic_and_source_mapping_is_not_serialized(monkeypatch):
    monkeypatch.setattr(
        adapter,
        "run_product_temporal_backtest",
        lambda series, **kwargs: _stub_result(kwargs["product_alias"]),
    )
    records = [
        _row("2024-01-01", 1, product_key="source-z"),
        _row("2024-01-01", 1, product_key="source-a"),
    ]
    first = adapter.run_qualified_retail_backtests(records, horizon=1, holdout_days=56)
    second = adapter.run_qualified_retail_backtests(records, horizon=1, holdout_days=56)
    assert [item.product_key for item in first.product_results] == ["product_0001", "product_0002"]
    assert first.model_dump_json() == second.model_dump_json()
    assert "source-a" not in first.model_dump_json()
    assert "source-z" not in first.model_dump_json()


def test_invalid_only_and_excluded_products_do_not_shift_qualified_product_aliases(monkeypatch):
    prepared_by_alias = {}

    def capture(series, **kwargs):
        prepared_by_alias[kwargs["product_alias"]] = series.copy()
        return _stub_result(kwargs["product_alias"])

    monkeypatch.setattr(adapter, "run_product_temporal_backtest", capture)
    rows = [
        _row("2024-01-01", -1, product_key="aaa-invalid-quantity"),
        _row("not-a-date", 2, product_key="aab-invalid-date"),
        _row("2024-01-02", 1, product_key="aac-duplicate-only"),
        _row("2024-01-02", 2, product_key="aac-duplicate-only"),
        _row("2024-01-03", 4, product_key="aad-excluded-lifecycle", lifecycle_state="discontinued"),
        _row("2024-01-04", 9, product_key="zzz-valid-product"),
    ]

    report = adapter.run_qualified_retail_backtests(rows, horizon=1, holdout_days=56)

    assert list(prepared_by_alias) == [
        "product_0001", "product_0002", "product_0003", "product_0004", "product_0005"
    ]
    assert all(prepared_by_alias[f"product_{index:04d}"].empty for index in range(1, 5))
    assert prepared_by_alias["product_0005"]["date"].tolist() == ["2024-01-04"]
    assert prepared_by_alias["product_0005"]["observedQuantity"].tolist() == [9]
    assert [result.product_key for result in report.product_results] == list(prepared_by_alias)
    serialized = report.model_dump_json()
    for source_key in ("aaa-invalid-quantity", "aab-invalid-date", "aac-duplicate-only", "aad-excluded-lifecycle", "zzz-valid-product"):
        assert source_key not in serialized


@pytest.mark.parametrize("quantity", [True, False])
def test_qualified_record_rejects_boolean_quantity_before_pydantic_coercion(quantity):
    from pydantic import ValidationError

    with pytest.raises(ValidationError, match="not a boolean"):
        QualifiedDailyRecord(
            product_key="private", business_date="2024-01-01", units_sold=quantity,
            observation_completeness="complete", availability_status="available",
            demand_censoring_status="none", demand_eligible=True, is_censored=False,
        )


@pytest.mark.parametrize("quantity", [True, False])
def test_raw_mapping_boolean_quantity_is_invalid(quantity, monkeypatch):
    captured = []
    monkeypatch.setattr(
        adapter,
        "run_product_temporal_backtest",
        lambda series, **kwargs: (captured.append(series.copy()) or _stub_result(kwargs["product_alias"])),
    )
    report = adapter.run_qualified_retail_backtests(
        [_row("2024-01-01", quantity)], horizon=1, holdout_days=56
    )
    assert report.demand_qualified_rows == 0
    assert report.structurally_invalid_rows == 1
    assert captured[0].empty


@pytest.mark.parametrize("quantity", [3, 3.0, "3"])
def test_supported_integer_numeric_quantities_remain_accepted(quantity, monkeypatch):
    captured = []
    monkeypatch.setattr(
        adapter,
        "run_product_temporal_backtest",
        lambda series, **kwargs: (captured.append(series.copy()) or _stub_result(kwargs["product_alias"])),
    )
    report = adapter.run_qualified_retail_backtests(
        [_row("2024-01-01", quantity)], horizon=1, holdout_days=56
    )
    assert report.demand_qualified_rows == 1
    assert captured[0]["observedQuantity"].tolist() == [3]


def test_fractional_quantity_is_not_rounded_into_task9_integer_target(monkeypatch):
    captured = []
    monkeypatch.setattr(
        adapter,
        "run_product_temporal_backtest",
        lambda series, **kwargs: (captured.append(series.copy()) or _stub_result(kwargs["product_alias"])),
    )
    report = adapter.run_qualified_retail_backtests(
        [_row("2024-01-01", 1.5)], horizon=1, holdout_days=56
    )
    assert report.demand_qualified_rows == 0
    assert captured[0].empty
    assert report.unqualified_reasons["fractional_quantity_unsupported_by_task9_series_schema"] == 1


@pytest.mark.parametrize("prediction", [None, float("nan"), -1.0])
def test_tuning_candidate_missing_or_invalid_prediction_fails_without_zero_fill(monkeypatch, prediction):
    import app.services.forecasting.evaluation as evaluation

    start = date(2024, 1, 1)
    rows = [
        {"productId": "product_0001", "date": (start + timedelta(days=i)).isoformat(),
         "observed_quantity": float(i + 1), "is_missing_date": False}
        for i in range(40)
    ]
    validation_day = (start + timedelta(days=35)).isoformat()
    if prediction is None:
        outputs = []
    else:
        outputs = [SimpleNamespace(date=validation_day, predictedQuantityFloat=prediction)]
    monkeypatch.setattr(evaluation, "_dispatch_model_prediction", lambda **kwargs: outputs)

    result = _evaluate_single_candidate(
        model_name="moving_average",
        reg_df=pd.DataFrame(rows),
        fold_splits=[{
            "foldIndex": 0,
            "trainEndDate": (start + timedelta(days=34)).isoformat(),
            "valStartDate": validation_day,
            "valEndDate": validation_day,
            "valDates": [validation_day],
            "valActuals": [4.0],
        }],
        eval_horizon_days=1,
        window_days=7,
        stockout_periods=None,
        stockout_dates=set(),
        missing_date_policy="exclude",
        censor_confirmed_stockouts=True,
        censor_suspected_stockouts=False,
        require_complete_predictions=True,
    )

    assert result.status == "failed"
    assert "omitted or returned an invalid prediction" in (result.reason or "")


def test_shared_evaluator_default_preserves_legacy_missing_prediction_behavior(monkeypatch):
    import app.services.forecasting.evaluation as evaluation
    from app.schemas.dataset import ProductDemandSeries

    start = date(2024, 1, 1)
    observations = [
        {"date": (start + timedelta(days=i)).isoformat(), "observedQuantity": 2, "saleCount": 1}
        for i in range(40)
    ]
    series = ProductDemandSeries(
        productId="online-product", firstObservedDate=observations[0]["date"],
        lastObservedDate=observations[-1]["date"], historySpanDays=40, observationCount=40,
        totalObservedQuantity=80, missingDates=[], observations=observations,
    )
    monkeypatch.setattr(evaluation, "_dispatch_model_prediction", lambda **kwargs: [])

    result = evaluation.evaluate_models_walk_forward(
        series, candidate_models=("moving_average",), eval_horizon_days=1,
        num_folds=1, min_train_days=7,
    )

    assert result.models["moving_average"].status == "evaluated"
    assert result.models["moving_average"].predictedDemandSum == 0.0


def test_holdout_candidate_omission_is_not_scored_as_zero(monkeypatch):
    import benchmarks.retail_backtest_engine as engine

    start = date(2024, 1, 1)
    observations = [
        {"date": (start + timedelta(days=i)).isoformat(), "observedQuantity": 2, "saleCount": 1}
        for i in range(240)
    ]
    from app.schemas.dataset import ProductDemandSeries
    series = ProductDemandSeries(
        productId="product_0001", firstObservedDate=observations[0]["date"],
        lastObservedDate=observations[-1]["date"], historySpanDays=len(observations),
        observationCount=len(observations), totalObservedQuantity=480, missingDates=[],
        observations=observations,
    )
    all_statuses = {row["date"]: "demand_eligible" for row in observations}
    monkeypatch.setattr(engine, "_dispatch_full_model", lambda **kwargs: [])

    result = engine.run_product_temporal_backtest(
        series,
        horizon=1,
        holdout_days=56,
        candidate_models=("moving_average",),
        missing_date_policy="exclude",
        product_alias="product_0001",
        qualification_date_statuses=all_statuses,
        qualification_date_bounds=(observations[0]["date"], observations[-1]["date"]),
    )

    fold = result.holdout_results["moving_average"]
    assert fold.evaluation_status == "failed"
    assert fold.mae is None
    assert fold.candidate_prediction_omissions_count == 1
    assert fold.candidate_unscored_observations_count == 1
    assert fold.excluded_observations_count == 0
    assert fold.predictions[0]["actual"] == 2.0
    assert fold.predictions[0]["is_excluded"] is False
    assert fold.predictions[0]["is_candidate_unscored"] is True
    assert fold.total_horizon_observations == (
        fold.evaluated_observations + fold.censored_observations_count
        + fold.excluded_observations_count + fold.candidate_unscored_observations_count
    )


def _series_and_dates():
    from app.schemas.dataset import ProductDemandSeries

    start = date(2024, 1, 1)
    observations = [
        {"date": (start + timedelta(days=i)).isoformat(), "observedQuantity": i % 5, "saleCount": 1}
        for i in range(240)
    ]
    series = ProductDemandSeries(
        productId="product_0001", firstObservedDate=observations[0]["date"],
        lastObservedDate=observations[-1]["date"], historySpanDays=len(observations),
        observationCount=len(observations), totalObservedQuantity=sum(row["observedQuantity"] for row in observations),
        missingDates=[], observations=observations,
    )
    return series, observations


def test_mixed_holdout_scores_only_eligible_evidence_and_accounts_unknown_dates():
    import benchmarks.retail_backtest_engine as engine

    series, observations = _series_and_dates()
    statuses = {row["date"]: "demand_eligible" for row in observations}
    holdout_start = 184
    statuses[observations[holdout_start + 1]["date"]] = "unqualified"
    statuses[observations[holdout_start + 2]["date"]] = "censored"
    statuses.pop(observations[holdout_start + 3]["date"])

    result = engine.run_product_temporal_backtest(
        series, horizon=7, holdout_days=56, candidate_models=("moving_average",),
        missing_date_policy="exclude", product_alias="product_0001",
        qualification_date_statuses=statuses,
        qualification_date_bounds=(observations[0]["date"], observations[-1]["date"]),
    )
    fold = result.holdout_results["moving_average"]

    assert fold.evaluation_status == "evaluated"
    assert fold.total_horizon_observations == 7
    assert fold.evaluated_observations == 4
    assert fold.censored_observations_count == 1
    assert fold.excluded_observations_count == 2
    assert fold.total_horizon_observations == (
        fold.evaluated_observations + fold.censored_observations_count + fold.excluded_observations_count
    )
    assert result.qualification_accounting["missing_holdout_dates"] == 1
    assert result.qualification_accounting["unqualified_holdout_dates"] == 1


def test_all_unqualified_holdout_returns_null_metrics():
    import benchmarks.retail_backtest_engine as engine

    series, observations = _series_and_dates()
    statuses = {row["date"]: "demand_eligible" for row in observations}
    for row in observations[184:191]:
        statuses[row["date"]] = "unqualified"

    result = engine.run_product_temporal_backtest(
        series, horizon=7, holdout_days=56, candidate_models=("moving_average",),
        missing_date_policy="exclude", product_alias="product_0001",
        qualification_date_statuses=statuses,
        qualification_date_bounds=(observations[0]["date"], observations[-1]["date"]),
    )
    fold = result.holdout_results["moving_average"]
    assert fold.evaluation_status == "insufficient_observations"
    assert fold.mae is None and fold.rmse is None and fold.wape is None
    assert fold.evaluated_observations == 0
    assert fold.excluded_observations_count == 7
    assert result.holdout_winner is None
    assert result.selected_model == result.tuning_selection["selected_model"]


def _holdout_result(name, status, *, wape=None, mae=None, rmse=None):
    return HoldoutFoldResult(
        model_name=name, horizon_days=1, forecast_origin="2024-01-01",
        validation_start_date="2024-01-02", validation_end_date="2024-01-02",
        evaluation_status=status, wape=wape, mae=mae, rmse=rmse,
    )


def test_holdout_winner_ignores_all_insufficient_or_failed_candidates():
    assert _choose_holdout_winner({
        "moving_average": _holdout_result("moving_average", "insufficient_observations"),
        "holt_linear": _holdout_result("holt_linear", "failed"),
    }) is None


def test_holdout_winner_handles_null_metric_candidate_and_zero_demand_metrics():
    assert _choose_holdout_winner({
        "failed": _holdout_result("failed", "failed"),
        "zero_demand": _holdout_result("zero_demand", "evaluated", wape=None, mae=0.0, rmse=0.0),
    }) == "zero_demand"
    assert _choose_holdout_winner({
        "higher_mae": _holdout_result("higher_mae", "evaluated", wape=None, mae=2.0, rmse=2.0),
        "lower_mae": _holdout_result("lower_mae", "evaluated", wape=None, mae=1.0, rmse=1.0),
    }) == "lower_mae"


def test_aggregator_validates_and_excludes_unknown_holdout_actuals():
    fold = HoldoutFoldResult(
        model_name="moving_average", horizon_days=1, forecast_origin="2024-01-01",
        validation_start_date="2024-01-02", validation_end_date="2024-01-04",
        total_horizon_observations=3, evaluated_observations=1,
        censored_observations_count=1, excluded_observations_count=1,
        actual_demand_sum=2.0,
        predictions=[
            {"date": "2024-01-02", "actual": 2.0, "predictedQuantityFloat": 1.0, "is_censored": False},
            {"date": "2024-01-03", "actual": None, "predictedQuantityFloat": None, "is_censored": True},
            {"date": "2024-01-04", "actual": None, "predictedQuantityFloat": None, "is_censored": False, "is_excluded": True},
        ],
    )
    population, reason = _evaluation_population(fold)
    assert reason is None
    assert population == [("2024-01-02", 2.0, False), ("2024-01-03", None, True)]


def test_candidate_execution_failure_keeps_qualified_actuals_unscored(monkeypatch):
    import benchmarks.retail_backtest_engine as engine

    series, observations = _series_and_dates()
    statuses = {row["date"]: "demand_eligible" for row in observations}
    statuses[observations[185]["date"]] = "unqualified"
    statuses[observations[186]["date"]] = "censored"
    statuses.pop(observations[187]["date"])
    monkeypatch.setattr(engine, "_dispatch_full_model", lambda **kwargs: (_ for _ in ()).throw(RuntimeError("private id")))

    result = engine.run_product_temporal_backtest(
        series, horizon=7, holdout_days=56, candidate_models=("moving_average",),
        missing_date_policy="exclude", product_alias="product_0001",
        qualification_date_statuses=statuses,
        qualification_date_bounds=(observations[0]["date"], observations[-1]["date"]),
    )
    fold = result.holdout_results["moving_average"]
    assert fold.evaluation_status == "failed"
    assert fold.candidate_unscored_observations_count == 4
    assert fold.excluded_observations_count == 2
    assert fold.censored_observations_count == 1
    assert fold.total_horizon_observations == 4 + 2 + 1
    assert sum(row["is_candidate_unscored"] for row in fold.predictions) == 4
    assert sum(row["is_excluded"] for row in fold.predictions) == 2
    assert sum(row["is_censored"] for row in fold.predictions) == 1
    assert "private id" not in (fold.reason or "")


def test_invalid_holdout_prediction_is_candidate_unscored_not_evidence_excluded(monkeypatch):
    import benchmarks.retail_backtest_engine as engine

    series, observations = _series_and_dates()
    statuses = {row["date"]: "demand_eligible" for row in observations}
    invalid_date = observations[184]["date"]
    monkeypatch.setattr(
        engine, "_dispatch_full_model",
        lambda **kwargs: [SimpleNamespace(date=invalid_date, predictedQuantityFloat=float("nan"))],
    )
    result = engine.run_product_temporal_backtest(
        series, horizon=1, holdout_days=56, candidate_models=("moving_average",),
        missing_date_policy="exclude", product_alias="product_0001",
        qualification_date_statuses=statuses,
        qualification_date_bounds=(observations[0]["date"], observations[-1]["date"]),
    )
    fold = result.holdout_results["moving_average"]
    assert fold.evaluation_status == "failed"
    assert fold.candidate_invalid_predictions_count == 1
    assert fold.candidate_unscored_observations_count == 1
    assert fold.excluded_observations_count == 0
    assert fold.predictions[0]["actual"] == observations[184]["observedQuantity"]
    assert fold.predictions[0]["is_candidate_unscored"] is True


def test_aggregator_reconciles_candidate_unscored_detail_separately():
    fold = HoldoutFoldResult(
        model_name="moving_average", horizon_days=1, forecast_origin="2024-01-01",
        validation_start_date="2024-01-02", validation_end_date="2024-01-04",
        total_horizon_observations=3, evaluated_observations=0,
        censored_observations_count=0, excluded_observations_count=1,
        candidate_unscored_observations_count=2,
        predictions=[
            {"date": "2024-01-02", "actual": 2.0, "predictedQuantityFloat": None,
             "is_censored": False, "is_excluded": False, "is_candidate_unscored": True},
            {"date": "2024-01-03", "actual": None, "predictedQuantityFloat": None,
             "is_censored": False, "is_excluded": True, "is_candidate_unscored": False},
            {"date": "2024-01-04", "actual": 3.0, "predictedQuantityFloat": None,
             "is_censored": False, "is_excluded": False, "is_candidate_unscored": True},
        ],
    )
    population, reason = _evaluation_population(fold)
    assert reason is None
    assert population == []
