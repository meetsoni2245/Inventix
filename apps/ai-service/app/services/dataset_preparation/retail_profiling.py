"""Read-only profiling of raw Inventix sale items and stock movements.

This profile separates structurally valid recorded sales from demand-qualified
observations. It never infers completeness, availability, censoring, freshness,
or product lifecycle from a transaction or stock movement.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
import json
from typing import Any

import pandas as pd
from pydantic import BaseModel, ConfigDict, Field

_STOCK_EVENT_TYPES = {"STOCK_IN", "STOCK_OUT", "SALE", "RETURN"}


class RetailDataProfileReport(BaseModel):
    """Identifier-free aggregate report for one forecast request."""

    model_config = ConfigDict(extra="forbid")

    raw_sales_rows_received: int = 0
    structurally_valid_sales_rows: int = 0
    invalid_sales_rows_count: int = 0
    invalid_sales_reasons: dict[str, int] = Field(default_factory=dict)
    rows_missing_sale_item_id: int = 0
    rows_missing_transaction_id: int = 0
    repeated_sale_item_id_groups: int = 0
    valid_rows_excluded_for_repeated_sale_item_id: int = 0
    identical_business_value_groups_with_distinct_ids: int = 0
    ambiguous_identical_business_value_groups: int = 0
    ambiguous_identical_business_value_rows: int = 0
    rows_submitted_to_preparation: int = 0
    rows_retained_after_processor_deduplication: int | None = None
    processor_duplicate_rows_count: int | None = None
    prepared_sale_count: int | None = None
    forecast_qualified_sale_count: int | None = None
    recorded_product_days: int = 0
    sales_product_days_with_unqualifiable_rows: int = 0
    interior_missing_product_days: int = 0
    completeness_unknown_product_days: int = 0
    availability_unknown_product_days: int = 0
    censoring_unknown_product_days: int = 0
    demand_eligible_product_days: int = 0
    products_without_demand_eligible_days: int = 0
    zero_evidence_blocked_by_raw_sales_product_days: int = 0
    demand_ineligibility_reasons: dict[str, int] = Field(default_factory=dict)
    stock_event_rows_received: int = 0
    invalid_stock_event_rows_count: int = 0
    repeated_stock_event_id_groups: int = 0
    stock_event_counts_by_type: dict[str, int] = Field(default_factory=dict)
    stock_event_product_days: int = 0
    stock_events_prove_historical_availability: bool = False


@dataclass(frozen=True)
class RetailDataProfile:
    """Internal profile plus safe sale rows for the existing dataset preparer."""

    report: RetailDataProfileReport
    sales_for_preparation: list[dict[str, Any]]
    raw_sales_product_dates: frozenset[tuple[str, str]] = frozenset()
    unqualifiable_sales_product_dates: frozenset[tuple[str, str]] = frozenset()
    raw_sales_dates_without_product: frozenset[str] = frozenset()
    products_with_unmappable_sale_dates: frozenset[str] = frozenset()
    block_zero_evidence_for_all_products: bool = False

    def has_raw_sales_for_date(self, product_id: str, business_date: str) -> bool:
        """Fail closed when source rows occupy or cannot be mapped away from a date."""
        return (
            self.block_zero_evidence_for_all_products
            or product_id in self.products_with_unmappable_sale_dates
            or business_date in self.raw_sales_dates_without_product
            or (product_id, business_date) in self.raw_sales_product_dates
        )

    def has_unqualifiable_sales_for_date(self, product_id: str, business_date: str) -> bool:
        """Whether invalid or ambiguous source rows make this product-day unsafe."""
        return (
            self.block_zero_evidence_for_all_products
            or product_id in self.products_with_unmappable_sale_dates
            or business_date in self.raw_sales_dates_without_product
            or (product_id, business_date) in self.unqualifiable_sales_product_dates
        )


def _timestamp(value: Any) -> pd.Timestamp | None:
    if not isinstance(value, str) or not value.strip():
        return None
    parsed = pd.to_datetime(value, errors="coerce", format="mixed", utc=True)
    if pd.isna(parsed):
        return None
    return pd.Timestamp(parsed)


def _identifier(value: Any) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    return value.strip()


def _positive_integer(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        return None
    return value


def _stable_value(value: Any) -> str:
    """Make malformed nested JSON values safe for value-group diagnostics."""
    try:
        return json.dumps(value, sort_keys=True, separators=(",", ":"), default=str)
    except (TypeError, ValueError):
        return repr(value)


def _evidence_dict(value: Any) -> dict[str, Any] | None:
    if isinstance(value, Mapping):
        return dict(value)
    model_dump = getattr(value, "model_dump", None)
    if callable(model_dump):
        dumped = model_dump()
        return dumped if isinstance(dumped, dict) else None
    return None


def profile_retail_sales(
    sales: Sequence[Mapping[str, Any]] | None,
    stock_events: Sequence[Mapping[str, Any]] | None = None,
    observation_evidence: Sequence[Any] | None = None,
) -> RetailDataProfile:
    """Validate source rows and report what they do and do not establish.

    Repeated sale-item IDs are detected before the generic processor's
    value-based duplicate removal. Every row in a repeated-ID group is excluded
    from preparation. Rows with distinct IDs remain distinct even when all
    business values are identical. Repeated transaction IDs are expected for
    multi-item transactions and are never treated as duplicates.
    """
    sales_rows = list(sales or [])
    issues: Counter[str] = Counter()
    valid_rows: list[tuple[dict[str, Any], str, str, int, pd.Timestamp]] = []
    item_id_rows: dict[str, list[int]] = defaultdict(list)
    valid_business_values: dict[tuple[Any, ...], set[str]] = defaultdict(set)
    business_value_row_counts: Counter[tuple[Any, ...]] = Counter()
    business_value_rows: dict[tuple[Any, ...], list[tuple[str | None, str, str]]] = defaultdict(list)
    raw_product_days: set[tuple[str, str]] = set()
    unqualifiable_sales_product_days: set[tuple[str, str]] = set()
    raw_products: set[str] = set()
    raw_sales_dates_without_product: set[str] = set()
    products_with_unmappable_sale_dates: set[str] = set()
    block_zero_evidence_for_all_products = False
    missing_item_id_rows = 0
    missing_transaction_id_rows = 0

    for index, raw in enumerate(sales_rows):
        if not isinstance(raw, Mapping):
            issues["non_mapping_sale_row"] += 1
            block_zero_evidence_for_all_products = True
            continue

        item_id = _identifier(raw.get("id"))
        if item_id is not None:
            item_id_rows[item_id].append(index)

        product_id = _identifier(raw.get("productId"))
        sold_at = _timestamp(raw.get("soldAt"))
        if sold_at is not None:
            raw_business_date = sold_at.date().isoformat()
            if product_id is not None:
                raw_product_days.add((product_id, raw_business_date))
                raw_products.add(product_id)
            else:
                raw_sales_dates_without_product.add(raw_business_date)
        elif product_id is not None:
            products_with_unmappable_sale_dates.add(product_id)
        else:
            block_zero_evidence_for_all_products = True

        quantity = _positive_integer(raw.get("quantity"))
        if product_id is None:
            issues["invalid_product_id"] += 1
            continue
        if quantity is None:
            issues["invalid_quantity"] += 1
            if sold_at is not None:
                unqualifiable_sales_product_days.add((product_id, sold_at.date().isoformat()))
            continue
        if sold_at is None:
            issues["invalid_sold_at"] += 1
            continue

        sold_at_iso = sold_at.isoformat()
        business_date = sold_at.date().isoformat()
        transaction_id = _identifier(raw.get("transactionId"))
        if item_id is None:
            missing_item_id_rows += 1
        if transaction_id is None:
            missing_transaction_id_rows += 1

        row = dict(raw)
        row["productId"] = product_id
        row["quantity"] = quantity
        # Keep the existing UTC timestamp interpretation; normalized timestamps
        # are only used for validation and collision profiling.
        valid_rows.append((row, product_id, business_date, quantity, sold_at))
        value_key = (
            product_id,
            quantity,
            sold_at_iso,
            _stable_value(raw.get("unitPriceInCents")),
            _stable_value(raw.get("totalPriceInCents")),
        )
        business_value_row_counts[value_key] += 1
        business_value_rows[value_key].append((item_id, product_id, business_date))
        if item_id is not None:
            valid_business_values[value_key].add(item_id)

    repeated_item_ids = {
        item_id for item_id, indexes in item_id_rows.items() if len(indexes) > 1
    }
    valid_id_value_groups = sum(
        len(item_ids) > 1 for item_ids in valid_business_values.values()
    )
    ambiguous_value_groups = 0
    ambiguous_value_rows = 0
    for value_key, row_count in business_value_row_counts.items():
        grouped_rows = business_value_rows[value_key]
        if row_count > 1 and any(item_id is None for item_id, _, _ in grouped_rows):
            ambiguous_value_groups += 1
            ambiguous_value_rows += row_count
            unqualifiable_sales_product_days.update(
                (product_id, business_date)
                for _, product_id, business_date in grouped_rows
            )

    repeated_valid_rows_excluded = 0

    invalid_count = sum(issues.values())
    # A row can only increment one core validation reason above; identity
    # diagnostics are reported separately and do not make a recorded sale invalid.
    accepted_rows: list[dict[str, Any]] = []
    usable_product_days: set[tuple[str, str]] = set()
    accepted_units_by_day: Counter[tuple[str, str]] = Counter()
    for row, product_id, business_date, _quantity, _sold_at in valid_rows:
        item_id = _identifier(row.get("id"))
        if item_id is not None and item_id in repeated_item_ids:
            repeated_valid_rows_excluded += 1
            unqualifiable_sales_product_days.add((product_id, business_date))
            continue
        accepted_rows.append(row)
        usable_product_days.add((product_id, business_date))
        accepted_units_by_day[(product_id, business_date)] += row["quantity"]

    # Missing dates inside observed bounds are gaps only; this calculation does
    # not infer leading/trailing coverage or turn a gap into zero demand.
    dates_by_product: dict[str, set[pd.Timestamp]] = defaultdict(set)
    for product_id, date_text in raw_product_days:
        dates_by_product[product_id].add(pd.Timestamp(date_text))
    interior_missing_days = 0
    for dates in dates_by_product.values():
        ordered = sorted(dates)
        interior_missing_days += sum(
            max(0, (right - left).days - 1)
            for left, right in zip(ordered, ordered[1:])
        )

    evidence_by_day: dict[tuple[str, str], dict[str, Any]] = {}
    for raw_evidence in observation_evidence or []:
        evidence = _evidence_dict(raw_evidence)
        if evidence is None:
            continue
        product_id = _identifier(evidence.get("productId"))
        business_date = _identifier(evidence.get("businessDate"))
        if product_id is not None and business_date is not None:
            evidence_by_day[(product_id, business_date)] = evidence

    completeness_unknown = 0
    availability_unknown = 0
    censoring_unknown = 0
    demand_eligible_days = 0
    demand_eligible_products: set[str] = set()
    demand_reasons: Counter[str] = Counter()
    report_days = usable_product_days | raw_product_days | set(evidence_by_day)
    zero_evidence_blocked_days: set[tuple[str, str]] = set()
    for product_id, business_date in report_days:
        evidence = evidence_by_day.get((product_id, business_date))
        if evidence is None:
            completeness_unknown += 1
            availability_unknown += 1
            censoring_unknown += 1
            demand_reasons["observation_evidence_missing"] += 1
            continue
        raw_sales_on_day = (
            (product_id, business_date) in raw_product_days
            or business_date in raw_sales_dates_without_product
            or product_id in products_with_unmappable_sale_dates
            or block_zero_evidence_for_all_products
        )
        zero_claim_conflicts_with_raw_sales = evidence.get("unitsSold") == 0 and raw_sales_on_day
        if zero_claim_conflicts_with_raw_sales:
            zero_evidence_blocked_days.add((product_id, business_date))
            demand_reasons["raw_sales_present_on_zero_evidence_date"] += 1
        if (
            (product_id, business_date) in unqualifiable_sales_product_days
            or business_date in raw_sales_dates_without_product
            or product_id in products_with_unmappable_sale_dates
            or block_zero_evidence_for_all_products
        ):
            demand_reasons["sales_rows_invalid_or_identity_ambiguous"] += 1
            continue
        expected_units = accepted_units_by_day.get((product_id, business_date), 0)
        units_match = evidence.get("unitsSold") == expected_units
        if not units_match:
            demand_reasons["observation_units_mismatch"] += 1
        completeness = evidence.get("completeness", "unknown")
        availability = evidence.get("availability", "unknown")
        censoring = evidence.get("demandCensoring", "unknown")
        if completeness != "complete":
            if completeness == "unknown":
                completeness_unknown += 1
            demand_reasons["completeness_not_complete"] += 1
        if availability != "available":
            if availability == "unknown":
                availability_unknown += 1
            demand_reasons["availability_not_proven_available"] += 1
        if censoring != "none":
            if censoring == "unknown":
                censoring_unknown += 1
            demand_reasons["demand_censoring_not_ruled_out"] += 1
        if (
            completeness == "complete"
            and availability == "available"
            and censoring == "none"
            and units_match
            and not zero_claim_conflicts_with_raw_sales
        ):
            demand_eligible_days += 1
            demand_eligible_products.add(product_id)

    events = list(stock_events or [])
    event_id_rows: dict[str, int] = Counter()
    event_type_counts: Counter[str] = Counter()
    event_product_days: set[tuple[str, str]] = set()
    invalid_events = 0
    for raw_event in events:
        if not isinstance(raw_event, Mapping):
            invalid_events += 1
            continue
        event_id = _identifier(raw_event.get("id"))
        if event_id is not None:
            event_id_rows[event_id] += 1
        product_id = _identifier(raw_event.get("productId"))
        event_type = raw_event.get("eventType")
        quantity = _positive_integer(raw_event.get("quantity"))
        created_at = _timestamp(raw_event.get("createdAt"))
        if (
            product_id is None
            or not isinstance(event_type, str)
            or event_type not in _STOCK_EVENT_TYPES
            or quantity is None
            or created_at is None
        ):
            invalid_events += 1
            continue
        event_type_counts[event_type] += 1
        event_product_days.add((product_id, created_at.date().isoformat()))

    repeated_event_groups = sum(count > 1 for count in event_id_rows.values())
    report = RetailDataProfileReport(
        raw_sales_rows_received=len(sales_rows),
        structurally_valid_sales_rows=len(valid_rows),
        invalid_sales_rows_count=invalid_count,
        invalid_sales_reasons=dict(sorted(issues.items())),
        rows_missing_sale_item_id=missing_item_id_rows,
        rows_missing_transaction_id=missing_transaction_id_rows,
        repeated_sale_item_id_groups=len(repeated_item_ids),
        valid_rows_excluded_for_repeated_sale_item_id=repeated_valid_rows_excluded,
        identical_business_value_groups_with_distinct_ids=valid_id_value_groups,
        ambiguous_identical_business_value_groups=ambiguous_value_groups,
        ambiguous_identical_business_value_rows=ambiguous_value_rows,
        rows_submitted_to_preparation=len(accepted_rows),
        recorded_product_days=len(raw_product_days),
        sales_product_days_with_unqualifiable_rows=len(unqualifiable_sales_product_days),
        interior_missing_product_days=interior_missing_days,
        completeness_unknown_product_days=completeness_unknown,
        availability_unknown_product_days=availability_unknown,
        censoring_unknown_product_days=censoring_unknown,
        demand_eligible_product_days=demand_eligible_days,
        products_without_demand_eligible_days=len(raw_products - demand_eligible_products),
        zero_evidence_blocked_by_raw_sales_product_days=len(zero_evidence_blocked_days),
        demand_ineligibility_reasons=dict(sorted(demand_reasons.items())),
        stock_event_rows_received=len(events),
        invalid_stock_event_rows_count=invalid_events,
        repeated_stock_event_id_groups=repeated_event_groups,
        stock_event_counts_by_type=dict(sorted(event_type_counts.items())),
        stock_event_product_days=len(event_product_days),
        stock_events_prove_historical_availability=False,
    )
    return RetailDataProfile(
        report=report,
        sales_for_preparation=accepted_rows,
        raw_sales_product_dates=frozenset(raw_product_days),
        unqualifiable_sales_product_dates=frozenset(
            (product_id, business_date)
            for product_id, business_date in unqualifiable_sales_product_days
            if product_id
        ),
        raw_sales_dates_without_product=frozenset(raw_sales_dates_without_product),
        products_with_unmappable_sale_dates=frozenset(products_with_unmappable_sale_dates),
        block_zero_evidence_for_all_products=block_zero_evidence_for_all_products,
    )
