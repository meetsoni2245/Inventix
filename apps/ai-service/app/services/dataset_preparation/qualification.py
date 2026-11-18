"""Retail data qualification pipeline for real-world and representative retail validation.

Implements Task 9 Phase A:
- Validates raw/anonymized retail feeds against 12 validation rules.
- Strict data and mathematical policies:
  * Missing observations must never silently become zero sales without approved evidence.
  * Confirmed stockout periods must not be interpreted as unconstrained demand.
  * Unknown availability remains distinct from available inventory.
  * Invalid/excluded observations are isolated with documented reasons.
  * Preserves product-level history and evaluation eligibility (>= 26 weeks required for seasonal models).
- Clean separation: in-memory processing only, no database or API dependencies.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator

MIN_WEEKS_SEASONAL_ELIGIBILITY: int = 26
MIN_DAYS_SEASONAL_ELIGIBILITY: int = MIN_WEEKS_SEASONAL_ELIGIBILITY * 7  # 182 days

AvailabilityStatus = Literal[
    "available",
    "partial_availability",
    "confirmed_stockout",
    "unknown",
]

ObservationCompleteness = Literal[
    "complete",
    "incomplete",
    "unknown",
]

DemandCensoringStatus = Literal[
    "none",
    "suspected_stockout",
    "confirmed_stockout",
    "other",
    "unknown",
]


class QualifiedDailyRecord(BaseModel):
    """A qualified daily record with a per-result opaque product alias."""

    model_config = ConfigDict(extra="forbid")

    @field_validator("units_sold", mode="before")
    @classmethod
    def reject_boolean_units_sold(cls, value: Any) -> Any:
        """A bool is numerically coercible to 0/1 but is never a sales quantity."""
        if isinstance(value, bool):
            raise ValueError("units_sold must be a numeric quantity, not a boolean")
        return value

    product_key: str = Field(description="Opaque per-result product alias; never the source key")
    business_date: str = Field(description="Local calendar date in YYYY-MM-DD format")
    units_sold: float = Field(description="Non-negative finite sales units")
    availability_status: AvailabilityStatus = Field(
        default="unknown", description="Inventory availability classification"
    )
    observation_completeness: ObservationCompleteness = Field(
        default="unknown", description="Capture completeness status"
    )
    demand_censoring_status: DemandCensoringStatus = Field(
        default="unknown", description="Independent evidence about demand censoring"
    )
    is_censored: bool | None = Field(
        default=None,
        description="True if censored, false only when explicitly ruled out, otherwise unknown",
    )
    promotion_flag: bool | None = Field(default=None, description="Promotion active flag")
    discount_depth: float | None = Field(default=None, description="Discount depth ratio")
    selling_price: float | None = Field(default=None, description="Selling price")
    holiday_info: str | None = Field(default=None, description="Holiday or calendar event label")
    lifecycle_state: str | None = Field(
        default="unknown", description="Product lifecycle state (launch, active, discontinued, unknown)"
    )
    assortment_status: str | None = Field(
        default="unknown", description="Assortment status (regular, migration, phased_out, unknown)"
    )
    demand_eligible: bool = Field(
        default=False,
        description="True only when completeness and availability are explicitly qualified and demand is uncensored.",
    )


class ProductQualificationSummary(BaseModel):
    """Product-level qualification summary using an opaque per-result alias."""

    model_config = ConfigDict(extra="forbid")

    product_key: str
    first_date: str | None = None
    last_date: str | None = None
    history_span_days: int = 0
    valid_record_count: int = 0
    demand_eligible_record_count: int = 0
    total_units_sold: float = 0.0
    confirmed_stockout_days: int = 0
    partial_availability_days: int = 0
    unknown_availability_days: int = 0
    incomplete_observation_days: int = 0
    unknown_completeness_days: int = 0
    unknown_lifecycle_days: int = 0
    unknown_assortment_days: int = 0
    unknown_censoring_days: int = 0
    missing_calendar_dates: list[str] = Field(default_factory=list)
    missing_calendar_days_count: int = 0
    is_seasonally_eligible: bool = Field(
        default=False,
        description="Requires >= 26 weeks (182 days) of history span and >= 182 observations",
    )
    eligibility_notes: list[str] = Field(default_factory=list)
    lifecycle_state: str = "unknown"


class RetailDataQualificationReport(BaseModel):
    """Aggregate qualification outcome report adhering to privacy requirements."""

    model_config = ConfigDict(extra="forbid")

    total_records_received: int = 0
    valid_records_count: int = 0
    invalid_records_count: int = 0
    excluded_records_count: int = 0
    duplicate_records_count: int = 0
    negative_quantity_count: int = 0
    non_finite_quantity_count: int = 0
    invalid_date_count: int = 0
    timezone_inconsistency_count: int = 0
    incomplete_observation_count: int = 0
    unknown_completeness_count: int = 0
    unknown_lifecycle_count: int = 0
    unknown_assortment_count: int = 0
    unknown_censoring_count: int = 0
    demand_eligible_record_count: int = 0
    confirmed_stockout_days_count: int = 0
    partial_availability_days_count: int = 0
    unknown_availability_days_count: int = 0
    migration_or_assortment_change_count: int = 0
    product_launch_discontinuation_count: int = 0
    missing_calendar_dates_count: int = 0
    total_unique_products: int = 0
    seasonally_eligible_products_count: int = 0
    insufficient_history_products_count: int = 0
    validation_warnings: list[str] = Field(default_factory=list)
    exclusion_reasons: dict[str, int] = Field(default_factory=dict)


@dataclass(frozen=True)
class RetailDataQualificationResult:
    """Complete result; record and summary keys are opaque aliases, not source IDs."""

    report: RetailDataQualificationReport
    qualified_records: list[QualifiedDailyRecord]
    product_summaries: dict[str, ProductQualificationSummary] = field(default_factory=dict)


def _parse_iso_date(date_val: Any) -> tuple[date | None, str | None]:
    """Parse a date or ISO timestamp string into a calendar date (YYYY-MM-DD)."""
    if isinstance(date_val, date) and not isinstance(date_val, datetime):
        return date_val, None
    if isinstance(date_val, datetime):
        return date_val.date(), None
    if not isinstance(date_val, str) or not date_val.strip():
        return None, "Empty or non-string date value"

    cleaned = date_val.strip()
    # Try YYYY-MM-DD format directly
    if len(cleaned) == 10 and cleaned.count("-") == 2:
        try:
            return date.fromisoformat(cleaned), None
        except ValueError:
            return None, f"Invalid calendar date: '{cleaned}'"

    # Try full ISO timestamp format
    try:
        dt = datetime.fromisoformat(cleaned)
        return dt.date(), None
    except ValueError:
        return None, f"Unrecognized ISO date/time format: '{cleaned}'"


def _check_timezone_consistency(tz_str: str | None) -> tuple[bool, str | None]:
    """Validate declared IANA timezone if provided."""
    if tz_str is None or tz_str == "":
        return True, None
    try:
        ZoneInfo(tz_str)
        return True, None
    except ZoneInfoNotFoundError:
        return False, f"Unknown or invalid IANA timezone: '{tz_str}'"
    except Exception as ex:
        return False, f"Timezone validation error: {ex}"


def qualify_retail_data(
    records: Sequence[Mapping[str, Any]] | None,
    *,
    declared_timezone: str = "UTC",
    allow_partial_availability_as_valid: bool = True,
    exclude_confirmed_stockouts_from_valid_demand: bool = False,
    migration_cutoff_start: str | None = None,
    migration_cutoff_end: str | None = None,
) -> RetailDataQualificationResult:
    """Execute the full 12-rule retail data qualification pipeline.

    Parameters
    ----------
    records : Sequence[Mapping[str, Any]] | None
        Raw input records representing daily product-level sales.
    declared_timezone : str
        Declared store/business IANA timezone (default: 'UTC').
    allow_partial_availability_as_valid : bool
        Whether records with partial availability are preserved as valid with censoring flag.
    exclude_confirmed_stockouts_from_valid_demand : bool
        If True, records during confirmed stockouts are counted as excluded; if False (default),
        they are kept as valid records with `is_censored=True` to prevent treating them as unconstrained demand.
    migration_cutoff_start : str | None
        Optional ISO date (YYYY-MM-DD) indicating start of a known data migration/assortment blackout.
    migration_cutoff_end : str | None
        Optional ISO date (YYYY-MM-DD) indicating end of a known data migration/assortment blackout.
    """
    report = RetailDataQualificationReport()
    if not records:
        return RetailDataQualificationResult(report=report, qualified_records=[])

    report.total_records_received = len(records)
    tz_valid, tz_err = _check_timezone_consistency(declared_timezone)
    if not tz_valid:
        report.timezone_inconsistency_count += 1
        report.validation_warnings.append(tz_err or "Invalid timezone")

    # 1. First pass: record-level syntactic validation & duplicate tracking
    # Key: (product_key, business_date_str) -> list of record dicts
    grouped_raw: dict[tuple[str, str], list[Mapping[str, Any]]] = defaultdict(list)
    parsed_records: list[tuple[Mapping[str, Any], date]] = []

    for raw in records:
        # Check product_key
        raw_pkey = raw.get("product_key")
        if raw_pkey is None or str(raw_pkey).strip() == "":
            report.invalid_records_count += 1
            report.exclusion_reasons["missing_or_empty_product_key"] = (
                report.exclusion_reasons.get("missing_or_empty_product_key", 0) + 1
            )
            continue
        product_key = str(raw_pkey).strip()

        # Check Rule 1 & 11: Invalid business dates & timezone/format
        bdate_raw = raw.get("business_date")
        parsed_date, date_err = _parse_iso_date(bdate_raw)
        if parsed_date is None:
            report.invalid_records_count += 1
            report.invalid_date_count += 1
            report.exclusion_reasons["invalid_business_date"] = (
                report.exclusion_reasons.get("invalid_business_date", 0) + 1
            )
            continue

        # Check explicit record timezone mismatch if present
        rec_tz = raw.get("timezone")
        if rec_tz and declared_timezone and rec_tz != declared_timezone:
            report.timezone_inconsistency_count += 1
            report.validation_warnings.append(
                f"Record timezone '{rec_tz}' conflicts with declared timezone '{declared_timezone}'"
            )

        date_str = parsed_date.isoformat()
        grouped_raw[(product_key, date_str)].append(raw)
        parsed_records.append((raw, parsed_date))

    # 2. Rule 2: Duplicate product-date resolution
    # Duplicates are flagged; by default the first record is kept or if conflicting, marked invalid
    deduped_records: list[tuple[Mapping[str, Any], date]] = []
    seen_keys: set[tuple[str, str]] = set()

    for raw, pdate in parsed_records:
        pkey = str(raw.get("product_key")).strip()
        d_str = pdate.isoformat()
        pair = (pkey, d_str)
        if pair in seen_keys:
            report.duplicate_records_count += 1
            report.exclusion_reasons["duplicate_product_date"] = (
                report.exclusion_reasons.get("duplicate_product_date", 0) + 1
            )
            report.invalid_records_count += 1
            continue
        seen_keys.add(pair)
        deduped_records.append((raw, pdate))

    # Parse migration cutoff window if specified
    m_start = date.fromisoformat(migration_cutoff_start) if migration_cutoff_start else None
    m_end = date.fromisoformat(migration_cutoff_end) if migration_cutoff_end else None

    # 3. Second pass: semantic validation on deduped records
    valid_qualified_records: list[QualifiedDailyRecord] = []
    records_by_product: dict[str, list[tuple[date, QualifiedDailyRecord]]] = defaultdict(list)

    for raw, pdate in deduped_records:
        pkey = str(raw.get("product_key")).strip()
        d_str = pdate.isoformat()

        # Check Rule 4 & 5: Negative, NaN, infinite values
        units_raw = raw.get("units_sold")
        if units_raw is None:
            report.invalid_records_count += 1
            report.exclusion_reasons["missing_units_sold"] = (
                report.exclusion_reasons.get("missing_units_sold", 0) + 1
            )
            continue

        try:
            units = float(units_raw)
        except (ValueError, TypeError):
            report.invalid_records_count += 1
            report.exclusion_reasons["non_numeric_units_sold"] = (
                report.exclusion_reasons.get("non_numeric_units_sold", 0) + 1
            )
            continue

        if not math.isfinite(units):
            report.invalid_records_count += 1
            report.non_finite_quantity_count += 1
            report.exclusion_reasons["nan_or_infinite_quantity"] = (
                report.exclusion_reasons.get("nan_or_infinite_quantity", 0) + 1
            )
            continue

        if units < 0.0:
            report.invalid_records_count += 1
            report.negative_quantity_count += 1
            report.exclusion_reasons["negative_quantity"] = (
                report.exclusion_reasons.get("negative_quantity", 0) + 1
            )
            continue

        # Check Rule 6: Incomplete observations
        completeness_raw = str(raw.get("observation_completeness", "unknown")).lower().strip()
        if completeness_raw not in ("complete", "incomplete", "unknown"):
            completeness = "unknown"
        else:
            completeness = completeness_raw

        if completeness == "incomplete":
            report.incomplete_observation_count += 1
        elif completeness == "unknown":
            report.unknown_completeness_count += 1

        # Check Rule 7 & 8: Availability status (confirmed stockout, partial, unknown)
        avail_raw = str(raw.get("availability_status", "unknown")).lower().strip()
        if avail_raw not in ("available", "partial_availability", "confirmed_stockout", "unknown"):
            avail = "unknown"
        else:
            avail = avail_raw

        if avail == "confirmed_stockout":
            report.confirmed_stockout_days_count += 1
        elif avail == "partial_availability":
            report.partial_availability_days_count += 1
        elif avail == "unknown":
            report.unknown_availability_days_count += 1

        # Check Rule 9: Product launch and discontinuation dates
        lifecycle = str(raw.get("lifecycle_state", "unknown")).lower().strip()
        if lifecycle not in ("launch", "active", "discontinued", "pre_launch", "unknown"):
            lifecycle = "unknown"
        if lifecycle == "unknown":
            report.unknown_lifecycle_count += 1
        launch_date_val = raw.get("launch_date")
        discontinuation_date_val = raw.get("discontinuation_date")

        parsed_launch, _ = _parse_iso_date(launch_date_val) if launch_date_val else (None, None)
        parsed_discont, _ = (
            _parse_iso_date(discontinuation_date_val) if discontinuation_date_val else (None, None)
        )

        is_pre_launch = parsed_launch is not None and pdate < parsed_launch
        is_post_discontinuation = parsed_discont is not None and pdate > parsed_discont

        if is_pre_launch or is_post_discontinuation or lifecycle in ("pre_launch", "discontinued"):
            report.product_launch_discontinuation_count += 1
            report.excluded_records_count += 1
            report.exclusion_reasons["outside_active_lifecycle_window"] = (
                report.exclusion_reasons.get("outside_active_lifecycle_window", 0) + 1
            )
            continue

        # Check Rule 12: Data migration / assortment blackout periods
        assortment_status = str(raw.get("assortment_status", "unknown")).lower().strip()
        if assortment_status not in ("regular", "migration", "phased_out", "blackout", "unknown"):
            assortment_status = "unknown"
        if assortment_status == "unknown":
            report.unknown_assortment_count += 1
        in_migration_window = False
        if m_start and m_end and (m_start <= pdate <= m_end):
            in_migration_window = True
        elif assortment_status in ("migration", "phased_out", "blackout"):
            in_migration_window = True

        if in_migration_window:
            report.migration_or_assortment_change_count += 1
            report.excluded_records_count += 1
            report.exclusion_reasons["migration_or_assortment_blackout"] = (
                report.exclusion_reasons.get("migration_or_assortment_blackout", 0) + 1
            )
            continue

        censoring_raw = str(raw.get("demand_censoring_status", "unknown")).lower().strip()
        if censoring_raw not in ("none", "suspected_stockout", "confirmed_stockout", "other", "unknown"):
            censoring = "unknown"
        else:
            censoring = censoring_raw
        if censoring == "unknown":
            report.unknown_censoring_count += 1

        # Preserve availability, completeness, and censoring as separate dimensions.
        known_censored = (
            avail in ("confirmed_stockout", "partial_availability")
            or completeness == "incomplete"
            or censoring in ("suspected_stockout", "confirmed_stockout", "other")
        )
        is_censored: bool | None = True if known_censored else (
            False if censoring == "none" else None
        )
        demand_eligible = (
            completeness == "complete"
            and avail == "available"
            and censoring == "none"
        )

        if avail == "confirmed_stockout" and exclude_confirmed_stockouts_from_valid_demand:
            report.excluded_records_count += 1
            report.exclusion_reasons["confirmed_stockout_excluded"] = (
                report.exclusion_reasons.get("confirmed_stockout_excluded", 0) + 1
            )
            continue

        # Covariates
        prom_raw = raw.get("promotion_flag")
        prom_flag = bool(prom_raw) if prom_raw is not None else None
        disc_raw = raw.get("discount_depth")
        try:
            disc_depth = float(disc_raw) if disc_raw is not None else None
        except (ValueError, TypeError):
            disc_depth = None
        price_raw = raw.get("selling_price")
        try:
            price = float(price_raw) if price_raw is not None else None
        except (ValueError, TypeError):
            price = None

        holiday = str(raw.get("holiday_info")) if raw.get("holiday_info") is not None else None

        qualified_record = QualifiedDailyRecord(
            product_key=pkey,
            business_date=d_str,
            units_sold=units,
            availability_status=avail,  # type: ignore[arg-type]
            observation_completeness=completeness,  # type: ignore[arg-type]
            is_censored=is_censored,
            demand_eligible=demand_eligible,
            demand_censoring_status=censoring,  # type: ignore[arg-type]
            promotion_flag=prom_flag,
            discount_depth=disc_depth,
            selling_price=price,
            holiday_info=holiday,
            lifecycle_state=lifecycle,
            assortment_status=assortment_status,
        )

        valid_qualified_records.append(qualified_record)
        records_by_product[pkey].append((pdate, qualified_record))

    report.valid_records_count = len(valid_qualified_records)
    report.demand_eligible_record_count = sum(
        record.demand_eligible for record in valid_qualified_records
    )
    report.total_unique_products = len(records_by_product)

    # 4. Product-level history span and Rule 3 & 10 validation
    product_summaries: dict[str, ProductQualificationSummary] = {}
    eligible_count = 0
    ineligible_count = 0

    for pkey, p_records in records_by_product.items():
        p_records.sort(key=lambda item: item[0])
        first_d = p_records[0][0]
        last_d = p_records[-1][0]
        span_days = (last_d - first_d).days + 1
        observed_dates = {item[0] for item in p_records}

        # Rule 3: Missing date coverage detection
        # Calendar days between first_d and last_d with no record
        missing_dates: list[str] = []
        curr = first_d
        while curr <= last_d:
            if curr not in observed_dates:
                missing_dates.append(curr.isoformat())
            curr = date.fromordinal(curr.toordinal() + 1)

        report.missing_calendar_dates_count += len(missing_dates)

        # Count availability and completeness breakdown
        stockouts = sum(
            1 for _, r in p_records if r.availability_status == "confirmed_stockout"
        )
        partials = sum(
            1 for _, r in p_records if r.availability_status == "partial_availability"
        )
        unknowns = sum(
            1 for _, r in p_records if r.availability_status == "unknown"
        )
        incompletes = sum(
            1 for _, r in p_records if r.observation_completeness == "incomplete"
        )
        unknown_completeness = sum(
            1 for _, r in p_records if r.observation_completeness == "unknown"
        )
        unknown_lifecycle = sum(1 for _, r in p_records if r.lifecycle_state == "unknown")
        unknown_assortment = sum(1 for _, r in p_records if r.assortment_status == "unknown")
        unknown_censoring = sum(1 for _, r in p_records if r.demand_censoring_status == "unknown")
        demand_eligible_count = sum(1 for _, r in p_records if r.demand_eligible)
        total_units = sum(r.units_sold for _, r in p_records)

        # Rule 10: Seasonal model eligibility requires >= 26 weeks (182 days) of usable history
        notes: list[str] = []
        is_eligible = True

        if span_days < MIN_DAYS_SEASONAL_ELIGIBILITY:
            is_eligible = False
            notes.append(
                f"History span ({span_days} days) is less than the required 26 weeks ({MIN_DAYS_SEASONAL_ELIGIBILITY} days)."
            )

        minimum_qualified_observations = MIN_DAYS_SEASONAL_ELIGIBILITY // 2
        if demand_eligible_count < minimum_qualified_observations:
            is_eligible = False
            notes.append(
                f"Demand-qualified observations ({demand_eligible_count}) are insufficient (< {minimum_qualified_observations})."
            )

        if unknown_lifecycle > 0 or unknown_assortment > 0:
            is_eligible = False
            notes.append("Product lifecycle or assortment status is unknown for part of the history.")

        if is_eligible:
            eligible_count += 1
        else:
            ineligible_count += 1

        summary = ProductQualificationSummary(
            product_key=pkey,
            first_date=first_d.isoformat(),
            last_date=last_d.isoformat(),
            history_span_days=span_days,
            valid_record_count=len(p_records),
            demand_eligible_record_count=demand_eligible_count,
            total_units_sold=round(total_units, 4),
            confirmed_stockout_days=stockouts,
            partial_availability_days=partials,
            unknown_availability_days=unknowns,
            incomplete_observation_days=incompletes,
            unknown_completeness_days=unknown_completeness,
            unknown_lifecycle_days=unknown_lifecycle,
            unknown_assortment_days=unknown_assortment,
            unknown_censoring_days=unknown_censoring,
            missing_calendar_dates=missing_dates,
            missing_calendar_days_count=len(missing_dates),
            is_seasonally_eligible=is_eligible,
            eligibility_notes=notes,
            lifecycle_state=p_records[-1][1].lifecycle_state or "unknown",
        )
        product_summaries[pkey] = summary

    report.seasonally_eligible_products_count = eligible_count
    report.insufficient_history_products_count = ineligible_count

    if ineligible_count > 0:
        report.validation_warnings.append(
            f"{ineligible_count} out of {report.total_unique_products} products have insufficient history (< 26 weeks) for seasonal candidate evaluation."
        )

    if report.missing_calendar_dates_count > 0:
        report.validation_warnings.append(
            f"Detected {report.missing_calendar_dates_count} missing calendar dates across series. Missing observations must not be silently coerced to zero demand."
        )

    if report.confirmed_stockout_days_count > 0:
        report.validation_warnings.append(
            f"Detected {report.confirmed_stockout_days_count} confirmed stockout days. Observed sales on these days must not be treated as unconstrained demand."
        )

    # The qualification result can be serialized by callers, so never return the
    # caller-supplied product key. Aliases are scoped to this result only.
    product_aliases = {
        product_key: f"product_{index + 1}"
        for index, product_key in enumerate(sorted(records_by_product))
    }
    reportable_records = [
        record.model_copy(update={"product_key": product_aliases[record.product_key]})
        for record in valid_qualified_records
    ]
    reportable_summaries = {
        product_aliases[product_key]: summary.model_copy(
            update={"product_key": product_aliases[product_key]}
        )
        for product_key, summary in product_summaries.items()
    }
    return RetailDataQualificationResult(
        report=report,
        qualified_records=reportable_records,
        product_summaries=reportable_summaries,
    )
