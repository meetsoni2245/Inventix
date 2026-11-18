"""Deterministic synthetic inventory scenarios with independent ground truth.

This module is benchmark-only. It describes controlled inventory mechanics; it
does not model or claim real-retail behavior. Daily truth remains separate from
the sales, event, and snapshot inputs supplied to a system under test.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
import re
from typing import Literal

from app.schemas.stockout import InventorySnapshotInput, StockEventInput
from benchmarks.retail_evidence_reporting import summarize_evidence_coverage

FeedCompleteness = Literal["complete", "incomplete", "unknown"]
AvailabilityTruth = Literal["available", "partial_availability", "confirmed_stockout"]
MovementType = Literal["STOCK_IN", "STOCK_OUT", "RETURN"]


def _require_nonnegative_int(value: int, name: str) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"{name} must be a non-negative integer")


def _parse_date(value: str, name: str) -> date:
    try:
        parsed = date.fromisoformat(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{name} must be an ISO calendar date") from exc
    if parsed.isoformat() != value:
        raise ValueError(f"{name} must be an ISO calendar date")
    return parsed


@dataclass(frozen=True)
class SyntheticMovement:
    """Known synthetic movement applied at the start of its calendar day."""

    business_date: str
    event_type: MovementType
    quantity: int

    def __post_init__(self) -> None:
        _parse_date(self.business_date, "business_date")
        if self.event_type not in ("STOCK_IN", "STOCK_OUT", "RETURN"):
            raise ValueError("event_type must be STOCK_IN, STOCK_OUT, or RETURN")
        if isinstance(self.quantity, bool) or not isinstance(self.quantity, int) or self.quantity < 1:
            raise ValueError("movement quantity must be a positive integer")


@dataclass(frozen=True)
class SyntheticDayTruth:
    """Independent per-day simulated truth; never derived from detector output."""

    business_date: str
    latent_demand: int
    gross_sales: int
    observed_gross_sales: int | None
    unmet_demand: int
    available_stock_before_demand: int
    ending_stock: int
    availability: AvailabilityTruth
    feed_completeness: FeedCompleteness

    def __post_init__(self) -> None:
        _parse_date(self.business_date, "business_date")
        for name in (
            "latent_demand", "gross_sales", "unmet_demand",
            "available_stock_before_demand", "ending_stock",
        ):
            _require_nonnegative_int(getattr(self, name), name)
        if self.observed_gross_sales is not None:
            _require_nonnegative_int(self.observed_gross_sales, "observed_gross_sales")
        if self.feed_completeness not in ("complete", "incomplete", "unknown"):
            raise ValueError("unsupported feed completeness status")
        if self.availability not in ("available", "partial_availability", "confirmed_stockout"):
            raise ValueError("unsupported availability truth")
        if self.gross_sales + self.unmet_demand != self.latent_demand:
            raise ValueError("gross_sales + unmet_demand must equal latent_demand")
        if self.gross_sales > self.available_stock_before_demand:
            raise ValueError("gross_sales cannot exceed available stock")
        if self.ending_stock != self.available_stock_before_demand - self.gross_sales:
            raise ValueError("ending_stock must reconcile to available stock and gross sales")
        if self.feed_completeness == "complete":
            if self.observed_gross_sales != self.gross_sales:
                raise ValueError("complete feed must expose the exact gross daily sales total")
        elif self.observed_gross_sales is not None:
            raise ValueError("incomplete or unknown feed cannot expose a certified daily total")

        expected_availability = (
            "confirmed_stockout" if self.available_stock_before_demand == 0 else
            "partial_availability" if self.gross_sales < self.latent_demand else
            "available"
        )
        if self.availability != expected_availability:
            raise ValueError("availability truth is inconsistent with simulated inventory and demand")

    @property
    def demand_eligible(self) -> bool:
        """Whether this controlled day has a complete, available demand target."""
        return self.feed_completeness == "complete" and self.availability == "available"


@dataclass(frozen=True)
class SyntheticSaleRecord:
    """Synthetic positive-quantity sales row compatible with dataset preparation."""

    id: str
    productId: str
    quantity: int
    soldAt: str
    unitPriceInCents: int
    totalPriceInCents: int

    def as_mapping(self) -> dict[str, str | int]:
        return {
            "id": self.id,
            "productId": self.productId,
            "quantity": self.quantity,
            "soldAt": self.soldAt,
            "unitPriceInCents": self.unitPriceInCents,
            "totalPriceInCents": self.totalPriceInCents,
        }


@dataclass(frozen=True)
class SyntheticRetailScenario:
    """A frozen generated input bundle and its independent daily truth."""

    scenario_id: str
    product_alias: str
    daily_truth: tuple[SyntheticDayTruth, ...]
    sales_records: tuple[SyntheticSaleRecord, ...]
    stock_events: tuple[StockEventInput, ...]
    inventory_snapshots: tuple[InventorySnapshotInput, ...]

    def sales_mappings(self) -> list[dict[str, str | int]]:
        return [sale.as_mapping() for sale in self.sales_records]


def _synthetic_evidence_dates(scenario: SyntheticRetailScenario) -> tuple[set[str], set[str]]:
    """Return synthetic event/snapshot dates without exposing source event identities."""
    expected_dates = {day.business_date for day in scenario.daily_truth}
    event_dates = {
        str(event.createdAt)[:10]
        for event in scenario.stock_events
        if event.createdAt and str(event.createdAt)[:10] in expected_dates
    }
    snapshot_dates = {
        str(snapshot.asOfDate)[:10]
        for snapshot in scenario.inventory_snapshots
        if snapshot.asOfDate and str(snapshot.asOfDate)[:10] in expected_dates
    }
    return event_dates, snapshot_dates


def scenario_evidence_report(scenarios: Sequence[SyntheticRetailScenario]) -> dict:
    """Summarize synthetic daily truth, demand eligibility, and evidence coverage."""
    date_records: list[dict[str, object]] = []
    per_scenario: list[dict[str, object]] = []
    expected_dates = 0
    demand_scored = demand_unscorable = demand_excluded = 0
    reason_counts: dict[str, int] = {}
    excluded_reason_counts: dict[str, int] = {}
    known_observed_gross = latent_total = gross_total = unmet_total = 0
    unknown_observed_sales_dates = 0

    for scenario in scenarios:
        if re.fullmatch(r"scenario_[a-z]+_[0-9]{2}", scenario.scenario_id) is None:
            raise ValueError("scenario report requires a synthetic scenario identifier")
        if re.fullmatch(r"synthetic_product_[0-9]{4}", scenario.product_alias) is None:
            raise ValueError("scenario report requires a synthetic product alias")
        event_dates, snapshot_dates = _synthetic_evidence_dates(scenario)
        scenario_records: list[dict[str, object]] = []
        for day in scenario.daily_truth:
            diagnostics: list[str] = []
            if day.availability in ("partial_availability", "confirmed_stockout") or day.unmet_demand > 0:
                diagnostics.append("censored_demand")
            if day.business_date not in event_dates and day.business_date not in snapshot_dates:
                diagnostics.append("insufficient_inventory_evidence")

            reason: str | None = None
            if day.feed_completeness == "incomplete":
                status, reason = "unscorable", "incomplete_feed"
            elif day.feed_completeness == "unknown":
                status, reason = "unscorable", "unknown_completeness"
            elif day.availability == "unknown":
                status, reason = "unscorable", "unknown_availability"
            elif day.availability == "partial_availability":
                status, reason = "excluded", "partial_availability"
            elif day.availability == "confirmed_stockout":
                status, reason = "excluded", "censored_demand"
            else:
                status = "scored"

            row = {
                "key": (scenario.scenario_id, day.business_date),
                "status": status,
                "reason": reason,
                "diagnostic_tags": diagnostics,
                "stock_event_evidence": day.business_date in event_dates,
                "snapshot_evidence": day.business_date in snapshot_dates,
            }
            date_records.append(row)
            scenario_records.append(row)
            if status == "scored":
                demand_scored += 1
            elif status == "unscorable":
                demand_unscorable += 1
                reason_counts[reason] = reason_counts.get(reason, 0) + 1
            else:
                demand_excluded += 1
                excluded_reason_counts[reason] = excluded_reason_counts.get(reason, 0) + 1
            if day.observed_gross_sales is None:
                unknown_observed_sales_dates += 1
            else:
                known_observed_gross += day.observed_gross_sales
            latent_total += day.latent_demand
            gross_total += day.gross_sales
            unmet_total += day.unmet_demand
        expected_dates += len(scenario.daily_truth)
        per_scenario.append({
            "scenario_id": scenario.scenario_id,
            "product_alias": scenario.product_alias,
            "total_expected_dates": len(scenario.daily_truth),
            "demand_scored_dates": sum(row["status"] == "scored" for row in scenario_records),
            "demand_unscorable_dates": sum(row["status"] == "unscorable" for row in scenario_records),
            "demand_excluded_dates": sum(row["status"] == "excluded" for row in scenario_records),
            "coverage": summarize_evidence_coverage(scenario_count=1, date_records=scenario_records),
        })

    coverage = summarize_evidence_coverage(scenario_count=len(scenarios), date_records=date_records)
    assert expected_dates == coverage["total_expected_dates"]
    assert demand_scored + demand_unscorable + demand_excluded == expected_dates
    assert sum(reason_counts.values()) == demand_unscorable
    assert sum(excluded_reason_counts.values()) == demand_excluded
    return {
        "synthetic_only": True,
        "report_scope": "controlled synthetic ground truth; demand eligibility coverage",
        "scenario_count": len(scenarios),
        "total_expected_dates": expected_dates,
        "demand_scored_dates": demand_scored,
        "demand_unscorable_dates": demand_unscorable,
        "demand_excluded_dates": demand_excluded,
        "unscorable_reason_counts": dict(sorted(reason_counts.items())),
        "excluded_reason_counts": dict(sorted(excluded_reason_counts.items())),
        "observed_gross_sales_known_total": known_observed_gross,
        "observed_gross_sales_unknown_dates": unknown_observed_sales_dates,
        "synthetic_true_gross_sales_total": gross_total,
        "latent_demand_total": latent_total,
        "actual_unmet_demand_total": unmet_total,
        "coverage": coverage,
        "scenarios": per_scenario,
    }


def build_synthetic_scenario(
    *,
    scenario_id: str,
    latent_demand: Sequence[int],
    opening_stock: int,
    start_date: str = "2026-01-01",
    movements: Sequence[SyntheticMovement] = (),
    feed_completeness: Mapping[int, FeedCompleteness] | None = None,
    snapshot_day_offsets: Sequence[int] = (),
    product_alias: str = "synthetic_product_0001",
) -> SyntheticRetailScenario:
    """Generate a deterministic scenario with known truth and bounded quantities.

    Synthetic movements are applied before that date's demand. A snapshot at a
    selected offset captures opening on-hand stock for that day, before those
    day's movements. These timing rules are simulation conventions, not claims
    about the production event timestamp semantics.
    """
    if re.fullmatch(r"scenario_[a-z]+_[0-9]{2}", scenario_id) is None:
        raise ValueError("scenario_id must use the synthetic scenario_<name>_<two digits> form")
    if re.fullmatch(r"synthetic_product_[0-9]{4}", product_alias) is None:
        raise ValueError("product_alias must use the synthetic_product_<four digits> form")
    _require_nonnegative_int(opening_stock, "opening_stock")
    if not latent_demand:
        raise ValueError("latent_demand must contain at least one daily value")
    for demand in latent_demand:
        _require_nonnegative_int(demand, "latent_demand item")

    start = _parse_date(start_date, "start_date")
    dates = [(start + timedelta(days=offset)).isoformat() for offset in range(len(latent_demand))]
    date_offsets = {day: offset for offset, day in enumerate(dates)}
    movements_by_offset: dict[int, list[SyntheticMovement]] = {}
    for movement in movements:
        if movement.business_date not in date_offsets:
            raise ValueError("movement date must fall inside the scenario period")
        movements_by_offset.setdefault(date_offsets[movement.business_date], []).append(movement)

    completeness_by_offset = dict(feed_completeness or {})
    for offset, status in completeness_by_offset.items():
        if isinstance(offset, bool) or not isinstance(offset, int) or not 0 <= offset < len(dates):
            raise ValueError("feed completeness offsets must identify a scenario day")
        if status not in ("complete", "incomplete", "unknown"):
            raise ValueError("unsupported feed completeness status")

    snapshots = set(snapshot_day_offsets)
    if any(isinstance(offset, bool) or not isinstance(offset, int) or not 0 <= offset < len(dates) for offset in snapshots):
        raise ValueError("snapshot offsets must identify a scenario day")

    stock = opening_stock
    day_truth: list[SyntheticDayTruth] = []
    sales: list[SyntheticSaleRecord] = []
    events: list[StockEventInput] = []
    inventory_snapshots: list[InventorySnapshotInput] = []

    for offset, (business_date, daily_latent_demand) in enumerate(zip(dates, latent_demand)):
        if offset in snapshots:
            inventory_snapshots.append(InventorySnapshotInput(
                productId=product_alias,
                quantity=stock,
                reservedQuantity=0,
                asOfDate=f"{business_date}T00:00:00Z",
            ))

        for movement in movements_by_offset.get(offset, []):
            if movement.event_type == "STOCK_OUT":
                if movement.quantity > stock:
                    raise ValueError("synthetic STOCK_OUT cannot exceed the available on-hand stock")
                stock -= movement.quantity
            else:
                stock += movement.quantity
            events.append(StockEventInput(
                id=f"{scenario_id}_event_{len(events) + 1:04d}",
                productId=product_alias,
                eventType=movement.event_type,
                quantity=movement.quantity,
                createdAt=f"{business_date}T00:00:00Z",
            ))

        available = stock
        gross_sales = min(daily_latent_demand, available)
        unmet_demand = daily_latent_demand - gross_sales
        ending_stock = available - gross_sales
        availability: AvailabilityTruth = (
            "confirmed_stockout" if available == 0 else
            "partial_availability" if gross_sales < daily_latent_demand else
            "available"
        )
        completeness = completeness_by_offset.get(offset, "complete")
        observed_total = gross_sales if completeness == "complete" else None
        day_truth.append(SyntheticDayTruth(
            business_date=business_date,
            latent_demand=daily_latent_demand,
            gross_sales=gross_sales,
            observed_gross_sales=observed_total,
            unmet_demand=unmet_demand,
            available_stock_before_demand=available,
            ending_stock=ending_stock,
            availability=availability,
            feed_completeness=completeness,
        ))
        if completeness == "complete" and gross_sales > 0:
            sales.append(SyntheticSaleRecord(
                id=f"{scenario_id}_sale_{len(sales) + 1:04d}",
                productId=product_alias,
                quantity=gross_sales,
                soldAt=f"{business_date}T12:00:00Z",
                unitPriceInCents=100,
                totalPriceInCents=gross_sales * 100,
            ))
        stock = ending_stock

    return SyntheticRetailScenario(
        scenario_id=scenario_id,
        product_alias=product_alias,
        daily_truth=tuple(day_truth),
        sales_records=tuple(sales),
        stock_events=tuple(events),
        inventory_snapshots=tuple(inventory_snapshots),
    )


__all__ = [
    "AvailabilityTruth",
    "FeedCompleteness",
    "SyntheticDayTruth",
    "SyntheticMovement",
    "SyntheticRetailScenario",
    "SyntheticSaleRecord",
    "build_synthetic_scenario",
    "scenario_evidence_report",
]
