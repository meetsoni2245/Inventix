"""Tests for Task 13-03: Stock Event Duplicate ID Integrity and Conflict Handling.

Covers:
1. Exact duplicate event ID handled idempotently.
2. Same ID with different product identity rejected.
3. Same ID with different event type rejected.
4. Same ID with different quantity rejected.
5. Same ID with different timestamp rejected.
6. Multiple duplicate records (exact duplicates vs conflicting duplicates).
7. Different input order produces deterministic, order-independent outcomes.
8. Existing valid stock movement behavior is preserved.
9. No accidental double-counting of quantities or events.
10. Appropriate error handling with structured validation failure (ValueError / HTTP 422).
"""

from __future__ import annotations

import pytest
from app.schemas.stockout import StockEventInput, StockoutDetectionResponse
from app.services.stockout import detect_stockouts
from app.services.stockout.service import _is_conflicting_stock_event, _normalize_stock_events

PRODUCT_A = "11111111-1111-1111-1111-111111111111"
PRODUCT_B = "22222222-2222-2222-2222-222222222222"


def _base_event(**kwargs) -> StockEventInput:
    defaults = {
        "id": "evt-test-100",
        "productId": PRODUCT_A,
        "eventType": "STOCK_IN",
        "quantity": 25,
        "reason": "Replenishment batch A",
        "createdAt": "2026-06-04 12:00:00",
    }
    defaults.update(kwargs)
    return StockEventInput(**defaults)


# ---------------------------------------------------------------------------
# 1. Exact Duplicate Event ID (Idempotency & Deduplication)
# ---------------------------------------------------------------------------

def test_exact_duplicate_event_id_is_idempotent() -> None:
    evt1 = _base_event()
    evt2 = _base_event()

    normalized = _normalize_stock_events([evt1, evt2])
    assert len(normalized) == 1
    assert normalized[0].id == "evt-test-100"
    assert normalized[0].quantity == 25


def test_exact_duplicate_via_dict_mappings() -> None:
    data1 = {
        "id": "evt-dict-1",
        "productId": PRODUCT_A,
        "eventType": "STOCK_IN",
        "quantity": 50,
        "reason": "PO-100",
        "createdAt": "2026-06-04T12:00:00Z",
    }
    data2 = dict(data1)

    normalized = _normalize_stock_events([data1, data2])
    assert len(normalized) == 1
    assert normalized[0].id == "evt-dict-1"
    assert normalized[0].quantity == 50


# ---------------------------------------------------------------------------
# 2. Same ID with Different Product
# ---------------------------------------------------------------------------

def test_conflicting_duplicate_different_product_raises_error() -> None:
    evt1 = _base_event(productId=PRODUCT_A)
    evt2 = _base_event(productId=PRODUCT_B)

    with pytest.raises(ValueError, match="Conflicting stock event evidence for event ID 'evt-test-100'"):
        _normalize_stock_events([evt1, evt2])

    with pytest.raises(ValueError, match="Conflicting stock event evidence for event ID 'evt-test-100'"):
        detect_stockouts([], stock_events=[evt1, evt2])


# ---------------------------------------------------------------------------
# 3. Same ID with Different Event Type (and Canonical Normalization)
# ---------------------------------------------------------------------------

def test_conflicting_duplicate_different_event_type_raises_error() -> None:
    evt1 = _base_event(eventType="STOCK_IN")
    evt2 = _base_event(eventType="STOCK_OUT")

    with pytest.raises(ValueError, match="Conflicting stock event evidence for event ID 'evt-test-100'"):
        _normalize_stock_events([evt1, evt2])

    with pytest.raises(ValueError, match="Conflicting stock event evidence for event ID 'evt-test-100'"):
        detect_stockouts([], stock_events=[evt1, evt2])


def test_canonical_event_type_case_and_hyphen_normalization_matches() -> None:
    """Canonical event types (STOCK_IN vs stock_in vs STOCK-IN) are recognized as identical."""
    evt1 = _base_event(eventType="STOCK_IN")
    evt2 = _base_event(eventType="stock_in")
    evt3 = _base_event(eventType="STOCK-IN")

    normalized = _normalize_stock_events([evt1, evt2, evt3])
    assert len(normalized) == 1
    assert normalized[0].id == "evt-test-100"


def test_different_canonical_event_types_conflict() -> None:
    evt1 = _base_event(eventType="SALE")
    evt2 = _base_event(eventType="RETURN")

    with pytest.raises(ValueError, match="Conflicting stock event evidence for event ID 'evt-test-100'"):
        _normalize_stock_events([evt1, evt2])


# ---------------------------------------------------------------------------
# 4. Same ID with Different Quantity
# ---------------------------------------------------------------------------

def test_conflicting_duplicate_different_quantity_raises_error() -> None:
    evt1 = _base_event(quantity=25)
    evt2 = _base_event(quantity=50)

    with pytest.raises(ValueError, match="Conflicting stock event evidence for event ID 'evt-test-100'"):
        _normalize_stock_events([evt1, evt2])

    with pytest.raises(ValueError, match="Conflicting stock event evidence for event ID 'evt-test-100'"):
        detect_stockouts([], stock_events=[evt1, evt2])


# ---------------------------------------------------------------------------
# 5. Same ID with Timestamp Comparison & Timezone Normalization
# ---------------------------------------------------------------------------

def test_conflicting_duplicate_different_timestamp_raises_error() -> None:
    evt1 = _base_event(createdAt="2026-06-04 12:00:00")
    evt2 = _base_event(createdAt="2026-06-05 12:00:00")

    with pytest.raises(ValueError, match="Conflicting stock event evidence for event ID 'evt-test-100'"):
        _normalize_stock_events([evt1, evt2])

    with pytest.raises(ValueError, match="Conflicting stock event evidence for event ID 'evt-test-100'"):
        detect_stockouts([], stock_events=[evt1, evt2])


def test_conflicting_duplicate_one_none_timestamp_raises_error() -> None:
    evt1 = _base_event(createdAt="2026-06-04 12:00:00")
    evt2 = _base_event(createdAt=None)

    with pytest.raises(ValueError, match="Conflicting stock event evidence for event ID 'evt-test-100'"):
        _normalize_stock_events([evt1, evt2])


def test_equivalent_utc_and_offset_timestamps_are_identical() -> None:
    """Timezone-aware timestamps representing the exact same instant are treated as identical."""
    # 12:00 UTC == 14:00 UTC+2 == 07:00 UTC-5
    evt_utc = _base_event(createdAt="2026-06-04T12:00:00Z")
    evt_plus2 = _base_event(createdAt="2026-06-04T14:00:00+02:00")
    evt_minus5 = _base_event(createdAt="2026-06-04T07:00:00-05:00")

    normalized = _normalize_stock_events([evt_utc, evt_plus2, evt_minus5])
    assert len(normalized) == 1
    assert normalized[0].id == "evt-test-100"


def test_different_instants_with_timezone_offsets_raise_error() -> None:
    """Aware timestamps representing different instants conflict."""
    evt1 = _base_event(createdAt="2026-06-04T12:00:00Z")
    evt2 = _base_event(createdAt="2026-06-04T15:00:00+02:00")  # 13:00 UTC != 12:00 UTC

    with pytest.raises(ValueError, match="Conflicting stock event evidence for event ID 'evt-test-100'"):
        _normalize_stock_events([evt1, evt2])


def test_naive_versus_aware_timestamps_raise_conflict_error() -> None:
    """Naive timestamps do not assume an unknown timezone and conflict with aware timestamps."""
    evt_naive = _base_event(createdAt="2026-06-04 12:00:00")
    evt_aware = _base_event(createdAt="2026-06-04T12:00:00Z")

    with pytest.raises(ValueError, match="Conflicting stock event evidence for event ID 'evt-test-100'"):
        _normalize_stock_events([evt_naive, evt_aware])


def test_naive_timestamps_same_instant_deduplicate() -> None:
    """Identical naive timestamps are treated as identical exact duplicates."""
    evt1 = _base_event(createdAt="2026-06-04 12:00:00")
    evt2 = _base_event(createdAt="2026-06-04 12:00:00")

    normalized = _normalize_stock_events([evt1, evt2])
    assert len(normalized) == 1


def test_naive_timestamps_different_instant_raise_error() -> None:
    """Different naive timestamps conflict."""
    evt1 = _base_event(createdAt="2026-06-04 12:00:00")
    evt2 = _base_event(createdAt="2026-06-04 13:00:00")

    with pytest.raises(ValueError, match="Conflicting stock event evidence for event ID 'evt-test-100'"):
        _normalize_stock_events([evt1, evt2])


def test_invalid_timestamp_raises_consistent_validation_error() -> None:
    """Invalid timestamps raise the existing validation error before duplicate checking."""
    evt_invalid = {"productId": PRODUCT_A, "eventType": "STOCK_IN", "quantity": 10, "createdAt": "not-a-timestamp"}
    with pytest.raises(ValueError, match="Stock event evidence contains an invalid timestamp"):
        _normalize_stock_events([evt_invalid])


# ---------------------------------------------------------------------------
# 6. Same ID with Different Reason
# ---------------------------------------------------------------------------

def test_conflicting_duplicate_different_reason_raises_error() -> None:
    evt1 = _base_event(reason="Supplier Restock")
    evt2 = _base_event(reason="Damaged goods written off")

    with pytest.raises(ValueError, match="Conflicting stock event evidence for event ID 'evt-test-100'"):
        _normalize_stock_events([evt1, evt2])


# ---------------------------------------------------------------------------
# 7. Multiple Duplicate Records
# ---------------------------------------------------------------------------

def test_multiple_exact_duplicates_all_deduplicate() -> None:
    evt = _base_event()
    events = [evt.model_copy() for _ in range(5)]

    normalized = _normalize_stock_events(events)
    assert len(normalized) == 1
    assert normalized[0].id == "evt-test-100"


def test_multiple_duplicates_with_one_conflict_raises_error() -> None:
    evt_good = _base_event(quantity=10)
    evt_bad = _base_event(quantity=20)
    events = [evt_good.model_copy(), evt_good.model_copy(), evt_bad, evt_good.model_copy()]

    with pytest.raises(ValueError, match="Conflicting stock event evidence for event ID 'evt-test-100'"):
        _normalize_stock_events(events)


# ---------------------------------------------------------------------------
# 8. Determinism and Input Order Independence
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    "order",
    [
        ("A", "B"),
        ("B", "A"),
    ],
)
def test_conflict_detection_is_strictly_order_independent(order: tuple[str, str]) -> None:
    evt_a = _base_event(id="shared-id", quantity=10)
    evt_b = _base_event(id="shared-id", quantity=20)
    lookup = {"A": evt_a, "B": evt_b}

    input_list = [lookup[order[0]], lookup[order[1]]]
    with pytest.raises(ValueError, match="Conflicting stock event evidence for event ID 'shared-id'"):
        _normalize_stock_events(input_list)


@pytest.mark.parametrize(
    "order",
    [
        (0, 1),
        (1, 0),
    ],
)
def test_exact_duplicate_is_strictly_order_independent(order: tuple[int, int]) -> None:
    evts = [
        _base_event(id="shared-id", quantity=10, reason="Exact duplicate test"),
        _base_event(id="shared-id", quantity=10, reason="Exact duplicate test"),
    ]
    input_list = [evts[order[0]], evts[order[1]]]
    normalized = _normalize_stock_events(input_list)
    assert len(normalized) == 1
    assert normalized[0].quantity == 10


# ---------------------------------------------------------------------------
# 9. Existing Valid Stock Movement Behavior & No Double-Counting
# ---------------------------------------------------------------------------

def test_distinct_valid_events_are_all_preserved() -> None:
    evt1 = _base_event(id="evt-1", quantity=10, createdAt="2026-06-01 10:00:00")
    evt2 = _base_event(id="evt-2", quantity=20, createdAt="2026-06-02 10:00:00")
    evt3 = _base_event(id="evt-3", quantity=30, createdAt="2026-06-03 10:00:00")

    normalized = _normalize_stock_events([evt1, evt2, evt3])
    assert len(normalized) == 3
    assert [e.id for e in normalized] == ["evt-1", "evt-2", "evt-3"]
    assert [e.quantity for e in normalized] == [10, 20, 30]


def test_events_without_id_are_not_conflicted_or_dropped() -> None:
    evt1 = _base_event(id=None, quantity=10)
    evt2 = _base_event(id=None, quantity=10)
    evt3 = _base_event(id=None, quantity=20)

    normalized = _normalize_stock_events([evt1, evt2, evt3])
    assert len(normalized) == 3


def test_stockout_detection_does_not_double_count_exact_duplicate_events() -> None:
    # Sales on Day 1 and Day 5, gap on Days 2-4
    sales = [
        {"productId": PRODUCT_A, "quantity": 5, "soldAt": "2026-06-01T12:00:00Z"},
        {"productId": PRODUCT_A, "quantity": 5, "soldAt": "2026-06-05T12:00:00Z"},
    ]
    # Exact duplicate restock event on Day 4
    restock = _base_event(
        id="restock-single",
        eventType="STOCK_IN",
        quantity=50,
        createdAt="2026-06-04 12:00:00",
        reason="Restock PO",
    )
    resp = detect_stockouts(sales, stock_events=[restock, restock.model_copy()])
    assert isinstance(resp, StockoutDetectionResponse)
    assert resp.analyzedEventCount == 1

    period = resp.products[0].periods[0]
    matching = [ev for ev in period.evidence if "restock-single" in ev]
    assert len(matching) == 1


# ---------------------------------------------------------------------------
# 10. Low-level _is_conflicting_stock_event unit tests
# ---------------------------------------------------------------------------

def test_is_conflicting_stock_event_unit() -> None:
    base = _base_event(createdAt="2026-06-04T12:00:00Z")
    assert not _is_conflicting_stock_event(base, base.model_copy())

    # ISO vs space UTC timestamp equivalent
    iso_evt = _base_event(createdAt="2026-06-04T12:00:00Z")
    space_evt = _base_event(createdAt="2026-06-04 12:00:00+00:00")
    assert not _is_conflicting_stock_event(iso_evt, space_evt)

    # Offset timestamp representing exact same instant (14:00 UTC+2 == 12:00 UTC)
    offset_evt = _base_event(createdAt="2026-06-04T14:00:00+02:00")
    assert not _is_conflicting_stock_event(iso_evt, offset_evt)

    # Naive vs aware timestamp conflicts (do not assume naive is UTC)
    naive_evt = _base_event(createdAt="2026-06-04 12:00:00")
    assert _is_conflicting_stock_event(naive_evt, iso_evt)

    # Canonical event type case and hyphen normalization matches
    lower_evt = _base_event(eventType="stock_in", createdAt="2026-06-04T12:00:00Z")
    hyphen_evt = _base_event(eventType="STOCK-IN", createdAt="2026-06-04T12:00:00Z")
    assert not _is_conflicting_stock_event(base, lower_evt)
    assert not _is_conflicting_stock_event(base, hyphen_evt)

    # Different product
    assert _is_conflicting_stock_event(base, _base_event(productId=PRODUCT_B))

    # Different event type
    assert _is_conflicting_stock_event(base, _base_event(eventType="RETURN"))

    # Different quantity
    assert _is_conflicting_stock_event(base, _base_event(quantity=99))

    # Different timestamp
    assert _is_conflicting_stock_event(base, _base_event(createdAt="2026-06-04T13:00:00Z"))

    # Different reason
    assert _is_conflicting_stock_event(base, _base_event(reason="Different reason"))
