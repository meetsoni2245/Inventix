from __future__ import annotations

import json

import pytest

from benchmarks.retail_evidence_reporting import summarize_evidence_coverage


def test_coverage_partitions_dates_and_keeps_overlapping_tags_separate():
    report = summarize_evidence_coverage(
        scenario_count=1,
        date_records=[
            {
                "key": ("internal-source-id", "2026-01-01"),
                "status": "scored",
                "reason": None,
                "diagnostic_tags": ["censored_demand", "insufficient_inventory_evidence"],
                "stock_event_evidence": False,
                "snapshot_evidence": False,
            },
            {
                "key": ("internal-source-id", "2026-01-02"),
                "status": "unscorable",
                "reason": "unknown_completeness",
                "diagnostic_tags": ["censored_demand"],
                "stock_event_evidence": True,
                "snapshot_evidence": True,
            },
            {
                "key": ("internal-source-id", "2026-01-03"),
                "status": "excluded",
                "reason": "partial_availability",
                "diagnostic_tags": ["censored_demand"],
                "stock_event_evidence": False,
                "snapshot_evidence": True,
            },
        ],
    )

    assert report["total_expected_dates"] == 3
    assert report["scored_dates"] == 1
    assert report["unscorable_dates"] == 1
    assert report["excluded_dates"] == 1
    assert report["unscorable_reason_counts"] == {"unknown_completeness": 1}
    assert report["excluded_reason_counts"] == {"partial_availability": 1}
    assert report["overlapping_diagnostic_tag_counts"]["censored_demand"] == 3
    assert report["inventory_evidence_unscorable_reason_counts"] == {
        "insufficient_inventory_evidence": 1,
    }
    assert report["inventory_evidence_dates"] == 2
    assert report["snapshot_evidence_dates"] == 2
    assert report["snapshot_only_dates"] == 1
    serialized = json.dumps(report)
    assert "internal-source-id" not in serialized


def test_duplicate_date_key_and_unknown_reason_fail_closed():
    base = {
        "key": "opaque-internal-key",
        "status": "scored",
        "reason": None,
        "diagnostic_tags": [],
        "stock_event_evidence": False,
        "snapshot_evidence": False,
    }
    with pytest.raises(ValueError, match="unique internal keys"):
        summarize_evidence_coverage(scenario_count=1, date_records=[base, base])

    invalid_reason = {**base, "status": "unscorable", "reason": "raw-product-123"}
    with pytest.raises(ValueError, match="known primary reason"):
        summarize_evidence_coverage(scenario_count=1, date_records=[invalid_reason])

    unknown_availability = {
        **base,
        "key": "availability-unknown-date",
        "status": "unscorable",
        "reason": "unknown_availability",
    }
    report = summarize_evidence_coverage(scenario_count=1, date_records=[unknown_availability])
    assert report["unscorable_reason_counts"] == {"unknown_availability": 1}


def test_empty_coverage_has_null_rates_and_zero_counts():
    report = summarize_evidence_coverage(scenario_count=0, date_records=[])
    assert report["total_expected_dates"] == 0
    assert report["scored_dates"] == report["unscorable_dates"] == report["excluded_dates"] == 0
    assert report["inventory_evidence_coverage"] is None
    assert report["snapshot_evidence_coverage"] is None
