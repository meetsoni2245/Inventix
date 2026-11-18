"""Qualification-safe adapter for the existing in-memory retail backtest engine.

The adapter accepts source daily rows, preflights duplicate product/date groups,
reuses Task 11C qualification, and passes only explicitly demand-eligible actuals
to the Task 9 backtest implementation.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime
import math
from typing import Any

import pandas as pd
from pydantic import BaseModel, ConfigDict, Field

from app.services.dataset_preparation.qualification import (
    QualifiedDailyRecord,
    RetailDataQualificationReport,
    qualify_retail_data,
)
from benchmarks.retail_backtest_engine import ProductBacktestResult, run_product_temporal_backtest


_REQUIRED_FIELDS = (
    "product_key",
    "business_date",
    "units_sold",
    "observation_completeness",
    "availability_status",
    "demand_censoring_status",
    "demand_eligible",
)


class QualificationSafeBacktestReport(BaseModel):
    """Identifier-free accounting and product results for one frozen input set."""

    model_config = ConfigDict(extra="forbid")

    raw_daily_rows_received: int = 0
    rows_submitted_to_qualification: int = 0
    qualification_valid_rows_retained: int = 0
    qualification_excluded_rows: int = 0
    duplicate_product_date_groups_excluded: int = 0
    duplicate_daily_rows_excluded: int = 0
    missing_calendar_dates: int = 0
    structurally_invalid_rows: int = 0
    structurally_valid_rows: int = 0
    demand_qualified_rows: int = 0
    unqualified_rows: int = 0
    processor_retained_rows: int | None = None
    prepared_sales_count: int | None = None
    unqualified_reasons: dict[str, int] = Field(default_factory=dict)
    products_backtested: int = 0
    products_with_insufficient_evidence: int = 0
    product_results: list[ProductBacktestResult] = Field(default_factory=list)


@dataclass(frozen=True)
class _NormalizedInput:
    source_product_key: str | None
    business_date: str | None
    quantity: float | None
    row: dict[str, Any]
    eligibility_consistent: bool
    invalid_reason: str | None = None


def _parse_business_date(value: Any) -> str | None:
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    try:
        if len(text) == 10:
            parsed_date = date.fromisoformat(text)
            return parsed_date.isoformat()
        parsed_datetime = datetime.fromisoformat(text.replace("Z", "+00:00"))
        return parsed_datetime.date().isoformat()
    except ValueError:
        return None


def _row_dict(value: Any, index: int) -> dict[str, Any]:
    if isinstance(value, QualifiedDailyRecord):
        missing = sorted(set(_REQUIRED_FIELDS) - set(value.model_fields_set))
        if missing:
            raise ValueError(
                "Offline daily record contract is missing explicitly supplied fields: "
                + ", ".join(missing)
            )
        return value.model_dump()
    if isinstance(value, Mapping):
        missing = [field for field in _REQUIRED_FIELDS if field not in value]
        if missing:
            raise ValueError(
                "Offline daily record contract is missing required fields: "
                + ", ".join(missing)
            )
        return dict(value)
    raise ValueError(
        f"Unsupported offline daily record at row {index}; expected QualifiedDailyRecord "
        "or a mapping with the documented qualification fields."
    )


def _normalize_row(row: dict[str, Any]) -> _NormalizedInput:
    raw_product_key = row.get("product_key")
    product_key = (
        raw_product_key.strip()
        if isinstance(raw_product_key, str) and raw_product_key.strip()
        else None
    )
    business_date = _parse_business_date(row.get("business_date"))

    raw_quantity = row.get("units_sold")
    quantity: float | None = None
    reason = None
    if isinstance(raw_quantity, bool):
        reason = "boolean_quantity"
    else:
        try:
            parsed_quantity = float(raw_quantity)
        except (TypeError, ValueError, OverflowError):
            reason = "invalid_quantity"
        else:
            if not math.isfinite(parsed_quantity) or parsed_quantity < 0:
                reason = "invalid_quantity"
            elif not parsed_quantity.is_integer():
                # Task 9's ProductDemandSeries stores integer observed quantities.
                # Reject fractional values explicitly instead of rounding them.
                reason = "fractional_quantity_unsupported_by_task9_series_schema"
            else:
                quantity = parsed_quantity

    completeness = row.get("observation_completeness")
    availability = row.get("availability_status")
    censoring = row.get("demand_censoring_status")
    status_eligible = (
        completeness == "complete"
        and availability == "available"
        and censoring == "none"
    )
    flag = row.get("demand_eligible")
    eligibility_consistent = isinstance(flag, bool) and flag == status_eligible
    if "is_censored" in row and row.get("is_censored") is not None:
        expected_censored = (
            availability in ("partial_availability", "confirmed_stockout")
            or completeness == "incomplete"
            or censoring in ("suspected_stockout", "confirmed_stockout", "other")
        )
        if status_eligible and row["is_censored"] is not False:
            eligibility_consistent = False
        elif expected_censored and row["is_censored"] is not True:
            eligibility_consistent = False

    if product_key is None:
        reason = reason or "invalid_product_key"
    if business_date is None:
        reason = reason or "invalid_business_date"
    return _NormalizedInput(
        source_product_key=product_key,
        business_date=business_date,
        quantity=quantity,
        row=row,
        eligibility_consistent=eligibility_consistent,
        invalid_reason=reason,
    )


def run_qualified_retail_backtests(
    records: Sequence[QualifiedDailyRecord | Mapping[str, Any]],
    *,
    horizon: int = 7,
    holdout_days: int = 56,
    candidate_models: Sequence[str] = (
        "moving_average",
        "seasonal_naive",
        "simple_exponential_smoothing",
        "holt_linear",
        "random_forest",
    ),
    min_successful_folds: int = 2,
) -> QualificationSafeBacktestReport:
    """Preflight, qualify, and backtest one frozen set of pseudonymous daily rows.

    The source key to alias table is local to this call and never leaves it. The
    input rows must represent the source daily records before product/date
    duplicates have been dropped; a pre-deduplicated qualification result cannot
    establish that duplicate preflight has occurred.
    """
    raw_rows = [_row_dict(value, index) for index, value in enumerate(records)]
    normalized = [_normalize_row(row) for row in raw_rows]

    source_keys = sorted({
        item.source_product_key for item in normalized if item.source_product_key is not None
    })
    source_to_alias = {
        source_key: f"product_{index + 1:04d}"
        for index, source_key in enumerate(source_keys)
    }
    aliases = {source_to_alias[key]: key for key in source_keys}

    grouped_indices: dict[tuple[str, str], list[int]] = defaultdict(list)
    for index, item in enumerate(normalized):
        if item.source_product_key is not None and item.business_date is not None:
            grouped_indices[(item.source_product_key, item.business_date)].append(index)
    duplicate_keys = {
        key for key, indices in grouped_indices.items() if len(indices) > 1
    }
    duplicate_indices = {
        index for key in duplicate_keys for index in grouped_indices[key]
    }

    qualification_rows_by_alias: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for index, item in enumerate(normalized):
        if index in duplicate_indices:
            continue
        if item.source_product_key is None:
            continue
        row = dict(item.row)
        alias = source_to_alias[item.source_product_key]
        row["product_key"] = alias
        if item.business_date is not None:
            row["business_date"] = item.business_date
        if item.invalid_reason == "boolean_quantity":
            # Make the existing qualification validator count this row as invalid.
            row["units_sold"] = "invalid_boolean_quantity"
        elif item.quantity is not None:
            row["units_sold"] = item.quantity
        qualification_rows_by_alias[alias].append(row)

    reasons: Counter[str] = Counter()
    qualification_report = RetailDataQualificationReport()
    qualified_by_product: dict[str, dict[str, QualifiedDailyRecord]] = defaultdict(dict)
    summaries_by_product: dict[str, Any] = {}
    qualifier_exclusion_reasons = {
        "outside_active_lifecycle_window",
        "migration_or_assortment_blackout",
        "confirmed_stockout_excluded",
    }
    for alias in sorted(aliases):
        qualification = qualify_retail_data(qualification_rows_by_alias.get(alias, []))
        report = qualification.report
        for field_name in RetailDataQualificationReport.model_fields:
            value = getattr(report, field_name)
            if field_name == "validation_warnings":
                qualification_report.validation_warnings.extend(value)
            elif field_name == "exclusion_reasons":
                for reason, count in value.items():
                    qualification_report.exclusion_reasons[reason] = (
                        qualification_report.exclusion_reasons.get(reason, 0) + count
                    )
                    if reason in qualifier_exclusion_reasons:
                        reasons[reason] += count
            else:
                setattr(qualification_report, field_name, getattr(qualification_report, field_name) + value)

        for record in qualification.qualified_records:
            qualified_by_product[alias][record.business_date] = record.model_copy(
                update={"product_key": alias}
            )
        summary = qualification.product_summaries.get("product_1")
        if summary is not None:
            summaries_by_product[alias] = summary.model_copy(update={"product_key": alias})

    states_by_product: dict[str, dict[str, str]] = defaultdict(dict)
    raw_dates_by_product: dict[str, list[str]] = defaultdict(list)
    inconsistent_dates: set[tuple[str, str]] = set()
    for index, item in enumerate(normalized):
        if item.source_product_key is None:
            reason = item.invalid_reason or "invalid_product_key"
            reasons[reason] += 1
            continue
        alias = source_to_alias[item.source_product_key]
        if item.business_date is not None:
            raw_dates_by_product[alias].append(item.business_date)
        if index in duplicate_indices:
            if item.business_date is not None:
                states_by_product[alias][item.business_date] = "duplicate_product_date"
            reasons["duplicate_product_date_rows"] += 1
            continue
        if item.invalid_reason is not None:
            if item.business_date is not None:
                states_by_product[alias][item.business_date] = "invalid"
            reasons[item.invalid_reason] += 1
            continue
        if not item.eligibility_consistent:
            if item.business_date is not None:
                states_by_product[alias][item.business_date] = "eligibility_status_mismatch"
                inconsistent_dates.add((alias, item.business_date))
            reasons["eligibility_status_mismatch"] += 1
            continue
        if item.business_date is not None:
            if item.row.get("availability_status") in ("partial_availability", "confirmed_stockout") or item.row.get("demand_censoring_status") in (
                "suspected_stockout", "confirmed_stockout", "other"
            ):
                states_by_product[alias][item.business_date] = "censored"
            else:
                states_by_product[alias][item.business_date] = "unqualified"
        completeness = item.row.get("observation_completeness")
        availability = item.row.get("availability_status")
        censoring = item.row.get("demand_censoring_status")
        if not (completeness == "complete" and availability == "available" and censoring == "none"):
            reason = (
                "incomplete_observation" if completeness == "incomplete" else
                "unknown_completeness" if completeness == "unknown" else
                "partial_availability" if availability == "partial_availability" else
                "confirmed_stockout" if availability == "confirmed_stockout" else
                "unknown_availability" if availability == "unknown" else
                "unknown_censoring" if censoring == "unknown" else
                "censored_demand" if censoring in ("suspected_stockout", "confirmed_stockout", "other") else
                "not_demand_eligible"
            )
            reasons[reason] += 1

    for alias in sorted(aliases):
        records_by_date = qualified_by_product.get(alias, {})
        for business_date, record in records_by_date.items():
            if (alias, business_date) in inconsistent_dates:
                states_by_product[alias][business_date] = "eligibility_status_mismatch"
            elif record.demand_eligible:
                states_by_product[alias][business_date] = "demand_eligible"
            elif record.availability_status in ("partial_availability", "confirmed_stockout") or record.demand_censoring_status in (
                "suspected_stockout", "confirmed_stockout", "other"
            ):
                states_by_product[alias][business_date] = "censored"
            else:
                states_by_product[alias][business_date] = "unqualified"

    product_results: list[ProductBacktestResult] = []
    demand_qualified_total = 0
    structurally_invalid_total = qualification_report.invalid_records_count + sum(
        1 for item in normalized if item.source_product_key is None and item.invalid_reason is not None
    )
    unqualified_total = 0
    insufficient_products = 0
    for alias in sorted(aliases):
        all_qualified = qualified_by_product.get(alias, {})
        eligible_records = [
            record for business_date, record in all_qualified.items()
            if record.demand_eligible
            and (alias, business_date) not in inconsistent_dates
            and not any(
                item.source_product_key == aliases[alias]
                and item.business_date == business_date
                and item.invalid_reason is not None
                for item in normalized
            )
        ]
        demand_qualified_total += len(eligible_records)
        product_raw_rows = sum(1 for item in normalized if item.source_product_key == aliases[alias])
        duplicate_rows = sum(
            len(grouped_indices[key]) for key in duplicate_keys
            if source_to_alias.get(key[0]) == alias
        )
        invalid_rows = sum(
            1 for index, item in enumerate(normalized)
            if index not in duplicate_indices
            and item.source_product_key == aliases[alias]
            and item.invalid_reason is not None
        )
        product_unqualified = max(0, product_raw_rows - duplicate_rows - invalid_rows - len(eligible_records))
        unqualified_total += product_unqualified

        eligible_frame = pd.DataFrame([
            {
                "productId": alias,
                "date": record.business_date,
                "observedQuantity": record.units_sold,
            }
            for record in eligible_records
        ], columns=["productId", "date", "observedQuantity"])
        dated_rows = raw_dates_by_product.get(alias, [])
        start_date = min(dated_rows) if dated_rows else None
        end_date = max(dated_rows) if dated_rows else None
        unique_dated_rows = set(dated_rows)
        missing_calendar_dates = (
            (date.fromisoformat(end_date) - date.fromisoformat(start_date)).days + 1 - len(unique_dated_rows)
            if start_date and end_date else 0
        )

        summary = summaries_by_product.get(alias)
        account = {
            "raw_daily_rows_received": sum(
                1 for item in normalized if item.source_product_key == aliases[alias]
            ),
            "duplicate_product_date_groups_excluded": sum(
                1 for key in duplicate_keys if source_to_alias.get(key[0]) == alias
            ),
            "duplicate_daily_rows_excluded": duplicate_rows,
            "structurally_invalid_rows": invalid_rows,
            "demand_qualified_rows": len(eligible_records),
            "unqualified_rows": product_unqualified,
        }
        account["structurally_valid_rows"] = max(
            0, account["raw_daily_rows_received"] - duplicate_rows - invalid_rows
        )
        account["missing_calendar_dates"] = missing_calendar_dates
        account_reasons: Counter[str] = Counter()
        for index, item in enumerate(normalized):
            if item.source_product_key != aliases[alias]:
                continue
            if index in duplicate_indices:
                account_reasons["duplicate_product_date_rows"] += 1
            elif item.invalid_reason:
                account_reasons[item.invalid_reason] += 1
            elif not item.eligibility_consistent:
                account_reasons["eligibility_status_mismatch"] += 1
            elif item.row.get("observation_completeness") != "complete":
                account_reasons[str(item.row.get("observation_completeness")) + "_completeness"] += 1
            elif item.row.get("availability_status") != "available":
                account_reasons[str(item.row.get("availability_status")) + "_availability"] += 1
            elif item.row.get("demand_censoring_status") != "none":
                account_reasons[str(item.row.get("demand_censoring_status")) + "_censoring"] += 1
        account["unqualified_reasons"] = dict(sorted(account_reasons.items()))

        states = states_by_product.get(alias, {})
        account["eligible_tuning_observations"] = 0
        account["eligible_holdout_observations"] = 0

        result = run_product_temporal_backtest(
            eligible_frame,
            horizon=horizon,
            holdout_days=holdout_days,
            candidate_models=candidate_models,
            qualification_summary=summary,
            missing_date_policy="exclude",
            min_successful_folds=min_successful_folds,
            product_alias=alias,
            qualification_date_statuses=states,
            qualification_date_bounds=(start_date, end_date),
            qualification_accounting=account,
        )
        if result.selection_status in ("insufficient_evidence", "no_eligible_candidate"):
            insufficient_products += 1
        product_results.append(result)

    valid_after_duplicates = len(raw_rows) - len(duplicate_indices)
    structurally_invalid_total = max(
        structurally_invalid_total,
        len([item for index, item in enumerate(normalized) if index not in duplicate_indices and item.invalid_reason is not None]),
    )
    unqualified_total = max(
        0,
        valid_after_duplicates - structurally_invalid_total - demand_qualified_total,
    )
    return QualificationSafeBacktestReport(
        raw_daily_rows_received=len(raw_rows),
        duplicate_product_date_groups_excluded=len(duplicate_keys),
        duplicate_daily_rows_excluded=len(duplicate_indices),
        missing_calendar_dates=sum(
            max(0, (date.fromisoformat(max(days)) - date.fromisoformat(min(days))).days + 1 - len(set(days)))
            for days in raw_dates_by_product.values() if days
        ),
        structurally_invalid_rows=structurally_invalid_total,
        demand_qualified_rows=demand_qualified_total,
        unqualified_rows=unqualified_total,
        rows_submitted_to_qualification=sum(len(rows) for rows in qualification_rows_by_alias.values()),
        qualification_valid_rows_retained=qualification_report.valid_records_count,
        qualification_excluded_rows=qualification_report.excluded_records_count,
        structurally_valid_rows=max(0, valid_after_duplicates - structurally_invalid_total),
        unqualified_reasons=dict(sorted(reasons.items())),
        products_backtested=len(product_results),
        products_with_insufficient_evidence=insufficient_products,
        product_results=product_results,
    )


__all__ = ["QualificationSafeBacktestReport", "run_qualified_retail_backtests"]
