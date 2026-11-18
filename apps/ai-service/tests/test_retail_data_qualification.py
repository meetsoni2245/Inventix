"""Comprehensive unit and integration tests for Retail Data Qualification Pipeline (Task 9 Phase A)."""

from __future__ import annotations

import math
import json
from datetime import date, timedelta
from typing import Any

import pytest

from app.services.dataset_preparation.qualification import (
    MIN_DAYS_SEASONAL_ELIGIBILITY,
    MIN_WEEKS_SEASONAL_ELIGIBILITY,
    ProductQualificationSummary,
    QualifiedDailyRecord,
    RetailDataQualificationReport,
    RetailDataQualificationResult,
    qualify_retail_data,
)


def _generate_synthetic_records(
    product_key: str,
    days: int,
    start_date: str = "2023-01-01",
    base_qty: float = 10.0,
    availability: str = "available",
    completeness: str = "complete",
    skip_every_n: int | None = None,
) -> list[dict[str, Any]]:
    """Helper to generate clean synthetic retail records."""
    start = date.fromisoformat(start_date)
    records = []
    for i in range(days):
        if skip_every_n and i % skip_every_n == 0:
            continue
        d = start + timedelta(days=i)
        records.append({
            "product_key": product_key,
            "business_date": d.isoformat(),
            "units_sold": base_qty + (i % 5),
            "availability_status": availability,
            "observation_completeness": completeness,
            "demand_censoring_status": "none",
            "promotion_flag": (i % 7 == 0),
            "discount_depth": 0.15 if (i % 7 == 0) else 0.0,
            "selling_price": 19.99,
            "lifecycle_state": "active",
            "assortment_status": "regular",
        })
    return records


# 1. Empty dataset handling
def test_qualify_empty_dataset():
    res = qualify_retail_data([])
    assert res.report.total_records_received == 0
    assert res.report.valid_records_count == 0
    assert len(res.qualified_records) == 0
    assert len(res.product_summaries) == 0

    res_none = qualify_retail_data(None)
    assert res_none.report.total_records_received == 0


def test_missing_evidence_remains_valid_recorded_but_not_demand_eligible():
    result = qualify_retail_data([{
        "product_key": "P1",
        "business_date": "2026-01-01",
        "units_sold": 4,
    }])

    assert result.report.valid_records_count == 1
    assert result.report.demand_eligible_record_count == 0
    record = result.qualified_records[0]
    assert record.availability_status == "unknown"
    assert record.observation_completeness == "unknown"
    assert record.demand_eligible is False
    assert result.report.unknown_lifecycle_count == 1
    assert result.report.unknown_assortment_count == 1
    assert result.product_summaries["product_1"].is_seasonally_eligible is False


def test_invalid_lifecycle_and_assortment_values_are_unknown():
    result = qualify_retail_data([{
        "product_key": "P1",
        "business_date": "2026-01-01",
        "units_sold": 4,
        "availability_status": "available",
        "observation_completeness": "complete",
        "demand_censoring_status": "none",
        "lifecycle_state": "assume-active",
        "assortment_status": "assume-regular",
    }])

    assert result.qualified_records[0].lifecycle_state == "unknown"
    assert result.qualified_records[0].assortment_status == "unknown"
    assert result.report.unknown_lifecycle_count == 1
    assert result.report.unknown_assortment_count == 1
    assert result.report.demand_eligible_record_count == 1
    assert result.product_summaries["product_1"].is_seasonally_eligible is False


def test_qualification_result_replaces_raw_product_keys_with_opaque_aliases():
    raw_product_key = "raw-product-id-7e9b"
    result = qualify_retail_data([{
        "product_key": raw_product_key,
        "business_date": "2026-01-01",
        "units_sold": 4,
    }])

    assert set(result.product_summaries) == {"product_1"}
    assert result.qualified_records[0].product_key == "product_1"
    serialized = json.dumps({
        "report": result.report.model_dump(),
        "qualified_records": [record.model_dump() for record in result.qualified_records],
        "product_summaries": {
            key: summary.model_dump() for key, summary in result.product_summaries.items()
        },
    })
    assert raw_product_key not in serialized


# 2. Rule 1: Invalid business dates
def test_rule_invalid_business_dates():
    records = [
        {"product_key": "P1", "business_date": "invalid-date", "units_sold": 5},
        {"product_key": "P1", "business_date": "2023-02-30", "units_sold": 5},
        {"product_key": "P1", "business_date": "", "units_sold": 5},
        {"product_key": "P1", "business_date": None, "units_sold": 5},
        {"product_key": "P1", "business_date": "2023-05-10", "units_sold": 10},
    ]
    res = qualify_retail_data(records)
    assert res.report.total_records_received == 5
    assert res.report.invalid_records_count == 4
    assert res.report.invalid_date_count == 4
    assert res.report.valid_records_count == 1
    assert res.report.exclusion_reasons.get("invalid_business_date") == 4


# 3. Rule 2: Duplicate product-date records
def test_rule_duplicate_product_date():
    records = [
        {"product_key": "P1", "business_date": "2023-05-01", "units_sold": 10},
        {"product_key": "P1", "business_date": "2023-05-01", "units_sold": 12},  # duplicate
        {"product_key": "P1", "business_date": "2023-05-02", "units_sold": 8},
        {"product_key": "P2", "business_date": "2023-05-01", "units_sold": 15},  # different product
    ]
    res = qualify_retail_data(records)
    assert res.report.total_records_received == 4
    assert res.report.duplicate_records_count == 1
    assert res.report.valid_records_count == 3
    assert res.report.exclusion_reasons.get("duplicate_product_date") == 1


# 4. Rule 3: Missing date coverage
def test_rule_missing_date_coverage():
    # 5 calendar span days but only 3 records (missing 2023-01-02 and 2023-01-04)
    records = [
        {"product_key": "P1", "business_date": "2023-01-01", "units_sold": 10},
        {"product_key": "P1", "business_date": "2023-01-03", "units_sold": 12},
        {"product_key": "P1", "business_date": "2023-01-05", "units_sold": 14},
    ]
    res = qualify_retail_data(records)
    assert res.report.valid_records_count == 3
    summary = res.product_summaries["product_1"]
    assert summary.history_span_days == 5
    assert summary.missing_calendar_days_count == 2
    assert "2023-01-02" in summary.missing_calendar_dates
    assert "2023-01-04" in summary.missing_calendar_dates
    assert any("missing calendar dates" in w for w in res.report.validation_warnings)


# 5. Rule 4 & 5: Negative, NaN, infinite, non-numeric values
def test_rule_negative_and_non_finite_values():
    records = [
        {"product_key": "P1", "business_date": "2023-01-01", "units_sold": -5.0},
        {"product_key": "P1", "business_date": "2023-01-02", "units_sold": float("nan")},
        {"product_key": "P1", "business_date": "2023-01-03", "units_sold": float("inf")},
        {"product_key": "P1", "business_date": "2023-01-04", "units_sold": "not-a-number"},
        {"product_key": "P1", "business_date": "2023-01-05", "units_sold": 0.0},  # valid zero sales
        {"product_key": "P1", "business_date": "2023-01-06", "units_sold": 15.5},  # valid positive sales
    ]
    res = qualify_retail_data(records)
    assert res.report.negative_quantity_count == 1
    assert res.report.non_finite_quantity_count == 2  # NaN and Inf
    assert res.report.invalid_records_count == 4
    assert res.report.valid_records_count == 2


# 6. Rule 6: Incomplete observations
def test_rule_incomplete_observations():
    records = [
        {"product_key": "P1", "business_date": "2023-01-01", "units_sold": 10, "observation_completeness": "complete"},
        {"product_key": "P1", "business_date": "2023-01-02", "units_sold": 3, "observation_completeness": "incomplete"},
    ]
    res = qualify_retail_data(records)
    assert res.report.valid_records_count == 2
    assert res.report.incomplete_observation_count == 1
    # Check that incomplete observation is flagged as censored demand
    assert res.qualified_records[0].is_censored is None
    assert res.qualified_records[1].is_censored is True


# 7. Rule 7 & 8: Confirmed stockouts and partial availability
def test_rule_stockout_and_partial_availability():
    records = [
        {"product_key": "P1", "business_date": "2023-01-01", "units_sold": 10, "availability_status": "available"},
        {"product_key": "P1", "business_date": "2023-01-02", "units_sold": 0, "availability_status": "confirmed_stockout"},
        {"product_key": "P1", "business_date": "2023-01-03", "units_sold": 2, "availability_status": "partial_availability"},
        {"product_key": "P1", "business_date": "2023-01-04", "units_sold": 5, "availability_status": "unknown"},
    ]
    res = qualify_retail_data(records)
    assert res.report.confirmed_stockout_days_count == 1
    assert res.report.partial_availability_days_count == 1
    assert res.report.unknown_availability_days_count == 1
    assert res.report.valid_records_count == 4

    # Confirmed stockout and partial availability must be marked censored
    censored_status = [r.is_censored for r in res.qualified_records]
    assert censored_status == [None, True, True, None]

    # Test exclusion option
    res_excl = qualify_retail_data(records, exclude_confirmed_stockouts_from_valid_demand=True)
    assert res_excl.report.valid_records_count == 3
    assert res_excl.report.excluded_records_count == 1
    assert res_excl.report.exclusion_reasons.get("confirmed_stockout_excluded") == 1


# 8. Rule 9: Product launch and discontinuation dates
def test_rule_product_lifecycle_boundaries():
    records = [
        {
            "product_key": "P1",
            "business_date": "2023-01-01",
            "units_sold": 10,
            "launch_date": "2023-01-05",  # pre-launch
        },
        {
            "product_key": "P1",
            "business_date": "2023-01-10",
            "units_sold": 20,
            "launch_date": "2023-01-05",  # active
            "discontinuation_date": "2023-01-15",
        },
        {
            "product_key": "P1",
            "business_date": "2023-01-20",
            "units_sold": 5,
            "discontinuation_date": "2023-01-15",  # post-discontinuation
        },
        {
            "product_key": "P1",
            "business_date": "2023-01-12",
            "units_sold": 8,
            "lifecycle_state": "discontinued",  # explicit discontinued state
        },
    ]
    res = qualify_retail_data(records)
    assert res.report.product_launch_discontinuation_count == 3
    assert res.report.excluded_records_count == 3
    assert res.report.valid_records_count == 1
    assert res.qualified_records[0].business_date == "2023-01-10"


# 9. Rule 10: Seasonal model history eligibility (>= 26 weeks)
def test_rule_seasonal_model_history_eligibility():
    # Product 1: Exactly 26 weeks (182 days)
    p1_records = _generate_synthetic_records("P1", days=MIN_DAYS_SEASONAL_ELIGIBILITY, start_date="2023-01-01")
    # Product 2: Insufficient history (25 weeks = 175 days)
    p2_records = _generate_synthetic_records("P2", days=175, start_date="2023-01-01")
    # Product 3: 200 days span but heavily missing observations
    p3_records = _generate_synthetic_records("P3", days=200, start_date="2023-01-01", skip_every_n=3)

    res = qualify_retail_data(p1_records + p2_records + p3_records)
    assert res.report.total_unique_products == 3

    # P1 has 182 days span and 182 observations -> eligible
    assert res.product_summaries["product_1"].is_seasonally_eligible is True
    assert res.product_summaries["product_1"].history_span_days == 182

    # P2 has 175 days span (< 182 days) -> ineligible
    assert res.product_summaries["product_2"].is_seasonally_eligible is False
    assert any("less than the required 26 weeks" in n for n in res.product_summaries["product_2"].eligibility_notes)

    # P3 has 200 days span and 133 observations (>= 91 obs) -> eligible
    assert res.product_summaries["product_3"].is_seasonally_eligible is True

    assert res.report.seasonally_eligible_products_count == 2
    assert res.report.insufficient_history_products_count == 1


# 10. Rule 11: Timezone and business-date inconsistencies
def test_rule_timezone_handling():
    records = [
        {"product_key": "P1", "business_date": "2023-01-01", "units_sold": 10, "timezone": "UTC"},
        {"product_key": "P1", "business_date": "2023-01-02", "units_sold": 15, "timezone": "America/New_York"},  # mismatch
    ]
    res = qualify_retail_data(records, declared_timezone="UTC")
    assert res.report.timezone_inconsistency_count == 1
    assert any("America/New_York" in w for w in res.report.validation_warnings)

    # Invalid declared timezone
    res_invalid_tz = qualify_retail_data(records, declared_timezone="Invalid/Timezone_Name_X")
    assert res_invalid_tz.report.timezone_inconsistency_count >= 1
    assert any("Unknown or invalid IANA timezone" in w for w in res_invalid_tz.report.validation_warnings)


# 11. Rule 12: Data migration and assortment-change blackout periods
def test_rule_migration_and_assortment_blackouts():
    records = [
        {"product_key": "P1", "business_date": "2023-03-01", "units_sold": 10, "assortment_status": "regular"},
        {"product_key": "P1", "business_date": "2023-03-15", "units_sold": 12, "assortment_status": "migration"},  # migration record
        {"product_key": "P1", "business_date": "2023-04-01", "units_sold": 14, "assortment_status": "regular"},
    ]
    # By record assortment status
    res = qualify_retail_data(records)
    assert res.report.migration_or_assortment_change_count == 1
    assert res.report.excluded_records_count == 1
    assert res.report.valid_records_count == 2

    # By explicit blackout date window
    res_window = qualify_retail_data(
        records,
        migration_cutoff_start="2023-03-10",
        migration_cutoff_end="2023-03-20",
    )
    assert res_window.report.migration_or_assortment_change_count == 1
    assert res_window.report.valid_records_count == 2


# 12. Privacy check: Ensure aggregate report does not contain product keys or raw values
def test_privacy_report_no_raw_product_identifiers():
    records = _generate_synthetic_records("CONFIDENTIAL_PRODUCT_UUID_XYZ_1234", days=30)
    res = qualify_retail_data(records)
    report_dict = res.report.model_dump()

    # Convert entire report dump to string and check no raw product key is present
    report_str = str(report_dict)
    assert "CONFIDENTIAL_PRODUCT_UUID_XYZ_1234" not in report_str
    assert res.report.total_records_received == 30
    assert res.report.valid_records_count == 30
