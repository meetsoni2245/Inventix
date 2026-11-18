"""Shared, privacy-safe coverage summaries for controlled retail benchmarks."""

from __future__ import annotations

from collections import Counter
from collections.abc import Mapping, Sequence

_REASONS = frozenset({
    "incomplete_feed",
    "unknown_completeness",
    "unknown_availability",
    "partial_availability",
    "censored_demand",
    "missing_observation",
    "insufficient_inventory_evidence",
})
_STATUSES = frozenset({"scored", "unscorable", "excluded"})


def summarize_evidence_coverage(
    *,
    scenario_count: int,
    date_records: Sequence[Mapping[str, object]],
) -> dict[str, object]:
    """Summarize one record per expected date without serializing its internal key.

    Each record supplies an internal unique ``key``, a disjoint status, an optional
    primary ``reason`` for unscorable/excluded dates, overlapping diagnostic tags,
    and same-date stock-event/snapshot evidence flags.
    """
    if isinstance(scenario_count, bool) or not isinstance(scenario_count, int) or scenario_count < 0:
        raise ValueError("scenario_count must be a non-negative integer")
    seen_keys: set[object] = set()
    unscorable_reasons: Counter[str] = Counter()
    excluded_reasons: Counter[str] = Counter()
    diagnostic_tags: Counter[str] = Counter()
    scored = unscorable = excluded = event_dates = snapshot_dates = snapshot_only_dates = 0

    for record in date_records:
        key = record.get("key")
        if key is None or key in seen_keys:
            raise ValueError("coverage date records require unique internal keys")
        seen_keys.add(key)

        status = record.get("status")
        if status not in _STATUSES:
            raise ValueError("unsupported coverage status")
        reason = record.get("reason")
        if status == "scored":
            if reason is not None:
                raise ValueError("scored dates cannot have a primary exclusion reason")
            scored += 1
        else:
            if not isinstance(reason, str) or reason not in _REASONS:
                raise ValueError("unscorable and excluded dates require a known primary reason")
            if status == "unscorable":
                unscorable += 1
                unscorable_reasons[reason] += 1
            else:
                excluded += 1
                excluded_reasons[reason] += 1

        tags = record.get("diagnostic_tags", ())
        if not isinstance(tags, (tuple, list, set, frozenset)):
            raise ValueError("diagnostic_tags must be a sequence of known reason tags")
        for tag in tags:
            if not isinstance(tag, str) or tag not in _REASONS:
                raise ValueError("unknown diagnostic tag")
            diagnostic_tags[tag] += 1

        has_event = record.get("stock_event_evidence", False)
        has_snapshot = record.get("snapshot_evidence", False)
        if not isinstance(has_event, bool) or not isinstance(has_snapshot, bool):
            raise ValueError("inventory evidence flags must be booleans")
        event_dates += int(has_event)
        snapshot_dates += int(has_snapshot)
        snapshot_only_dates += int(has_snapshot and not has_event)

    total = len(date_records)
    if scored + unscorable + excluded != total:
        raise AssertionError("coverage date categories do not reconcile")
    inventory_dates = sum(
        int(bool(record.get("stock_event_evidence")) or bool(record.get("snapshot_evidence")))
        for record in date_records
    )
    missing_inventory_dates = total - inventory_dates
    return {
        "synthetic_only": True,
        "scenario_count": scenario_count,
        "total_expected_dates": total,
        "scored_dates": scored,
        "unscorable_dates": unscorable,
        "excluded_dates": excluded,
        "unscorable_reason_counts": dict(sorted(unscorable_reasons.items())),
        "excluded_reason_counts": dict(sorted(excluded_reasons.items())),
        "overlapping_diagnostic_tag_counts": dict(sorted(diagnostic_tags.items())),
        "inventory_evidence_dates": inventory_dates,
        "inventory_evidence_definition": (
            "same-date stock event or point-in-time snapshot; does not establish historical availability"
        ),
        "inventory_evidence_coverage": round(inventory_dates / total, 4) if total else None,
        "inventory_evidence_unscorable_reason_counts": (
            {"insufficient_inventory_evidence": missing_inventory_dates}
            if missing_inventory_dates else {}
        ),
        "stock_event_evidence_dates": event_dates,
        "snapshot_evidence_dates": snapshot_dates,
        "snapshot_evidence_coverage": round(snapshot_dates / total, 4) if total else None,
        "snapshot_only_dates": snapshot_only_dates,
        "snapshot_only_definition": "snapshot date with no stock event on that same date",
        "snapshot_only_coverage": round(snapshot_only_dates / total, 4) if total else None,
        "date_counts_reconcile": scored + unscorable + excluded == total,
    }


__all__ = ["summarize_evidence_coverage"]
