"""Comprehensive test suite for Statistical Confidence & Paired Product-Level Bootstrap (Task 9 Phase D)."""

from __future__ import annotations

import math
import pytest
from datetime import date, timedelta

from benchmarks.retail_statistical_validation import (
    DEFAULT_BOOTSTRAP_REPLICATES,
    DEFAULT_BOOTSTRAP_SEED,
    BootstrapConfidenceIntervalReport,
    ModelObservationDetail,
    ModelObservationDetail,
    PairedObservationDetail,
    PairedProductObservation,
    calculate_paired_product_bootstrap_ci,
    _linear_percentile,
)


def _paired_details(actual: float, base_error: float, candidate_error: float, count: int):
    per_actual = actual / count
    return [
        PairedObservationDetail(
            business_date=(date(2023, 1, 1) + timedelta(days=index)).isoformat(),
            actual_demand=per_actual,
            baseline_prediction=per_actual + base_error / count,
            candidate_prediction=per_actual + candidate_error / count,
        )
        for index in range(count)
    ]


def _make_paired_cohort(
    n_products: int,
    base_actual: float = 100.0,
    base_err_ratio: float = 0.20,  # 20% baseline WAPE
    cand_err_ratio: float = 0.10,  # 10% candidate WAPE (improvement)
) -> list[PairedProductObservation]:
    """Helper to generate consistent paired product holdout observations."""
    pairs = []
    for i in range(n_products):
        actual = base_actual + (i * 10.0)
        base_err = actual * base_err_ratio
        cand_err = actual * cand_err_ratio
        pairs.append(
            PairedProductObservation(
                product_key=f"PROD_{i:04d}",
                baseline_actual_demand=actual,
                baseline_abs_error=base_err,
                candidate_actual_demand=actual,
                candidate_abs_error=cand_err,
                evaluated_observations=14,
                observation_details=_paired_details(actual, base_err, cand_err, 14),
            )
        )
    return pairs


# 1. Candidate clearly better than baseline (CI excludes zero, significant positive improvement)
def test_candidate_clearly_better_than_baseline():
    # 20 products, baseline error = 25%, candidate error = 10% -> 15% absolute improvement
    pairs = _make_paired_cohort(20, base_actual=100.0, base_err_ratio=0.25, cand_err_ratio=0.10)
    rep: BootstrapConfidenceIntervalReport = calculate_paired_product_bootstrap_ci(
        pairs,
        num_replicates=500,
        seed=1234,
    )

    assert rep.number_of_paired_products == 20
    assert rep.number_of_excluded_products == 0
    assert rep.baseline_pooled_wape == 25.0
    assert rep.candidate_pooled_wape == 10.0
    assert rep.absolute_wape_improvement == 15.0
    assert rep.relative_wape_improvement_pct == 60.0
    assert rep.ci_lower_bound is not None and rep.ci_upper_bound is not None
    # Lower bound must be strictly greater than 0
    assert rep.ci_lower_bound > 0.0
    assert rep.ci_excludes_zero is True
    assert rep.is_statistically_significant is True
    assert "Statistically significant improvement" in rep.statistical_conclusion


# 2. Candidate clearly worse than baseline (CI excludes zero on negative side)
def test_candidate_clearly_worse_than_baseline():
    # 20 products, baseline error = 10%, candidate error = 25% -> -15% improvement (regression)
    pairs = _make_paired_cohort(20, base_actual=100.0, base_err_ratio=0.10, cand_err_ratio=0.25)
    rep = calculate_paired_product_bootstrap_ci(pairs, num_replicates=500, seed=1234)

    assert rep.absolute_wape_improvement == -15.0
    assert rep.ci_upper_bound is not None
    assert rep.ci_upper_bound < 0.0
    assert rep.ci_excludes_zero is True
    assert rep.is_statistically_significant is True
    assert "Statistically significant regression" in rep.statistical_conclusion


# 3. No measurable improvement / CI includes zero
def test_candidate_no_measurable_difference_ci_includes_zero():
    # 20 products with near-identical performance (half slightly better, half slightly worse)
    pairs = []
    for i in range(20):
        actual = 100.0 + i * 5.0
        if i % 2 == 0:
            b_err, c_err = actual * 0.15, actual * 0.14
        else:
            b_err, c_err = actual * 0.14, actual * 0.15
        pairs.append(
            PairedProductObservation(
                product_key=f"PROD_{i:04d}",
                baseline_actual_demand=actual,
                baseline_abs_error=b_err,
                candidate_actual_demand=actual,
                candidate_abs_error=c_err,
                evaluated_observations=7,
                observation_details=_paired_details(actual, b_err, c_err, 7),
            )
        )

    rep = calculate_paired_product_bootstrap_ci(pairs, num_replicates=500, seed=1234)
    assert rep.ci_lower_bound is not None and rep.ci_upper_bound is not None
    # CI spans across zero
    assert rep.ci_lower_bound <= 0.0 <= rep.ci_upper_bound
    assert rep.ci_excludes_zero is False
    assert rep.is_statistically_significant is False
    assert "No statistically significant difference" in rep.statistical_conclusion


# 4. Insufficient product sample size (< min_products = 5)
def test_insufficient_product_sample_size():
    # Only 3 products (< 5)
    pairs = _make_paired_cohort(3)
    rep = calculate_paired_product_bootstrap_ci(pairs, min_products=5)

    assert rep.number_of_paired_products == 3
    assert rep.bootstrap_replicates_valid == 0
    assert "Insufficient sample size" in rep.statistical_conclusion
    assert rep.insufficient_evidence_reason is not None
    assert "less than minimum required (5)" in rep.insufficient_evidence_reason


# 5. Zero total actual demand handling
def test_zero_total_actual_demand():
    pairs = [
        PairedProductObservation(
            product_key=f"P_ZERO_{i}",
            baseline_actual_demand=0.0,
            baseline_abs_error=5.0,
            candidate_actual_demand=0.0,
            candidate_abs_error=4.0,
            evaluated_observations=7,
            observation_details=_paired_details(0.0, 5.0, 4.0, 7),
        )
        for i in range(10)
    ]
    rep = calculate_paired_product_bootstrap_ci(pairs)
    assert rep.baseline_pooled_wape is None
    assert rep.candidate_pooled_wape is None
    assert rep.absolute_wape_improvement is None
    assert "Total actual demand is zero" in rep.statistical_conclusion


# 6. Exclusion tracking: unmatched or divergent actual demand between models
def test_exclusion_tracking_divergent_demand():
    pairs = _make_paired_cohort(10)
    # Tamper with product 0 so actual demand diverges
    pairs.append(
        PairedProductObservation(
            product_key="P_DIVERGENT",
            baseline_actual_demand=100.0,
            baseline_abs_error=10.0,
            candidate_actual_demand=120.0,  # Divergent!
            candidate_abs_error=10.0,
            evaluated_observations=7,
            baseline_observation_details=[
                ModelObservationDetail(
                    business_date=(date(2023, 2, 1) + timedelta(days=i)).isoformat(),
                    actual_demand=100.0 / 7,
                    prediction=100.0 / 7 + 10.0 / 7,
                ) for i in range(7)
            ],
            candidate_observation_details=[
                ModelObservationDetail(
                    business_date=(date(2023, 2, 1) + timedelta(days=i)).isoformat(),
                    actual_demand=120.0 / 7,
                    prediction=120.0 / 7 + 10.0 / 7,
                ) for i in range(7)
            ],
        )
    )
    # Add non-finite product
    pairs.append(
        PairedProductObservation(
            product_key="P_NAN",
            baseline_actual_demand=100.0,
            baseline_abs_error=float("nan"),  # NaN error!
            candidate_actual_demand=100.0,
            candidate_abs_error=10.0,
            evaluated_observations=7,
        )
    )

    rep = calculate_paired_product_bootstrap_ci(pairs)
    assert rep.number_of_paired_products == 10
    assert rep.number_of_excluded_products == 2
    assert "different_actual_demand_population" in rep.exclusion_reasons
    assert "non_finite_or_negative_metric_values" in rep.exclusion_reasons


# 7. Identical model predictions (improvement = 0 everywhere)
def test_identical_model_predictions():
    pairs = [
        PairedProductObservation(
            product_key=f"P_{i}",
            baseline_actual_demand=100.0,
            baseline_abs_error=15.0,
            candidate_actual_demand=100.0,
            candidate_abs_error=15.0,
            evaluated_observations=7,
            observation_details=_paired_details(100.0, 15.0, 15.0, 7),
        )
        for i in range(10)
    ]
    rep = calculate_paired_product_bootstrap_ci(pairs, num_replicates=500, seed=7308)
    assert rep.absolute_wape_improvement == 0.0
    assert rep.ci_lower_bound == 0.0
    assert rep.ci_upper_bound == 0.0
    assert rep.ci_excludes_zero is False
    assert rep.is_statistically_significant is False


# 8. Deterministic reproducibility with identical seed
def test_deterministic_reproducibility():
    pairs = _make_paired_cohort(15, base_err_ratio=0.20, cand_err_ratio=0.15)
    rep1 = calculate_paired_product_bootstrap_ci(pairs, num_replicates=500, seed=9999)
    rep2 = calculate_paired_product_bootstrap_ci(pairs, num_replicates=500, seed=9999)

    assert rep1.ci_lower_bound == rep2.ci_lower_bound
    assert rep1.ci_upper_bound == rep2.ci_upper_bound
    assert rep1.absolute_wape_improvement == rep2.absolute_wape_improvement


# 9. Privacy check: Ensure aggregate statistical report contains zero raw product keys
def test_privacy_report_no_raw_product_keys():
    pairs = [
        PairedProductObservation(
            product_key=f"SECRET_RETAIL_UUID_{i:04d}",
            baseline_actual_demand=100.0,
            baseline_abs_error=20.0,
            candidate_actual_demand=100.0,
            candidate_abs_error=15.0,
            evaluated_observations=14,
            observation_details=_paired_details(100.0, 20.0, 15.0, 14),
        )
        for i in range(10)
    ]
    rep = calculate_paired_product_bootstrap_ci(pairs, num_replicates=200)
    dump_str = str(rep.model_dump())
    assert "SECRET_RETAIL_UUID" not in dump_str
    assert rep.number_of_paired_products == 10



# 10. Observation alignment & date mismatch exclusion test
def test_observation_alignment_and_date_mismatch():
    from benchmarks.retail_statistical_validation import PairedObservationDetail

    # Product 1: Correctly aligned details across 3 dates
    details_valid = [
        PairedObservationDetail(business_date="2023-01-01", actual_demand=10.0, baseline_prediction=12.0, candidate_prediction=11.0),
        PairedObservationDetail(business_date="2023-01-02", actual_demand=20.0, baseline_prediction=22.0, candidate_prediction=21.0),
        PairedObservationDetail(business_date="2023-01-03", actual_demand=30.0, baseline_prediction=32.0, candidate_prediction=31.0),
    ]
    p_valid = PairedProductObservation(
        product_key="P_ALIGNED",
        baseline_actual_demand=60.0,
        baseline_abs_error=6.0,
        candidate_actual_demand=60.0,
        candidate_abs_error=3.0,
        evaluated_observations=3,
        observation_details=details_valid,
    )

    # Product 2: Duplicate dates in observation details
    details_duplicate_dates = [
        PairedObservationDetail(business_date="2023-01-01", actual_demand=10.0, baseline_prediction=12.0, candidate_prediction=11.0),
        PairedObservationDetail(business_date="2023-01-01", actual_demand=10.0, baseline_prediction=12.0, candidate_prediction=11.0),  # Duplicate!
    ]
    p_duplicate = PairedProductObservation(
        product_key="P_DUP",
        baseline_actual_demand=20.0,
        baseline_abs_error=4.0,
        candidate_actual_demand=20.0,
        candidate_abs_error=2.0,
        evaluated_observations=2,
        observation_details=details_duplicate_dates,
    )

    # Product 3: Non-finite observation value
    details_non_finite = [
        PairedObservationDetail(business_date="2023-01-01", actual_demand=float("nan"), baseline_prediction=12.0, candidate_prediction=11.0),
    ]
    p_nan = PairedProductObservation(
        product_key="P_NAN_DET",
        baseline_actual_demand=10.0,
        baseline_abs_error=2.0,
        candidate_actual_demand=10.0,
        candidate_abs_error=1.0,
        evaluated_observations=1,
        observation_details=details_non_finite,
    )

    # Add 5 valid products to satisfy minimum sample size
    cohort = [p_valid] + _make_paired_cohort(5) + [p_duplicate, p_nan]
    rep = calculate_paired_product_bootstrap_ci(cohort, num_replicates=200)

    assert rep.number_of_paired_products == 6
    assert rep.number_of_excluded_products == 2
    assert "duplicate_observation_dates_in_pair" in rep.exclusion_reasons
    assert "non_finite_or_negative_observation_values_in_pair" in rep.exclusion_reasons


# 11. Zero-demand replicate tracking and >50% invalid replicates test
def test_zero_demand_replicates_tracking_and_excessive_inconclusive():
    # Construct a cohort where 4 out of 5 products have 0 actual demand, and only 1 has demand
    # Resampling will produce many bootstrap replicates with ONLY zero-demand products
    pairs = [
        PairedProductObservation(product_key="P_ZERO_1", baseline_actual_demand=0.0, baseline_abs_error=2.0, candidate_actual_demand=0.0, candidate_abs_error=1.0, evaluated_observations=7, observation_details=_paired_details(0, 2, 1, 7)),
        PairedProductObservation(product_key="P_ZERO_2", baseline_actual_demand=0.0, baseline_abs_error=2.0, candidate_actual_demand=0.0, candidate_abs_error=1.0, evaluated_observations=7, observation_details=_paired_details(0, 2, 1, 7)),
        PairedProductObservation(product_key="P_ZERO_3", baseline_actual_demand=0.0, baseline_abs_error=2.0, candidate_actual_demand=0.0, candidate_abs_error=1.0, evaluated_observations=7, observation_details=_paired_details(0, 2, 1, 7)),
        PairedProductObservation(product_key="P_ZERO_4", baseline_actual_demand=0.0, baseline_abs_error=2.0, candidate_actual_demand=0.0, candidate_abs_error=1.0, evaluated_observations=7, observation_details=_paired_details(0, 2, 1, 7)),
        PairedProductObservation(product_key="P_POS_1", baseline_actual_demand=50.0, baseline_abs_error=5.0, candidate_actual_demand=50.0, candidate_abs_error=4.0, evaluated_observations=7, observation_details=_paired_details(50, 5, 4, 7)),
    ]

    # Probability of drawing ALL zero-demand products in a sample of 5: (4/5)^5 = 0.32768 (~33%)
    rep = calculate_paired_product_bootstrap_ci(pairs, num_replicates=1000, seed=7308)
    assert rep.zero_demand_replicates_skipped > 0
    assert rep.bootstrap_replicates_valid < 1000
    assert rep.valid_replicate_pct == round((rep.bootstrap_replicates_valid / 1000) * 100.0, 2)
    # The report must explicitly document the methodological note
    assert any("temporal autocorrelation" in note for note in rep.methodological_notes)


@pytest.mark.parametrize(
    "kwargs",
    [
        {"num_replicates": True},
        {"num_replicates": 99.5},
        {"min_products": True},
        {"min_products": 0},
        {"seed": True},
        {"confidence_level": 0.5},
        {"confidence_level": 1.0},
        {"confidence_level": float("nan")},
        {"confidence_level": float("inf")},
    ],
)
def test_bootstrap_rejects_invalid_parameters(kwargs):
    with pytest.raises(ValueError):
        calculate_paired_product_bootstrap_ci(_make_paired_cohort(5), **kwargs)


@pytest.mark.parametrize(
    "confidence_level",
    [
        pytest.param(10**10000, id="oversized-positive-integer"),
        pytest.param(-(10**10000), id="oversized-negative-integer"),
        pytest.param(1e308, id="large-finite-float-out-of-range"),
    ],
)
def test_bootstrap_rejects_oversized_confidence_levels_with_controlled_error(
    confidence_level,
):
    with pytest.raises(ValueError, match="confidence_level must be between 0.5 and 1.0"):
        calculate_paired_product_bootstrap_ci(
            _make_paired_cohort(5),
            num_replicates=100,
            confidence_level=confidence_level,
        )


@pytest.mark.parametrize("confidence_level", [0.9, 0.95, 0.99])
def test_bootstrap_valid_confidence_levels_preserve_reproducible_calculation(
    confidence_level,
):
    pairs = _make_paired_cohort(8)
    first = calculate_paired_product_bootstrap_ci(
        pairs, num_replicates=200, confidence_level=confidence_level, seed=91,
    )
    second = calculate_paired_product_bootstrap_ci(
        pairs, num_replicates=200, confidence_level=confidence_level, seed=91,
    )
    assert first.confidence_level_pct == confidence_level * 100.0
    assert first.ci_lower_bound == second.ci_lower_bound
    assert first.ci_upper_bound == second.ci_upper_bound
    assert first.relative_wape_improvement_pct == second.relative_wape_improvement_pct


def test_bootstrap_rejects_boolean_or_negative_observation_counts():
    with pytest.raises(Exception):
        PairedProductObservation(
            product_key="P_BOOL", baseline_actual_demand=10, baseline_abs_error=1,
            candidate_actual_demand=10, candidate_abs_error=1, evaluated_observations=True,
        )
    with pytest.raises(Exception):
        PairedProductObservation(
            product_key="P_NEG", baseline_actual_demand=10, baseline_abs_error=1,
            candidate_actual_demand=10, candidate_abs_error=1, evaluated_observations=1,
            censored_observations=-1,
        )


def test_duplicate_product_keys_are_excluded_instead_of_overweighted():
    duplicated = _make_paired_cohort(1)[0].model_copy(update={"product_key": "P_DUP"})
    pairs = [duplicated, duplicated] + _make_paired_cohort(5)
    report = calculate_paired_product_bootstrap_ci(pairs, num_replicates=100)
    assert report.number_of_paired_products == 5
    assert report.number_of_excluded_products == 2
    assert report.exclusion_reasons["duplicate_product_key"] == 2


def test_detailed_observations_validate_dates_counts_totals_and_signs():
    good = PairedObservationDetail(
        business_date="2023-01-01", actual_demand=10, baseline_prediction=12, candidate_prediction=11
    )
    base = _make_paired_cohort(5)
    invalid = PairedProductObservation(
        product_key="P_DETAILS", baseline_actual_demand=11, baseline_abs_error=2,
        candidate_actual_demand=11, candidate_abs_error=1, evaluated_observations=1,
        observation_details=[good],
    )
    report = calculate_paired_product_bootstrap_ci(base + [invalid], num_replicates=100)
    assert report.number_of_paired_products == 5
    assert report.exclusion_reasons["mismatched_detailed_actual_demand_total"] == 1

    negative_detail = PairedObservationDetail(
        business_date="2023-01-02", actual_demand=1, baseline_prediction=-1, candidate_prediction=1
    )
    negative = PairedProductObservation(
        product_key="P_NEG_DETAIL", baseline_actual_demand=1, baseline_abs_error=2,
        candidate_actual_demand=1, candidate_abs_error=0, evaluated_observations=1,
        observation_details=[negative_detail],
    )
    report = calculate_paired_product_bootstrap_ci(base + [negative], num_replicates=100)
    assert report.exclusion_reasons["non_finite_or_negative_observation_values_in_pair"] == 1


def test_detailed_censored_and_evaluated_counts_must_reconcile():
    details = [
        PairedObservationDetail(
            business_date="2023-01-01", actual_demand=10, baseline_prediction=12,
            candidate_prediction=11, is_censored=False,
        ),
        PairedObservationDetail(
            business_date="2023-01-02", actual_demand=20, baseline_prediction=25,
            candidate_prediction=24, is_censored=True,
        ),
    ]
    pair = PairedProductObservation(
        product_key="P_CENSOR", baseline_actual_demand=10, baseline_abs_error=2,
        candidate_actual_demand=10, candidate_abs_error=1, evaluated_observations=1,
        censored_observations=0, observation_details=details,
    )
    report = calculate_paired_product_bootstrap_ci(_make_paired_cohort(5) + [pair], num_replicates=100)
    assert report.exclusion_reasons["mismatched_observation_detail_count"] == 1


def test_bootstrap_uses_requested_confidence_level_and_regression_significance():
    report = calculate_paired_product_bootstrap_ci(
        _make_paired_cohort(10, base_err_ratio=0.10, cand_err_ratio=0.25),
        num_replicates=200, confidence_level=0.90,
    )
    assert report.confidence_level_pct == 90.0
    assert "90% CI" in report.statistical_conclusion
    assert "95% CI" not in report.statistical_conclusion
    assert report.ci_upper_bound is not None and report.ci_upper_bound < 0
    assert report.is_statistically_significant is True


def test_bootstrap_percentile_uses_type_seven_linear_interpolation():
    assert _linear_percentile([0.0, 10.0], 25.0) == 2.5


def test_bootstrap_excludes_legacy_aggregate_only_pairs():
    pairs = _make_paired_cohort(5)
    legacy = pairs[0].model_copy(update={
        "product_key": "LEGACY_NO_DETAILS",
        "observation_details": [],
    })
    report = calculate_paired_product_bootstrap_ci(pairs[1:] + [legacy], num_replicates=100)
    assert report.number_of_paired_products == 4
    assert report.number_of_excluded_products == 1
    assert report.exclusion_reasons == {"missing_observation_details": 1}


def test_separately_supplied_model_details_must_have_same_dates_and_actuals():
    baseline = [ModelObservationDetail(
        business_date="2023-03-01", actual_demand=10, prediction=12,
    )]
    candidate_different_date = [ModelObservationDetail(
        business_date="2023-03-02", actual_demand=10, prediction=11,
    )]
    date_mismatch = PairedProductObservation(
        product_key="DATE_MISMATCH", baseline_actual_demand=10, baseline_abs_error=2,
        candidate_actual_demand=10, candidate_abs_error=1, evaluated_observations=1,
        baseline_observation_details=baseline,
        candidate_observation_details=candidate_different_date,
    )
    base = _make_paired_cohort(5)
    report = calculate_paired_product_bootstrap_ci(base + [date_mismatch], num_replicates=100)
    assert report.exclusion_reasons["different_observation_dates_between_models"] == 1

    candidate_different_actual = [ModelObservationDetail(
        business_date="2023-03-01", actual_demand=11, prediction=12,
    )]
    actual_mismatch = date_mismatch.model_copy(update={
        "product_key": "ACTUAL_MISMATCH",
        "candidate_observation_details": candidate_different_actual,
    })
    report = calculate_paired_product_bootstrap_ci(base + [actual_mismatch], num_replicates=100)
    assert report.exclusion_reasons["different_actual_demand_population"] == 1


def test_bootstrap_rejects_mismatched_evaluated_and_censored_counts():
    pair = PairedProductObservation(
        product_key="COUNT_MISMATCH", baseline_actual_demand=10, baseline_abs_error=2,
        candidate_actual_demand=10, candidate_abs_error=1, evaluated_observations=2,
        censored_observations=0,
        observation_details=[PairedObservationDetail(
            business_date="2023-03-01", actual_demand=10,
            baseline_prediction=12, candidate_prediction=11,
        )],
    )
    report = calculate_paired_product_bootstrap_ci(
        _make_paired_cohort(5) + [pair], num_replicates=100,
    )
    assert report.exclusion_reasons["mismatched_observation_detail_count"] == 1


def test_bootstrap_rejects_mismatched_censored_count():
    pair = PairedProductObservation(
        product_key="CENSOR_COUNT_MISMATCH", baseline_actual_demand=10, baseline_abs_error=2,
        candidate_actual_demand=10, candidate_abs_error=1, evaluated_observations=1,
        censored_observations=1,
        observation_details=[PairedObservationDetail(
            business_date="2023-03-01", actual_demand=10,
            baseline_prediction=12, candidate_prediction=11,
        )],
    )
    report = calculate_paired_product_bootstrap_ci(
        _make_paired_cohort(5) + [pair], num_replicates=100,
    )
    assert report.exclusion_reasons["mismatched_observation_detail_count"] == 1


@pytest.mark.parametrize(("base_error", "candidate_error", "direction"), [
    (1.0, 0.999, "improvement"),
    (0.999, 1.0, "regression"),
])
def test_bootstrap_ci_retains_sign_when_bounds_are_below_two_decimal_precision(
    base_error, candidate_error, direction,
):
    pairs = [
        PairedProductObservation(
            product_key=f"TINY_{index}",
            baseline_actual_demand=100_000_000.0,
            baseline_abs_error=base_error,
            candidate_actual_demand=100_000_000.0,
            candidate_abs_error=candidate_error,
            evaluated_observations=1,
            observation_details=_paired_details(
                100_000_000.0, base_error, candidate_error, 1,
            ),
        ) for index in range(5)
    ]
    report = calculate_paired_product_bootstrap_ci(pairs, num_replicates=100)
    assert report.ci_excludes_zero is True
    assert report.is_statistically_significant is True
    if direction == "improvement":
        assert report.ci_lower_bound > 0
        assert "Statistically significant improvement" in report.statistical_conclusion
    else:
        assert report.ci_upper_bound < 0
        assert "Statistically significant regression" in report.statistical_conclusion
    assert "0.00%" not in report.statistical_conclusion


def test_bootstrap_returns_insufficient_evidence_when_full_sample_totals_overflow():
    pairs = []
    for index in range(5):
        pairs.append(PairedProductObservation(
            product_key=f"HUGE_{index}",
            baseline_actual_demand=1e308,
            baseline_abs_error=1e307,
            candidate_actual_demand=1e308,
            candidate_abs_error=5e306,
            evaluated_observations=1,
            observation_details=[PairedObservationDetail(
                business_date=f"2024-01-0{index + 1}", actual_demand=1e308,
                baseline_prediction=1.1e308, candidate_prediction=1.05e308,
            )],
        ))
    report = calculate_paired_product_bootstrap_ci(pairs, num_replicates=100)
    assert not report.is_ci_usable
    assert report.baseline_pooled_wape is None
    assert "not representable" in report.statistical_conclusion


def test_bootstrap_returns_insufficient_evidence_when_wape_ratio_overflows():
    pairs = []
    for index in range(5):
        pairs.append(PairedProductObservation(
            product_key=f"RATIO_{index}",
            baseline_actual_demand=1e-300,
            baseline_abs_error=2e307,
            candidate_actual_demand=1e-300,
            candidate_abs_error=1e307,
            evaluated_observations=1,
            observation_details=[PairedObservationDetail(
                business_date=f"2024-04-0{index + 1}", actual_demand=1e-300,
                baseline_prediction=2e307, candidate_prediction=1e307,
            )],
        ))
    report = calculate_paired_product_bootstrap_ci(pairs, num_replicates=100)
    assert not report.is_ci_usable
    assert report.baseline_pooled_wape is None
    assert "WAPE is not representable" in report.statistical_conclusion


def test_bootstrap_returns_insufficient_evidence_when_relative_improvement_overflows():
    pairs = []
    for index in range(5):
        pairs.append(PairedProductObservation(
            product_key=f"RELATIVE_{index}",
            baseline_actual_demand=1e-300,
            baseline_abs_error=1e-323,
            candidate_actual_demand=1e-300,
            candidate_abs_error=1e-8,
            evaluated_observations=1,
            observation_details=[PairedObservationDetail(
                business_date=f"2024-05-0{index + 1}", actual_demand=1e-300,
                baseline_prediction=1e-300, candidate_prediction=1e-8,
            )],
        ))
    report = calculate_paired_product_bootstrap_ci(
        pairs, num_replicates=100, min_products=1,
    )
    assert not report.is_ci_usable
    assert report.relative_wape_improvement_pct is None
    assert "derived improvement is not representable" in report.statistical_conclusion


def test_bootstrap_excludes_detail_totals_that_overflow():
    pair = PairedProductObservation(
        product_key="DETAIL_OVERFLOW", baseline_actual_demand=1e308,
        baseline_abs_error=1e307, candidate_actual_demand=1e308,
        candidate_abs_error=5e306, evaluated_observations=2,
        observation_details=[
            PairedObservationDetail(
                business_date="2024-02-01", actual_demand=1e308,
                baseline_prediction=1.01e308, candidate_prediction=1.005e308,
            ),
            PairedObservationDetail(
                business_date="2024-02-02", actual_demand=1e308,
                baseline_prediction=1.01e308, candidate_prediction=1.005e308,
            ),
        ],
    )
    report = calculate_paired_product_bootstrap_ci(
        _make_paired_cohort(5) + [pair], num_replicates=100,
    )
    assert report.exclusion_reasons["unrepresentable_detailed_metric_total"] == 1
    assert report.number_of_paired_products == 5


def test_bootstrap_marks_numerically_invalid_replicates_inconclusive():
    pairs = []
    for index in range(5):
        actual = 1e-300 if index == 0 else 2e307
        base_error = 2e307 if index == 0 else 0.0
        candidate_error = 1e307 if index == 0 else 0.0
        pairs.append(PairedProductObservation(
            product_key=f"REPLICATE_{index}", baseline_actual_demand=actual,
            baseline_abs_error=base_error, candidate_actual_demand=actual,
            candidate_abs_error=candidate_error, evaluated_observations=1,
            observation_details=[PairedObservationDetail(
                business_date=f"2024-03-0{index + 1}", actual_demand=actual,
                baseline_prediction=actual + base_error,
                candidate_prediction=actual + candidate_error,
            )],
        ))
    report = calculate_paired_product_bootstrap_ci(
        pairs, num_replicates=100, seed=1990,
    )
    assert not report.is_ci_usable
    assert report.bootstrap_replicates_valid < report.bootstrap_replicates_requested
    assert "unrepresentable metrics" in report.statistical_conclusion


def test_linear_percentile_rejects_nonfinite_values_and_percentile():
    with pytest.raises(ValueError, match="finite"):
        _linear_percentile([1.0, math.inf], 50)
    with pytest.raises(ValueError, match="between 0 and 100"):
        _linear_percentile([1.0, 2.0], math.nan)
