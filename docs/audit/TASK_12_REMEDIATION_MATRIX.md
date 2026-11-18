# Task 12 Remediation Matrix

| Finding | Status | AI-side correction | Remaining dependency |
|---|---|---|---|
| F1 Observation completeness absent | BLOCKED BY EXTERNAL DEPENDENCY | Preserved strict evidence filter; confirmed raw sales are not completeness evidence | Backend/data owner defines and provides authoritative daily completeness, availability, censoring, and units evidence; approve API integration contract |
| F2 Missing prediction becomes zero | COMPLETED AND VERIFIED | Complete unique date coverage is required by default; candidate fails closed | None |
| F3 Float loses integer precision | COMPLETED WITH LIMITATIONS | Exact parsing; signed PostgreSQL integer bounds | Backend owner should confirm API/database integer semantics before any future range change |
| F4 Contradictory metadata | COMPLETED AND VERIFIED | Schema invariants and recomputed post-qualification metadata | None |
| F5 Boolean accepted as integer | COMPLETED AND VERIFIED | Strict integer schemas for semantic input fields | None |
| F6 Workload caps incomplete | COMPLETED WITH LIMITATIONS | Added record, product, history-span, aggregate-history limits to business routes | Limits should be revisited using deployment capacity and measured latency |
| F7 Actionable replenishment unavailable | BLOCKED BY EXTERNAL DEPENDENCY | Preserved insufficient-evidence/no-action path | Backend/data owner must provide freshness-qualified on-hand/reserved stock and trusted complete demand evidence |
| F8 Non-finite forecasts become zero | COMPLETED AND VERIFIED | Non-finite model state/output raises controlled failure | Validate on deployed Python 3.11 and production model distributions |
| F9 Invalid stock evidence skipped | COMPLETED AND VERIFIED | Malformed event/snapshot rows now raise validation errors | None |
| F10 Evaluation pipeline test-only | COMPLETED AND VERIFIED | Added offline benchmark CLI with deterministic settings and exclusive report output | CI/operator must supply a qualified evidence dataset; no schedule was added |

## Coordination

No database/API contract change was made. The backend/data owner must approve trusted observation completeness and inventory freshness sources before the two blocked business capabilities can be integrated. The current AI-side proposed evidence fields are documented in `TASK_12_AI_ARCHITECTURE_AUDIT.md`.
