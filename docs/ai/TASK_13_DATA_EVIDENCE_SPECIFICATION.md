# INVENTIX — TASK 13: PRODUCTION DATA EVIDENCE & AI RELIABILITY SPECIFICATION

**Document Version:** 1.0.0
**Status:** Proposed for Backend Coordination
**Scope:** AI Service, Data Qualification, Evidence Contracts, Workload Bounds, and Python 3.11 Verification

---

## 1. Executive Summary

This specification establishes the production data evidence standards, validation rules, workload bounds, and contracts required to ensure high mathematical integrity, tenant isolation, and operational reliability for the Inventix AI Service.

The Inventix AI service operates on a strict **fail-closed** architecture:
1. Missing sales records never silently become zero-demand observations without explicit, verifiable proof.
2. Inventory snapshots cannot assert historical availability without immutable point-in-time timestamps (`asOfDate`).
3. Stock movement events with duplicate IDs must be evaluated for semantic equivalence: exact duplicates are handled idempotently, while conflicting duplicates are rejected explicitly to prevent order-dependent state corruption.
4. Workloads are strictly bounded at both HTTP transport (16 MiB) and domain level (products, history spans, records) before expensive feature engineering or evaluation occurs.
5. Ingestion cutoffs, feed revisions, and late-arriving records require explicit watermarking contracts rather than heuristics inferred from transaction timestamps.

---

## 2. Sales Completeness Evidence Contract (Task 13-01)

### 2.1 The Problem
A raw sales transaction row demonstrates only that at least one sale occurred on a given date. It does not establish that:
- All transactions for that business date have been ingested (feed completeness).
- The store was open and the product was physically available for purchase (inventory availability).
- Customer demand was unconstrained (no stockout censoring).

Inferring zero sales from missing dates artificially suppresses demand forecasts for slow-moving inventory, causing systematic under-replenishment.

### 2.2 Schema Specification: `ObservationEvidence`

```python
class ObservationEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    productId: str = Field(min_length=1, description="Unique product identifier")
    businessDate: str = Field(description="Calendar business date (YYYY-MM-DD)")
    completeness: Literal["complete", "incomplete", "unknown"] = Field(
        description="Feed capture completeness for this product-day"
    )
    availability: Literal["available", "partial_availability", "confirmed_stockout", "unknown"] = Field(
        description="Physical stock availability status"
    )
    demandCensoring: Literal["none", "suspected_stockout", "confirmed_stockout", "other", "unknown"] = Field(
        description="Demand censoring status"
    )
    unitsSold: StrictInt = Field(ge=0, description="Verified units sold; must match aggregated sales rows")
```

### 2.3 Qualification and Fail-Closed Validation Rules

1. **Qualification Gate:** An observation is qualified for model training/evaluation **only** when:
   $$\text{completeness} = \text{"complete"} \land \text{availability} = \text{"available"} \land \text{demandCensoring} = \text{"none"}$$
2. **Explicit Zero-Demand Materialization:** A zero-sales day ($\text{unitsSold} = 0$) is materialized **only** when certified by an explicit `ObservationEvidence` record meeting the qualification gate.
3. **Missing Date Policy:** Days without sales and without qualifying evidence remain `unknown` and are strictly excluded from demand rate denominators. They are never imputed as zero.
4. **Consistency Enforcement:** `unitsSold` in `ObservationEvidence` must match the aggregated sum of raw sales rows for that date. Any discrepancy triggers HTTP 422.
5. **Raw Sales Conflict Protection:** If an evidence row asserts $\text{unitsSold} = 0$ but raw sales records exist for that date (even unmappable or malformed records), the zero-evidence claim is rejected and the day is marked ineligible.

### 2.4 Product-Level Accounting

The forecast response preserves the following product-specific meanings through existing `notes` fields:

- `originalRecordedObservations`: observations in the prepared source dataset before evidence filtering.
- `qualifiedModelInputObservations`: observations retained for model input, including synthesized zero-sales observations created only by explicitly qualified evidence.
- `excludedRecordedObservations`: original recorded observations removed during evidence qualification.
- `missingCalendarDates`: calendar gaps in the source history; missing dates are not excluded recorded observations.

Invalid or repeated raw sale rows removed during profiling are not counted as original recorded observations. The raw profiling report remains separate and must not be inferred from prepared-dataset counts.

Each excluded recorded observation contributes to exactly one mutually exclusive primary reason:

1. duplicate or ambiguous sale identity;
2. missing completeness evidence;
3. incomplete feed;
4. unavailable inventory;
5. demand censoring.

---

## 3. Inventory Snapshot Freshness Contract (Task 13-02)

### 3.1 The Problem
Inventix inventory snapshots represent point-in-time observations. Without trustworthy timestamps and immutable balance logs:
- Undated snapshots cannot establish historical availability.
- A point snapshot on day $T$ cannot prove availability on day $T-1$ or $T+1$.
- Conflicting snapshots on the same calendar day create ambiguity that cannot be resolved by arbitrary "first-seen" or "last-seen" rules.

### 3.2 Snapshot Contract Requirements
1. **Mandatory Timestamps:** Point-in-time snapshots must supply `asOfDate` formatted as ISO-8601 or UTC datetime. Snapshots with `asOfDate: null` represent unanchored current positions and are excluded from historical stockout analysis.
2. **Point Scope:** A snapshot on date $D$ verifies availability only for date $D$. Gaps prior to or following $D$ remain `unknown`.
3. **Deterministic Conflict Handling:** If multiple snapshots exist for the same `(productId, asOfDate)` with conflicting available balances (`quantity - reservedQuantity`), the date is classified as `unknown` with a confidence score of 0.25 and explicit conflict disclosures in `evidence`.
4. **Replenishment Safeguard:** When inventory freshness or current stock position cannot be verified, the replenishment engine withholding actionable order recommendations (`recommendedQuantity = 0`, `urgency = "insufficient_data"`).

---

## 4. Stock Event Duplicate ID Integrity Specification (Task 13-03)

### 4.1 Confirmed Defect & Root Cause
In `apps/ai-service/app/services/stockout/service.py`, `_normalize_stock_events` tracked `seen_ids: set[str]`. When an event ID re-appeared, the function executed `continue` without inspecting record fields. Consequently, conflicting events (e.g., `STOCK_IN` vs `STOCK_OUT`, or differing quantities) were silently dropped, making stockout detection non-deterministic and sensitive to input order.

### 4.2 Implementation Design
1. **Idempotent Exact Duplicates:** When an incoming event matches an existing event with the same ID across all material fields (`productId`, `eventType`, `quantity`, normalized `createdAt`, and `reason`), it is treated as an exact duplicate and safely skipped.
2. **Conflicting Duplicate Detection:** A conflict is detected if an event shares an ID but differs in:
   - `productId`
   - `eventType` (case-insensitive, normalized)
   - `quantity`
   - `createdAt` (UTC timestamp instant)
   - `reason`
3. **Rejection & Determinism:** Detected conflicts immediately raise a structured `ValueError(f"Conflicting stock event evidence for event ID '{evt_id_str}'")`, mapped to HTTP 422 in the API layer.
4. **Order Invariance:** Whether order is `[A, B]` or `[B, A]`, the conflict is detected and rejected identically.

---

## 5. Bounded Data and Workload Limits (Task 13-04)

### 5.1 Enforced Limits Matrix

| Parameter | AI Service Limit | Action on Exceedance | Rationale |
|---|---|---|---|
| **Raw Request Body** | 16 MiB (`MAX_BUSINESS_REQUEST_BODY_BYTES`) | HTTP 413 | Bound memory prior to JSON deserialization |
| **Products per Request** | 25 (`MAX_FORECAST_PRODUCTS`) | HTTP 413 | Prevent CPU exhaustion within 30s timeout |
| **History Days per Product** | 730 days (`MAX_HISTORY_DAYS_PER_PRODUCT`) | HTTP 413 | Limit walk-forward evaluation complexity |
| **Total Aggregate History** | 1,500 product-days (`MAX_TOTAL_HISTORY_DAYS`) | HTTP 413 | Bound cumulative cross-validation folds |
| **Sales Records** | 100,000 (`MAX_SALES_RECORDS`) | HTTP 413 | Bound Pandas aggregation memory |
| **Evidence Records** | 100,000 (`MAX_EVIDENCE_RECORDS`) | HTTP 413 | Prevent evidence dictionary bloat |

### 5.2 Upstream Backend Retrieval Requirements
The upstream API (`apps/api`) retrieves sales and stock events from PostgreSQL before dispatching to the AI service. To protect the database and application memory:
- Backend queries must apply bounding clauses: `LIMIT 100000`.
- Product lists must be batched into chunks of $\le 25$ products.
- Date ranges in backend queries must be bounded to $\le 730$ days.

---

## 6. Sales Feed Watermark & Revision Semantics (Task 13-05)

### 6.1 Proposed Feed Watermark Contract
The AI service cannot assume a feed is final simply because `max(soldAt)` is recent. A formal watermark contract must be provided by the ingestion pipeline:

```json
{
  "sourceFeed": {
    "sourceId": "pos-terminal-cluster-us-east",
    "watermarkTimestamp": "2026-06-04T23:59:59Z",
    "ingestionCutoff": "2026-06-05T04:00:00Z",
    "isFinal": true,
    "feedVersion": 2
  }
}
```

### 6.2 Semantics
1. **Watermark Timestamp:** Transactions with `soldAt <= watermarkTimestamp` are guaranteed to have been fully processed. Dates prior to the watermark can be certified as complete if zero sales occurred.
2. **Late-Arriving Data:** Any transaction arriving with `soldAt < watermarkTimestamp` after cutoff constitutes a historical revision.
3. **Revision Invalidation:** Historical revisions must invalidate prior qualification states and trigger re-qualification of the affected calendar window.

---

## 7. Python 3.11 Deployment Compatibility (Task 13-06)

- **Dockerfile Runtime:** Python 3.11-slim
- **Verification Environment:** Linux container (`python:3.11.18`, `pytest-9.2.0`, `pluggy-1.7.0`)
- **Compatibility Status:** Fully verified. All package dependencies (FastAPI, Pydantic v2, Pandas, NumPy, Scikit-learn, PyJWT) install cleanly and execute with zero errors under Python 3.11.
