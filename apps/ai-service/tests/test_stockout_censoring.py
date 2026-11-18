import os
import pytest
from datetime import datetime

# Ensure JWT secret for any internal calls (not used here but keep env consistent)
os.environ["AI_SERVICE_JWT_SECRET"] = "test_secret_which_is_long_enough_1234567890ABCD"

from app.schemas.dataset import DemandObservation, ProductDemandSeries, PreparedDemandDataset
from app.schemas.forecasting import ObservationEvidence
from app.api.forecasting import _apply_observation_evidence


def make_simple_series():
    """Create a single‑day product series with 5 units sold on 2023-01-01."""
    observation = DemandObservation(
        date="2023-01-01",
        observedQuantity=5,
        saleCount=1,
    )
    series = ProductDemandSeries(
        productId="p1",
        firstObservedDate="2023-01-01",
        lastObservedDate="2023-01-01",
        historySpanDays=1,
        observationCount=1,
        totalObservedQuantity=5,
        missingDates=[],
        observations=[observation],
    )
    dataset = PreparedDemandDataset(
        timezone="UTC",
        dateGrain="calendar-day",
        productCount=1,
        products=[series],
        notes=[],
    )
    return dataset


def test_confirmed_stockout_censoring_excludes_observation():
    dataset = make_simple_series()
    evidence = [
        ObservationEvidence(
            productId="p1",
            businessDate="2023-01-01",
            completeness="complete",
            availability="available",
            demandCensoring="confirmed_stockout",
            unitsSold=5,
        )
    ]
    result = _apply_observation_evidence(dataset, evidence)
    # The observation should be excluded because demandCensoring is not "none"
    assert len(result.products) == 1
    assert len(result.products[0].observations) == 0


def test_suspected_stockout_censoring_excludes_observation():
    dataset = make_simple_series()
    evidence = [
        ObservationEvidence(
            productId="p1",
            businessDate="2023-01-01",
            completeness="complete",
            availability="available",
            demandCensoring="suspected_stockout",
            unitsSold=5,
        )
    ]
    result = _apply_observation_evidence(dataset, evidence)
    # By default, suspected stockouts are treated the same as confirmed for exclusion
    assert len(result.products[0].observations) == 0


def test_uncensored_observation_is_retained():
    dataset = make_simple_series()
    evidence = [
        ObservationEvidence(
            productId="p1",
            businessDate="2023-01-01",
            completeness="complete",
            availability="available",
            demandCensoring="none",
            unitsSold=5,
        )
    ]
    result = _apply_observation_evidence(dataset, evidence)
    # Observation should remain because demandCensoring is "none"
    assert len(result.products[0].observations) == 1
    assert result.products[0].observations[0].observedQuantity == 5
