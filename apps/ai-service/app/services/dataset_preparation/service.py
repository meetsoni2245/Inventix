"""Build a per-product observed-demand dataset from cleaned sales records.

Pipeline
--------
Raw sales records
  -> sales-processing service (Task 1)
  -> cleaned records / DataFrame
  -> this service
  -> chronological per-product daily series

Timezone / date policy
----------------------
Inventix stores ``soldAt`` as SQLite TEXT with ``CURRENT_TIMESTAMP``, which is
UTC (``YYYY-MM-DD HH:MM:SS``, timezone-naive). Task 1 parses that value with
pandas and keeps it naive.

This service therefore:

- Treats timezone-naive ``soldAt`` values as UTC.
- Converts timezone-aware values to UTC before taking the calendar date.
- Aggregates on the UTC calendar day (``YYYY-MM-DD``).
- Does not apply a business-local timezone.

Missing dates
-------------
Inventory is a current on-hand snapshot. Stock events are an append-only log
with ``createdAt``; they do not reconstruct historical availability for a given
sale date. Missing sales can mean zero observed sales, a stockout, incomplete
history, or missing data.

This service lists calendar gaps in each product's observed min–max date range
as ``missingDates``. It does **not** zero-fill those dates and does **not**
invent sales rows. Observed quantity is recorded sales, not true demand.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

import pandas as pd

from app.schemas.dataset import (
    DemandObservation,
    PreparedDemandDataset,
    ProductDemandSeries,
)
from app.services.sales_processing import (
    SalesProcessingResult,
    empty_sales_dataframe,
    process_sales_records,
)
from app.services.sales_processing.processor import (
    _normalize_quantity,
    _normalize_required_string,
)

TIMEZONE = "UTC"
DATE_GRAIN = "calendar-day"

DATASET_NOTES: tuple[str, ...] = (
    "observedQuantity is aggregated recorded sales, not true demand.",
    (
        "Calendar dates with no sales between a product's first and last observed "
        "UTC dates are listed in missingDates. They are not filled with zero and "
        "are not invented sales records."
    ),
    (
        "Inventory is a current snapshot and stock events are not used here to "
        "prove stock availability on a date, so missing dates are not treated as "
        "zero demand."
    ),
    (
        "This output is a structured observed-sales dataset for later forecasting "
        "work. It is not a forecast and is not claimed to be forecasting-ready."
    ),
)


def prepare_demand_dataset(
    cleaned_sales: (
        pd.DataFrame
        | SalesProcessingResult
        | Sequence[Mapping[str, Any]]
        | None
    ) = None,
) -> PreparedDemandDataset:
    """Aggregate cleaned sales into chronological per-product daily observations.

    Accepts Task 1 output (DataFrame or ``SalesProcessingResult``) or a sequence
    of sales mappings. Sequences are cleaned with ``process_sales_records`` so
    invalid timestamps and quantities follow the Task 1 contract. Input objects
    are not modified.
    """
    source_frame = _as_cleaned_dataframe(cleaned_sales)
    working = _usable_sales_frame(source_frame)

    if working.empty:
        return _empty_dataset()

    grouped = (
        working.groupby(["productId", "demandDate"], sort=False)
        .agg(
            observedQuantity=("quantity", "sum"),
            saleCount=("quantity", "size"),
        )
        .reset_index()
    )
    grouped["observedQuantity"] = grouped["observedQuantity"].astype(int)
    grouped["saleCount"] = grouped["saleCount"].astype(int)

    products: list[ProductDemandSeries] = []
    for product_id in sorted(grouped["productId"].unique().tolist()):
        product_rows = grouped.loc[grouped["productId"] == product_id].copy()
        product_rows = product_rows.sort_values("demandDate", kind="mergesort")
        products.append(_series_from_grouped_rows(str(product_id), product_rows))

    return PreparedDemandDataset(
        timezone=TIMEZONE,
        dateGrain=DATE_GRAIN,
        productCount=len(products),
        products=products,
        notes=list(DATASET_NOTES),
    )


def _empty_dataset() -> PreparedDemandDataset:
    return PreparedDemandDataset(
        timezone=TIMEZONE,
        dateGrain=DATE_GRAIN,
        productCount=0,
        products=[],
        notes=list(DATASET_NOTES),
    )


def _as_cleaned_dataframe(
    cleaned_sales: (
        pd.DataFrame
        | SalesProcessingResult
        | Sequence[Mapping[str, Any]]
        | None
    ),
) -> pd.DataFrame:
    if cleaned_sales is None:
        return empty_sales_dataframe()
    if isinstance(cleaned_sales, SalesProcessingResult):
        return cleaned_sales.dataframe.copy()
    if isinstance(cleaned_sales, pd.DataFrame):
        return cleaned_sales.copy()
    if isinstance(cleaned_sales, (str, bytes)):
        raise TypeError("cleaned_sales must be a DataFrame, processing result, or record sequence")
    if isinstance(cleaned_sales, Sequence):
        for record in cleaned_sales:
            if not isinstance(record, Mapping):
                raise TypeError("Each sales record must be a mapping of field names to values")
        return process_sales_records(cleaned_sales).dataframe
    raise TypeError("cleaned_sales must be a DataFrame, processing result, or record sequence")


def _usable_sales_frame(df: pd.DataFrame) -> pd.DataFrame:
    if df.empty:
        return df.copy()

    working = df.copy()
    if "productId" not in working.columns or "quantity" not in working.columns or "soldAt" not in working.columns:
        return working.iloc[0:0].copy()

    product_id = working["productId"].map(_normalize_required_string)
    quantity = working["quantity"].map(_normalize_quantity)
    sold_at = pd.to_datetime(
        working["soldAt"],
        errors="coerce",
        format="mixed",
        utc=True,
    )
    demand_date = sold_at.map(_utc_calendar_date)

    usable = product_id.notna() & quantity.notna() & demand_date.notna()
    cleaned = working.loc[usable].copy()
    if cleaned.empty:
        return cleaned

    cleaned["productId"] = product_id.loc[usable].to_numpy()
    cleaned["quantity"] = quantity.loc[usable].astype(int)
    cleaned["demandDate"] = demand_date.loc[usable].to_numpy()
    return cleaned.reset_index(drop=True)


def _utc_calendar_date(value: Any) -> str | None:
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return None
    timestamp = pd.Timestamp(value)
    if pd.isna(timestamp):
        return None
    if timestamp.tzinfo is not None:
        timestamp = timestamp.tz_convert(TIMEZONE)
    return timestamp.strftime("%Y-%m-%d")


def _series_from_grouped_rows(product_id: str, product_rows: pd.DataFrame) -> ProductDemandSeries:
    observations = [
        DemandObservation(
            date=str(row["demandDate"]),
            observedQuantity=int(row["observedQuantity"]),
            saleCount=int(row["saleCount"]),
        )
        for row in product_rows.to_dict(orient="records")
    ]
    first_date = observations[0].date
    last_date = observations[-1].date
    observed_dates = {item.date for item in observations}
    missing_dates = _missing_dates(first_date, last_date, observed_dates)
    span = (pd.Timestamp(last_date) - pd.Timestamp(first_date)).days + 1

    return ProductDemandSeries(
        productId=product_id,
        firstObservedDate=first_date,
        lastObservedDate=last_date,
        historySpanDays=int(span),
        observationCount=len(observations),
        totalObservedQuantity=sum(item.observedQuantity for item in observations),
        missingDates=missing_dates,
        observations=observations,
    )


def _missing_dates(first_date: str, last_date: str, observed_dates: set[str]) -> list[str]:
    calendar = pd.date_range(start=first_date, end=last_date, freq="D", tz=None)
    return [
        day.strftime("%Y-%m-%d")
        for day in calendar
        if day.strftime("%Y-%m-%d") not in observed_dates
    ]
