from __future__ import annotations

from datetime import date, timedelta
import json
from benchmarks.retail_evaluation_pipeline import evaluate_qualified_retail_models


def _qualified_rows(product_count: int = 5, days: int = 280):
    start = date(2024, 1, 1)
    rows = []
    for product in range(product_count):
        for offset in range(days):
            weekly_profile = (0, 2, 5, 8, 5, 2, 0)
            quantity = 20 + product + weekly_profile[offset % 7]
            rows.append({
                "product_key": f"private-product-{product}",
                "business_date": (start + timedelta(days=offset)).isoformat(),
                "units_sold": quantity,
                "observation_completeness": "complete",
                "availability_status": "available",
                "demand_censoring_status": "none",
                "demand_eligible": True,
                "is_censored": False,
            })
    return rows


def test_end_to_end_pipeline_qualifies_selects_bootstraps_and_records_settings():
    result = evaluate_qualified_retail_models(
        _qualified_rows(),
        horizon=7,
        holdout_days=56,
        candidate_models=("moving_average", "seasonal_naive"),
        min_successful_folds=1,
        bootstrap_replicates=100,
        bootstrap_seed=9182,
        min_paired_products=3,
    )

    assert result.qualification_backtest.products_backtested == 5
    assert result.qualification_backtest.demand_qualified_rows > 0
    assert result.aggregate_evaluation.total_products_evaluated == 5
    assert result.statistical_evaluation.bootstrap_seed == 9182
    assert result.statistical_evaluation.number_of_paired_products >= 3
    assert result.evaluation_settings["selection_evidence"] == "chronological tuning partition only"
    assert result.evaluation_settings["statistical_evidence"] == "paired frozen holdout product totals"
    assert all(
        product.boundaries.tuning_end_date < product.boundaries.holdout_start_date
        for product in result.qualification_backtest.product_results
    )
    assert all(
        product.selected_model is None or product.selected_model in ("moving_average", "seasonal_naive")
        for product in result.qualification_backtest.product_results
    )
    assert result.statistical_evaluation.number_of_paired_products + result.statistical_evaluation.number_of_excluded_products >= 5
    serialized = result.aggregate_evaluation.model_dump_json()
    assert "private-product-" not in serialized

    repeated = evaluate_qualified_retail_models(
        _qualified_rows(),
        horizon=7,
        holdout_days=56,
        candidate_models=("moving_average", "seasonal_naive"),
        min_successful_folds=1,
        bootstrap_replicates=100,
        bootstrap_seed=9182,
        min_paired_products=3,
    )
    assert repeated.statistical_evaluation.model_dump() == result.statistical_evaluation.model_dump()
    assert repeated.aggregate_evaluation.model_dump() == result.aggregate_evaluation.model_dump()


def test_offline_pipeline_cli_writes_reviewable_report_without_overwriting(tmp_path):
    from benchmarks.retail_evaluation_pipeline import main
    input_path = tmp_path / "qualified-evidence.json"
    output_path = tmp_path / "evaluation-report.json"
    input_path.write_text(json.dumps(_qualified_rows()), encoding="utf-8")
    args = [
        "--input", str(input_path), "--output", str(output_path),
        "--candidate-models", "moving_average", "seasonal_naive",
        "--bootstrap-replicates", "100", "--bootstrap-seed", "9182",
        "--min-paired-products", "3",
    ]
    assert main(args) == 0
    report = json.loads(output_path.read_text(encoding="utf-8"))
    assert report["evaluation_settings"]["bootstrap_seed"] == 9182
    assert report["evaluation_settings"]["selection_evidence"] == "chronological tuning partition only"
    import pytest
    with pytest.raises(FileExistsError):
        main(args)
