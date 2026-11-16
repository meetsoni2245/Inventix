"""Deterministic synthetic retail series used only for engineering validation."""

from __future__ import annotations

import math
import random
from datetime import date, timedelta

from app.schemas.dataset import DemandObservation, PreparedDemandDataset, ProductDemandSeries

PATTERNS = (
    "stable", "weekly_seasonal", "intermittent", "sparse", "high_volume",
    "spikes", "growth", "decline", "new_product", "long_zero_run",
)


def make_series(
    product_index: int,
    history_days: int,
    *,
    seed: int = 7308,
    pattern: str | None = None,
) -> ProductDemandSeries:
    _require_integer("product_index", product_index, minimum=0)
    _require_integer("history_days", history_days, minimum=1)
    _require_integer("seed", seed)
    pattern = pattern or PATTERNS[product_index % len(PATTERNS)]
    if pattern not in PATTERNS:
        raise ValueError(f"unknown synthetic demand pattern: {pattern}")

    rng = random.Random(seed + product_index * 1009 + history_days)
    start = date(2020, 1, 1)
    observations: list[DemandObservation] = []
    quantities: list[int] = []
    missing_dates: list[str] = []
    for offset in range(history_days):
        day = start + timedelta(days=offset)
        level = 12.0 + (product_index % 7)
        if pattern == "weekly_seasonal":
            level *= (1.55 if day.weekday() >= 5 else 0.72)
        elif pattern == "intermittent":
            level = rng.randint(8, 30) if rng.random() < 0.25 else 0
        elif pattern == "sparse":
            level = rng.randint(2, 8) if rng.random() < 0.08 else 0
        elif pattern == "high_volume":
            level = 600 + (product_index % 13) * 40
        elif pattern == "spikes":
            level = 180 if offset % 47 == 0 else 10
        elif pattern == "growth":
            level += offset * 0.08
        elif pattern == "decline":
            level = max(1.0, level - offset * 0.025)
        elif pattern == "new_product":
            if offset < max(0, history_days - 14):
                missing_dates.append(day.isoformat())
                continue
        elif pattern == "long_zero_run":
            level = 0 if history_days // 3 <= offset < (2 * history_days) // 3 else 14

        # Low-amplitude deterministic noise while retaining integer nonnegative demand.
        quantity = max(0, int(round(level + rng.uniform(-0.08, 0.08) * max(1.0, level))))
        quantities.append(quantity)
        if quantity > 0:
            observations.append(
                DemandObservation(date=day.isoformat(), observedQuantity=quantity, saleCount=1)
            )
        else:
            missing_dates.append(day.isoformat())

    first_date = observations[0].date if observations else None
    last_date = observations[-1].date if observations else None
    observed_dates = {item.date for item in observations}
    gaps = [
        (start + timedelta(days=offset)).isoformat()
        for offset in range(history_days)
        if (start + timedelta(days=offset)).isoformat() not in observed_dates
        and first_date is not None
        and last_date is not None
        and first_date <= (start + timedelta(days=offset)).isoformat() <= last_date
    ]
    return ProductDemandSeries(
        productId=f"synthetic-product-{product_index:04d}",
        firstObservedDate=first_date,
        lastObservedDate=last_date,
        historySpanDays=(date.fromisoformat(last_date) - date.fromisoformat(first_date)).days + 1
        if first_date and last_date else 0,
        observationCount=len(observations),
        totalObservedQuantity=sum(item.observedQuantity for item in observations),
        missingDates=gaps,
        observations=observations,
    )


def make_dataset(product_count: int, history_days: int, *, seed: int = 7308) -> PreparedDemandDataset:
    _require_integer("product_count", product_count, minimum=0)
    _require_integer("history_days", history_days, minimum=1)
    _require_integer("seed", seed)
    products = [make_series(index, history_days, seed=seed) for index in range(product_count)]
    return PreparedDemandDataset(
        timezone="UTC", dateGrain="calendar-day", productCount=len(products),
        products=products, notes=["Deterministic synthetic engineering benchmark data; not customer data."],
    )


def make_raw_sales_records(record_count: int, *, product_count: int = 50, history_days: int = 730) -> list[dict]:
    """Create a deterministic raw transaction payload for preparation benchmarks."""
    _require_integer("record_count", record_count, minimum=0)
    _require_integer("product_count", product_count, minimum=1)
    _require_integer("history_days", history_days, minimum=1)
    start = date(2022, 1, 1)
    records = []
    for index in range(record_count):
        quantity = 1 + (index * 7) % 5
        records.append({
            "id": f"synthetic-sale-{index:08d}",
            "productId": f"synthetic-product-{index % product_count:04d}",
            "quantity": quantity,
            "unitPriceInCents": 100,
            "totalPriceInCents": quantity * 100,
            "soldAt": f"{(start + timedelta(days=(index // product_count) % history_days)).isoformat()}T12:00:00Z",
        })
    return records


def _require_integer(name: str, value: object, *, minimum: int | None = None) -> None:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{name} must be an integer.")
    if minimum is not None and value < minimum:
        qualifier = "non-negative" if minimum == 0 else "positive"
        raise ValueError(f"{name} must be {qualifier}.")
