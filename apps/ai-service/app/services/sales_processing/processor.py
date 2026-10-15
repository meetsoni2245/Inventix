"""Transform Inventix sales records into a clean Pandas DataFrame."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping, Sequence

import pandas as pd

# Columns match apps/api/src/db/schema.ts `sales` as serialized by Express.
SALES_COLUMNS: tuple[str, ...] = (
    "id",
    "productId",
    "quantity",
    "unitPriceInCents",
    "totalPriceInCents",
    "soldAt",
    "createdAt",
)


@dataclass(frozen=True)
class SalesProcessingResult:
    """Outcome of cleaning a batch of sales records."""

    dataframe: pd.DataFrame
    received_count: int
    dropped_invalid_count: int
    duplicate_count: int

    @property
    def valid_count(self) -> int:
        return int(len(self.dataframe))


def empty_sales_dataframe() -> pd.DataFrame:
    """Return an empty frame with the real Inventix sales columns."""
    return pd.DataFrame(columns=list(SALES_COLUMNS))


def process_sales_records(
    records: Sequence[Mapping[str, Any]] | None,
) -> SalesProcessingResult:
    """Validate, normalize, deduplicate, and chronologically sort sales rows.

    Required, usable fields for this stage: productId, quantity, soldAt.
    Optional fields (id, unitPriceInCents, totalPriceInCents, createdAt) are
    kept when valid and set to missing when not.
    """
    if records is None:
        records = []

    received_count = len(records)
    if received_count == 0:
        return SalesProcessingResult(
            dataframe=empty_sales_dataframe(),
            received_count=0,
            dropped_invalid_count=0,
            duplicate_count=0,
        )

    rows: list[dict[str, Any]] = []
    for record in records:
        if not isinstance(record, Mapping):
            raise TypeError("Each sales record must be a mapping of field names to values")
        rows.append({column: record.get(column) for column in SALES_COLUMNS})

    df = pd.DataFrame(rows, columns=list(SALES_COLUMNS))
    before_invalid = len(df)
    df = _drop_unusable_rows(df)
    dropped_invalid_count = before_invalid - len(df)

    before_dedup = len(df)
    if before_dedup > 0:
        df = df.drop_duplicates(keep="first")
    duplicate_count = before_dedup - len(df)

    if len(df) > 0:
        df = df.sort_values("soldAt", kind="mergesort").reset_index(drop=True)
    else:
        df = empty_sales_dataframe()

    return SalesProcessingResult(
        dataframe=df,
        received_count=received_count,
        dropped_invalid_count=dropped_invalid_count,
        duplicate_count=duplicate_count,
    )


def dataframe_to_records(df: pd.DataFrame) -> list[dict[str, Any]]:
    """Serialize a processed sales DataFrame to JSON-compatible dicts."""
    if df.empty:
        return []

    records: list[dict[str, Any]] = []
    for row in df.to_dict(orient="records"):
        records.append(
            {
                "id": _optional_string(row.get("id")),
                "productId": str(row["productId"]),
                "quantity": int(row["quantity"]),
                "unitPriceInCents": _optional_int(row.get("unitPriceInCents")),
                "totalPriceInCents": _optional_int(row.get("totalPriceInCents")),
                "soldAt": _timestamp_to_iso(row.get("soldAt")),
                "createdAt": _timestamp_to_iso(row.get("createdAt")),
            }
        )
    return records


def _drop_unusable_rows(df: pd.DataFrame) -> pd.DataFrame:
    product_id = df["productId"].map(_normalize_required_string)
    quantity = df["quantity"].map(_normalize_quantity)
    sold_at = pd.to_datetime(
        df["soldAt"],
        errors="coerce",
        format="mixed",
        utc=True,
    )

    usable = product_id.notna() & quantity.notna() & sold_at.notna()
    cleaned = df.loc[usable].copy()
    if cleaned.empty:
        return empty_sales_dataframe()

    cleaned["productId"] = product_id.loc[usable].to_numpy()
    cleaned["quantity"] = quantity.loc[usable].astype(int)
    cleaned["soldAt"] = sold_at.loc[usable]
    cleaned["id"] = cleaned["id"].map(_normalize_optional_string)
    cleaned["createdAt"] = pd.to_datetime(cleaned["createdAt"], errors="coerce", format="mixed")
    cleaned["unitPriceInCents"] = cleaned["unitPriceInCents"].map(_normalize_optional_int)
    cleaned["totalPriceInCents"] = cleaned["totalPriceInCents"].map(_normalize_optional_int)
    return cleaned.reset_index(drop=True)


def _normalize_required_string(value: Any) -> str | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, float) and pd.isna(value):
        return None
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    return text


def _normalize_optional_string(value: Any) -> str | None:
    return _normalize_required_string(value)


def _normalize_quantity(value: Any) -> int | None:
    """Quantity must be a whole number >= 1, matching backend create-sale rules."""
    if isinstance(value, bool) or value is None:
        return None
    numeric = pd.to_numeric(value, errors="coerce")
    if pd.isna(numeric):
        return None
    as_float = float(numeric)
    if not as_float.is_integer():
        return None
    quantity = int(as_float)
    if quantity < 1:
        return None
    return quantity


def _normalize_optional_int(value: Any) -> int | None:
    if isinstance(value, bool) or value is None:
        return None
    numeric = pd.to_numeric(value, errors="coerce")
    if pd.isna(numeric):
        return None
    as_float = float(numeric)
    if not as_float.is_integer():
        return None
    return int(as_float)


def _optional_string(value: Any) -> str | None:
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return None
    return str(value)


def _optional_int(value: Any) -> int | None:
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return None
    return int(value)


def _timestamp_to_iso(value: Any) -> str | None:
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return None
    timestamp = pd.Timestamp(value)
    if pd.isna(timestamp):
        return None
    return timestamp.isoformat()
