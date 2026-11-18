from __future__ import annotations

import math
import pytest
from dataclasses import replace

from app.services.forecasting.evaluation import (
    WalkForwardEvaluationResult,
    CandidateModelEvaluation,
    FoldEvaluationMetrics,
)
from app.services.forecasting.selector import (
    ModelSelectionResult,
    _aggregate_over_folds,
    select_champion,
)

# ---------------------------------------------------------------------------
# Helper factories
# ---------------------------------------------------------------------------

def mk_fold(
    start: str,
    mae: float | None = 1.0,
    rmse: float | None = 1.0,
    wape: float | None = 1.0,
    evaluatedObservations: int = 7,
    actualDemandSum: float = 100.0,
    predictedDemandSum: float = 90.0,
) -> FoldEvaluationMetrics:
    """Create a FoldEvaluationMetrics instance with sensible defaults.

    ``start`` is used for both ``validationStartDate`` and ``validationEndDate``
    (single‑day folds) to keep the test data simple.
    """
    return FoldEvaluationMetrics(
        foldIndex=0,
        forecastOrigin="2023-01-01",
        validationStartDate=start,
        validationEndDate=start,
        mae=mae,
        rmse=rmse,
        wape=wape,
        evaluatedObservations=evaluatedObservations,
        actualDemandSum=actualDemandSum,
        predictedDemandSum=predictedDemandSum,
        foldNotes=[],
    )


def mk_candidate(
    name: str,
    status: str,
    folds: list[FoldEvaluationMetrics],
) -> CandidateModelEvaluation:
    """Create a CandidateModelEvaluation.

    Aggregated metrics are calculated from the supplied folds – they are not used
    by the selector directly but are required to build a valid object.
    """
    # Guard against division by zero – the selector will reject invalid folds
    mae = sum(f.mae for f in folds if f.mae is not None) / len(folds) if folds else None
    rmse = sum(f.rmse for f in folds if f.rmse is not None) / len(folds) if folds else None
    wape_vals = [f.wape for f in folds if f.wape is not None]
    wape = sum(wape_vals) / len(wape_vals) if wape_vals else None
    return CandidateModelEvaluation(
        modelName=name,
        status=status,  # type: ignore[arg-type]
        foldCount=len(folds),
        mae=mae,
        rmse=rmse,
        wape=wape,
        evaluatedObservations=sum(f.evaluatedObservations for f in folds),
        actualDemandSum=sum(f.actualDemandSum for f in folds),
        folds=folds,
        reason=None,
    )


def build_evaluation(models: list[CandidateModelEvaluation]) -> WalkForwardEvaluationResult:
    """Wrap a list of candidate evaluations into a WalkForwardEvaluationResult.

    The ``evaluationWindows`` are generated for three consecutive days – the exact
    days are not important as long as the candidate folds can reference them.
    """
    return WalkForwardEvaluationResult(
        productId="test-product",
        evalHorizonDays=7,
        requestedFolds=3,
        completedFolds=3,
        evaluationWindows=[{"validationStartDate": f"2023-01-{d:02d}"} for d in range(1, 4)],
        models={m.modelName: m for m in models},
        notes=[],
    )


def test_common_fold_metrics_are_observation_weighted_and_use_exact_errors():
    folds = [
        FoldEvaluationMetrics(
            foldIndex=0, forecastOrigin="2023-01-01", validationStartDate="2023-01-02",
            validationEndDate="2023-01-02", mae=100, rmse=100, wape=100,
            evaluatedObservations=1, actualDemandSum=100, predictedDemandSum=0,
            absoluteErrorSum=100, squaredErrorSum=10_000,
        ),
        FoldEvaluationMetrics(
            foldIndex=1, forecastOrigin="2023-01-02", validationStartDate="2023-01-03",
            validationEndDate="2023-01-05", mae=2 / 3, rmse=(2 / 3) ** 0.5,
            wape=66.67, evaluatedObservations=3, actualDemandSum=3, predictedDemandSum=3,
            absoluteErrorSum=2, squaredErrorSum=2,
        ),
    ]
    mae, rmse, wape, observations = _aggregate_over_folds(folds)
    assert observations == 4
    assert mae == 25.5
    assert rmse == pytest.approx((10_002 / 4) ** 0.5, abs=0.0001)
    assert wape == round(102 / 103 * 100, 2)

# ---------------------------------------------------------------------------
# Core selector behaviour tests (updated to satisfy min_successful_folds=2)
# ---------------------------------------------------------------------------

def test_winner_by_wape():
    # Two folds per model with overlapping validation dates.
    sma = mk_candidate(
        "moving_average",
        "evaluated",
        [
            mk_fold("2023-01-01", mae=5.0, rmse=6.0, wape=20.0),
            mk_fold("2023-01-02", mae=5.5, rmse=6.5, wape=21.0),
        ],
    )
    naive = mk_candidate(
        "seasonal_naive",
        "evaluated",
        [
            mk_fold("2023-01-01", mae=4.0, rmse=5.0, wape=15.0),
            mk_fold("2023-01-02", mae=4.2, rmse=5.2, wape=15.5),
        ],
    )
    result: ModelSelectionResult = select_champion(build_evaluation([sma, naive]))
    assert result.status == "selected"
    assert result.selected_model == "seasonal_naive"
    assert result.primary_metric == "wape"


def test_fallback_to_sma_when_others_insufficient():
    sma = mk_candidate(
        "moving_average",
        "evaluated",
        [
            mk_fold("2023-01-01", mae=5.0, rmse=6.0, wape=20.0),
            mk_fold("2023-01-02", mae=5.1, rmse=6.1, wape=20.5),
        ],
    )
    # Random forest has no folds – will be ineligible.
    rf = mk_candidate("random_forest", "evaluated", [])
    result = select_champion(build_evaluation([sma, rf]), min_successful_folds=1)
    assert result.status == "selected"
    assert result.selected_model == "moving_average"
    assert result.fallback_model == "moving_average"


def test_no_eligible_candidate():
    # Both models have fewer than the required two valid folds.
    sma = mk_candidate(
        "moving_average",
        "evaluated",
        [mk_fold("2023-01-01", mae=5, rmse=6, wape=20)],
    )
    naive = mk_candidate("seasonal_naive", "failed", [])
    result = select_champion(build_evaluation([sma, naive]), min_successful_folds=2)
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None


def test_incomparable_evaluations():
    # Candidates evaluate disjoint validation windows – no common folds.
    a = mk_candidate(
        "moving_average",
        "evaluated",
        [mk_fold("2023-01-01", mae=5, rmse=6, wape=20)],
    )
    b = mk_candidate(
        "seasonal_naive",
        "evaluated",
        [mk_fold("2023-01-03", mae=4, rmse=5, wape=15)],
    )
    result = select_champion(build_evaluation([a, b]), min_successful_folds=1)
    assert result.status == "incomparable_evaluations"
    assert result.selected_model is None


def test_mae_fallback_when_wape_missing():
    a = mk_candidate(
        "moving_average",
        "evaluated",
        [
            mk_fold("2023-01-01", mae=3.0, rmse=4.0, wape=None),
            mk_fold("2023-01-02", mae=3.1, rmse=4.1, wape=None),
        ],
    )
    b = mk_candidate(
        "seasonal_naive",
        "evaluated",
        [
            mk_fold("2023-01-01", mae=2.5, rmse=3.5, wape=None),
            mk_fold("2023-01-02", mae=2.6, rmse=3.6, wape=None),
        ],
    )
    result = select_champion(build_evaluation([a, b]))
    assert result.selected_model == "seasonal_naive"
    assert result.primary_metric == "mae"


def test_nan_mae_rejection():
    # MAE = NaN should cause candidate to be ineligible
    bad = mk_candidate(
        "nan_mae",
        "evaluated",
        [mk_fold("2023-01-01", mae=math.nan, rmse=6, wape=20),
         mk_fold("2023-01-02", mae=5, rmse=6, wape=20)],
    )
    result = select_champion(build_evaluation([bad]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None

def test_inf_mae_rejection():
    # MAE = inf should be rejected
    bad = mk_candidate(
        "inf_mae",
        "evaluated",
        [mk_fold("2023-01-01", mae=math.inf, rmse=6, wape=20),
         mk_fold("2023-01-02", mae=5, rmse=6, wape=20)],
    )
    result = select_champion(build_evaluation([bad]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None

def test_nan_rmse_rejection():
    bad = mk_candidate(
        "nan_rmse",
        "evaluated",
        [mk_fold("2023-01-01", mae=5, rmse=math.nan, wape=20),
         mk_fold("2023-01-02", mae=5, rmse=6, wape=20)],
    )
    result = select_champion(build_evaluation([bad]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None

def test_inf_rmse_rejection():
    bad = mk_candidate(
        "inf_rmse",
        "evaluated",
        [mk_fold("2023-01-01", mae=5, rmse=math.inf, wape=20),
         mk_fold("2023-01-02", mae=5, rmse=6, wape=20)],
    )
    result = select_champion(build_evaluation([bad]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None

def test_nan_wape_rejection():
    bad = mk_candidate(
        "nan_wape",
        "evaluated",
        [mk_fold("2023-01-01", mae=5, rmse=6, wape=math.nan),
         mk_fold("2023-01-02", mae=5, rmse=6, wape=20)],
    )
    result = select_champion(build_evaluation([bad]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None

def test_inf_wape_rejection():
    bad = mk_candidate(
        "inf_wape",
        "evaluated",
        [mk_fold("2023-01-01", mae=5, rmse=6, wape=math.inf),
         mk_fold("2023-01-02", mae=5, rmse=6, wape=20)],
    )
    result = select_champion(build_evaluation([bad]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None

def test_invalid_actual_demand_sum_rejection():
    # Negative actualDemandSum with numeric wape should be rejected
    bad = mk_candidate(
        "bad_demand",
        "evaluated",
        [mk_fold("2023-01-01", mae=5, rmse=6, wape=20, actualDemandSum=-10.0),
         mk_fold("2023-01-02", mae=5, rmse=6, wape=20)],
    )
    result = select_champion(build_evaluation([bad]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None

def test_mixed_wape_availability_insufficient_evidence():
    # One candidate has WAPE, another has None (zero demand) -> insufficient evidence
    a = mk_candidate(
        "has_wape",
        "evaluated",
        [mk_fold("2023-01-01", mae=4, rmse=5, wape=15),
         mk_fold("2023-01-02", mae=4, rmse=5, wape=15)],
    )
    b = mk_candidate(
        "no_wape",
        "evaluated",
        [mk_fold("2023-01-01", mae=3, rmse=4, wape=None, actualDemandSum=0.0),
         mk_fold("2023-01-02", mae=3, rmse=4, wape=None, actualDemandSum=0.0)],
    )
    result = select_champion(build_evaluation([a, b]))
    assert result.status == "insufficient_evidence"
    assert result.selected_model is None

def test_missing_secondary_rmse_ranking():
    # Same WAPE for both, one missing RMSE (None) should be ranked after the one with RMSE
    a = mk_candidate(
        "model_a",
        "evaluated",
        [mk_fold("2023-01-01", mae=5, rmse=None, wape=20),
         mk_fold("2023-01-02", mae=5, rmse=None, wape=20)],
    )
    b = mk_candidate(
        "model_b",
        "evaluated",
        [mk_fold("2023-01-01", mae=5, rmse=4, wape=20),
         mk_fold("2023-01-02", mae=5, rmse=4, wape=20)],
    )
    # alphabetical tie‑break should select model_a after RMSE tie, but RMSE missing => inf, so model_b wins
    result = select_champion(build_evaluation([a, b]))
    assert result.selected_model == "model_b"
    assert result.primary_metric == "wape"

def test_valid_candidate_among_invalid_others():
    # One valid candidate and one invalid (negative mae) – selector should pick the valid one
    good = mk_candidate(
        "good_model",
        "evaluated",
        [mk_fold("2023-01-01", mae=4, rmse=5, wape=15),
         mk_fold("2023-01-02", mae=4.2, rmse=5.2, wape=15.5)],
    )
    bad = mk_candidate(
        "bad_model",
        "evaluated",
        [mk_fold("2023-01-01", mae=-1, rmse=6, wape=20),
         mk_fold("2023-01-02", mae=-1, rmse=6, wape=20)],
    )
    result = select_champion(build_evaluation([good, bad]))
    assert result.status == "selected"
    assert result.selected_model == "good_model"
    assert result.primary_metric == "wape"



def test_duplicate_validation_window_rejected():
    # Two folds share the same validationStartDate – should be considered invalid.
    dup = mk_candidate(
        "duplicate_model",
        "evaluated",
        [
            mk_fold("2023-01-01", mae=5, rmse=6, wape=20),
            mk_fold("2023-01-01", mae=5.2, rmse=6.2, wape=20.5),
        ],
    )
    result = select_champion(build_evaluation([dup]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None


def test_invalid_observations_rejected():
    bad = mk_candidate(
        "bad_obs",
        "evaluated",
        [
            mk_fold("2023-01-01", mae=5, rmse=6, wape=20, evaluatedObservations=0),
            mk_fold("2023-01-02", mae=5.1, rmse=6.1, wape=20.5),
        ],
    )
    result = select_champion(build_evaluation([bad]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None


def test_negative_metric_rejected():
    neg = mk_candidate(
        "negative_metric",
        "evaluated",
        [
            mk_fold("2023-01-01", mae=-1.0, rmse=6, wape=20),
            mk_fold("2023-01-02", mae=5, rmse=6, wape=20),
        ],
    )
    result = select_champion(build_evaluation([neg]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None


def test_wape_none_allowed_when_zero_actual_demand():
    zero = mk_candidate(
        "zero_demand",
        "evaluated",
        [
            mk_fold("2023-01-01", mae=5, rmse=6, wape=None, actualDemandSum=0.0),
            mk_fold("2023-01-02", mae=5.1, rmse=6.1, wape=None, actualDemandSum=0.0),
        ],
    )
    result = select_champion(build_evaluation([zero]))
    # With no WAPE available for any candidate, MAE becomes primary.
    assert result.status == "selected"
    assert result.selected_model == "zero_demand"
    assert result.primary_metric == "mae"


def test_wape_invalid_when_actual_demand_zero():
    # Providing a numeric wape while actual demand is zero should be rejected.
    bad = mk_candidate(
        "bad_wape",
        "evaluated",
        [
            mk_fold("2023-01-01", mae=5, rmse=6, wape=10.0, actualDemandSum=0.0),
            mk_fold("2023-01-02", mae=5.1, rmse=6.1, wape=10.5, actualDemandSum=0.0),
        ],
    )
    result = select_champion(build_evaluation([bad]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None


def test_fold_count_mismatch_rejected():
    # The declared foldCount does not match the actual number of folds.
    mis = mk_candidate(
        "mismatch",
        "evaluated",
        [mk_fold("2023-01-01", mae=5, rmse=6, wape=20)],
    )
    # Manually tamper the foldCount after construction.
    mis = replace(mis, foldCount=2)
    result = select_champion(build_evaluation([mis]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None


def test_missing_mae_or_rmse_rejected():
    # MAE missing (None) – candidate should be ineligible because these metrics are required.
    missing = mk_candidate(
        "missing_metric",
        "evaluated",
        [
            mk_fold("2023-01-01", mae=None, rmse=6, wape=20),
            mk_fold("2023-01-02", mae=5, rmse=None, wape=20),
        ],
    )
    result = select_champion(build_evaluation([missing]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None


def test_rmse_tie_breaker():
    a = mk_candidate(
        "model_a",
        "evaluated",
        [mk_fold("2023-01-01", mae=5, rmse=4, wape=20), mk_fold("2023-01-02", mae=5, rmse=4, wape=20)],
    )
    b = mk_candidate(
        "model_b",
        "evaluated",
        [mk_fold("2023-01-01", mae=5, rmse=5, wape=20), mk_fold("2023-01-02", mae=5, rmse=5, wape=20)],
    )
    result = select_champion(build_evaluation([a, b]))
    assert result.selected_model == "model_a"
    assert result.primary_metric == "wape"


def test_alphabetical_tie_breaker():
    a = mk_candidate(
        "alpha_model",
        "evaluated",
        [mk_fold("2023-01-01", mae=5, rmse=5, wape=20), mk_fold("2023-01-02", mae=5, rmse=5, wape=20)],
    )
    b = mk_candidate(
        "beta_model",
        "evaluated",
        [mk_fold("2023-01-01", mae=5, rmse=5, wape=20), mk_fold("2023-01-02", mae=5, rmse=5, wape=20)],
    )
    result = select_champion(build_evaluation([b, a]))  # order swapped to ensure deterministic tie‑break
    assert result.selected_model == "alpha_model"
    assert result.primary_metric == "wape"


def test_sma_fallback_eligibility():
    # SMA is eligible; other models are invalid – SMA should be the fallback.
    sma = mk_candidate(
        "moving_average",
        "evaluated",
        [mk_fold("2023-01-01", mae=5, rmse=6, wape=20), mk_fold("2023-01-02", mae=5, rmse=6, wape=20)],
    )
    bad = mk_candidate(
        "bad_model",
        "evaluated",
        [mk_fold("2023-01-01", mae=-1, rmse=6, wape=20), mk_fold("2023-01-02", mae=-1, rmse=6, wape=20)],
    )
    result = select_champion(build_evaluation([bad, sma]))
    assert result.status == "selected"
    assert result.selected_model == "moving_average"
    assert result.fallback_model == "moving_average"


def _exact_fold(start: str, error: float = 1.0) -> FoldEvaluationMetrics:
    return replace(
        mk_fold(
            start,
            mae=error,
            rmse=error,
            wape=100.0 if error > 0 else None,
            evaluatedObservations=1,
            actualDemandSum=error,
            predictedDemandSum=0.0,
        ),
        absoluteErrorSum=error,
        squaredErrorSum=error * error,
    )


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("absoluteErrorSum", math.nan),
        ("absoluteErrorSum", math.inf),
        ("absoluteErrorSum", -math.inf),
        ("absoluteErrorSum", -1.0),
        ("absoluteErrorSum", True),
        ("absoluteErrorSum", "1.0"),
        ("absoluteErrorSum", 10**10000),
        ("squaredErrorSum", math.nan),
        ("squaredErrorSum", math.inf),
        ("squaredErrorSum", -math.inf),
        ("squaredErrorSum", -1.0),
        ("squaredErrorSum", True),
        ("squaredErrorSum", "1.0"),
        ("squaredErrorSum", 10**10000),
    ],
    ids=[
        "absolute-nan", "absolute-inf", "absolute-negative-inf", "absolute-negative", "absolute-bool", "absolute-string", "absolute-oversized",
        "squared-nan", "squared-inf", "squared-negative-inf", "squared-negative", "squared-bool", "squared-string", "squared-oversized",
    ],
)
def test_invalid_exact_error_totals_make_candidate_ineligible(field, value):
    folds = [_exact_fold("2023-01-01"), _exact_fold("2023-01-02")]
    folds[0] = replace(folds[0], **{field: value})
    result = select_champion(build_evaluation([mk_candidate("bad_exact", "evaluated", folds)]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None


def test_one_malformed_exact_fold_invalidates_whole_candidate():
    folds = [_exact_fold("2023-01-01"), _exact_fold("2023-01-02")]
    folds[1] = replace(folds[1], squaredErrorSum=math.nan)
    result = select_champion(build_evaluation([mk_candidate("partial_bad", "evaluated", folds)]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None


def test_malformed_exact_candidate_cannot_beat_valid_candidate():
    valid = mk_candidate(
        "valid_model", "evaluated",
        [mk_fold("2023-01-01", mae=2, rmse=2, wape=20), mk_fold("2023-01-02", mae=2, rmse=2, wape=20)],
    )
    invalid_folds = [_exact_fold("2023-01-01", 0.0), _exact_fold("2023-01-02", 0.0)]
    invalid_folds[0] = replace(invalid_folds[0], absoluteErrorSum=math.nan)
    malformed = mk_candidate("malformed_winner", "evaluated", invalid_folds)
    result = select_champion(build_evaluation([malformed, valid]))
    assert result.status == "selected"
    assert result.selected_model == "valid_model"
    assert [item.model_name for item in result.ranking] == ["valid_model"]


def test_all_candidates_with_malformed_exact_evidence_are_rejected():
    candidates = []
    for name, field, value in (
        ("bad_abs", "absoluteErrorSum", math.inf),
        ("bad_sq", "squaredErrorSum", -1.0),
    ):
        folds = [_exact_fold("2023-01-01"), _exact_fold("2023-01-02")]
        folds[0] = replace(folds[0], **{field: value})
        candidates.append(mk_candidate(name, "evaluated", folds))
    result = select_champion(build_evaluation(candidates))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None


def test_exact_error_aggregate_overflow_rejects_candidate():
    folds = [_exact_fold("2023-01-01", 1e154), _exact_fold("2023-01-02", 1e154)]
    result = select_champion(build_evaluation([mk_candidate("overflow", "evaluated", folds)]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None


def test_partial_exact_error_evidence_is_rejected():
    folds = [_exact_fold("2023-01-01"), _exact_fold("2023-01-02")]
    folds[0] = replace(folds[0], squaredErrorSum=None)
    result = select_champion(build_evaluation([mk_candidate("partial", "evaluated", folds)]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None


def test_exact_error_evidence_must_match_reported_fold_wape():
    folds = [_exact_fold("2023-01-01"), _exact_fold("2023-01-02")]
    folds[0] = replace(folds[0], wape=12.5)
    result = select_champion(build_evaluation([mk_candidate("inconsistent_wape", "evaluated", folds)]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None


@pytest.mark.parametrize(
    "count", [True, 1.5, -1, 10**10000],
    ids=["boolean", "non-integer", "negative", "oversized"],
)
def test_invalid_fold_observation_counts_make_candidate_ineligible(count):
    folds = [_exact_fold("2023-01-01"), _exact_fold("2023-01-02")]
    folds[0] = replace(folds[0], evaluatedObservations=count)
    result = select_champion(build_evaluation([mk_candidate("bad_count", "evaluated", folds)]))
    assert result.status == "no_eligible_candidate"
    assert result.selected_model is None
