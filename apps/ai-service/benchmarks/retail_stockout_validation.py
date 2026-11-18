"""Offline validation of stockout detection against synthetic ground truth.

This benchmark deliberately keeps the production detector's reported periods
visible while applying point-in-time evidence only to the date it establishes.
Its results describe controlled synthetic scenarios, not real-retail accuracy.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import asdict, dataclass, field
from datetime import date, datetime, timedelta, timezone
import re

from app.schemas.stockout import InventorySnapshotInput, StockoutPeriod
from app.services.stockout import detect_stockouts
from benchmarks.retail_evidence_reporting import summarize_evidence_coverage
from benchmarks.retail_inventory_scenarios import SyntheticRetailScenario

_SNAPSHOT_DATE = re.compile(r"Inventory snapshot(?: explicitly reported 0 quantity)? on (\d{4}-\d{2}-\d{2})")


@dataclass(frozen=True)
class DailyStockoutResult:
    scenario_id: str
    product_alias: str
    business_date: str
    ground_truth_availability: str
    ground_truth_stockout: bool | None
    feed_completeness: str
    synthetic_true_gross_sales: int
    observed_gross_sales: int | None
    latent_demand: int
    actual_unmet_demand: int
    scorable: bool
    unscorable_reason: str | None
    service_period_classification: str | None
    daily_service_classification: str
    predicted_stockout: bool
    point_snapshot_scope_mismatch: bool = False
    conflicting_snapshot_evidence: bool = False


@dataclass(frozen=True)
class ReportedStockoutPeriod:
    """Safe period diagnostics; service evidence strings and event IDs are omitted."""

    start_date: str
    end_date: str
    classification: str
    snapshot_evidence_dates: tuple[str, ...]
    point_scope_mismatch_days: int
    estimated_unmet_demand: float | None


@dataclass(frozen=True)
class UnmetDemandComparison:
    start_date: str
    end_date: str
    service_classification: str
    estimated_unmet_demand: float
    synthetic_true_unmet_demand: int
    error: float


@dataclass
class ScenarioStockoutReport:
    scenario_id: str
    product_alias: str
    true_positive: int = 0
    false_positive: int = 0
    true_negative: int = 0
    false_negative: int = 0
    ground_truth_dates: int = 0
    scored_dates: int = 0
    unscorable_dates: int = 0
    unscorable_reason_counts: dict[str, int] = field(default_factory=dict)
    point_snapshot_scope_mismatch_days: int = 0
    conflicting_snapshot_dates: int = 0
    unverified_confirmed_periods: int = 0
    estimated_unmet_demand_comparisons: list[UnmetDemandComparison] = field(default_factory=list)
    unscorable_unmet_periods: int = 0
    unscorable_unmet_reason_counts: dict[str, int] = field(default_factory=dict)
    reported_periods: list[ReportedStockoutPeriod] = field(default_factory=list)
    daily_results: list[DailyStockoutResult] = field(default_factory=list)
    precision: float | None = None
    recall: float | None = None
    specificity: float | None = None
    accuracy: float | None = None
    evidence_coverage: dict = field(default_factory=dict)


@dataclass
class StockoutValidationReport:
    synthetic_only: bool = True
    scoring_note: str = (
        "A suspected classification counts as a detector indication, not proof; "
        "heuristic confidence is not a calibrated probability."
    )
    scenario_count: int = 0
    true_positive: int = 0
    false_positive: int = 0
    true_negative: int = 0
    false_negative: int = 0
    ground_truth_dates: int = 0
    scored_dates: int = 0
    unscorable_dates: int = 0
    unscorable_reason_counts: dict[str, int] = field(default_factory=dict)
    point_snapshot_scope_mismatch_days: int = 0
    conflicting_snapshot_dates: int = 0
    unverified_confirmed_periods: int = 0
    estimated_unmet_demand_comparisons: list[UnmetDemandComparison] = field(default_factory=list)
    unscorable_unmet_periods: int = 0
    unscorable_unmet_reason_counts: dict[str, int] = field(default_factory=dict)
    scenarios: list[ScenarioStockoutReport] = field(default_factory=list)
    precision: float | None = None
    recall: float | None = None
    specificity: float | None = None
    accuracy: float | None = None
    evidence_coverage: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        """Return a JSON-ready report containing only synthetic aliases."""
        return asdict(self)


def _utc_date(value: str | None) -> str | None:
    if value is None:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (TypeError, ValueError):
        try:
            parsed_date = date.fromisoformat(value)
        except (TypeError, ValueError):
            return None
        return parsed_date.isoformat()
    if parsed.tzinfo is not None:
        parsed = parsed.astimezone(timezone.utc)
    return parsed.date().isoformat()


def _metrics(report: ScenarioStockoutReport | StockoutValidationReport) -> None:
    confusion_total = (
        report.true_positive + report.false_positive
        + report.true_negative + report.false_negative
    )
    if confusion_total != report.scored_dates:
        raise AssertionError("stockout confusion counts must equal scored dates")
    predicted_positive = report.true_positive + report.false_positive
    actual_positive = report.true_positive + report.false_negative
    actual_negative = report.true_negative + report.false_positive
    total = report.scored_dates
    report.precision = report.true_positive / predicted_positive if predicted_positive else None
    report.recall = report.true_positive / actual_positive if actual_positive else None
    report.specificity = report.true_negative / actual_negative if actual_negative else None
    report.accuracy = (
        (report.true_positive + report.true_negative) / total if total else None
    )


def _snapshot_index(
    snapshots: Sequence[InventorySnapshotInput], product_alias: str
) -> tuple[dict[str, InventorySnapshotInput], set[str]]:
    by_date: dict[str, list[InventorySnapshotInput]] = defaultdict(list)
    for snapshot in snapshots:
        if snapshot.productId != product_alias:
            continue
        snapshot_date = _utc_date(snapshot.asOfDate)
        if snapshot_date is not None:
            by_date[snapshot_date].append(snapshot)
    selected: dict[str, InventorySnapshotInput] = {}
    conflicts: set[str] = set()
    for snapshot_date, entries in by_date.items():
        quantities = {(item.quantity, item.reservedQuantity) for item in entries}
        if len(quantities) > 1:
            conflicts.add(snapshot_date)
        else:
            selected[snapshot_date] = entries[0]
    return selected, conflicts


def _snapshot_evidence_dates(period: StockoutPeriod) -> tuple[str, ...]:
    found: set[str] = set()
    for evidence in period.evidence:
        if "inventory snapshot" not in evidence.lower():
            continue
        found.update(_SNAPSHOT_DATE.findall(evidence))
    return tuple(sorted(found))


def _scenario_report(scenario: SyntheticRetailScenario) -> ScenarioStockoutReport:
    """Run the existing detector and compare only controlled, eligible labels."""
    if re.fullmatch(r"scenario_[a-z]+_[0-9]{2}", scenario.scenario_id) is None:
        raise ValueError("stockout validation accepts synthetic scenarios only")
    if re.fullmatch(r"synthetic_product_[0-9]{4}", scenario.product_alias) is None:
        raise ValueError("stockout validation accepts synthetic product aliases only")
    response = detect_stockouts(
        data=scenario.sales_mappings(),
        stock_events=scenario.stock_events,
        inventory_snapshots=scenario.inventory_snapshots,
    )
    product_analysis = next(
        (item for item in response.products if item.productId == scenario.product_alias),
        None,
    )
    periods = product_analysis.periods if product_analysis is not None else []

    visible_sales_dates = [
        _utc_date(sale.soldAt) for sale in scenario.sales_records
    ]
    visible_sales_dates = [value for value in visible_sales_dates if value is not None]
    observed_start = min(visible_sales_dates) if visible_sales_dates else None
    observed_end = max(visible_sales_dates) if visible_sales_dates else None

    snapshots, conflicting_snapshot_dates = _snapshot_index(
        scenario.inventory_snapshots, scenario.product_alias
    )
    result = ScenarioStockoutReport(
        scenario_id=scenario.scenario_id,
        product_alias=scenario.product_alias,
        ground_truth_dates=len(scenario.daily_truth),
        conflicting_snapshot_dates=len(conflicting_snapshot_dates),
    )
    truth_by_date = {day.business_date: day for day in scenario.daily_truth}
    period_by_date: dict[str, list[tuple[StockoutPeriod, tuple[str, ...]]]] = defaultdict(list)

    for period in periods:
        evidence_dates = _snapshot_evidence_dates(period)
        period_start = date.fromisoformat(period.startDate)
        period_end = date.fromisoformat(period.endDate)
        day_count = (period_end - period_start).days + 1
        snapshot_scoped = bool(evidence_dates)
        valid_point_dates = tuple(
            snapshot_date for snapshot_date in evidence_dates
            if snapshot_date in snapshots
            and snapshot_date not in conflicting_snapshot_dates
            and period.startDate <= snapshot_date <= period.endDate
        )
        if period.classification == "confirmed_stockout" and not valid_point_dates:
            result.unverified_confirmed_periods += 1
        mismatch_days = max(0, day_count - len(valid_point_dates)) if snapshot_scoped else 0
        result.point_snapshot_scope_mismatch_days += mismatch_days
        for offset in range(day_count):
            current_date = (period_start + timedelta(days=offset)).isoformat()
            period_by_date[current_date].append((period, valid_point_dates if snapshot_scoped else ()))
        result.reported_periods.append(ReportedStockoutPeriod(
            start_date=period.startDate,
            end_date=period.endDate,
            classification=period.classification,
            snapshot_evidence_dates=evidence_dates,
            point_scope_mismatch_days=mismatch_days,
            estimated_unmet_demand=period.estimatedUnmetDemand,
        ))

        if period.estimatedUnmetDemand is not None:
            covered_dates = [
                (period_start + timedelta(days=offset)).isoformat()
                for offset in range(day_count)
            ]
            missing_truth = [day for day in covered_dates if day not in truth_by_date]
            if missing_truth:
                result.unscorable_unmet_periods += 1
                result.unscorable_unmet_reason_counts["period_outside_scenario_truth"] = (
                    result.unscorable_unmet_reason_counts.get("period_outside_scenario_truth", 0) + 1
                )
            else:
                true_unmet = sum(truth_by_date[day].unmet_demand for day in covered_dates)
                estimated = float(period.estimatedUnmetDemand)
                result.estimated_unmet_demand_comparisons.append(UnmetDemandComparison(
                    start_date=period.startDate,
                    end_date=period.endDate,
                    service_classification=period.classification,
                    estimated_unmet_demand=estimated,
                    synthetic_true_unmet_demand=true_unmet,
                    error=estimated - true_unmet,
                ))

    for truth in scenario.daily_truth:
        unscorable_reason: str | None = None
        if truth.feed_completeness != "complete":
            unscorable_reason = f"feed_{truth.feed_completeness}"
        elif truth.availability == "unknown":
            unscorable_reason = "availability_unknown"
        elif truth.availability == "partial_availability":
            unscorable_reason = "partial_availability_censored"
        elif (
            observed_start is None
            or observed_end is None
            or not observed_start <= truth.business_date <= observed_end
        ):
            unscorable_reason = "outside_observed_sales_span"

        periods_on_day = period_by_date.get(truth.business_date, [])
        service_period: StockoutPeriod | None = None
        point_dates: tuple[str, ...] = ()
        if periods_on_day:
            # The detector emits non-overlapping gaps. Keep deterministic priority
            # if a malformed response nevertheless overlaps periods.
            service_period, point_dates = sorted(
                periods_on_day,
                key=lambda item: (
                    -{"confirmed_stockout": 3, "suspected_stockout": 2,
                       "unlikely_stockout": 1, "unknown": 0}.get(item[0].classification, -1),
                    item[0].startDate,
                ),
            )[0]

        point_scoped = service_period is not None and bool(
            _snapshot_evidence_dates(service_period)
        )
        point_date_verified = (
            service_period is not None
            and truth.business_date in point_dates
            and truth.business_date in snapshots
            and truth.business_date not in conflicting_snapshot_dates
        )
        conflict_for_day = truth.business_date in conflicting_snapshot_dates
        if service_period is None:
            daily_classification = "no_detected_period"
        elif point_scoped and (not point_date_verified or conflict_for_day):
            daily_classification = "unknown"
        else:
            daily_classification = service_period.classification

        # A suspected result is counted as a detector indication, not proof or
        # a calibrated probability. A confirmed result is positive only when a
        # non-conflicting zero-available snapshot exists on that exact date.
        predicted_positive = bool(
            service_period is not None
            and (
                service_period.classification == "suspected_stockout"
                or (
                    service_period.classification == "confirmed_stockout"
                    and point_date_verified
                    and snapshots[truth.business_date].quantity
                    - snapshots[truth.business_date].reservedQuantity <= 0
                )
            )
        )
        point_mismatch = bool(point_scoped and not point_date_verified)

        if unscorable_reason is not None:
            result.unscorable_dates += 1
            result.unscorable_reason_counts[unscorable_reason] = (
                result.unscorable_reason_counts.get(unscorable_reason, 0) + 1
            )
            scorable = False
            ground_truth_stockout: bool | None = None
        else:
            scorable = True
            ground_truth_stockout = truth.availability == "confirmed_stockout"
            result.scored_dates += 1
            if predicted_positive and ground_truth_stockout:
                result.true_positive += 1
            elif predicted_positive:
                result.false_positive += 1
            elif ground_truth_stockout:
                result.false_negative += 1
            else:
                result.true_negative += 1

        result.daily_results.append(DailyStockoutResult(
            scenario_id=scenario.scenario_id,
            product_alias=scenario.product_alias,
            business_date=truth.business_date,
            ground_truth_availability=truth.availability,
            ground_truth_stockout=ground_truth_stockout,
            feed_completeness=truth.feed_completeness,
            synthetic_true_gross_sales=truth.gross_sales,
            observed_gross_sales=truth.observed_gross_sales,
            latent_demand=truth.latent_demand,
            actual_unmet_demand=truth.unmet_demand,
            scorable=scorable,
            unscorable_reason=unscorable_reason,
            service_period_classification=(
                service_period.classification if service_period is not None else None
            ),
            daily_service_classification=daily_classification,
            predicted_stockout=predicted_positive,
            point_snapshot_scope_mismatch=point_mismatch,
            conflicting_snapshot_evidence=conflict_for_day,
        ))

    _metrics(result)
    result.evidence_coverage = summarize_evidence_coverage(
        scenario_count=1,
        date_records=_coverage_records(scenario, result),
    )
    if result.evidence_coverage["total_expected_dates"] != result.ground_truth_dates:
        raise AssertionError("scenario coverage must reconcile to its ground-truth dates")
    return result


def _coverage_records(
    scenario: SyntheticRetailScenario, result: ScenarioStockoutReport
) -> list[dict[str, object]]:
    event_dates = {
        str(event.createdAt)[:10]
        for event in scenario.stock_events
        if event.createdAt is not None
    }
    snapshot_dates = {
        _utc_date(snapshot.asOfDate)
        for snapshot in scenario.inventory_snapshots
    }
    records: list[dict[str, object]] = []
    for day in result.daily_results:
        diagnostics: list[str] = []
        if day.ground_truth_availability in ("partial_availability", "confirmed_stockout") \
                or day.actual_unmet_demand > 0:
            diagnostics.append("censored_demand")
        has_event = day.business_date in event_dates
        has_snapshot = day.business_date in snapshot_dates
        if not has_event and not has_snapshot:
            diagnostics.append("insufficient_inventory_evidence")

        if day.scorable:
            status, reason = "scored", None
        elif day.ground_truth_availability == "partial_availability":
            status, reason = "excluded", "partial_availability"
        elif day.feed_completeness == "incomplete":
            status, reason = "unscorable", "incomplete_feed"
        elif day.feed_completeness == "unknown":
            status, reason = "unscorable", "unknown_completeness"
        elif day.ground_truth_availability == "unknown":
            status, reason = "unscorable", "unknown_availability"
        else:
            status, reason = "unscorable", "missing_observation"
        records.append({
            "key": (scenario.scenario_id, day.business_date),
            "status": status,
            "reason": reason,
            "diagnostic_tags": diagnostics,
            "stock_event_evidence": has_event,
            "snapshot_evidence": has_snapshot,
        })
    return records


def evaluate_stockout_scenarios(
    scenarios: Sequence[SyntheticRetailScenario],
) -> StockoutValidationReport:
    """Evaluate synthetic scenarios and aggregate exact date-level confusion counts."""
    report = StockoutValidationReport(scenario_count=len(scenarios))
    all_coverage_records: list[dict[str, object]] = []
    for scenario in scenarios:
        scenario_report = _scenario_report(scenario)
        report.scenarios.append(scenario_report)
        all_coverage_records.extend(_coverage_records(scenario, scenario_report))
        for field_name in (
            "true_positive", "false_positive", "true_negative", "false_negative",
            "ground_truth_dates", "scored_dates", "unscorable_dates", "point_snapshot_scope_mismatch_days",
            "conflicting_snapshot_dates", "unverified_confirmed_periods", "unscorable_unmet_periods",
        ):
            setattr(report, field_name, getattr(report, field_name) + getattr(scenario_report, field_name))
        for reason, count in scenario_report.unscorable_reason_counts.items():
            report.unscorable_reason_counts[reason] = report.unscorable_reason_counts.get(reason, 0) + count
        for reason, count in scenario_report.unscorable_unmet_reason_counts.items():
            report.unscorable_unmet_reason_counts[reason] = (
                report.unscorable_unmet_reason_counts.get(reason, 0) + count
            )
        report.estimated_unmet_demand_comparisons.extend(
            scenario_report.estimated_unmet_demand_comparisons
        )
    _metrics(report)
    report.evidence_coverage = summarize_evidence_coverage(
        scenario_count=len(scenarios), date_records=all_coverage_records
    )
    if report.evidence_coverage["total_expected_dates"] != report.ground_truth_dates:
        raise AssertionError("stockout coverage must reconcile to ground-truth dates")
    return report


__all__ = [
    "DailyStockoutResult",
    "ReportedStockoutPeriod",
    "ScenarioStockoutReport",
    "StockoutValidationReport",
    "UnmetDemandComparison",
    "evaluate_stockout_scenarios",
]
